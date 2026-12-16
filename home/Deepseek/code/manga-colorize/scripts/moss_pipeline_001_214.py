"""Full run: colorize pages 001-214 with moss_colorize_v5 + sks-v2b @1.0.

- resumes from per-batch manifests (001-068 and 069-214)
- restarts ComfyUI automatically if it dies or hits CUDA OOM
- copies each finished page to <book>\\上色版\\NNN.png
- when every page 001-214 is ok: writes report, then schedules a shutdown
"""
import json, os, subprocess, sys, time, urllib.parse, urllib.request, uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import moss_colorize_api as M

SRC = Path(r"E:\1新建文件夹\auto_create@2023.2.10 01.01.44 (753)\聽說新任風紀委員長胸部很大這回事 + 學生會長\新建文件夹")
EDIR = SRC.parent / "上色版"
WORK = Path(__file__).parent / "out_moss"
D1 = WORK / "batch_001_068"
D2 = WORK / "batch_069_214"
M1 = D1 / "manifest.json"
M2 = D2 / "manifest.json"
COMFY_DIR = Path(r"F:\ComfyUI-aki-v3\ComfyUI")
COMFY_PY = Path(r"F:\ComfyUI-aki-v3\python\python.exe")
COMFY_LOG = WORK / "comfy_auto.log"
PIPE_LOG = WORK / "pipeline_001_214.log"

LORA = "sks_fukki_v2b_step900.safetensors"
STRENGTH = 1.0
TAIL = ", sks_fukki"
CAPTION_FUKKI = ("comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, "
                 "pale skin, white shirt, red bow tie, yellow armband" + TAIL)
CAPTION_KAICHOU = ("comic, 1girl, long hair, blonde hair, green eyes, pale skin, white shirt, "
                   "red bow tie, red armband" + TAIL)
CAPTION_BOTH = ("comic, 2girls, long hair, blonde hair, green eyes, dark brown hair, purple eyes, "
                "black-framed glasses, pale skin, red bow tie" + TAIL)
CAPTION_FUKKI_NUDE = ("comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, "
                      "pale skin, red bow tie" + TAIL)
CAPTION_022 = ("comic, 1girl, dark brown hair, purple eyes, black sunglasses, pale skin, "
               "white cap, white tank top, black wristband, black choker" + TAIL)
CAPTION_044 = ("comic, 1girl, dark brown hair, purple eyes, black-framed glasses, pale skin, "
               "cow print bikini, white cow ears, black collar" + TAIL)


def caption_for(n: int) -> str:
    # clothing consistency fixes (2026-12-15)
    if n == 191:
        return ("comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, pale skin, "
                "white gym shirt, black shorts, sks_fukki")
    if 194 <= n <= 198:
        return ("comic, 1girl, high ponytail, dark brown hair, purple eyes, black-framed glasses, pale skin, "
                "navy blue one-piece school swimsuit, white trim, red bow tie, sks_fukki")
    if n <= 68:
        if n == 22:
            return CAPTION_022
        if n == 44:
            return CAPTION_044
        return CAPTION_FUKKI
    if 69 <= n <= 134:
        return CAPTION_KAICHOU
    if 135 <= n <= 185:
        return CAPTION_BOTH
    if n == 186:
        return CAPTION_KAICHOU
    if 187 <= n <= 212:
        return CAPTION_FUKKI_NUDE
    return CAPTION_BOTH


def log(msg):
    line = time.strftime("%H:%M:%S ") + msg
    print(line, flush=True)
    with open(PIPE_LOG, "a", encoding="utf-8") as f:
        f.write(line + "\n")


def http_get(path, timeout=5):
    return M.http_json(M.SERVER + path, timeout=timeout)


def server_alive():
    try:
        http_get("/system_stats", timeout=6)
        return True
    except Exception:
        return False


def kill_comfy():
    try:
        out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True, timeout=20).stdout
        pids = set()
        for line in out.splitlines():
            if "LISTENING" in line and ":8188 " in line:
                pids.add(line.split()[-1])
        for pid in pids:
            subprocess.run(["taskkill", "/F", "/PID", pid], capture_output=True, text=True, timeout=20)
            log("killed comfy pid %s" % pid)
    except Exception as e:
        log("kill_comfy err: %r" % (e,))
    time.sleep(3)


def start_comfy():
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    tmp = r"C:\Users\Administrator.DESKTOP-81O2MDC\AppData\Local\Temp"
    env["TEMP"] = tmp
    env["TMP"] = tmp
    f = open(COMFY_LOG, "a", encoding="utf-8", errors="ignore")
    subprocess.Popen([str(COMFY_PY), "main.py"],
                     cwd=str(COMFY_DIR), stdout=f, stderr=subprocess.STDOUT, env=env,
                     creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP)
    log("ComfyUI starting (default dynamic VRAM, ref_cache cpu) ...")
    t0 = time.time()
    while time.time() - t0 < 600:
        time.sleep(5)
        if server_alive():
            log("ComfyUI UP after %.0fs" % (time.time() - t0))
            return True
    log("ComfyUI failed to come up in 600s")
    return False


def ensure_server():
    if not server_alive():
        kill_comfy()
        return start_comfy()
    return True


def load_manifest(path, default):
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return json.loads(json.dumps(default))


DEFAULT = {
    "model": {"dit": M.DIT, "te": M.TE, "vae": M.VAE, "colorize_lora": M.LORA,
              "character_lora": LORA, "character_strength": STRENGTH},
    "params": {"resolution": 1024, "steps": 50, "cfg": 3.0, "sampler": "er_sde",
               "scheduler": "normal", "shift": 5.0, "uncond_skip_layers": "22"},
    "pages": {},
}


def find_src(n):
    for ext in ("jpg", "jpeg", "png", "webp"):
        p = SRC / ("%03d.%s" % (n, ext))
        if p.exists():
            return p
    return None


def download_result(pid, dst):
    hist = M.http_json("%s/history/%s" % (M.SERVER, pid), timeout=30)
    if pid not in hist:
        return False
    e = hist[pid]
    st = e.get("status", {})
    if st.get("status_str") != "success":
        raise RuntimeError(json.dumps(st)[:600])
    imgs = [im for o in e.get("outputs", {}).values() for im in o.get("images", [])]
    if not imgs:
        raise RuntimeError("no outputs")
    im = imgs[0]
    q = urllib.parse.urlencode({"filename": im["filename"], "subfolder": im.get("subfolder", ""),
                                "type": im.get("type", "output")})
    with urllib.request.urlopen(M.SERVER + "/view?" + q, timeout=120) as r:
        data = r.read()
    dst.write_bytes(data)
    return True


def run_page(n, man, outdir):
    src = find_src(n)
    if src is None:
        man["pages"][("%03d" % n)] = {"status": "missing"}
        return False
    page = "%03d" % n
    dst = outdir / (page + ".png")
    caption = man["pages"].get(("%03d" % n), {}).get("caption") or caption_for(n)
    seed = 450000 + n
    ensure_server()
    up = M.upload_image(src, "pipe_%s%s" % (page, src.suffix.lower()))
    wf = M.build_workflow(up, caption, "moss_colorize/pipe_" + page, seed,
                          resolution=1024, steps=50, cfg=3.0,
                          character_lora=LORA, character_strength=STRENGTH, ref_cache="cpu")
    payload = json.dumps({"prompt": wf, "client_id": uuid.uuid4().hex}).encode()
    res = M.http_json(M.SERVER + "/prompt", payload, timeout=120)
    pid = res["prompt_id"]
    t0 = time.time()
    while True:
        if download_result(pid, dst):
            break
        if time.time() - t0 > 1500:
            raise TimeoutError("page %s timeout" % page)
        time.sleep(3)
    EDIR.mkdir(parents=True, exist_ok=True)
    tmpd = EDIR / (page + ".tmp")
    tmpd.write_bytes(dst.read_bytes())
    os.replace(tmpd, EDIR / (page + ".png"))
    man["pages"][("%03d" % n)] = {"status": "ok", "caption": caption, "seed": seed,
                            "seconds": round(time.time() - t0, 1), "file": dst.name, "prompt_id": pid}
    return True


def save_manifest(path, man):
    path.write_text(json.dumps(man, ensure_ascii=False, indent=1), encoding="utf-8")


def main():
    D2.mkdir(parents=True, exist_ok=True)
    man1 = load_manifest(M1, DEFAULT)
    man2 = load_manifest(M2, DEFAULT)
    log("pipeline start")
    passes = 0
    while True:
        pending = []
        for n in range(1, 215):
            man = man1 if n <= 68 else man2
            out_dir = D1 if n <= 68 else D2
            e = man["pages"].get(("%03d" % n), {})
            if e.get("status") == "ok" and (out_dir / ("%03d.png" % n)).exists():
                continue
            pending.append(n)
        if not pending:
            log("all 214 pages ok")
            break
        passes += 1
        log("pass %d: %d pending" % (passes, len(pending)))
        if passes > 8:
            log("giving up after 8 passes; pending=%s" % pending)
            break
        for n in pending:
            man = man1 if n <= 68 else man2
            out_dir = D1 if n <= 68 else D2
            try:
                run_page(n, man, out_dir)
                log("page %03d ok" % n)
            except Exception as e:
                man["pages"][("%03d" % n)] = {"status": "error", "error": str(e)[:500], "caption": caption_for(n), "seed": 450000 + n}
                log("page %03d ERROR: %s" % (n, str(e)[:300]))
                # OOM / server trouble: restart before the next page
                kill_comfy()
            save_manifest(M1, man1)
            save_manifest(M2, man2)
    save_manifest(M1, man1)
    save_manifest(M2, man2)
    # final copy of everything that exists
    EDIR.mkdir(parents=True, exist_ok=True)
    copied = 0
    for n in range(1, 215):
        out_dir = D1 if n <= 68 else D2
        src = out_dir / ("%03d.png" % n)
        if src.exists():
            shutil_copy(src, EDIR / ("%03d.png" % n))
            copied += 1
    ok = sum(1 for man in (man1, man2) for v in man["pages"].values() if v.get("status") == "ok")
    report = {"ok": ok, "copied_to_E": copied, "finished_at": time.strftime("%Y-%m-%d %H:%M:%S")}
    (WORK / "pipeline_001_214_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    log("report: %s" % report)
    if ok == 214:
        log("scheduling shutdown in 180s")
        subprocess.run(["shutdown", "/s", "/t", "180", "/c", "001-214 colorize finished - shutting down"], check=False)
    else:
        log("not all pages ok (%d/214) - skipping shutdown" % ok)


def shutil_copy(a, b):
    import shutil
    tmp = str(b) + ".tmp"
    shutil.copyfile(a, tmp)
    os.replace(tmp, b)


if __name__ == "__main__":
    main()


