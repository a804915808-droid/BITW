# -*- coding: utf-8 -*-
"""Build the slimmed monthly in/out summary (item info + 本期余量 数量/单价/金额).

Usage:
  python build_summary.py --src <converted.xlsx> --out <out.xlsx> \
      --title "10.1-10.31 月汇总出入库表" --start 2026-10-01 --end 2026-10-31
"""
import argparse

import openpyxl
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.worksheet.properties import PageSetupProperties

# source layout (identical in every month file of this series)
COL_NO, COL_CODE, COL_NAME, COL_SPEC, COL_UNIT = 1, 2, 3, 4, 5
COL_QTY, COL_AMT = 29, 30          # AC = 本期余量 数量, AD:AE = 本期余量 金额
FIRST_ROW, LAST_ROW = 6, 325       # 320 item rows
NCOL = 8
LASTCOL = "H"

THIN = Side(style="thin", color="FF000000")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
LEFT = Alignment(horizontal="left", vertical="center", wrap_text=False)
RIGHT = Alignment(horizontal="right", vertical="center", wrap_text=False)
WHITE = PatternFill("solid", fgColor="FFFFFFFF")


def build(src, out, title, start_date, end_date):
    src_ws = openpyxl.load_workbook(src, data_only=True)["Sheet2"]

    items = []
    for r in range(FIRST_ROW, LAST_ROW + 1):
        qty = src_ws.cell(row=r, column=COL_QTY).value
        amt = src_ws.cell(row=r, column=COL_AMT).value
        price = None
        if isinstance(qty, (int, float)) and isinstance(amt, (int, float)) and qty:
            price = round(amt / qty, 4)
        items.append([
            src_ws.cell(row=r, column=COL_NO).value,
            src_ws.cell(row=r, column=COL_CODE).value,
            src_ws.cell(row=r, column=COL_NAME).value,
            src_ws.cell(row=r, column=COL_SPEC).value,
            src_ws.cell(row=r, column=COL_UNIT).value,
            qty, price, amt,
        ])

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sheet2"

    # ---------- title block ----------
    ws.merge_cells(f"A1:{LASTCOL}1")
    c = ws["A1"]
    c.value = title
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
    c.value = f"开始时间：{start_date}"
    c.font = Font(name="宋体", size=9, color="FF000000")
    c.alignment = RIGHT
    c.fill = WHITE

    ws.merge_cells(f"G3:{LASTCOL}3")
    c = ws["G3"]
    c.value = f"结束时间：{end_date}"
    c.font = Font(name="宋体", size=9, color="FF000000")
    c.alignment = RIGHT
    c.fill = WHITE
    ws.row_dimensions[3].height = 18

    ws.row_dimensions[4].height = 4.5

    # ---------- two-row header ----------
    head_font = Font(name="宋体", size=9, bold=True, color="FF000000")
    sub_font = Font(name="宋体", size=8, bold=False, color="FF000000")

    for col, text in (("A", "行号"), ("B", "商品编号"), ("C", "商品名称"),
                      ("D", "规格"), ("E", "单位")):
        ws.merge_cells(f"{col}5:{col}6")
        cell = ws[f"{col}5"]
        cell.value = text
        cell.font = head_font

    ws.merge_cells("F5:H5")
    c = ws["F5"]
    c.value = "本期余量"
    c.font = head_font

    for col, text in (("F", "数量"), ("G", "单价"), ("H", "金额")):
        cell = ws[f"{col}6"]
        cell.value = text
        cell.font = sub_font

    for row in (5, 6):
        for col in range(1, NCOL + 1):
            cell = ws.cell(row=row, column=col)
            cell.alignment = CENTER
            cell.border = BOX
            cell.fill = WHITE
        ws.row_dimensions[row].height = 18

    # ---------- data ----------
    data_font = Font(name="宋体", size=8, color="FF000000")
    start_row = 7
    for i, rec in enumerate(items):
        r = start_row + i
        for j, val in enumerate(rec, start=1):
            cell = ws.cell(row=r, column=j, value=val)
            cell.font = data_font
            cell.alignment = CENTER
            cell.border = BOX
            cell.fill = WHITE
            if j == 6:
                cell.number_format = "0"
            elif j in (7, 8):
                cell.number_format = "#,##0.00"
        ws.row_dimensions[r].height = 28.5

    data_last = start_row + len(items) - 1
    total_row = data_last + 1

    # ---------- total ----------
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

    ws.freeze_panes = f"A{start_row}"
    ws.sheet_view.showGridLines = True

    ws.print_area = f"A1:{LASTCOL}{sig}"
    ws.print_title_rows = "5:6"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.print_options.horizontalCentered = True

    wb.save(out)

    src_totals = (src_ws.cell(row=LAST_ROW + 1, column=COL_QTY).value,
                  src_ws.cell(row=LAST_ROW + 1, column=COL_AMT).value)
    blank = [i + start_row for i, rec in enumerate(items) if rec[6] is None]
    print(f"rows={len(items)} data={start_row}-{data_last} total_row={total_row}")
    print(f"computed total qty={qty_total} amt={amt_total}")
    print(f"source 合计 row: qty={src_totals[0]} amt={src_totals[1]}")
    print(f"rows without price: {blank}")
    print(f"saved: {out}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--title", required=True)
    ap.add_argument("--start", required=True)
    ap.add_argument("--end", required=True)
    a = ap.parse_args()
    build(a.src, a.out, a.title, a.start, a.end)
