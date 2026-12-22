// W5 交付前逐文件复核：以 backups/glb-dedup 里的原件为准，把每一份去重后的资产重新跑一遍
// tools/verify-glb-dedup.mjs，并按相对路径生成互不覆盖的报告，最后核对「有备份的文件数 == 有校验通过报告的文件数」。
// 为什么单独要这一步：批量脚本早期拿文件名当报告键，models/samples 与 models/variants 的同名变体会互相覆盖证据；
// 首次试点的单文件去重也只留了扁平备份，没进批量汇总。汇总数字不能自证，必须能从备份重算出来。
// 用法：node tools/verify-glb-dedup-coverage.mjs（只读校验 + 写 evidence，不改任何资产）
import { execFile } from 'node:child_process';
import { readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const backupRoot = path.join(root, 'backups', 'glb-dedup');
const reportDir = path.join(root, 'evidence', 'glb-dedup');
const reportKey = rel => rel.replace(/^models\//, '').replace(/\.glb$/, '').split('/').join('__');
await mkdir(reportDir, { recursive: true });

function run(args) {
  return new Promise(resolve => execFile(process.execPath, [path.join(root, 'tools', 'verify-glb-dedup.mjs'), ...args], { cwd: root },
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

const sizeOf = file => stat(file).then(s => s.size, () => null);

const files = await walk(path.join(root, 'models'));
const backups = await walk(backupRoot).catch(() => []);
const matched = new Set();
const rows = [];
for (const file of files) {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const nested = path.join(backupRoot, rel);
  const flat = path.join(backupRoot, path.basename(file));
  const backup = (await sizeOf(nested)) === null ? (await sizeOf(flat)) === null ? null : flat : nested;
  if (!backup) { rows.push({ rel, status: 'original', bytes: await sizeOf(file) }); continue; }
  matched.add(backup);
  const before = await sizeOf(backup);
  const after = await sizeOf(file);
  if (before === after) { rows.push({ rel, status: 'backup-identical', bytes: after, backup: path.relative(root, backup) }); continue; }
  const reportFile = path.join(reportDir, `${reportKey(rel)}.dedup.json`);
  const verify = await run([backup, file, reportFile]);
  const report = JSON.parse(verify.stdout || '{}');
  rows.push({
    rel,
    status: verify.code === 0 && report.ok === true ? 'deduped-verified' : 'deduped-UNVERIFIED',
    bytesBefore: before,
    bytes: after,
    save: before - after,
    backup: path.relative(root, backup),
    report: path.relative(root, reportFile),
    checks: report.checks ?? null,
  });
}

const deduped = rows.filter(r => String(r.status).startsWith('deduped'));
const verified = rows.filter(r => r.status === 'deduped-verified');
const bad = rows.filter(r => r.status === 'deduped-UNVERIFIED');
const orphaned = backups.filter(backup => !matched.has(backup));
const summary = {
  schema: 'digital-twin/glb-dedup-coverage@1',
  generatedAt: new Date().toISOString(),
  files: rows.length,
  originals: rows.filter(r => r.status === 'original').length,
  deduped: deduped.length,
  verified: verified.length,
  unverified: bad.length,
  backupIdentical: rows.filter(r => r.status === 'backup-identical').length,
  orphanedBackups: orphaned.map(o => path.relative(root, o)),
  bytesBefore: verified.reduce((n, r) => n + r.bytesBefore, 0),
  bytesAfter: verified.reduce((n, r) => n + r.bytes, 0),
  bytesSaved: verified.reduce((n, r) => n + r.save, 0),
  ok: bad.length === 0 && orphaned.length === 0 && verified.length === deduped.length,
  rows,
};
await writeFile(path.join(root, 'evidence', 'glb-dedup-coverage.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ ...summary, rows: undefined }, null, 2));
console.log(bad.length ? `UNVERIFIED: ${bad.map(r => r.rel).join(', ')}` : 'every deduped asset has a passing per-file report');
process.exitCode = summary.ok ? 0 : 1;
