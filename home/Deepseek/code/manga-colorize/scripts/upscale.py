"""把 GPT 产出的彩页放大回原页分辨率，并做轻微锐化补偿。

GPT-image 输出通常比原页小一圈（例：1060×1484 vs 1280×1791）。
因为线条本来就是模型重绘的、比原稿干净，LANCZOS 放大 + UnsharpMask 足够，
不需要额外的超分模型。

用法：
  python upscale.py --src a.png --out a_2x.png --width 1280 --height 1791
  python upscale.py --dir 目录 --out-dir 目标 --width 1280 --height 1791
"""
import argparse
import os
from PIL import Image, ImageFilter


def upscale(path, out_path, size, sharpen=True, percent=70):
    im = Image.open(path).convert("RGB")
    if im.size == size:
        return im.size, "unchanged"
    up = im.resize(size, Image.LANCZOS)
    if sharpen:
        up = up.filter(ImageFilter.UnsharpMask(radius=1.6, percent=percent, threshold=2))
    os.makedirs(os.path.dirname(os.path.abspath(out_path)) or ".", exist_ok=True)
    up.save(out_path)
    return im.size, f"-> {size[0]}x{size[1]}"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--src")
    p.add_argument("--out")
    p.add_argument("--dir")
    p.add_argument("--out-dir")
    p.add_argument("--width", type=int, required=True)
    p.add_argument("--height", type=int, required=True)
    p.add_argument("--no-sharpen", action="store_true")
    a = p.parse_args()
    size = (a.width, a.height)
    if a.dir:
        if not a.out_dir:
            raise SystemExit("--dir requires --out-dir")
        n = 0
        for f in sorted(os.listdir(a.dir)):
            if not f.lower().endswith((".png", ".jpg", ".jpeg")):
                continue
            old, msg = upscale(os.path.join(a.dir, f), os.path.join(a.out_dir, f),
                               size, not a.no_sharpen)
            print(f"{f:24s} {old[0]}x{old[1]} {msg}")
            n += 1
        print(f"done {n} files")
    else:
        old, msg = upscale(a.src, a.out, size, not a.no_sharpen)
        print(f"{a.src} {old[0]}x{old[1]} {msg}")


if __name__ == "__main__":
    main()
