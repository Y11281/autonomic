import { readFile, writeFile } from 'node:fs/promises';

const [runtime, server, manifest, twinMeta] = await Promise.all([
  readFile('viewer/dist/runtime/twin-runtime.mjs', 'utf8'),
  readFile('viewer/serve.mjs', 'utf8'),
  readFile('viewer/package.json', 'utf8'),
  readFile('evidence/parity-independent-runtime.json', 'utf8').then(JSON.parse),
]);
const checks = [];
const check = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail });
const forbidden = [
  ['vite-ssr-loader', /ssrLoadModule|createServer\s*\(/],
  ['editor-demo-factory', /createPlcDemoScene|demoAcceptance/],
  ['editor-module-path', /runtime\/引擎\/src\/editor|\/src\/editor\//],
  ['vite-production-import', /from\s+['"]vite['"]|import\(['"]vite['"]\)/],
];
for (const [id, pattern] of forbidden) check(id, !pattern.test(runtime), pattern.toString());
const imports = [...runtime.matchAll(/^import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/gm)].map(match => match[1]);
check('external-runtime-dependencies', imports.every(specifier => specifier.startsWith('node:') || specifier === 'jolt-physics'), imports);
check('server-uses-independent-bundle', !server.includes("./src/sim/scene-runtime.mjs") && !server.includes("./src/sim/world.ts"), 'no oracle or legacy world import');
check('jolt-version-pinned', JSON.parse(manifest).dependencies['jolt-physics'] === 'file:../runtime/vendor/jolt-physics-1.1.0-引擎.9.tgz', JSON.parse(manifest).dependencies['jolt-physics']);
check('full-story-parity', twinMeta.seconds === 1400 && twinMeta.failureCount === 0 && twinMeta.maxAbsDelta === 0, `${twinMeta.checks} checks`);
check('runtime-meta', twinMeta.twinMeta.viteSsr === false && twinMeta.twinMeta.editorDemoDependencies === 0, twinMeta.twinMeta.runtimeKind);
const failures = checks.filter(check => !check.ok);
const report = {
  schema: 'digital-twin/independent-build-verification@1',
  verifiedAt: new Date().toISOString(),
  ok: failures.length === 0,
  imports,
  checks,
  failures,
};
await writeFile('evidence/independent-build-verification.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
