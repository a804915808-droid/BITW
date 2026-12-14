# -*- coding: utf-8 -*-
"""生成内部往来清理专项报告（公文格式）"""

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

PLACEHOLDER = re.compile(r"(【[^】]*】)")
NBSP = "\u00a0"


def lock(text):
    """把【…】内的空格换成不换行空格，避免占位符被拆到两行。"""
    return re.sub(
        r"【[^】]*】",
        lambda m: "【" + m.group(0)[1:-1].replace("　", NBSP).replace(" ", NBSP) + "】",
        text,
    )


def set_font(run, east=BODY_FONT, size=16, bold=False, color=None):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.name = LATIN_FONT
    if color is not None:
        run.font.color.rgb = color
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
    """写入文本，并把【…】占位符标注为黄色底纹，便于替换。"""
    for seg in PLACEHOLDER.split(lock(text)):
        if not seg:
            continue
        run = p.add_run(seg)
        set_font(run, east=east, size=size, bold=bold)
        if seg.startswith("【") and seg.endswith("】"):
            run.font.highlight_color = WD_COLOR_INDEX.YELLOW


def para(text="", indent=True, align=None, east=BODY_FONT, size=16, bold=False,
         before=0, after=0, line=28, keep=False):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.line_spacing = Pt(line)
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.first_line_indent = Pt(size * 2) if indent else Pt(0)
    if align is not None:
        p.alignment = align
    if keep:
        pf.keep_with_next = True
    add_text(p, text, east=east, size=size, bold=bold)
    return p


def h1(text):
    return para(text, east=HEAD_FONT, before=10, after=4, keep=True)


def h2(text):
    return para(text, east=SUB_FONT, before=6, after=2, keep=True)


def shade(cell, fill="F2F2F2"):
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tcpr.append(shd)


def make_table(caption, headers, rows, widths, note=None, size=9):
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_before = Pt(6)
    cap.paragraph_format.space_after = Pt(3)
    cap.paragraph_format.line_spacing = Pt(20)
    cap.paragraph_format.keep_with_next = True
    set_font(cap.add_run(caption), east=HEAD_FONT, size=12)

    table = doc.add_table(rows=1, cols=len(headers))
    table.style = "Table Grid"
    table.alignment = 1  # center
    table.autofit = False

    tbl = table._tbl
    tblpr = tbl.tblPr
    tblw = OxmlElement("w:tblW")
    tblw.set(qn("w:type"), "dxa")
    tblw.set(qn("w:w"), str(int(sum(widths) * 567)))
    tblpr.append(tblw)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblpr.append(layout)

    # 单元格左右边距收窄，避免窄列频繁折行
    cellmar = OxmlElement("w:tblCellMar")
    for side, w in (("left", 85), ("right", 85)):
        el = OxmlElement("w:" + side)
        el.set(qn("w:w"), str(w))
        el.set(qn("w:type"), "dxa")
        cellmar.append(el)
    tblpr.append(cellmar)

    # 关键：设置网格列宽，fixed 布局下以 tblGrid 为准
    for i, w in enumerate(widths):
        table.columns[i].width = Cm(w)

    # 表头
    hdr = table.rows[0]
    trpr = hdr._tr.get_or_add_trPr()
    th = OxmlElement("w:tblHeader")
    th.set(qn("w:val"), "true")
    trpr.append(th)
    for i, text in enumerate(headers):
        cell = hdr.cells[i]
        cell.width = Cm(widths[i])
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        shade(cell)
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.line_spacing = 1.0
        p.paragraph_format.space_before = Pt(1.5)
        p.paragraph_format.space_after = Pt(1.5)
        set_font(p.add_run(text), east=HEAD_FONT, size=size)

    for row in rows:
        cells = table.add_row().cells
        for i, text in enumerate(row):
            cell = cells[i]
            cell.width = Cm(widths[i])
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            p = cell.paragraphs[0]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.line_spacing = 1.0
            p.paragraph_format.space_before = Pt(1.5)
            p.paragraph_format.space_after = Pt(1.5)
            add_text(p, text, size=size)

    if note:
        p = doc.add_paragraph()
        pf = p.paragraph_format
        pf.space_before = Pt(2)
        pf.space_after = Pt(6)
        pf.line_spacing = Pt(18)
        add_text(p, note, size=10.5)
    return table


def add_page_number(section):
    footer = section.footer
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(0)
    r1 = p.add_run("— ")
    set_font(r1, size=14)
    run = p.add_run()
    set_font(run, size=14)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr)
    run._r.append(fld_sep)
    run._r.append(fld_end)
    r2 = p.add_run(" —")
    set_font(r2, size=14)


doc = Document()

# 页面设置：A4，公文版心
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

add_page_number(sec)

# ---------------- 标题 ----------------
TITLE_LINES = [
    "关于对福州市鼓楼区福旅厨禾秀企业管理",
    "有限责任公司、福建闽宿酒店有限公司",
    "内部往来款项清理情况的专项报告",
]
for i, line in enumerate(TITLE_LINES):
    tp = doc.add_paragraph()
    tp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    tp.paragraph_format.space_before = Pt(0)
    tp.paragraph_format.space_after = Pt(24) if i == len(TITLE_LINES) - 1 else Pt(0)
    tp.paragraph_format.line_spacing = Pt(34)
    tp.paragraph_format.keep_with_next = True
    set_font(tp.add_run(line), east=TITLE_FONT, size=22)

# ---------------- 主送 ----------------
para("集团内部往来清理工作领导小组：", indent=False, before=0, after=0)

para("根据集团关于开展内部往来款项专项清理工作的统一部署，我公司对截至2026年10月31日"
     "与集团内部各单位的往来款项进行了全面清理。经清理，福州市鼓楼区福旅厨禾秀企业管理有限"
     "责任公司（以下简称“厨禾秀公司”）、福建闽宿酒店有限公司（以下简称“闽宿酒店”）两家"
     "单位欠付我公司货款金额较大、账龄较长，因结算周期过长、经办人员离职、付款要件未能交接"
     "等原因，经多轮对账协商仍未达成一致。按照“摸清底数、分类处置、一笔一策”的要求，现将"
     "有关情况报告如下。")

# ---------------- 一 ----------------
h1("一、往来基本情况")

h2("（一）业务合作背景")
para("我公司作为集团供应链集中采购与供应平台，自【　20XX　】年起向厨禾秀公司、闽宿酒店供应"
     "食材、酒水饮料、客房用品及餐饮、酒店运营物资。双方按年度签订《物资采购框架合同》，"
     "约定按月结算，账期为收货验收合格并取得增值税专用发票后30至60日。业务模式为“先货后款、"
     "月度对账、凭票付款”。厨禾秀公司、闽宿酒店分属餐饮管理板块和酒店运营板块，与本公司分属"
     "不同板块，属跨板块内部交易。")

h2("（二）往来余额情况")
para("截至2026年10月31日，两家单位欠付我公司货款合计【　　】万元。其中：厨禾秀公司"
     "【　　】万元，闽宿酒店【　　】万元。经与两家单位财务账面核对，双方确认金额与本公司"
     "账面金额存在差异，具体情况如下：")

make_table(
    "表1  内部往来余额表（截至2026年10月31日）",
    ["序号", "债务单位", "所属板块", "主要业务内容", "账面应收\n余额", "对方确认\n金额", "差异\n金额", "最长账龄"],
    [
        ["1", "厨禾秀公司", "餐饮管理板块", "食材、酒水饮料及餐饮运营物资", "【　】", "【　】", "【　】", "【　】年【　】个月"],
        ["2", "闽宿酒店", "酒店运营板块", "食材、客房用品及酒店运营物资", "【　】", "【　】", "【　】", "【　】年【　】个月"],
        ["合计", "—", "—", "—", "【　】", "【　】", "【　】", "—"],
    ],
    widths=[1.0, 2.6, 2.2, 3.2, 1.7, 1.7, 1.4, 1.8],
    note="注：1.金额单位为万元，为含税口径，最终以双方签署的《往来款项确认书》为准。"
         "2.厨禾秀公司即福州市鼓楼区福旅厨禾秀企业管理有限责任公司，闽宿酒店即福建闽宿酒店有限公司。",
)

h2("（三）账龄结构")
para("从账龄结构看，两家单位欠款主要形成于【　20XX　】年至【　20XX　】年，2年以上账龄占"
     "比约【　　】%，已远远超过合同约定的结算周期。具体账龄分布如下：")

make_table(
    "表2  应收账款账龄结构表（单位：万元）",
    ["账龄区间", "厨禾秀公司", "闽宿酒店", "合计", "占比"],
    [
        ["1年以内（含1年）", "【　】", "【　】", "【　】", "【　】%"],
        ["1年至2年（含2年）", "【　】", "【　】", "【　】", "【　】%"],
        ["2年至3年（含3年）", "【　】", "【　】", "【　】", "【　】%"],
        ["3年以上", "【　】", "【　】", "【　】", "【　】%"],
        ["合计", "【　】", "【　】", "【　】", "100%"],
    ],
    widths=[4.0, 3.0, 3.0, 2.8, 2.8],
)

# ---------------- 二 ----------------
h1("二、清理工作开展情况")

para("（一）发出对账函证。2026年【　】月【　】日，我公司向两家单位分别发出《往来款项对账函》，"
     "要求核对截至基准日的往来余额及业务明细，并附送逐笔挂账清单。")
para("（二）调阅业务资料。组织财务、业务人员调取框架合同、采购订单、送货单、验收单、发票及"
     "银行回单等原始资料，逐笔梳理挂账的形成过程、结算节点和未付款原因。")
para("（三）开展沟通协商。2026年【　】月以来，我公司分管领导先后【　】次带队赴两家单位沟通，"
     "就余额确认、差异处理、付款安排等事项进行协商，并形成会议纪要。")
para("（四）纳入清理台账。按集团要求将两家单位往来纳入内部往来清理台账，实行月度跟踪、"
     "季度通报。")

para("从对账结果看，厨禾秀公司已书面回函确认【　　】万元，尚有【　　】万元存在异议；"
     "闽宿酒店已书面回函确认【　　】万元，尚有【　　】万元存在异议。两家单位均表示对"
     "无争议部分愿意付款，但对争议部分及付款时点未能与我公司达成一致意见。")

# ---------------- 三 ----------------
h1("三、无法协商一致的主要原因")

para("经梳理，两家单位与我公司未能就往来款项清理方案协商一致，既有结算周期过长形成的历史"
     "沉淀因素，也有经办人员离职导致付款手续要件缺失的现实障碍，同时还存在跨板块管理协调"
     "不畅等深层次原因。具体如下：")

h2("（一）结算周期过长，历史挂账持续沉淀")
para("一是合同约定与实际执行偏差较大。合同约定月结30至60天，但受业务连续发生、对方内部"
     "审批环节多、资金安排优先序等因素影响，实际付款普遍滞后3至6个月，部分月份甚至跨年度"
     "支付，导致挂账余额滚动累积，期间发生额与期末余额难以逐笔对应。")
para("二是对账机制长期缺位。双方未严格执行月度对账，多以季度或年终集中对账，且对账仅核对"
     "总额、不核对明细，出现差异后追溯困难，日积月累形成“糊涂账”。")
para("三是历史单据保管不善。部分年度的送货单、验收单、过磅单等原始凭证缺失、字迹不清或"
     "仅有复印件，无法完整还原货物交付的数量、单价和时间，对方据此对部分金额不予确认。")
para("四是跨年度挂账涉及损益归属。部分款项形成于以前年度，涉及成本费用的会计期间归属和"
     "以前年度损益调整，双方财务对差异调整的期间和方式存在不同意见。")

h2("（二）经办人员离职，付款手续要件未完成交接")
para("一是关键岗位人员变动集中。原业务经办人、采购对接人及财务经办人于【　20XX　】年至"
     "【　20XX　】年间相继离职，离职时未按规定办理书面交接手续，岗位工作出现空档，历史"
     "业务无人接续。")
para("二是付款审批要件缺失。付款所需的审批单、发票签收记录、验收确认单、合同补充协议等"
     "资料未随岗移交，部分资料仅保存在离职人员个人电脑、微信或邮箱中，现无法调取，付款"
     "流程因要件不全无法在系统中发起或流转。")
para("三是接手人员情况不熟。现任经办人员对历史业务的背景、数量、价格及结算口径不了解，"
     "难以对挂账金额作出确认，也不敢贸然签字付款，形成“新人不认旧账”的局面。")
para("四是责任界定不清。因交接记录缺失，难以区分未付款的原因究竟系货物质量、数量存在"
     "争议，还是单纯的手续未完备，双方对责任归属各执一词，协商难以推进。")

h2("（三）双方对债权金额及责任认定存在分歧")
para("一是退货、折让及质量扣款未及时确认。部分批次物资存在质量异议、退货或折价处理情形，"
     "但未形成书面确认文件，双方挂账金额不一致。")
para("二是费用承担主体约定不明。运费、装卸费、仓储费及运输途中损耗的承担方式，部分合同"
     "条款约定不清，双方理解不同。")
para("三是对“未开票即未结算”认识不同。对方以未收到发票、未完成验收为由暂缓确认，我公司"
     "以货物已交付、风险已转移为由主张债权成立，双方对债权成立时点存在分歧。")

h2("（四）跨板块管理壁垒与考核导向影响")
para("一是分属不同板块，考核侧重不同。两家单位分属餐饮管理、酒店运营板块，考核以各自板块"
     "利润和现金流为主，对内部往来清偿缺乏刚性约束，存在“能拖则拖、先外后内”的倾向。")
para("二是内部结算口径不统一。在内部转移定价、结算周期、票据流转、系统对接等方面执行口径"
     "存在差异，增加了对账和结算的难度。")
para("三是缺乏有效的争议协调机制。跨板块争议缺少集团层面统一的协调、裁决和考核挂钩机制，"
     "双方多次协商均未形成书面结论，问题长期悬而未决。")

h2("（五）合同及证据链不够完整")
para("一是部分年度未签订书面框架合同，仅有订单和送货记录，债权依据不够充分。二是部分签收"
     "人员未取得授权委托书，签收效力存在瑕疵。三是往来函证、会议纪要等过程性文件未及时"
     "归档，协商过程难以固化，一旦进入诉讼程序举证困难。")

# ---------------- 四 ----------------
h1("四、化债方案")

h2("（一）总体思路")
para("坚持“确认存量、锁定债权、分期化解、闭环管理”的总体思路，按照“先易后难、先确认后"
     "清偿、先协商后诉讼”的原则，对两家单位实行“一企一策”。力争2026年12月底前完成余额"
     "确认和争议核查，2027年1月起进入分期清偿，2027年12月31日前完成存量往来清零或按规定"
     "履行核销程序；2026年新增业务实现“月结月清、零挂账”。")

h2("（二）分类处置方案")
para("1.无争议部分：对账确认加分期还款（主方案）", indent=True, east=SUB_FONT)
para("（1）签署确认文件。以2026年10月31日为基准日，双方财务核对一致后签署《往来款项确认书》，"
     "逐笔列明业务内容、发生时间、金额、已付未付情况，固定债权并中断诉讼时效。")
para("（2）签订分期还款协议。对确认无争议的金额，签订《分期还款协议》，约定首付比例不低于"
     "20%，余款自2027年1月起分【　6至12　】期支付，最迟于2027年12月31日前付清。")
para("（3）明确还款要素。逐期约定还款金额、还款日期和收款账户；逾期未付的，按日万分之五"
     "计收违约金，我公司有权宣布剩余款项提前到期，要求一次性清偿。")
para("（4）落实资金来源。以两家单位经营活动现金流为主，不足部分由所属板块统筹调剂，或按"
     "集团规定申请内部资金支持，确保还款计划可执行、可落地。")
para("（5）设置约束条件。还款期间，两家单位不得新增挂账；新发生业务实行“现款现货”或"
     "“月结月清”，对逾期未按约定付款的，暂停供货并书面提示风险。")

para("2.争议部分：专项核查加分类处理", indent=True, east=SUB_FONT)
para("（1）成立核查小组。由我公司财务、业务、法务人员组成专项核查小组，会同对方逐笔核对"
     "争议明细，于2026年12月31日前形成《争议款项核查报告》。")
para("（2）补充证据链条。对因单据缺失但业务真实发生的，通过调取银行流水、物流签收记录、"
     "微信及邮件往来记录、离职人员书面说明等方式补充证据，经双方确认后纳入分期还款范围。")
para("（3）协商价款调整。对因质量、数量、折让产生的差异，按合同约定和实际情况协商调整，"
     "签署《价款调整确认单》，据实调整挂账金额。")
para("（4）依规核销兜底。对经核查确无证据支持、对方始终不予确认的部分，按《企业会计准则》"
     "和集团有关规定计提坏账准备，履行审批程序后核销；单笔核销金额超过【　　】万元的，"
     "报集团总经理办公会（董事会）审批。")

para("3.特殊情形：以物抵债或第三方代偿（备选）", indent=True, east=SUB_FONT)
para("（1）如债务单位现金流确实困难，可协商以其酒店客房、餐饮、会议等服务按公允价格折抵"
     "债务。抵债价格须经双方确认并履行评估、审批程序，不得高于同期市场价格，不得损害国有"
     "资产权益。")
para("（2）可由所属板块平台公司或集团财务公司代为清偿、承接债权，我公司配合办理债权转让"
     "手续，并按规定履行关联交易审批和信息披露义务。")

para("4.兜底措施：依法维权", indent=True, east=SUB_FONT)
para("对拒不配合对账、无正当理由长期拖欠的，先行发送律师函催告；仍不履行的，依法提起诉讼"
     "或仲裁。诉讼前做好证据固定、财产线索排查和诉讼时效衔接，确保债权可实现、损失可控制。")

h2("（三）分单位化解安排")
make_table(
    "表3  分单位化债安排表",
    ["债务单位", "确认金额\n（万元）", "争议金额\n（万元）", "化解方式", "首付\n比例", "分期\n期数", "完成时限", "责任人"],
    [
        ["厨禾秀公司", "【　】", "【　】", "对账确认＋分期", "≥20%", "【　】期", "2027年12月31日", "【　】"],
        ["闽宿酒店", "【　】", "【　】", "对账确认＋分期", "≥20%", "【　】期", "2027年12月31日", "【　】"],
    ],
    widths=[2.5, 1.8, 1.8, 2.6, 1.7, 1.4, 2.4, 1.4],
    note="注：争议金额经核查确认后并入确认金额，一并纳入分期还款范围；确无法确认的按程序核销。",
)

h2("（四）进度安排")
make_table(
    "表4  清理工作进度安排表",
    ["时间节点", "工作内容", "责任部门"],
    [
        ["2026年11月", "完成对账函证，取得两家单位书面回函", "财务部、业务部"],
        ["2026年12月", "完成争议款项逐笔核查，签署《往来款项确认书》", "财务部、法务"],
        ["2027年1月", "签订《分期还款协议》，收取首期款项", "财务部"],
        ["2027年1—11月", "按协议收取分期款项，按月跟踪并通报进度", "财务部、业务部"],
        ["2027年12月", "完成存量往来清零，未清部分按程序报批核销", "财务部、审计"],
    ],
    widths=[3.0, 8.4, 4.2],
)

# ---------------- 五 ----------------
h1("五、有关建议")

para("（一）成立清收工作专班。由公司分管财务领导任组长，财务、业务、法务部门负责人为成员，"
     "实行“周跟踪、月通报”，将清收任务分解到人、落实到户，纳入部门和个人绩效考核。")
para("（二）补齐证据链条。协调两家单位现任经办人员，对历史业务逐笔补充确认；对已离职人员，"
     "通过电话回访、书面函询等方式取得书面说明并归档，形成完整的“合同—订单—送货—验收—"
     "发票—回款”证据闭环。")
para("（三）及时固定债权。尽快完成《往来款项确认书》签署，避免因诉讼时效届满丧失胜诉权；"
     "对账龄超过两年的款项优先处理，必要时通过公证送达、律师函等方式中断时效。")
para("（四）健全长效机制。一是将内部结算周期压缩至30天以内，实行月度对账、月度清结，"
     "对账差异当月查明、当月处理；二是建立关键岗位离职交接清单制度，付款要件、业务资料、"
     "系统权限一并移交，未完成交接不予办理离职手续；三是将内部往来清收率纳入板块负责人"
     "经营业绩考核，与薪酬兑现挂钩。")
para("（五）强化集团层面协调。对跨板块、双方确实无法协商一致的，提请集团内部往来清理工作"
     "领导小组协调，必要时由集团审计、法务部门介入核查，形成书面处理意见，避免久拖不决。")
para("（六）规范关联交易管理。按照关联交易管理制度要求，完善定价依据、审批程序和文档"
     "留存，确保内部交易价格公允、资料完整，满足年度审计和财务报告披露要求。")

# ---------------- 六 ----------------
h1("六、风险提示")

para("（一）诉讼时效风险。部分款项账龄已接近或超过三年，如不能及时取得对方书面确认，"
     "可能面临丧失胜诉权的风险。")
para("（二）证据缺失风险。原始单据缺失、签收人无权代理等情况，可能导致部分债权难以获得"
     "司法支持。")
para("（三）坏账损失风险。争议款项如最终无法收回，需计提坏账准备或核销，将对公司当期"
     "利润产生影响。")
para("（四）审计与披露风险。内部往来长期挂账、关联交易定价依据不足，可能在年度审计中"
     "被要求调整或在财务报表附注中披露。")
para("（五）履约风险。分期还款协议签订后，如债务单位经营状况恶化，仍存在后续期次款项"
     "无法按期收回的可能，需持续跟踪其经营情况和现金流状况，必要时追加担保措施。")

para("以上报告，请审示。", before=6)

# ---------------- 附件 ----------------
attach = doc.add_paragraph()
attach.paragraph_format.space_before = Pt(12)
attach.paragraph_format.line_spacing = Pt(28)
attach.paragraph_format.keep_with_next = True
set_font(attach.add_run("附件：1.内部往来余额明细表"), size=16)
for line in ["2.往来款项对账函及回函", "3.合同、送货单、验收单等原始资料清单",
             "4.分期还款协议（草案）"]:
    p = doc.add_paragraph()
    p.paragraph_format.line_spacing = Pt(28)
    p.paragraph_format.left_indent = Pt(64)
    p.paragraph_format.keep_with_next = True
    set_font(p.add_run(line), size=16)

# ---------------- 落款 ----------------
blank = doc.add_paragraph()
blank.paragraph_format.line_spacing = Pt(28)
blank.paragraph_format.keep_with_next = True

sign = doc.add_paragraph()
sign.alignment = WD_ALIGN_PARAGRAPH.RIGHT
sign.paragraph_format.right_indent = Pt(32)
sign.paragraph_format.line_spacing = Pt(28)
sign.paragraph_format.keep_with_next = True
set_font(sign.add_run("福建福旅聚祥供应链有限公司"), size=16)

date = doc.add_paragraph()
date.alignment = WD_ALIGN_PARAGRAPH.RIGHT
date.paragraph_format.right_indent = Pt(32)
date.paragraph_format.line_spacing = Pt(28)
set_font(date.add_run("2026年11月5日"), size=16)

doc.core_properties.title = "关于内部往来款项清理情况的专项报告"
doc.core_properties.author = "福建福旅聚祥供应链有限公司"

out = "内部往来清理专项报告（福旅聚祥）.docx"
doc.save(out)
print("saved:", out)
