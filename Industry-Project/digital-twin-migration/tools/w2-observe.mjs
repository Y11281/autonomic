// W2 可视化观察（独立于 soak：连 4175，另一进程，互不污染 3-client fan-out 数据）。
// 目的：用真实运行态证据回应三点反馈——(1) 场景占比 (2) 驱动是否连续（非"逐帧图片"）(3) 光泽/掉色。
// 只做只读观察 + 布局截图，绝不向服务端发 batch（不改动世界状态）。用完即关自己的 scratch Chrome。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4175';

const context = await chromium.launchPersistentContext(path.resolve('.cdp-w2-observe'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu', '--enable-precise-memory-info'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));

const summary = { base, generatedAt: new Date().toISOString(), overview: {}, datawall: {}, pageErrors: errors };

await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => {
  const t = window.twin; if (!t?.model || !t.dashboard?.getLastFrame?.()?.raw) return false;
  let m = 0; t.model.traverseVisible(n => { if (n.isMesh) m++; }); return m > 100 && t.dashboard.getLastFrame().raw.simTime > 1;
}, null, { timeout: 120000 });

// 连续性证据：世界时钟推进 + 渲染帧推进 + 设备世界位移 + 1.5s 内位姿/聚合帧到达数。
summary.overview.motion = await page.evaluate(async () => {
  const t = window.twin;
  const es = new EventSource('/api/stream'); let poses = 0, frames = 0;
  es.addEventListener('pose', () => poses++);
  es.addEventListener('frame', () => frames++);
  const snap = () => { const o = {}; t.model.traverseVisible(n => { if (n.isMesh) { const e = n.matrixWorld.elements; o[n.uuid] = [e[12], e[13], e[14]]; } }); return o; };
  const a = snap(), r0 = t.renderer.info.render.frame, sim0 = t.dashboard.getLastFrame().raw.simTime;
  await new Promise(r => setTimeout(r, 1500));
  const b = snap(), r1 = t.renderer.info.render.frame, sim1 = t.dashboard.getLastFrame().raw.simTime;
  es.close();
  let maxDisp = 0, movedCount = 0;
  for (const k in a) { const d = Math.hypot(b[k][0] - a[k][0], b[k][1] - a[k][1], b[k][2] - a[k][2]); if (d > 0.005) { movedCount++; if (d > maxDisp) maxDisp = d; } }
  return { simDelta: +(sim1 - sim0).toFixed(3), renderFrames: r1 - r0, renderHz: +((r1 - r0) / 1.5).toFixed(1), maxDeviceDisplacementM: +maxDisp.toFixed(3), movedMeshes: movedCount, posesIn1500ms: poses, framesIn1500ms: frames };
});
// GPU 适配器 + 材质/贴图清单（回应掉色/光泽）。
summary.overview.render = await page.evaluate(() => {
  const t = window.twin; const gl = t.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  let meshes = 0, mats = new Set(), texs = new Set(), std = 0;
  t.model.traverseVisible(n => { if (!n.isMesh) return; meshes++; for (const m of (Array.isArray(n.material) ? n.material : [n.material])) { mats.add(m); if (m.isMeshStandardMaterial) std++; for (const v of Object.values(m)) if (v && v.isTexture) texs.add(v); } });
  return { gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : String(gl.getParameter(gl.RENDERER)), toneMapping: t.renderer.toneMapping, shadows: !!t.renderer.shadowMap?.enabled, meshes, materials: mats.size, textures: texs.size, standardMaterials: std, calls: t.renderer.info.render.calls, tris: t.renderer.info.render.triangles };
});
// 场景占比：#app 面积里，没有被任何"可见浮层"（资源面板 / 详情抽屉 / 数据舱 / 常驻 HUD 条）
// 真正压住的比例。流水线优先改造后 #viewport 恒等于全屏，所以必须量"未被遮挡"而不是量画布尺寸。
const share = () => page.evaluate(() => {
  const app = document.getElementById('app');
  if (!app) return null;
  const ar = app.getBoundingClientRect();
  const rects = [];
  for (const sel of ['aside', '#selection', '#analytics', '#hud-strip']) {
    for (const node of document.querySelectorAll('#app ' + (sel === 'aside' ? 'aside' : sel))) {
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const r = node.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      rects.push({ sel, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
  }
  const cols = 96, rows = 54;
  let free = 0, total = 0;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const x = ar.left + ((i + 0.5) * ar.width) / cols, y = ar.top + ((j + 0.5) * ar.height) / rows;
    total++;
    if (!rects.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) free++;
  }
  return { scenePctOfApp: +((free / total) * 100).toFixed(1), overlays: rects.map(r => r.sel), canvasPctOfApp: +((ar.width * ar.height) / (ar.width * ar.height) * 100).toFixed(1) };
});
summary.overview.shareDefault = await share();
await page.screenshot({ path: 'evidence/cockpit-default.png' });

// 数据舱展开态（按需）：占用回升，但三维仍占大头。
await page.click('#sheet-toggle'); await page.waitForTimeout(700);
summary.overview.shareSheetOpen = await share();
await page.screenshot({ path: 'evidence/cockpit-sheet-open.png' });
await page.click('#sheet-toggle'); await page.waitForTimeout(700);

// 设备详情抽屉：选中左侧列表第一条真实实例后测。
await page.locator('#resource-list button').first().click(); await page.waitForTimeout(700);
summary.overview.shareWithDrawer = await share();
summary.overview.drawerTitle = await page.locator('#selection h2').textContent();
await page.screenshot({ path: 'evidence/cockpit-drawer.png' });
await page.click('#selection-close'); await page.waitForTimeout(700);

// 收起面板 + 大屏模式 → 产线独占。
await page.click('#panel-toggle'); await page.waitForTimeout(700);
await page.click('#screen-mode'); await page.waitForTimeout(700);
const screen = await share();
summary.overview.sceneLed = { ...(screen ?? {}), panelHidden: await page.evaluate(() => document.getElementById('app')?.classList.contains('panel-hidden')), screenMode: await page.evaluate(() => document.getElementById('app')?.classList.contains('screen-mode')) };
await page.screenshot({ path: 'evidence/cockpit-scene-led.png' });
await page.click('#screen-mode'); await page.click('#panel-toggle'); await page.waitForTimeout(500);

// 数据墙场景主导变体。
await page.goto(`${base}/?view=datawall`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => !!document.querySelector('#dw-scene-toggle'), null, { timeout: 60000 });
summary.datawall.defaultNoCanvas = await page.evaluate(() => ({ canvas: !!document.querySelector('#datawall-root canvas') }));
await page.click('#dw-scene-toggle');
await page.waitForFunction(() => { const c = document.querySelector('#dw-scene canvas'); return c && c.getBoundingClientRect().height > 200; }, null, { timeout: 120000 });
await page.waitForTimeout(800);
summary.datawall.sceneLed = await page.evaluate(() => { const root = document.getElementById('datawall-root')?.getBoundingClientRect(); const sc = document.getElementById('dw-scene')?.getBoundingClientRect(); return { scenePctOfRoot: root && sc ? +((sc.width * sc.height) / (root.width * root.height) * 100).toFixed(1) : null, hasCanvas: !!document.querySelector('#dw-scene canvas') }; });
await page.screenshot({ path: 'evidence/w2-obs-datawall-scene-led.png' });

writeFileSync('evidence/w2-observe.json', JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
await context.close();
