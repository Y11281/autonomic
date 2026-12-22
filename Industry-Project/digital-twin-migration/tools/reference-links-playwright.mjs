import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { 引擎 } = paths;
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const executablePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.DT_URL || 'http://127.0.0.1:5199/app/index.html?scene=demo';
const outDir = path.resolve('evidence/reference-observe-round4');
await mkdir(outDir, { recursive: true });
const context = await chromium.launchPersistentContext(path.resolve(process.env.DT_CDP_PROFILE || '.cdp-dt-playwright'), {
  executablePath,
  headless: true,
  viewport: { width: 1024, height: 640 },
  args: [...(process.env.DT_GPU === 'true' ? ['--use-angle=default', '--force-high-performance-gpu'] : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader']), '--disable-extensions', '--no-first-run'],
});
const page = context.pages()[0] ?? await context.newPage();
page.setDefaultTimeout(300000);
const logs = [];
page.on('pageerror', error => logs.push(error.message));
page.on('console', message => { if (message.type() === 'error') logs.push(message.text()); });
const targets = process.env.DT_TARGETS?.split(',').map(Number) ?? [2, 12, 21, 25, 30, 36, 58, 80, 92, 94, 110, 660];
const linkIds = ['pt_160', 'pt_145', 'pt_150', 'pt_151', 'pt_179', 'pt_192', 'pt_206', 'pt_208', 'pt_209', 'pt_216', 'pt_217', 'pt_2'];
let dumps = [];
if (process.env.DT_APPEND === 'true') {
  try { dumps = JSON.parse(await readFile(path.join(outDir, 'observe-round4.json'), 'utf8')).dumps ?? []; } catch {}
}
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240000 });
  console.log('DT_WAIT_HOOK');
  await page.waitForFunction(() => Boolean(window.__dt?.view), null, { timeout: 600000 });
  console.log('DT_HOOK_READY');
  await page.waitForFunction(() => window.__dt.view.entries.size > 200 && window.__dt.assetsBusy?.() === false, null, { timeout: 600000 });
  console.log('DT_ASSETS_READY');
  await page.evaluate(() => {
    const stop = document.querySelector('button[aria-label="Stop Simulation"]');
    if (stop) stop.click();
  });
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    const start = document.querySelector('button[aria-label="Start Simulation"]');
    if (start) start.click();
  });
  await page.waitForFunction(() => window.__dt.sim.joltInfo && window.__dt.view.lastFrameSimTime > 0.5, null, { timeout: 300000 });
  await page.evaluate(async () => {
    const sim = window.__dt.sim;
    sim.setPaused(true);
    await sim.stepBy({ steps: 0 });
  });
  await page.evaluate(() => {
    const sim = window.__dt.sim;
    window.__acc = { simTime: 0 };
    window.__prev = sim.onFrame;
    window.__accOnly = frame => {
      const acc = window.__acc;
      for (const key in frame) if (frame[key] !== undefined) acc[key] = frame[key];
      acc.simTime = frame.simTime;
    };
    window.__full = frame => { window.__accOnly(frame); window.__prev?.(frame); };
    sim.onFrame = window.__accOnly;
  });
  for (const target of targets) {
    let advance;
    for (let until = Math.min(60, target); ; until = Math.min(target, until + 60)) {
      console.log('DT_STEP_BEGIN', target, until);
      advance = await page.evaluate(async until => {
        const sim = window.__dt.sim;
        sim.setPaused(true);
        sim.onFrame = window.__accOnly;
        const done = await sim.stepBy({ until });
        return { sim: window.__acc.simTime, done: Boolean(done) };
      }, until);
      console.log('DT_STEP_END', target, until, advance?.sim);
      if (until >= target) break;
    }
    await page.evaluate(() => {
      const sim = window.__dt.sim;
      sim.onFrame = window.__full;
      sim.step();
    });
    await page.waitForTimeout(600);
    const state = await page.evaluate(linkIds => {
      const sim = window.__dt.sim;
      const acc = window.__acc;
      const watch = sim.plcState?.watch ?? {};
      const view = window.__dt.view;
      const vget = id => {
        const entry = view.entries.get(id);
        const object = entry?.visual?.object;
        if (!object) return null;
        view.ensureFreshPose(entry);
        object.updateWorldMatrix(true, false);
        const e = object.matrixWorld.elements;
        return [e[12], e[13], e[14]].map(value => Number(value.toFixed(3)));
      };
      const routing = {};
      for (const id of linkIds) {
        const entry = view.entries.get(id);
        const object = entry?.visual?.object;
        if (!object) continue;
        view.ensureFreshPose(entry);
        const applyJoints = object.userData.applyJoints;
        const routed = applyJoints ? view.routing.lastRoutedJoints.get(applyJoints) : null;
        routing[id] = {
          handPosed: view.routing.handPosed.has(id),
          poseRev: object.userData.poseRev ?? 0,
          bakedPoseRev: entry.bakedPoseRev ?? null,
          matrixAutoUpdate: object.matrixAutoUpdate,
          position: object.position.toArray(),
          rotation: object.rotation.toArray().slice(0, 3),
          matrixWorld: object.matrixWorld.elements.slice(),
          routedJoints: routed?.values ?? null,
        };
      }
      const phase = {};
      for (const key in watch) if (/Step$|Ready$|Done$|Muted$|Clear$|palletFull|layerDone|rowDone|shifting/.test(key)) phase[key] = watch[key];
      return {
        sim: Number((acc.simTime || 0).toFixed(3)),
        count: acc.count,
        phase,
        agv216: vget('pt_216'),
        agv217: vget('pt_217'),
        speeds: acc.conveyorSpeeds ? Object.entries(acc.conveyorSpeeds).filter(([, value]) => Math.abs(value) > 1e-6).map(([id, value]) => [id, Number(value.toFixed(2))]) : null,
        robotJoints: acc.joints?.pt_160 ?? null,
        basePoses: acc.basePoses ?? null,
        routing,
      };
    }, linkIds);
    const deviceLinks = [];
    for (const id of linkIds) {
      const links = await page.evaluate(id => {
        const view = window.__dt.view;
        const entry = view.entries.get(id);
        const object = entry?.visual?.object;
        const out = [];
        if (object) {
          view.ensureFreshPose(entry);
          object.traverse(node => {
            if (!node.userData?.linkName) return;
            let meshCount = 0;
            let visibleMeshCount = 0;
            node.traverse(child => { if (child.isMesh || child.isInstancedMesh) meshCount++; });
            node.traverseVisible(child => { if (child.isMesh || child.isInstancedMesh) visibleMeshCount++; });
            node.updateWorldMatrix(true, false);
            const e = node.matrixWorld.elements;
            const quaternion = node.getWorldQuaternion(node.quaternion.clone()).toArray().map(value => Number(value.toFixed(7)));
            out.push([id, node.userData.linkName, [e[12], e[13], e[14]].map(value => Number(value.toFixed(4))), meshCount > 0, { meshCount, visibleMeshCount, poolMobile: node.userData.poolMobile === true, poolHidden: node.userData.poolHidden === true, quaternion }]);
          });
        }
        return out;
      }, id);
      deviceLinks.push(...links);
    }
    const robotLinks = deviceLinks.filter(([id]) => id === 'pt_160').map(([, name, position]) => [name, position]);
    dumps = dumps.filter(dump => dump.target !== target);
    dumps.push({ label: `t${target}`, target, advance, state, robotLinks, deviceLinks });
    await writeFile(path.join(outDir, 'observe-round4.json'), JSON.stringify({ url, dumps, logs }, null, 2), 'utf8');
    console.log('DT_MILESTONE', target, state.sim, 'links', deviceLinks.length);
  }
  await writeFile(path.join(outDir, 'observe-round4.json'), JSON.stringify({ url, dumps, logs }, null, 2), 'utf8');
  console.log('DT_LINKS_COMPLETE', dumps.length, 'logs', logs.length);
} finally {
  await context.close();
}
