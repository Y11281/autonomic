// 界面适配探针（非验收门，UI 改版专用）：逐视图逐尺寸扫描
//   1) 被裁切的文本（纵向 scrollHeight > clientHeight，横向 nowrap 被 overflow:hidden 切成半个词）——字号上到 12px 阶梯后最容易在这里翻车；
//   2) 横向溢出（390px 检查项）；
//   3) 实际渲染字号是否全部落在 Tailwind 阶梯上；
//   4) 本地字体是否真的生效（离线交付不挂 CDN）。
// 用法：先起 viewer/serve.mjs，再 node tools/ui-fit-probe.mjs。单页面串行，用完即关。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const VIEWS = (process.env.UI_FIT_VIEWS || 'overview,walk,control,datawall').split(',');
const SIZES = (process.env.UI_FIT_SIZES || '1920x1080,1280x720,390x844').split(',')
  .map(spec => spec.split('x').map(Number));
const SCALE = new Set([12, 14, 16, 18, 20, 24, 30, 36, 48, 60, 72, 96, 128]);

const context = await chromium.launchPersistentContext(path.resolve('.cdp-ui-fit'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default'],
});

async function probe(view, width, height, shotBase) {
  const page = context.pages()[0] ?? await context.newPage();
  await page.setViewportSize({ width, height });
  // 数据舱的折叠态与高度写在 localStorage 里，上一轮的展开状态会污染这一轮的测量：每次先清掉再进视图。
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.evaluate(() => localStorage.clear()).catch(() => {});
  await page.goto(`${base}/?view=${view}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 60000 });
  // 视图挂载信号：顶栏时钟走字 + 该视图的根容器已生成内容。
  await page.waitForFunction((name) => {
    const roots = { overview: '#resource-list', walk: '#walk-hud', control: '#control-root', datawall: '#datawall-root' };
    const root = document.querySelector(roots[name] ?? '#app');
    return Boolean(root && (root.children.length > 0 || root.textContent.trim().length > 0));
  }, view, { timeout: 120000 }).catch(() => {});
  await page.waitForTimeout(2500);
  if (process.env.UI_FIT_OPEN) {
    // 默认态只量得到收起的面板：先选中一台设备把详情抽屉拉出来，再展开数据舱，两层同时在场才算被检查过。
    await page.click('#resource-list button.resource').catch(() => {});
    await page.waitForTimeout(1200);
    await page.click('#sheet-toggle').catch(() => {});
    await page.waitForTimeout(900);
  }
  const report = await page.evaluate(async (names) => {
    // 字体是懒加载的：先显式请求一次，再判断是否真的可用（否则离线交付缺字只会静默回退）。
    await Promise.all([document.fonts.load('600 12px Geist'), document.fonts.load('500 12px "Geist Mono"')]);
    const clipped = [];
    const clippedX = [];
    const sizes = new Set();
    const sel = names.join(',');
    for (const node of document.querySelectorAll(sel)) {
      // 未渲染的节点（display:none 子树、收起的面板与抽屉）不参与判定：offsetParent 之外再用 getClientRects 兜一层。
      if (node.closest('[hidden]') || !node.getClientRects().length || node.offsetParent === null && getComputedStyle(node).position !== 'fixed') continue;
      const style = getComputedStyle(node);
      if (node.textContent.trim()) sizes.add(Math.round(parseFloat(style.fontSize)));
      const overflowY = style.overflowY === 'hidden' || style.overflowY === 'clip';
      const overflowX = style.overflowX === 'hidden' || style.overflowX === 'clip';
      if (!node.textContent.trim()) continue;
      const box = node.getBoundingClientRect();
      let maxBottom = 0;
      let maxRight = 0;
      let flow = 0;
      for (const child of node.children) {
        const cs = getComputedStyle(child);
        // 出画的图层（收起的面板、抽屉、数据舱）与绝对定位的浮层不算内容，它们只是被 transform 移走了。
        if (cs.transform !== 'none' || cs.position === 'absolute' || cs.position === 'fixed') continue;
        if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
        flow++;
        const r = child.getBoundingClientRect();
        const bottom = r.bottom - box.top + node.scrollTop;
        if (bottom > maxBottom) maxBottom = bottom;
        const right = r.right - box.left + node.scrollLeft;
        if (right > maxRight) maxRight = right;
      }
      if (overflowY && flow > 0 && maxBottom > node.clientHeight + 2) {
        clipped.push({ text: node.textContent.trim().slice(0, 48), needH: Math.round(maxBottom), clientH: node.clientHeight, cls: node.className || node.id });
      }
      // 横向裁字：nowrap 文本被 overflow:hidden/clip 切掉，肉眼看到的是半个词；叶子节点看 scrollWidth，容器看未出画子元素的最右沿。
      if (overflowX) {
        const needW = flow > 0 ? Math.round(maxRight) : node.scrollWidth;
        if (needW > node.clientWidth + 1) {
          clippedX.push({ text: node.textContent.trim().slice(0, 48), needW, clientW: node.clientWidth, cls: node.className || node.id });
        }
      }
    }
    return {
      clipped: clipped.slice(0, 12),
      clippedCount: clipped.length,
      clippedX: clippedX.slice(0, 12),
      clippedXCount: clippedX.length,
      fontSizes: [...sizes].sort((a, b) => a - b),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      geist: document.fonts.check('600 12px Geist'),
      geistMono: document.fonts.check('500 12px "Geist Mono"'),
    };
  }, ['div', 'span', 'p', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'strong', 'small', 'button', 'label', 'output', 'time', 'dd', 'dt', 'a', 'section', 'article', 'ol', 'ul']);
  if (shotBase) {
    await page.screenshot({ path: `${shotBase}.png` });
    // 手机驾驶舱是纵向滚动的：只拍首屏会漏掉 KPI 条与控制台的排布，补一张滚到底的。
    await page.evaluate(() => {
      const el = document.querySelector('#view-overview') ?? document.scrollingElement;
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shotBase}-bottom.png` });
  }
  return report;
}

const results = [];
if (process.env.UI_FIT_SHOT) await mkdir('evidence/ui-fit', { recursive: true });
for (const view of VIEWS) {
  for (const [width, height] of SIZES) {
    const shotBase = process.env.UI_FIT_SHOT ? `evidence/ui-fit/${view}-${width}x${height}` : null;
    const report = await probe(view, width, height, shotBase);
    const offScale = report.fontSizes.filter(size => !SCALE.has(size));
    results.push({ view, size: `${width}x${height}`, ...report, offScale });
    console.log(`${view} ${width}x${height} clipped=${report.clippedCount} clippedX=${report.clippedXCount} offScale=[${offScale}] overflowX=${report.horizontalOverflow} geist=${report.geist}/${report.geistMono}`);
    for (const item of report.clipped) console.log(`   · ${item.cls} 可用${item.clientH} 需要${item.needH} “${item.text}”`);
    for (const item of report.clippedX) console.log(`   × ${item.cls} 可用${item.clientW} 需要${item.needW} “${item.text}”`);
  }
  const page = context.pages()[0];
  if (page) await page.close();
}
await context.close();

await mkdir('evidence', { recursive: true });
await writeFile('evidence/ui-fit.json', JSON.stringify(results, null, 2) + '\n');
const bad = results.filter(r => r.clippedCount > 0 || r.clippedXCount > 0 || r.offScale.length > 0 || (r.size.startsWith('390') && r.horizontalOverflow) || !r.geist);
console.log(`UI_FIT_SUMMARY ${bad.length === 0 ? 'true' : 'false'} (${results.length} 组，问题 ${bad.length} 组)`);
