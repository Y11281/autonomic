"""清除残留 oip/OIP 字样（代码标识符 + 注释散文）。
标识符：OIP->DT, Oip->Dt, oip->dt（保持大小写风格，避免与既有 scene/dt 命名的常见词冲突）
散文：独立出现的 OIP/oip -> 引擎
"""
import re, sys
from pathlib import Path

ROOT = Path(r'D:\shuziluansheng\v12.0\Industry-Project\digital-twin-migration')
APPLY = '--apply' in sys.argv
DIRS = ['viewer/src', 'runtime/engine/src', 'tools', 'contracts', 'data']
EXTS = {'.ts', '.tsx', '.mts', '.cts', '.mjs', '.js', '.json', '.css', '.html', '.md', '.py', '.sh', '.bat'}

# 1) 标识符内嵌（前后紧邻标识符字符）
IDENT = [
    (re.compile(r'(?<=[A-Za-z0-9_$])OIP|OIP(?=[A-Za-z0-9_$])'), 'DT'),
    (re.compile(r'(?<=[A-Za-z0-9_$])Oip|Oip(?=[A-Za-z0-9_$])'), 'Dt'),
    (re.compile(r'(?<=[A-Za-z0-9_$])oip|oip(?=[A-Za-z0-9_$])'), 'dt'),
]
# 2) 独立词（散文/字符串）
PROSE = [
    (re.compile(r'(?<![A-Za-z0-9_$])OIP(?![A-Za-z0-9_$])'), '引擎'),
    (re.compile(r'(?<![A-Za-z0-9_$])oip(?![A-Za-z0-9_$])'), '引擎'),
]

files = 0; hits = 0
detail = {}
for d in DIRS:
    base = ROOT / d
    if not base.exists(): continue
    for p in base.rglob('*'):
        if not p.is_file() or 'node_modules' in p.parts: continue
        if p.suffix.lower() not in EXTS: continue
        if p.name in {'rebrand.py', 'scrub-brand.py', 'neutralize_docs.py'}: continue
        try: text = p.read_text(encoding='utf-8')
        except Exception: continue
        new = text; n = 0
        for pat, rep in IDENT + PROSE:
            new, k = pat.subn(rep, new); n += k
        if n:
            detail[str(p.relative_to(ROOT))] = n
            files += 1; hits += n
            if APPLY: p.write_text(new, encoding='utf-8', newline='\n')

print(f'{"APPLIED" if APPLY else "DRY"} files={files} hits={hits}')
for k, v in sorted(detail.items(), key=lambda kv: -kv[1])[:15]:
    print(f'  {v:4d}  {k}')
