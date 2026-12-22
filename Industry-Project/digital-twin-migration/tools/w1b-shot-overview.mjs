// W1b 视觉记录：推进到 clock 58（与 W1c A/B 同钟），截 overview 默认/折叠/大屏+折叠 三态。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
// 先把暂停世界推到 58 s（忠实驱动，非伪造）。
const adv = await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ commands: [{ kind: 'step', seconds: 58 }] }) });
const advJson = await adv.json().catch(() => ({}));
console.log('advance ->', adv.status, JSON.stringify(advJson).slice(0, 120));
const context = await chromium.launchPersistentContext(path.resolve('.cdp-w1b-shot'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => {
  const t = window.twin; if (!t?.model || !t.dashboard?.getLastFrame?.()?.raw) return false;
  let m = 0; t.model.traverseVisible(n => { if (n.isMesh) m++; }); return m > 100 && t.dashboard.getLastFrame().raw.simTime >= 57.9;
}, null, { timeout: 120000 });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => { const t = window.twin; let m = 0; t?.model?.traverseVisible(n => { if (n.isMesh) m++; }); return m > 100; }, null, { timeout: 120000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: 'evidence/w1b-after-overview-default.png' });
await page.click('#analytics-collapse'); await page.waitForTimeout(500);
await page.screenshot({ path: 'evidence/w1b-after-overview-collapsed.png' });
await page.click('#screen-mode'); await page.waitForTimeout(500);
await page.screenshot({ path: 'evidence/w1b-after-overview-screen-collapsed.png' });
const clock = await page.evaluate(() => window.twin?.dashboard?.getLastFrame?.()?.clock ?? null);
console.log('captured overview at clock', clock);
await context.close();
