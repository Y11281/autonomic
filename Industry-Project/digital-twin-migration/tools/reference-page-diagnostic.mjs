import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { 引擎 } = paths;
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const context = await chromium.launchPersistentContext(path.resolve('.cdp-dt-diagnostic'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1024, height: 640 },
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-extensions'],
});
const page = context.pages()[0] ?? await context.newPage();
const logs = [];
page.on('pageerror', error => logs.push({ type: 'pageerror', text: error.message }));
page.on('console', message => { if (['error', 'warning'].includes(message.type())) logs.push({ type: message.type(), text: message.text() }); });
page.on('requestfailed', request => logs.push({ type: 'requestfailed', url: request.url(), error: request.failure()?.errorText }));
page.on('response', response => { if (response.status() >= 400) logs.push({ type: 'http', status: response.status(), url: response.url() }); });
try {
  const response = await page.goto('http://127.0.0.1:60389/app/?scene=demo&hook', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(30000);
  const state = await page.evaluate(() => {
    const h = window.__dt;
    return {
      readyState: document.readyState,
      http: location.href,
      hasHook: Boolean(h),
      hookKeys: h ? Object.keys(h) : [],
      entries: h?.view?.entries?.size ?? null,
      assetsBusy: h?.assetsBusy?.() ?? null,
      sceneParts: h?.store?.getState()?.scene?.parts?.length ?? null,
      lastFrameSimTime: h?.view?.lastFrameSimTime ?? null,
      joltInfo: h?.sim?.joltInfo ?? null,
      running: h?.sim?.running ?? null,
      body: document.body.innerText.slice(0, 3000),
    };
  });
  console.log(JSON.stringify({ status: response?.status(), state, logs }, null, 2));
  const controls = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label]')).map(button => button.getAttribute('aria-label')).filter(Boolean));
  await page.evaluate(() => document.querySelector('button[aria-label="Stop Simulation"]')?.click());
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    document.querySelector('button[aria-label="Start Simulation"]')?.click();
    window.__dt?.sim?.setPaused(true);
  });
  const after = [];
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(15000);
    after.push(await page.evaluate(() => ({
      running: window.__dt?.sim?.running ?? null,
      paused: window.__dt?.store?.getState()?.paused ?? null,
      joltInfo: window.__dt?.sim?.joltInfo ?? null,
      lastFrameSimTime: window.__dt?.view?.lastFrameSimTime ?? null,
      entries: window.__dt?.view?.entries?.size ?? null,
      assetsBusy: window.__dt?.assetsBusy?.() ?? null,
    })));
  }
  console.log(JSON.stringify({ controls, after, logs }, null, 2));
} finally {
  await context.close();
}
