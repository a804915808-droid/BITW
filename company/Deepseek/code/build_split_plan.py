# -*- coding: utf-8 -*-
"""福建杂技团投放排期表：前台 / 大堂 / 大屏 三列分开打钩（无星期列）。"""
import datetime as dt
import os
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.formatting.rule import FormulaRule
from openpyxl.worksheet.datavalidation import DataValidation

TITLE = "2026年11月 福建杂技团投放排期表（前台 / 大堂 / 大屏）"
SUB = "投放位置拆分为三列：√ = 该处投放，× = 该处不投放　|　频次：每周 1 次　|　“是否投放”列自动汇总"
HEADERS = ["日期（几月几号）", "前台", "大堂", "大屏", "是否投放", "说明原因"]

# 日期 -> (前台, 大堂, 大屏, 原因)
PLAN = {
    1:  ("√", "√", "√", "首周投放，前台台卡、大堂展架、大屏视频三处同步上线，覆盖入场与散场客流"),
    8:  ("√", "√", "√", "每周固定投放 1 次：前台咨询引导、大堂形象展示、大屏循环播放"),
    15: ("√", "√", "×", "大屏设备检修停一次，前台台卡、大堂展架照常投放"),
    22: ("×", "×", "×", "场地被活动整体占用，前台 / 大堂 / 大屏三处同时停投 1 次"),
    29: ("√", "√", "√", "每周固定投放 1 次，月末档期收尾，三处保持投放"),
}

wb = Workbook()
ws = wb.active
ws.title = "投放排期表"

thin = Side(style="thin", color="BFBFBF")
border = Border(left=thin, right=thin, top=thin, bottom=thin)
NCOL = len(HEADERS)
last_col = chr(ord("A") + NCOL - 1)  # F

# 标题
ws.merge_cells(f"A1:{last_col}1")
t = ws["A1"]
t.value = TITLE
t.font = Font(name="微软雅黑", size=16, bold=True, color="FFFFFF")
t.fill = PatternFill("solid", fgColor="1F4E79")
t.alignment = Alignment(horizontal="center", vertical="center")
ws.row_dimensions[1].height = 40

# 副标题
ws.merge_cells(f"A2:{last_col}2")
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

# 数据：B/C/D = 前台/大堂/大屏，E = 自动汇总
start = HDR + 1
for i, (day, (front, hall, screen, reason)) in enumerate(sorted(PLAN.items())):
    r = start + i
    summary = (f'=IF(COUNTA(B{r}:D{r})=0,"",IF(COUNTIF(B{r}:D{r},"√")=3,"√",'
               f'IF(COUNTIF(B{r}:D{r},"√")=0,"×","部分")))')
    values = [f"11月{day}日", front, hall, screen, summary, reason]
    for col, v in enumerate(values, start=1):
        c = ws.cell(row=r, column=col, value=v)
        c.border = border
        c.font = Font(name="微软雅黑", size=10)
        if col <= 5:
            c.alignment = Alignment(horizontal="center", vertical="center")
        else:
            c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    ws.row_dimensions[r].height = 46

end = start + len(PLAN) - 1

# 下拉选项（三列）+ 条件格式
dv = DataValidation(type="list", formula1='"√,×"', allow_blank=True, showErrorMessage=True)
dv.errorTitle = "输入有误"
dv.error = "请选择 √（投放）或 ×（不投放）"
ws.add_data_validation(dv)
dv.add(f"B{start}:D{end}")

def cf(rng, key, fill, color):
    first = rng.split(":")[0]
    ws.conditional_formatting.add(
        rng, FormulaRule(formula=[f'{first}="{key}"'],
                         fill=PatternFill("solid", fgColor=fill),
                         font=Font(color=color, bold=True)))

for col in ("B", "C", "D"):
    rng = f"{col}{start}:{col}{end}"
    cf(rng, "√", "C6EFCE", "006100")
    cf(rng, "×", "FFC7CE", "9C0006")

fr = f"E{start}:E{end}"
cf(fr, "√", "C6EFCE", "006100")
cf(fr, "×", "FFC7CE", "9C0006")
cf(fr, "部分", "FFEB9C", "9C6500")

# 统计
s = end + 2
ws.cell(row=s, column=1, value="本月统计").font = Font(name="微软雅黑", size=11, bold=True, color="1F4E79")
stats = [
    ("前台投放次数", f'=COUNTIF(B{start}:B{end},"√")', "0"),
    ("大堂投放次数", f'=COUNTIF(C{start}:C{end},"√")', "0"),
    ("大屏投放次数", f'=COUNTIF(D{start}:D{end},"√")', "0"),
    ("三处全投周数", f'=COUNTIF(E{start}:E{end},"√")', "0"),
    ("部分投放周数", f'=COUNTIF(E{start}:E{end},"部分")', "0"),
    ("整周停投周数", f'=COUNTIF(E{start}:E{end},"×")', "0"),
]
for j, (label, formula, fmt) in enumerate(stats, start=1):
    r = s + j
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
for col, w in {"A": 18, "B": 10, "C": 10, "D": 10, "E": 11, "F": 56}.items():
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
    ("三列", "前台、大堂、大屏各占一列，分别打钩：√ = 当天该处投放，× = 该处不投放。"),
    ("汇总", "“是否投放”列由公式自动汇总：三处都 √ = √；三处都 × = ×；有投有停 = “部分”（黄色）。"),
    ("原因", "凡是有 × 的，都要在“说明原因”里写清是哪一处、为什么没投（设备、场地、物料等）。"),
    ("日期", "按“几月几号”填，本月按每周日排（11/1、8、15、22、29 共 5 次）。"),
    ("统计", "底部按点位分别统计投放次数，并统计全投 / 部分 / 停投的周数，改表后自动更新。"),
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
p = ws2.cell(row=row, column=2, value="三处物料对应关系")
p.font = Font(name="微软雅黑", size=11, bold=True, color="1F4E79")
row += 1
for item in ["前台：台卡、折页、票务提示", "大堂：易拉宝、展架、剧目海报", "大屏：宣传视频、海报轮播"]:
    c = ws2.cell(row=row, column=2, value="· " + item)
    c.font = Font(name="微软雅黑", size=10)
    c.alignment = Alignment(horizontal="left", vertical="center")
    row += 1

out = "2026年11月福建杂技团投放排期表-分点位.xlsx"
try:
    wb.save(out)
except PermissionError:
    out = "2026年11月福建杂技团投放排期表-分点位-v2.xlsx"
    wb.save(out)
print("saved:", out)
print("abspath:", os.path.abspath(out))
