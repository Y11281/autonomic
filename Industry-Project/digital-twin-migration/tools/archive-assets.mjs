import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Local-only archive. Run without arguments to copy; --verify performs no writes.
const migrationRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(migrationRoot, '..');
const archiveRoot = path.join(migrationRoot, 'source', 'raw');
const manifestPath = path.join(migrationRoot, 'data', 'raw-assets.json');
const roots = [
  'public/models',
  'public/part-assets',
  'public/textures',
  'assets/building-bake',
  'examples/parts',
  'libraries/containers',
];
const packageRoots = ['examples/parts', 'libraries/containers'];
const textures = new Set(['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif', '.bmp', '.tga', '.dds', '.ktx', '.ktx2', '.basis', '.hdr', '.exr', '.tif', '.tiff', '.svg']);
const packageExtensions = new Set(['.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const licenseName = /^(?:licen[cs]e|copying)(?:$|[._-])/i;
const noticeName = /^third[ _-]party[ _-]notices?(?:$|[._-])/i;
const slash = (value) => value.split(path.sep).join('/');
const relative = (value) => slash(path.relative(repositoryRoot, value));
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const fail = (message) => { throw new Error(message); };

async function digest(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { hash: hash.digest('hex'), bytes };
}

async function assertDirectory(directory) {
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail(`Expected a real directory: ${directory}`);
}

async function inventory() {
  const files = new Map();
  const directories = new Set([repositoryRoot]);
  const excludedDirectories = [];
  const discoveredLegal = new Set();
  async function walk(directory, sourceRoot) {
    await assertDirectory(directory);
    directories.add(directory);
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => compare(a.name, b.name));
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.name.toLowerCase() === 'node_modules') {
        excludedDirectories.push(relative(absolute));
        continue;
      }
      if (entry.isSymbolicLink()) fail(`Symlinks are not archived: ${absolute}`);
      if (entry.isDirectory()) await walk(absolute, sourceRoot);
      else if (entry.isFile()) files.set(relative(absolute), sourceRoot);
      else fail(`Unsupported filesystem entry: ${absolute}`);
    }
  }
  for (const root of roots) {
    const absolute = path.join(repositoryRoot, root);
    await walk(absolute, root);
    for (let parent = path.dirname(absolute); parent !== repositoryRoot; parent = path.dirname(parent)) {
      directories.add(parent);
    }
  }
  // Search only resource trees and their repository ancestors, not unrelated vendors.
  const checks = [];
  for (const directory of [...directories].sort(compare)) {
    await assertDirectory(directory);
    const licenses = [];
    const notices = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const kind = licenseName.test(entry.name) ? licenses : noticeName.test(entry.name) ? notices : null;
      if (!kind) continue;
      const absolute = path.join(directory, entry.name);
      if (!entry.isFile() || entry.isSymbolicLink()) fail(`Legal notice is not a regular file: ${absolute}`);
      const sourcePath = relative(absolute);
      kind.push(sourcePath);
      discoveredLegal.add(sourcePath);
      if (!files.has(sourcePath)) files.set(sourcePath, 'related-license');
    }
    checks.push({
      directory: relative(directory) || '.',
      LICENSE: { status: licenses.length ? 'found' : 'missing', paths: licenses.sort(compare) },
      THIRD_PARTY_NOTICES: { status: notices.length ? 'found' : 'missing', paths: notices.sort(compare) },
    });
  }
  const assets = [];
  for (const [sourcePath, sourceRoot] of [...files].sort(([a], [b]) => compare(a, b))) {
    const extension = path.extname(sourcePath).toLowerCase();
    const category = extension === '.glb' ? 'GLB'
      : textures.has(extension) ? 'texture'
      : packageRoots.includes(sourceRoot) && packageExtensions.has(extension) ? 'package-definition'
      : 'other';
    assets.push({
      path: `source/raw/${sourcePath}`,
      source: sourcePath,
      sourceRoot,
      category,
      ...(await digest(path.join(repositoryRoot, sourcePath))),
    });
  }
  const counts = { GLB: 0, texture: 0, 'package-definition': 0, other: 0 };
  let bytes = 0;
  for (const asset of assets) { counts[asset.category]++; bytes += asset.bytes; }
  return {
    schemaVersion: 1,
    hashAlgorithm: 'sha256',
    sourcePathBase: 'repository root (parent of digital-twin-migration)',
    archivePathBase: 'digital-twin-migration',
    sourceRoots: roots,
    policy: {
      included: 'All regular files in the six source trees; relative paths retained.',
      excluded: ['node_modules directories'],
      excludedDirectories: excludedDirectories.sort(compare),
      symlinks: 'Error; never follow outside the local source trees.',
      packageDefinition: 'JS/TS/JSON files under examples/parts and libraries/containers; all other package files are also copied.',
    },
    licensing: {
      status: 'unverified',
      statement: 'Archiving does not grant rights. Missing notices are recorded, not replaced or inferred. Found notices do not establish coverage of every asset.',
      searchScope: 'Every archived source directory and its ancestors through the repository root; no node_modules or unrelated trees.',
      discovered: [...discoveredLegal].sort(compare),
      checks,
    },
    summary: { files: assets.length, bytes, counts },
    assets,
  };
}

async function verifyArchive(manifest) {
  const expected = new Set(manifest.assets.map((asset) => asset.source));
  const found = new Set();
  async function visit(directory) {
    await assertDirectory(directory);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) fail(`Archive contains symlink: ${absolute}`);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) {
        const sourcePath = slash(path.relative(archiveRoot, absolute));
        if (!expected.has(sourcePath)) fail(`Unexpected/stale archive file (not deleted automatically): ${absolute}`);
        found.add(sourcePath);
      } else fail(`Unsupported archive entry: ${absolute}`);
    }
  }
  await visit(archiveRoot);
  for (const asset of manifest.assets) {
    if (!found.has(asset.source)) fail(`Missing archived file: ${asset.path}`);
    const copied = await digest(path.join(migrationRoot, asset.path));
    const source = await digest(path.join(repositoryRoot, asset.source));
    for (const [label, actual] of [['archive', copied], ['source', source]]) {
      if (actual.hash !== asset.hash || actual.bytes !== asset.bytes) fail(`${label} hash/size mismatch: ${asset.source}`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--verify') || args.length > 1) fail('Usage: node archive-assets.mjs [--verify]');
  const verifyOnly = args.includes('--verify');
  const manifest = await inventory();
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  if (verifyOnly) {
    const saved = await readFile(manifestPath, 'utf8');
    if (saved !== serialized) fail('Manifest differs from current source inventory; rerun archive-assets.mjs.');
  } else {
    await mkdir(archiveRoot, { recursive: true });
    for (const asset of manifest.assets) {
      const destination = path.join(migrationRoot, asset.path);
      // Refuse existing symlink ancestors instead of writing through them.
      let directory = migrationRoot;
      for (const segment of path.relative(migrationRoot, path.dirname(destination)).split(path.sep)) {
        directory = path.join(directory, segment);
        await mkdir(directory, { recursive: true });
        await assertDirectory(directory);
      }
      try {
        const stat = await lstat(destination);
        if (!stat.isFile() || stat.isSymbolicLink()) fail(`Unsafe archive destination: ${destination}`);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await copyFile(path.join(repositoryRoot, asset.source), destination);
    }
  }
  await verifyArchive(manifest);
  if (!verifyOnly) {
    await assertDirectory(path.dirname(manifestPath));
    await writeFile(manifestPath, serialized, { flag: 'w' });
  }
  const { files, bytes, counts } = manifest.summary;
  const rootLegal = manifest.licensing.checks.find((check) => check.directory === '.');
  console.log(`${verifyOnly ? 'Verified' : 'Archived and verified'} ${files} files / ${bytes} bytes; GLB=${counts.GLB}, textures=${counts.texture}, package-definitions=${counts['package-definition']}, other=${counts.other}. Repository LICENSE=${rootLegal.LICENSE.status}, THIRD_PARTY_NOTICES=${rootLegal.THIRD_PARTY_NOTICES.status}; found legal files=${manifest.licensing.discovered.length}.`);
}

main().catch((error) => {
  console.error(`Archive failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
