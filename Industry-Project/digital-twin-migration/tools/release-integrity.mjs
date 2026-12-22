import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
// 语义权威工程（可选）：用于对照校验，不参与运行。设 DT_AUTHORITY_DIR 才启用；
// 克隆到其他机器时不需要它，本脚本的基线生成/校验对交付树自身完全自洽。
const authority = process.env.DT_AUTHORITY_DIR ? path.resolve(process.env.DT_AUTHORITY_DIR) : null;
const args = process.argv.slice(2);
const check = args.includes('--check');
const outputIndex = args.indexOf('--output');
const output = path.resolve(outputIndex >= 0 ? args[outputIndex + 1] : 'evidence/release-integrity-baseline.json');
const skipped = new Set(['node_modules', '.git', 'dist', 'evidence', 'backups']);
const projectRoots = ['contracts', 'data', 'docs', 'models', 'refine', 'runtime', 'source', 'tools', 'viewer/src', 'viewer/public'];
const projectFiles = ['DRIVE_TIMELINE.md', 'HANDOFF_PROMPT.md', 'README.md', 'THIRD_PARTY_NOTICES.md', 'viewer/build.mjs', 'viewer/package.json', 'viewer/package-lock.json', 'viewer/serve.mjs', 'viewer/tsconfig.json'];
const authorityRoots = ['examples/parts', 'src', 'packages/part-sdk'];

async function walk(base, relative = '') {
  const directory = path.join(base, relative);
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!skipped.has(entry.name) && !entry.name.startsWith('.cdp') && entry.name !== '.vite-cache') files.push(...await walk(base, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

async function digest(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

async function captureTree(base, roots, files) {
  const selected = new Set(files);
  for (const rel of roots) {
    for (const file of await walk(base, rel)) selected.add(file);
  }
  const records = {};
  const tree = createHash('sha256');
  for (const rel of [...selected].sort()) {
    const normalized = rel.split(path.sep).join('/');
    const record = await digest(path.join(base, rel));
    records[normalized] = record;
    tree.update(normalized).update(record.sha256).update(String(record.bytes));
  }
  return { fileCount: Object.keys(records).length, treeSha256: tree.digest('hex'), files: records };
}

const current = {
  schema: 'digital-twin/release-integrity@1',
  capturedAt: new Date().toISOString(),
  project: await captureTree(root, projectRoots, projectFiles),
  authority: authority ? await captureTree(authority, authorityRoots, ['package.json']) : null,
};

if (check) {
  const baseline = JSON.parse(await readFile(output, 'utf8'));
  const changes = [];
  for (const side of ['project', 'authority']) {
    const before = baseline[side].files;
    const after = current[side].files;
    for (const file of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[file]?.sha256 !== after[file]?.sha256) {
        changes.push({ side, file, before: before[file] ?? null, after: after[file] ?? null });
      }
    }
  }
  const report = { schema: 'digital-twin/release-integrity-check@1', checkedAt: current.capturedAt, changes };
  const reportPath = path.resolve('evidence/release-integrity-check.json');
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ changes: changes.length, authorityChanges: changes.filter(c => c.side === 'authority').length, report: reportPath }));
  process.exitCode = changes.some(c => c.side === 'authority') ? 1 : 0;
} else {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(current, null, 2) + '\n');
  console.log(JSON.stringify({ output, projectFiles: current.project.fileCount, authorityFiles: current.authority?.fileCount ?? null, authorityTree: current.authority?.treeSha256 ?? null }));
}
