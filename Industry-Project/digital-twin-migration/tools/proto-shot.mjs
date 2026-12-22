// 单文件静态原型截图校验（无 WebGL，轻量单客户端，用完即关）。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const file = pathToFileURL(path.resolve('docs/design/overview-pipeline-first.html')).href;
const ctx = await chromium.launchPersistentContext(path.resolve('.cdp-proto-shot'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, viewport: { width: 1600, height: 900 },
  args: ['--disable-extensions', '--no-first-run'],
});
const page = ctx.pages()[0] ?? await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push(e.message));
await page.goto(file, { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: 'evidence/proto-default.png' });
await page.click('#sheet-toggle'); await page.waitForTimeout(700);
await page.screenshot({ path: 'evidence/proto-sheet.png' });
await page.keyboard.press('Escape'); await page.waitForTimeout(500);
await page.click('.hotspot'); await page.waitForTimeout(700);
await page.screenshot({ path: 'evidence/proto-drawer.png' });
console.log('pageerrors:', JSON.stringify(errs));
await ctx.close();
