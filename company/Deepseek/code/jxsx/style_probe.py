import openpyxl, os, io
from openpyxl.utils import get_column_letter

d = os.path.dirname(os.path.abspath(__file__))
f = os.path.join(d, '瑶里门店福旅聚祥26-7月代销结算表.xlsx')
wb = openpyxl.load_workbook(f)
ws = wb['Sheet1']
out = io.StringIO()
print('sheet props: gridlines', ws.sheet_view.showGridLines, 'orientation', ws.page_setup.orientation,
      'paper', ws.page_setup.paperSize, 'fitToWidth', ws.page_setup.fitToWidth, 'margins',
      ws.page_margins.left, ws.page_margins.right, ws.page_margins.top, ws.page_margins.bottom, file=out)
print('print area', ws.print_area, 'print titles', ws.print_title_rows, 'freeze', ws.freeze_panes, file=out)
for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=5):
    for c in row:
        if c.value is None and not c.border.left.style and not c.fill.fgColor.rgb:
            continue
        print(c.coordinate, repr(c.value)[:40], '| font', c.font.name, c.font.sz, 'b' if c.font.b else '',
              '| align', c.alignment.horizontal, c.alignment.vertical, 'wrap' if c.alignment.wrap_text else '',
              '| fill', c.fill.patternType, c.fill.fgColor.rgb if c.fill.patternType else None,
              '| border', c.border.left.style, c.border.right.style, c.border.top.style, c.border.bottom.style,
              '| fmt', c.number_format, file=out)
print('col widths', {k: (v.width, v.customWidth) for k, v in ws.column_dimensions.items()}, file=out)
print('sheetformat', ws.sheet_format.defaultColWidth, ws.sheet_format.defaultRowHeight, file=out)
print('row2 height', ws.row_dimensions[2].height, file=out)
print('conditionals', ws.conditional_formatting, file=out)
print('data validations', ws.data_validations.dataValidation, file=out)
print('page setup scale', ws.page_setup.scale, 'fitToHeight', ws.page_setup.fitToHeight, file=out)
with open(os.path.join(d, 'style.txt'), 'w', encoding='utf-8') as fh:
    fh.write(out.getvalue())
print('ok')
