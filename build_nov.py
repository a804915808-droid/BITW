# -*- coding: utf-8 -*-
"""Build 11.1-11.30 月汇总出入库表.xlsx from the ERP export (asfd全能进销存变动表.xls).

Layout copied cell-for-cell from 10.1-10.31 月汇总出入库表.xls, but keeping the
two-row header (group header + sub labels 上期数量/进货数量/销售数量/...) as requested.
"""
import math
import unicodedata
import os
from openpyxl import load_workbook, Workbook
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.utils import get_column_letter as CL

DUMP = r'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\dumps'
OUT = r'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\out'
os.makedirs(OUT, exist_ok=True)

SRC_COMPANY = '福建福旅聚祥供应链有限公司'
PERIOD = '11.1-11.30'
START = '2026-11-01'
END = '2026-11-30'

# ---------------------------------------------------------------- read source
src = load_workbook(os.path.join(DUMP, 'd4.xlsx'))
s = src.active

rows = []
for r in range(1, s.max_row + 1):
    a, b = s.cell(r, 1).value, s.cell(r, 2).value
    if isinstance(a, (int, float)) and b not in (None, ''):
        rows.append([s.cell(r, c).value for c in range(1, 32)])
assert len(rows) == 321, len(rows)
assert len({r[1] for r in rows}) == 321, 'duplicate 商品编号'
for r in rows:
    for c in (16, 19, 23, 24, 27, 30):        # Q,T,X,Y,AB,AE must stay empty
        assert r[c] in (None, ''), (r[1], c, r[c])

def num(v):
    return 0 if v in (None, '') else v

SUMCOLS = {5: 'F', 6: 'G', 7: 'H', 8: 'I', 11: 'L', 12: 'M', 13: 'N', 14: 'O',
           15: 'P', 17: 'R', 21: 'V', 22: 'W', 25: 'Z', 26: 'AA', 28: 'AC', 29: 'AD'}
totals = {c: 0 for c in SUMCOLS}
for r in rows:
    for c in SUMCOLS:
        totals[c] += num(r[c])

EXPECT = {5: 7194, 6: 245206.07, 7: 0, 8: 0, 11: 7, 12: 417, 13: 7, 14: 417,
          15: 7, 17: 417, 21: 3, 22: 69, 25: 10, 26: 486, 28: 7191, 29: 245137.07}
for c, exp in EXPECT.items():
    assert abs(totals[c] - exp) < 0.01, (SUMCOLS[c], totals[c], exp)

# ---------------------------------------------------------------- styles
WHITE = PatternFill('solid', fgColor='FFFFFFFF')
thin = Side(style='thin', color='FF000000')
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)
F_TITLE = Font(name='宋体', size=20, bold=True)
F2 = Font(name='宋体', size=2)
F7 = Font(name='宋体', size=7)
F8 = Font(name='宋体', size=8)
F8B = Font(name='宋体', size=8, bold=True)
F9 = Font(name='宋体', size=9)
F9B = Font(name='宋体', size=9, bold=True)
F12 = Font(name='宋体', size=12)
CENTER = Alignment(horizontal='center', vertical='center', wrap_text=True)
LEFT = Alignment(horizontal='left', vertical='center', wrap_text=True)

# ---------------------------------------------------------------- build
wb = Workbook()
ws = wb.active
ws.title = 'Sheet2'
ws.sheet_format.defaultColWidth = 9
ws.sheet_format.defaultRowHeight = 14.25
ws.column_dimensions['G'].width = 9.25

FIRST = 7
LAST = FIRST + len(rows) - 1          # 327
TOTAL = LAST + 1                      # 328
blanks = TOTAL + 1                    # 329
SIG = blanks + 1                      # 330

# white background over the whole used area
for rr in range(1, SIG + 1):
    for cc in range(1, 32):
        ws.cell(rr, cc).fill = WHITE

# row 1 — title
ws.merge_cells('A1:AD1')
c = ws['A1']; c.value = f'{PERIOD} 月汇总出入库表'; c.font = F_TITLE; c.alignment = CENTER
ws.row_dimensions[1].height = 22.5

# row 2 — spacer
ws.merge_cells('A2:AD2')
ws['A2'].value = ''; ws['A2'].font = F9; ws['A2'].alignment = LEFT
ws.row_dimensions[2].height = 11.25

# row 3 — company + period
ws.merge_cells('A3:P3')
ws['A3'] = SRC_COMPANY
ws.merge_cells('Q3:S3'); ws['Q3'] = '开始时间：'
ws.merge_cells('T3:X3'); ws['T3'] = START
ws.merge_cells('Y3:AA3'); ws['Y3'] = '结束时间：'
ws.merge_cells('AB3:AD3'); ws['AB3'] = END
for ref in ('A3', 'Q3', 'T3', 'Y3', 'AB3'):
    ws[ref].font = F9; ws[ref].alignment = LEFT
ws.row_dimensions[3].height = 11.25

# row 4 — thin spacer
ws.merge_cells('A4:AD4')
ws['A4'].value = ''; ws['A4'].font = F2; ws['A4'].alignment = LEFT
ws.row_dimensions[4].height = 4.5

# row 5 — group header (merged down into row 6 for A..E)
for col, text in [(1, '行号'), (2, '商品编号'), (3, '商品名称'), (4, '规格'), (5, '单位')]:
    cell = ws.cell(5, col, text)
    cell.font = F8
    cell.alignment = CENTER
    ws.merge_cells(start_row=5, start_column=col, end_row=6, end_column=col)
for rng, text in [('F5:G5', '期初库存'), ('H5:O5', '本期入库'),
                  ('P5:AB5', '本期出库'), ('AC5:AE5', '本期余量')]:
    ws.merge_cells(rng)
    cell = ws[rng.split(':')[0]]
    cell.value = text; cell.font = F9B; cell.alignment = CENTER
ws.row_dimensions[5].height = 18

# row 6 — sub header
SUB = {6: '上期数量', 7: '上期金额', 8: '进货数量', 9: '进货金额',
       10: '其他入库数量', 11: '其他入库金额', 12: '领用退回数量', 13: '领用退回金额',
       14: '入库合计数量', 15: '入库合计金额',
       16: '销售数量', 18: '销售金额', 19: '其他出库数量', 21: '其他出库金额',
       22: '领用出库数量', 23: '领用出库金额', 26: '出库合计数量', 27: '出库合计金额',
       29: '本期数量', 30: '本期金额'}
for col, text in SUB.items():
    cell = ws.cell(6, col, text); cell.font = F8; cell.alignment = CENTER
for rng in ['P6:Q6', 'S6:T6', 'W6:Y6', 'AA6:AB6', 'AD6:AE6']:
    ws.merge_cells(rng)
ws.row_dimensions[6].height = 28.5

# data rows
def dw(v):
    if v in (None, ''):
        return 0
    return sum(2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1 for ch in str(v))

LADDER = {1: 21.75, 2: 28.5, 3: 36.75, 4: 45.0, 5: 61.5}
for i, row in enumerate(rows):
    rr = FIRST + i
    for cidx in range(31):
        cell = ws.cell(rr, cidx + 1)
        val = row[cidx]
        if isinstance(val, float) and val.is_integer():
            val = int(val)
        cell.value = val
        cell.alignment = CENTER
    ws.cell(rr, 1).font = F9
    for cidx in (2, 3):
        ws.cell(rr, cidx).font = F8
    ws.cell(rr, 4).font = F7
    ws.cell(rr, 5).font = F9
    for cidx in range(6, 29):
        ws.cell(rr, cidx).font = F8
    ws.cell(rr, 29).font = F8B
    ws.cell(rr, 30).font = F8B
    for rng in (f'P{rr}:Q{rr}', f'S{rr}:T{rr}', f'W{rr}:Y{rr}',
                f'AA{rr}:AB{rr}', f'AD{rr}:AE{rr}'):
        ws.merge_cells(rng)
    lines = max(1,
                math.ceil(dw(row[1]) / 9),
                math.ceil(dw(row[2]) / 9),
                math.ceil(dw(row[3]) / 10.3))
    ws.row_dimensions[rr].height = LADDER.get(min(lines, 5), 61.5)

# totals row (values match the ERP export's own 合计 row exactly)
ws.cell(TOTAL, 1, '合计').font = F8B
for cidx in range(2, 6):
    ws.cell(TOTAL, cidx).value = ''
    ws.cell(TOTAL, cidx).font = F9
for cidx in range(6, 31):
    cell = ws.cell(TOTAL, cidx)
    cell.font = F8B
    cell.alignment = CENTER
    if cidx - 1 in SUMCOLS:
        v = round(totals[cidx - 1], 2)
        cell.value = int(v) if float(v).is_integer() else v
    elif cidx - 1 in (9, 10, 18, 19, 20, 23, 24, 27, 30):
        cell.value = ''
for rng in (f'P{TOTAL}:Q{TOTAL}', f'S{TOTAL}:T{TOTAL}', f'W{TOTAL}:Y{TOTAL}',
            f'AA{TOTAL}:AB{TOTAL}', f'AD{TOTAL}:AE{TOTAL}'):
    ws.merge_cells(rng)
ws.row_dimensions[TOTAL].height = 28.5

# blank + signature rows
ws.merge_cells(f'A{blanks}:Q{blanks}')
ws.cell(blanks, 1).value = ''; ws.cell(blanks, 1).font = F9
ws.row_dimensions[blanks].height = 11.25

ws.merge_cells(f'A{SIG}:M{SIG}')
ws.cell(SIG, 1).value = '库存负责人：                                                                          分管领导： '
ws.cell(SIG, 1).font = F12
ws.merge_cells(f'S{SIG}:V{SIG}')
ws.cell(SIG, 19).value = '董事：'
ws.cell(SIG, 19).font = F12
ws.row_dimensions[SIG].height = 12.75

# borders over the table block only
for rr in range(5, TOTAL + 1):
    for cc in range(1, 32):
        ws.cell(rr, cc).border = BORDER

# print setup, same as the October report
ws.page_setup.orientation = 'landscape'
ws.page_setup.paperSize = 9
ws.page_setup.scale = 42
ws.page_setup.fitToHeight = 0
ws.page_setup.fitToWidth = 1
ws.page_margins.left = 0.75
ws.page_margins.right = 0.75
ws.page_margins.top = 1
ws.page_margins.bottom = 1
ws.page_margins.header = 0.5
ws.page_margins.footer = 0.5
ws.sheet_properties.pageSetUpPr.fitToPage = False
ws.print_options.horizontalCentered = False

out_xlsx = os.path.join(OUT, '11.1-11.30 月汇总出入库表.xlsx')
wb.save(out_xlsx)
print('saved', out_xlsx, 'data rows', len(rows), 'last row', SIG)
