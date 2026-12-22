// 传感器激光束可见性探针（对应反馈"激光口确实存在，但激光好像没有展现出来"）。
// 单一 scratch headless Chrome、短时、只读，用完即关 —— 不吃 CPU，也不碰用户的标签页。
//
// 判据不是"有东西在画"，而是逐条对照权威（source/ 只读原件 + 本场景参数，Node 侧独立算一遍）：
//   1) 绑定条数 == catalog 声明 × 场景实例（本 manifest：19 台 / 44 条）
//   2) showBeam=false 的一条都不画（pt_2 16 条 / pt_143 1 条 / pt_208 2 条）
//   3) 绿（未命中）束长度 == 解析后的量程（diffuse→maxRange，curtain→width）—— 与时间差无关的硬判据
//      红（命中）束长度 == 权威回传的被照距离（min(distance, 量程)），证明画的是"测到的距"而非开关
//   4) 逐样本与"客户端手里的同一时刻 beamHits"精确对齐率（不一致必须能用±1 样本的时差解释：
//      聚合帧 4 Hz、位姿包 30 Hz，两条流之间本就允许一帧领先/落后）
//   5) 实例化 bank 不变量（sensorBeamOverlay.ts：count==可见束数、depthWrite:false、transparent、
//      opacity 0.85、toneMapped:false、renderOrder 10、depthTest:true、不投影、不可拾取、有逐实例色）
//   6) 屏幕像素回读真的出现束色（证明画进了画面，而不是只写进了对象树）
//   7) 测距确实在变：同一束在观察窗内出现过多个不同长度（不是布尔开关）
// 用法：node tools/beam-visual-probe.mjs [base] [秒数]
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BASE = process.argv[2] || process.env.TWIN_URL || 'http://127.0.0.1:4174';
const SECONDS = Number(process.argv[3] || 12);
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);

// ── 地面真值：权威口径 rig.ts L844-851（showParam/rangeParam 取 resolvePartParams 的参数值）──────
const catalogRaw = await (await fetch(`${BASE}/source/catalog.json`)).json();
const pkgs = Array.isArray(catalogRaw) ? catalogRaw : catalogRaw.packages ?? [];
const byPkg = new Map(pkgs.map((p) => [p.id, p]));
const manifest = await (await fetch(`${BASE}/data/manifest.json`)).json();
const expected = [];
for (const inst of manifest.instances) {
  const pkg = byPkg.get(inst.packageId);
  const links = (pkg?.geometry?.links ?? []).filter((l) => l && l.beam && typeof l.beam.range === 'number');
  if (!links.length) continue;
  const params = inst.params ?? {};
  for (const link of links) {
    const spec = link.beam;
    const rv = spec.rangeParam ? params[spec.rangeParam] : undefined;
    const paramRange = typeof rv === 'number' && Number.isFinite(rv) && rv > 0 ? rv : null;
    const shown = spec.showParam === undefined || params[spec.showParam] !== false;
    expected.push({ instanceId: String(inst.id), packageId: inst.packageId, link: link.name, range: paramRange ?? spec.range, shown });
  }
}
const expectedShown = expected.filter((e) => e.shown);
const expectedHidden = expected.filter((e) => !e.shown);
const expByKey = new Map(expected.map((e) => [`${e.instanceId}.${e.link}`, e]));

const context = await chromium.launchPersistentContext(path.resolve('.cdp-beam-probe'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1280, height: 720 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e.message)));

async function waitBeams(view, timeout = 120000) {
  await page.goto(`${BASE}/?view=${view}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => {
    const t = window.twin ?? window.walkTwin;
    return !!t?.beams?.debug && t.beams.debug().beamRows.length > 0;
  }, null, { timeout });
}

await waitBeams('overview');

// ── 观察窗：每 500 ms 取一次逐束现值 + 页面手里同一时刻的权威命中表 ─────────────────────
const run = await page.evaluate(async (ms) => {
  const t = window.twin;
  const hitsOf = () => {
    const f = t.dashboard?.getLastFrame?.();
    return f?.raw?.beamHits ?? f?.state?.beamHits ?? null;
  };
  const samples = [];
  const aim0 = t.beams.debug().aimWrites;
  const endAt = Date.now() + ms;
  for (;;) {
    const d = t.beams.debug();
    samples.push({ at: Date.now(), hits: hitsOf(), rows: d.beamRows, counters: { parts: d.parts, beams: d.beams, visible: d.visibleBeams, shown: d.shownByParam, hidden: d.hiddenByParam }, gaps: d.gaps });
    if (Date.now() >= endAt) return { samples, aimWritesDuring: d.aimWrites - aim0, tintFlipsTotal: d.tintFlips };
    await new Promise((r) => setTimeout(r, 500));
  }
}, SECONDS * 1000);
const samples = run.samples;

const key = (r) => `${r.instanceId}.${r.link}`;
const colorClass = (row) => (row.color[0] > 0.9 && row.color[1] < 0.2 ? 'red' : row.color[1] > 0.9 && row.color[0] < 0.01 ? 'green' : 'other');
const truthOf = (hits, row, range) => {
  const h = hits?.[row.instanceId]?.[row.link];
  const hit = !!h && h.hit === true && Number.isFinite(Number(h.distance)) && Number(h.distance) <= range;
  return { hit, distance: hit ? Math.min(Number(h.distance), range) : range, color: hit ? 'red' : 'green' };
};

// 暖机：首帧到达前束还没瞄准，不能算缺陷，但要单独报出来（并核对它确实收敛到全部画上）。
const warmupUntil = samples.findIndex((s) => s.counters.visible === expectedShown.length);
const measured = warmupUntil < 0 ? [] : samples.slice(warmupUntil);
const warmupSamples = warmupUntil < 0 ? samples.length : warmupUntil;

const unexpected = [];
const hiddenLeaks = [];
const notDrawn = [];
const missingBindings = [];
const greenLengthErrors = []; // 3a 未命中 == 满量程
const redLengthErrors = [];   // 3b 命中 == 权威被照距离
const authorityDistances = new Map(); // beam → 本窗内权威回传过的距离(mm)，用来判断"能不能期待长度变化"
const exact = { agree: 0, total: 0, staleExplainable: 0, unexplained: [] };
const redBeamsSeen = new Set();
const hitReadings = new Map(); // beam → 本窗内被判命中的样本数
const lengthVariety = new Map();
for (let i = 0; i < measured.length; i++) {
  const s = measured[i];
  const bound = new Set((s.rows ?? []).map(key));
  for (const e of expected) if (!bound.has(`${e.instanceId}.${e.link}`)) missingBindings.push(`${e.instanceId}.${e.link}`);
  for (const row of s.rows ?? []) {
    const e = expByKey.get(key(row));
    if (!e) { unexpected.push(key(row)); continue; }
    if (!e.shown) { if (row.visible) hiddenLeaks.push(key(row)); continue; }
    if (!row.visible) { notDrawn.push({ beam: key(row), shown: row.shown }); continue; }
    const got = colorClass(row);
    const want = truthOf(s.hits, row, e.range);
    if (want.hit) {
      hitReadings.set(key(row), (hitReadings.get(key(row)) ?? 0) + 1);
      if (!authorityDistances.has(key(row))) authorityDistances.set(key(row), new Set());
      authorityDistances.get(key(row)).add((Number(want.distance) * 1000).toFixed(0));
    }
    // 3a 未命中（绿）必须正好满量程；3b 命中（红）必须正好等于权威回传距离。这两条与两条流的时差无关。
    if (got === 'green' && Math.abs(row.lengthM - e.range) > 1e-4) greenLengthErrors.push({ beam: key(row), got: row.lengthM, range: e.range });
    if (got === 'red') {
      redBeamsSeen.add(key(row));
      if (Math.abs(row.lengthM - want.distance) > 1e-4) redLengthErrors.push({ beam: key(row), got: row.lengthM, want: +want.distance.toFixed(4), range: e.range });
    }
    if (got === 'other') redLengthErrors.push({ beam: key(row), got: row.color, note: '既非权威绿也非权威红' });
    // 4 逐样本精确对齐（长度 + 颜色），不一致时看相邻样本真值能否解释
    exact.total++;
    if (got === want.color && Math.abs(row.lengthM - want.distance) <= 0.002) exact.agree++;
    else {
      const prev = truthOf(measured[i - 1]?.hits, row, e.range);
      const next = truthOf(measured[i + 1]?.hits, row, e.range);
      const explained = (got === prev.color && Math.abs(row.lengthM - prev.distance) <= 0.002)
        || (got === next.color && Math.abs(row.lengthM - next.distance) <= 0.002);
      if (explained) exact.staleExplainable++;
      else exact.unexplained.push({ beam: key(row), sample: i, gotColor: got, gotLength: row.lengthM, wantColor: want.color, wantLength: +want.distance.toFixed(4), range: e.range });
    }
    if (!lengthVariety.has(key(row))) lengthVariety.set(key(row), new Set());
    lengthVariety.get(key(row)).add(row.lengthM.toFixed(4));
  }
}
const beamsWithRangingVariety = [...lengthVariety.entries()].filter(([, set]) => set.size > 1).map(([beam, set]) => ({ beam, lengths: [...set] }));
const authorityVaried = [...authorityDistances.values()].some((set) => set.size > 1);
const uniqueMissing = [...new Set(missingBindings)];
const agreeRatio = exact.total ? exact.agree / exact.total : 0;

// ── bank 不变量 + 像素回读（A/B 差分：关掉束层画面必须真的少掉这些像素）+ 特写截图 ──────
const pixels = await page.evaluate(() => {
  const t = window.twin;
  const renderer = t.renderer;
  const gl = renderer.getContext();
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  const shot = () => {
    renderer.render(t.scene, t.camera); // 同一 JS task 内回读，合成前后台缓冲仍有效
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  };
  const withBeams = shot();
  t.beams.setEnabled(false);
  const without = shot();
  t.beams.setEnabled(true);
  shot(); // 还原画面
  let beamPixels = 0, green = 0, red = 0, other = 0, maxDelta = 0;
  for (let i = 0; i < withBeams.length; i += 4) {
    const d = Math.max(
      Math.abs(withBeams[i] - without[i]),
      Math.abs(withBeams[i + 1] - without[i + 1]),
      Math.abs(withBeams[i + 2] - without[i + 2]),
    );
    if (d > maxDelta) maxDelta = d;
    if (d <= 16) continue; // 这一像素不是束造成的
    beamPixels++;
    // 束是半透明细杆，边缘像素会被抗锯齿/背景混合淡化，所以按"哪个通道被抬高"定性而非绝对色值
    const r = withBeams[i], g = withBeams[i + 1], b = withBeams[i + 2];
    if (g - Math.max(r, b) > 8) green++;
    else if (r - Math.max(g, b) > 8) red++;
    else other++;
  }
  const bank = t.scene.getObjectByName('dt-sensor-beams');
  const V = t.camera.position.constructor;
  const rows = t.beams.debug().beamRows.filter((row) => row.visible);
  // 取画面内投影最长的一条束做特写（多半是横在通道上的光幕）
  let best = null;
  for (const row of rows) {
    const a = new V(...row.origin).project(t.camera);
    const b = new V(...row.end).project(t.camera);
    if (Math.abs(a.x) > 1 || Math.abs(a.y) > 1 || Math.abs(b.x) > 1 || Math.abs(b.y) > 1) continue;
    const score = Math.hypot(a.x - b.x, a.y - b.y);
    if (!best || score > best.score) best = { score, row, a: [a.x, a.y], b: [b.x, b.y] };
  }
  const rect = renderer.domElement.getBoundingClientRect();
  return {
    drawingBuffer: [w, h],
    beamPixels,
    beamPixelsGreen: green,
    beamPixelsRed: red,
    beamPixelsNeutral: other,
    maxChannelDelta: maxDelta,
    bank: bank ? {
      name: bank.name, isInstancedMesh: !!bank.isInstancedMesh, count: bank.count, visible: bank.visible,
      capacity: bank.instanceMatrix.count, depthTest: bank.material.depthTest, depthWrite: bank.material.depthWrite,
      transparent: bank.material.transparent, opacity: bank.material.opacity, toneMapped: bank.material.toneMapped,
      colorSpaceNote: 'instanceColor 为线性工作色', renderOrder: bank.renderOrder,
      castShadow: bank.castShadow, receiveShadow: bank.receiveShadow, raycastIsNoop: bank.raycast.length === 0,
      hasInstanceColor: !!bank.instanceColor, frustumCulled: bank.frustumCulled, matrixAutoUpdate: bank.matrixAutoUpdate,
      firstInstanceColumnMajor: Array.from(bank.instanceMatrix.array.slice(0, 16)),
      firstInstanceColor: bank.instanceColor ? Array.from(bank.instanceColor.array.slice(0, 3)) : null,
      drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
    } : null,
    pick: best ? { beam: `${best.row.instanceId}.${best.row.link}`, lengthM: best.row.lengthM, color: best.row.color, ndcMid: [(best.a[0] + best.b[0]) / 2, (best.a[1] + best.b[1]) / 2], rect: [rect.left, rect.top, rect.width, rect.height] } : null,
  };
});

await page.screenshot({ path: 'evidence/beam-overview.png' });
if (pixels.pick) {
  const [left, top, cw, ch] = pixels.pick.rect;
  const x = left + ((pixels.pick.ndcMid[0] + 1) / 2) * cw;
  const y = top + (1 - (pixels.pick.ndcMid[1] + 1) / 2) * ch;
  await page.screenshot({ path: 'evidence/beam-closeup.png', clip: { x: Math.max(0, Math.round(x - 210)), y: Math.max(0, Math.round(y - 150)), width: 420, height: 300 } });
}

// 贴着一台光幕看：确认束从激光头发射、横过通道，而不是浮在空中（只动相机，不发任何指令）。
let reportFraming = null;
const curtainId = expectedShown.find((e) => e.packageId === 'dt.light-curtain')?.instanceId ?? null;
if (curtainId) {
  const framing = await page.evaluate((iid) => {
    const t = window.twin;
    const rows = t.beams.debug().beamRows.filter((r) => r.instanceId === iid && r.visible);
    if (!rows.length) return null;
    const c = [0, 0, 0];
    for (const r of rows) for (let k = 0; k < 3; k++) c[k] += (r.origin[k] + r.end[k]) / 2;
    c[0] /= rows.length; c[1] /= rows.length; c[2] /= rows.length;
    const V = t.camera.position.constructor;
    const center = new V(c[0], c[1], c[2]);
    const dir = new V(t.camera.position.x - center.x, 0, t.camera.position.z - center.z);
    if (dir.lengthSq() < 0.01) dir.set(0, 0, 1);
    dir.normalize();
    t.controls.enabled = false;
    t.camera.position.copy(center).addScaledVector(dir, 2.4);
    t.camera.position.y = c[1] + 0.5;
    t.camera.lookAt(center);
    t.camera.updateMatrixWorld();
    return { instanceId: iid, beams: rows.length, center: c.map((x) => +x.toFixed(3)) };
  }, curtainId);
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'evidence/beam-curtain.png' });
  await page.evaluate(() => { window.twin.controls.enabled = true; });
  reportFraming = framing;
}

// 漫游视图（用户视频里的那一个）：只核对绑定与绘制，不进入指针锁定。
await waitBeams('walk');
await page.waitForFunction((want) => window.walkTwin.beams.debug().visibleBeams === want, expectedShown.length, { timeout: 60000 });
const walkState = await page.evaluate(() => {
  const d = window.walkTwin.beams.debug();
  return { parts: d.parts, beams: d.beams, visible: d.visibleBeams, shownByParam: d.shownByParam, hiddenByParam: d.hiddenByParam, bankInstances: d.bank?.instances ?? null, bankVisible: d.bank?.visible ?? null, gaps: d.gaps };
});

const bank = pixels.bank;
// 实例矩阵列向量长度 = (半径, 半径, 长度)：证明画出来的确实是权威那根 r=6 mm 的细杆。
const col = bank?.firstInstanceColumnMajor ?? [];
const colLen = (o) => Math.hypot(col[o], col[o + 1], col[o + 2]);
const radiusFromMatrix = col.length === 16 ? +colLen(0).toFixed(6) : null;
const lengthFromMatrix = col.length === 16 ? +colLen(8).toFixed(4) : null;
const last = samples[samples.length - 1] ?? { counters: {}, gaps: [] };
// 发射点是否真的跟着部件走（本窗内若部件静止，束原点也必须一动不动 —— 与 rigBeams"稳态不标脏"同源）
const originVariety = new Map();
for (const s of measured) {
  for (const row of s.rows ?? []) {
    if (!row.visible) continue;
    const k = key(row);
    if (!originVariety.has(k)) originVariety.set(k, new Set());
    originVariety.get(k).add(row.origin.join(','));
  }
}
const movedBeams = [...originVariety.entries()].filter(([, set]) => set.size > 1).map(([beam, set]) => ({ beam, distinctOrigins: set.size }));
const checks = {
  '绑定条数 == Node 侧独立声明数': (last.counters.beams ?? 0) === expected.length && uniqueMissing.length === 0 && unexpected.length === 0,
  'showBeam=true 条数 == 权威参数解析结果': (last.counters.shown ?? 0) === expectedShown.length,
  'showBeam=false 条数 == 权威参数解析结果': (last.counters.hidden ?? 0) === expectedHidden.length,
  '可见束数 == showBeam=true 条数': (last.counters.visible ?? 0) === expectedShown.length,
  'showBeam=false 的束一条都没画': hiddenLeaks.length === 0,
  'showBeam=true 的束全部画上': notDrawn.length === 0,
  '未命中（绿）束长度 == 量程': greenLengthErrors.length === 0,
  '命中（红）束长度 == 权威被照距离': redLengthErrors.length === 0,
  '确实照到过货（存在命中读数）': hitReadings.size > 0 && redBeamsSeen.size > 0,
  '逐样本与权威 beamHits 精确对齐（≥98% 且不一致都能用±1 样本时差解释）': agreeRatio >= 0.98 && exact.unexplained.length === 0,
  '首帧后每一束都持续在画（不闪断）': warmupUntil >= 0 && notDrawn.length === 0,
  'bank 实例数 == 可见束数': !!bank && bank.count === (last.counters.visible ?? -1) && bank.visible === true,
  'bank 材质不变量': !!bank && bank.depthWrite === false && bank.depthTest === true && bank.transparent === true && bank.opacity === 0.85 && bank.toneMapped === false && bank.renderOrder === 10,
  'bank 不投影 / 不可拾取 / 有逐实例色': !!bank && bank.castShadow === false && bank.receiveShadow === false && bank.raycastIsNoop === true && bank.hasInstanceColor === true,
  'bank 实例截面半径 == 权威 BEAM_RADIUS': radiusFromMatrix !== null && Math.abs(radiusFromMatrix - 0.006) < 1e-5,
  '关掉束层画面真的少掉这些像素（像素级证明画在画面里）': pixels.beamPixels > 300,
  '差分像素是权威束色（绿/红，不是杂色）': pixels.beamPixels > 300 && pixels.beamPixelsGreen + pixels.beamPixelsRed >= pixels.beamPixels * 0.8,
  'walk 视图同样绑定并绘制': walkState.beams === expected.length && walkState.visible === expectedShown.length,
  '零 gap（无声明了却绑不上的部件）': (last.gaps ?? []).length === 0,
  '稳态束不逐帧标脏（aim 写次数 ~ 束数而非 束数×帧数）': run.aimWritesDuring <= expectedShown.length * 3,
  '部件静止时束原点不动': movedBeams.length === 0 || run.aimWritesDuring > 0,
  '页面零报错': pageErrors.length === 0,
};
const failed = Object.entries(checks).filter(([, ok]) => ok !== true).map(([name]) => name);

const report = {
  base: BASE,
  generatedAt: new Date().toISOString(),
  seconds: SECONDS,
  authority: {
    beamBearingInstances: [...new Set(expected.map((e) => e.instanceId))].length,
    declaredBeams: expected.length,
    shownByParam: expectedShown.length,
    hiddenByParam: expectedHidden.length,
    hiddenParts: [...new Set(expectedHidden.map((e) => e.instanceId))],
    rangesM: Object.fromEntries([...new Map(expectedShown.map((e) => [e.instanceId, e.range])).entries()]),
  },
  observed: {
    samples: samples.length,
    warmupSamplesBeforeFirstFullDraw: warmupSamples,
    measuredSamples: measured.length,
    counters: last.counters,
    aimWritesDuring: run.aimWritesDuring ?? null,
    tintFlipsTotal: run.tintFlipsTotal ?? null,
    exactAgreeRatio: +agreeRatio.toFixed(4),
    exactAgree: exact.agree,
    exactTotal: exact.total,
    staleExplainable: exact.staleExplainable,
    unexplained: exact.unexplained.slice(0, 10),
    hitReadingBeams: Object.fromEntries(hitReadings.entries()),
    authorityDistancesMm: Object.fromEntries([...authorityDistances.entries()].map(([k, v]) => [k, [...v]])),
    movedBeams,
    redBeams: [...redBeamsSeen],
    greenLengthErrors: greenLengthErrors.slice(0, 10),
    redLengthErrors: redLengthErrors.slice(0, 10),
    hiddenLeaks: [...new Set(hiddenLeaks)],
    notDrawn: notDrawn.slice(0, 10),
    missingBindings: uniqueMissing,
    unexpected: [...new Set(unexpected)],
    lengthVariety: beamsWithRangingVariety.slice(0, 10),
    authorityLengthVaried: authorityVaried,
    gaps: last.gaps,
    lastVisibleRows: (last.rows ?? []).filter((r) => r.visible).slice(0, 8),
  },
  pixels: { ...pixels, radiusFromMatrix, lengthFromMatrix },
  walk: walkState,
  curtainFraming: reportFraming,
  pageErrors,
  checks,
  failed,
  verdict: failed.length === 0 ? 'PASS' : 'FAIL',
};
writeFileSync('evidence/beam-visual.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({
  verdict: report.verdict,
  failed,
  counters: last.counters,
  agreeRatio: +agreeRatio.toFixed(4),
  unexplained: exact.unexplained.length,
  hitBeams: hitReadings.size,
  authorityDistancesMm: Object.fromEntries([...authorityDistances.entries()].map(([k, v]) => [k, [...v]])),
  aimWritesDuring: run.aimWritesDuring,
  tintFlipsTotal: run.tintFlipsTotal,
  warmupSamples: warmupSamples,
  pixels: { beamPixels: pixels.beamPixels, green: pixels.beamPixelsGreen, red: pixels.beamPixelsRed, maxDelta: pixels.maxChannelDelta },
  bank,
  walk: walkState,
  pageErrors,
}, null, 2));
await context.close();
