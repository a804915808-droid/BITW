#!/usr/bin/env python3
"""Manga colorizer runner (ONNX, CPU/GPU). Wraps the Manga Light Colorizer V6 model
and adds a lines-preserving post-process: chroma comes from the model, luminance
can be blended back from the original B&W page so line art / screentone stay crisp.

Usage:
    python run.py --input page.jpg
    python run.py --input ./pages/ --out ./colored/ --infer-size 768
    python run.py --input page.jpg --line-mode keep   # sharpest lines
"""
import argparse
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}


def make_session(path, device):
    providers = ["CPUExecutionProvider"]
    if device == "cuda":
        providers = ["CUDAExecutionProvider", "CPUExecutionProvider"]
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    sess = ort.InferenceSession(str(path), so, providers=providers)
    return sess, sess.get_providers()[0]


def sam_features(sess, L_norm):
    L01 = (L_norm + 1.0) / 2.0
    L1024 = cv2.resize(L01, (1024, 1024), interpolation=cv2.INTER_LINEAR)
    rgb = np.stack([L1024] * 3, axis=0)[np.newaxis].astype(np.float32)
    out = sess.run(None, {"rgb_input": rgb})
    return out[0], out[1]


def colorize(sess, L_bw, s0, s1):
    L_norm = L_bw.astype(np.float32) / 127.5 - 1.0
    feeds = {
        "L_bw": L_norm[np.newaxis, np.newaxis, :, :],
        "sam_level0": s0,
        "sam_level1": s1,
        "wd14_embedding": np.zeros((1, 1024), dtype=np.float32),
    }
    rgb = sess.run(None, feeds)[0][0].transpose(1, 2, 0)
    return np.clip((rgb + 1.0) * 127.5, 0, 255).astype(np.uint8)


def restore_lines(color_rgb, gray, mode, strength):
    """mode: off | blend | keep.  Chroma always from the model."""
    if mode == "off":
        return color_rgb
    lab = cv2.cvtColor(color_rgb, cv2.COLOR_RGB2LAB)
    L_model = lab[..., 0].astype(np.float32)
    L_orig = gray.astype(np.float32)
    lab[..., 0] = L_orig if mode == "keep" else (strength * L_orig + (1 - strength) * L_model)
    return cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)


def side_by_side(gray, color_rgb, out_path, max_h=1600):
    h, w = gray.shape[:2]
    left = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    right = cv2.cvtColor(color_rgb, cv2.COLOR_RGB2BGR)
    gap = np.full((h, 24, 3), 255, np.uint8)
    canvas = np.hstack([left, gap, right])
    if canvas.shape[0] > max_h:
        s = max_h / canvas.shape[0]
        canvas = cv2.resize(canvas, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    cv2.imwrite(str(out_path), canvas, [cv2.IMWRITE_JPEG_QUALITY, 92])


def process(path, gen, sam, out_dir, infer_size, line_mode, strength):
    t0 = time.time()
    gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        raise ValueError(f"cannot read {path}")
    H, W = gray.shape
    L = cv2.resize(gray, (infer_size, infer_size), interpolation=cv2.INTER_AREA)

    if sam is not None:
        L_norm = L.astype(np.float32) / 127.5 - 1.0
        s0, s1 = sam_features(sam, L_norm)
    else:
        s0 = np.zeros((1, 256, infer_size // 16, infer_size // 16), np.float32)
        s1 = np.zeros((1, 256, infer_size // 32, infer_size // 32), np.float32)

    rgb = colorize(gen, L, s0, s1)
    rgb = cv2.resize(rgb, (W, H), interpolation=cv2.INTER_LANCZOS4)
    rgb = restore_lines(rgb, gray, line_mode, strength)

    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / (path.stem + "_color.png")
    cv2.imwrite(str(out_path), cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    if ARGS.compare:
        side_by_side(gray, rgb, out_dir / (path.stem + "_compare.jpg"))
    return out_path, time.time() - t0


def main():
    global ARGS
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True, help="image file or folder")
    p.add_argument("--out", default=str(HERE / "output"))
    p.add_argument("--gen", default=str(HERE / "models" / "v6_generator.onnx"))
    p.add_argument("--sam", default=str(HERE / "models" / "v6_sam_encoder.onnx"))
    p.add_argument("--no-sam", action="store_true")
    p.add_argument("--infer-size", type=int, default=768)
    p.add_argument("--device", default="cpu", choices=["cpu", "cuda"])
    p.add_argument("--line-mode", default="blend", choices=["off", "blend", "keep"])
    p.add_argument("--strength", type=float, default=0.7, help="line-mode=blend weight of original luminance")
    p.add_argument("--compare", action="store_true", help="also write before/after jpg")
    ARGS = p.parse_args()

    gen, prov = make_session(ARGS.gen, ARGS.device)
    print(f"generator: {ARGS.gen} [{prov}]")
    sam = None
    if not ARGS.no_sam and Path(ARGS.sam).exists():
        sam, sprov = make_session(ARGS.sam, ARGS.device)
        print(f"sam: {ARGS.sam} [{sprov}]")
    else:
        print("sam: disabled (zeros)")

    src = Path(ARGS.input)
    files = [src] if src.is_file() else sorted(f for f in src.iterdir() if f.suffix.lower() in IMG_EXT)
    out_dir = Path(ARGS.out)
    print(f"{len(files)} image(s) -> {out_dir}  infer={ARGS.infer_size} line={ARGS.line_mode}")
    for f in files:
        out, dt = process(f, gen, sam, out_dir, ARGS.infer_size, ARGS.line_mode, ARGS.strength)
        print(f"  {f.name} -> {out.name} ({dt:.2f}s)")


if __name__ == "__main__":
    main()
