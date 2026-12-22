#!/usr/bin/env node
// 文档一致性断言：把 README / DEPLOY / skills 里能由机器核对的事实变成可执行检查。
// 文档里的版本号、数量、路径、端点一旦和代码/数据漂移，这里直接失败——
// 不让下一个 Agent 从过期文字里推导出错误前提。
//
// 用法：node tools/verify-docs.mjs
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.resolve(here, '..');      // Industry-Project/digital-twin-migration
const repo = path.resolve(project, '../..');   // v13
const failures = [];
const notes = [];
const check = (ok, name, detail = '') => {
  if (ok) notes.push(`  ok  ${name}${detail ? ' — ' + detail : ''}`);
  else failures.push(`  FAIL ${name}${detail ? ' — ' + detail : ''}`);
};

const read = (p) => readFileSync(p, 'utf8');
const docFiles = [
  path.join(repo, 'README.md'),
  path.join(repo, 'DEPLOY.md'),
  path.join(project, 'README.md'),
].filter(existsSync);

// ── 1. Node 版本：以 viewer/package.json engines 为唯一事实源 ─────────────────
const pkg = JSON.parse(read(project + '/viewer/package.json'));
const minNode = String(pkg.engines?.node ?? '').replace(/^[\^~>=<\s]+/, '');
check(Boolean(minNode), 'viewer/package.json engines.node', pkg.engines?.node);
for (const doc of docFiles) {
  const text = read(doc);
  for (const m of text.matchAll(/Node(?:\.js)?\s*[≥>=]+\s*(\d+\.\d+)/g)) {
    check(m[1] === minNode, `Node 版本声明一致 (${path.relative(repo, doc)})`, `文档 ${m[1]} vs engines ${minNode}`);
  }
}

// ── 2. 文档点名的仓库路径必须存在 ─────────────────────────────────────────────
// 行内带「可缺省 / 可选 / 已移除 / 已不存在」的提及是在说明一个不存在的东西，不算引用失败。
const bases = [repo, project, path.join(project, 'viewer')];
const pathToken = /`([A-Za-z0-9_./-]+\.(?:mjs|js|ts|json|md|sh|bat|cmd|py|glb|css|html))`/g;
const OPTIONAL_HINT = /可缺省|可选|已移除|已不存在/;
for (const doc of docFiles) {
  const text = read(doc);
  for (const m of text.matchAll(pathToken)) {
    const token = m[1];
    if (token.includes('://') || token.startsWith('http')) continue;
    const lineStart = text.lastIndexOf('\n', m.index) + 1;
    const lineEnd = text.indexOf('\n', m.index);
    const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
    if (OPTIONAL_HINT.test(line)) continue;
    const found = existsSync(path.resolve(path.dirname(doc), token)) || bases.some((b) => existsSync(path.resolve(b, token)));
    check(found, `引用路径存在 (${path.relative(repo, doc)})`, token);
  }
}

// ── 3. 基线数字以 manifest / contract 为准 ────────────────────────────────────
const manifest = JSON.parse(read(project + '/data/manifest.json'));
const contract = JSON.parse(read(project + '/contracts/device-drive-contract.json'));
const real = {
  instances: manifest.instances?.length ?? 0,
  models: manifest.models?.length ?? 0,
  exported: (manifest.models ?? []).filter((x) => x.status === 'exported').length,
  deviceCount: contract.deviceCount,
  inScene: (contract.devices ?? []).reduce((n, d) => n + (d.inScene?.instances?.length ?? 0), 0),
};
const projectReadmePath = project + '/README.md';
const projectReadme = existsSync(projectReadmePath) ? read(projectReadmePath) : '';
const claims = [
  [/(\d+)\s*个场景实例/, real.instances, '场景实例'],
  [/(\d+)\s*条模型记录/, real.models, '模型记录'],
  [/(\d+)\s*个可解析\s*GLB/, real.exported, '可解析 GLB'],
];
for (const [re, actual, label] of claims) {
  const m = projectReadme.match(re);
  if (m) check(Number(m[1]) === actual, `README 基线数字：${label}`, `文档 ${m[1]} vs 数据 ${actual}`);
}

// ── 4. 端点与默认端口：文档写的 /api/* 必须真的在 serve.mjs 里 ─────────────────
const serveSrc = read(project + '/viewer/serve.mjs');
const portMatch = serveSrc.match(/argValue\('--port',[^)]*\)\s*\?\?\s*(\d+)/);
const defaultPort = portMatch?.[1] ?? '';
check(Boolean(defaultPort), 'serve.mjs 默认端口可解析', defaultPort);
for (const doc of docFiles) {
  const text = read(doc);
  for (const m of text.matchAll(/\/api\/[a-z][a-z0-9/-]*/g)) {
    const route = m[0];
    check(serveSrc.includes(route), `端点存在 (${path.relative(repo, doc)})`, route);
  }
  for (const m of text.matchAll(/127\.0\.0\.1:(\d+)/g)) {
    check(m[1] === defaultPort, `文档端口与默认端口一致 (${path.relative(repo, doc)})`, `文档 ${m[1]} vs serve ${defaultPort}`);
  }
}

// ── 5. Drawing 类事实：skills 副本必须一致，数量声明必须和文件数一致 ────────────
const skillCanonical = path.join(repo, '.skill_install_html_ppt');
const skillCopies = [path.join(repo, '.agents/skills/html-ppt'), path.join(repo, 'agent/skills/html-ppt')];
const walk = (dir, base = dir, out = []) => {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, out);
    else out.push([path.relative(base, full).replaceAll('\\', '/'), full]);
  }
  return out;
};
const treeSig = (dir) => {
  const files = walk(dir).sort((a, b) => a[0].localeCompare(b[0]));
  const h = createHash('sha256');
  for (const [rel, full] of files) {
    h.update(rel + '\0');
    h.update(readFileSync(full));
    h.update('\0');
  }
  return { count: files.length, hash: h.digest('hex') };
};
if (existsSync(skillCanonical)) {
  const canon = treeSig(skillCanonical);
  for (const copy of skillCopies) {
    if (!existsSync(copy)) continue;
    const sig = treeSig(copy);
    check(sig.hash === canon.hash, `skill 副本与 ${path.basename(skillCanonical)} 一致`, `${path.relative(repo, copy)} (${sig.count} files)`);
  }
  const skillMd = read(path.join(skillCanonical, 'SKILL.md'));
  const count = (re) => Number(skillMd.match(re)?.[1] ?? -1);
  const actual = {
    themes: readdirSync(path.join(skillCanonical, 'assets/themes')).filter((f) => f.endsWith('.css')).length,
    decks: readdirSync(path.join(skillCanonical, 'templates/full-decks'), { withFileTypes: true }).filter((d) => d.isDirectory()).length,
    layouts: readdirSync(path.join(skillCanonical, 'templates/single-page')).filter((f) => f.endsWith('.html')).length,
    fx: readdirSync(path.join(skillCanonical, 'assets/animations/fx')).filter((f) => f.endsWith('.js') && f !== '_util.js').length,
  };
  check(count(/(\d+)\s*themes/) === actual.themes, 'SKILL.md 主题数', `${count(/(\d+)\s*themes/)} vs ${actual.themes}`);
  check(count(/(\d+)\s*full-deck templates/) === actual.decks, 'SKILL.md 完整模板数', `${count(/(\d+)\s*full-deck templates/)} vs ${actual.decks}`);
  check(count(/(\d+)\s*layouts/) === actual.layouts, 'SKILL.md 布局数', `${count(/(\d+)\s*layouts/)} vs ${actual.layouts}`);
  check(count(/(\d+)\s*canvas FX/) === actual.fx, 'SKILL.md FX 数', `${count(/(\d+)\s*canvas FX/)} vs ${actual.fx}`);
}

// ── 输出 ────────────────────────────────────────────────────────────────────
console.log(notes.join('\n'));
if (failures.length) {
  console.error('\n文档一致性失败 ' + failures.length + ' 项：\n' + failures.join('\n'));
  process.exit(1);
}
console.log('\n文档一致性：全部通过 (' + notes.length + ' 项)');
