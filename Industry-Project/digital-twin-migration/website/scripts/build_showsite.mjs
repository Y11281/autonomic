#!/usr/bin/env node
// 构建展示站单文件：真实工厂三维模型 · 静态视图（STATIC FACTORY MODEL）
// · 源：website/scripts/_waretwin-showsite.src.html（原始页面备份，幂等）
// · 移除：内联 three.js 包 + 旧 GLB / 3D 重放段（不再有自制三维模型与滚动动画）
// · 注入：factory-views.json（viewer 真实 factory.glb 的离线渲染：整厂 / 机器人单元 / 缠膜出料区）
// 用法：node website/scripts/build_showsite.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const htmlPath = path.join(root, 'website/site/waretwin-showsite.html');
const srcPath = path.join(here, '_waretwin-showsite.src.html');
const mirrorPath = path.join(root, 'showcase/web/waretwin-showsite.html');
const viewsPath = path.join(here, 'factory-views.json');

if (!fs.existsSync(srcPath)) fs.copyFileSync(htmlPath, srcPath);
let out = fs.readFileSync(srcPath, 'utf8');
const views = JSON.parse(fs.readFileSync(viewsPath, 'utf8')).views;
const viewsText = JSON.stringify(views);

// ── 1. 移除内联 three.js 包 ────────────────────────────────────────────────
const threeStart = out.indexOf('<script>(()=>{');
if (threeStart >= 0) {
  const threeEnd = out.indexOf('</script>', threeStart);
  if (threeEnd < 0) throw new Error('three.js script block not closed');
  out = out.slice(0, threeStart) + out.slice(threeEnd + '</script>'.length);
  console.log('[build] removed inline three.js bundle');
}

// ── 2. 用静态模型视图替换滚动叙事标记 ──────────────────────────────────────
const scrollStart = out.indexOf('\n  <div class="story-scroll" id="story-scroll">');
if (scrollStart < 0) throw new Error('story-scroll block not found');
const outroIdx = out.indexOf('\n  <div class="wrap story-outro">', scrollStart);
if (outroIdx < 0) throw new Error('story-outro marker not found');
const figure = `
  <div class="fv-wrap">
    <figure class="fv" id="factory-view">
      <div class="fv-main"><img id="fv-main" alt="真实工厂三维模型静态视图" loading="eager" decoding="async"></div>
      <figcaption class="fv-cap">
        <div class="fv-info">
          <div class="fv-k"><b id="fv-idx">VIEW 01 / 03</b><span id="fv-kind">整厂总览</span></div>
          <p class="fv-d" id="fv-desc"></p>
        </div>
        <div class="fv-thumbs" id="fv-thumbs"></div>
      </figcaption>
    </figure>
  </div>
`;
out = out.slice(0, scrollStart) + figure + out.slice(outroIdx);

// ── 3. 交互层 script：保留前缀，替换 3D 段 ─────────────────────────────────
const scriptOpen = '\n<script>\n/* ============================================================\n   仓镜 WareTwin — 交互层';
const sIdx = out.indexOf(scriptOpen);
if (sIdx < 0) throw new Error('未找到交互层 script 标记');
const contentStart = sIdx + '\n<script>\n'.length;
const contentEnd = out.indexOf('\n</script>', contentStart);
if (contentEnd < 0) throw new Error('未找到 script 结束');
const oldScript = out.slice(contentStart, contentEnd);
const marker = '/* ============================================================\n   3D STORY\n   ============================================================ */';
const mIdx = oldScript.indexOf(marker);
if (mIdx < 0) throw new Error('未找到 3D STORY 标记');
const prefix = oldScript.slice(0, mIdx);

const viewJS = `/* ============================================================
   静态工厂模型视图（真实 factory.glb 的离线渲染）
   ============================================================ */
var FACTORY_VIEWS=` + viewsText + `;

var fvMain=$('#fv-main'), fvIdx=$('#fv-idx'), fvKind=$('#fv-kind'), fvDesc=$('#fv-desc'), fvThumbs=$('#fv-thumbs');
function fvSelect(i){
  var v=FACTORY_VIEWS[i];
  if(!v||!fvMain){return;}
  fvMain.src=v.src;
  if(fvIdx) fvIdx.textContent='VIEW '+v.idx;
  if(fvKind) fvKind.textContent=v.title;
  if(fvDesc) fvDesc.textContent=v.desc;
  if(fvThumbs){
    [].forEach.call(fvThumbs.children,function(b,j){ b.classList.toggle('on', j===i); });
  }
}
if(fvMain&&fvThumbs){
  FACTORY_VIEWS.forEach(function(v,i){
    var b=document.createElement('button');
    b.type='button';
    b.innerHTML='<b>'+String(i+1).padStart(2,'0')+'</b><span>'+v.title+'</span>';
    b.addEventListener('click',function(){ fvSelect(i); });
    fvThumbs.appendChild(b);
  });
  fvSelect(0);
}
`;

const newScript = prefix.replace(/\s+$/, '') + '\n\n' + viewJS + '\n})();\n';
out = out.slice(0, sIdx) + '\n<script>\n' + newScript + '\n</script>' + out.slice(contentEnd + '\n</script>'.length);

// ── 4. 样式：静态模型视图 ──────────────────────────────────────────────────
const css = `.fv-wrap{width:min(1560px,94vw);margin:0 auto}
.fv{margin:0;border:1px solid rgba(255,255,255,.12);background:#0B1526;box-shadow:0 30px 90px rgba(0,0,0,.35)}
.fv-main{position:relative;aspect-ratio:16/9;overflow:hidden;background:#0A1424}
.fv-main img{width:100%;height:100%;object-fit:cover;display:block}
.fv-main:after{content:'';position:absolute;inset:0;background:linear-gradient(180deg,rgba(6,12,24,0) 62%,rgba(6,12,24,.5));pointer-events:none}
.fv-cap{display:grid;grid-template-columns:1.35fr .65fr;gap:26px;padding:22px 26px 26px 24px;border-top:1px solid rgba(255,255,255,.08)}
.fv-k{display:flex;align-items:baseline;gap:12px}
.fv-k b{font-family:var(--mono);font-size:11px;letter-spacing:.14em;color:#7FA9FF}
.fv-k span{font-family:var(--disp);font-weight:900;font-size:22px;color:#fff}
.fv-d{margin:9px 0 0;color:#B9C2D0;font-size:14px;line-height:1.9}
.fv-thumbs{display:flex;gap:10px;justify-content:flex-end;align-items:flex-end}
.fv-thumbs button{appearance:none;cursor:pointer;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.16);color:#C7D0DD;padding:10px 12px;display:flex;flex-direction:column;gap:5px;align-items:flex-start;min-width:96px;transition:background .2s,border-color .2s}
.fv-thumbs button b{font-family:var(--mono);font-size:9px;letter-spacing:.14em;color:#7FA9FF}
.fv-thumbs button span{font-size:12px}
.fv-thumbs button.on{background:rgba(31,111,251,.18);border-color:rgba(31,111,251,.6);color:#fff}
@media(max-width:900px){.fv-cap{grid-template-columns:1fr}.fv-thumbs{justify-content:flex-start}}`;
if (!out.includes('.story-scroll{height:880vh;position:relative}')) throw new Error('story-scroll CSS not found');
out = out.split('.story-scroll{height:880vh;position:relative}').join(css);

// ── 5. 文案：去掉“货车 / 滚动 / 3D 叙事”，改为真实模型静态视图口径 ──────────
const replacements = [
  ['仓镜 WareTwin：从货车装货、运输，到柔性线进料、机器人整层码垛、缠膜转盘与叉车上架的整厂数字孪生叙事。独立仿真初版，现场 PLC 未接入。',
   '仓镜 WareTwin：以真实工厂三维模型的静态视图展示整厂布局、货架通道、机器人码垛与缠膜输送线。独立仿真初版，现场 PLC 未接入。'],
  ['从货车装货与运输，到纸箱上柔性线、机器人整层码垛，再到缠膜、转盘与叉车上架——仓镜 WareTwin 把整厂三维、PLC 行为与物理仿真接入<b>同一套可复核的数字孪生初版</b>。',
   '从柔性线进料、排箱组层到机器人整层码垛，再到缠膜、转盘与叉车上架——仓镜 WareTwin 把整厂布局、PLC 行为与物理仿真接入<b>同一套可复核的数字孪生初版</b>；本页直接展示真实工厂三维模型的静态视图。'],
  ['<span class="cn">从货车到货架，</span>ONE TWIN, ONE CLOCK.',
   '<span class="cn">真实工厂，</span>ONE MODEL, ONE CLOCK.'],
  ['FROM TRUCK TO RACK', 'FROM MODEL TO VIEW'],
  ['<h2 style="margin-top:26px"><span class="cn">一箱货物的</span><br><em>FULL JOURNEY.</em></h2>',
   '<h2 style="margin-top:26px"><span class="cn">真实工厂的</span><br><em>STATIC MODEL.</em></h2>'],
  ['向下滚动，跟随一只纸箱走完全程：装入货车柜、驶向仓库、靠台卸柜，然后进入本项目的真实流水线——柔性线进料、转向排箱组层、机器人整层码垛、缠膜转盘，最后由上架叉车放入货架。滚动即仿真时间：画面停，工艺就停。',
   '下面展示的是真实工厂三维模型的静态视图：整厂布局、货架通道、机器人码垛单元与缠膜输送线，全部取自 viewer 的真实场景模型与坐标。三个机位可切换，不做动画。'],
  ['<div class="note"><b>叙事分界：</b>「装货 → 运输」为参考视频的叙事复刻，对应货物初始状态；自「货物上传送带」起，运镜与动作严格按本项目已验证的工艺逻辑驱动。</div>',
   '<div class="note"><b>口径：</b>视图为 viewer 真实场景模型（factory.glb）的离线渲染；几何、贴图与坐标来自同一份 manifest 场景（353 个场景对象、12 台可驱动设备、206 条 PLC 标签）。</div>'],
  ['<span class="chip">参考叙事 · 装货 / 运输</span>', '<span class="chip">真实场景模型 · factory.glb</span>'],
  ['<span class="chip b">真实工艺 · 传送带起</span>', '<span class="chip b">静态视图 · 3 个机位</span>'],
  ['纸箱从货车柜经卸箱进入柔性输送线。', '纸箱从箱源进入柔性输送线。'],
  ['<div class="big"><span class="cn">一镜到底，</span><em>ONE SIM FRAME.</em></div>',
   '<div class="big"><span class="cn">真实模型，</span><em>ONE STATIC VIEW.</em></div>'],
  ['以上全部动作来自同一时钟：暂停滚动，输送、机器人与叉车同步暂停。这正是数字孪生初版的边界——先让工艺可核对，再谈现场接入。',
   '以上是真实工厂模型的静态视图：几何、贴图与坐标都来自 viewer 场景，不做动画，只呈现工厂本来的样子——先让场景可核对，再谈现场接入。'],
  ['2) 3D 滚动叙事：前段 VIGA 风货车进货 → 后段真实 GLB 流水线',
   '2) 静态工厂三维模型视图（真实 factory.glb 离线渲染：整厂 / 机器人单元 / 缠膜出料区）']
];
let hits = 0;
for (const [from, to] of replacements) {
  if (!out.includes(from)) { console.warn('[build] 未命中文案：' + from.slice(0, 42)); continue; }
  out = out.split(from).join(to);
  hits++;
}
console.log('[build] copy replacements', hits + '/' + replacements.length);

fs.writeFileSync(htmlPath, out);
if (fs.existsSync(path.dirname(mirrorPath))) fs.writeFileSync(mirrorPath, out);
console.log('[build] wrote', path.relative(process.cwd(), htmlPath), (out.length / 1048576).toFixed(2) + ' MB',
  '| mirror synced:', fs.existsSync(mirrorPath),
  '| THREE left:', out.indexOf('WebGLRenderer') >= 0,
  '| views:', views.length, (viewsText.length / 1048576).toFixed(2) + ' MB');
