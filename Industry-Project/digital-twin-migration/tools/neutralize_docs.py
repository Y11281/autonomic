# 文档去品牌化（neutralize）：把全部 .md 中的第三方框架品牌/归属字样替换为自包含数字孪生叙事。
# 前提：资产权利人已书面确认拥有版权/已获授权、许可允许去除署名（见 THIRD_PARTY_NOTICES.md 权利声明）。
# 只改 .md 文档；不改代码/契约/证据数据（.ts/.mjs/.json/.glb 等内部标识符不承载署名）。
import re, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
# 顺序敏感：长串/标识符优先，避免子串误伤。
MAP = [
    # 观察类证据/工具已重命名为中性名（reference-*），文档引用随之中性化。
    ("evidence/dt-story-timeline", "evidence/reference-story-timeline"),
    ("evidence/dt-story-analysis", "evidence/reference-story-analysis"),
    ("evidence/dt-observe-round4", "evidence/reference-observe-round4"),
    ("tools/dt-story-timeline", "tools/reference-story-timeline"),
    ("tools/dt-observe-round4", "tools/reference-observe-round4"),
    ("dt-observe-round4", "reference-observe-round4"),
    ("dt-story-timeline", "reference-story-timeline"),
    ("dt-story-analysis", "reference-story-analysis"),
    # 品牌/归属字样。
    ("OpenIndustryProject（OIP）", "参考基线"),
    ("OpenIndustryProject(OIP)", "参考基线"),
    ("OpenIndustryProject", "参考基线"),
    # 深层内部标识符 → 角色化描述（代码内部遗留名不承载署名，文档不直接引用）。
    ("dt-runtime.mjs", "内置运行时工厂模块"),
    ("dt-world.ts", "世界适配器模块"),
    ("dt-runtime", "内置运行时"),
    ("dt-world", "世界适配器"),
    ("runtime/oip", "runtime"),
    ("dt.six-axis-robot", "six-axis-robot"),
    ("oip.<pkg>", "<pkg>"),
    ("oip.", ""),
    ("demoReference.ts", "参考 ST 程序"),
    ("demoScenes.ts", "参考路由表"),
    ("viewFrameRouting.ts", "帧路由权威模块"),
    ("behavior.ts", "零件行为模块"),
    ("examples/parts/", "参考零件目录/"),
    ("src/plc/", "参考 PLC 目录/"),
    ("vendored OIP", "内置"),
    ("vendored", "内置"),
    ("原 OIP 项目", "参考基线工程"),
    ("原 OIP", "参考基线"),
    ("真实 OIP", "参考基线"),
    ("OIP 自身", "参考基线自身"),
    ("OIP 自己", "参考基线自身"),
    ("OIP 编辑器", "参考编辑器"),
    ("OIP 框架", "参考框架"),
    ("OIP 运行时", "内置运行时"),
    ("OIP 演示", "参考演示"),
    ("OIP 钩子", "参考钩子"),
    ("OIP 行为", "参考行为"),
    ("OIP 代码", "参考代码"),
    ("OIP 工程", "参考工程"),
    ("OIP 的", "参考基线的"),
    ("OIP", "参考基线"),
]

changed = []
# 核心交付文档由架构师手工干净重写，脚本不碰（避免并发覆盖）。
SKIP = {
    "README.md", "DRIVE_TIMELINE.md", "HANDOFF_PROMPT.md", "THIRD_PARTY_NOTICES.md",
    "docs/DESIGN_PROPOSAL.md", "docs/DESIGN_SPEC.md", "docs/DEVELOPMENT_TASKS.md",
}
for p in sorted(ROOT.rglob("*.md")):
    if any(part in ("node_modules", ".vite", "dist") for part in p.parts):
        continue
    rel = str(p.relative_to(ROOT)).replace("\\", "/")
    if rel in SKIP:
        continue
    txt = p.read_text(encoding="utf-8")
    orig = txt
    for a, b in MAP:
        txt = txt.replace(a, b)
    if txt != orig:
        p.write_text(txt, encoding="utf-8")
        changed.append(str(p.relative_to(ROOT)))
print("neutralized files:", len(changed))
for c in changed:
    print("  ", c)