// GLB 结构勘察：解析 JSON chunk，输出节点树（name/extras/mesh→material 名/UV/贴图）。
// 用法: node tools/inspect-glb.mjs <file.glb> [--tree] [--roots]
import fs from 'node:fs';

const file = process.argv[2];
const partArg = process.argv.includes('--part') ? process.argv[process.argv.indexOf('--part') + 1] : null;
const mode = partArg ? 'part' : process.argv.includes('--tree') ? 'tree' : process.argv.includes('--roots') ? 'roots' : 'summary';
const buf = fs.readFileSync(file);
if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not GLB');
let off = 12;
let json = null;
while (off < buf.length) {
  const len = buf.readUInt32LE(off);
  const type = buf.readUInt32LE(off + 4);
  if (type === 0x4e4f534a) json = JSON.parse(buf.toString('utf8', off + 8, off + 8 + len));
  off += 8 + len;
}
if (!json) throw new Error('no JSON chunk');

const matName = (i) => (i == null ? '-' : (json.materials?.[i]?.name ?? `mat#${i}`));
const hasTex = (i) => {
  const m = json.materials?.[i];
  return !!(m?.pbrMetallicRoughness?.baseColorTexture || m?.extensions?.KHR_materials_unlit);
};
const meshInfo = (mi) => {
  const mesh = json.meshes?.[mi];
  if (!mesh) return [];
  return mesh.primitives.map((p) => {
    const m = json.materials?.[p.material];
    return {
      mat: matName(p.material),
      tex: hasTex(p.material),
      uv: p.attributes?.TEXCOORD_0 != null,
      verts: json.accessors?.[p.attributes?.POSITION]?.count ?? 0,
      color: m?.pbrMetallicRoughness?.baseColorFactor?.map((v) => +v.toFixed(3)),
      emissive: m?.emissiveFactor?.map((v) => +v.toFixed(3)),
    };
  });
};

if (mode === 'part') {
  const scene = json.scenes?.[json.scene ?? 0];
  let found = null;
  const find = (ni) => {
    const n = json.nodes[ni];
    if (String(n.extras?.partId ?? n.name) === partArg) { found = ni; return; }
    for (const c of n.children ?? []) { if (found == null) find(c); }
  };
  for (const r of scene?.nodes ?? []) { if (found == null) find(r); }
  if (found == null) { console.log('part not found: ' + partArg); process.exit(1); }
  const lines = [];
  const walk = (ni, depth) => {
    const n = json.nodes[ni];
    const info = n.mesh != null ? meshInfo(n.mesh).map((m) => `${m.mat}${m.tex ? '+tex' : ''}${m.uv ? '+uv' : ''} v=${m.verts} c=${JSON.stringify(m.color)} e=${JSON.stringify(m.emissive)}`).join(' | ') : '';
    lines.push(`${'  '.repeat(depth)}${n.name ?? '(unnamed)'}${n.extras?.linkName ? ` [link=${n.extras.linkName}]` : ''}${info ? ` :: ${info}` : ''}`);
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  walk(found, 0);
  console.log(lines.join('\n'));
} else if (mode === 'roots') {
  // factory.glb：列出所有带 partId 的根
  const scene = json.scenes?.[json.scene ?? 0];
  const out = [];
  const walk = (ni, depth) => {
    const n = json.nodes[ni];
    const pid = n.extras?.partId;
    if (pid) out.push({ partId: pid, name: n.name, packageId: n.extras?.packageId, depth });
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  for (const r of scene?.nodes ?? []) walk(r, 0);
  console.log(JSON.stringify({ file, partRoots: out.length, roots: out }, null, 1));
} else if (mode === 'tree') {
  const scene = json.scenes?.[json.scene ?? 0];
  const lines = [];
  const walk = (ni, depth) => {
    const n = json.nodes[ni];
    const info = n.mesh != null ? meshInfo(n.mesh).map((m) => `${m.mat}${m.tex ? '+tex' : ''}${m.uv ? '+uv' : ''}(${m.verts})`).join(',') : '';
    lines.push(`${'  '.repeat(depth)}${n.name ?? '(unnamed)'}${n.extras?.linkName ? ` [link=${n.extras.linkName}]` : ''}${n.extras?.partId ? ` [part=${n.extras.partId}]` : ''}${info ? ` :: ${info}` : ''}`);
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  for (const r of scene?.nodes ?? []) walk(r, 0);
  console.log(lines.join('\n'));
} else {
  const names = new Map();
  for (const n of json.nodes ?? []) {
    const key = `${n.name ?? '(unnamed)'}|${n.extras?.linkName ?? ''}`;
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  console.log(JSON.stringify({
    file,
    nodes: json.nodes?.length,
    meshes: json.meshes?.length,
    materials: (json.materials ?? []).map((m, i) => ({ i, name: m.name, tex: hasTex(i), emissive: m.emissiveFactor })),
    nodeNames: [...names.entries()].map(([k, c]) => `${k} x${c}`),
  }, null, 1));
}