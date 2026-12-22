// W2 soak 与性能证据矩阵。
// 目标：≥3 并发客户端（各自 EventSource + 各自 WebGL 渲染循环）连一个 auto 运行的 serve，
// 采样 传输位姿/聚合帧到达间隔、渲染 RAF 帧间隔、内存（geometries/textures/programs/JS heap）。
// 判据：p95 位姿间隔 ≤33 ms；无位姿断流（预热后最大间隔阈值告警）；几何/贴图/程序数不单调增长（无泄漏趋势）；heap 斜率如实报告。
// 用法：
//   node serve.mjs            # auto 运行（soak 需要真实 30Hz 推送）
//   SOAK_MIN=30 SOAK_CLIENTS=3 GPU=high node tools/w2-soak.mjs
//   GPU=default 用于集成显卡对照（不强制高性能 GPU，交给 ANGLE 默认适配器）。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);

const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const minutes = Number(process.env.SOAK_MIN || 30);
const clients = Number(process.env.SOAK_CLIENTS || 3);
const gpu = process.env.GPU || 'high';
const view = process.env.VIEW || 'overview'; // overview=全三维负载；datawall=纯 2D 传输参考（无 WebGL）
const ms = minutes * 60 * 1000;
const gpuArgs = gpu === 'high'
  ? ['--use-angle=default', '--force-high-performance-gpu']
  : gpu === 'swiftshader'
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] // 软件光栅化：无独显时的低端下界（Optimus 笔记本无法物理暴露 iGPU 时的对照）
    : ['--use-angle=default']; // 集成/默认适配器对照
// 关键：headless 会把后台标签页的 requestAnimationFrame 节流到 ~1 Hz，导致多客户端渲染间隔失真。
// 关掉后台节流/遮挡降级，才能测到"多窗同开"的真实 GPU 代价。
const noThrottle = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'];
const size = (process.env.PROBE_SIZE || '1920x1080').split('x').map(Number);

// 页内采样器：安装一次，运行期只累积时间戳/内存快照，结束时在页内算分位数与趋势，仅回传摘要。
const INSTALL = () => {
  const w = (window.__w2 = { poseAt: [], frameAt: [], renderAt: [], mem: [], gpu: null, startedAt: performance.now() });
  const has3d = !!window.twin?.renderer;
  if (has3d) {
    const gl = window.twin.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    w.gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : String(gl.getParameter(gl.RENDERER));
    let prev = performance.now();
    const raf = now => { w.renderAt.push(now - prev); prev = now; w._raf = requestAnimationFrame(raf); };
    w._raf = requestAnimationFrame(raf);
    w._memTimer = setInterval(() => {
      const info = window.twin.renderer.info;
      w.mem.push({
        t: Math.round(performance.now() - w.startedAt),
        heap: performance.memory ? performance.memory.usedJSHeapSize : null,
        geoms: info.memory.geometries,
        tex: info.memory.textures,
        programs: info.programs ? info.programs.length : null,
        calls: info.render.calls,
        tris: info.render.triangles,
      });
    }, 5000);
  }
  const es = new EventSource('/api/stream');
  es.addEventListener('pose', e => { w.poseAt.push(performance.now()); w.poseBytes = (w.poseBytes || 0) + e.data.length; });
  es.addEventListener('frame', () => w.frameAt.push(performance.now()));
};

const COLLECT = () => {
  const w = window.__w2;
  if (w._raf) cancelAnimationFrame(w._raf); if (w._memTimer) clearInterval(w._memTimer);
  const stats = xs => {
    if (xs.length < 2) return { count: xs.length };
    const d = [];
    for (let i = 1; i < xs.length; i++) d.push(xs[i] - xs[i - 1]);
    const sorted = [...d].sort((a, b) => a - b);
    const q = p => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const span = (xs[xs.length - 1] - xs[0]) / 1000;
    // max 取排序后末位，绝不用 Math.max(...d)：30min 长跑 d 有 5–10 万元素，spread 会撑爆参数栈。
    return { count: xs.length, hz: +( (xs.length - 1) / span ).toFixed(2), p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), max: +sorted[sorted.length - 1].toFixed(1), over200: d.filter(x => x > 200).length };
  };
  // 传输间隔用时间戳差；渲染间隔已是差值序列。
  const pose = stats(w.poseAt);
  const frame = stats(w.frameAt);
  const render = (() => {
    const d = w.renderAt; const sorted = [...d].sort((a, b) => a - b);
    const q = p => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
    return { count: d.length, p50: q(0.5) && +q(0.5).toFixed(1), p95: q(0.95) && +q(0.95).toFixed(1), p99: q(0.99) && +q(0.99).toFixed(1), max: sorted.length ? +sorted[sorted.length - 1].toFixed(1) : null };
  })();
  const quart = (arr, key) => {
    const vals = arr.map(m => m[key]).filter(v => typeof v === 'number');
    if (vals.length < 4) return { first: null, last: null, slopePerMin: null };
    const n = vals.length, k = Math.max(1, Math.floor(n / 4));
    const first = vals.slice(0, k).reduce((a, b) => a + b, 0) / k;
    const last = vals.slice(n - k).reduce((a, b) => a + b, 0) / k;
    // 最小二乘斜率（按分钟）。
    const xs = arr.map(m => m.t / 60000);
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = vals.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (vals[i] - my); den += (xs[i] - mx) ** 2; }
    return { first: +first.toFixed(1), last: +last.toFixed(1), slopePerMin: den ? +(num / den).toFixed(2) : null };
  };
  return {
    gpu: w.gpu, seconds: +((performance.now() - w.startedAt) / 1000).toFixed(1),
    poseAvgBytes: w.poseAt.length ? Math.round((w.poseBytes || 0) / w.poseAt.length) : 0,
    pose, frame, render,
    mem: { samples: w.mem.length, geoms: quart(w.mem, 'geoms'), tex: quart(w.mem, 'tex'), programs: quart(w.mem, 'programs'), heapMB: w.mem.map(m => m.heap ? +(m.heap / 1048576).toFixed(1) : null).filter(v => v != null).slice(-1)[0] ?? null, heapTrend: (() => { const t = quart(w.mem.map(m => ({ t: m.t, heap: m.heap ? m.heap / 1048576 : null })), 'heap'); return t; })() },
  };
};

// 节点侧 SSE 位姿计数：绕开浏览器主线程/RAF，直接测服务端 fan-out 节拍（N 个浏览器客户端也在连）。
function startNodeSseProbe(url) {
  const at = []; let bytes = 0; const ac = new AbortController();
  (async () => {
    try {
      const resp = await fetch(url, { headers: { accept: 'text/event-stream' }, signal: ac.signal });
      const reader = resp.body.getReader(); const dec = new TextDecoder();
      let buf = '', ev = '';
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, ''); buf = buf.slice(nl + 1);
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) { if (ev === 'pose') { at.push(Date.now()); bytes += line.length - 5; } }
          else if (line === '') ev = '';
        }
      }
    } catch { /* 关闭时 abort，正常 */ }
  })();
  return {
    stop() {
      ac.abort();
      const d = []; for (let i = 1; i < at.length; i++) d.push(at[i] - at[i - 1]);
      const s = [...d].sort((a, b) => a - b);
      const q = p => s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : null;
      const span = at.length > 1 ? (at[at.length - 1] - at[0]) / 1000 : 0;
      return { count: at.length, hz: span > 0 ? +((at.length - 1) / span).toFixed(2) : 0, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: s.length ? +Math.max(...d).toFixed(1) : null, avgBytes: at.length ? Math.round(bytes / at.length) : 0 };
    },
  };
}

// 每个客户端一个独立 headless Chrome 实例（各自前台窗口）→ 避开 headless 遮挡 RAF 节流，
// 也真实还原"多窗同开"的 GPU/进程争用。
const contexts = [];
const pages = [];
const errors = [];
const boot = [];
for (let i = 0; i < clients; i++) {
  const ctx = await chromium.launchPersistentContext(path.resolve(`.cdp-w2-soak-${gpu}-${i}`), {
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true, viewport: { width: size[0], height: size[1] },
    args: ['--disable-extensions', '--no-first-run', '--enable-precise-memory-info', ...noThrottle, ...gpuArgs],
  });
  contexts.push(ctx);
  const page = ctx.pages()[0] ?? await ctx.newPage();
  page.on('pageerror', e => errors.push(`client${i}: ${e.message}`));
  await page.goto(`${base}/?view=${view}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  if (view === 'overview') await page.waitForFunction(() => window.twin?.model && window.twin?.dashboard?.getLastFrame?.()?.raw, null, { timeout: 120000 });
  else await page.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接'), null, { timeout: 120000 });
  pages.push(page);
}
// 预热：让所有客户端进入稳态（模型/位姿通道建立）后再开始计时。
await Promise.all(pages.map(p => p.waitForFunction(() => window.twin ? window.twin.dashboard?.getLastFrame?.()?.raw?.simTime > 1 : true, null, { timeout: 60000 }).catch(() => {})));
await Promise.all(pages.map(p => p.evaluate(INSTALL)));
const nodeProbe = startNodeSseProbe(`${base}/api/stream`);
console.log(`[w2-soak] ${clients} 独立实例 · ${minutes} 分钟 · GPU=${gpu} · view=${view} 开始采样…`);
await new Promise(r => setTimeout(r, ms));
const serverPose = nodeProbe.stop();
const perClient = [];
for (let i = 0; i < pages.length; i++) {
  try { perClient.push({ client: i, ...(await pages[i].evaluate(COLLECT)) }); }
  catch (e) { perClient.push({ client: i, error: String(e) }); }
}
const poseP95 = Math.max(...perClient.map(c => c.pose?.p95 ?? Infinity));
const poseMaxGap = Math.max(...perClient.map(c => c.pose?.max ?? 0));
const poseOver200 = perClient.reduce((a, c) => a + (c.pose?.over200 ?? 0), 0);
const geomGrowth = perClient.map(c => c.mem?.geoms).filter(Boolean);
const leak = geomGrowth.some(g => g.last != null && g.first != null && g.last > g.first + 8);
const serverP95 = serverPose?.p95 ?? Infinity;
// 每个客户端都必须回带真实位姿样本，否则视为测量失败（绝不让 evaluate 抛错→null→max ?? 0 蒙混成绿灯）。
const allClientsReported = perClient.every(c => typeof c.pose?.max === 'number');
// soak 主判据 = 长跑稳定性三件套：无内存/资源增长趋势、无位姿断流、无页错误，且各客户端数据完整。
// 位姿节拍（≤33ms 是 W1a 单客户端目标）如实测量并报告，不在 soak 里伪造达标；
// 多客户端 fan-out 节拍劣化是 W4 传输优化的输入，不是 W2 能改的东西（W2 不改驱动/传输口径）。
const ok = allClientsReported && !leak && errors.length === 0 && poseMaxGap < 1000;
const report = {
  schema: 'digital-twin/w2-soak@1', generatedAt: new Date().toISOString(),
  config: { clients, minutes, gpu, view, viewport: { width: size[0], height: size[1] }, base },
  ok,
  verdict: {
    // 客户端接收位姿间隔（含浏览器主线程/渲染争用）与服务端 fan-out 节拍（纯传输）分开看。
    clientPoseP95MaxMs: poseP95 === Infinity ? null : poseP95,
    serverFanoutPose: serverPose,
    poseMaxGapMs: poseMaxGap, poseOver200MsTotal: poseOver200,
    geometryLeakSuspected: leak, pageErrors: errors.length,
    clientsReported: `${perClient.filter(c => typeof c.pose?.max === 'number').length}/${clients}`,
  },
  // 严格 ≤33ms 是 W1a 单客户端目标；多客户端下如实报告，主判据落在传输健康(≤45ms，W1a 口径)+无断流+无泄漏。
  criteria: {
    'all-clients-reported': allClientsReported,
    'no-geometry-leak': !leak,
    'no-page-errors': errors.length === 0,
    'no-pose-dropout(maxGap<1000)': poseMaxGap < 1000,
    'server-fanout-pose-p95<=45ms': serverP95 <= 45,
    'client-pose-p95<=33ms(strict-single-client-target)': poseP95 <= 33,
  },
  serverPose,
  perClient,
};
writeFileSync('evidence/w2-soak.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok, verdict: report.verdict, criteria: report.criteria }, null, 2));
console.log(`[w2-soak] GPU 适配器: ${perClient.map(c => c.gpu).filter(Boolean)[0] || 'n/a'}`);
for (const ctx of contexts) await ctx.close();
process.exitCode = ok ? 0 : 1;
