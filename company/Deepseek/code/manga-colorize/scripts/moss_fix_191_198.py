"""Re-colorize pages 191 and 194-198 with explicit clothing colour captions:
- 191: white gym shirt / black shorts (match pages 190-193)
- 194-198: navy blue one-piece school swimsuit with white trim (match across pages)
"""
import json, sys, time, urllib.parse, urllib.request, uuid
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
import moss_colorize_api as M

SRC = Path(r"E:\1新建文件夹\auto_create@2023.2.10 01.01.44 (753)\聽說新任風紀委員長胸部很大這回事 + 學生會長\新建文件夹")
EDIR = SRC.parent / "上色版"
OUT = Path(__file__).parent / "out_moss" / "fix_191_198"
OUT.mkdir(parents=True, exist_ok=True)
LORA = "sks_fukki_v2b_step900.safetensors"
STRENGTH = 1.0

BASE = "comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, pale skin, "
CAPTIONS = {
    191: BASE + "white gym shirt, black shorts, sks_fukki",
    194: BASE + "navy blue one-piece school swimsuit, white trim, red bow tie, sks_fukki",
    195: BASE + "navy blue one-piece school swimsuit, white trim, red bow tie, sks_fukki",
    196: BASE + "navy blue one-piece school swimsuit, white trim, red bow tie, sks_fukki",
    197: BASE + "navy blue one-piece school swimsuit, white trim, red bow tie, sks_fukki",
    198: BASE + "navy blue one-piece school swimsuit, white trim, red bow tie, sks_fukki",
}


def wait(pid, timeout=1500):
    t0 = time.time()
    while True:
        hist = M.http_json(f"{M.SERVER}/history/{pid}", timeout=30)
        if pid in hist:
            e = hist[pid]
            st = e.get("status", {})
            if st.get("status_str") != "success":
                raise RuntimeError(json.dumps(st)[:600])
            imgs = [im for o in e.get("outputs", {}).values() for im in o.get("images", [])]
            im = imgs[0]
            q = urllib.parse.urlencode({"filename": im["filename"], "subfolder": im.get("subfolder", ""),
                                        "type": im.get("type", "output")})
            with urllib.request.urlopen(f"{M.SERVER}/view?{q}", timeout=120) as r:
                return r.read(), time.time() - t0
        if time.time() - t0 > timeout:
            raise TimeoutError(pid)
        time.sleep(3)


def main():
    # backup old outputs first
    old_dir = OUT / "old"; old_dir.mkdir(exist_ok=True)
    for n in (191, 194, 195, 196, 197, 198):
        p = EDIR / f"{n:03d}.png"
        if p.exists() and not (old_dir / p.name).exists():
            (old_dir / p.name).write_bytes(p.read_bytes())
    for n, cap in CAPTIONS.items():
        src = next(SRC / f"{n:03d}.{ext}" for ext in ("jpg", "jpeg", "png", "webp") if (SRC / f"{n:03d}.{ext}").exists())
        up = M.upload_image(src, f"fix_{n:03d}{src.suffix.lower()}")
        wf = M.build_workflow(up, cap, f"moss_colorize/fix_{n:03d}", 450000 + n,
                              resolution=1024, steps=50, cfg=3.0,
                              character_lora=LORA, character_strength=STRENGTH, ref_cache="cpu")
        payload = json.dumps({"prompt": wf, "client_id": uuid.uuid4().hex}).encode()
        res = M.http_json(M.SERVER + "/prompt", payload, timeout=120)
        data, dt = wait(res["prompt_id"])
        dst = OUT / f"{n:03d}.png"
        dst.write_bytes(data)
        print(f"{n}: ok {dt:.0f}s -> {dst}", flush=True)
    print("ALL DONE", flush=True)


if __name__ == "__main__":
    main()
