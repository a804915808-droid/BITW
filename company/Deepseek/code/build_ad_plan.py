# -*- coding: utf-8 -*-
"""生成 2026 年 11 月广告投放排期表（✓ 投放 / × 不投放 + 原因）。"""
import datetime as dt
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.formatting.rule import FormulaRule
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.utils import get_column_letter

TITLE = "2026年11月 广告投放排期表"
HEADERS = ["日期（几月几号）", "星期", "是否投放", "投放位置", "说明原因"]

WEEKDAY_CN = {0: "周一", 1: "周二", 2: "周三", 3: "周四", 4: "周五", 5: "周六", 6: "周日"}

PLACEMENTS = [
    "朋友圈 + 抖音",
    "小红书 + 视频号",
    "抖音信息流",
    "朋友圈 + 线下门店",
    "美团 + 大众点评",
    "抖音 + 快手",
]
REASONS = [
    "常规日投放，维持日常曝光",
    "新品预热，重点投放",
    "活动引流，扩大触达人群",
    "会员日，定向老客户",
    "大促延续，保持热度",
    "测试新素材，小额试投",
]
# 特殊日期覆盖：日期 -> (是否投放, 投放位置, 原因)
SPECIAL = {
    11: ("√", "抖音 + 天猫旗舰店", "双11大促，全天加投，冲销量"),
    17: ("×", "—", "竞品集中投放，避开高峰，暂停一天"),
    25: ("×", "—", "素材待更新，暂缓上线"),
}

wb = Workbook()
ws = wb.active
ws.title = "投放排期表"

thin = Side(style="thin", color="BFBFBF")
border = Border(left=thin, right=thin, top=thin, bottom=thin)

# ---------- 标题 ----------
ws.merge_cells("A1:E1")
title_cell = ws["A1"]
title_cell.value = TITLE
title_cell.font = Font(name="微软雅黑", size=16, bold=True, color="FFFFFF")
title_cell.fill = PatternFill("solid", fgColor="1F4E79")
title_cell.alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[1].height = 38

# ---------- 表头 ----------
for col, text in enumerate(HEADERS, start=1):
    c = ws.cell(row=2, column=col, value=text)
    c.font = Font(name="微软雅黑", size=11, bold=True, color="FFFFFF")
    c.fill = PatternFill("solid", fgColor="2E75B6")
    c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    c.border = border
ws.row_dimensions[2].height = 34

# ---------- 数据 ----------
start_row = 3
place_i = 0
reason_i = 0
for d in range(1, 31):
    date = dt.date(2026, 11, d)
    row = start_row + d - 1
    is_weekend = date.weekday() >= 5

    if d in SPECIAL:
        flag, place, reason = SPECIAL[d]
    elif is_weekend:
        flag, place, reason = "×", "—", "周末暂停投放，预算留到工作日"
    else:
        flag, place, reason = "√", PLACEMENTS[place_i % len(PLACEMENTS)], REASONS[reason_i % len(REASONS)]
        place_i += 1
        reason_i += 1

    values = [f"11月{d}日", WEEKDAY_CN[date.weekday()], flag, place, reason]
    for col, v in enumerate(values, start=1):
        c = ws.cell(row=row, column=col, value=v)
        c.border = border
        c.font = Font(name="微软雅黑", size=10)
        if col in (1, 2, 3):
            c.alignment = Alignment(horizontal="center", vertical="center")
        elif col == 4:
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        else:
            c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    # 周末整行浅灰底，便于区分
    if is_weekend:
        for col in range(1, 6):
            ws.cell(row=row, column=col).fill = PatternFill("solid", fgColor="F2F2F2")
    ws.row_dimensions[row].height = 24

end_row = start_row + 29

# ---------- 下拉选项 + 条件格式 ----------
dv = DataValidation(type="list", formula1='"√,×"', allow_blank=True, showErrorMessage=True)
dv.errorTitle = "输入有误"
dv.error = "请选择 √（投放）或 ×（不投放）"
ws.add_data_validation(dv)
dv.add(f"C{start_row}:C{end_row}")

rng = f"C{start_row}:C{end_row}"
ws.conditional_formatting.add(
    rng,
    FormulaRule(formula=[f'$C{start_row}="√"'],
                 fill=PatternFill("solid", fgColor="C6EFCE"),
                 font=Font(color="006100", bold=True)),
)
ws.conditional_formatting.add(
    rng,
    FormulaRule(formula=[f'$C{start_row}="×"'],
                 fill=PatternFill("solid", fgColor="FFC7CE"),
                 font=Font(color="9C0006", bold=True)),
)

# ---------- 统计 ----------
s = end_row + 2
ws.cell(row=s, column=1, value="本月统计").font = Font(name="微软雅黑", size=11, bold=True, color="1F4E79")
stats = [
    ("投放天数", f'=COUNTIF({rng},"√")', "0"),
    ("未投放天数", f'=COUNTIF({rng},"×")', "0"),
    ("投放率", f'=IF(COUNTA({rng})=0,"",(COUNTIF({rng},"√")/COUNTA({rng})))', "0.0%"),
]
for i, (label, formula, fmt) in enumerate(stats, start=1):
    r = s + i
    lc = ws.cell(row=r, column=1, value=label)
    lc.font = Font(name="微软雅黑", size=10, bold=True)
    lc.fill = PatternFill("solid", fgColor="DDEBF7")
    lc.alignment = Alignment(horizontal="center", vertical="center")
    lc.border = border
    vc = ws.cell(row=r, column=2, value=formula)
    vc.font = Font(name="微软雅黑", size=10, bold=True)
    vc.alignment = Alignment(horizontal="center", vertical="center")
    vc.border = border
    vc.number_format = fmt
    ws.row_dimensions[r].height = 22

# ---------- 列宽 / 视图 / 打印 ----------
widths = {"A": 20, "B": 8, "C": 11, "D": 28, "E": 46}
for col, w in widths.items():
    ws.column_dimensions[col].width = w
ws.freeze_panes = "A3"
ws.sheet_view.showGridLines = False
ws.page_setup.orientation = "landscape"
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 1
ws.sheet_properties.pageSetUpPr.fitToPage = True
ws.print_title_rows = "1:2"

# ---------- 说明页 ----------
ws2 = wb.create_sheet("填写说明")
ws2.sheet_view.showGridLines = False
ws2.column_dimensions["A"].width = 4
ws2.column_dimensions["B"].width = 96

ws2.merge_cells("B2:B2")
h = ws2["B2"]
h.value = "填写说明"
h.font = Font(name="微软雅黑", size=14, bold=True, color="1F4E79")

lines = [
    ("打钩", "√ = 当天有投放；× = 当天不投放。C 列已设下拉选项，直接点选即可。"),
    ("原因", "每一个 × 都要在“说明原因”里写清为什么停投（周末、预算、素材、竞品等）。"),
    ("位置", "√ 的日期必须填投放位置，可多选叠加，例如“朋友圈 + 抖音”。"),
    ("日期", "按“几月几号”填写，本月已列到 11月30日；换月份时整体替换日期即可。"),
    ("统计", "底部“投放天数 / 未投放天数 / 投放率”自动计算，改动 C 列后自动更新。"),
]
row = 4
for k, v in lines:
    kc = ws2.cell(row=row, column=1, value=k)
    ws2.merge_cells(start_row=row, start_column=1, end_row=row, end_column=1)
    kc.font = Font(name="微软雅黑", size=10, bold=True)
    kc.alignment = Alignment(horizontal="right", vertical="top")
    vc = ws2.cell(row=row, column=2, value=v)
    vc.font = Font(name="微软雅黑", size=10)
    vc.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    ws2.row_dimensions[row].height = 34
    row += 1

row += 1
p = ws2.cell(row=row, column=2, value="常用投放位置（可在 D 列直接选用或改写）")
p.font = Font(name="微软雅黑", size=11, bold=True, color="1F4E79")
row += 1
for item in PLACEMENTS + ["线下门店海报/易拉宝", "抖音 + 天猫旗舰店"]:
    c = ws2.cell(row=row, column=2, value="· " + item)
    c.font = Font(name="微软雅黑", size=10)
    c.alignment = Alignment(horizontal="left", vertical="center")
    row += 1

out = "2026年11月广告投放排期表.xlsx"
wb.save(out)
print("saved:", out)

