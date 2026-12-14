# -*- coding: utf-8 -*-
"""Programmatic verification of the built workbooks."""
import os
import glob
import json

import openpyxl

SRC = r'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\jxsx'
OUT = os.path.join(SRC, 'out')
summary = json.load(open(os.path.join(SRC, 'summary.json'), encoding='utf-8'))
errors = []
checks = 0


def chk(cond, msg):
    global checks
    checks += 1
    if not cond:
        errors.append(msg)


def cells(ws):
    for row in ws.iter_rows():
        for c in row:
            if c.value is not None:
                yield c


# ---------- store workbooks ----------
for store, info in summary['stores'].items():
    path = os.path.join(OUT, info['file'])
    wb = openpyxl.load_workbook(path)
    months = info['months']
    chk(wb.sheetnames[:2] == ['汇总', '月度明细'],
        '%s sheet order %s' % (store, wb.sheetnames[:2]))
    chk(wb.sheetnames[2:] == ['2026年%d月' % m for m in months],
        '%s month sheets %s' % (store, wb.sheetnames[2:]))

    ws = wb['汇总']
    # locate 合计 row of block 1
    tot_row = None
    for r in range(1, ws.max_row + 1):
        if ws.cell(r, 1).value == '合计' and ws.cell(r, 2).value is not None:
            tot_row = r
            break
    chk(tot_row is not None, '%s missing 合计 row' % store)
    if tot_row:
        chk(ws.cell(tot_row, 2).value == info['qty'], '%s 汇总 qty %r != %r' % (store, ws.cell(tot_row, 2).value, info['qty']))
        chk(abs((ws.cell(tot_row, 3).value or 0) - info['amt']) < 0.005,
            '%s 汇总 amt %r != %r' % (store, ws.cell(tot_row, 3).value, info['amt']))
        # monthly rows must sum to total
        m_sum = at_sum = 0
        r = 5
        while r < tot_row:
            if isinstance(ws.cell(r, 1).value, str) and '年' in ws.cell(r, 1).value and '月' in ws.cell(r, 1).value:
                m_sum += ws.cell(r, 2).value or 0
                at_sum += ws.cell(r, 3).value or 0
            r += 1
        chk(m_sum == info['qty'] and abs(at_sum - info['amt']) < 0.005,
            '%s monthly rows sum %r/%r' % (store, m_sum, at_sum))
        # product block total equals same
        prod_tot = None
        for rr in range(tot_row + 1, ws.max_row + 1):
            if ws.cell(rr, 1).value == '合计' and isinstance(ws.cell(rr, 2).value, int):
                prod_tot = rr
                break
        chk(prod_tot is not None, '%s missing product 合计' % store)
        if prod_tot:
            chk(ws.cell(prod_tot, 2).value == info['qty'] and abs(ws.cell(prod_tot, 4).value - info['amt']) < 0.005,
                '%s product total mismatch' % store)

    wd = wb['月度明细']
    # find 总计 row, sum detail rows
    det_qty = det_amt = 0
    lines = 0
    for r in range(4, wd.max_row + 1):
        a = wd.cell(r, 1).value
        if isinstance(a, str) and a.startswith('总计'):
            break
        if isinstance(wd.cell(r, 2).value, int):  # detail line
            lines += 1
            det_qty += wd.cell(r, 4).value
            det_amt += wd.cell(r, 6).value
    chk(det_qty == info['qty'] and abs(det_amt - info['amt']) < 0.005,
        '%s detail lines %r qty %r amt %r' % (store, lines, det_qty, det_amt))
    chk(wd.cell(r, 4).value == info['qty'] and abs(wd.cell(r, 6).value - info['amt']) < 0.005,
        '%s detail 总计 row mismatch' % store)

    # month sheets: values identical to source cached values
    for m in months:
        src = None
        for rec in summary['input']:
            if rec['store'] == store and rec['month'] == m:
                src = rec
        fn = src['file']
        swb = openpyxl.load_workbook(os.path.join(SRC, fn), data_only=True)
        sws = swb['Sheet1']
        tsws = wb['2026年%d月' % m]
        maxr = max(sws.max_row, tsws.max_row)
        maxc = max(sws.max_column, tsws.max_column)
        diff = []
        for r in range(1, maxr + 1):
            for c in range(1, maxc + 1):
                a, b = sws.cell(r, c).value, tsws.cell(r, c).value
                if isinstance(a, (int, float)) and isinstance(b, (int, float)):
                    if abs(a - b) > 1e-9:
                        diff.append((r, c, a, b))
                elif a != b:
                    diff.append((r, c, a, b))
        chk(not diff, '%s %s copy diff %s' % (store, fn, diff[:5]))
        swb.close()

    # no formulas anywhere
    fcount = sum(1 for sh in wb.worksheets for c in cells(sh) if c.data_type == 'f')
    chk(fcount == 0, '%s has %d formulas' % (store, fcount))
    wb.close()

# ---------- total workbook ----------
tp = os.path.join(OUT, summary['total']['file'])
wb = openpyxl.load_workbook(tp)
chk(wb.sheetnames == ['总计汇总', '全部门店明细', '数据核对'], 'total sheets %s' % wb.sheetnames)
ws = wb['总计汇总']
# block1 合计 row
tot_qty = tot_amt = None
for r in range(1, ws.max_row + 1):
    if ws.cell(r, 1).value == '合计' and ws.cell(r, 4).value is not None:
        tot_qty, tot_amt = ws.cell(r, 4).value, ws.cell(r, 5).value
        break
chk(tot_qty == summary['total']['qty'], 'total qty %r' % tot_qty)
chk(abs((tot_amt or 0) - summary['total']['amt']) < 0.005, 'total amt %r' % tot_amt)

wd = wb['全部门店明细']
lines = 0
sq = sa = 0
for r in range(4, wd.max_row + 1):
    v = wd.cell(r, 5).value
    if isinstance(wd.cell(r, 3).value, int) and isinstance(v, (int, float)) and wd.cell(r, 1).value in summary['stores']:
        lines += 1
        sq += v
        sa += wd.cell(r, 7).value
chk(sq == summary['total']['qty'] and abs(sa - summary['total']['amt']) < 0.005,
    'all-detail lines %d qty %r amt %r' % (lines, sq, sa))
print('detail lines total', lines)

# per-store subtotal rows in all-detail
for store, info in summary['stores'].items():
    found = False
    for r in range(4, wd.max_row + 1):
        if wd.cell(r, 1).value and str(wd.cell(r, 1).value).startswith(store) and '小计' in str(wd.cell(r, 1).value):
            found = abs(wd.cell(r, 5).value - info['qty']) < 1e-9 and abs(wd.cell(r, 7).value - info['amt']) < 0.005
    chk(found, '%s subtotal row wrong' % store)

fcount = sum(1 for sh in wb.worksheets for c in cells(sh) if c.data_type == 'f')
chk(fcount == 0, 'total workbook has %d formulas' % fcount)
wb.close()

print('checks:', checks, 'errors:', len(errors))
for e in errors:
    print(' ERROR', e)
