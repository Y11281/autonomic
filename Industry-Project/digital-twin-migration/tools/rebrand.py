"""品牌标识重命名：oip. -> dt. / oip- -> dt-
干跑：python tools/rebrand.py --dry
执行：python tools/rebrand.py --apply
范围：viewer/src、viewer/index.html、data、contracts、source(json)、tools、runtime
"""
import sys, os, json, re
from pathlib import Path

ROOT = Path(r'D:\shuziluansheng\v12.0\Industry-Project\digital-twin-migration')
DRY = '--dry' in sys.argv
APPLY = '--apply' in sys.argv

TEXT_EXT = {'.ts', '.tsx', '.mjs', '.js', '.json', '.html', '.css', '.md', '.py', '.sh', '.bat', '.mts', '.cjs'}
DIRS = ['viewer/src', 'data', 'contracts', 'tools']
DIRS_JSON_ONLY = ['source', 'runtime']

# 只替换标识符形态：dt.xxx / dt-xxx / 'oip. / \"oip- / (oip. / /oip-
PATTERNS = [
    (re.compile(r'(?<![A-Za-z0-9_])oip\.(?=[a-z])'), 'dt.'),        # dt.agv -> dt.agv
    (re.compile(r'(?<![A-Za-z0-9_])oip-(?=[a-z])'), 'dt-'),         # dt-agv-xxx.glb -> dt-agv-xxx.glb
]

def iter_files(dirs, json_only=False):
    for d in dirs:
        base = ROOT / d
        if not base.exists():
            continue
        for p in base.rglob('*'):
            if not p.is_file():
                continue
            if 'node_modules' in p.parts or '/dist/' in str(p).replace('\\', '/'):
                continue
            if json_only and p.suffix.lower() != '.json':
                continue
            if p.suffix.lower() in TEXT_EXT or p.suffix == '':
                yield p

summary = {}
total_hits = 0
for p in iter_files(DIRS):
    try:
        text = p.read_text(encoding='utf-8')
    except (UnicodeDecodeError, OSError):
        continue
    hits = 0
    new = text
    for pat, rep in PATTERNS:
        new, n = pat.subn(rep, new)
        hits += n
    if hits:
        summary[str(p.relative_to(ROOT))] = hits
        total_hits += hits
        if APPLY:
            p.write_text(new, encoding='utf-8', newline='\n')

for p in iter_files(DIRS_JSON_ONLY, json_only=True):
    if 'node_modules' in p.parts:
        continue
    try:
        text = p.read_text(encoding='utf-8')
    except (UnicodeDecodeError, OSError):
        continue
    hits = 0
    new = text
    for pat, rep in PATTERNS:
        new, n = pat.subn(rep, new)
        hits += n
    if hits:
        summary[str(p.relative_to(ROOT))] = hits
        total_hits += hits
        if APPLY:
            p.write_text(new, encoding='utf-8', newline='\n')

print(f'{"APPLIED" if APPLY else "DRY-RUN"}  文件数={len(summary)}  替换总数={total_hits}')
top = sorted(summary.items(), key=lambda kv: -kv[1])[:25]
for k, v in top:
    print(f'  {v:5d}  {k}')
if not APPLY:
    print('\n（未写盘；确认后加 --apply）')
