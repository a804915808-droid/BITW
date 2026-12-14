#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
book_colorize.py —— 整本黑白漫画批量上色（双引擎 + 一致性归一 + 成品打包）

引擎
  local : Manga Light Colorizer V6 (ONNX, 本地, 无审查, 全自动, 约 7s/页@1024 CPU)
  gpt   : gpt-image-1 /images/edits（可选增强层：提亮氛围/统一色调/精修阴影）
          —— 只对"能过审"的页发起；敏感页自动留在 local，二者靠 harmonize 对齐色调

核心流程
  ingest → local 全量上色（保线稿/保对白） → 可选 gpt 精修 → LAB 色调归一
         → 质检表 + 联系表 → 输出 cbz + pdf

用法
  python book_colorize.py "book.zip" -o out/book
  python book_colorize.py "卷1/"   -o out/book --infer-size 1024 --line-mode keep
  python book_colorize.py "卷1/"   -o out/book --engine hybrid --gpt-pages list:1,2,30 --gpt-mode polish
  python book_colorize.py "卷1/"   -o out/book --gpt-pages sample:5      # 每 5 页挑 1 页试
  python book_colorize.py "卷1/"   -o out/book --no-gpt                 # 纯本地

依赖：numpy opencv-python onnxruntime pillow PyMuPDF；gpt 引擎另需 OPENAI_API_KEY
支持输入：图片目录 / .zip / .cbz / .pdf   （.rar/.7z 先解压；本机无 7z，需自行装）
"""
from __future__ import annotations

import argparse
import io
import json
import shutil
import sys
import time
import zipfile
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
MODEL_DIR = HERE / "manga_colorizer" / "models"
GEN_ONNX = MODEL_DIR / "v6_generator.onnx"
SAM_ONNX = MODEL_DIR / "v6_sam_encoder.onnx"
IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}

sys.path.insert(0, str(HERE))
import manga_colorize_gptimage as GI  # noqa: E402  文字掩膜 / 涂白 / 合成 / 贴回


# ─────────────────────────────────────────────────────────── 读入
def read_img_bytes(name: str, blob: bytes) -> np.ndarray | None:
    img = cv2.imdecode(np.frombuffer(blob, np.uint8), cv2.IMREAD_COLOR)
    return img


def ingest(src: Path) -> list[tuple[str, np.ndarray]]:
    """→ [(页名, BGR)]，已按自然顺序排序。"""
    if src.is_dir():
        files = sorted(p for p in src.iterdir() if p.suffix.lower() in IMG_EXT)
        return [(p.stem, cv2.imread(str(p), cv2.IMREAD_COLOR))
                for p in files if cv2.imread(str(p), cv2.IMREAD_COLOR) is not None]

    if src.suffix.lower() in {".zip", ".cbz"}:
        out = []
        with zipfile.ZipFile(src) as z:
            names = sorted(n for n in z.namelist()
                           if Path(n).suffix.lower() in IMG_EXT and not n.startswith("__MACOSX"))
            for n in names:
                img = read_img_bytes(n, z.read(n))
                if img is not None:
                    out.append((Path(n).stem, img))
        return out

    if src.suffix.lower() == ".pdf":
        import fitz
        doc = fitz.open(src)
        out = []
        for i, page in enumerate(doc, 1):
            pm = page.get_pixmap(matrix=fitz.Matrix(2.2, 2.2), colorspace=fitz.csGRAY)
            arr = np.frombuffer(pm.samples, np.uint8).reshape(pm.height, pm.width)
            out.append((f"{i:04d}", cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)))
        doc.close()
        return out

    if src.suffix.lower() in IMG_EXT:
        return [(src.stem, cv2.imread(str(src), cv2.IMREAD_COLOR))]

    raise SystemExit(f"[!] 不支持的输入: {src}（zip/cbz 或 pdf 请先解压 rar/7z）")


# ─────────────────────────────────────────────────────────── 本地引擎
class LocalEngine:
    def __init__(self, infer_size: int = 1024, device: str = "cpu"):
        import onnxruntime as ort
        prov = ["CUDAExecutionProvider", "CPUExecutionProvider"] if device == "cuda" \
            else ["CPUExecutionProvider"]
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.intra_op_num_threads = 0
        self.gen = ort.InferenceSession(str(GEN_ONNX), so, providers=prov)
        self.sam = ort.InferenceSession(str(SAM_ONNX), so, providers=prov) if SAM_ONNX.exists() else None
        self.S = infer_size
        self.prov = self.gen.get_providers()[0]
        # 预热（首次推理含图优化，测速会失真）
        dummy = np.full((self.S, self.S), 250, np.uint8)
        self.colorize(dummy)

    # 方形 pad 推理：等比不挤压，多出的纸白边不回填
    def _pad_square(self, gray: np.ndarray):
        h, w = gray.shape
        s = max(h, w)
        canvas = np.full((s, s), int(np.median(gray)) if gray.size else 250, np.uint8)
        oy, ox = (s - h) // 2, (s - w) // 2
        canvas[oy:oy + h, ox:ox + w] = gray
        return canvas, (oy, ox, h, w)

    def colorize(self, gray: np.ndarray, line_mode="keep", strength=0.7) -> np.ndarray:
        """gray → BGR 上色结果；L 通道按 line_mode 用原线稿覆盖。"""
        pad, (oy, ox, h, w) = self._pad_square(gray)
        S = self.S
        Lb = cv2.resize(pad, (S, S), interpolation=cv2.INTER_AREA)
        Ln = Lb.astype(np.float32) / 127.5 - 1.0
        if self.sam is not None:
            rgb = np.stack([(Ln + 1) / 2] * 3, 0)[None].astype(np.float32)
            s0, s1 = self.sam.run(None, {"rgb_input": rgb})[0:2]
        else:
            s0 = np.zeros((1, 256, S // 16, S // 16), np.float32)
            s1 = np.zeros((1, 256, S // 32, S // 32), np.float32)
        feeds = {"L_bw": Ln[None, None], "sam_level0": s0, "sam_level1": s1,
                 "wd14_embedding": np.zeros((1, 1024), np.float32)}
        rgb = self.gen.run(None, feeds)[0][0].transpose(1, 2, 0)
        rgb = np.clip((rgb + 1) * 127.5, 0, 255).astype(np.uint8)

        full = cv2.resize(rgb, (pad.shape[1], pad.shape[0]), interpolation=cv2.INTER_LANCZOS4)
        out = full[oy:oy + h, ox:ox + w]
        return blend_lines(out, gray, line_mode, strength)


def blend_lines(color_rgb: np.ndarray, gray: np.ndarray, mode: str, strength: float) -> np.ndarray:
    if color_rgb.shape[:2] != gray.shape[:2]:
        color_rgb = cv2.resize(color_rgb, (gray.shape[1], gray.shape[0]), interpolation=cv2.INTER_LANCZOS4)
    if mode == "off":
        return cv2.cvtColor(color_rgb, cv2.COLOR_RGB2BGR)
    lab = cv2.cvtColor(color_rgb, cv2.COLOR_RGB2LAB)
    Lm = lab[..., 0].astype(np.float32)
    Lo = gray.astype(np.float32)
    lab[..., 0] = np.clip(Lo if mode == "keep" else strength * Lo + (1 - strength) * Lm, 0, 255).astype(np.uint8)
    return cv2.cvtColor(cv2.cvtColor(lab, cv2.COLOR_LAB2RGB), cv2.COLOR_RGB2BGR)


# ─────────────────────────────────────────────────────────── 色调归一
def ab_stats(bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    ab = lab[..., 1:]
    return ab.reshape(-1, 2).mean(0), ab.reshape(-1, 2).std(0) + 1e-6


def harmonize(bgr: np.ndarray, ref_mean, ref_std, weight: float = 0.6) -> np.ndarray:
    """a/b 通道均值-方差向书本基准靠拢，L 不动（线稿安全）。"""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    ab = lab[..., 1:]
    m, s = ab.reshape(-1, 2).mean(0), ab.reshape(-1, 2).std(0) + 1e-6
    tgt = (ab - m) / s * ref_std + ref_mean
    lab[..., 1:] = ab * (1 - weight) + tgt * weight
    lab[..., 1:] = np.clip(lab[..., 1:], 0, 255)
    return cv2.cvtColor(np.clip(lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2BGR)


def chroma_energy(bgr: np.ndarray) -> float:
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    ab = lab[..., 1:] - 128.0
    return float(np.sqrt((ab ** 2).sum(-1)).mean())


# ─────────────────────────────────────────────────────────── gpt 精修
def get_text_boxes(bgr: np.ndarray, no_ocr: bool) -> list[list[int]]:
    """OCR 只取'框'不取'字'：日文竖排识别成乱码无所谓，要的是文字区域坐标。"""
    if no_ocr:
        return []
    h, w = bgr.shape[:2]
    s = min(1.0, 1600.0 / max(h, w))
    small = cv2.resize(bgr, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA) if s < 1 else bgr
    boxes = GI.ocr_boxes(small)
    if s < 1:
        boxes = [[int(v / s) for v in b] for b in boxes]
    return boxes


def gpt_polish(bgr: np.ndarray, local_color: np.ndarray, key: str, args) -> np.ndarray | None:
    """把本地上色结果交给 gpt-image 做风格/氛围精修；文字区先涂平，事后贴回原始像素。"""
    h, w = bgr.shape[:2]
    boxes = get_text_boxes(bgr, args.no_ocr)
    text_mask = GI.boxes_to_mask(bgr.shape, boxes, args.pad)
    protect = cv2.bitwise_or(text_mask, GI.detect_bubbles(bgr))

    sent = GI.blank_out(bgr, text_mask)
    sent_pad, rect = GI.pad_to_supported(sent)
    ref_pad, _ = GI.pad_to_supported(local_color)

    mask_png = None
    if args.use_mask and np.count_nonzero(protect):
        tm = cv2.dilate(protect, np.ones((args.pad_px * 2 + 1,) * 2, np.uint8))
        tm_pad, _ = GI.pad_to_supported(cv2.cvtColor(tm, cv2.COLOR_GRAY2BGR))
        keep = cv2.cvtColor(tm_pad, cv2.COLOR_BGR2GRAY) > 10
        mask_rgba = np.zeros((*sent_pad.shape[:2], 4), np.uint8)
        mask_rgba[keep, 3] = 255          # 不透明 = 不要动
        ok, mbuf = cv2.imencode(".png", mask_rgba)
        mask_png = mbuf.tobytes() if ok else None

    prompt = args.prompt
    if args.gpt_mode == "polish":
        imgs = [GI.png_bytes(sent_pad), GI.png_bytes(ref_pad)]
        prompt = ("Image 1 is the original black-and-white manga page. Image 2 is a rough automatic color pass of it. "
                  "Produce a refined colorization: keep image 2's color scheme for every character, object and area, "
                  "but improve shading, ambient light, background depth and material detail. "
                  "Keep the exact layout, line art, poses and panel borders of image 1. "
                  "Do not add any text, letters, speech balloons, captions, borders or new objects. "
                  "Flat cel-shaded manga style, clean and consistent palette.")
    else:
        imgs = [GI.png_bytes(sent_pad)]

    resp = GI.call_edit(imgs, mask_png, prompt, size=args.size, quality=args.quality,
                        moderation=args.moderation, fidelity=args.fidelity, key=key)
    color_pad = GI.b64_to_bgr(resp["data"][0]["b64_json"])
    color = GI.unpad(color_pad, rect, (w, h))
    flat = GI.multiply_composite(sent, color)
    return GI.restore_regions(flat, bgr, protect)


# ─────────────────────────────────────────────────────────── 打包 / 质检
def contact_sheet(items: list[tuple[str, np.ndarray]], out_png: Path, cols=6, thumb_w=330):
    if not items:
        return
    thumbs = []
    for name, img in items:
        s = thumb_w / img.shape[1]
        t = cv2.resize(img, (thumb_w, max(1, int(img.shape[0] * s))), interpolation=cv2.INTER_AREA)
        cv2.putText(t, name, (6, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 2)
        thumbs.append(t)
    th = max(t.shape[0] for t in thumbs)
    rows = (len(thumbs) + cols - 1) // cols
    pad = 8
    sheet = np.full((rows * (th + pad) + pad, cols * (thumb_w + pad) + pad, 3), 30, np.uint8)
    for i, t in enumerate(thumbs):
        r, c = divmod(i, cols)
        y, x = pad + r * (th + pad), pad + c * (thumb_w + pad)
        sheet[y:y + t.shape[0], x:x + thumb_w] = t
    cv2.imwrite(str(out_png), sheet, [cv2.IMWRITE_JPEG_QUALITY, 88])


def package(pages: list[tuple[str, np.ndarray]], out_stem: Path):
    cbz = out_stem.with_suffix(".cbz")
    tmp = out_stem.parent / (out_stem.name + "_pages")
    tmp.mkdir(parents=True, exist_ok=True)
    for name, img in pages:
        cv2.imwrite(str(tmp / f"{name}_color.png"), img)
    with zipfile.ZipFile(cbz, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(tmp.glob("*_color.png")):
            z.write(p, p.name)
    try:
        import fitz
        doc = fitz.open()
        for _, img in pages:
            h, w = img.shape[:2]
            page = doc.new_page(width=w, height=h)
            ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])
            page.insert_image(fitz.Rect(0, 0, w, h), stream=buf.tobytes())
        doc.save(str(out_stem.with_suffix(".pdf")))
        doc.close()
    except Exception as e:  # noqa: BLE001
        print(f"[!] PDF 打包跳过: {e}")
    return cbz


# ─────────────────────────────────────────────────────────── 主流程
def pick_pages(spec: str, total: int) -> set[int]:
    """1-based 页码集合。all | none | sample:N | list:1,2,10-14"""
    if not spec or spec == "none":
        return set()
    if spec == "all":
        return set(range(1, total + 1))
    if spec.startswith("sample:"):
        n = max(1, int(spec.split(":", 1)[1]))
        return set(range(n, total + 1, n))
    if spec.startswith("list:"):
        out = set()
        for part in spec.split(":", 1)[1].split(","):
            part = part.strip()
            if "-" in part:
                a, b = part.split("-", 1)
                out |= set(range(int(a), int(b) + 1))
            elif part:
                out.add(int(part))
        return {i for i in out if 1 <= i <= total}
    return set()


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    p = argparse.ArgumentParser()
    p.add_argument("src", help="目录 / zip / cbz / pdf")
    p.add_argument("-o", "--out", default="out/book")
    p.add_argument("--infer-size", type=int, default=1024)
    p.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    p.add_argument("--line-mode", default="keep", choices=["off", "blend", "keep"])
    p.add_argument("--strength", type=float, default=0.7)
    p.add_argument("--engine", default="hybrid", choices=["local", "gpt", "hybrid"])
    p.add_argument("--gpt-pages", default="none", help="none|all|sample:N|list:1,3,10-14")
    p.add_argument("--gpt-mode", default="polish", choices=["polish", "colorize"])
    p.add_argument("--no-gpt", action="store_true")
    p.add_argument("--prompt", default=GI.PROMPT)
    p.add_argument("--size", default="1024x1536", choices=["1024x1024", "1536x1024", "1024x1536"])
    p.add_argument("--quality", default="high", choices=["low", "medium", "high"])
    p.add_argument("--moderation", default="low", choices=["auto", "low"])
    p.add_argument("--fidelity", default="low", choices=["low", "high"])
    p.add_argument("--pad", type=float, default=0.22)
    p.add_argument("--pad-px", type=int, default=6)
    p.add_argument("--no-ocr", action="store_true")
    p.add_argument("--use-mask", action="store_true")
    p.add_argument("--harmonize", type=float, default=0.6)
    p.add_argument("--only", default="", help="只跑指定页码，调试用 list:...")
    p.add_argument("--resume", action="store_true", default=True)
    args = p.parse_args()

    import os as _os
    key = _os.environ.get("OPENAI_API_KEY") or ""
    want_gpt = (not args.no_gpt) and args.engine in ("gpt", "hybrid")

    src = Path(args.src)
    outdir = Path(args.out)
    outdir.mkdir(parents=True, exist_ok=True)
    state_p = outdir / "state.json"
    state = json.loads(state_p.read_text(encoding="utf-8")) if state_p.exists() else {}

    print(f"[*] 读入 {src}")
    pages = ingest(src)
    if not pages:
        print("[!] 没读到页", file=sys.stderr)
        return 2
    only = pick_pages(args.only, len(pages))
    if only:
        pages = [pg for i, pg in enumerate(pages, 1) if i in only]
    total = len(pages)
    gpt_sel = pick_pages(args.gpt_pages, total)
    print(f"[*] {total} 页；gpt 精修 {len(gpt_sel)} 页"
          f"{'' if key or not want_gpt else '（未设 OPENAI_API_KEY，gpt 全部跳过）'}")

    eng = LocalEngine(args.infer_size, args.device)
    print(f"[*] 本地引擎 {eng.prov}  infer={eng.S}  sam={'on' if eng.sam else 'off'}")

    results: list[tuple[str, np.ndarray]] = []
    report, gpt_ok, gpt_stats = [], [], []

    for i, (name, bgr) in enumerate(pages, 1):
        t0 = time.time()
        key_id = f"{name}"
        cached = outdir / f"{name}_color.png"
        if args.resume and state.get(key_id, {}).get("done") and cached.exists():
            img = cv2.imread(str(cached), cv2.IMREAD_COLOR)
            results.append((name, img))
            report.append({"page": name, "engine": state[key_id].get("engine", "cache"),
                           "sec": 0.0, "chroma": round(chroma_energy(img), 2)})
            print(f"  [{i}/{total}] {name} 命中缓存")
            continue

        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        color = eng.colorize(gray, args.line_mode, args.strength)
        engine_used = "local"

        if want_gpt and key and i in gpt_sel:
            try:
                up = gpt_polish(bgr, color, key, args)
                if up is not None:
                    color, engine_used = up, "gpt"
                    gpt_ok.append((name, color))
                    gpt_stats.append(ab_stats(color))
            except Exception as e:  # noqa: BLE001
                emsg = str(e)
                flag = "moderation" if "moderation" in emsg.lower() or "safety" in emsg.lower() else type(e).__name__
                print(f"      gpt 未成（{flag}）→ 保留本地结果")
                report.append({"page": name, "engine": "local", "gpt_fail": flag})

        if args.harmonize > 0 and engine_used == "local" and gpt_stats:
            ref_m = np.median(np.stack([s[0] for s in gpt_stats]), 0)
            ref_s = np.median(np.stack([s[1] for s in gpt_stats]), 0)
            color = harmonize(color, ref_m, ref_s, args.harmonize)

        cv2.imwrite(str(cached), color)
        state[key_id] = {"done": True, "engine": engine_used, "sec": round(time.time() - t0, 2)}
        state_p.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
        results.append((name, color))
        report.append({"page": name, "engine": engine_used,
                       "sec": round(time.time() - t0, 2), "chroma": round(chroma_energy(color), 2)})
        print(f"  [{i}/{total}] {name}  {engine_used}  {time.time() - t0:.1f}s  "
              f"chroma={chroma_energy(color):.1f}")

    # 第二遍：用 gpt 页的色调给本地页做归一（即使 gpt 页比本地页跑得晚）
    if args.harmonize > 0 and gpt_stats:
        ref_m = np.median(np.stack([s[0] for s in gpt_stats]), 0)
        ref_s = np.median(np.stack([s[1] for s in gpt_stats]), 0)
        fixed = []
        for name, img in results:
            local_only = state.get(name, {}).get("engine") == "local"
            fixed.append((name, harmonize(img, ref_m, ref_s, args.harmonize) if local_only else img))
        for name, img in fixed:
            if state.get(name, {}).get("engine") == "local":
                cv2.imwrite(str(outdir / f"{name}_color.png"), img)
        results = fixed
        print(f"[*] 色调归一：{len(results) - len(gpt_ok)} 页 → {len(gpt_ok)} 页 gpt 基准")

    contact_sheet(results, outdir / "contact_sheet.jpg")
    cbz = package(results, outdir / (src.stem or "book"))
    with open(outdir / "report.csv", "w", encoding="utf-8-sig", newline="") as f:
        import csv as _csv
        wr = _csv.DictWriter(f, fieldnames=["page", "engine", "sec", "chroma", "gpt_fail"])
        wr.writeheader()
        for r in report:
            wr.writerow({k: r.get(k, "") for k in wr.fieldnames})
    print(f"\n[DONE] {len(results)} 页 -> {outdir}")
    print(f"    CBZ: {cbz}\n    PDF: {cbz.with_suffix('.pdf')}\n    联系表: {outdir/'contact_sheet.jpg'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
