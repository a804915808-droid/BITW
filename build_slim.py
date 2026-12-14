# -*- coding: utf-8 -*-
"""Rebuild the monthly in/out summary: item info + 本期余量 数量/单价/金额."""
import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.worksheet.properties import PageSetupProperties

SRC = r"C:\Users\Administrator\.dsh\office-kit\outputs\session-91d54df58da6c77f5c90f0f0\35d17037-2291-488d-bd70-2649301a99af\10.1-10.31 月汇总出入库表.xlsx"
OUT = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\out\10.1-10.31 月汇总出入库表（精简）.xlsx"

FIRST, LAST = 6, 325  # source data rows
src = openpyxl.load_workbook(SRC, data_only=True)["Sheet2"]

items = []
for r in range(FIRST, LAST + 1):
    qty = src.cell(row=r, column=29).value
    amt = src.cell(row=r, column=30).value
    if isinstance(qty, (int, float)) and isinstance(amt, (int, float)) and qty:
        price = round(amt / qty, 4)
    else:
        price = None
    items.append([
        src.cell(row=r, column=1).value,   # 行号
        src.cell(row=r, column=2).value,   # 商品编号
        src.cell(row=r, column=3).value,   # 商品名称
        src.cell(row=r, column=4).value,   # 规格
        src.cell(row=r, column=5).value,   # 单位
        qty,                               # 本期余量 数量
        price,                             # 本期余量 单价
        amt,                               # 本期余量 金额
    ])

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Sheet2"

thin = Side(style="thin", color="FF000000")
BOX = Border(left=thin, right=thin, top=thin, bottom=thin)
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
LEFT = Alignment(horizontal="left", vertical="center", wrap_text=False)
RIGHT = Alignment(horizontal="right", vertical="center", wrap_text=False)
WHITE = PatternFill("solid", fgColor="FFFFFFFF")
NCOL = 8
LASTCOL = "H"

# ---------- title block ----------
ws.merge_cells("A1:H1")
c = ws["A1"]
c.value = "10.1-10.31 月汇总出入库表"
c.font = Font(name="宋体", size=20, bold=True, color="FF000000")
c.alignment = CENTER
c.fill = WHITE
ws.row_dimensions[1].height = 22.5

ws.row_dimensions[2].height = 11.25

ws.merge_cells("A3:C3")
c = ws["A3"]
c.value = "福建福旅聚祥供应链有限公司"
c.font = Font(name="宋体", size=9, color="FF000000")
c.alignment = LEFT
c.fill = WHITE

ws.merge_cells("D3:E3")
c = ws["D3"]
c.value = "开始时间：2026-10-01"
c.font = Font(name="宋体", size=9, color="FF000000")
c.alignment = RIGHT
c.fill = WHITE

ws.merge_cells("G3:H3")
c = ws["G3"]
c.value = "结束时间：2026-10-31"
c.font = Font(name="宋体", size=9, color="FF000000")
c.alignment = RIGHT
c.fill = WHITE
ws.row_dimensions[3].height = 18

ws.row_dimensions[4].height = 4.5

# ---------- two-row header ----------
HEAD_FONT = Font(name="宋体", size=9, bold=True, color="FF000000")
SUB_FONT = Font(name="宋体", size=8, bold=False, color="FF000000")
for col, text in (("A", "行号"), ("B", "商品编号"), ("C", "商品名称"),
                  ("D", "规格"), ("E", "单位")):
    ws.merge_cells(f"{col}5:{col}6")
    cell = ws[f"{col}5"]
    cell.value = text
    cell.font = HEAD_FONT

ws.merge_cells("F5:H5")
c = ws["F5"]
c.value = "本期余量"
c.font = HEAD_FONT

for col, text in (("F", "数量"), ("G", "单价"), ("H", "金额")):
    cell = ws[f"{col}6"]
    cell.value = text
    cell.font = SUB_FONT

for row in (5, 6):
    for col in range(1, NCOL + 1):
        cell = ws.cell(row=row, column=col)
        cell.alignment = CENTER
        cell.border = BOX
        cell.fill = WHITE
    ws.row_dimensions[row].height = 18

# ---------- data ----------
DATA_FONT = Font(name="宋体", size=8, color="FF000000")
start = 7
for i, rec in enumerate(items):
    r = start + i
    for j, val in enumerate(rec, start=1):
        cell = ws.cell(row=r, column=j, value=val)
        cell.font = DATA_FONT
        cell.alignment = CENTER
        cell.border = BOX
        cell.fill = WHITE
        if j == 6:
            cell.number_format = "0"
        elif j == 7:
            cell.number_format = "#,##0.00"
            if val is None:
                cell.value = None
        elif j == 8:
            cell.number_format = "#,##0.00"
    ws.row_dimensions[r].height = 28.5

data_first, data_last = start, start + len(items) - 1
total_row = data_last + 1

# ---------- total row ----------
qty_total = sum((rec[5] or 0) for rec in items)
amt_total = round(sum((rec[7] or 0) for rec in items), 2)

ws.merge_cells(f"A{total_row}:E{total_row}")
c = ws[f"A{total_row}"]
c.value = "合计"
c.font = Font(name="宋体", size=9, bold=True, color="FF000000")
c.alignment = Alignment(horizontal="center", vertical="center")

for col, val, fmt in ((6, qty_total, "0"), (8, amt_total, "#,##0.00")):
    cell = ws.cell(row=total_row, column=col, value=val)
    cell.font = Font(name="宋体", size=9, bold=True, color="FF000000")
    cell.alignment = CENTER
    cell.number_format = fmt

for col in range(1, NCOL + 1):
    cell = ws.cell(row=total_row, column=col)
    cell.border = BOX
    cell.fill = WHITE
ws.row_dimensions[total_row].height = 22

# ---------- spacer + signature ----------
spacer = total_row + 1
ws.merge_cells(f"A{spacer}:{LASTCOL}{spacer}")
ws.row_dimensions[spacer].height = 6

sig = spacer + 1
ws.merge_cells(f"A{sig}:E{sig}")
c = ws[f"A{sig}"]
c.value = "库存负责人：                            分管领导："
c.font = Font(name="宋体", size=10, color="FF000000")
c.alignment = LEFT

ws.merge_cells(f"F{sig}:{LASTCOL}{sig}")
c = ws[f"F{sig}"]
c.value = "董事："
c.font = Font(name="宋体", size=10, color="FF000000")
c.alignment = RIGHT
ws.row_dimensions[sig].height = 16

# ---------- columns / view / print ----------
widths = {"A": 6, "B": 17, "C": 27, "D": 14, "E": 7, "F": 10, "G": 10, "H": 14}
for col, w in widths.items():
    ws.column_dimensions[col].width = w

ws.freeze_panes = f"A{data_first}"
ws.sheet_view.showGridLines = True

ws.print_area = f"A1:{LASTCOL}{sig}"
ws.print_title_rows = "5:6"
ws.page_setup.orientation = "landscape"
ws.page_setup.paperSize = ws.PAPERSIZE_A4
ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
ws.page_setup.fitToWidth = 1
ws.page_setup.fitToHeight = 0
ws.print_options.horizontalCentered = True

wb.save(OUT)
blank = [i + data_first for i, rec in enumerate(items) if rec[6] is None]
print("rows:", len(items), "data:", data_first, data_last, "total row:", total_row)
print("qty_total:", qty_total, "amt_total:", amt_total)
print("rows without price:", blank)
print("saved:", OUT)
