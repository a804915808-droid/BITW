import openpyxl, glob, os, io

d = os.path.dirname(os.path.abspath(__file__))
out = io.StringIO()
for f in sorted(glob.glob(os.path.join(d, '*.xlsx'))):
    wb = openpyxl.load_workbook(f, data_only=True)
    print('=' * 70, file=out)
    print(os.path.basename(f), file=out)
    for ws in wb.worksheets:
        print('  [sheet] %s dims=%s' % (ws.title, ws.dimensions), file=out)
        print('  merged:', [str(r) for r in ws.merged_cells.ranges], file=out)
        print('  col widths:', {k: v.width for k, v in ws.column_dimensions.items()}, file=out)
        print('  row heights:', {k: v.height for k, v in ws.row_dimensions.items() if v.height}, file=out)
        for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=ws.max_column):
            cells = []
            for c in row:
                if c.value is not None:
                    cells.append('%s=%r' % (c.coordinate, c.value))
            if cells:
                print('   ', ' | '.join(cells), file=out)
        # number formats sample
        fmts = {}
        for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=ws.max_column):
            for c in row:
                if c.value is not None:
                    fmts.setdefault(c.number_format, []).append(c.coordinate)
        print('  fmt:', {k: (len(v), v[:5]) for k, v in fmts.items()}, file=out)
    wb.close()

with open(os.path.join(d, 'dump.txt'), 'w', encoding='utf-8') as fh:
    fh.write(out.getvalue())
print('ok')
