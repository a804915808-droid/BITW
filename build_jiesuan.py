# -*- coding: utf-8 -*-
"""生成简单的结算单（猫咪系列）。"""
import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.worksheet.properties import PageSetupProperties

OUT = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\out\结算单（猫咪系列）.xlsx"

ROWS = [
    ("2025.10.2", "小猫", 1, 59, 35.4),
    ("2025.11.28", "懒腰猫", 1, 66, 39.6),
    ("2026.2.22", "坐猫", 1, 89, 53.4),
]
QTY = sum(r[2] for r in ROWS)
TOTAL = round(sum(r[4] for r in ROWS), 2)
SETTLE_DATE = "2026-11-19"

thin = Side(style="thin", color="FF000000")
BOX = Border(left=thin, right=thin, top=thin, bottom=thin)
CENTER = Alignment(horizontal="center", vertical="center")
LEFT = Alignment(horizontal="left", vertical="center")
RIGHT = Alignment(horizontal="right", vertical="center")
WHITE = PatternFill("solid", fgColor="FFFFFFFF")

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "结算单"

# 列宽
for col, w in {"A": 16, "B": 22, "C": 10, "D": 12, "E": 14}.items():
    ws.column_dimensions[col].width = w

# 标题
ws.merge_cells("A1:E1")
c = ws["A1"]
c.value = "结  算  单"
c.font = Font(name="宋体", size=20, bold=True)
c.alignment = CENTER
c.fill = WHITE
ws.row_dimensions[1].height = 38

# 抬头
c = ws["A2"]
c.value = "结算单位（个人）："
c.font = Font(name="宋体", size=11)
c.alignment = LEFT

ws.merge_cells("D2:E2")
c = ws["D2"]
c.value = f"结算日期：{SETTLE_DATE}"
c.font = Font(name="宋体", size=11)
c.alignment = RIGHT
ws.row_dimensions[2].height = 26

# 表头
HEADERS = ("日期", "品名", "数量", "单价（元）", "结算价（元）")
for j, text in enumerate(HEADERS, start=1):
    cell = ws.cell(row=3, column=j, value=text)
    cell.font = Font(name="宋体", size=11, bold=True)
    cell.alignment = CENTER
    cell.border = BOX
    cell.fill = PatternFill("solid", fgColor="FFF2F2F2")
ws.row_dimensions[3].height = 28

# 明细
for i, rec in enumerate(ROWS):
    r = 4 + i
    for j, val in enumerate(rec, start=1):
        cell = ws.cell(row=r, column=j, value=val)
        cell.font = Font(name="宋体", size=11)
        cell.alignment = CENTER
        cell.border = BOX
        if j == 4:
            cell.number_format = "0.00"
        elif j == 5:
            cell.number_format = "0.00"
    ws.row_dimensions[r].height = 26

# 合计
total_row = 4 + len(ROWS)
ws.merge_cells(f"A{total_row}:B{total_row}")
c = ws[f"A{total_row}"]
c.value = "合计"
c.font = Font(name="宋体", size=11, bold=True)
c.alignment = CENTER

ws.cell(row=total_row, column=3, value=QTY).font = Font(name="宋体", size=11, bold=True)
for col in (3, 4, 5):
    cell = ws.cell(row=total_row, column=col)
    cell.alignment = CENTER
    cell.border = BOX
c = ws.cell(row=total_row, column=5, value=TOTAL)
c.font = Font(name="宋体", size=11, bold=True)
c.number_format = "0.00"
for col in (1, 2):
    cell = ws.cell(row=total_row, column=col)
    cell.border = BOX
ws.row_dimensions[total_row].height = 28

# 金额大写
words_row = total_row + 1
ws.merge_cells(f"A{words_row}:E{words_row}")
c = ws[f"A{words_row}"]
c.value = "金额大写：人民币壹佰贰拾捌元肆角整（¥128.40）"
c.font = Font(name="宋体", size=11)
c.alignment = LEFT
ws.row_dimensions[words_row].height = 28

# 备注
note_row = words_row + 1
ws.merge_cells(f"A{note_row}:E{note_row}")
c = ws[f"A{note_row}"]
c.value = "备注：以上结算价均按单价 60% 结算；数量合计 3 件，金额合计 128.40 元。"
c.font = Font(name="宋体", size=10)
c.alignment = LEFT
ws.row_dimensions[note_row].height = 24

# 签字栏
sig_row = note_row + 2
ws.merge_cells(f"A{sig_row}:B{sig_row}")
c = ws[f"A{sig_row}"]
c.value = "制单："
c.font = Font(name="宋体", size=11)
c.alignment = LEFT
ws.merge_cells(f"E{sig_row}:E{sig_row}")
c = ws[f"D{sig_row}"]
c.value = "客户确认："
c.font = Font(name="宋体", size=11)
c.alignment = LEFT
ws.row_dimensions[sig_row].height = 34

ws.print_area = f"A1:E{sig_row}"
ws.page_setup.orientation = "portrait"
ws.page_setup.paperSize = ws.PAPERSIZE_A4
ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 1
ws.print_options.horizontalCentered = True
ws.sheet_view.showGridLines = False

wb.save(OUT)
print("qty:", QTY, "total:", TOTAL)
print("saved:", OUT)
