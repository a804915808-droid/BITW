# -*- coding: utf-8 -*-
"""生成简版内部往来清理报告（公司名称、金额、无法协商一致原因）"""

import re

from docx import Document
from docx.enum.table import WD_ALIGN_VERTICAL
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_COLOR_INDEX
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt

BODY_FONT = "仿宋"
HEAD_FONT = "黑体"
SUB_FONT = "楷体"
TITLE_FONT = "方正小标宋简体"
LATIN_FONT = "Times New Roman"
NBSP = "\u00a0"
PLACEHOLDER = re.compile(r"(【[^】]*】)")


def set_font(run, east=BODY_FONT, size=16, bold=False):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.name = LATIN_FONT
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    rfonts.set(qn("w:ascii"), LATIN_FONT)
    rfonts.set(qn("w:hAnsi"), LATIN_FONT)
    rfonts.set(qn("w:eastAsia"), east)
    rfonts.set(qn("w:cs"), LATIN_FONT)


def add_text(p, text, east=BODY_FONT, size=16, bold=False):
    for seg in PLACEHOLDER.split(text):
        if not seg:
            continue
        run = p.add_run(seg.replace("　", NBSP))
        set_font(run, east=east, size=size, bold=bold)
        if seg.startswith("【") and seg.endswith("】"):
            run.font.highlight_color = WD_COLOR_INDEX.YELLOW


def para(text="", indent=True, east=BODY_FONT, size=16, before=0, after=0, line=28,
         keep=False, align=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.line_spacing = Pt(line)
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.first_line_indent = Pt(size * 2) if indent else Pt(0)
    pf.keep_with_next = keep
    if align is not None:
        p.alignment = align
    add_text(p, text, east=east, size=size)
    return p


def h1(text):
    return para(text, east=HEAD_FONT, before=10, after=4, keep=True)


def table(caption, headers, rows, widths, note=None, size=10.5):
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_before = Pt(8)
    cap.paragraph_format.space_after = Pt(3)
    cap.paragraph_format.line_spacing = Pt(20)
    cap.paragraph_format.keep_with_next = True
    set_font(cap.add_run(caption), east=HEAD_FONT, size=12)

    t = doc.add_table(rows=1, cols=len(headers))
    t.style = "Table Grid"
    t.alignment = 1
    t.autofit = False

    tblpr = t._tbl.tblPr
    tblw = OxmlElement("w:tblW")
    tblw.set(qn("w:type"), "dxa")
    tblw.set(qn("w:w"), str(int(sum(widths) * 567)))
    tblpr.append(tblw)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblpr.append(layout)

    for i, w in enumerate(widths):
        t.columns[i].width = Cm(w)

    hdr = t.rows[0]
    trpr = hdr._tr.get_or_add_trPr()
    th = OxmlElement("w:tblHeader")
    th.set(qn("w:val"), "true")
    trpr.append(th)
    for i, text in enumerate(headers):
        cell = hdr.cells[i]
        cell.width = Cm(widths[i])
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        tcpr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement("w:shd")
        shd.set(qn("w:val"), "clear")
        shd.set(qn("w:color"), "auto")
        shd.set(qn("w:fill"), "F2F2F2")
        tcpr.append(shd)
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.line_spacing = 1.0
        p.paragraph_format.space_before = Pt(2)
        p.paragraph_format.space_after = Pt(2)
        set_font(p.add_run(text), east=HEAD_FONT, size=size)

    for row in rows:
        cells = t.add_row().cells
        for i, text in enumerate(row):
            cell = cells[i]
            cell.width = Cm(widths[i])
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            p = cell.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.line_spacing = 1.0
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(2)
            add_text(p, text, size=size)

    if note:
        p = doc.add_paragraph()
        pf = p.paragraph_format
        pf.space_before = Pt(2)
        pf.space_after = Pt(6)
        pf.line_spacing = Pt(18)
        add_text(p, note, size=10.5)
    return t


def page_number(section):
    p = section.footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r1 = p.add_run("— ")
    set_font(r1, size=14)
    run = p.add_run()
    set_font(run, size=14)
    for tag, attr, val in (("w:fldChar", "w:fldCharType", "begin"),):
        el = OxmlElement(tag)
        el.set(qn(attr), val)
        run._r.append(el)
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    run._r.append(instr)
    sep = OxmlElement("w:fldChar")
    sep.set(qn("w:fldCharType"), "separate")
    run._r.append(sep)
    end = OxmlElement("w:fldChar")
    end.set(qn("w:fldCharType"), "end")
    run._r.append(end)
    r2 = p.add_run(" —")
    set_font(r2, size=14)


doc = Document()
sec = doc.sections[0]
sec.page_width = Cm(21.0)
sec.page_height = Cm(29.7)
sec.top_margin = Cm(3.7)
sec.bottom_margin = Cm(3.5)
sec.left_margin = Cm(2.8)
sec.right_margin = Cm(2.6)
sec.footer_distance = Cm(2.5)

normal = doc.styles["Normal"]
normal.font.name = LATIN_FONT
normal.font.size = Pt(16)
normal.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)

page_number(sec)

# 标题
TITLE_LINES = [
    "关于对福州市鼓楼区福旅厨禾秀企业管理",
    "有限责任公司、福建闽宿酒店有限公司",
    "内部往来清理情况的报告",
]
for i, line in enumerate(TITLE_LINES):
    tp = doc.add_paragraph()
    tp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    tp.paragraph_format.space_before = Pt(0)
    tp.paragraph_format.space_after = Pt(24) if i == len(TITLE_LINES) - 1 else Pt(0)
    tp.paragraph_format.line_spacing = Pt(34)
    tp.paragraph_format.keep_with_next = True
    set_font(tp.add_run(line), east=TITLE_FONT, size=22)

# 主送
para("集团内部往来清理工作领导小组：", indent=False)

para("按照集团内部往来清理工作部署，我公司对与福州市鼓楼区福旅厨禾秀企业管理有限责任公司"
     "（以下简称“厨禾秀公司”）、福建闽宿酒店有限公司（以下简称“闽宿酒店”）之间的往来款项"
     "进行了清理核对。经多轮沟通，两家单位均未能就款项确认和支付达成一致。现将"
     "有关情况报告如下。")

# 一
h1("一、往来单位及金额")

para("截至2026年10月31日，厨禾秀公司、闽宿酒店欠付我公司款项合计2,096.50万元，具体如下：")

table(
    "表  内部往来余额表（截至2026年10月31日）",
    ["序号", "单位名称", "金额（万元）"],
    [
        ["1", "福州市鼓楼区福旅厨禾秀企业管理有限责任公司", "894.50"],
        ["2", "福建闽宿酒店有限公司", "1,202.00"],
        ["合计", "—", "2,096.50"],
    ],
    widths=[1.6, 9.8, 4.2],
    note="注：上述金额为我公司账面应收余额，尚未取得两家单位书面确认。",
    size=10.5,
)

para("上述款项系我公司向两家单位供应食材、客房用品及酒店运营物资形成，账龄均已超过两年。")

# 二
h1("二、无法协商一致的原因")

para("经与两家单位多次沟通，两家单位反映的情况一致，均未能就往来金额的确认和付款办理"
     "达成一致，主要原因如下：")

para("（一）结算周期过长，账龄已逾两年。上述款项形成于两年前，业务发生后未及时对账结算，"
     "挂账时间已超过两年。因时间久远，双方经办人员对具体业务笔数、金额均记忆不清，"
     "原始业务资料难以完整还原。")

para("（二）经办人员离职，付款手续文件未交接。原负责对接的同事已离职，离职时未办理书面"
     "交接，付款所需的确认单等手续文件未随岗移交，现无原始确认单可以提供。")

para("（三）对方以缺少确认单为由无法核查。对方财务明确表示“原先的确认单有么”“过去两年了"
     "我都记不清了”“没有确认单，我怎么去查”，因缺少确认单等付款要件，对方无法核实往来"
     "金额，付款审批流程无法发起，款项长期未能支付。")

para("（四）双方未形成书面对账确认。往来款项仅有我公司账面记录和部分业务单据，未经双方"
     "签章确认，债权依据不够充分，进一步加大了协商难度。")

# 三
h1("三、坏账处理方案")

para("上述款项账龄均已超过两年，两家单位始终不予确认，付款要件缺失，经多次催收无法收回，"
     "已符合坏账确认条件。拟按以下方案处理：")

para("（一）认定坏账并全额计提。依据《企业会计准则第22号——金融工具确认和计量》及集团"
     "应收款项管理规定，将上述两笔款项认定为坏账，于2026年度全额计提坏账准备，"
     "合计2,096.50万元，预计减少公司当年利润总额2,096.50万元。")

para("（二）履行审批程序。由业务部门提出核销申请，说明款项形成过程、催收经过及无法收回"
     "原因；财务部门审核账务处理和证据资料；法务部门出具法律意见；经公司总经理办公会"
     "审议后按权限报集团审批，重大事项报董事会审批。")

para("（三）规范账务和税务处理。核销时冲减已计提的坏账准备，计入当期损益；按照《企业"
     "资产损失所得税税前扣除管理办法》（国家税务总局公告2011年第25号）留存合同、订单、"
     "送货单、发票及催收记录等资料备查，符合条件的在企业所得税汇算清缴时申报税前扣除。")

para("（四）坚持账销案存。核销后不放弃债权，建立核销台账和备查簿，继续跟踪两家单位经营"
     "和资金状况；如后续取得对方确认或对方付款，及时收回并冲回已核销款项。")

para("（五）分析成因、落实整改。针对结算周期过长、经办人员离职未办理交接等问题，完善"
     "月度对账、离职交接和内部往来管理制度，明确责任，防止类似问题再次发生。")

# 落款
for _ in range(1):
    doc.add_paragraph()

sign = doc.add_paragraph()
sign.alignment = WD_ALIGN_PARAGRAPH.RIGHT
sign.paragraph_format.right_indent = Pt(32)
sign.paragraph_format.line_spacing = Pt(28)
set_font(sign.add_run("福建福旅聚祥供应链有限公司"), size=16)

date = doc.add_paragraph()
date.alignment = WD_ALIGN_PARAGRAPH.RIGHT
date.paragraph_format.right_indent = Pt(32)
date.paragraph_format.line_spacing = Pt(28)
set_font(date.add_run("2026年11月5日"), size=16)

doc.core_properties.title = "关于内部往来清理情况的报告"
doc.core_properties.author = "福建福旅聚祥供应链有限公司"

out = "内部往来清理报告（厨禾秀、闽宿）-坏账版.docx"
doc.save(out)
print("saved:", out)
