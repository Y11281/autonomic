import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const argOf = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? path.resolve(args[i + 1]) : fallback; };
const root = argOf('--root', path.resolve(fileURLToPath(new URL('..', import.meta.url))));
const manifestPath = argOf('--manifest', path.join(root, 'DELIVERY_MANIFEST.json'));
const reportPath = argOf('--report', path.join(root, 'evidence/delivery-hash-verification.json'));
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const mismatches = [];
const missing = [];
for (const [relative, expected] of Object.entries(manifest.files)) {
  try {
    const bytes = await readFile(path.join(root, relative));
    const actual = { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
    if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes) mismatches.push({ file: relative, expected, actual });
  } catch {
    missing.push(relative);
  }
}
const extras = [];
async function walk(relative = '') {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  for (const entry of entries) {
    const rel = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (['node_modules', '.git'].includes(entry.name) || entry.name.startsWith('.cdp')) continue;
      await walk(rel);
    } else if (entry.isFile()) {
      const normalized = rel.split(path.sep).join('/');
      if (normalized === 'DELIVERY_MANIFEST.json' || normalized.startsWith('evidence/delivery-')) continue;
      if (!manifest.files[normalized]) extras.push(normalized);
    }
  }
}
await walk();
const rootReadme = await readFile(path.join(root, '../README.md'));
const rootReadmeHash = createHash('sha256').update(rootReadme).digest('hex');
const rootEntryMatches = rootReadmeHash === manifest.rootEntry.sha256 && rootReadme.length === manifest.rootEntry.bytes;
const report = {
  schema: 'digital-twin/delivery-hash-verification@1',
  generatedAt: new Date().toISOString(),
  manifestFiles: Object.keys(manifest.files).length,
  mismatches,
  missing,
  extras,
  rootEntryMatches,
  ok: mismatches.length === 0 && missing.length === 0 && extras.length === 0 && rootEntryMatches,
};
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({ ok: report.ok, manifestFiles: report.manifestFiles, mismatches: mismatches.length, missing: missing.length, extras: extras.length, rootEntryMatches }, null, 2));
process.exitCode = report.ok ? 0 : 1;
