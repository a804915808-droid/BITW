import openpyxl, glob, os, io

d = os.path.dirname(os.path.abspath(__file__))
out = io.StringIO()
for f in sorted(glob.glob(os.path.join(d, '*.xlsx'))):
    wb = openpyxl.load_workbook(f, data_only=False)
    wbv = openpyxl.load_workbook(f, data_only=True)
    ws, wsv = wb['Sheet1'], wbv['Sheet1']
    print('=' * 60, file=out)
    print(os.path.basename(f), file=out)
    for r in range(3, ws.max_row + 1):
        a = ws.cell(r, 1).value
        if a is not None and str(a).strip() == '合计':
            print('  TOTALROW', r, 'A=', a, 'B=', ws.cell(r, 2).value,
                  'C=', repr(ws.cell(r, 3).value), 'cached', repr(wsv.cell(r, 3).value),
                  'D=', repr(ws.cell(r, 4).value),
                  'E=', repr(ws.cell(r, 5).value), 'cached', repr(wsv.cell(r, 5).value), file=out)
        elif isinstance(a, (int, float)):
            print('  item', r, 'no=', a, 'prod=', ws.cell(r, 2).value,
                  'qty=', repr(ws.cell(r, 3).value), 'price=', repr(ws.cell(r, 4).value),
                  'amt=', repr(ws.cell(r, 5).value), 'cached', repr(wsv.cell(r, 5).value), file=out)
    print('  A1=', repr(ws.cell(1, 1).value), file=out)
    wb.close(); wbv.close()
with open(os.path.join(d, 'formulas.txt'), 'w', encoding='utf-8') as fh:
    fh.write(out.getvalue())
print('ok')
