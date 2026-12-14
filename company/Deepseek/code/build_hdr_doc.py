# -*- coding: utf-8 -*-
"""Build the OBS HDR recording guide DOCX (A4, Chinese)."""
import os
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

PRIMARY = RGBColor(0x1A, 0x6B, 0x8F)
DARK = RGBColor(0x14, 0x38, 0x4A)
TEXT = RGBColor(0x1F, 0x25, 0x30)
MUTED = RGBColor(0x5B, 0x67, 0x74)
SOFT = RGBColor(0x7F, 0xB6, 0xCE)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
CN_FONT = "微软雅黑"

def set_run_font(run, size=None, bold=None, color=None, font=CN_FONT):
    run.font.name = font
    r = run._element
    rPr = r.get_or_add_rPr()
    rFonts = rPr.find(qn("w:rFonts"))
    if rFonts is None:
        rFonts = OxmlElement("w:rFonts")
        rPr.append(rFonts)
    rFonts.set(qn("w:ascii"), font)
    rFonts.set(qn("w:hAnsi"), font)
    rFonts.set(qn("w:eastAsia"), font)
    rFonts.set(qn("w:cs"), font)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color

def shade(el, hexfill):
    tcPr = el.get_or_add_tcPr() if hasattr(el, "get_or_add_tcPr") else el
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hexfill)
    tcPr.append(shd)

def cell_borders(cell, left=None, bottom=None, top=None, right=None):
    tcPr = cell._tc.get_or_add_tcPr()
    borders = OxmlElement("w:tcBorders")
    for edge, spec in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        if spec is None:
            continue
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), spec.get("val", "single"))
        el.set(qn("w:sz"), str(spec.get("sz", 4)))
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), spec.get("color", "DFE6EC"))
        borders.append(el)
    tcPr.append(borders)

def cell_margins(cell, top=50, bottom=50, left=90, right=90):
    tcPr = cell._tc.get_or_add_tcPr()
    mar = OxmlElement("w:tcMar")
    for edge, val in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        mar.append(el)
    tcPr.append(mar)

def table_borders(table, color="DFE6EC", sz=4):
    tbl = table._tbl
    tblPr = tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), str(sz))
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color)
        borders.append(el)
    tblPr.append(borders)

def table_layout_fixed(table, widths_cm):
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    tbl = table._tbl
    tblPr = tbl.tblPr
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblPr.append(layout)
    for row in table.rows:
        for idx, w in enumerate(widths_cm):
            row.cells[idx].width = Cm(w)

def prevent_split(table):
    for row in table.rows:
        trPr = row._tr.get_or_add_trPr()
        cant = OxmlElement("w:cantSplit")
        trPr.append(cant)

def para_border_bottom(p, color="DFE5EA", sz=6, space=4):
    pPr = p._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(sz))
    bottom.set(qn("w:space"), str(space))
    bottom.set(qn("w:color"), color)
    pBdr.append(bottom)
    pPr.append(pBdr)

def spacing(p, before=0, after=3, line=1.35):
    pf = p.paragraph_format
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.line_spacing = line

def add_para(doc, text="", size=9.5, bold=False, color=TEXT, before=0, after=3,
             align=None, line=1.35, keep_next=False):
    p = doc.add_paragraph()
    spacing(p, before, after, line)
    if align is not None:
        p.alignment = align
    if keep_next:
        p.paragraph_format.keep_with_next = True
    if text:
        r = p.add_run(text)
        set_run_font(r, size=size, bold=bold, color=color)
    return p

def section(doc, num, title):
    p = doc.add_paragraph()
    spacing(p, before=13, after=6, line=1.15)
    p.paragraph_format.keep_with_next = True
    r1 = p.add_run(num + "  ")
    set_run_font(r1, size=11.5, bold=True, color=PRIMARY)
    r2 = p.add_run(title)
    set_run_font(r2, size=11.5, bold=True, color=DARK)
    para_border_bottom(p)
    return p

def sub(doc, text):
    p = doc.add_paragraph()
    spacing(p, before=7, after=2, line=1.2)
    p.paragraph_format.keep_with_next = True
    r = p.add_run(text)
    set_run_font(r, size=9.8, bold=True, color=RGBColor(0x1A, 0x3A, 0x4A))
    return p

def rich(p, parts):
    """parts: list of (text, dict(kwargs))"""
    for text, kw in parts:
        r = p.add_run(text)
        set_run_font(r, **kw)

def add_table(doc, headers, rows, widths, header_fill="EEF4F7", fsize=8.6,
              first_col_bold=False, zebra=True):
    t = doc.add_table(rows=1, cols=len(headers))
    table_borders(t)
    hdr = t.rows[0]
    for i, h in enumerate(headers):
        cell = hdr.cells[i]
        shade(cell._tc, header_fill)
        cell_margins(cell)
        p = cell.paragraphs[0]
        spacing(p, 1, 1, 1.1)
        r = p.add_run(h)
        set_run_font(r, size=8.4, bold=True, color=RGBColor(0x14, 0x42, 0x5A))
    for ri, row in enumerate(rows):
        cells = t.add_row().cells
        for ci, val in enumerate(row):
            cell = cells[ci]
            cell_margins(cell)
            if zebra and ri % 2 == 1:
                shade(cell._tc, "FAFCFD")
            p = cell.paragraphs[0]
            spacing(p, 1, 1, 1.2)
            r = p.add_run(val)
            bold = first_col_bold and ci == 0
            set_run_font(r, size=fsize, bold=bold,
                         color=RGBColor(0x12, 0x38, 0x4A) if bold else RGBColor(0x33, 0x41, 0x4F))
    table_layout_fixed(t, widths)
    prevent_split(t)
    return t

def boxed(doc, fill, border_color, runs, width=17.0, before=6, after=6):
    t = doc.add_table(rows=1, cols=1)
    table_borders(t, color=fill, sz=4)
    cell = t.rows[0].cells[0]
    shade(cell._tc, fill)
    cell_borders(cell, left={"val": "single", "sz": 18, "color": border_color})
    cell_margins(cell, top=70, bottom=70, left=140, right=120)
    p = cell.paragraphs[0]
    spacing(p, 1, 1, 1.3)
    rich(p, runs)
    table_layout_fixed(t, [width])
    prevent_split(t)
    sp = doc.add_paragraph()
    spacing(sp, 0, max(0, after - before), 1.0)
    for r in sp.runs:
        pass
    return t

def add_page_number_footer(section_obj):
    footer = section_obj.footer
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    spacing(p, 0, 0, 1.0)

    def fld(instr):
        fldChar1 = OxmlElement("w:fldChar"); fldChar1.set(qn("w:fldCharType"), "begin")
        instrText = OxmlElement("w:instrText"); instrText.set(qn("xml:space"), "preserve")
        instrText.text = instr
        fldChar2 = OxmlElement("w:fldChar"); fldChar2.set(qn("w:fldCharType"), "separate")
        t = OxmlElement("w:t"); t.text = "1"
        fldChar3 = OxmlElement("w:fldChar"); fldChar3.set(qn("w:fldCharType"), "end")
        return [fldChar1, instrText, fldChar2, t, fldChar3]

    r0 = p.add_run("OBS HDR 录制配置方案   ·   ")
    set_run_font(r0, size=7.5, color=RGBColor(0x8A, 0x95, 0xA1))
    r1 = p.add_run("第 ")
    set_run_font(r1, size=7.5, color=RGBColor(0x8A, 0x95, 0xA1))
    run = p.add_run()
    for el in fld(" PAGE "):
        run._r.append(el)
    set_run_font(run, size=7.5, color=RGBColor(0x8A, 0x95, 0xA1))
    r2 = p.add_run(" 页 / 共 ")
    set_run_font(r2, size=7.5, color=RGBColor(0x8A, 0x95, 0xA1))
    run2 = p.add_run()
    for el in fld(" NUMPAGES "):
        run2._r.append(el)
    set_run_font(run2, size=7.5, color=RGBColor(0x8A, 0x95, 0xA1))
    r3 = p.add_run(" 页")
    set_run_font(r3, size=7.5, color=RGBColor(0x8A, 0x95, 0xA1))


doc = Document()
cp = doc.core_properties
cp.title = "用 OBS 录制 HDR 显示器游戏画面"
cp.subject = "OBS Studio HDR 录制配置方案（RTX 4080 SUPER · 4K · 60fps · 20 分钟 / 3GB）"
cp.author = "OBS HDR 配置整理"
cp.keywords = "OBS, HDR, Rec.2100, NVENC, HEVC, P010"

# page setup
sec = doc.sections[0]
sec.page_width = Cm(21.0)
sec.page_height = Cm(29.7)
sec.top_margin = Cm(1.5)
sec.bottom_margin = Cm(1.5)
sec.left_margin = Cm(2.0)
sec.right_margin = Cm(2.0)
sec.footer_distance = Cm(0.8)

normal = doc.styles["Normal"]
normal.font.name = CN_FONT
normal.font.size = Pt(9.5)
normal.element.rPr.rFonts.set(qn("w:eastAsia"), CN_FONT)
normal.paragraph_format.space_after = Pt(3)
normal.paragraph_format.line_spacing = 1.35

CONTENT_W = 17.0

# ---------- Cover band ----------
band = doc.add_table(rows=1, cols=1)
table_borders(band, color="14384A", sz=4)
bc = band.rows[0].cells[0]
shade(bc._tc, "14384A")
cell_margins(bc, top=220, bottom=200, left=260, right=220)
p = bc.paragraphs[0]
spacing(p, 0, 4, 1.0)
r = p.add_run("O B S   S T U D I O   ·   H D R   R E C O R D I N G")
set_run_font(r, size=7.5, bold=True, color=SOFT)
p2 = bc.add_paragraph()
spacing(p2, 0, 5, 1.1)
r = p2.add_run("用 OBS 录制 HDR 显示器游戏画面")
set_run_font(r, size=21, bold=True, color=WHITE)
p3 = bc.add_paragraph()
spacing(p3, 0, 0, 1.2)
r = p3.add_run("RTX 4080 SUPER  ·  4K  ·  60 fps  ·  单段 20 分钟、控制在 3 GB 以内")
set_run_font(r, size=9.2, color=RGBColor(0xB9, 0xD3, 0xE0))
table_layout_fixed(band, [CONTENT_W])
prevent_split(band)

p = doc.add_paragraph()
spacing(p, 6, 8, 1.0)
rich(p, [
    ("OBS Studio 31.1+ / 32.x", {"size": 8.2, "bold": True, "color": PRIMARY}),
    ("    ｜    ", {"size": 8.2, "color": RGBColor(0xA8, 0xB4, 0xC0)}),
    ("Windows 11", {"size": 8.2, "bold": True, "color": PRIMARY}),
    ("    ｜    ", {"size": 8.2, "color": RGBColor(0xA8, 0xB4, 0xC0)}),
    ("NVENC HEVC Main10", {"size": 8.2, "bold": True, "color": PRIMARY}),
    ("    ｜    ", {"size": 8.2, "color": RGBColor(0xA8, 0xB4, 0xC0)}),
    ("Rec. 2100 (PQ)", {"size": 8.2, "bold": True, "color": PRIMARY}),
    ("    ｜    ", {"size": 8.2, "color": RGBColor(0xA8, 0xB4, 0xC0)}),
    ("VBR 17 Mbps", {"size": 8.2, "bold": True, "color": PRIMARY}),
])

# ---------- 1 ----------
section(doc, "01", "结论先行")
add_para(doc, "HDR 录制在 OBS 里由三项设置共同决定：色彩管线（P010 + Rec.2100 PQ）、采集源的色彩空间、10-bit 编码器。三者缺一，画面就会偏灰或偏色。体积控制则靠 VBR 码率，而不是 CQP。", after=6)

boxed(doc, "F1F7FA", "1A6B8F", [
    ("本机方案：", {"size": 8.8, "bold": True, "color": DARK}),
    ("游戏采集（Game Capture）→ NVENC HEVC（Main10）→ VBR 目标 17 Mbps → 输出 2560×1440 或 3840×2160 / 60 fps。20 分钟预计约 ", {"size": 8.8, "color": RGBColor(0x33, 0x41, 0x4F)}),
    ("2.6 GB", {"size": 8.8, "bold": True, "color": RGBColor(0x0D, 0x5A, 0x78)}),
    ("，相对 3 GB 上限留出约 14% 余量。", {"size": 8.8, "color": RGBColor(0x33, 0x41, 0x4F)}),
])

# ---------- 2 ----------
section(doc, "02", "三步核心设置")
sub(doc, "① 色彩管线：设置 → 高级（Advanced）")
add_table(doc,
    ["项目", "取值", "说明"],
    [
        ["颜色格式 Color Format", "P010（10-bit, 4:2:0）", "8-bit 的 NV12 会被 OBS 直接警告"],
        ["色彩空间 Color Space", "Rec. 2100 (PQ)", "HDR10 标准传输曲线，兼容性最好"],
        ["色彩范围 Color Range", "Limited / Partial", "官方文档取 Partial，界面显示 Limited"],
        ["SDR 白电平", "203 ~ 300 nit", "影响 SDR 素材在 HDR 画面里的亮度"],
        ["HDR 标称峰值亮度", "1000 nit", "与显示器 / 游戏的峰值一致即可"],
    ],
    [4.6, 5.4, 7.0], first_col_bold=True)

sub(doc, "② 采集源：游戏采集（Game Capture）属性")
add_para(doc, "把 sRGB 色彩空间（32.2.2 中文界面显示为 RGB10A2 Color Space）设为 Rec. 2100 (PQ)。这是最容易被漏掉的一步，漏了就会出现“设置全对但颜色不对”的情况。", after=5)

sub(doc, "③ 编码器：设置 → 输出 → 录像")
add_para(doc, "必须使用 10-bit 的 HEVC (H.265) 或 AV1 硬件编码，并选择 Main10 配置。OBS 内置的 x264 只有 8-bit，配合 Rec.2100 会直接报错。", after=5)

boxed(doc, "FDF7EC", "C98A1E", [
    ("采集源选择：", {"size": 8.8, "bold": True, "color": RGBColor(0x8A, 0x5C, 0x07)}),
    ("HDR 游戏请务必使用「游戏采集」。显示采集 / 窗口采集对 HDR 支持很差，典型症状是整屏发灰、发黑或颜色错乱——这是最常见的踩坑点。", {"size": 8.8, "color": RGBColor(0x4A, 0x3B, 0x22)}),
])

# ---------- 3 ----------
section(doc, "03", "视频与基础参数")
add_table(doc,
    ["项目", "取值", "项目", "取值"],
    [
        ["基础（画布）分辨率", "3840 × 2160", "输出（缩放）分辨率", "2560 × 1440（推荐）"],
        ["缩放滤镜", "Lanczos", "帧率", "60 fps"],
        ["录制格式", "MKV 或 Hybrid MP4", "音频编码", "AAC 160 Kbps"],
    ],
    [3.9, 4.5, 4.0, 4.6], first_col_bold=True)
add_para(doc, "需要 4K 原生录制时，把输出分辨率改为 3840 × 2160。录完用「文件 → 重新封装录像」把 MKV 转成 MP4，兼顾崩溃安全与后期兼容性。", size=8.6, color=MUTED, after=4)

# ---------- 4 ----------
section(doc, "04", "编码与体积控制（关键）")
add_para(doc, "20 分钟 / 3 GB 折算下来，总码率只有约 20 Mbps（含音频）。因此必须用 VBR 锁定码率，不能使用 CQP——CQP 在高动态场景会突破体积上限。", after=5)
add_table(doc,
    ["项目", "取值", "项目", "取值"],
    [
        ["编码器", "NVIDIA NVENC HEVC", "码率控制", "VBR"],
        ["目标码率", "17000 Kbps", "最大码率", "22000 Kbps"],
        ["预设 Preset", "P7（掉帧降 P5）", "调优 Tuning", "High Quality"],
        ["Multipass", "Two Passes (Quarter)", "Profile", "Main10"],
        ["Look-ahead / AQ", "全部开启（含心理视觉）", "最大 B 帧", "4"],
    ],
    [4.6, 3.9, 3.6, 4.9], first_col_bold=True)

boxed(doc, "FDF7EC", "C98A1E", [
    ("提示：", {"size": 8.8, "bold": True, "color": RGBColor(0x8A, 0x5C, 0x07)}),
    ("只有「高级」输出模式才有 CQP / P7 / Two Passes。简单模式的“高质量”档位实际码率偏保守，无法精确控制体积。", {"size": 8.8, "color": RGBColor(0x4A, 0x3B, 0x22)}),
])

# ---------- 5 ----------
section(doc, "05", "分辨率取舍：4K 还是 1440p")
add_para(doc, "同样 17 Mbps 下，三种方案的观感差别很明显：", after=5)
add_table(doc,
    ["方案", "分辨率", "预估体积", "实际观感"],
    [
        ["A", "3840×2160 @60", "≈ 2.6 GB", "静态清晰；快速运动与暗部有涂抹、色块"],
        ["B（推荐）", "2560×1440 @60", "≈ 2.6 GB", "同体积画质明显更好，仍是 HDR"],
        ["C", "1920×1080 @60", "≈ 1.8 GB", "最干净，但分辨率偏低"],
    ],
    [2.6, 4.4, 3.2, 6.8], first_col_bold=True)
add_para(doc, "建议选 B。4K 在 17 Mbps 下会浪费 HDR 的宽容度，暗部渐变和高速镜头明显发糊；1440p 由系统放大到 4K 屏幕，观感差距远小于码率差距。若内容节奏慢（开放世界、剧情、模拟类），A 也可接受；若是 FPS / 竞速，选 B。", after=5)

# ---------- 6 ----------
section(doc, "06", "预期体积核算")
add_table(doc,
    ["项目", "数值"],
    [
        ["视频码率", "17 Mbps × 1200 s ≈ 2.55 GB"],
        ["音频", "0.16 Mbps × 1200 s ≈ 0.02 GB"],
        ["合计", "约 2.6 GB（上限 3 GB，余量约 14%）"],
        ["写入速度", "约 2.1 MB/s，任何 SSD / 机械盘均可"],
    ],
    [5.0, 12.0], first_col_bold=True)

# ---------- 7 ----------
section(doc, "07", "常见问题")
add_table(doc,
    ["现象", "原因与处理"],
    [
        ["录出来灰蒙蒙、对比度低", "多为在 SDR 播放器 / 剪辑软件里看 HDR 文件，属正常；先排查 Windows HDR 是否开启、三处色彩设置是否匹配"],
        ["摄像头 / 浏览器源发灰", "OBS 32.2+ 新增「SDR 合成到 HDR」滤镜，加到这些 SDR 源上即可"],
        ["报错 Cannot perform 10-bit encode", "编码器不支持 10-bit，换 HEVC / AV1 硬件编码"],
        ["报错 Rec. 2100 should use a format with more precision", "颜色格式仍是 8-bit，改回 P010"],
        ["OBS 预览窗口偏暗 / 偏灰", "预览是 tonemap 到 SDR 显示的，不代表录制结果，以文件实测为准"],
        ["游戏采集黑屏 / 抓不到", "改用「采集特定窗口」，或游戏切无边框窗口后重启 OBS"],
        ["多显示器（HDR + SDR 混用）", "把游戏单独全屏放在 HDR 屏上，避免桌面合成混色"],
        ["VLC 播放发灰", "VLC 对 HDR 直通支持差；改用 Win11 媒体播放器或 MPC-HC + madVR"],
    ],
    [5.4, 11.6], first_col_bold=True, fsize=8.4)

# ---------- 8 ----------
section(doc, "08", "录前自检")
t = doc.add_table(rows=1, cols=2)
table_borders(t, color="DFE6EC", sz=4)
checks = [
    ("① 一分钟试录", "录 60 秒看文件大小 ×20：约 130 MB → 总 2.6 GB ✓；约 160 MB → 超 3 GB，把目标码率降到 15 Mbps。"),
    ("② MediaInfo 验真", "确认 BT.2020 / PQ / 10-bit / Mastering display 1000 nits。四项齐全才是真 HDR 文件。"),
]
for i, (h, b) in enumerate(checks):
    c = t.rows[0].cells[i]
    shade(c._tc, "FBFCFD")
    cell_margins(c, top=90, bottom=90, left=130, right=120)
    p = c.paragraphs[0]
    spacing(p, 0, 2, 1.15)
    r = p.add_run(h)
    set_run_font(r, size=8.8, bold=True, color=RGBColor(0x14, 0x42, 0x5A))
    p2 = c.add_paragraph()
    spacing(p2, 0, 0, 1.3)
    r = p2.add_run(b)
    set_run_font(r, size=8.2, color=RGBColor(0x4A, 0x57, 0x65))
table_layout_fixed(t, [8.4, 8.6])
prevent_split(t)

# ---------- 9 ----------
section(doc, "09", "参考")
refs = [
    "OBS 官方知识库 · HDR Configuration — obsproject.com/kb/hdr-configuration",
    "OBS 32.2 发布说明（SDR 合成到 HDR 滤镜）— obsproject.com/blog/obs-studio-32-2-release-notes",
    "Elgato · Record HDR gameplay with OBS Studio — elgato.com",
]
for ref in refs:
    p = doc.add_paragraph()
    spacing(p, 0, 2, 1.3)
    p.paragraph_format.left_indent = Cm(0.45)
    p.paragraph_format.first_line_indent = Cm(-0.45)
    r = p.add_run("·  " + ref)
    set_run_font(r, size=8.4, color=RGBColor(0x4A, 0x57, 0x65))

p = doc.add_paragraph()
spacing(p, 8, 0, 1.0)
para_border_bottom(p, color="E3E9EE", sz=4, space=1)
p2 = doc.add_paragraph()
spacing(p2, 4, 0, 1.3)
r = p2.add_run("本文档由对话整理生成 · 参数基于 OBS Studio 32.x 界面与 RTX 4080 SUPER（Ada 架构 NVENC）。版本差异可能导致选项名称略有不同，以实际界面为准。")
set_run_font(r, size=7.6, color=RGBColor(0x7B, 0x87, 0x94))

add_page_number_footer(sec)

out = r"C:\Users\Administrator\Documents\deepseek-harness\default-workspace\OBS-HDR录制配置方案.docx"
doc.save(out)
print("saved", out, os.path.getsize(out))

