// W5 三包拆分：run（只部署运行）/ source（只重建）/ evidence（只复核验收）。
// 拆分判据不是照目录名拍脑袋，而是照 serve.mjs 的真实读取路径：
//   · 静态根只有 viewer/dist（页面、模型、catalog、contracts、runtime bundle 全在里面）；
//   · 服务端另外读 projectRoot 的 data/manifest.json、data/field-addresses.json、contracts/device-drive-contract.json；
//   · dist/runtime/twin-runtime.mjs 自带 three 与 Jolt（零裸模块 import），所以 run 包不需要 node_modules。
// 重复分发是 1.177 GB 交付树的根因（models/ 与 viewer/dist/models/ 各存一份资产），因此这里硬性要求：
// 跨包出现 >1 MiB 的同路径重件必须逐条登记理由，未登记的一律判红；小包（README/许可/交付说明）允许随 run 与 source 各带一份。
// 用法：node tools/build-packages.mjs --out <目录> [--only run,source,evidence] [--clean] [--report-only]
//   --report-only 只按盘上 PACKAGE_MANIFEST.json 重算报表（改判据时不必再复制 1.3 GB）。
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const hit = argv.find(a => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const outArg = arg('out');
if (!outArg) throw new Error('缺少 --out <输出目录>');
const out = path.resolve(outArg);
if (out === root || out.startsWith(root + path.sep)) throw new Error(`--out 必须落在项目之外，避免覆盖编辑地：${out}`);
const clean = argv.includes('--clean');
const all = ['run', 'source', 'evidence'];
const only = (arg('only') || '').split(',').filter(Boolean);
const packages = only.length ? all.filter(p => only.includes(p)) : all;
if (only.some(p => !all.includes(p))) throw new Error(`--only 只认 ${all.join('/')}`);

const SKIP_DIRS = new Set(['node_modules', '.git', '.vite-cache', 'backups']);
const SKIP_FILES = new Set(['tools/session.json']);
const skip = rel => {
  const parts = rel.split('/');
  return parts.some(p => SKIP_DIRS.has(p) || p.startsWith('.cdp')) || SKIP_FILES.has(rel);
};

// run：部署所需最小集。dist 已含页面与资产，src 是服务端直读的 TS，data/contracts 只取服务端真正读的三份。
// source/scene.json 与 source/plc/ 不是给浏览器用的（浏览器读的是 dist/source/…），
// 而是服务端忠实运行时的启动输入（viewer/src/sim/twin-runtime.mjs:40-43 直读 migration 根）：少了它健康接口只会回「仿真世界未加载」。
const RUN_INCLUDES = [
  'viewer/serve.mjs', 'viewer/package.json', 'viewer/src', 'viewer/dist',
  'data/manifest.json', 'data/field-addresses.json', 'contracts/device-drive-contract.json',
  'source/scene.json', 'source/plc',
  'tools/field-plc-probe.mjs',
  'README.md', 'THIRD_PARTY_NOTICES.md', 'docs/DELIVERY.md',
];
// 现场地址表至今未提供（blocked-external-input），服务端缺它照样起服：允许缺席，但要在包里如实记下。
const OPTIONAL_MEMBERS = new Set(['data/field-addresses.json']);
async function exists(rel) {
  return Boolean(await stat(path.join(root, rel)).catch(() => null));
}
// evidence：整条验收链原样带走，不做「为了体积删证据」的优化。
const EVIDENCE_INCLUDES = ['evidence'];
async function listFiles(prefix) {
  const target = path.join(root, prefix);
  const info = await stat(target).catch(() => null);
  if (!info) throw new Error(`成员清单指向不存在的路径：${prefix}`);
  if (info.isFile()) return [prefix];
  const out = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...await listFiles(rel));
    else if (entry.isFile() && !skip(rel)) out.push(rel);
  }
  return out;
}
// source：除 dist（可由 build.mjs 重建）与 evidence（独立成包）之外的全部工程文件。
async function sourceFiles() {
  const out = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const rel = entry.name;
    if (entry.isDirectory()) {
      if (rel === 'viewer') {
        for (const child of await readdir(path.join(root, 'viewer'), { withFileTypes: true })) {
          const crel = `viewer/${child.name}`;
          if (child.isDirectory()) { if (child.name !== 'dist') out.push(...await listFiles(crel)); }
          else if (!skip(crel)) out.push(crel);
        }
      } else if (!EVIDENCE_INCLUDES.includes(rel)) out.push(...await listFiles(rel));
    } else if (entry.isFile() && !skip(rel)) out.push(rel);
  }
  return out;
}

const absentOptional = [];
async function members(pkg) {
  if (pkg === 'run') {
    const present = [];
    for (const item of RUN_INCLUDES) {
      if (!(await exists(item))) {
        if (OPTIONAL_MEMBERS.has(item)) { absentOptional.push(item); continue; }
        throw new Error(`run 包成员缺失：${item}`);
      }
      present.push(...await listFiles(item));
    }
    return [...new Set(present)].sort();
  }
  if (pkg === 'evidence') return [...new Set((await Promise.all(EVIDENCE_INCLUDES.map(listFiles))).flat())].sort();
  return [...new Set(await sourceFiles())].sort();
}

const digest = async file => {
  const data = await readFile(file);
  return { sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length };
};

const perPackage = [];
for (const pkg of packages) {
  const target = path.join(out, `digital-twin-${pkg}`);
  if (argv.includes('--report-only')) {
    const manifest = JSON.parse(await readFile(path.join(target, 'PACKAGE_MANIFEST.json'), 'utf8'));
    if (manifest.package !== `digital-twin-${pkg}`) throw new Error(`${target} 里的清单不是 ${pkg} 包，先删掉再重建`);
    perPackage.push({ pkg, dir: path.relative(out, target), fileCount: manifest.fileCount, totalBytes: manifest.totalBytes, buildStamp: manifest.buildStamp, reportOnly: true });
    continue;
  }
  const existing = await readdir(target).catch(() => null);
  if (existing && existing.length) {
    if (!clean) throw new Error(`${target} 非空；确认要覆盖再加 --clean`);
    await rm(target, { recursive: true, force: true });
  }
  const files = await members(pkg);
  const map = {};
  for (const rel of files) {
    const dest = path.join(target, ...rel.split('/'));
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(root, rel), dest);
    map[rel] = await digest(dest);
  }
  const html = await readFile(path.join(target, 'viewer/dist/index.html'), 'utf8').catch(() => '');
  const manifest = {
    schema: 'digital-twin/package-manifest@1',
    package: `digital-twin-${pkg}`,
    generatedAt: new Date().toISOString(),
    buildStamp: html.match(/<meta name="dt-build" content="([^"]+)"/)?.[1] ?? null,
    fileCount: Object.keys(map).length,
    totalBytes: Object.values(map).reduce((n, f) => n + f.bytes, 0),
    run: pkg === 'run' ? { nodeModulesRequired: false, entry: 'node viewer/serve.mjs', absentOptional, note: 'dist/runtime/twin-runtime.mjs 自带 three 与 Jolt；run 包不带 models/、evidence/、完整 tools/ 与完整 source/ 资产树（只带服务端启动所需的 source/scene.json 与 source/plc/）。tools 里唯一随场的是 field-plc-probe.mjs：现场接 PLC 时手边只有部署树，它只依赖同包的 viewer/src/protocol/。由 tools/verify-package-run.mjs 实起服务与实渲染验证。' } : undefined,
    files: map,
  };
  await writeFile(path.join(target, 'PACKAGE_MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  perPackage.push({ pkg, dir: path.relative(out, target), fileCount: manifest.fileCount, totalBytes: manifest.totalBytes, buildStamp: manifest.buildStamp });
}

const byPath = new Map();
const duplicates = [];
for (const p of perPackage) {
  const manifest = JSON.parse(await readFile(path.join(out, p.dir, 'PACKAGE_MANIFEST.json'), 'utf8'));
  for (const [rel, info] of Object.entries(manifest.files)) {
    const seen = byPath.get(rel);
    if (seen) { seen.packages.push(p.pkg); duplicates.push({ rel, bytes: info.bytes, packages: seen.packages.slice() }); }
    else byPath.set(rel, { bytes: info.bytes, packages: [p.pkg] });
  }
}
const heavy = duplicates.filter(d => d.bytes > 1024 * 1024);
// 跨包同路径重件不能一律算错，也不能一律放过：这一条门本来抓的是旧交付树「同一份字节在部署物里躺两遍」。
// 所以逐条写明「为什么是有意为之」，没登记在册的重叠仍然判红——比如谁把 models/ 加回 RUN_INCLUDES，
// 那会立刻冒出一批未登记的 models/**.glb 重件，门照样响。
const expectedCrossPath = new Map([
  ['source/scene.json', 'run 包里服务端直读的仿真世界输入（viewer/src/sim/twin-runtime.mjs），同时也是 source 包 authoring 树的一部分：两包各自自足，接收方按用途取一包'],
]);
const unaccountedHeavy = heavy.filter(d => !expectedCrossPath.has(d.rel));
const accountedHeavy = heavy
  .filter(d => expectedCrossPath.has(d.rel))
  .map(d => ({ ...d, reason: expectedCrossPath.get(d.rel) }));
// 内容级重算：路径不同但字节相同（source 的 authoring models/ 与 run 的 viewer/dist/models/）也要如实量出来，
// 否则「三包无重复」会变成一句站不住的话。判包不看这里，只要求每条说明写清为何是有意为之。
const byHash = new Map();
for (const p of perPackage) {
  const manifest = JSON.parse(await readFile(path.join(out, p.dir, 'PACKAGE_MANIFEST.json'), 'utf8'));
  for (const [rel, info] of Object.entries(manifest.files)) {
    const entry = byHash.get(info.sha256) ?? { bytes: info.bytes, where: [] };
    entry.where.push({ pkg: p.pkg, rel });
    byHash.set(info.sha256, entry);
  }
}
const crossPackage = [...byHash.values()]
  .filter(e => new Set(e.where.map(w => w.pkg)).size > 1)
  .map(e => ({ bytes: e.bytes, packages: [...new Set(e.where.map(w => w.pkg))], sample: e.where.map(w => `${w.pkg}/${w.rel}`).slice(0, 2) }))
  .sort((a, b) => b.bytes - a.bytes);
const contentOverlapBytes = crossPackage.reduce((n, e) => n + e.bytes * (e.packages.length - 1), 0);
// 包内自重也量一遍：run 只装了 viewer/dist，但 dist 里 samples/ 与 variants/ 存在同字节的两个身份
// （manifest 按两条路径分别引用）。这是构建产物既有结构，不是三包拆分引入的，所以如实报数不判红。
const internalOverlap = [...byHash.values()]
  .map(entry => {
    const perPackageCount = {};
    for (const where of entry.where) perPackageCount[where.pkg] = (perPackageCount[where.pkg] ?? 0) + 1;
    const doubled = Object.entries(perPackageCount).filter(([, count]) => count > 1);
    return doubled.length ? { bytes: entry.bytes, where: doubled.map(([pkg, count]) => `${pkg}×${count}`), sample: entry.where.map(w => `${w.pkg}/${w.rel}`).slice(0, 3) } : null;
  })
  .filter(Boolean)
  .sort((a, b) => b.bytes - a.bytes);
const deployInternalRedundantBytes = internalOverlap
  .filter(o => o.where.some(w => w.startsWith('run×')))
  .reduce((n, o) => n + o.bytes * (Number(o.where.find(w => w.startsWith('run×'))?.split('×')[1]) - 1), 0);
// 部署包只走 run：现场机器不需要 authoring 资产，也不需要重建。
const deployBytes = perPackage.find(p => p.pkg === 'run')?.totalBytes ?? 0;
// 体积对照不靠估算：直接量上一版单树交付物（只读遍历 v13，不写不改）。
async function measure(dir) {
  let files = 0;
  let bytes = 0;
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.cdp')) await walk(full); }
      else if (entry.isFile()) { files++; bytes += (await stat(full)).size; }
    }
  }
  await walk(dir).catch(() => null);
  return { path: dir, fileCount: files, totalBytes: bytes };
}
// 单树基线用于对比"拆包后省了多少"，可选：设 DT_BASELINE_DIR 指向一份完整单树副本；
// 不设则跳过（不影响拆包与校验本身）。不再内置任何本机绝对路径。
const baselineDir = process.env.DT_BASELINE_DIR ? path.resolve(process.env.DT_BASELINE_DIR) : null;
const baseline = baselineDir ? await measure(baselineDir) : null;
const report = {
  schema: 'digital-twin/package-split@1',
  generatedAt: new Date().toISOString(),
  out,
  packages: perPackage,
  baselineSingleTree: baseline,
  combinedBytes: perPackage.reduce((n, p) => n + p.totalBytes, 0),
  uniquePaths: byPath.size,
  uniqueBytes: [...byPath.values()].reduce((n, f) => n + f.bytes, 0),
  duplicatePaths: duplicates.length,
  heavyDuplicates: heavy,
  accountedHeavyDuplicates: accountedHeavy,
  unaccountedHeavyDuplicates: unaccountedHeavy.map(d => ({ rel: d.rel, bytes: d.bytes, packages: d.packages })),
  deployInternalRedundantBytes,
  deployInternalOverlap: { groups: internalOverlap.filter(o => o.where.some(w => w.startsWith('run×'))).length, top: internalOverlap.filter(o => o.where.some(w => w.startsWith('run×'))).slice(0, 5) },
  contentOverlap: {
    redundantBytes: contentOverlapBytes,
    groups: crossPackage.length,
    top: crossPackage.slice(0, 5),
    note: '同一批 GLB 在 source 里是 authoring 资产（models/…），在 run 里是已构建产物（viewer/dist/models/…）：两包各自自足，接收方按用途取一包，不是旧交付树里那种同一路径树内重复。',
  },
  deployVsBaseline: baseline
    ? { deployPackageBytes: deployBytes, baselineBytes: baseline.totalBytes, reductionPct: baseline.totalBytes ? Number(((1 - deployBytes / baseline.totalBytes) * 100).toFixed(1)) : null }
    : { deployPackageBytes: deployBytes, baselineBytes: null, reductionPct: null, note: '未设 DT_BASELINE_DIR，跳过单树对比' },
  ok: unaccountedHeavy.length === 0 && perPackage.every(p => p.fileCount > 0 && p.totalBytes > 0),
};
await writeFile(path.join(out, 'package-split.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
