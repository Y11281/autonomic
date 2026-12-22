//  dump GLB 每个 mesh 节点的 顶点数/材质索引/baseColorFactor/父链（定位灯帽与光电眼）
import { readFileSync } from 'node:fs';
const file = process.argv[2];
const filter = process.argv[3] ? Number(process.argv[3]) : null; // 只看某顶点数
const buf = readFileSync(file);
let off = 12, json = null;
while (off < buf.length) {
  const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4);
  if (type === 0x4e4f534a) json = JSON.parse(buf.toString('utf8', off + 8, off + 8 + len));
  off += 8 + len;
}
const parent = new Array(json.nodes.length).fill(-1);
json.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => { parent[c] = i; }));
const chain = (i) => { const out = []; let cur = i; while (cur >= 0) { out.unshift(json.nodes[cur].name ?? '(unnamed)'); cur = parent[cur]; } return out.join('/'); };
json.nodes.forEach((n, i) => {
  if (n.mesh == null) return;
  const m = json.meshes[n.mesh];
  for (const p of m.primitives) {
    const acc = json.accessors[p.attributes.POSITION];
    const mat = json.materials?.[p.material];
    const bcf = mat?.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1];
    if (filter != null && acc.count !== filter) continue;
    console.log(`v${acc.count} mat#${p.material} bcf=[${bcf.slice(0, 3).map((x) => +x.toFixed(4)).join(',')}] node=${chain(i)} extras=${JSON.stringify(n.extras ?? {})}`);
  }
});