import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4175';
const context = await chromium.launchPersistentContext(path.resolve('.cdp-cargo-region'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1366, height: 768 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
page.setDefaultTimeout(120000);
const logs = [];
page.on('pageerror', error => logs.push(error.message));
page.on('console', message => { if (message.type() === 'error') logs.push(message.text()); });
const batch = async commands => (await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands }) })).json();
const raw = async () => (await (await fetch(`${base}/api/frame`)).json()).raw;
const positionOf = (frame, id) => {
  const index = frame.ids.indexOf(id);
  return index < 0 ? null : frame.positions.slice(index * 3, index * 3 + 3);
};
try {
  await batch([{ kind: 'reset' }]);
  for (let i = 0; i < 100; i++) {
    const health = await (await fetch(`${base}/api/health`)).json();
    if (!health.resetting) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.twin?.model && window.twin?.dashboard?.getLastFrame?.()?.raw);
  await page.evaluate(() => {
    const twin = window.twin;
    twin.camera.position.set(8.5, 4.2, 3.2);
    twin.controls.target.set(3.9, 1.5, -2.0);
    twin.controls.update();
    twin.render();
  });
  await page.waitForTimeout(300);
  const before = await raw();
  await page.screenshot({ path: 'evidence/cargo-region-initial.png', fullPage: true });
  await batch([{ kind: 'resume' }, { kind: 'step', seconds: 25 }, { kind: 'pause' }]);
  await page.waitForFunction(() => window.twin.dashboard.getLastFrame().raw.simTime >= 25);
  await page.evaluate(() => window.twin.render());
  await page.waitForTimeout(300);
  const after = await raw();
  await page.screenshot({ path: 'evidence/cargo-region-after-25s.png', fullPage: true });
  const duplicates = await page.evaluate(() => {
    let roots = 0, visible = 0;
    window.twin.model.traverse(node => {
      if (!node.userData.dynamicCargo) return;
      roots++;
      if (node.visible) visible++;
    });
    return { roots, visible, liveCargo: window.twin.cargo.summary() };
  });
  const report = {
    ok: duplicates.roots === 243 && duplicates.visible === 0 && before.count === 1053 && after.count >= before.count && positionOf(after, 140) && positionOf(before, 140) && Math.abs(positionOf(after, 140)[2] - positionOf(before, 140)[2]) > 0.1,
    initialCargoCount: before.count,
    after25CargoCount: after.count,
    initialPallet: positionOf(before, 140),
    after25Pallet: positionOf(after, 140),
    duplicates,
    logs,
  };
  await writeFile('evidence/cargo-region-verification.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok && logs.length === 0 ? 0 : 1;
} finally {
  await context.close();
}
