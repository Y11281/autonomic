"""收尾：更正品牌页字体说明、把讲稿写回 PPT 备注、生成 Word 讲稿。"""
import io, os, re
from pptx import Presentation
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PPTX = os.path.join(ROOT, 'ppt_decks', 'showcase_deck_20261208', 'waretwin-showcase.pptx')
TMP = os.path.join(ROOT, 'ppt_decks', 'showcase_deck_20261208', '_final_tmp.pptx')
MD = os.path.join(ROOT, 'docs', 'SHOWCASE_DECK_SCRIPT.md')
DOCX = os.path.join(ROOT, 'docs', 'SHOWCASE_DECK_SCRIPT.docx')

md = io.open(MD, encoding='utf-8').read()
head_md, _, tail_md = md.partition('## 备答')

pages = []
for m in re.finditer(r'\*\*(P\d{2}[^\n]*?)\*\*（([^）]*)）\s*\n(.*?)(?=\n---|\Z)', head_md, re.S):
    title = m.group(1).strip()
    timing = m.group(2).strip()
    body = re.sub(r'\n{2,}', '\n', m.group(3).strip().strip('-').strip())
    pages.append((title, timing, body))
print('pages', len(pages))

qa = []
for m in re.finditer(r'\*\*问：([^\n]*?)\*\*\s*\n([^\n]*?)(?=\n\n|\Z)', tail_md, re.S):
    qa.append((m.group(1).strip(), m.group(2).strip().replace('答：', '', 1)))
schedule = re.search(r'## 时间分配\s*\n(.*)\Z', tail_md, re.S)
schedule_text = re.sub(r'\n{2,}', '\n', schedule.group(1).strip()) if schedule else ''

# ── PPT：更正字体说明 + 写回备注 ──
prs = Presentation(PPTX)
old_line = '字体：微软雅黑 / Consolas；'
new_line = '字体：思源宋体 / 思源黑体 / Constantia；'
fixed = 0
for s in prs.slides:
    for sh in s.shapes:
        if not sh.has_text_frame:
            continue
        for p in sh.text_frame.paragraphs:
            for r in p.runs:
                if old_line in r.text:
                    r.text = r.text.replace(old_line, new_line)
                    fixed += 1
for i, (_, _, body) in enumerate(pages[:len(prs.slides)]):
    prs.slides[i].notes_slide.notes_text_frame.text = body
prs.save(TMP)
print('pptx saved', TMP, 'font-fixes', fixed)

# ── Word 讲稿 ──
doc = Document()
sec = doc.sections[0]
sec.page_width, sec.page_height = Cm(21.0), Cm(29.7)
sec.left_margin = sec.right_margin = Cm(2.5)
sec.top_margin = sec.bottom_margin = Cm(2.2)
normal = doc.styles['Normal']
normal.font.name = 'Noto Sans SC'
normal.font.size = Pt(11)
normal.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), 'Noto Sans SC')

def para(txt, size=11, color=(0x1D, 0x1B, 0x19), font='Noto Sans SC', bold=False,
         before=0, after=6, line=1.55, align=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(before); pf.space_after = Pt(after); pf.line_spacing = line
    if align is not None:
        p.alignment = align
    r = p.add_run(txt)
    r.font.name = font; r.font.size = Pt(size); r.font.bold = bold
    r.font.color.rgb = RGBColor(*color)
    r._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), font)
    return p

def rule():
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(10)
    r = p.add_run('')
    pPr = p._p.get_or_add_pPr()
    from docx.oxml import OxmlElement
    bdr = OxmlElement('w:pBdr')
    bottom = OxmlElement('w:bottom')
    bottom.set(qn('w:val'), 'single'); bottom.set(qn('w:sz'), '4')
    bottom.set(qn('w:space'), '1'); bottom.set(qn('w:color'), 'E2DCD0')
    bdr.append(bottom); pPr.append(bdr)

para('智能仓储数字孪生系统 · 展示讲稿', 20, font='Noto Serif SC SemiBold', after=4, line=1.2)
para('15 页 / 约 13 分钟 / 语言直白，句子短，数字只念要人记住的那几个',
     9, color=(0x8E, 0x8A, 0x82), after=14)
rule()

for title, timing, body in pages:
    para(title + (f'　（{timing}）' if timing else ''), 13, font='Noto Serif SC SemiBold',
         before=10, after=4, line=1.3)
    for line_txt in body.split('\n'):
        if line_txt.strip():
            para(line_txt.strip(), 11, after=4, line=1.6)
    rule()

para('备答（Q&A，各 30 秒）', 14, font='Noto Serif SC SemiBold', before=8, after=6)
for q, a in qa:
    para(q, 11, font='Noto Sans SC Medium', before=6, after=2, line=1.4)
    para(a, 11, after=6, line=1.6)

para('时间分配', 14, font='Noto Serif SC SemiBold', before=10, after=4)
para(schedule_text, 11, after=6, line=1.6)

doc.save(DOCX)
print('docx saved', DOCX, 'pages', len(pages), 'qa', len(qa))
