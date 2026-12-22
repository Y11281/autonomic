import { build } from 'vite';
import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const migration = path.resolve(root, '..');
const codeOnly = process.argv.includes('--code-only');
let manifest;
if (!codeOnly) {
  try {
    manifest = JSON.parse(await readFile(path.join(migration, 'data/manifest.json'), 'utf8'));
    if (manifest.units !== 'metre' || manifest.upAxis !== 'Y' || !Array.isArray(manifest.models) || !Array.isArray(manifest.instances)) {
      throw new Error('manifest schema 不符合 metre / Y 迁移约定');
    }
    const contractPath = path.join(migration, 'contracts/device-drive-contract.json');
    const contract = JSON.parse(await readFile(contractPath, 'utf8'));
    if (contract.schema !== 'digital-twin/device-drive-contract@1') {
      throw new Error('驱动契约 schema 不符合 digital-twin/device-drive-contract@1');
    }
    if (!Array.isArray(contract.devices) || contract.devices.length !== contract.deviceCount) {
      throw new Error('驱动契约 devices 条数与 deviceCount 不一致');
    }
    const files = [manifest.factory?.file, ...manifest.models.filter(m => m.status === 'exported').map(m => m.file)];
    for (const file of files) {
      if (typeof file !== 'string' || !file.startsWith('models/') || file.includes('\\') || file.split('/').includes('..')) {
        throw new Error(`非法模型相对路径: ${file}`);
      }
      const info = await stat(path.join(migration, file));
      if (!info.isFile() || info.size === 0) throw new Error(`模型为空: ${file}`);
    }
  } catch (error) {
    console.error('正式构建需要真实迁移资产。等待 ../models 与 ../data/manifest.json 完成后重试。\n', error);
    process.exit(1);
  }
}
await build({
  root,
  configFile: false,
  base: './',
  publicDir: false,
  build: { outDir: path.join(root, 'dist'), emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 1500 },
});
if (!codeOnly) {
  // 写入构建戳：取证脚本据此证明"页面加载的是这一次构建"，避免并发构建留下旧包验收新代码的伪证据。
  const builtAt = new Date().toISOString();
  const htmlPath = path.join(root, 'dist/index.html');
  const html = await readFile(htmlPath, 'utf8');
  await (await import('node:fs/promises')).writeFile(htmlPath, html.replace('</head>', `  <meta name="dt-build" content="${builtAt}" />\n</head>`), 'utf8');
  console.log(`构建戳 dt-build=${builtAt}`);
  await cp(path.join(migration, 'models'), path.join(root, 'dist/models'), { recursive: true });
  await mkdir(path.join(root, 'dist/data'), { recursive: true });
  await cp(path.join(migration, 'data/manifest.json'), path.join(root, 'dist/data/manifest.json'));
  await mkdir(path.join(root, 'dist/contracts'), { recursive: true });
  await cp(path.join(migration, 'contracts/device-drive-contract.json'), path.join(root, 'dist/contracts/device-drive-contract.json'));
  await cp(path.join(migration, 'contracts/plc-tag-inventory.json'), path.join(root, 'dist/contracts/plc-tag-inventory.json'));
  await mkdir(path.join(root, 'dist/source'), { recursive: true });
  await cp(path.join(migration, 'source/poses.json'), path.join(root, 'dist/source/poses.json'));
  // 权威 FK 需要 catalog（rest 位姿 / link 树 / offsetParams）——缺它渲染层无法驱动设备。
  await cp(path.join(migration, 'source/catalog.json'), path.join(root, 'dist/source/catalog.json'));
  // 贴图：publicDir 关闭，public/textures 必须显式拷进 dist，否则货物/滚筒/推板会退化为纯白无贴图材质。
  await cp(path.join(root, 'public/textures'), path.join(root, 'dist/textures'), { recursive: true });
  // 字体：界面拉丁字形本地化（离线交付不挂 CDN），缺它则回退到系统 sans。
  await cp(path.join(root, 'public/fonts'), path.join(root, 'dist/fonts'), { recursive: true });
  console.log(`已打包真实场景及 ${manifest.models.length} 条目录记录；dist 可独立 HTTP 部署。`);
} else {
  console.warn('仅代码验证：dist 不含模型或 manifest，不是最终交付包。请在资产完成后运行 npm run build。');
}
await import('./build-runtime.mjs');