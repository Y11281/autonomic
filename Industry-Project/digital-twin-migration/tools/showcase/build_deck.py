"""生成展示用 PPTX：15 页，奶油底 + 陶土色 + 品牌蓝，含官方站点与品牌标识。"""
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE
from pptx.oxml.ns import qn
from lxml import etree
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
ASSETS = os.path.join(ROOT, 'ppt_decks', 'showcase_deck_20261208', 'assets')
OUT = os.path.join(ROOT, 'ppt_decks', 'showcase_deck_20261208', 'waretwin-showcase.pptx')

CREAM = RGBColor(0xF6, 0xF3, 0xEC)
PAPER = RGBColor(0xFB, 0xF9, 0xF4)
INK = RGBColor(0x1D, 0x1B, 0x19)
INK2 = RGBColor(0x55, 0x52, 0x4C)
MUTED = RGBColor(0x8E, 0x8A, 0x82)
CLAY = RGBColor(0xD9, 0x77, 0x57)
CLAY_D = RGBColor(0xB3, 0x5C, 0x3F)
BLUE = RGBColor(0x1F, 0x6F, 0xFF)
STEEL = RGBColor(0x3A, 0x40, 0x48)
LINE = RGBColor(0xE2, 0xDC, 0xD0)

FZH = 'Noto Sans SC'
FZH_T = 'Noto Serif SC SemiBold'
FZH_M = 'Noto Sans SC Medium'
FNUM = 'Constantia'
FMONO = 'Cascadia Mono Light'

W, H = 13.333, 7.5
prs = Presentation()
prs.slide_width = Inches(W)
prs.slide_height = Inches(H)
BLANK = prs.slide_layouts[6]


def slide():
    s = prs.slides.add_slide(BLANK)
    bg = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, prs.slide_width, prs.slide_height)
    bg.line.fill.background()
    bg.fill.solid(); bg.fill.fore_color.rgb = CREAM
    bg.shadow.inherit = False
    return s


def text(s, x, y, w, h, txt, size=14, color=INK, bold=False, font=FZH,
         align=PP_ALIGN.LEFT, spacing=None, anchor=MSO_ANCHOR.TOP, line=1.15):
    tb = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = 0; tf.margin_right = 0; tf.margin_top = 0; tf.margin_bottom = 0
    p = tf.paragraphs[0]
    p.alignment = align
    p.line_spacing = line
    r = p.add_run()
    r.text = txt
    f = r.font
    f.name = font; f.size = Pt(size); f.bold = bold; f.color.rgb = color
    if spacing is not None:
        rPr = r._r.get_or_add_rPr()
        rPr.set('spc', str(int(spacing * 100)))
    return tb


def rect(s, x, y, w, h, fill=None, line_color=None, line_w=1.0, radius=False):
    shp = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE,
                             Inches(x), Inches(y), Inches(w), Inches(h))
    if fill is None:
        shp.fill.background()
    else:
        shp.fill.solid(); shp.fill.fore_color.rgb = fill
    if line_color is None:
        shp.line.fill.background()
    else:
        shp.line.color.rgb = line_color; shp.line.width = Pt(line_w)
    shp.shadow.inherit = False
    if radius:
        shp.adjustments[0] = 0.08
    return shp


def hline(s, x1, x2, y, color=LINE, w=1.0, dash=False):
    ln = s.shapes.add_connector(1, Inches(x1), Inches(y), Inches(x2), Inches(y))
    ln.line.color.rgb = color; ln.line.width = Pt(w)
    if dash:
        ln.line.dash_style = 4
    return ln


def pic(s, name, x, y, w=None, h=None):
    p = os.path.join(ASSETS, name)
    kwargs = {}
    if w: kwargs['width'] = Inches(w)
    if h: kwargs['height'] = Inches(h)
    return s.shapes.add_picture(p, Inches(x), Inches(y), **kwargs)


def footer(s, n, brand=True):
    text(s, 0.75, 7.04, 4.0, 0.3, '智能仓储数字孪生系统 · 仓镜 WareTwin', 9, MUTED)
    text(s, 12.0, 7.04, 0.6, 0.3, f'{n:02d}', 9, MUTED, font=FMONO, align=PP_ALIGN.RIGHT)


def title(s, t, sub=None):
    text(s, 0.75, 0.60, 9.0, 0.75, t, 31, INK, bold=False, font=FZH_T, line=1.0)
    if sub:
        text(s, 0.75, 1.38, 10.5, 0.5, sub, 12.5, INK2, line=1.3)


def add_fade_transition(s):
    """给整页加淡入切换。"""
    sld = s._element
    tr = etree.SubElement(sld, qn('p:transition'))
    tr.set('spd', 'med')
    tr.set('advClick', '1')
    fade = etree.SubElement(tr, qn('p:fade'))


# ── 01 封面 ─────────────────────────────────────────────
s = slide()
pic(s, 'logo.png', 0.78, 0.52, w=0.42)
text(s, 0.75, 1.30, 7.0, 0.35, 'WARETWIN  ·  智能仓储数字孪生系统', 11, INK2, font=FMONO, spacing=0.3)
text(s, 0.75, 1.82, 7.2, 2.0, '能被复核的仿真', 54, INK, bold=False, font=FZH_T, line=1.05)
text(s, 0.78, 3.35, 6.6, 1.1, '一个世界，四种用法；\n一件货，走完一座工厂。', 17, INK2, line=1.5)
rect(s, 0.78, 4.42, 1.9, 0.03, fill=CLAY)
text(s, 0.78, 6.30, 11.6, 0.35,
     '353 场景实例   ·   1,053 件首帧货物   ·   18.4 亿次独立校验   ·   0 失败', 10.5, INK2, font=FMONO)
text(s, 0.78, 7.04, 6.4, 0.3, '仿真驱动演示 · 现场 PLC 未接入', 9, MUTED)
pic(s, 'hero3d.png', 6.30, 1.30, w=6.55)
add_fade_transition(s)

# ── 02 三个数 ───────────────────────────────────────────
s = slide()
title(s, '三个数，先看规模', '同一套资产、同一条工艺、同一批校验。')
rows = [
    ('353', '个实例', '整厂场景实例', 'data/manifest.json'),
    ('1,053', '件货物', '首帧场内货物 · 964 箱 + 89 托', 'drive-timeline-verification'),
    ('1,841,432,979', '次校验', '全故事独立差分 · 0 失败', 'independent-build-verification'),
]
y = 2.25
for num, unit, cap, src in rows:
    hline(s, 0.75, 12.6, y, LINE, 1.0)
    text(s, 0.75, y + 0.22, 6.4, 0.95, num, 44, INK, font=FNUM, line=1.0)
    text(s, 6.9, y + 0.30, 1.2, 0.4, unit, 12, INK2)
    text(s, 9.0, y + 0.22, 3.6, 0.9, cap + '\n' + src, 9.5, MUTED, align=PP_ALIGN.RIGHT, line=1.4)
    y += 1.55
hline(s, 0.75, 12.6, y, LINE, 1.0)
footer(s, 2)
add_fade_transition(s)

# ── 03 三个追问 ─────────────────────────────────────────
s = slide()
title(s, '评审会上的三个追问', '好看的演示过不了第二轮——除非每一问都有答案。')
qa = [
    ('它真的在跑吗？', '内置 PLC 与 behavior 驱动，暂停、单步、复位都可复现；不是一张会动的图。'),
    ('数字从哪来？', '三条独立校验链——90 秒、八槽效果层、全故事，全部 0 失败。'),
    ('边界在哪？', '现场 PLC 未接入、不替代安全 PLC、没有 WMS/OEE；先说清不做什么。'),
]
y = 2.15
for i, (q, a) in enumerate(qa, 1):
    hline(s, 0.75, 12.6, y, LINE, 1.0)
    rect(s, 0.75, y + 0.30, 0.42, 0.035, fill=CLAY)
    text(s, 1.42, y + 0.18, 10.8, 0.58, q, 22, INK, bold=False, font=FZH_M)
    text(s, 1.42, y + 0.78, 10.9, 0.5, a, 11.5, INK2, line=1.35)
    y += 1.42
hline(s, 0.75, 12.6, y, LINE, 1.0)
text(s, 0.75, 6.45, 10.0, 0.4, '每一问的答案，后面都有一页专门讲。', 10, MUTED)
footer(s, 3)
add_fade_transition(s)

# ── 04 一个世界，四种用法 ───────────────────────────────
s = slide()
title(s, '一个世界，四种用法', '总览、巡检、管控、大屏共享同一后端世界与同一帧契约。')
cx, cy = 6.66, 4.28
rect(s, cx - 1.55, cy - 0.58, 3.1, 1.16, fill=PAPER, line_color=LINE, line_w=1.0, radius=True)
text(s, cx - 1.35, cy - 0.42, 2.7, 0.25, 'SINGLE WORLD', 8.5, MUTED, font=FMONO, spacing=0.2)
text(s, cx - 1.35, cy - 0.16, 2.7, 0.35, '同一后端世界', 16, INK, bold=True)
text(s, cx - 1.35, cy + 0.16, 2.7, 0.25, 'compiled PLC · behavior · 场景包', 8.5, INK2)

views = [('VIEW 01', '总览驾驶舱', '全厂资产与实时状态', 1.35, 2.55),
         ('VIEW 02', '第一人称巡检', '1.6 m 眼高 · 真实碰撞', 9.15, 2.55),
         ('VIEW 03', '设备管控', '契约关节与手动动作', 1.35, 5.05),
         ('VIEW 04', '数据大屏', 'KPI 聚合与值班墙', 9.15, 5.05)]
for k, t, d, x, y in views:
    rect(s, x, y, 2.85, 1.12, fill=PAPER, line_color=LINE, line_w=1.0, radius=True)
    text(s, x + 0.24, y + 0.14, 2.4, 0.22, k, 8, CLAY_D, font=FMONO, spacing=0.2)
    text(s, x + 0.24, y + 0.38, 2.4, 0.3, t, 13.5, INK, bold=True)
    text(s, x + 0.24, y + 0.72, 2.45, 0.28, d, 9, MUTED)

from pptx.enum.shapes import MSO_CONNECTOR
def dash_line(x1, y1, x2, y2):
    ln = s.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(x1), Inches(y1), Inches(x2), Inches(y2))
    ln.line.color.rgb = CLAY; ln.line.width = Pt(1.0); ln.line.dash_style = 4
    return ln
dash_line(cx - 1.55, cy - 0.2, 4.2, 3.2)
dash_line(cx + 1.55, cy - 0.2, 9.15, 3.2)
dash_line(cx - 1.55, cy + 0.35, 4.2, 5.6)
dash_line(cx + 1.55, cy + 0.35, 9.15, 5.6)
text(s, 0.75, 6.62, 10.0, 0.35, '30 Hz 位姿包 · 4 Hz 聚合帧 · 同一帧契约 · 切换视图不重连', 9.5, MUTED, font=FMONO)
footer(s, 4)
add_fade_transition(s)

# ── 05 官方站点与品牌 ───────────────────────────────────
s = slide()
title(s, '官方站点与品牌', '项目自己的展示站与品牌标识，与这套片子同源。')
pic(s, 'site-hero.png', 0.75, 1.58, w=7.2)
rect(s, 0.75, 5.76, 7.2, 1.05, fill=PAPER, line_color=LINE, line_w=1.0, radius=True)
text(s, 0.98, 5.88, 6.8, 0.26, 'waretwin-showsite · 离线可运行的单页站点', 8.5, MUTED, font=FMONO)
text(s, 0.98, 6.12, 6.9, 0.26, '页面数值只对应项目内独立仿真口径；界面标注「现场 PLC 未接入」', 9, INK2)
text(s, 0.98, 6.38, 6.9, 0.26, '素材由 evidence 本地转码，不使用工厂现场照片', 8.5, MUTED)

x = 9.1
pic(s, 'logo.png', x, 1.70, w=0.62)
text(s, x + 0.80, 1.72, 3.2, 0.32, '仓镜 · WareTwin', 15, INK, bold=True)
text(s, x + 0.80, 2.06, 3.2, 0.28, '智能仓储数字孪生系统', 10, INK2)
hline(s, x, 12.6, 2.55, LINE, 1.0)
text(s, x, 2.72, 3.4, 0.3, '品牌色', 9, MUTED, font=FMONO, spacing=0.2)
swatches = [(STEEL, '#3A4048 钢灰'), (BLUE, '#1F6FFF 标识蓝'), (CLAY, '#D97757 强调'), (CREAM, '#F6F3EC 纸底')]
for i, (c, label) in enumerate(swatches):
    yy = 3.04 + i * 0.52
    rect(s, x, yy, 0.34, 0.34, fill=c, line_color=LINE, line_w=0.75)
    text(s, x + 0.52, yy + 0.06, 2.9, 0.26, label, 9.5, INK2, font=FMONO)
hline(s, x, 12.6, 5.25, LINE, 1.0)
text(s, x, 5.42, 3.4, 0.9, '标识：钢灰方底 + 蓝色十字定位；\n字体：微软雅黑 / Consolas；\n留白优先，不叠加装饰。', 9.5, INK2, line=1.5)
footer(s, 5)
add_fade_transition(s)

# ── 06 总览驾驶舱 ───────────────────────────────────────
s = slide()
title(s, '总览驾驶舱：一张图看全厂', '资源列表、设备详情、数据舱与实时数据源，都在同一屏里。')
pic(s, 'overview.png', 1.55, 1.60, w=10.3)
def hot(x, y, w, label):
    oval = s.shapes.add_shape(MSO_SHAPE.OVAL, Inches(x), Inches(y), Inches(0.12), Inches(0.12))
    oval.fill.solid(); oval.fill.fore_color.rgb = CLAY; oval.line.fill.background(); oval.shadow.inherit = False
    rect(s, x + 0.18, y - 0.10, w, 0.32, fill=PAPER, line_color=LINE, line_w=0.75, radius=True)
    text(s, x + 0.28, y - 0.04, w - 0.2, 0.24, label, 9, INK)
hot(1.00, 3.10, 2.15, '资源列表 · 353 实例')
hot(9.60, 4.60, 1.95, '数据舱 · KPI 聚合')
hot(9.55, 6.05, 2.15, '数据源 · 独立运行时')
footer(s, 6)
add_fade_transition(s)

# ── 07 旅程时间轴 ───────────────────────────────────────
s = slide()
title(s, '一件货的旅程', '0 → 109.58 s：首趟上架的完整节拍，全部由内置 PLC 驱动。')
x0, x1, yl = 0.95, 12.35, 4.25
hline(s, x0, x1, yl, RGBColor(0xC9, 0xC1, 0xB2), 1.0)
total = 109.58
beats = [(23.98, '首次整层拾取'), (48.83, '转盘开始转向'), (56.85, '上架叉车出发'),
         (94.53, '降叉放托完成'), (109.58, '回到 home')]
for t, label in beats:
    x = x0 + (x1 - x0) * (t / total)
    rect(s, x - 0.015, yl - 0.22, 0.03, 0.44, fill=RGBColor(0xC9, 0xC1, 0xB2))
    text(s, x - 0.75, yl - 0.64, 1.5, 0.30, f'{t:.2f} s', 11, INK, font=FNUM, align=PP_ALIGN.CENTER)
    text(s, x - 0.95, yl + 0.34, 1.9, 0.28, label, 9, MUTED, align=PP_ALIGN.CENTER)
sq = rect(s, x0 - 0.10, yl - 0.10, 0.20, 0.20, fill=CLAY)
text(s, 0.75, 6.45, 10.4, 0.3, '节拍取自 DRIVE_TIMELINE.md 与 reference-story-timeline.json', 9, MUTED, font=FMONO)
footer(s, 7)
add_fade_transition(s)

# ── 08 排层与码垛 ───────────────────────────────────────
s = slide()
title(s, '排层 与 码垛', '两箱直行、三箱转向，五箱一层；三层成托。')
text(s, 0.75, 2.16, 3.6, 1.7, '5', 100, INK, font=FNUM, line=1.0)
text(s, 0.75, 3.72, 3.4, 0.4, '箱 / 层', 13, INK2)
text(s, 0.75, 4.70, 2.2, 0.5, '15', 26, INK, font=FNUM)
text(s, 0.75, 5.18, 3.0, 0.35, '箱 / 托（5 × 3 层）', 9.5, MUTED)
text(s, 3.55, 4.70, 2.2, 0.5, '39', 26, INK, font=FNUM)
text(s, 3.55, 5.18, 3.2, 0.35, '次整层拾取 · 全故事', 9.5, MUTED)
pic(s, 'layer.png', 6.55, 2.05, w=6.0)
text(s, 6.60, 5.90, 5.8, 0.3, 'SIM 20.0 → 24.0 · 0.5×', 9.5, MUTED, font=FMONO)
footer(s, 8)
add_fade_transition(s)

# ── 09 缠膜与转盘 ───────────────────────────────────────
s = slide()
title(s, '缠膜 与 转盘', '一托货裹成一件单元载荷，再转 90° 进缓存线。')
pic(s, 'wrap.png', 0.75, 1.85, w=5.55)
pic(s, 'turn.png', 7.05, 1.85, w=5.55)
text(s, 0.80, 5.30, 5.4, 0.3, 'SIM 6.93 → 20.93 · 2×', 9.5, MUTED, font=FMONO)
text(s, 7.10, 5.30, 5.4, 0.3, 'SIM 48.83 → 55.83 · 1:1', 9.5, MUTED, font=FMONO)
for i, (v, l) in enumerate([('18 rpm', '膜架转速'), ('60%', '重叠率'), ('−90°', '转盘到位 50.83 s')]):
    xx = 0.75 + i * 2.58
    text(s, xx, 5.95, 2.3, 0.45, v, 20, INK, font=FNUM)
    text(s, xx, 6.42, 2.3, 0.3, l, 9, MUTED)
footer(s, 9)
add_fade_transition(s)

# ── 10 上架与储位 ───────────────────────────────────────
s = slide()
title(s, '上架 与 储位', '叉车十二趟，十二个储位；以 Step 30 放托为完成。')
for i, (v, l) in enumerate([('12 趟', '首趟 56.85 → 109.58 s'), ('12', '个储位，全部填充'), ('93.88 → 94.53', '放托完成窗口')]):
    xx = 0.75 + i * 2.9
    text(s, xx, 2.28, 2.7, 0.55, v, 20, INK, font=FNUM)
    text(s, xx, 2.82, 2.8, 0.3, l, 9, MUTED)
pic(s, 'rack.png', 6.55, 1.95, w=6.0)
text(s, 6.60, 5.80, 5.9, 0.3, 'SIM 74.50 / 80.03 / 94.53 / 109.58', 9.5, MUTED, font=FMONO)
footer(s, 10)
add_fade_transition(s)

# ── 11 证据一：校验 ─────────────────────────────────────
s = slide()
title(s, '证据一：校验', '三条独立差分链，全部 0 失败。')
rows = [('106,935,530', '90 个仿真秒 · 逐 tick 差分', 'parity-independent-runtime'),
        ('209,656', '八槽效果层', 'parity-rig-appliers'),
        ('1,841,432,979', '全故事 1400 s', 'independent-build-verification')]
y = 2.20
for num, cap, src in rows:
    hline(s, 0.75, 12.6, y, LINE, 1.0)
    text(s, 0.75, y + 0.18, 7.2, 0.95, num, 41, INK, font=FNUM, line=1.0)
    rect(s, 8.45, y + 0.34, 0.78, 0.34, fill=None, line_color=CLAY, line_w=1.0, radius=True)
    text(s, 8.52, y + 0.40, 0.7, 0.24, '0 失败', 8.5, CLAY_D, font=FMONO)
    text(s, 9.55, y + 0.24, 3.0, 0.8, cap + '\n' + src, 9, MUTED, align=PP_ALIGN.RIGHT, line=1.4)
    y += 1.52
hline(s, 0.75, 12.6, y, LINE, 1.0)
text(s, 0.75, 6.45, 10.4, 0.3, '三个数字对应三份 evidence 文件，可逐条复跑。', 9, MUTED)
footer(s, 11)
add_fade_transition(s)

# ── 12 证据二：几何 ─────────────────────────────────────
s = slide()
title(s, '证据二：几何', '整厂无损去重，几何与层级不变。')
bar_y, bar_w = 2.55, 7.6
rect(s, 0.75, bar_y, bar_w, 0.42, fill=CLAY)
text(s, 0.75 + bar_w + 0.20, bar_y + 0.04, 2.2, 0.35, '239.7 MB', 13, INK, font=FMONO)
rect(s, 0.75, bar_y + 0.95, bar_w, 0.42, fill=RGBColor(0xEA, 0xE3, 0xD7))
rect(s, 0.75, bar_y + 0.95, bar_w * 0.289, 0.42, fill=CLAY)
text(s, 0.75 + bar_w + 0.20, bar_y + 0.99, 2.2, 0.35, '69.3 MB', 13, INK, font=FMONO)
for i, (v, l) in enumerate([('97', '可视链节'), ('0.0001 m', '最大几何差'), ('0', '缺失链节')]):
    xx = 0.75 + i * 3.2
    text(s, xx, 4.68, 2.8, 0.55, v, 23, INK, font=FNUM)
    text(s, xx, 5.22, 2.8, 0.3, l, 9, MUTED)
text(s, 0.75, 6.45, 10.4, 0.3, 'factory-dedup-verification · matched-playwright-summary', 9, MUTED, font=FMONO)
footer(s, 12)
add_fade_transition(s)

# ── 13 证据三：断线 ─────────────────────────────────────
s = slide()
title(s, '证据三：断线诚实', '停服后保留最后一帧，只标过期，不补假数据。')
cards = [('停服前 · 60.0 s', '60.0', '数据源：live', False),
         ('停服前 · 62.0 s', '62.0', '数据源：live', False),
         ('停服后 · stale', '62.0', '冻结在最后状态 · 不启动替代仿真', True)]
for i, (lab, clock, st, stale) in enumerate(cards):
    x = 0.95 + i * 4.15
    rect(s, x, 2.35, 3.75, 2.45, fill=PAPER, line_color=CLAY if stale else LINE, line_w=1.2, radius=True)
    text(s, x + 0.30, 2.55, 3.2, 0.28, lab, 8.5, MUTED, font=FMONO, spacing=0.1)
    text(s, x + 0.30, 2.92, 3.1, 0.85, clock, 48, INK, font=FNUM, line=1.0)
    text(s, x + 0.30, 3.95, 3.2, 0.5, st, 9, CLAY_D if stale else INK2)
text(s, 0.75, 6.45, 11.0, 0.3, 'fault-recovery-acceptance：offlineClock 0 / frozenClock 0', 9, MUTED, font=FMONO)
footer(s, 13)
add_fade_transition(s)

# ── 14 边界 ─────────────────────────────────────────────
s = slide()
title(s, '边界：它不做什么', '先说清不做什么，才谈得上可信。')
bounds = [('01', '未接入现场 PLC', '演示由内置 PLC 与 behavior 驱动，不是实时生产系统。'),
          ('02', '不替代安全 PLC', '未做功能安全评估，不能承担人员监护或联锁职责。'),
          ('03', '没有 WMS / OEE / 预测性维护', '这些不在初版范围内，也不会在画面里冒充。'),
          ('04', '不是照片级渲染', '忠实于几何与节拍，不追求影视级材质。')]
y = 1.95
for k, t, d in bounds:
    hline(s, 0.75, 11.9, y, LINE, 1.0)
    text(s, 0.75, y + 0.26, 0.5, 0.3, k, 9, CLAY_D, font=FMONO)
    text(s, 1.45, y + 0.18, 10.4, 0.42, t, 18, INK, bold=False, font=FZH_M)
    text(s, 1.45, y + 0.68, 10.4, 0.35, d, 9.5, MUTED)
    y += 1.18
hline(s, 0.75, 11.9, y, LINE, 1.0)
footer(s, 14)
add_fade_transition(s)

# ── 15 下一步 ───────────────────────────────────────────
s = slide()
title(s, '下一步', '第 0 步技术验证已通过：单帧 0.53 s、逐帧可复现。')
steps = [('M0 技术验证', '实拍一个镜头，定单帧成本', True),
         ('M1 三维镜采集', 'S01–S09、S12 逐帧', False),
         ('M2 巡检与拼屏', 'S10 实录、S09 四宫格', False),
         ('M3 包装页', 'S11 / S13 / S03 放大层', False),
         ('M4 剪辑与声音', '字幕、旁白、混音', False),
         ('M5 合成验收', 'ffprobe / 响度 / 抽帧', False)]
hline(s, 0.95, 12.35, 3.05, RGBColor(0xC9, 0xC1, 0xB2), 1.0)
for i, (t, d, on) in enumerate(steps):
    x = 0.95 + i * 2.0
    dot = s.shapes.add_shape(MSO_SHAPE.OVAL, Inches(x), Inches(2.99), Inches(0.12), Inches(0.12))
    dot.fill.solid(); dot.fill.fore_color.rgb = CLAY if on else RGBColor(0xCF, 0xC7, 0xB9)
    dot.line.fill.background(); dot.shadow.inherit = False
    text(s, x, 3.26, 1.9, 0.3, t, 11, INK, bold=False, font=FZH_M)
    text(s, x, 3.60, 1.9, 0.6, d, 8.5, MUTED, line=1.35)
text(s, 0.75, 6.45, 11.2, 0.35, '约一次演示 · 现场 PLC 接入是下一步的合作前提', 10.5, INK2)
footer(s, 15)
add_fade_transition(s)

prs.save(OUT)
print('saved:', OUT, 'slides:', len(prs.slides.__iter__.__self__._sldIdLst))
