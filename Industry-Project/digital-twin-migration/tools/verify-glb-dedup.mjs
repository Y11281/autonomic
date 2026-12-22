import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [beforeFile, afterFile, output = 'evidence/factory-dedup-verification.json'] = process.argv.slice(2);
if (!beforeFile || !afterFile) throw new Error('usage: node tools/verify-glb-dedup.mjs <before.glb> <after.glb> [report.json]');

async function parse(file) {
  const bytes = await readFile(file);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
  const binary = bytes.subarray(20 + jsonLength + 8);
  const viewBytes = view => binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const hash = value => createHash('sha256').update(value).digest('hex');
  const accessorHashes = (json.accessors ?? []).map(accessor => hash(viewBytes(json.bufferViews[accessor.bufferView])));
  const imageHashes = (json.images ?? []).map(image => hash(viewBytes(json.bufferViews[image.bufferView])));
  const materialImageHashes = (json.materials ?? []).map(material => {
    const hashes = [];
    const visit = value => {
      if (Array.isArray(value)) for (const item of value) visit(item);
      else if (value && typeof value === 'object') {
        if (typeof value.index === 'number' && typeof value.texCoord === 'number') {
          const texture = json.textures[value.index];
          hashes.push(imageHashes[texture.source]);
        }
        for (const child of Object.values(value)) visit(child);
      }
    };
    visit(material);
    return hashes;
  });
  const withoutTextureIndices = value => {
    if (Array.isArray(value)) return value.map(withoutTextureIndices);
    if (value && typeof value === 'object') {
      const result = {};
      for (const [key, child] of Object.entries(value)) {
        if (key === 'index' && typeof value.texCoord === 'number') continue;
        result[key] = withoutTextureIndices(child);
      }
      return result;
    }
    return value;
  };
  return {
    bytes,
    json,
    accessorHashes,
    materialImageHashes,
    materialsWithoutIndices: (json.materials ?? []).map(withoutTextureIndices),
  };
}

const before = await parse(beforeFile);
const after = await parse(afterFile);
const checks = {
  nodesIdentical: JSON.stringify(before.json.nodes) === JSON.stringify(after.json.nodes),
  meshesIdentical: JSON.stringify(before.json.meshes) === JSON.stringify(after.json.meshes),
  accessorPayloadsIdentical: JSON.stringify(before.accessorHashes) === JSON.stringify(after.accessorHashes),
  materialParametersIdentical: JSON.stringify(before.materialsWithoutIndices) === JSON.stringify(after.materialsWithoutIndices),
  materialImageContentIdentical: JSON.stringify(before.materialImageHashes) === JSON.stringify(after.materialImageHashes),
};
// pt_179 是工厂包里那台被精修过的链转运台：只有文件里真有这个根时才要求逐字一致。
// 单设备变体根本没有它，不能把它当失败条件，否则每个变体都被误判成红。
const before179 = (before.json.nodes ?? []).filter(node => node.extras?.partId === 'pt_179');
const after179 = (after.json.nodes ?? []).filter(node => node.extras?.partId === 'pt_179');
if (before179.length) checks.pt179RootsIdentical = JSON.stringify(before179) === JSON.stringify(after179) && before179.length === 1;
const report = {
  schema: 'digital-twin/glb-dedup-verification@1',
  generatedAt: new Date().toISOString(),
  before: { file: beforeFile, bytes: before.bytes.length, images: (before.json.images ?? []).length, textures: (before.json.textures ?? []).length },
  after: { file: afterFile, bytes: after.bytes.length, images: (after.json.images ?? []).length, textures: (after.json.textures ?? []).length },
  checks,
  ok: Object.values(checks).every(Boolean),
};
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
