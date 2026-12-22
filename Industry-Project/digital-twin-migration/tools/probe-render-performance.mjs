import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const context = await chromium.launchPersistentContext(path.resolve('.cdp-render-performance'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
page.setDefaultTimeout(180000);
const logs = [];
page.on('pageerror', error => logs.push(error.message));
try {
  await page.goto(process.env.TWIN_URL || 'http://127.0.0.1:4174', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.twin?.model && window.twin?.dashboard?.getLastFrame?.()?.raw);
  const inventory = await page.evaluate(() => {
    const materials = new Set();
    const textures = new Set();
    let meshes = 0;
    window.twin.model.traverseVisible(node => {
      if (!node.isMesh) return;
      meshes++;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      }
    });
    const gl = window.twin.renderer.getContext();
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return { meshes, materials: materials.size, textures: textures.size, renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null };
  });
  const scenarios = [];
  async function measure(name, setup) {
    await page.evaluate(setup);
    const result = await page.evaluate(async name => {
      const intervals = [];
      const renderCosts = [];
      let previous = performance.now();
      await new Promise(resolve => {
        const frame = now => {
          intervals.push(now - previous);
          previous = now;
          const start = performance.now();
          window.twin.renderer.render(window.twin.scene, window.twin.camera);
          renderCosts.push(performance.now() - start);
          if (intervals.length >= 20) resolve();
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      const stable = intervals.slice(5).sort((a, b) => a - b);
      const costs = renderCosts.slice(5).sort((a, b) => a - b);
      return { name, medianFps: 1000 / stable[Math.floor(stable.length * 0.5)], p99FrameMs: stable[stable.length - 1], medianRenderCpuMs: costs[Math.floor(costs.length * 0.5)], calls: window.twin.renderer.info.render.calls, triangles: window.twin.renderer.info.render.triangles };
    }, name);
    scenarios.push(result);
    console.log(JSON.stringify(result));
  }
  await measure('half-resolution', () => window.twin.renderer.setPixelRatio(0.5));
  await measure('simple-material-lighting', () => {
    window.twin.renderer.setPixelRatio(1);
    window.twin.scene.environment = null;
    const done = new Set();
    window.twin.scene.traverse(node => {
      if (!node.isMesh) return;
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        if (done.has(material)) continue;
        done.add(material);
        material.normalMap = null;
        material.roughnessMap = null;
        material.metalnessMap = null;
        material.emissiveMap = null;
        material.envMap = null;
        material.needsUpdate = true;
      }
    });
  });
  await measure('cargo-only', () => { window.twin.model.visible = false; });
  await writeFile('evidence/render-performance-probe.json', JSON.stringify({ inventory, scenarios, logs }, null, 2) + '\n');
} finally {
  await context.close();
}
