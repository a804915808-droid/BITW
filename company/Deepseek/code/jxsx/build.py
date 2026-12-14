# -*- coding: utf-8 -*-
"""Build per-store consolidated settlement workbooks + one grand-total workbook."""
import os
import re
import glob
import json
import shutil

import openpyxl
from openpyxl import Workbook
from openpyxl.styles import Font, Alignment, Border, Side, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.properties import PageSetupProperties
from copy import copy

SRC = r'C:\Users\Administrator\Documents\deepseek-harness\default-workspace\jxsx'
OUT = os.path.join(SRC, 'out')

STORE_ORDER = ['摩天轮门店', '瑶里门店', '袋走豫章门店']
STORE_ALIAS = {'摩天轮门店': '摩小星门店'}

# ---------- styles ----------
THIN = Side(style='thin', color='FF404040')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
F_TITLE = Font(name='宋体', size=16, bold=True)
F_SUB = Font(name='宋体', size=10)
F_HEAD = Font(name='宋体', size=10.5, bold=True)
F_BODY = Font(name='宋体', size=10.5)
F_TOTAL = Font(name='宋体', size=10.5, bold=True)
F_SECTION = Font(name='宋体', size=11, bold=True)
F_NOTE = Font(name='宋体', size=9.5)
FILL_HEAD = PatternFill('solid', fgColor='DCE6F1')
FILL_SECTION = PatternFill('solid', fgColor='EDF2F9')
FILL_TOTAL = PatternFill('solid', fgColor='F2F2F2')

MONEY = '#,##0.00'
QTY = '0'
PCT = '0.0%'


def parse_month(fn):
    ms = re.findall(r'(\d{1,2})\s*月', fn)
    return int(ms[-1])


def load_sources():
    data = {}
    for f in sorted(glob.glob(os.path.join(SRC, '*.xlsx'))):
        fn = os.path.basename(f)
        if fn.startswith('~$'):
            continue
        store = next(s for s in STORE_ORDER if fn.startswith(s))
        month = parse_month(fn)
        wbv = openpyxl.load_workbook(f, data_only=True)
        wbs = openpyxl.load_workbook(f, data_only=False)
        wsv, wss = wbv['Sheet1'], wbs['Sheet1']
        lines, tot = [], None
        for r in range(3, wsv.max_row + 1):
            a = wsv.cell(r, 1).value
            if isinstance(a, str) and a.strip() == '合计':
                tot = {
                    'qty': wsv.cell(r, 3).value,
                    'amt': wsv.cell(r, 5).value,
                    'qty_f': wss.cell(r, 3).value,
                    'amt_f': wss.cell(r, 5).value,
                }
            elif isinstance(a, (int, float)):
                lines.append({
                    'no': int(a),
                    'product': wsv.cell(r, 2).value,
                    'qty': wsv.cell(r, 3).value,
                    'price': wsv.cell(r, 4).value,
                    'amt': wsv.cell(r, 5).value,
                    'price_f': wss.cell(r, 4).value,
                })
        rec = {
            'file': fn,
            'store': store,
            'month': month,
            'title': wsv.cell(1, 1).value,
            'lines': lines,
            'tot_qty': tot['qty'],
            'tot_amt': tot['amt'],
            'tot_qty_f': tot['qty_f'],
            'tot_amt_f': tot['amt_f'],
            'src': f,
        }
        rec['sum_qty'] = sum(l['qty'] for l in lines)
        rec['sum_amt'] = round(sum(l['qty'] * l['price'] for l in lines), 2)
        rec['sum_line_amt'] = round(sum(l['amt'] for l in lines), 2)
        rec['title_month'] = parse_month(str(rec['title']).replace('\n', ''))
        data[(store, month)] = rec
        wbv.close()
        wbs.close()
    return data


def period_cn(months):
    a, b = min(months), max(months)
    return '2026年%d月' % a if a == b else '2026年%d月—%d月' % (a, b)


def month_cn(m):
    return '2026年%d月' % m


# ---------- generic writers ----------

def set_widths(ws, widths):
    for col, w in widths.items():
        ws.column_dimensions[col].width = w


def page_setup(ws, landscape=False, fit_width=1):
    ws.page_setup.orientation = 'landscape' if landscape else 'portrait'
    ws.page_setup.paperSize = 9
    ws.page_setup.fitToWidth = fit_width
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    ws.page_margins.left = 0.6
    ws.page_margins.right = 0.6
    ws.page_margins.top = 0.8
    ws.page_margins.bottom = 0.8


def put(ws, r, c, v, font=None, align='center', wrap=False, fmt=None,
        fill=None, border=True, indent=0):
    cell = ws.cell(r, c, v)
    if font:
        cell.font = font
    cell.alignment = Alignment(horizontal=align, vertical='center', wrap_text=wrap, indent=indent)
    if fmt:
        cell.number_format = fmt
    if fill:
        cell.fill = fill
    if border:
        cell.border = BORDER
    return cell


def merge_put(ws, r, c1, c2, v, **kw):
    ws.merge_cells(start_row=r, start_column=c1, end_row=r, end_column=c2)
    cell = put(ws, r, c1, v, **kw)
    if kw.get('border', True):
        for c in range(c1 + 1, c2 + 1):
            ws.cell(r, c).border = BORDER
    return cell


def title_block(ws, store_label, title, sub, ncol):
    merge_put(ws, 1, 1, ncol, title, font=F_TITLE, align='center', border=False)
    ws.row_dimensions[1].height = 30
    merge_put(ws, 2, 1, ncol, sub, font=F_SUB, align='center', border=False)
    ws.row_dimensions[2].height = 16


def section(ws, r, ncol, text):
    merge_put(ws, r, 1, ncol, text, font=F_SECTION, align='left', fill=FILL_SECTION, indent=1, border=True)
    ws.row_dimensions[r].height = 22


def table_head(ws, r, headers, ncol):
    for i, h in enumerate(headers, start=1):
        put(ws, r, i, h, font=F_HEAD, fill=FILL_HEAD, wrap=True)
        ws.cell(r, i).border = BORDER
    for i in range(len(headers) + 1, ncol + 1):
        put(ws, r, i, None, fill=FILL_HEAD)
    ws.row_dimensions[r].height = 30


def head_spans(ws, r, spans, height=30):
    """spans: list of (text, c1, c2); no cells written outside the spans."""
    for text, c1, c2 in spans:
        merge_put(ws, r, c1, c2, text, font=F_HEAD, fill=FILL_HEAD, wrap=True)
    ws.row_dimensions[r].height = height


def note_lines(ws, r, ncol, lines, width_chars=52):
    for ln in lines:
        merge_put(ws, r, 1, ncol, ln, font=F_NOTE, align='left', wrap=True, border=False, indent=1)
        ws.row_dimensions[r].height = max(16, 15 * (1 + len(ln) // width_chars))
        r += 1
    return r


def copy_sheet(src_style_ws, src_val_ws, tgt_wb, name):
    tgt = tgt_wb.create_sheet(name)
    maxr, maxc = src_style_ws.max_row, src_style_ws.max_column
    for r in range(1, maxr + 1):
        for c in range(1, maxc + 1):
            s = src_style_ws.cell(r, c)
            v = src_val_ws.cell(r, c).value
            t = tgt.cell(r, c, v)
            t.font = copy(s.font)
            t.border = copy(s.border)
            t.fill = copy(s.fill)
            t.number_format = s.number_format
            t.alignment = copy(s.alignment)
            t.protection = copy(s.protection)
    for rng in src_style_ws.merged_cells.ranges:
        tgt.merge_cells(str(rng))
    for k, dim in src_style_ws.column_dimensions.items():
        if dim.width:
            tgt.column_dimensions[k].width = dim.width
    for k, dim in src_style_ws.row_dimensions.items():
        if dim.height:
            tgt.row_dimensions[k].height = dim.height
    tgt.sheet_format.defaultColWidth = src_style_ws.sheet_format.defaultColWidth
    tgt.sheet_format.defaultRowHeight = src_style_ws.sheet_format.defaultRowHeight
    tgt.sheet_view.showGridLines = bool(src_style_ws.sheet_view.showGridLines)
    tgt.page_setup.orientation = src_style_ws.page_setup.orientation or 'portrait'
    tgt.page_setup.paperSize = src_style_ws.page_setup.paperSize or 9
    tgt.page_setup.fitToWidth = 1
    tgt.page_setup.fitToHeight = 0
    tgt.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    return tgt


# ---------- store workbook ----------

def store_notes(store, recs, total):
    n = []
    n.append('1. 本表依据同一目录中各月《代销结算表》汇总编制：结算金额＝数量×成本价，与原表口径一致。')
    n.append('2. 表中数据为固定数值（非公式），原表部分“成本价”由VLOOKUP引用外部价格表，已按原表计算结果固化；金额单位：元，数量单位：件。')
    if store == '摩天轮门店':
        n.append('3. 《26.10月代销结算表》表头与备注均写作“2026年9月”，本表按文件名计入10月；若该表实为9月补充表，则9月应为3件230元、10月无数据，门店合计538元不变。')
        n.append('4. 原表表头门店名为“摩小星门店”，与文件名的“摩天轮门店”不一致，本表沿用文件夹口径。')
        n.append('5. 4、5、7、8、9、10月原表“合计”行未填数量，本表数量按明细行汇总。')
    if store == '袋走豫章门店':
        n.append('3. 2026年6月原表“合计”公式为SUM(C3:C3)/SUM(E3:E3)，漏计第2行“懒腰猫（小）”1件38元；本表按明细重算为2件93元，较原表合计多38元。')
        n.append('4. 原表缺少2026年4月、7月、9月，本表未纳入。')
    if store == '瑶里门店':
        n.append('3. 原表缺少2026年9月、10月，本表未纳入。')
    n.append('编制日期：2026年11月19日　　编制单位：上饶风景独好数创文创有限公司')
    return n


def build_store(store, recs, path):
    months = sorted(r['month'] for r in recs)
    by_month = {r['month']: r for r in recs}
    total_qty = sum(r['sum_qty'] for r in recs)
    total_amt = round(sum(r['sum_amt'] for r in recs), 2)
    total_src_qty = sum((r['tot_qty'] or 0) for r in recs)
    total_src_amt = round(sum((r['tot_amt'] or 0) for r in recs), 2)
    n_lines = sum(len(r['lines']) for r in recs)

    wb = Workbook()
    ws = wb.active
    ws.title = '汇总'
    ws.sheet_view.showGridLines = False
    set_widths(ws, {'A': 26, 'B': 16, 'C': 16, 'D': 15, 'E': 15, 'F': 11, 'G': 42})
    NCOL = 7

    title_block(ws, store,
                '%s 代销结算汇总表（%s）' % (store, period_cn(months)),
                '（福建福旅聚祥供应链有限公司）', NCOL)
    put(ws, 3, 1, '门店：%s' % store, font=F_BODY, align='left', border=False)
    merge_put(ws, 3, 5, 7, '金额单位：元　数量单位：件', font=F_NOTE, align='right', border=False)
    ws.row_dimensions[3].height = 20

    r = 5
    section(ws, r, NCOL, '一、分月汇总')
    r += 1
    table_head(ws, r, ['月份', '结算数量（件）', '结算金额（元）', '原表数量（件）', '原表金额（元）', '差额（元）', '备注'], NCOL)
    r += 1
    first_data = r
    for m in months:
        rec = by_month[m]
        src_qty = rec['tot_qty']
        src_amt = rec['tot_amt']
        diff = None if src_amt is None else round(src_amt - rec['sum_amt'], 2)
        note = ''
        if store == '摩天轮门店' and m == 10:
            note = '文件名标10月，表头/备注为9月；按文件名计入10月'
        elif store == '摩天轮门店' and m == 9:
            note = '另见《26.10月》文件（表头亦称9月）'
        elif store == '袋走豫章门店' and m == 6:
            note = '原表合计公式漏计第2行，本表按明细重算'
        put(ws, r, 1, month_cn(m), font=F_BODY)
        put(ws, r, 2, rec['sum_qty'], font=F_BODY, fmt=QTY)
        put(ws, r, 3, rec['sum_amt'], font=F_BODY, fmt=MONEY)
        put(ws, r, 4, '—' if src_qty is None else src_qty, font=F_BODY, fmt=QTY)
        put(ws, r, 5, '—' if src_amt is None else src_amt, font=F_BODY, fmt=MONEY)
        put(ws, r, 6, '—' if diff is None else diff, font=F_BODY, fmt=MONEY)
        put(ws, r, 7, note, font=F_NOTE, align='left', wrap=True)
        ws.row_dimensions[r].height = 18 if not note else 30
        r += 1
    last_data = r - 1
    put(ws, r, 1, '合计', font=F_TOTAL, fill=FILL_TOTAL)
    put(ws, r, 2, total_qty, font=F_TOTAL, fmt=QTY, fill=FILL_TOTAL)
    put(ws, r, 3, total_amt, font=F_TOTAL, fmt=MONEY, fill=FILL_TOTAL)
    put(ws, r, 4, total_src_qty if total_src_qty else '—', font=F_TOTAL, fmt=QTY, fill=FILL_TOTAL)
    put(ws, r, 5, total_src_amt, font=F_TOTAL, fmt=MONEY, fill=FILL_TOTAL)
    put(ws, r, 6, round(total_src_amt - total_amt, 2), font=F_TOTAL, fmt=MONEY, fill=FILL_TOTAL)
    put(ws, r, 7, '含%d个月、%d条销售明细' % (len(months), n_lines), font=F_NOTE, align='left', fill=FILL_TOTAL)
    ws.row_dimensions[r].height = 20
    r += 2

    # product summary
    section(ws, r, NCOL, '二、按产品汇总')
    r += 1
    merge_put(ws, r, 1, 1, '产品名称', font=F_HEAD, fill=FILL_HEAD)
    merge_put(ws, r, 2, 2, '累计数量（件）', font=F_HEAD, fill=FILL_HEAD)
    merge_put(ws, r, 3, 3, '单价（元）', font=F_HEAD, fill=FILL_HEAD)
    merge_put(ws, r, 4, 4, '结算金额（元）', font=F_HEAD, fill=FILL_HEAD)
    merge_put(ws, r, 5, 7, '销售月份', font=F_HEAD, fill=FILL_HEAD)
    ws.row_dimensions[r].height = 24
    r += 1

    prod = {}
    for rec in recs:
        for l in rec['lines']:
            p = prod.setdefault(l['product'], {'qty': 0, 'amt': 0.0, 'price': l['price'], 'months': set()})
            p['qty'] += l['qty']
            p['amt'] += l['qty'] * l['price']
            p['months'].add(rec['month'])
    order = sorted(prod.items(), key=lambda kv: (-kv[1]['amt'], -kv[1]['qty'], kv[0]))
    pfirst = r
    for name, p in order:
        put(ws, r, 1, name, font=F_BODY, align='left', indent=1)
        put(ws, r, 2, p['qty'], font=F_BODY, fmt=QTY)
        put(ws, r, 3, p['price'], font=F_BODY, fmt=MONEY)
        put(ws, r, 4, round(p['amt'], 2), font=F_BODY, fmt=MONEY)
        merge_put(ws, r, 5, 7, '、'.join('%d月' % m for m in sorted(p['months'])), font=F_BODY)
        r += 1
    put(ws, r, 1, '合计', font=F_TOTAL, fill=FILL_TOTAL)
    put(ws, r, 2, total_qty, font=F_TOTAL, fmt=QTY, fill=FILL_TOTAL)
    put(ws, r, 3, '—', font=F_TOTAL, fill=FILL_TOTAL)
    put(ws, r, 4, total_amt, font=F_TOTAL, fmt=MONEY, fill=FILL_TOTAL)
    merge_put(ws, r, 5, 7, '%d个品种' % len(prod), font=F_TOTAL, fill=FILL_TOTAL)
    r += 2

    # notes
    section(ws, r, NCOL, '三、编制说明')
    r += 1
    r = note_lines(ws, r, NCOL, store_notes(store, recs, total_amt), width_chars=68)
    r += 1
    merge_put(ws, r, 1, 3, '甲方（盖章）：', font=F_BODY, align='left', border=False, indent=1)
    merge_put(ws, r, 4, 7, '乙方（盖章）：', font=F_BODY, align='left', border=False, indent=1)
    ws.row_dimensions[r].height = 34
    r += 1
    merge_put(ws, r, 1, 3, '签字：', font=F_BODY, align='left', border=False, indent=1)
    merge_put(ws, r, 4, 7, '签字：', font=F_BODY, align='left', border=False, indent=1)
    ws.row_dimensions[r].height = 28

    page_setup(ws)

    # detail sheet
    wd = wb.create_sheet('月度明细')
    wd.sheet_view.showGridLines = False
    set_widths(wd, {'A': 13, 'B': 8, 'C': 26, 'D': 12, 'E': 12, 'F': 14, 'G': 34})
    ND = 7
    merge_put(wd, 1, 1, ND, '%s 代销结算明细表（%s）' % (store, period_cn(months)), font=F_TITLE, border=False)
    wd.row_dimensions[1].height = 30
    merge_put(wd, 2, 1, ND, '（福建福旅聚祥供应链有限公司）　　金额单位：元　数量单位：件', font=F_SUB, border=False)
    wd.row_dimensions[2].height = 16
    table_head(wd, 3, ['月份', '序号', '产品名称', '数量（件）', '成本价（元）', '结算金额（元）', '备注'], ND)
    rr = 4
    for m in months:
        rec = by_month[m]
        start = rr
        for l in rec['lines']:
            put(wd, rr, 1, month_cn(m), font=F_BODY)
            put(wd, rr, 2, l['no'], font=F_BODY, fmt=QTY)
            put(wd, rr, 3, l['product'], font=F_BODY, align='left', indent=1)
            put(wd, rr, 4, l['qty'], font=F_BODY, fmt=QTY)
            put(wd, rr, 5, l['price'], font=F_BODY, fmt=MONEY)
            put(wd, rr, 6, round(l['qty'] * l['price'], 2), font=F_BODY, fmt=MONEY)
            note = ''
            if store == '袋走豫章门店' and rec['month'] == 6:
                note = '原表合计漏计此行'
            put(wd, rr, 7, note, font=F_NOTE, align='left', wrap=True)
            wd.row_dimensions[rr].height = 18
            rr += 1
        end = rr - 1
        ws_merge = wd.merge_cells(start_row=rr, start_column=1, end_row=rr, end_column=3)
        put(wd, rr, 1, '%s 小计' % month_cn(m), font=F_HEAD, fill=FILL_TOTAL, align='left', indent=1)
        wd.cell(rr, 2).border = BORDER
        wd.cell(rr, 3).border = BORDER
        put(wd, rr, 4, rec['sum_qty'], font=F_HEAD, fmt=QTY, fill=FILL_TOTAL)
        put(wd, rr, 5, '—', font=F_HEAD, fill=FILL_TOTAL)
        put(wd, rr, 6, rec['sum_amt'], font=F_HEAD, fmt=MONEY, fill=FILL_TOTAL)
        put(wd, rr, 7, '', font=F_NOTE, fill=FILL_TOTAL)
        wd.row_dimensions[rr].height = 19
        rr += 1
    merge_put(wd, rr, 1, 3, '总计（%d个月）' % len(months), font=F_TOTAL, fill=FILL_HEAD, align='left', indent=1)
    put(wd, rr, 4, total_qty, font=F_TOTAL, fmt=QTY, fill=FILL_HEAD)
    put(wd, rr, 5, '—', font=F_TOTAL, fill=FILL_HEAD)
    put(wd, rr, 6, total_amt, font=F_TOTAL, fmt=MONEY, fill=FILL_HEAD)
    put(wd, rr, 7, '%d条明细' % n_lines, font=F_NOTE, fill=FILL_HEAD, align='left')
    wd.row_dimensions[rr].height = 22
    wd.freeze_panes = 'A4'
    wd.print_title_rows = '1:3'
    page_setup(wd)

    # monthly copies
    for m in months:
        rec = by_month[m]
        wbv = openpyxl.load_workbook(rec['src'], data_only=True)
        wbs = openpyxl.load_workbook(rec['src'], data_only=False)
        copy_sheet(wbs['Sheet1'], wbv['Sheet1'], wb, month_cn(m))
        wbv.close()
        wbs.close()

    wb.save(path)
    return {'store': store, 'months': months, 'qty': total_qty, 'amt': total_amt,
            'src_qty': total_src_qty, 'src_amt': total_src_amt, 'products': len(prod)}


# ---------- total workbook ----------

def build_total(all_recs, path):
    stores = [s for s in STORE_ORDER if s in all_recs]
    agg = {s: {'qty': 0, 'amt': 0.0, 'months': [], 'recs': []} for s in stores}
    for s in stores:
        for rec in sorted(all_recs[s], key=lambda r: r['month']):
            agg[s]['qty'] += rec['sum_qty']
            agg[s]['amt'] += rec['sum_amt']
            agg[s]['months'].append(rec['month'])
            agg[s]['recs'].append(rec)
    gq = sum(a['qty'] for a in agg.values())
    ga = round(sum(a['amt'] for a in agg.values()), 2)
    n_lines_all = sum(len(a['recs']) and sum(len(r['lines']) for r in a['recs']) for a in agg.values())

    wb = Workbook()
    ws = wb.active
    ws.title = '总计汇总'
    ws.sheet_view.showGridLines = False
    set_widths(ws, {'A': 24, 'B': 16, 'C': 16, 'D': 16, 'E': 16, 'F': 14})
    NCOL = 6
    title_block(ws, '总计', '福旅聚祥代销结算总计表（2026年4月—10月）',
                '门店：摩天轮门店、瑶里门店、袋走豫章门店　　（福建福旅聚祥供应链有限公司）', NCOL)
    put(ws, 3, 1, '编制单位：上饶风景独好数创文创有限公司', font=F_BODY, align='left', border=False)
    merge_put(ws, 3, 5, 6, '金额单位：元　数量单位：件', font=F_NOTE, align='right', border=False)
    ws.row_dimensions[3].height = 20

    r = 5
    section(ws, r, NCOL, '一、分门店汇总')
    r += 1
    head_spans(ws, r, [('门店', 1, 1), ('结算月份', 2, 2), ('月数', 3, 3),
                       ('结算数量（件）', 4, 4), ('结算金额（元）', 5, 5), ('占比', 6, 6)])
    r += 1
    for s in stores:
        a = agg[s]
        put(ws, r, 1, s, font=F_BODY, align='left', indent=1)
        put(ws, r, 2, ('%d月—%d月' % (min(a['months']), max(a['months'])) if len(a['months']) > 1
                       else '%d月' % a['months'][0]), font=F_BODY)
        put(ws, r, 3, len(a['months']), font=F_BODY, fmt=QTY)
        put(ws, r, 4, a['qty'], font=F_BODY, fmt=QTY)
        put(ws, r, 5, round(a['amt'], 2), font=F_BODY, fmt=MONEY)
        put(ws, r, 6, a['amt'] / ga if ga else 0, font=F_BODY, fmt=PCT)
        ws.row_dimensions[r].height = 18
        r += 1
    put(ws, r, 1, '合计', font=F_TOTAL, fill=FILL_TOTAL)
    put(ws, r, 2, '—', font=F_TOTAL, fill=FILL_TOTAL)
    put(ws, r, 3, sum(len(a['months']) for a in agg.values()), font=F_TOTAL, fmt=QTY, fill=FILL_TOTAL)
    put(ws, r, 4, gq, font=F_TOTAL, fmt=QTY, fill=FILL_TOTAL)
    put(ws, r, 5, ga, font=F_TOTAL, fmt=MONEY, fill=FILL_TOTAL)
    put(ws, r, 6, 1, font=F_TOTAL, fmt=PCT, fill=FILL_TOTAL)
    ws.row_dimensions[r].height = 20
    r += 2

    all_months = sorted({m for s in stores for m in agg[s]['months']})

    def month_matrix(rr, value_key, title_text):
        section(ws, rr, 2 + len(stores), title_text)
        rr += 1
        head_spans(ws, rr, [('月份', 1, 1)] + [(s, i, i) for i, s in enumerate(stores, start=2)]
                   + [('合计', 2 + len(stores), 2 + len(stores))])
        rr += 1
        for m in all_months:
            put(ws, rr, 1, month_cn(m), font=F_BODY)
            rowsum = 0
            any_val = False
            for i, s in enumerate(stores, start=2):
                rec = next((x for x in agg[s]['recs'] if x['month'] == m), None)
                if rec is None:
                    put(ws, rr, i, '—', font=F_BODY)
                else:
                    v = rec['sum_qty'] if value_key == 'qty' else round(rec['sum_amt'], 2)
                    put(ws, rr, i, v, font=F_BODY, fmt=QTY if value_key == 'qty' else MONEY)
                    rowsum += v
                    any_val = True
            put(ws, rr, 2 + len(stores), rowsum if any_val else '—', font=F_BODY,
                fmt=QTY if value_key == 'qty' else MONEY)
            ws.row_dimensions[rr].height = 18
            rr += 1
        put(ws, rr, 1, '合计', font=F_TOTAL, fill=FILL_TOTAL)
        for i, s in enumerate(stores, start=2):
            put(ws, rr, i, agg[s]['qty'] if value_key == 'qty' else round(agg[s]['amt'], 2),
                font=F_TOTAL, fmt=QTY if value_key == 'qty' else MONEY, fill=FILL_TOTAL)
        put(ws, rr, 2 + len(stores), gq if value_key == 'qty' else ga, font=F_TOTAL,
            fmt=QTY if value_key == 'qty' else MONEY, fill=FILL_TOTAL)
        ws.row_dimensions[rr].height = 20
        return rr + 2

    r = month_matrix(r, 'amt', '二、分月结算金额（按门店）')
    r = month_matrix(r, 'qty', '三、分月结算数量（按门店）')

    # product summary
    section(ws, r, NCOL, '四、按产品汇总（全部门店）')
    r += 1
    head_spans(ws, r, [('产品名称', 1, 1), ('累计数量（件）', 2, 2), ('结算金额（元）', 3, 3),
                       ('涉及门店', 4, 4), ('销售月份', 5, 6)])
    r += 1
    prods = {}
    for s in stores:
        for rec in agg[s]['recs']:
            for l in rec['lines']:
                p = prods.setdefault(l['product'], {'qty': 0, 'amt': 0.0, 'stores': set(), 'months': set(), 'prices': set()})
                p['qty'] += l['qty']
                p['amt'] += l['qty'] * l['price']
                p['stores'].add(s)
                p['months'].add(rec['month'])
                p['prices'].add(l['price'])
    for name, p in sorted(prods.items(), key=lambda kv: (-kv[1]['amt'], -kv[1]['qty'], kv[0])):
        put(ws, r, 1, name, font=F_BODY, align='left', indent=1)
        put(ws, r, 2, p['qty'], font=F_BODY, fmt=QTY)
        put(ws, r, 3, round(p['amt'], 2), font=F_BODY, fmt=MONEY)
        put(ws, r, 4, '、'.join(s.replace('门店', '') for s in stores if s in p['stores']), font=F_BODY, wrap=True)
        merge_put(ws, r, 5, 6, '、'.join('%d月' % m for m in sorted(p['months'])), font=F_BODY, wrap=True)
        ws.row_dimensions[r].height = 20
        r += 1
    put(ws, r, 1, '合计', font=F_TOTAL, fill=FILL_TOTAL)
    put(ws, r, 2, gq, font=F_TOTAL, fmt=QTY, fill=FILL_TOTAL)
    put(ws, r, 3, ga, font=F_TOTAL, fmt=MONEY, fill=FILL_TOTAL)
    put(ws, r, 4, '%d个品种' % len(prods), font=F_TOTAL, fill=FILL_TOTAL)
    merge_put(ws, r, 5, 6, '', font=F_TOTAL, fill=FILL_TOTAL)
    r += 2

    section(ws, r, NCOL, '五、编制说明')
    r += 1
    notes = [
        '1. 本表汇总摩天轮、瑶里、袋走豫章三店2026年4—10月共16份《代销结算表》：%d条明细、%d件、%s元。' % (n_lines_all, gq, format(ga, ',.2f')),
        '2. 袋走豫章2026年6月原表“合计”公式漏计1行（1件38元），本表按明细重算；若按原表合计口径，总计金额为%s元，差38元。' % format(ga - 38, ',.2f'),
        '3. 摩天轮《26.10月》文件表头、备注均为“9月”，本表按文件名计入10月；若实为9月，仅影响月度分布，总计不变。',
        '4. 缺失月份：瑶里9、10月；袋走豫章4、7、9月。表中“—”表示该月无结算表。',
        '5. 详细差异及处理见“数据核对”表；各门店分月汇总见“全部门店明细”表及各门店单独汇总文件。',
    ]
    r = note_lines(ws, r, NCOL, notes)
    r += 1
    merge_put(ws, r, 1, 3, '编制人：　　　　　　　复核人：', font=F_BODY, align='left', border=False, indent=1)
    merge_put(ws, r, 4, 6, '编制日期：2026年11月19日', font=F_BODY, align='left', border=False, indent=1)
    ws.row_dimensions[r].height = 30
    page_setup(ws)

    # all detail
    wd = wb.create_sheet('全部门店明细')
    wd.sheet_view.showGridLines = False
    set_widths(wd, {'A': 16, 'B': 13, 'C': 7, 'D': 25, 'E': 11, 'F': 12, 'G': 14, 'H': 30})
    ND = 8
    merge_put(wd, 1, 1, ND, '福旅聚祥代销结算明细表（全部门店，2026年4月—10月）', font=F_TITLE, border=False)
    wd.row_dimensions[1].height = 30
    merge_put(wd, 2, 1, ND, '（福建福旅聚祥供应链有限公司）　　金额单位：元　数量单位：件', font=F_SUB, border=False)
    table_head(wd, 3, ['门店', '月份', '序号', '产品名称', '数量（件）', '成本价（元）', '结算金额（元）', '备注'], ND)
    rr = 4
    for s in stores:
        for rec in agg[s]['recs']:
            for l in rec['lines']:
                put(wd, rr, 1, s, font=F_BODY)
                put(wd, rr, 2, month_cn(rec['month']), font=F_BODY)
                put(wd, rr, 3, l['no'], font=F_BODY, fmt=QTY)
                put(wd, rr, 4, l['product'], font=F_BODY, align='left', indent=1)
                put(wd, rr, 5, l['qty'], font=F_BODY, fmt=QTY)
                put(wd, rr, 6, l['price'], font=F_BODY, fmt=MONEY)
                put(wd, rr, 7, round(l['qty'] * l['price'], 2), font=F_BODY, fmt=MONEY)
                note = ''
                if s == '袋走豫章门店' and rec['month'] == 6:
                    note = '原表合计漏计此行'
                if s == '摩天轮门店' and rec['month'] == 10:
                    note = '表头写9月，按文件名计10月'
                put(wd, rr, 8, note, font=F_NOTE, align='left')
                wd.row_dimensions[rr].height = 18
                rr += 1
        merge_put(wd, rr, 1, 2, '%s小计（%d个月）' % (s, len(agg[s]['months'])), font=F_HEAD,
                  fill=FILL_TOTAL, align='left', indent=1)
        put(wd, rr, 3, '', font=F_HEAD, fill=FILL_TOTAL)
        put(wd, rr, 4, '', font=F_HEAD, fill=FILL_TOTAL)
        put(wd, rr, 5, agg[s]['qty'], font=F_HEAD, fmt=QTY, fill=FILL_TOTAL)
        put(wd, rr, 6, '—', font=F_HEAD, fill=FILL_TOTAL)
        put(wd, rr, 7, round(agg[s]['amt'], 2), font=F_HEAD, fmt=MONEY, fill=FILL_TOTAL)
        put(wd, rr, 8, '', font=F_HEAD, fill=FILL_TOTAL)
        wd.row_dimensions[rr].height = 20
        rr += 1
    merge_put(wd, rr, 1, 4, '总计（%d个门店、%d个月）' % (len(stores), len(all_months)), font=F_TOTAL,
              fill=FILL_HEAD, align='left', indent=1)
    put(wd, rr, 5, gq, font=F_TOTAL, fmt=QTY, fill=FILL_HEAD)
    put(wd, rr, 6, '—', font=F_TOTAL, fill=FILL_HEAD)
    put(wd, rr, 7, ga, font=F_TOTAL, fmt=MONEY, fill=FILL_HEAD)
    put(wd, rr, 8, '', font=F_TOTAL, fill=FILL_HEAD)
    wd.row_dimensions[rr].height = 22
    wd.freeze_panes = 'A4'
    wd.print_title_rows = '1:3'
    page_setup(wd, landscape=True)

    # data check sheet
    wc = wb.create_sheet('数据核对')
    wc.sheet_view.showGridLines = False
    set_widths(wc, {'A': 6, 'B': 13, 'C': 36, 'D': 62, 'E': 38, 'F': 14})
    NC = 6
    merge_put(wc, 1, 1, NC, '数据核对与待确认事项', font=F_TITLE, border=False)
    wc.row_dimensions[1].height = 30
    table_head(wc, 2, ['序号', '类型', '涉及文件/范围', '问题描述', '处理方式', '影响金额（元）'], NC)
    issues = [
        ('期间冲突', '摩天轮门店\\摩天轮门店福旅聚祥26.10月代销结算表.xlsx',
         '文件名为“26.10月”，但表头写“2026年9月”、备注写“汇编2026年9月份销售数据”；同目录另有《26.9月》文件（中狗1件55元）。',
         '按文件名计入2026年10月（月度分布可调整，门店合计不变）；建议向门店确认该月归属。', 0),
        ('合计错误', '袋走豫章门店\\袋走豫章门店福旅聚祥26年6月代销结算表.xlsx',
         '“合计”公式为SUM(C3:C3)、SUM(E3:E3)，仅汇总第1行；第2行“懒腰猫（小）”1件38元未计入，原表显示1件55元。',
         '本表按明细重算为2件93元，并在汇总/明细中标注。', 38),
        ('名称不一致', '摩天轮门店全部月份',
         '原表表头门店名为“摩小星门店”，文件名与目录口径为“摩天轮门店”。',
         '汇总表沿用“摩天轮门店”，原表月表保留原样。', 0),
        ('缺失月份', '瑶里门店',
         '目录中无2026年9月、10月结算表。', '按现有5个月汇总，缺月以“—”标示。', 0),
        ('缺失月份', '袋走豫章门店',
         '目录中无2026年4月、7月、9月结算表（5月起有记录）。', '按现有4个月汇总，缺月以“—”标示。', 0),
        ('文件命名', '摩天轮8月、袋走豫章5月',
         '文件名末尾带“(1)”，疑为重复下载；内容与表头月份一致，未见同名其他版本。', '视为该月唯一版本使用，未重复计入。', 0),
        ('原表未填数量', '摩天轮4、5、7、8、9、10月',
         '原表“合计”行C列（数量）为空，仅有金额合计。', '汇总数量按明细行重新求和。', 0),
        ('成本价来源', '摩天轮4—6月、瑶里4—6月',
         '原表“成本价”为VLOOKUP引用外部工作簿[1]福旅聚祥价格表，链接未随文件保存。',
         '按原表缓存结果固化为数值，避免打开后出现#REF!；建议保留价格表备查。', 0),
    ]
    rr = 3
    for i, (typ, scope, desc, handle, amt) in enumerate(issues, start=1):
        put(wc, rr, 1, i, font=F_BODY, fmt=QTY)
        put(wc, rr, 2, typ, font=F_BODY)
        put(wc, rr, 3, scope, font=F_BODY, align='left', wrap=True)
        put(wc, rr, 4, desc, font=F_BODY, align='left', wrap=True)
        put(wc, rr, 5, handle, font=F_BODY, align='left', wrap=True)
        put(wc, rr, 6, amt if amt else 0, font=F_BODY, fmt=MONEY)
        need = max(-(-len(scope) // 16), -(-len(desc) // 29), -(-len(handle) // 18), 2)
        wc.row_dimensions[rr].height = 15 * need + 8
        rr += 1
    rr += 1
    merge_put(wc, rr, 1, NC,
              '口径说明：本表“结算金额”按明细行“数量×成本价”重算，与原表一致；仅袋走豫章6月因原表公式漏行而不同。'
              '若按原表合计口径，总计为%s元；按明细重算口径为%s元，差38元。' % (format(ga - 38, ',.2f'), format(ga, ',.2f')),
              font=F_NOTE, align='left', wrap=True, border=False, indent=1)
    wc.row_dimensions[rr].height = 34
    page_setup(wc, landscape=True)

    wb.save(path)
    return {'qty': gq, 'amt': ga, 'stores': {s: {'qty': agg[s]['qty'], 'amt': round(agg[s]['amt'], 2)} for s in stores}}


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT)
    data = load_sources()
    summary = {'input': [], 'stores': {}}
    for (store, month), rec in sorted(data.items()):
        summary['input'].append({
            'file': rec['file'], 'store': store, 'month': month,
            'title': rec['title'].replace('\n', ' '),
            'title_month': rec['title_month'],
            'lines': len(rec['lines']), 'sum_qty': rec['sum_qty'], 'sum_amt': rec['sum_amt'],
            'tot_qty': rec['tot_qty'], 'tot_amt': rec['tot_amt'],
        })

    all_recs = {}
    names = {}
    for store in STORE_ORDER:
        recs = [r for (s, m), r in data.items() if s == store]
        recs.sort(key=lambda r: r['month'])
        all_recs[store] = recs
        months = sorted(r['month'] for r in recs)
        fn = '%s_福旅聚祥代销结算汇总_2026年%s.xlsx' % (
            store, ('%d月' % months[0]) if len(months) == 1 else ('%d-%d月' % (months[0], months[-1])))
        info = build_store(store, recs, os.path.join(OUT, fn))
        names[store] = fn
        summary['stores'][store] = info | {'file': fn}

    total_fn = '福旅聚祥代销结算总计_2026年4-10月.xlsx'
    summary['total'] = build_total(all_recs, os.path.join(OUT, total_fn)) | {'file': total_fn}

    with open(os.path.join(SRC, 'summary.json'), 'w', encoding='utf-8') as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=1)
    print('built', len(names), 'store workbooks + 1 total workbook')


if __name__ == '__main__':
    main()
