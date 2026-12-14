#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
manga_colorize_gptimage.py —— 黑白漫画上色流水线（gpt-image-1 /images/edits）

设计要点：
  1. 对话框文字不进模型：用 OCR 框出文字区并涂平，模型只看到"无字"的画面。
  2. 线条与对白由本地合成保证还原：multiply(原始灰阶, 模型出的平涂色)，
     最后再把原始气泡像素贴回。→ 气泡不需要删除，也不会被重绘成乱码。
  3. mask 只作为"别动这里"的提示（transparent = 可编辑），真正的还原靠合成。

依赖：numpy, opencv-python, pillow, rapidocr_onnxruntime（OCR 可选）+ OPENAI_API_KEY
用法：
  set OPENAI_API_KEY=sk-...
  python manga_colorize_gptimage.py pages/ -o out/ --quality high --moderation low
  python manga_colorize_gptimage.py page.png -o out/ --no-ocr          # 无 OCR，手给框
  python manga_colorize_gptimage.py page.png -o out/ --boxes boxes.json
boxes.json 格式：{"page.png": [[x1,y1,x2,y2], ...]}   # 像素坐标，自动外扩
"""

import argparse
import base64
import json
import mimetypes
import os
import sys
import uuid
import urllib.error
import urllib.request
from pathlib import Path

import cv2
import numpy as np

API_URL = "https://api.openai.com/v1/images/edits"
SUPPORTED = {(1024, 1024), (1536, 1024), (1024, 1536)}

PROMPT = (
    "Colorize this black-and-white manga page.\n"
    "Output: FLAT CEL-SHADED COLOR FILLS ONLY, as a clean digital color pass.\n"
    "Do NOT draw any text, letters, speech balloons, captions, sound effects, borders or panel frames.\n"
    "Do NOT add, remove or move any line art, character, panel or object. Keep the exact same composition, "
    "panel layout, pose, camera angle and blank white areas blank.\n"
    "Style: modern manga colorization, soft cel shading, one light source from the upper left, "
    "warm daylight palette, saturated but natural skin tones, distinct but harmonious character palettes, "
    "detailed background colors consistent with a daytime scene.\n"
    "Color every region. Leave no area of the page uncolored except regions that are pure white paper."
)


# ---------------------------------------------------------------- basic io
def imread_any(p: Path) -> np.ndarray:
    data = np.fromfile(str(p), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise SystemExit(f"[!] 读不出图片: {p}")
    return img


def imwrite_any(p: Path, img: np.ndarray) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    ext = p.suffix.lower() or ".png"
    ok, buf = cv2.imencode(ext, img)
    if not ok:
        raise SystemExit(f"[!] 写不出图片: {p}")
    buf.tofile(str(p))


def png_bytes(img: np.ndarray) -> bytes:
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise SystemExit("[!] PNG 编码失败")
    return buf.tobytes()


# ---------------------------------------------------------------- text / bubble mask
_OCR = None


def ocr_boxes(bgr: np.ndarray) -> list[list[int]]:
    """RapidOCR 检测文字框，返回 [x1,y1,x2,y2] 列表。失败则返回空。"""
    global _OCR
    try:
        if _OCR is None:
            from rapidocr_onnxruntime import RapidOCR
            _OCR = RapidOCR()
    except Exception as e:  # noqa: BLE001
        print(f"[!] OCR 不可用，跳过文字检测：{e}")
        return []
    try:
        res, _ = _OCR(bgr)
    except Exception as e:  # noqa: BLE001
        print(f"[!] OCR 推理失败，跳过：{e}")
        return []
    out = []
    for item in res or []:
        box = np.asarray(item[0], dtype=np.float32).reshape(-1, 2)
        x1, y1 = box.min(axis=0)
        x2, y2 = box.max(axis=0)
        out.append([int(x1), int(y1), int(x2), int(y2)])
    return out


def boxes_to_mask(shape, boxes, pad_ratio=0.22) -> np.ndarray:
    """文字框 → 覆盖掩膜(uint8 0/255)，按框尺寸外扩，兼顾气泡内留白。"""
    h, w = shape[:2]
    mask = np.zeros((h, w), np.uint8)
    for x1, y1, x2, y2 in boxes:
        bw, bh = max(1, x2 - x1), max(1, y2 - y1)
        px, py = int(bw * pad_ratio) + 4, int(bh * pad_ratio) + 4
        cv2.rectangle(mask, (max(0, x1 - px), max(0, y1 - py)),
                      (min(w - 1, x2 + px), min(h - 1, y2 + py)), 255, -1)
    return mask


def detect_bubbles(bgr: np.ndarray) -> np.ndarray:
    """启发式补漏：大块纯白 + 内含黑色小连通域 = 疑似气泡内部。仅用于兜底保护。"""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    white = (gray > 240).astype(np.uint8) * 255
    n, lab, stats, _ = cv2.connectedComponentsWithStats(white, 8)
    h, w = gray.shape
    protect = np.zeros((h, w), np.uint8)
    for i in range(1, n):
        x, y, ww, hh, area = stats[i]
        if area < 0.002 * h * w or area > 0.25 * h * w:
            continue
        ar = ww / max(1, hh)
        if not (0.4 < ar < 3.0):
            continue
        inner = gray[y:y + hh, x:x + ww]
        dark = np.count_nonzero(inner < 90)
        if 0.002 * inner.size < dark < 0.12 * inner.size:  # 有字但很空
            protect[y:y + hh, x:x + ww] = 255
    return protect


def blank_out(bgr: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """把文字区涂成纸白（局部中位数），让模型看不到台词。"""
    out = bgr.copy()
    if np.count_nonzero(mask) == 0:
        return out
    paper = int(np.median(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY))) or 250
    paper = max(paper, 200)
    out[mask > 0] = (paper, paper, paper)
    return out


# ---------------------------------------------------------------- sizing
def pad_to_supported(bgr: np.ndarray) -> tuple[np.ndarray, tuple[int, int, int, int]]:
    h, w = bgr.shape[:2]
    ar = w / h
    if ar >= 1.35:
        tw, th = 1536, 1024
    elif ar <= 0.74:
        tw, th = 1024, 1536
    else:
        tw, th = 1024, 1024
    scale = min(tw / w, th / h)
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
    resized = cv2.resize(bgr, (nw, nh), interpolation=interp)
    canvas = np.full((th, tw, 3), 255, np.uint8)
    ox, oy = (tw - nw) // 2, (th - nh) // 2
    canvas[oy:oy + nh, ox:ox + nw] = resized
    return canvas, (ox, oy, nw, nh)


def unpad(img: np.ndarray, rect, out_wh) -> np.ndarray:
    ox, oy, nw, nh = rect
    crop = img[oy:oy + nh, ox:ox + nw]
    return cv2.resize(crop, out_wh, interpolation=cv2.INTER_CUBIC)


# ---------------------------------------------------------------- multipart http
def _mp(fields: dict, files: dict) -> tuple[bytes, str]:
    boundary = "----dsh" + uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        if v is None:
            continue
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    for k, (fname, blob) in files.items():
        ctype = mimetypes.guess_type(fname)[0] or "application/octet-stream"
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"; filename=\"{fname}\"\r\n"
            f"Content-Type: {ctype}\r\n\r\n".encode() + blob + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def call_edit(image_pngs: list[bytes], mask_png: bytes | None, prompt: str, *,
              size: str, quality: str, moderation: str, fidelity: str,
              key: str, timeout: int = 240) -> dict:
    files = {f"image[{i}]": (f"img{i}.png", b) for i, b in enumerate(image_pngs)}
    if mask_png is not None:
        files["mask"] = ("mask.png", mask_png)
    fields = {
        "model": "gpt-image-1",
        "prompt": prompt,
        "n": "1",
        "size": size,
        "quality": quality,
        "moderation": moderation,
        "input_fidelity": fidelity,
        "output_format": "png",
        "background": "opaque",
    }
    body, ctype = _mp(fields, files)
    req = urllib.request.Request(API_URL, data=body, method="POST",
                                 headers={"Authorization": f"Bearer {key}", "Content-Type": ctype})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        payload = e.read().decode(errors="replace")
        try:
            j = json.loads(payload)
        except Exception:  # noqa: BLE001
            j = {"raw": payload}
        e.payload = payload  # 传给上层做降级判断
        print(f"[!] HTTP {e.code}: {json.dumps(j, ensure_ascii=False)[:600]}")
        raise


def b64_to_bgr(s: str) -> np.ndarray:
    return cv2.imdecode(np.frombuffer(base64.b64decode(s), np.uint8), cv2.IMREAD_COLOR)


# ---------------------------------------------------------------- composite
def multiply_composite(original_bgr: np.ndarray, color_bgr: np.ndarray) -> np.ndarray:
    """原始线稿 × 平涂色 → 线条/字迹像素级还原。"""
    if original_bgr.shape[:2] != color_bgr.shape[:2]:
        color_bgr = cv2.resize(color_bgr, (original_bgr.shape[1], original_bgr.shape[0]),
                               interpolation=cv2.INTER_CUBIC)
    a = original_bgr.astype(np.float32) / 255.0
    b = color_bgr.astype(np.float32) / 255.0
    return np.clip(a * b * 255.0, 0, 255).astype(np.uint8)


def restore_regions(result_bgr: np.ndarray, original_bgr: np.ndarray,
                    protect: np.ndarray, feather: int = 3) -> np.ndarray:
    """把保护区的原始像素（对白、气泡）贴回，边缘羽化。"""
    if np.count_nonzero(protect) == 0:
        return result_bgr
    if result_bgr.shape[:2] != original_bgr.shape[:2]:
        original_bgr = cv2.resize(original_bgr, (result_bgr.shape[1], result_bgr.shape[0]),
                                  interpolation=cv2.INTER_NEAREST)
        protect = cv2.resize(protect, (result_bgr.shape[1], result_bgr.shape[0]),
                             interpolation=cv2.INTER_NEAREST)
    a = cv2.GaussianBlur(protect, (0, 0), feather).astype(np.float32)[..., None] / 255.0
    out = result_bgr.astype(np.float32) * (1 - a) + original_bgr.astype(np.float32) * a
    return np.clip(out, 0, 255).astype(np.uint8)


# ---------------------------------------------------------------- per page
def process_page(path: Path, outdir: Path, key: str, args, manual_boxes) -> bool:
    bgr = imread_any(path)
    h, w = bgr.shape[:2]
    color = np.asarray(bgr, np.uint8)

    # 1) 文字/气泡定位
    boxes = list(manual_boxes or [])
    if not args.no_ocr:
        small = bgr
        s = 2048 / max(h, w)
        if s < 1:
            small = cv2.resize(bgr, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
        for x1, y1, x2, y2 in ocr_boxes(small):
            if s < 1:
                x1, y1, x2, y2 = [int(v / s) for v in (x1, y1, x2, y2)]
            boxes.append([x1, y1, x2, y2])

    text_mask = boxes_to_mask(bgr.shape, boxes, args.pad)
    protect = cv2.bitwise_or(text_mask, detect_bubbles(bgr) if args.protect_bubbles
                             else np.zeros_like(text_mask))
    print(f"    {path.name}: {w}x{h}, 文字框 {len(boxes)}，保护面积 {np.count_nonzero(protect)} px")

    # 2) 送模型的是"无字版"
    sent = blank_out(bgr, text_mask)
    sent_pad, rect = pad_to_supported(sent)

    # 3) mask：气泡区不透明 = 不要动（提示用，真正的还原靠合成）
    tm = np.zeros((h, w), np.uint8)
    if np.count_nonzero(protect):
        tm = cv2.dilate(protect, np.ones((args.pad_px * 2 + 1,) * 2, np.uint8))
    tm_pad, _ = pad_to_supported(cv2.cvtColor(tm, cv2.COLOR_GRAY2BGR))
    keep = cv2.cvtColor(tm_pad, cv2.COLOR_BGR2GRAY) > 10
    mask_rgba = np.zeros((*sent_pad.shape[:2], 4), np.uint8)
    mask_rgba[..., :3] = 0
    mask_rgba[..., 3] = 0                      # 默认透明 = 允许编辑
    mask_rgba[keep, 3] = 255                   # 气泡区不透明 = 禁止编辑
    ok, mbuf = cv2.imencode(".png", mask_rgba)
    if not ok:
        raise SystemExit("[!] mask 编码失败")

    # 4) 调 API（带重试阶梯）
    imgs = [png_bytes(sent_pad)]
    attempt_cfg = [
        dict(size=args.size, quality=args.quality, moderation=args.moderation, fidelity=args.fidelity),
        dict(size=args.size, quality=args.quality, moderation="low", fidelity="low"),
        dict(size=args.size, quality="medium", moderation="low", fidelity="low"),
    ]
    resp = None
    for i, cfg in enumerate(attempt_cfg, 1):
        try:
            print(f"    → 请求 #{i}: size={cfg['size']} quality={cfg['quality']} "
                  f"moderation={cfg['moderation']} fidelity={cfg['fidelity']}")
            resp = call_edit(imgs, mbuf.tobytes(), args.prompt, key=key, **cfg)
            break
        except urllib.error.HTTPError as e:
            msg = (getattr(e, "payload", "") or "").lower()
            retryable = e.code in (429, 500, 502, 503) or (
                e.code == 400 and any(k in msg for k in ("moderation", "safety", "blocked", "rejected")))
            print(f"    [{'~' if retryable else 'x'}] 第 {i} 次失败: code={e.code} "
                  f"{'可降级重试' if retryable else '不可重试'}")
            if not retryable:
                raise
            continue
    if resp is None:
        print("    [x] 三次都失败，跳过（继续下一张）")
        return False

    color_pad = b64_to_bgr(resp["data"][0]["b64_json"])
    color_img = unpad(color_pad, rect, (w, h))

    # 5) 合成：线稿 × 平涂色，再贴回气泡原始像素
    flat = multiply_composite(sent, color_img)      # 用无字版做底，避免双重字迹
    result = restore_regions(flat, color, protect)  # 恢复对白与气泡内部

    stem = path.stem
    imwrite_any(outdir / f"{stem}_color.png", result)
    imwrite_any(outdir / f"{stem}_raw.png", color_img)          # 模型原始输出，便于调参
    imwrite_any(outdir / f"{stem}_mask.png", cv2.cvtColor(tm, cv2.COLOR_GRAY2BGR))
    usage = resp.get("usage") or {}
    if usage:
        print(f"    用量: {usage}")
    return True


# ---------------------------------------------------------------- main
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("target", help="图片文件或目录")
    ap.add_argument("-o", "--outdir", default="out")
    ap.add_argument("--prompt", default=PROMPT)
    ap.add_argument("--size", default="1536x1024", choices=["1024x1024", "1536x1024", "1024x1536"])
    ap.add_argument("--quality", default="high", choices=["low", "medium", "high"])
    ap.add_argument("--moderation", default="low", choices=["auto", "low"])
    ap.add_argument("--fidelity", default="high", choices=["low", "high"])
    ap.add_argument("--pad", type=float, default=0.22, help="文字框外扩比例")
    ap.add_argument("--pad-px", type=int, default=6, help="mask 额外膨胀像素")
    ap.add_argument("--no-ocr", action="store_true")
    ap.add_argument("--protect-bubbles", action="store_true", default=True)
    ap.add_argument("--no-protect-bubbles", dest="protect_bubbles", action="store_false")
    ap.add_argument("--boxes", help="手工框 JSON: {文件名: [[x1,y1,x2,y2],...]}")
    args = ap.parse_args()

    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        print("[!] 先设置 OPENAI_API_KEY", file=sys.stderr)
        return 2

    manual = {}
    if args.boxes:
        manual = json.loads(Path(args.boxes).read_text(encoding="utf-8"))

    tgt = Path(args.target)
    outdir = Path(args.outdir)
    pages = sorted([tgt]) if tgt.is_file() else sorted(
        p for p in tgt.rglob("*") if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".bmp"})
    if not pages:
        print("[!] 没找到图片", file=sys.stderr)
        return 2

    ok = 0
    for p in pages:
        print(f"[*] {p}")
        try:
            if process_page(p, outdir, key, args, manual.get(p.name) or manual.get(str(p))):
                ok += 1
        except Exception as e:  # noqa: BLE001
            print(f"    [x] {type(e).__name__}: {e}")
    print(f"\n完成 {ok}/{len(pages)}，输出目录 {outdir.resolve()}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
