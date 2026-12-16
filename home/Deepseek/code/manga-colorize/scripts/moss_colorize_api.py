"""Run MOSS-Image colorize v5 (ComfyUI API) on a B&W manga page.

Uploads the page to the running ComfyUI (http://127.0.0.1:8188), runs:
  MOSSImageLoader -> MOSSi2iReference(colorize_v5) -> MOSSCaptionHelper(colorize_v5)
  -> MossSpectrumKSampler -> VAEDecode -> SaveImage
and downloads the result into --out.
"""
import argparse, json, re, sys, time, uuid, urllib.parse, urllib.request
from pathlib import Path

SERVER = "http://127.0.0.1:8188"
DIT = "Moody-Moss-Mix-V7.1_00001__clean-fp8.safetensors"
TE = "qwen3.5_9b_int8_convrot.safetensors"
VAE = "flux2-vae.safetensors"
LORA = "moss_colorize_v5.safetensors"

# 2026-12-15 manual rule: every bow tie / ribbon bow on these characters is red,
# including the ribbon strap that holds it. Captions written before this rule
# (e.g. "black bow tie") are rewritten here so old callers stay consistent.
BOW_COLOR_FIX = [
    (r"\bblack bow ?tie\b", "red bow tie"),
    (r"\bcharcoal bow ?tie\b", "red bow tie"),
    (r"\bdark(?: grey| gray)? bow ?tie\b", "red bow tie"),
    (r"\bdark[- ]red bow ?tie\b", "red bow tie"),
    (r"\bblack ribbon bow\b", "red ribbon bow"),
    (r"\bdark ribbon bow\b", "red ribbon bow"),
]


def normalize_caption(caption: str) -> str:
    out = caption
    for pat, rep in BOW_COLOR_FIX:
        out = re.sub(pat, rep, out, flags=re.I)
    return out


def http_json(url, data=None, timeout=60):
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def upload_image(path: Path, name: str) -> str:
    boundary = "----dsh" + uuid.uuid4().hex
    body = b""
    body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\n"
             f"Content-Type: image/jpeg\r\n\r\n").encode() + path.read_bytes() + b"\r\n"
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n".encode()
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(SERVER + "/upload/image", data=body,
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=120) as r:
        res = json.loads(r.read().decode("utf-8"))
    return res.get("subfolder", "") and (res["subfolder"] + "/" + res["name"]) or res["name"]


def build_workflow(image_name, caption, prefix, seed, resolution=1024, steps=50, cfg=3.0,
                   lora_strength=1.0, sampler="er_sde", scheduler="normal",
                   character_lora=None, character_strength=0.3, ref_cache="gpu"):
    caption = normalize_caption(caption)
    wf = {
        "17": {"class_type": "MOSSImageLoader", "inputs": {
            "dit": DIT, "weight_dtype": "default", "text_encoder": TE, "vae": VAE,
            "text_device": "default", "int8_matmul": True, "stream": "bf16", "fa2_fp16": True}},
        "23": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "3": {"class_type": "MOSSi2iReference", "inputs": {
            "model": ["17", 0], "vae": ["17", 2], "image": ["23", 0],
            "lora_name": LORA, "strength": lora_strength, "resolution": resolution,
            "task": "auto", "ref_cache": ref_cache}},
        "22": {"class_type": "MOSSCaptionHelper", "inputs": {
            "caption": caption, "task": "colorize_v5", "latent": ["3", 1], "image": ["23", 0],
            "clip": ["17", 1], "put_endthink": False}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {
            "clip": ["17", 1], "text": "worst quality, greyscale, blurry, jpeg artifact"}},
        "5": {"class_type": "MossSpectrumKSampler", "inputs": {
            "model": ["3", 0], "seed": seed, "steps": steps, "cfg": cfg,
            "sampler_name": sampler, "scheduler": scheduler,
            "positive": ["22", 1], "negative": ["4", 0], "latent_image": ["3", 1],
            "denoise": 1.0, "shift": 5.0, "uncond_skip_layers": "22",
            "spectrum": True, "flex_window": 0.5, "compile": False}},
        "15": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["17", 2]}},
        "6": {"class_type": "SaveImage", "inputs": {"images": ["15", 0], "filename_prefix": prefix}},
    }
    if character_lora:
        wf["8"] = {"class_type": "MOSSLoRA", "inputs": {
            "model": ["3", 0], "lora_name": character_lora,
            "strength": character_strength, "bypass": True}}
        wf["5"]["inputs"]["model"] = ["8", 0]
    return wf


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True, help="local page path")
    ap.add_argument("--caption", required=True)
    ap.add_argument("--name", required=True, help="prefix / output stem, e.g. 027_moss_colorize_v5")
    ap.add_argument("--seed", type=int, default=1234)
    ap.add_argument("--resolution", type=int, default=1024)
    ap.add_argument("--steps", type=int, default=50)
    ap.add_argument("--cfg", type=float, default=3.0)
    ap.add_argument("--lora-strength", type=float, default=1.0)
    ap.add_argument("--character-lora", default=None,
                    help="extra MOSS LoRA chained after the colorize Reference, e.g. sks_fukki_v1_step1200.safetensors")
    ap.add_argument("--character-strength", type=float, default=0.3)
    ap.add_argument("--out", default="out_moss")
    args = ap.parse_args()

    page = Path(args.image)
    out_dir = Path(args.out); out_dir.mkdir(parents=True, exist_ok=True)
    # upload with a dsh_ prefix so the user's existing inputs are untouched
    img_name = "dsh_" + args.name + page.suffix.lower()
    try:
        uploaded = upload_image(page, img_name)
        print("uploaded:", uploaded, flush=True)
    except Exception as e:
        print("upload failed:", e, flush=True)
        sys.exit(2)

    wf = build_workflow(uploaded, args.caption, "moss_colorize/" + args.name, args.seed,
                        args.resolution, args.steps, args.cfg, args.lora_strength,
                        character_lora=args.character_lora,
                        character_strength=args.character_strength)
    payload = json.dumps({"prompt": wf, "client_id": uuid.uuid4().hex}).encode("utf-8")
    res = http_json(SERVER + "/prompt", payload, timeout=120)
    pid = res["prompt_id"]
    print("prompt_id:", pid, flush=True)

    t0 = time.time(); last = 0
    while True:
        hist = http_json(f"{SERVER}/history/{pid}", timeout=30)
        if pid in hist:
            entry = hist[pid]
            st = entry.get("status", {})
            print("status:", st.get("status_str"), flush=True)
            if st.get("status_str") != "success":
                print(json.dumps(st, ensure_ascii=False)[:4000], flush=True)
                sys.exit(3)
            images = []
            for node_out in entry.get("outputs", {}).values():
                images += node_out.get("images", [])
            if not images:
                print("no images in outputs:", json.dumps(entry.get("outputs", {}))[:1000], flush=True)
                sys.exit(4)
            for im in images:
                q = urllib.parse.urlencode({"filename": im["filename"], "subfolder": im.get("subfolder", ""),
                                            "type": im.get("type", "output")})
                with urllib.request.urlopen(f"{SERVER}/view?{q}", timeout=120) as r:
                    data = r.read()
                dst = out_dir / (args.name + ".png")
                dst.write_bytes(data)
                print("saved:", dst.resolve(), len(data), "bytes", flush=True)
            print("elapsed: %.1fs" % (time.time() - t0), flush=True)
            return
        now = time.time()
        if now - last > 20:
            try:
                q = http_json(f"{SERVER}/queue", timeout=10)
                print("  [%ds] running=%d pending=%d" % (now - t0, len(q.get("queue_running", [])), len(q.get("queue_pending", []))), flush=True)
            except Exception as e:
                print("  queue check err:", e, flush=True)
            last = now
        time.sleep(3)


if __name__ == "__main__":
    main()
