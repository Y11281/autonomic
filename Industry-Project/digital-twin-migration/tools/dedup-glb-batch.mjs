// W5 批量无损去重：对 models/**/*.glb 逐个跑 tools/dedup-glb.mjs，并用 tools/verify-glb-dedup.mjs
// 逐文件证明「节点/网格/accessor 负载/材质参数/材质贴图内容」逐字等价后才落地。
//   · 原文件先复制进 backups/glb-dedup/<相对路径>，校验不过立刻还原——宁可少省几十 MB，也不交付一个没验证过的资产。
//   · 汇总写 evidence/glb-dedup-batch.json（含每个文件的节省与校验结论），交付体积口径以它为准。
// 用法：node tools/dedup-glb-batch.mjs [--dry]（--dry 只测算不写盘）
import { execFile } from 'node:child_process';
import { mkdir, readdir, rename, copyFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dry = process.argv.includes('--dry');
const reportKey = rel => rel.replace(/^models\//, '').replace(/\.glb$/, '').split('/').join('__');
const backupRoot = path.join(root, 'backups', 'glb-dedup');
const reportDir = path.join(root, 'evidence', 'glb-dedup');
await mkdir(backupRoot, { recursive: true });
await mkdir(reportDir, { recursive: true });

function run(script, args) {
  return new Promise(resolve => execFile(process.execPath, [path.join(root, 'tools', script), ...args], { cwd: root },
    (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr })));
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else if (entry.name.endsWith('.glb')) out.push(full);
  }
  return out;
}

const files = await walk(path.join(root, 'models'));
const rows = [];
for (const file of files) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const before = await stat(file);
  const probe = await run('dedup-glb.mjs', [file]);
  if (probe.code !== 0) { rows.push({ rel, status: 'probe-failed', detail: probe.stderr.trim().slice(0, 200) }); continue; }
  const measure = JSON.parse(probe.stdout);
  if (dry) { rows.push({ rel, status: 'dry', bytes: before.size, save: measure.savedBytes }); continue; }
  if (measure.savedBytes <= 0) { rows.push({ rel, status: 'no-change', bytes: before.size, save: 0 }); continue; }
  const backup = path.join(backupRoot, rel);
  await mkdir(path.dirname(backup), { recursive: true });
  await copyFile(file, backup);
  const applied = await run('dedup-glb.mjs', [file, '--write']);
  if (applied.code !== 0) { await rename(backup, file); rows.push({ rel, status: 'restore-write-failed', detail: applied.stderr.trim().slice(0, 200) }); continue; }
  // 报告键必须带目录：samples 与 variants 存在同名变体，只按文件名会在 evidence 里互相覆盖。
  const reportFile = path.join(reportDir, `${reportKey(rel)}.dedup.json`);
  const verify = await run('verify-glb-dedup.mjs', [backup, file, reportFile]);
  const report = JSON.parse(verify.stdout);
  if (verify.code !== 0 || report.ok !== true) {
    await rename(backup, file);
    rows.push({ rel, status: 'restore-verify-failed', bytes: before.size, failedChecks: Object.entries(report.checks).filter(([, v]) => v !== true) });
    continue;
  }
  const after = await stat(file);
  rows.push({ rel, status: 'verified', bytes: before.size, dedupedBytes: after.size, save: before.size - after.size, checks: report.checks });
}

const verified = rows.filter(r => r.status === 'verified');
const failed = rows.filter(r => String(r.status).startsWith('restore') || r.status === 'probe-failed');
const summary = {
  schema: 'digital-twin/glb-dedup-batch@1',
  generatedAt: new Date().toISOString(),
  dry,
  files: rows.length,
  verified: verified.length,
  noChange: rows.filter(r => r.status === 'no-change').length,
  failed: failed.length,
  bytesBefore: rows.filter(r => r.bytes).reduce((n, r) => n + r.bytes, 0),
  bytesSaved: verified.reduce((n, r) => n + r.save, 0),
  rows,
};
await writeFile(path.join(root, 'evidence', 'glb-dedup-batch.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ dry, files: summary.files, verified: summary.verified, noChange: summary.noChange, failed: summary.failed, bytesBefore: summary.bytesBefore, bytesSaved: summary.bytesSaved, failedRows: failed.map(f => f.rel) }, null, 2));
process.exitCode = failed.length ? 1 : 0;
