// 展示片逐帧采集：暂停态 + step 定 tick + SSE 等位姿包 + 落画断言 + 截图。
// 用法（在 digital-twin-migration 目录下）：
//   node tools/showcase/capture.mjs --from 1439 --frames 180 --step 2 --out .box-agent-scratch/showcase/frames/s01 --shot s01 [--port 4175] [--no-hide-ui] [--software]
// 约定：--from 是起始 tick（帧 i 落在 tick from + i*step），1440 tick = 24 s。
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const FROM = Number(arg('from', 1439));
const FRAMES = Number(arg('frames', 180));
const STEP = Number(arg('step', 2));
const OUT = String(arg('out', '.box-agent-scratch/showcase/frames/s01'));
const SHOT = String(arg('shot', 's01'));
const PORT = Number(arg('port', 4175));
const HIDE_UI = arg('hide-ui', true) !== false;
const SOFTWARE = arg('software', false) === true;
const SELECT = arg('select', null);
const FOCUS = arg('focus', false) === true;
const SCALE = Number(arg('scale', 0) || 0);
const CAM = arg('camera', null);
const TARGET = arg('target', null);
const CAMY = arg('cam-y', null);
const FOLLOW = arg('follow', null);
const ANCHOR = arg('anchor', null);
const ANCHOR_OFF = arg('anchor-off', null);
const ANCHOR_TARGET = arg('anchor-target', null);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

function vec3(text) {
  const v = String(text).split(',').map(Number);
  if (v.length !== 3 || v.some((n) => !Number.isFinite(n))) throw new Error('向量格式应为 x,y,z：' + text);
  return v;
}
let FOLLOW_INFO = null;

async function setCamera(pos, target) {
  await page.evaluate(([p, t]) => {
    window.twin.camera.position.set(p[0], p[1], p[2]);
    window.twin.controls.target.set(t[0], t[1], t[2]);
    window.twin.controls.update();
    window.twin.render();
  }, [pos, target]);
}

async function setupCamera() {
  if (ANCHOR) {
    const [anchorId, anchorLink] = String(ANCHOR).split(':');
    const pos = await page.evaluate(([id, link]) => {
      try { return window.twin.jointProbe(id, link).worldPosition; } catch { return null; }
    }, [anchorId, anchorLink]);
    if (!Array.isArray(pos)) throw new Error('锚点无效：' + ANCHOR);
    const off = vec3(ANCHOR_OFF || '0,2,3');
    const tgt = vec3(ANCHOR_TARGET || '0,0,0');
    await setCamera([pos[0] + off[0], pos[1] + off[1], pos[2] + off[2]], [pos[0] + tgt[0], pos[1] + tgt[1], pos[2] + tgt[2]]);
    console.log('锚点机位 ' + ANCHOR + ' @ ' + pos.map((v) => v.toFixed(2)).join(',') + ' off=' + ANCHOR_OFF);
    return;
  }
  if (SELECT) {
    await page.evaluate((id) => {
      const b = document.querySelector('#resource-list button[data-key="' + id + '"]');
      if (b) b.click();
    }, SELECT);
    await sleep(1200);
  }
  if (FOCUS) {
    await page.evaluate(() => {
      const f = document.getElementById('focus');
      if (f && !f.disabled) f.click();
    });
    await sleep(900);
  }
  if (CAM && TARGET) {
    await setCamera(vec3(CAM), vec3(TARGET));
    return;
  }
  if (SCALE > 0) {
    const cam = await page.evaluate(() => ({
      pos: window.twin.camera.position.toArray(),
      target: window.twin.controls.target.toArray(),
    }));
    const pos = cam.target.map((t, i) => t + (cam.pos[i] - t) * SCALE);
    if (CAMY !== null) pos[1] = Number(CAMY);
    const target = CAMY !== null ? [cam.target[0], Math.max(cam.target[1], Number(CAMY)), cam.target[2]] : cam.target;
    await setCamera(pos, target);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = (label) => { const s = Date.now(); return () => ((Date.now() - s) / 1000).toFixed(2) + 's ' + label; };

async function postCommand(body) {
  const res = await fetch(BASE + '/api/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!json.ok) throw new Error('command ' + JSON.stringify(body) + ' → ' + JSON.stringify(json));
  return json;
}
async function health() {
  const res = await fetch(BASE + '/api/health');
  return res.json();
}
async function waitHealth(pred, label, timeoutMs = 60000) {
  const s = Date.now();
  let last = null;
  while (Date.now() - s < timeoutMs) {
    last = await health();
    if (pred(last)) return last;
    await sleep(100);
  }
  throw new Error('等待超时：' + label + '；最后 health = ' + JSON.stringify(last));
}

// SSE：跟踪最新位姿包 tick，并支持等待某个 tick。
let lastPoseTick = -1;
const poseWaiters = [];
async function startSse() {
  const res = await fetch(BASE + '/api/stream', { headers: { accept: 'text/event-stream' } });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let event = 'message';
          const dataLines = [];
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (event === 'pose' && dataLines.length) {
            try {
              const pose = JSON.parse(dataLines.join('\n'));
              if (typeof pose.tick === 'number') {
                lastPoseTick = Math.max(lastPoseTick, pose.tick);
                while (poseWaiters.length && poseWaiters[0].tick <= lastPoseTick) {
                  const w = poseWaiters.shift();
                  w.resolve(pose);
                }
              }
            } catch { /* 忽略坏包 */ }
          }
        }
      }
    } catch { /* 流结束 */ }
  })();
  return res;
}
function waitPose(tick, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (lastPoseTick >= tick) return resolve({ tick: lastPoseTick, late: true });
    const w = { tick, resolve };
    poseWaiters.push(w);
    // 保序
    poseWaiters.sort((a, b) => a.tick - b.tick);
    setTimeout(() => {
      const i = poseWaiters.indexOf(w);
      if (i >= 0) poseWaiters.splice(i, 1);
      reject(new Error('等待位姿包超时 tick=' + tick + ' 当前=' + lastPoseTick));
    }, timeoutMs);
  });
}

const mainTimer = Date.now();
console.log('== capture ' + SHOT + ' from=' + FROM + ' frames=' + FRAMES + ' step=' + STEP + ' port=' + PORT + (SOFTWARE ? ' software' : ' gpu') + ' ==');

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: SOFTWARE
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
    : ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 160)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 160)); });

const nav = t0('navigate');
await page.goto(BASE + '/?view=overview', { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => !!window.twin && !!window.twin.model, null, { timeout: 120000 });
await sleep(3000);
console.log(nav());

const renderer = await page.evaluate(() => {
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl2') || c.getContext('webgl');
  if (!gl) return 'NO_WEBGL';
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
});
console.log('WebGL renderer: ' + renderer);

await startSse();
await sleep(300);
await postCommand({ kind: 'pause' });
await postCommand({ kind: 'reset' });
await waitHealth((h) => !h.resetting && h.tick === 0 && h.clock === 0, 'reset 关闸');
await sleep(600);
if (HIDE_UI) {
  await page.keyboard.press('f');
  await sleep(400);
  await page.evaluate(() => {
    // 只改内存 DOM：顶栏、工具条、底部提示、页脚、消息条、热点浮层、详情栏都不入画
    const hide = ['#appbar', '#hud-strip', '#selection', '#message', '#hotspot-tip', '.viewport-tools', '.viewport-bottom', 'footer', '#analytics'];
    for (const sel of hide) {
      for (const el of document.querySelectorAll(sel)) el.style.display = 'none';
    }
  });
  await sleep(300);
}
// 机位在遮 UI 之后设置（选中/定位依赖已隐藏的面板，但 DOM 点击不受 display:none 影响）
await setupCamera();
if (FOLLOW) {
  const follow = String(FOLLOW).split(':');
  const [followInstance, followLink, offsetText, targetText] = follow;
  FOLLOW_INFO = { instance: followInstance, link: followLink, offset: vec3(offsetText), target: vec3(targetText || '0,0,0') };
  console.log('跟随机位：' + followInstance + '/' + followLink + ' offset ' + offsetText);
}
// 单次 step 上限 3600 步（60 s），长跳转必须拆批
async function stepTo(targetTick) {
  let cur = (await health()).tick;
  while (cur < targetTick) {
    const n = Math.min(3600, targetTick - cur);
    await postCommand({ kind: 'step', seconds: n / 60 });
    await waitPose(cur + n, 60000);
    cur += n;
  }
}

const toStart = t0('step→' + FROM);
await stepTo(FROM);
await sleep(250);
console.log(toStart());

await mkdir(OUT, { recursive: true });
const shotTimes = [];
const stepTimes = [];
let probe0 = null, probeLast = null;
for (let i = 1; i <= FRAMES; i++) {
  const tick = FROM + i * STEP;  const st = Date.now();
  await postCommand({ kind: 'step', seconds: STEP / 60 });
  await waitPose(tick);
  // 落画：位姿包到后等播放器把这一包应用完（lagS ≤ 133 ms，留余量）
  await sleep(200);
  stepTimes.push(Date.now() - st);
  if (FOLLOW_INFO) {
    const probe = await page.evaluate(([id, link]) => {
      try { return window.twin.jointProbe(id, link); } catch (e) { return { error: String(e) }; }
    }, [FOLLOW_INFO.instance, FOLLOW_INFO.link]);
    const p = probe && probe.worldPosition;
    if (Array.isArray(p)) {
      const cam = [p[0] + FOLLOW_INFO.offset[0], p[1] + FOLLOW_INFO.offset[1], p[2] + FOLLOW_INFO.offset[2]];
      const tgt = [p[0] + FOLLOW_INFO.target[0], p[1] + FOLLOW_INFO.target[1], p[2] + FOLLOW_INFO.target[2]];
      await setCamera(cam, tgt);
      if (i === 1) probe0 = probe;
      probeLast = probe;
    } else {
      console.log('跟随探针无效：' + JSON.stringify(probe));
    }
  }
  const ss = Date.now();
  await page.evaluate(() => window.twin.render && window.twin.render());
  await page.screenshot({ path: path.join(OUT, 'f' + String(i).padStart(4, '0') + '.png') });
  shotTimes.push(Date.now() - ss);
  if (i % 20 === 0 || i === 1 || i === FRAMES) {
    const probe = await page.evaluate(() => {
      try { return window.twin.jointProbe('pt_160', 'tool'); } catch (e) { return { error: String(e) }; }
    });
    if (i === 1) probe0 = probe;
    probeLast = probe;
    const p = probe && probe.worldPosition;
    console.log('frame ' + i + '/' + FRAMES + ' tick=' + tick + ' probe=' + (Array.isArray(p) ? p.map((v) => Number(v).toFixed(3)).join(',') : 'n/a'));
  }
}
console.log('截图均值 ' + (shotTimes.reduce((a, b) => a + b, 0) / shotTimes.length).toFixed(0) + ' ms；单帧循环均值 ' + (stepTimes.reduce((a, b) => a + b, 0) / stepTimes.length).toFixed(0) + ' ms（' + shotTimes.length + ' 帧）');
if (probe0 && probeLast) {
  const a = probe0.worldPosition, b = probeLast.worldPosition;
  if (Array.isArray(a) && Array.isArray(b)) {
    console.log('探针位移 ' + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]).toFixed(4) + ' m（首帧→末帧）');
  }
}

// 确定性：再复位一次，回到与首帧相同的 tick，取同一探针，应与首帧一致
await postCommand({ kind: 'reset' });
await waitHealth((h) => !h.resetting && h.tick === 0 && h.clock === 0, '二次 reset 关闸');
await sleep(600);
await stepTo(FROM + STEP);
await sleep(250);
const probeAgain = await page.evaluate(() => {
  try { return window.twin.jointProbe('pt_160', 'tool'); } catch (e) { return { error: String(e) }; }
});
const again = probeAgain && probeAgain.worldPosition;
console.log('二次复位探针 ' + (Array.isArray(again) ? again.map((v) => Number(v).toFixed(3)).join(',') : 'n/a'));
if (Array.isArray(again) && probe0 && Array.isArray(probe0.worldPosition)) {
  const a = probe0.worldPosition;
  const d = Math.hypot(a[0] - again[0], a[1] - again[1], a[2] - again[2]);
  console.log('确定性：同一 tick 两次复位探针差 ' + d.toFixed(6) + ' m');
}

console.log('错误计数 ' + errs.length + (errs.length ? '：' + JSON.stringify(errs.slice(0, 5)) : ''));
console.log('总耗时 ' + ((Date.now() - mainTimer) / 1000).toFixed(1) + ' s');
await browser.close();
// SSE 的 fetch 仍挂在事件循环上；采集结束就退出，别让进程空转
process.exit(0);
