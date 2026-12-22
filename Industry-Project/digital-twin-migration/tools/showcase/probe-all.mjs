// 场景锚点普查：列出可驱动设备、实例与关节世界坐标，写 JSON 供分镜机位使用。
import { createRequire } from 'node:module';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || '.box-agent-scratch/showcase/anchors.json';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto(BASE + '/?view=overview', { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => !!window.twin && !!window.twin.model, null, { timeout: 120000 });
await sleep(2500);

const dump = await page.evaluate(() => {
  const twin = window.twin;
  const sceneBox = (() => {
    const box = { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] };
    const v = new window.twin.camera.position.constructor();
    return { note: 'skip' };
  })();
  const devices = (twin.drive?.devices || []).map((d) => ({
    key: d.key,
    name: d.name,
    joints: (d.joints || []).map((j) => j.name),
    instances: d.inScene?.instanceIds || d.inScene?.instances || null,
  }));
  const anchorIds = ['pt_160', 'pt_162', 'pt_151', 'pt_152', 'pt_1', 'pt_2', 'pt_145', 'pt_150', 'pt_208', 'pt_209', 'pt_216', 'pt_215', 'pt_217'];
  const probes = {};
  for (const id of anchorIds) {
    probes[id] = {};
    const links = ['tool', 'basePivot', 'deck', 'arm', 'body', 'lift', 'j1', 'chainBank'];
    for (const link of links) {
      try {
        const r = twin.jointProbe(id, link);
        probes[id][link] = r?.worldPosition ? { pos: r.worldPosition, instance: r.instanceWorldPosition, path: r.linkResolution?.path } : { error: r?.error || 'no-node' };
      } catch (e) { probes[id][link] = { error: 'ERR ' + String(e).slice(0, 60) }; }
    }
  }
  return { devices, probes, manifestKeys: Object.keys(twin.manifest || {}).slice(0, 20) };
});

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(dump, null, 1), 'utf8');
console.log('devices=' + dump.devices.length + ' → ' + OUT);
for (const d of dump.devices) console.log('  ' + d.key + ' joints=' + d.joints.join(',') + (d.instances ? ' instances=' + JSON.stringify(d.instances).slice(0, 60) : ''));
await browser.close();
process.exit(0);
