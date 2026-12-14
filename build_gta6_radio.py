# -*- coding: utf-8 -*-
"""
在既有曲目表基础上做增量修补（原生成脚本因编码往返损坏，已改为以 CSV 为基线）。

用法：
    python build_gta6_radio.py                 # 读基线，写 GTA6_radio_tracklist_zh.csv
    python build_gta6_radio.py out.csv         # 指定输出名

基线：GTA6_radio_tracklist_zh.csv（141 行 / 18 台）
本次新增：Flash FM（闪电 FM）+ The Weeknd《Wanderlust》
"""
import csv
import sys

BASE = "GTA6_radio_tracklist_zh.csv"
OUT = sys.argv[1] if len(sys.argv) > 1 else BASE

# 待插入的行：(中文台名, 英文台名, 名称依据, 曲目, 艺人, 来源, 状态)
EXTRA = [
    ("闪电 FM", "Flash FM", "官方简中", "Wanderlust", "The Weeknd",
     "portalrapmais.com / ew.com", "ok"),
]

# 插到该台之后（保持按台聚拢）
AFTER = "罪恶都市说唱电台"


def main():
    with open(BASE, newline="", encoding="utf-8-sig") as f:
        rows = list(csv.reader(f))
    header, body = rows[0], rows[1:]

    # 插到该台整块之后：取该台最后一次出现的位置
    idx = max(i for i, r in enumerate(body) if r[0] == AFTER)
    out = [list(r) for r in body[:idx + 1]] + [list(x) for x in EXTRA] + [list(r) for r in body[idx + 1:]]

    with open(OUT, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(out)

    stations = []
    for r in out:
        if r[0] not in stations:
            stations.append(r[0])
    print(f"rows={len(out)} stations={len(stations)}")
    print("stations:", " / ".join(stations))


if __name__ == "__main__":
    main()
