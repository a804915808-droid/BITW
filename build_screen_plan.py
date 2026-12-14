# -*- coding: utf-8 -*-
"""福建杂技团外置大屏（固定点位）投放排期表 —— 每周 1 次。"""
import datetime as dt
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.formatting.rule import FormulaRule
from openpyxl.worksheet.datavalidation import DataValidation

TITLE = "2026年11月 福建杂技团投放排期表（前台 / 大堂 / 大屏）"
SUB = "投放位置：前台 · 大堂 · 大屏（固定三个点位）　|　频次：每周 1 次　|　三处同步投放"
HEADERS = ["日期（几月几号）", "星期", "是否投放", "投放位置", "说明原因"]
WEEKDAY_CN = {0: "周一", 1: "周二", 2: "周三", 3: "周四", 4: "周五", 5: "周六", 6: "周日"}

PLACE = "前台、大堂、大屏"
# 2026-11-01 是周日，按每周日排期；日期 -> (是否投放, 原因)
PLAN = {
    1:  ("√", "首周投放，前台台卡、大堂展架、大屏视频三处同步上线，覆盖入场与散场客流"),
    8:  ("√", "每周固定投放 1 次，三处同步：前台咨询引导、大堂形象展示、大屏循环播放"),
    15: ("√", "每周固定投放 1 次，配合新剧目宣传，三处物料同步换新"),
    22: ("×", "场地被活动占用，本周停投 1 次"),
    29: ("√", "每周固定投放 1 次，月末档期收尾，三处保持投放"),
}

wb = Workbook()
ws = wb.active
ws.title = "投放排期表"

thin = Side(style="thin", color="BFBFBF")
border = Border(left=thin, right=thin, top=thin, bottom=thin)

# 标题
ws.merge_cells("A1:E1")
t = ws["A1"]
t.value = TITLE
t.font = Font(name="微软雅黑", size=16, bold=True, color="FFFFFF")
t.fill = PatternFill("solid", fgColor="1F4E79")
t.alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[1].height = 40

# 副标题：点位 / 频次
ws.merge_cells("A2:E2")
st = ws["A2"]
st.value = SUB
st.font = Font(name="微软雅黑", size=10, color="1F4E79")
st.fill = PatternFill("solid", fgColor="DDEBF7")
st.alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[2].height = 26

# 表头
HDR = 3
for col, text in enumerate(HEADERS, start=1):
    c = ws.cell(row=HDR, column=col, value=text)
    c.font = Font(name="微软雅黑", size=11, bold=True, color="FFFFFF")
    c.fill = PatternFill("solid", fgColor="2E75B6")
    c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    c.border = border
ws.row_dimensions[HDR].height = 32

# 数据
start = HDR + 1
rows = 0
for date_day, (flag, reason) in sorted(PLAN.items()):
    d = dt.date(2026, 11, date_day)
    r = start + rows
    rows += 1
    values = [f"11月{date_day}日", WEEKDAY_CN[d.weekday()], flag, PLACE if flag == "√" else "—", reason]
    for col, v in enumerate(values, start=1):
        c = ws.cell(row=r, column=col, value=v)
        c.border = border
        c.font = Font(name="微软雅黑", size=10)
        if col in (1, 2, 3):
            c.alignment = Alignment(horizontal="center", vertical="center")
        elif col == 4:
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        else:
            c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    ws.row_dimensions[r].height = 44

end = start + rows - 1

# 下拉 + 条件格式
dv = DataValidation(type="list", formula1='"√,×"', allow_blank=True, showErrorMessage=True)
dv.errorTitle = "输入有误"
dv.error = "请选择 √（投放）或 ×（不投放）"
ws.add_data_validation(dv)
dv.add(f"C{start}:C{end}")

rng = f"C{start}:C{end}"
ws.conditional_formatting.add(rng, FormulaRule(formula=[f'$C{start}="√"'],
    fill=PatternFill("solid", fgColor="C6EFCE"), font=Font(color="006100", bold=True)))
ws.conditional_formatting.add(rng, FormulaRule(formula=[f'$C{start}="×"'],
    fill=PatternFill("solid", fgColor="FFC7CE"), font=Font(color="9C0006", bold=True)))

# 统计
s = end + 2
ws.cell(row=s, column=1, value="本月统计").font = Font(name="微软雅黑", size=11, bold=True, color="1F4E79")
stats = [
    ("计划投放次数", f'=COUNTIF({rng},"√")', "0"),
    ("停投次数", f'=COUNTIF({rng},"×")', "0"),
    ("执行率", f'=IF(COUNTA({rng})=0,"",(COUNTIF({rng},"√")/COUNTA({rng})))', "0.0%"),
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

# 列宽 / 视图
for col, w in {"A": 18, "B": 8, "C": 11, "D": 24, "E": 56}.items():
    ws.column_dimensions[col].width = w
ws.freeze_panes = f"A{start}"
ws.sheet_view.showGridLines = False
ws.page_setup.orientation = "landscape"
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 1
ws.sheet_properties.pageSetUpPr.fitToPage = True
ws.print_title_rows = "1:3"

# 说明页
ws2 = wb.create_sheet("填写说明")
ws2.sheet_view.showGridLines = False
ws2.column_dimensions["A"].width = 4
ws2.column_dimensions["B"].width = 96
h = ws2["B2"]
h.value = "填写说明"
h.font = Font(name="微软雅黑", size=14, bold=True, color="1F4E79")

lines = [
    ("位置", "前台（台卡 / 折页）、大堂（展架 / 易拉宝）、大屏（视频 / 海报），三个月固定点位，每周一次三处同步。"),
    ("频次", "每周 1 次，一次 = 当天三处一起上线并保持一周；不再是每天投放。"),
    ("日期", "按“几月几号”填，本月按每周日排（11/1、8、15、22、29 共 5 次）。"),
    ("打钩", "√ = 本周照常投放；× = 本周停投，必须在“说明原因”里写清为什么。"),
    ("统计", "底部“计划投放次数 / 停投次数 / 执行率”自动计算，改 C 列后自动更新。"),
]
row = 4
for k, v in lines:
    kc = ws2.cell(row=row, column=1, value=k)
    kc.font = Font(name="微软雅黑", size=10, bold=True)
    kc.alignment = Alignment(horizontal="right", vertical="top")
    vc = ws2.cell(row=row, column=2, value=v)
    vc.font = Font(name="微软雅黑", size=10)
    vc.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    ws2.row_dimensions[row].height = 34
    row += 1

row += 1
p = ws2.cell(row=row, column=2, value="换星期几投放？")
p.font = Font(name="微软雅黑", size=11, bold=True, color="1F4E79")
row += 1
for item in ["改 A 列日期即可（如改成每周六：11/7、14、21、28）",
             "同一周只保留 1 行，删掉多余行，统计公式按 C 列范围自动套用"]:
    c = ws2.cell(row=row, column=2, value="· " + item)
    c.font = Font(name="微软雅黑", size=10)
    c.alignment = Alignment(horizontal="left", vertical="center")
    row += 1

out = "2026年11月福建杂技团投放排期表.xlsx"
wb.save(out)
print("saved:", out)


