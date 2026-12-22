import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const hit = argv.find(a => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
// 交付根不再内置本机路径：默认取仓库根的上一级（同级交付目录），或用 DT_DELIVERY_ROOT 显式指定；
// 也可用 --target / --delivery-root 覆盖。克隆到任何机器都能用，无需改脚本。
const defaultDelivery = path.resolve(process.env.DT_DELIVERY_ROOT ?? path.join(root, '..', '..', 'release'));
const target = path.resolve(arg('target', path.join(defaultDelivery, 'digital-twin-migration')));
// delivery 由 target 反推，演练时不会误指 v13：默认路径下 dirname(target) 正是原来的交付根，行为不变。
const delivery = path.resolve(arg('delivery-root', path.dirname(target)));
// 交付门 D 由人把关，所以这道锁写在工具里而不是靠记性：演练一律 --target 指到别处，
// 想真写 v13 必须同时给 --overwrite 与 --gate-d-approved，少一个就在此退出。
const isGateDTarget = target === path.join(defaultDelivery, 'digital-twin-migration');
if (isGateDTarget && !argv.includes('--gate-d-approved')) {
  throw new Error('拒绝写交付树：目标是 v13/digital-twin-migration，需显式加 --gate-d-approved（覆盖前另需 --overwrite）。演练请用 --target <scratch 目录>');
}
const rehearsal = !isGateDTarget;
const overwrite = argv.includes('--overwrite');
const manifestOnly = argv.includes('--manifest-only');
const acceptance = JSON.parse(await readFile(path.join(source, 'contracts/industrial-acceptance.json'), 'utf8'));
if (!overwrite && !manifestOnly) {
  console.log('Dry run only. Use --overwrite after all gates pass.');
  process.exit(0);
}
if (!manifestOnly && acceptance.status !== 'ready-for-delivery') throw new Error(`release is not ready: ${acceptance.status}`);
if (rehearsal && !manifestOnly) {
  throw new Error('演练只签清单：--target 指向演练树时必须同时 --manifest-only。工具不会在演练根跑递归清理，免得删掉同目录里的其它包。');
}

const copied = new Map();
async function digest(file) {
  const data = await readFile(file);
  return { sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length };
}
async function addFile(relative) {
  const normalized = relative.split(path.sep).join('/');
  const result = await digest(path.join(source, relative));
  copied.set(normalized, result);
}
async function walk(relative = '') {
  const entries = await readdir(path.join(source, relative), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'backups', '.vite-cache'].includes(entry.name) || entry.name.startsWith('.cdp')) continue;
      if (rel === path.join('refine', 'chain-transfer', 'preview')) continue;
      await walk(rel);
    } else if (entry.isFile()) {
      if (rel === path.join('tools', 'session.json')) continue;
      if (relative.startsWith('evidence') && !includeEvidence(rel.split(path.sep).join('/'))) continue;
      await addFile(rel);
    }
  }
}
const evidenceExact = new Set([
  'build-industrial.log', 'chain-transfer-integration.json', 'chain-transfer-variant-verification.json',
  'drive-timeline-audit.json', 'drive-timeline-verification.json', 'drive-timeline-verification.log',
  'factory-dedup.json', 'factory-dedup-verification.json', 'factory-dedup-verification.log',
  'fault-recovery-acceptance.json', 'fault-recovery-acceptance.log',
  'gate1-whole-cell.log', 'gate1-story.log', 'gate1-analyze-story.log',
  'independent-build-verification.json', 'independent-build-verification.log',
  'industrial-research.json', 'matched-industrial.log', 'matched-quaternion.log',
  'model-audit-industrial.json', 'model-audit-industrial.log', 'npm-audit.json',
  'original-dt-vitest.log', 'original-dt-vitest-behavior.log', 'original-dt-vitest-no-git-infrastructure.log',
  'parity-independent-runtime.json', 'parity-independent-runtime-1400.log', 'parity-independent-runtime.log',
  'parity-rig-appliers.json', 'parity-rig-industrial.log', 'part-package-audit.json',
  'protocol-loopback.json', 'reference-quaternion-capture.log', 'reference-story-analysis.json', 'reference-story-timeline.json',
  'release-integrity-baseline.json', 'release-integrity-check.json', 'release-integrity-check.log',
  'render-performance-probe.json', 'render-performance-probe.log', 'rig-frame-sequence.json', 'unlit-material-review.json',
]);
function includeEvidence(rel) {
  const name = path.basename(rel);
  if (evidenceExact.has(name) || evidenceExact.has(rel)) return true;
  if (rel.startsWith('evidence/reference-observe-round4/') || rel.startsWith('evidence/industrial-browser/')) return true;
  if (/^industrial-(api|browser|interaction)-acceptance\.(json|log)$/.test(name)) return true;
  if (/^(before|after)-.+\.json$/.test(name)) return true;
  if (/^matched-playwright-.+\.json$/.test(name)) return true;
  if (/^driver-parity-.+\.json$/.test(name)) return true;
  return false;
}

if (!manifestOnly) {
  for (const entry of await readdir(delivery)) {
    if (entry !== 'digital-twin-migration') await rm(path.join(delivery, entry), { recursive: true, force: true });
  }
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  for (const relative of ['contracts', 'data', 'models', 'runtime', 'source', 'tools', 'docs', 'handoff', 'refine', 'evidence', 'viewer/dist', 'viewer/src', 'viewer/public']) await walk(relative);
  for (const relative of ['DRIVE_TIMELINE.md', 'HANDOFF_PROMPT.md', 'README.md', 'THIRD_PARTY_NOTICES.md', 'viewer/build.mjs', 'viewer/build-runtime.mjs', 'viewer/package.json', 'viewer/package-lock.json', 'viewer/serve.mjs', 'viewer/tsconfig.json', 'viewer/index.html']) await addFile(relative);
  for (const [relative] of copied) {
    const destination = path.join(target, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(source, relative), destination);
  }
} else {
  for (const relative of copied.keys()) copied.delete(relative);
  async function hashExisting(relative = '') {
    const entries = await readdir(path.join(target, relative), { withFileTypes: true });
    for (const entry of entries) {
      const rel = relative ? path.join(relative, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (['node_modules', '.git', '.vite-cache'].includes(entry.name) || entry.name.startsWith('.cdp')) continue;
        await hashExisting(rel);
      } else if (entry.isFile() && !['DELIVERY_MANIFEST.json', 'evidence/delivery-manifest-final.log', 'evidence/delivery-hash-verification.json', 'evidence/delivery-hash-verification-final.log'].includes(rel.split(path.sep).join('/'))) {
        copied.set(rel.split(path.sep).join('/'), await digest(path.join(target, rel)));
      }
    }
  }
  await hashExisting();
}

const buildStamp = (await readFile(path.join(target, 'viewer/dist/index.html'), 'utf8').catch(() => '')).match(/<meta name="dt-build" content="([^"]+)"/)?.[1] ?? null;
const rootReadme = '# 智能仓储数字孪生系统\n\n独立项目入口：`digital-twin-migration/`。\n\n启动、验收和未验证边界见 `digital-twin-migration/README.md` 与 `digital-twin-migration/docs/DELIVERY.md`。\n';
// 演练签的是 scratch 树，不能顺手写交付根：rootEntry 改指被签树自带的 README.md（run 包里确实带一份）。
const rootEntryPath = rehearsal ? path.join(target, 'README.md') : path.join(delivery, 'README.md');
if (!rehearsal) await writeFile(path.join(delivery, 'README.md'), rootReadme, 'utf8');
const evidenceList = [
  'evidence/parity-independent-runtime.json',
  'evidence/matched-industrial.log',
  'evidence/matched-quaternion.log',
  'evidence/industrial-api-acceptance.json',
  'evidence/industrial-browser-acceptance.json',
  'evidence/industrial-interaction-acceptance.json',
  'evidence/fault-recovery-acceptance.json',
  'evidence/release-integrity-check.json',
];
// 清单点名的证据必须真在树里，否则「按图复核」会变成按不到图；演练树（run 包）本来不含 evidence/，只如实报缺。
const evidencePresence = [];
for (const rel of evidenceList) {
  const info = await stat(path.join(target, rel)).catch(() => null);
  evidencePresence.push({ file: rel, present: Boolean(info), bytes: info?.size ?? 0 });
}
const missingEvidence = evidencePresence.filter(e => !e.present).map(e => e.file);
if (!rehearsal && missingEvidence.length) throw new Error(`清单点名的证据不在交付树里：${missingEvidence.join('、')}`);
const manifest = {
  schema: 'digital-twin/delivery-manifest@1',
  generatedAt: new Date().toISOString(),
  releaseProfile: acceptance.releaseProfile,
  package: 'digital-twin-migration',
  rehearsal,
  signedTree: target,
  rootEntry: { file: 'README.md', ...(await digest(rootEntryPath)) },
  build: { stamp: buildStamp, node: process.version, npm: execFileSync('npm --version', { encoding: 'utf8', shell: true }).trim(), fullBuildRequired: 'node build.mjs' },
  fileCount: copied.size,
  totalBytes: [...copied.values()].reduce((sum, file) => sum + file.bytes, 0),
  files: Object.fromEntries([...copied.entries()].sort(([a], [b]) => a.localeCompare(b))),
  evidence: evidenceList,
  evidencePresence,
  missingEvidence,
  unverified: [
    'Real field PLC address map and field read-write-read verification are not supplied; loopback is not field verification.',
    'The default deployment is loopback-only; production RBAC/TLS is not implemented.',
    'Performance results apply only to the recorded NVIDIA GPU, viewport, build and short measurement window.',
  ],
  rights: 'See THIRD_PARTY_NOTICES.md for the rights-holder declaration and retained open-source runtime licenses.',
  manifestHashScope: 'All package files except DELIVERY_MANIFEST.json and the manifest/hash verification outputs, which change while being generated; root README is recorded separately.',
};
await writeFile(path.join(target, 'DELIVERY_MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ target, fileCount: copied.size, totalBytes: manifest.totalBytes, buildStamp, manifestOnly }, null, 2));
