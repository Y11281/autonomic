import { readFile, writeFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Read-only inputs. The sole output is evidence/validation.json; no browser is used.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'evidence', 'validation.json');
const report = {
  schemaVersion: 1,
  startedAt: new Date().toISOString(),
  status: 'running',
  hashAlgorithm: 'sha256',
  coordinateConvention: { units: 'metre', upAxis: 'Y', source: 'Source contract; not inferred from geometry' },
  tolerance: { absolute: 1e-5, relative: 2e-6 },
  inputs: {},
  counts: {},
  coverage: {},
  models: [],
  factory: null,
  archive: {
    inventory: 'data/raw-assets.json',
    verification: 'not-run; independent read-only command',
    command: `node "${path.join(root, 'tools', 'archive-assets.mjs')}" --verify`,
  },
  errors: [],
  warnings: [],
  limits: [
    'Structural integrity and source-ID coverage do not establish visual equivalence.',
    'No renderer, image/material fidelity, shader, lighting, texture decode, collision or behavior validation is performed.',
    'Source Object3D mesh counts are recorded, never compared directly with glTF mesh definitions: geometry reuse changes those counts.',
    'Triangle counts describe indexed/non-indexed primitives and EXT_mesh_gpu_instancing, not rendered pixels or visibility/occlusion.',
    'POSITION values and accessor bounds are checked with Float32 tolerance; manifest bounds are checked for finite ordered values only, not independently reconstructed world bounds.',
    'World-matrix equivalence is not sampled here. Recommended: compare composed factory/variant world matrices against the source Y-up metre world poses; source parenting is soft, not a reason to multiply parent poses twice.',
    'A static snapshot is expected; absence of animation is not a failure. Joint names do not prove articulation or controller parity.',
    'Raw-asset inventory existence/hash is checked here; archive contents and licensing are not certified. Run the independent archive --verify command.',
    'Compressed geometry is not decoded. Unsupported required extensions fail validation rather than silently being certified.',
    'Hashes describe bytes read during this run, not authenticity or a transactional snapshot; changed input files cause failure.',
  ],
};
const issue = (level, scope, code, message, details) => {
  report[level].push({ scope, code, message, ...(details === undefined ? {} : { details }) });
};
const error = (scope, code, message, details) => issue('errors', scope, code, message, details);
const warn = (scope, code, message, details) => issue('warnings', scope, code, message, details);
const check = (condition, scope, code, message, details) => {
  if (!condition) error(scope, code, message, details);
  return Boolean(condition);
};
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const text = (v) => typeof v === 'string' && v.length > 0;
const close = (a, b) => Math.abs(a - b) <= report.tolerance.absolute + report.tolerance.relative * Math.max(Math.abs(a), Math.abs(b));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const inputStates = new Map();

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function list(value, scope, field, required = false) {
  if (value === undefined && !required) return [];
  if (!check(Array.isArray(value), scope, 'array', `${field} must be an array`)) return [];
  return value;
}
function bounds(value, scope, allowNull = false) {
  if (allowNull && value === null) return true;
  return check(object(value) && vector(value.min, 3) && vector(value.max, 3)
    && value.min.every((v, i) => v <= value.max[i]), scope, 'bounds', 'Expected finite, ordered min/max VEC3 bounds', value);
}
function indexMap(items, field, scope) {
  const map = new Map();
  for (const [i, item] of items.entries()) {
    if (!check(object(item) && text(item[field]), `${scope}[${i}]`, 'id', `Missing or invalid ${field}`)) continue;
    if (map.has(item[field])) error(scope, 'duplicate-id', `Duplicate ${field}: ${item[field]}`);
    else map.set(item[field], item);
  }
  return map;
}
async function inputFile(relative) {
  requireValue(text(relative) && !path.isAbsolute(relative) && !relative.includes('\\'), 'Input must be a project-relative path');
  const absolute = path.resolve(root, relative);
  const local = path.relative(root, absolute);
  requireValue(local !== '..' && !local.startsWith(`..${path.sep}`) && !path.isAbsolute(local), 'Input path escapes migration root');
  const resolved = await realpath(absolute);
  const realRoot = await realpath(root);
  const realLocal = path.relative(realRoot, resolved);
  requireValue(realLocal !== '..' && !realLocal.startsWith(`..${path.sep}`) && !path.isAbsolute(realLocal), 'Input symlink escapes migration root');
  const before = await stat(resolved, { bigint: true });
  requireValue(before.isFile(), 'Input is not a regular file');
  const bytes = await readFile(resolved);
  const after = await stat(resolved, { bigint: true });
  requireValue(before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs, 'Input changed while being read');
  inputStates.set(absolute, { resolved, size: after.size, mtimeNs: after.mtimeNs, ctimeNs: after.ctimeNs });
  return { bytes, metadata: { file: relative, bytes: bytes.length, sha256: sha256(bytes) } };
}
async function jsonFile(relative) {
  try {
    const { bytes, metadata } = await inputFile(relative);
    report.inputs[relative] = metadata;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (e) {
    error(relative, 'input-json', e.message);
    return null;
  }
}

// glTF accessor layout includes 4-byte column padding for small-component matrices.
const componentTypes = new Map([
  [5120, { bytes: 1, read: (b, p) => b.readInt8(p) }],
  [5121, { bytes: 1, read: (b, p) => b.readUInt8(p) }],
  [5122, { bytes: 2, read: (b, p) => b.readInt16LE(p) }],
  [5123, { bytes: 2, read: (b, p) => b.readUInt16LE(p) }],
  [5125, { bytes: 4, read: (b, p) => b.readUInt32LE(p) }],
  [5126, { bytes: 4, read: (b, p) => b.readFloatLE(p) }],
]);
const dimensions = { SCALAR: [1, 1], VEC2: [1, 2], VEC3: [1, 3], VEC4: [1, 4], MAT2: [2, 2], MAT3: [3, 3], MAT4: [4, 4] };
function layout(type, size) {
  const [columns, rows] = dimensions[type];
  const columnBytes = columns > 1 ? Math.ceil(rows * size / 4) * 4 : rows * size;
  return { size: columns * columnBytes, offsets: Array.from({ length: columns * rows }, (_, i) => Math.floor(i / rows) * columnBytes + (i % rows) * size) };
}
function dataUri(uri) {
  requireValue(typeof uri === 'string' && /^data:/i.test(uri), 'External buffer/image URI is forbidden (only data: is allowed)');
  const comma = uri.indexOf(',');
  requireValue(comma >= 5, 'Malformed data URI');
  const body = uri.slice(comma + 1);
  if (/;base64$/i.test(uri.slice(0, comma))) {
    const encoded = decodeURIComponent(body);
    requireValue(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded), 'Malformed base64 data URI');
    return Buffer.from(encoded, 'base64');
  }
  // Percent-decoded bytes, not UTF-8 text (arbitrary binary data is valid here).
  const values = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '%') {
      requireValue(/^[0-9a-f]{2}$/i.test(body.slice(i + 1, i + 3)), 'Malformed data URI escape');
      values.push(parseInt(body.slice(i + 1, i + 3), 16)); i += 2;
    } else {
      requireValue(body.charCodeAt(i) < 128, 'Non-ASCII byte in data URI');
      values.push(body.charCodeAt(i));
    }
  }
  return Buffer.from(values);
}

async function validateGlb(file, scope) {
  const startErrors = report.errors.length;
  const result = { file, status: 'failed', bytes: null, sha256: null };
  try {
    requireValue(text(file) && file.toLowerCase().endsWith('.glb'), 'An exported entry must reference a .glb file');
    const { bytes, metadata } = await inputFile(file);
    Object.assign(result, metadata);
    requireValue(bytes.length >= 20, 'Truncated GLB header');
    requireValue(bytes.readUInt32LE(0) === 0x46546c67, 'Invalid glTF binary magic');
    requireValue(bytes.readUInt32LE(4) === 2, 'GLB version must be 2');
    requireValue(bytes.readUInt32LE(8) === bytes.length, 'GLB header length differs from actual bytes');
    const chunks = [];
    for (let offset = 12; offset < bytes.length;) {
      requireValue(offset + 8 <= bytes.length, 'Truncated GLB chunk header');
      const length = bytes.readUInt32LE(offset), type = bytes.readUInt32LE(offset + 4);
      requireValue(length % 4 === 0 && offset + 8 + length <= bytes.length, 'Misaligned or out-of-range GLB chunk');
      chunks.push({ type, offset: offset + 8, length });
      offset += 8 + length;
    }
    requireValue(chunks[0]?.type === 0x4e4f534a, 'First GLB chunk must be JSON');
    requireValue(chunks.filter((c) => c.type === 0x4e4f534a).length === 1, 'GLB must have exactly one JSON chunk');
    const bins = chunks.filter((c) => c.type === 0x004e4942);
    requireValue(bins.length <= 1, 'GLB has multiple BIN chunks');
    requireValue(!bins.length || chunks[1] === bins[0], 'BIN chunk must follow JSON');
    const jsonChunk = chunks[0];
    const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(jsonChunk.offset, jsonChunk.offset + jsonChunk.length)));
    requireValue(object(doc) && doc.asset?.version === '2.0', 'JSON asset.version must be 2.0');
    if (doc.asset.minVersion !== undefined) requireValue(doc.asset.minVersion === '2.0', 'Unsupported glTF minimum version');
    result.chunks = chunks.map(({ type, length }) => ({ type: `0x${type.toString(16)}`, bytes: length }));
    for (const c of chunks) if (![0x4e4f534a, 0x004e4942].includes(c.type)) warn(scope, 'unknown-chunk', `Unknown chunk 0x${c.type.toString(16)} ignored as permitted by glTF`);
    const arrays = {};
    for (const key of ['buffers', 'bufferViews', 'accessors', 'images', 'textures', 'samplers', 'materials', 'meshes', 'nodes', 'scenes', 'skins', 'animations', 'extensionsUsed', 'extensionsRequired']) arrays[key] = list(doc[key], scope, key);
    const { buffers, bufferViews, accessors, images, meshes, nodes, scenes } = arrays;
    // EXT_texture_webp is decoded natively by the delivery viewer (Three.js GLTFLoader + browser WebP).
    const supportedRequired = new Set(['EXT_texture_webp', 'EXT_mesh_gpu_instancing', 'KHR_mesh_quantization', 'KHR_materials_unlit', 'KHR_texture_transform', 'KHR_materials_clearcoat', 'KHR_materials_transmission', 'KHR_materials_ior', 'KHR_materials_specular', 'KHR_materials_sheen', 'KHR_materials_volume', 'KHR_materials_emissive_strength', 'KHR_materials_iridescence', 'KHR_materials_anisotropy', 'KHR_materials_dispersion']);
    result.extensionsUsed = arrays.extensionsUsed;
    result.extensionsRequired = arrays.extensionsRequired;
    for (const ext of arrays.extensionsRequired) {
      check(arrays.extensionsUsed.includes(ext), scope, 'extension-declaration', `Required extension not in extensionsUsed: ${ext}`);
      check(supportedRequired.has(ext), scope, 'unsupported-extension', `Unsupported required extension: ${ext}`);
    }
    const ref = (value, array, label) => {
      requireValue(integer(value) && value < array.length, `${label} index out of range: ${value}`);
      return array[value];
    };
    const bufferData = buffers.map((b, i) => {
      try {
        requireValue(object(b) && integer(b.byteLength, 1), `buffer[${i}] invalid byteLength`);
        let data;
        if (b.uri !== undefined) data = dataUri(b.uri);
        else {
          requireValue(i === 0 && bins.length === 1, `buffer[${i}] missing embedded BIN data`);
          data = bytes.subarray(bins[0].offset, bins[0].offset + bins[0].length);
          requireValue(data.length - b.byteLength >= 0 && data.length - b.byteLength <= 3, 'BIN length must equal buffer length plus at most 3 padding bytes');
          requireValue(data.subarray(b.byteLength).every((v) => v === 0), 'Nonzero BIN padding');
        }
        requireValue(data.length >= b.byteLength, `buffer[${i}] shorter than declared byteLength`);
        return data.subarray(0, b.byteLength);
      } catch (e) { error(scope, 'buffer', e.message); return null; }
    });
    if (bins.length && !buffers.some((b) => b && b.uri === undefined)) warn(scope, 'unused-bin', 'BIN chunk is not referenced by an embedded buffer');
    const views = bufferViews.map((v, i) => {
      try {
        requireValue(object(v), `bufferView[${i}] must be an object`);
        const b = ref(v.buffer, bufferData, `bufferView[${i}].buffer`);
        requireValue(b, `bufferView[${i}] has invalid backing buffer`);
        const offset = v.byteOffset ?? 0;
        requireValue(integer(offset) && integer(v.byteLength, 1) && Number.isSafeInteger(offset + v.byteLength) && offset + v.byteLength <= b.length, `bufferView[${i}] exceeds buffer range`);
        if (v.byteStride !== undefined) requireValue(integer(v.byteStride, 4) && v.byteStride <= 252 && v.byteStride % 4 === 0, `bufferView[${i}] illegal byteStride`);
        if (v.target !== undefined) requireValue([34962, 34963].includes(v.target), `bufferView[${i}] illegal target`);
        requireValue(!v.extensions?.EXT_meshopt_compression, 'EXT_meshopt_compression cannot be decoded by this validator');
        return { data: b.subarray(offset, offset + v.byteLength), offset, stride: v.byteStride, target: v.target };
      } catch (e) { error(scope, 'buffer-view', e.message); return null; }
    });
    const decoded = accessors.map((a, i) => {
      try {
        const label = `accessor[${i}]`;
        requireValue(object(a) && componentTypes.has(a.componentType) && Object.hasOwn(dimensions, a.type) && integer(a.count, 1), `${label} invalid type/componentType/count`);
        const component = componentTypes.get(a.componentType), shape = layout(a.type, component.bytes);
        if (a.normalized !== undefined) requireValue(typeof a.normalized === 'boolean' && (!a.normalized || [5120, 5121, 5122, 5123].includes(a.componentType)), `${label} invalid normalized flag`);
        for (const k of ['min', 'max']) if (a[k] !== undefined) requireValue(vector(a[k], shape.offsets.length), `${label}.${k} must contain finite components`);
        if (a.min && a.max) requireValue(a.min.every((v, j) => v <= a.max[j]), `${label} inverted bounds`);
        const offset = a.byteOffset ?? 0;
        requireValue(integer(offset) && offset % component.bytes === 0, `${label} invalid/alignment byteOffset`);
        let view = null, stride = shape.size;
        if (a.bufferView !== undefined) {
          view = ref(a.bufferView, views, `${label}.bufferView`);
          requireValue(view, `${label} references an invalid bufferView`);
          stride = view.stride ?? shape.size;
          requireValue(stride >= shape.size && stride % component.bytes === 0 && (view.offset + offset) % component.bytes === 0, `${label} invalid stride/alignment`);
          if (a.type.startsWith('MAT')) requireValue((view.offset + offset) % 4 === 0, `${label} matrix columns not 4-byte aligned`);
          const end = offset + (a.count - 1) * stride + shape.size;
          requireValue(Number.isSafeInteger(end) && end <= view.data.length, `${label} exceeds its bufferView`);
        } else requireValue(offset === 0, `${label} cannot have byteOffset without bufferView`);
        let sparse = null;
        if (a.sparse !== undefined) {
          const s = a.sparse;
          requireValue(object(s) && integer(s.count, 1) && s.count <= a.count && object(s.indices) && object(s.values), `${label} invalid sparse accessor`);
          requireValue([5121, 5123, 5125].includes(s.indices.componentType), `${label} invalid sparse index componentType`);
          const iv = ref(s.indices.bufferView, views, `${label}.sparse.indices`), vv = ref(s.values.bufferView, views, `${label}.sparse.values`);
          requireValue(iv && vv && iv.stride === undefined && vv.stride === undefined && iv.target === undefined && vv.target === undefined, `${label} invalid sparse bufferViews`);
          const ic = componentTypes.get(s.indices.componentType), io = s.indices.byteOffset ?? 0, vo = s.values.byteOffset ?? 0;
          requireValue(integer(io) && integer(vo) && io % ic.bytes === 0 && vo % component.bytes === 0 && (iv.offset + io) % ic.bytes === 0 && (vv.offset + vo) % component.bytes === 0, `${label} sparse offset/alignment invalid`);
          if (a.type.startsWith('MAT')) requireValue((vv.offset + vo) % 4 === 0, `${label} sparse matrix alignment invalid`);
          requireValue(io + s.count * ic.bytes <= iv.data.length && vo + s.count * shape.size <= vv.data.length, `${label} sparse data out of range`);
          sparse = new Map();
          let previous = -1;
          for (let j = 0; j < s.count; j++) {
            const index = ic.read(iv.data, io + j * ic.bytes);
            requireValue(index > previous && index < a.count, `${label} sparse indices must be strictly increasing and in range`);
            sparse.set(index, vo + j * shape.size); previous = index;
          }
          sparse = { indices: sparse, view: vv };
        }
        return {
          definition: a, view, offset, stride, components: shape.offsets.length,
          read(index, componentIndex) {
            if (sparse?.indices.has(index)) return component.read(sparse.view.data, sparse.indices.get(index) + shape.offsets[componentIndex]);
            return view ? component.read(view.data, offset + index * stride + shape.offsets[componentIndex]) : 0;
          },
        };
      } catch (e) { error(scope, 'accessor', `accessor[${i}]: ${e.message}`); return null; }
    });
    let imageBytes = 0;
    for (const [i, image] of images.entries()) {
      try {
        requireValue(object(image) && (image.uri !== undefined) !== (image.bufferView !== undefined), `image[${i}] must have exactly one URI or bufferView`);
        if (image.uri !== undefined) imageBytes += dataUri(image.uri).length;
        else {
          const view = ref(image.bufferView, views, `image[${i}].bufferView`);
          requireValue(view && text(image.mimeType), `image[${i}] invalid bufferView or missing MIME type`);
          imageBytes += view.data.length;
        }
      } catch (e) { error(scope, 'image', e.message); }
    }
    // Every POSITION accessor is scanned once, including sparse substitutions.
    const positionResults = new Map(), indexResults = new Map();
    function inspectPosition(index) {
      if (positionResults.has(index)) return positionResults.get(index);
      const a = ref(index, decoded, 'POSITION');
      requireValue(a && a.definition.type === 'VEC3', 'POSITION requires a valid VEC3 accessor');
      const d = a.definition;
      requireValue(d.componentType === 5126 || (arrays.extensionsUsed.includes('KHR_mesh_quantization') && [5120, 5121, 5122, 5123].includes(d.componentType)), 'Unsupported POSITION component type');
      requireValue(vector(d.min, 3) && vector(d.max, 3), 'POSITION accessor must declare finite min/max VEC3');
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < d.count; i++) for (let c = 0; c < 3; c++) {
        const v = a.read(i, c);
        requireValue(Number.isFinite(v), `POSITION accessor[${index}] contains NaN/Infinity at vertex ${i}`);
        min[c] = Math.min(min[c], v); max[c] = Math.max(max[c], v);
      }
      requireValue(min.every((v, c) => close(v, d.min[c])) && max.every((v, c) => close(v, d.max[c])), `POSITION accessor[${index}] declared bounds differ from decoded values`);
      const found = { accessor: index, count: d.count, min, max };
      positionResults.set(index, found);
      return found;
    }
    const primitiveStats = meshes.map((mesh, mi) => {
      const stats = { primitives: 0, triangles: 0 };
      if (!check(object(mesh) && Array.isArray(mesh.primitives) && mesh.primitives.length > 0, scope, 'mesh', `mesh[${mi}] requires nonempty primitives`)) return stats;
      for (const [pi, p] of mesh.primitives.entries()) {
        try {
          const label = `mesh[${mi}].primitive[${pi}]`;
          requireValue(object(p) && object(p.attributes), `${label} missing attributes`);
          requireValue(!p.extensions?.KHR_draco_mesh_compression, `${label} Draco cannot be decoded by this validator`);
          const position = inspectPosition(p.attributes.POSITION);
          for (const [semantic, index] of Object.entries(p.attributes)) {
            const a = ref(index, decoded, `${label}.${semantic}`);
            requireValue(a && a.definition.count === position.count, `${label}.${semantic} count differs from POSITION or accessor is invalid`);
            requireValue(a.view === null || (a.view.offset + a.offset) % 4 === 0 && a.stride % 4 === 0, `${label}.${semantic} vertex attribute alignment must be 4 bytes`);
          }
          let count = position.count;
          if (p.indices !== undefined) {
            const a = ref(p.indices, decoded, `${label}.indices`);
            requireValue(a && a.definition.type === 'SCALAR' && [5121, 5123, 5125].includes(a.definition.componentType) && !a.definition.normalized && a.view?.stride === undefined, `${label} invalid index accessor`);
            if (!indexResults.has(p.indices)) {
              let max = -1;
              for (let j = 0; j < a.definition.count; j++) max = Math.max(max, a.read(j, 0));
              indexResults.set(p.indices, max);
            }
            requireValue(indexResults.get(p.indices) < position.count, `${label} vertex index out of range`);
            count = a.definition.count;
          }
          const mode = p.mode ?? 4;
          requireValue(integer(mode) && mode <= 6, `${label} invalid primitive mode`);
          if (mode === 4) requireValue(count % 3 === 0, `${label} TRIANGLES count not divisible by 3`);
          if (mode === 1) requireValue(count % 2 === 0, `${label} LINES count not divisible by 2`);
          if (p.material !== undefined) ref(p.material, arrays.materials, `${label}.material`);
          for (const target of list(p.targets, scope, `${label}.targets`)) for (const index of Object.values(target)) {
            const a = ref(index, decoded, `${label}.target`);
            requireValue(a && a.definition.count === position.count, `${label} morph target accessor invalid`);
          }
          stats.primitives++;
          stats.triangles += mode === 4 ? count / 3 : [5, 6].includes(mode) ? Math.max(0, count - 2) : 0;
        } catch (e) { error(scope, 'primitive', e.message); }
      }
      return stats;
    });
    const parents = new Array(nodes.length).fill(-1), children = nodes.map(() => []), multiplicities = nodes.map(() => 1);
    const instanceExtension = { nodes: 0, instances: 0 };
    for (const [i, n] of nodes.entries()) {
      try {
        requireValue(object(n), `node[${i}] must be an object`);
        if (n.mesh !== undefined) ref(n.mesh, meshes, `node[${i}].mesh`);
        if (n.skin !== undefined) ref(n.skin, arrays.skins, `node[${i}].skin`);
        if (n.matrix !== undefined) {
          requireValue(vector(n.matrix, 16), `node[${i}] nonfinite/invalid matrix`);
          requireValue(n.translation === undefined && n.rotation === undefined && n.scale === undefined, `node[${i}] has both matrix and TRS`);
        }
        for (const [key, size] of [['translation', 3], ['rotation', 4], ['scale', 3]]) if (n[key] !== undefined) requireValue(vector(n[key], size), `node[${i}] invalid ${key}`);
        if (n.rotation) requireValue(close(Math.hypot(...n.rotation), 1), `node[${i}] rotation quaternion is not normalized`);
        for (const child of list(n.children, scope, `node[${i}].children`)) {
          ref(child, nodes, `node[${i}].children`);
          requireValue(child !== i && parents[child] === -1, `node[${i}] self-child or repeated/multiple parent for node[${child}]`);
          parents[child] = i; children[i].push(child);
        }
        const ext = n.extensions?.EXT_mesh_gpu_instancing;
        if (ext !== undefined) {
          requireValue(arrays.extensionsUsed.includes('EXT_mesh_gpu_instancing'), 'Undeclared EXT_mesh_gpu_instancing');
          requireValue(n.mesh !== undefined && object(ext.attributes) && Object.keys(ext.attributes).length > 0, `node[${i}] invalid GPU instancing attributes`);
          let count;
          for (const [semantic, index] of Object.entries(ext.attributes)) {
            const a = ref(index, decoded, `node[${i}].instancing.${semantic}`);
            requireValue(a && (count === undefined || count === a.definition.count), `node[${i}] inconsistent instance accessor counts`);
            if (['TRANSLATION', 'SCALE', 'ROTATION'].includes(semantic)) {
              requireValue(a.definition.type === (semantic === 'ROTATION' ? 'VEC4' : 'VEC3'), `node[${i}] wrong instance ${semantic} type`);
              for (let j = 0; j < a.definition.count; j++) for (let k = 0; k < a.components; k++) requireValue(Number.isFinite(a.read(j, k)), `node[${i}] nonfinite instance transform`);
            }
            count = a.definition.count;
          }
          multiplicities[i] = count; instanceExtension.nodes++; instanceExtension.instances += count;
        }
      } catch (e) { error(scope, 'node', `node[${i}]: ${e.message}`); }
    }
    // Check cycles even in orphaned nodes, without recursion or a depth limit.
    const colors = new Uint8Array(nodes.length);
    for (let i = 0; i < nodes.length; i++) {
      if (colors[i]) continue;
      const stack = [[i, false]];
      while (stack.length) {
        const [node, leaving] = stack.pop();
        if (leaving) { colors[node] = 2; continue; }
        if (colors[node] === 1) { error(scope, 'node-cycle', `Cycle at node[${node}]`); continue; }
        if (colors[node] === 2) continue;
        colors[node] = 1; stack.push([node, true]);
        for (const child of children[node]) stack.push([child, false]);
      }
    }
    const sceneRoots = scenes.map((scene, i) => {
      const roots = list(scene?.nodes, scope, `scene[${i}].nodes`, true), valid = [];
      const seen = new Set();
      for (const n of roots) {
        try {
          ref(n, nodes, `scene[${i}].nodes`);
          requireValue(parents[n] === -1 && !seen.has(n), `scene[${i}] node[${n}] is not a unique root`);
          seen.add(n); valid.push(n);
        } catch (e) { error(scope, 'scene-root', e.message); }
      }
      return valid;
    });
    const sceneIndex = doc.scene ?? 0;
    if (doc.scene === undefined) warn(scope, 'default-scene', 'No default scene declared; inspecting scene 0');
    ref(sceneIndex, scenes, 'default scene');
    const roots = sceneRoots[sceneIndex];
    requireValue(roots.length > 0, 'Default scene has no root nodes');
    const reachable = new Set(), depths = new Map(), stack = roots.map((n) => [n, 0]);
    while (stack.length) {
      const [n, depth] = stack.pop();
      if (reachable.has(n)) continue;
      reachable.add(n); depths.set(n, depth);
      for (const child of children[n]) stack.push([child, depth + 1]);
    }
    let meshNodes = 0, primitiveNodes = 0, renderedPrimitiveInstances = 0, triangles = 0;
    for (const n of reachable) if (integer(nodes[n]?.mesh) && primitiveStats[nodes[n].mesh]) {
      const s = primitiveStats[nodes[n].mesh];
      meshNodes++; primitiveNodes += s.primitives;
      renderedPrimitiveInstances += s.primitives * multiplicities[n]; triangles += s.triangles * multiplicities[n];
    }
    result.counts = {
      buffers: buffers.length, bufferViews: bufferViews.length, accessors: accessors.length,
      images: images.length, embeddedImageBytes: imageBytes, materials: arrays.materials.length,
      nodes: nodes.length, reachableNodes: reachable.size, scenes: scenes.length, rootNodes: roots.length,
      meshDefinitions: meshes.length, primitiveDefinitions: primitiveStats.reduce((n, s) => n + s.primitives, 0),
      meshNodes, primitiveNodes, renderedPrimitiveInstances, triangles,
      positionAccessorsScanned: positionResults.size, positionVerticesScanned: [...positionResults.values()].reduce((n, a) => n + a.count, 0),
      animations: arrays.animations.length, skins: arrays.skins.length, gpuInstancing: instanceExtension,
    };
    result.positionBounds = [...positionResults.values()];
    result.rootNodes = roots.map((i) => ({ index: i, name: nodes[i]?.name ?? null, partId: nodes[i]?.extras?.partId ?? null }));
    result.animationExpectation = arrays.animations.length ? 'animations-present; not validated' : 'static snapshot; no animation expected';
    if (arrays.animations.length || arrays.skins.length) warn(scope, 'dynamic-data', 'Animation/skin data present; deformation and playback are outside this static validator');
    if (reachable.size !== nodes.length) warn(scope, 'unreachable-nodes', `${nodes.length - reachable.size} nodes are outside the default scene`);
    check(meshNodes > 0, scope, 'empty-export', 'Exported GLB has no reachable mesh nodes');
    result.status = report.errors.length === startErrors ? 'passed' : 'failed';
    return { result, nodes, children, reachable, roots, depths };
  } catch (e) {
    error(scope, 'glb', e.message);
    return { result, nodes: [], children: [], reachable: new Set(), roots: [], depths: new Map() };
  }
}

function checkDeclaredStats(entry, actual, scope) {
  check(integer(entry.meshes), scope, 'manifest-meshes', 'Manifest meshes must be a nonnegative integer');
  check(integer(entry.triangles), scope, 'manifest-triangles', 'Manifest triangles must be a nonnegative integer');
  bounds(entry.bounds, scope, entry.status === 'no-geometry');
  actual.declaredSourceStats = { object3DMeshes: entry.meshes ?? null, triangles: entry.triangles ?? null, bounds: entry.bounds ?? null };
  if (entry.bytes !== undefined) check(integer(entry.bytes) && entry.bytes === actual.bytes, scope, 'byte-count', 'Manifest bytes differ from file bytes', { declared: entry.bytes, actual: actual.bytes });
  if (actual.counts && integer(entry.triangles) && entry.triangles !== actual.counts.triangles) warn(scope, 'triangle-count', 'Source geometry triangle statistic differs from glTF drawn primitives (material groups/draw ranges may differ)', { source: entry.triangles, gltf: actual.counts.triangles });
}
function descendants(glb, roots) {
  const found = new Set(), stack = [...roots];
  while (stack.length) {
    const i = stack.pop();
    if (found.has(i)) continue;
    found.add(i);
    stack.push(...(glb.children[i] || []));
  }
  return found;
}
function effectiveHidden(part, parts) {
  const visited = new Set();
  for (let p = part; p && !visited.has(p.id); p = parts.get(p.parent)) {
    if (p.visible === false) return true;
    visited.add(p.id);
  }
  return false;
}

async function main() {
  const [scene, catalog, manifest, raw] = await Promise.all([
    jsonFile('source/scene.json'), jsonFile('source/catalog.json'), jsonFile('data/manifest.json'), jsonFile('data/raw-assets.json'),
  ]);
  report.archive.inventoryPresent = Boolean(report.inputs['data/raw-assets.json']);
  if (raw) {
    const assets = list(raw.assets, 'data/raw-assets.json', 'assets', true);
    report.archive.inventoryRecords = assets.length;
    report.archive.listedBytes = assets.every((a) => integer(a?.bytes)) ? assets.reduce((n, a) => n + a.bytes, 0) : null;
    report.archive.sha256 = report.inputs['data/raw-assets.json'].sha256;
  }
  if (scene === null || catalog === null || manifest === null) return;
  const parts = list(scene.parts, 'source/scene.json', 'parts', true);
  const packages = list(catalog, 'source/catalog.json', 'catalog', true);
  const models = list(manifest.models, 'manifest', 'models', true);
  const instances = list(manifest.instances, 'manifest', 'instances', true);
  const sourceMap = indexMap(parts, 'id', 'source.parts'), packageMap = indexMap(packages, 'id', 'source.catalog');
  const modelMap = indexMap(models, 'key', 'manifest.models'), instanceMap = indexMap(instances, 'id', 'manifest.instances');
  check(parts.length === 353, 'source', 'source-count', 'Expected 353 source instances', parts.length);
  check(packages.length === 41, 'source', 'catalog-count', 'Expected 41 default catalog packages', packages.length);
  if (manifest.sourceObjects !== undefined) check(manifest.sourceObjects === parts.length, 'manifest', 'source-count', 'sourceObjects differs from scene.parts length');
  if (manifest.units !== undefined) check(['metre', 'meter', 'm'].includes(manifest.units), 'manifest', 'units', 'Expected metre world units');
  if (manifest.upAxis !== undefined) check(manifest.upAxis === 'Y', 'manifest', 'up-axis', 'Expected Y-up');
  for (const f of list(manifest.failures, 'manifest', 'failures')) error('manifest', 'export-failure', 'Exporter reported a failure', f);
  for (const d of list(manifest.differences, 'manifest', 'differences')) warn('manifest', 'export-difference', 'Exporter reported a source/export difference', d);
  const missingIds = [...sourceMap.keys()].filter((id) => !instanceMap.has(id));
  const extraIds = [...instanceMap.keys()].filter((id) => !sourceMap.has(id));
  report.coverage.instances = { expected: parts.length, actual: instances.length, unique: instanceMap.size, missingIds, extraIds };
  check(!missingIds.length && !extraIds.length && instances.length === parts.length, 'instances', 'coverage', 'Manifest instance IDs must cover exactly the source IDs', { missingIds, extraIds });
  const catalogModels = models.filter((m) => m?.kind === 'catalog');
  const catalogCoverage = new Map();
  for (const m of catalogModels) {
    const entries = catalogCoverage.get(m.packageId) || [];
    entries.push(m.key); catalogCoverage.set(m.packageId, entries);
  }
  report.coverage.catalog = { expected: packages.length, actual: catalogModels.length, packages: [] };
  for (const pkg of packageMap.values()) {
    const keys = catalogCoverage.get(pkg.id) || [];
    check(keys.length === 1, 'catalog', 'coverage', `Expected exactly one default catalog entry for ${pkg.id}`, keys);
    report.coverage.catalog.packages.push({ packageId: pkg.id, keys, status: keys.length === 1 ? modelMap.get(keys[0])?.status : 'invalid' });
  }
  for (const id of catalogCoverage.keys()) check(packageMap.has(id), 'catalog', 'unknown-package', `Unknown catalog package: ${id}`);
  const files = new Set();
  for (const m of modelMap.values()) {
    const scope = `model:${m.key}`, startErrors = report.errors.length;
    check(['catalog', 'variants'].includes(m.kind), scope, 'kind', 'Model kind must be catalog or variants');
    check(['exported', 'no-geometry'].includes(m.status), scope, 'status', 'Model status must be exported or no-geometry');
    check(text(m.sourceId), scope, 'source-id', 'Model sourceId is required');
    if (m.kind === 'variants') check(sourceMap.has(m.sourceId), scope, 'source-id', 'Variant sourceId is not in source scene');
    if (m.packageId != null) check(packageMap.has(m.packageId), scope, 'package-id', 'Model packageId is not in source catalog');
    const joints = list(m.joints, scope, 'joints', true);
    indexMap(joints, 'name', `${scope}.joints`);
    const expectedJoints = packageMap.get(m.packageId)?.geometry?.joints || [];
    for (const joint of expectedJoints) check(joints.some((j) => j?.name === joint.name && j?.link === joint.link && j?.type === joint.type), scope, 'joint-coverage', `Missing/changed source joint ${joint.name} -> ${joint.link}`);
    const entry = { key: m.key, kind: m.kind, packageId: m.packageId ?? null, sourceId: m.sourceId, exportStatus: m.status, joints: [] };
    for (const [i, j] of joints.entries()) {
      check(object(j) && text(j.link) && text(j.name) && text(j.type), scope, 'joint', `Invalid joint[${i}] metadata`);
      if (j?.axis !== undefined) check(vector(j.axis, 3) && Math.hypot(...j.axis) > 0, scope, 'joint-axis', `Joint[${i}] axis must be finite and nonzero`);
    }
    if (m.status === 'no-geometry') {
      check(m.file == null && m.meshes === 0 && m.triangles === 0 && (m.bytes === undefined || m.bytes === 0), scope, 'no-geometry', 'no-geometry must have no GLB file and zero meshes/triangles/bytes');
      bounds(m.bounds, scope, true);
      warn(scope, 'no-geometry', 'Catalog/instance coverage retained; no GLB, root or joint nodes can be verified');
      entry.rootCheck = 'not-applicable: no-geometry';
      entry.joints = joints.map((j) => ({ name: j?.name, link: j?.link, status: 'not-checked: no-geometry' }));
    } else if (m.status === 'exported') {
      check(integer(m.bytes, 1), scope, 'manifest-bytes', 'Exported model requires positive bytes');
      check(integer(m.meshes, 1), scope, 'manifest-meshes', 'Exported model requires positive source mesh count');
      if (files.has(m.file)) warn(scope, 'shared-file', `Multiple model keys reference ${m.file}`);
      files.add(m.file);
      const glb = await validateGlb(m.file, scope);
      entry.glb = glb.result;
      checkDeclaredStats(m, glb.result, scope);
      const roots = glb.roots.filter((i) => glb.nodes[i]?.extras?.partId === m.sourceId || glb.nodes[i]?.name === m.sourceId);
      check(roots.length === 1, scope, 'model-root', `Expected one active scene root for sourceId ${m.sourceId}`, { found: roots, sceneRoots: glb.result.rootNodes });
      entry.rootCheck = { sourceId: m.sourceId, indices: roots };
      const subtree = descendants(glb, roots);
      for (const joint of joints) {
        const indices = [...subtree].filter((i) => glb.nodes[i]?.name === joint?.link);
        check(indices.length > 0, scope, 'joint-link-node', `Missing named link node for joint ${joint?.name}: ${joint?.link}`);
        if (indices.length > 1) warn(scope, 'ambiguous-joint-link', `Multiple nodes named ${joint?.link}`, indices);
        entry.joints.push({ name: joint?.name, link: joint?.link, nodes: indices, status: indices.length ? 'found' : 'missing' });
      }
    }
    entry.status = report.errors.length === startErrors ? 'passed' : 'failed';
    report.models.push(entry);
  }
  for (const inst of instanceMap.values()) {
    const scope = `instance:${inst.id}`, src = sourceMap.get(inst.id), model = modelMap.get(inst.modelKey);
    check(Boolean(model), scope, 'model-reference', `Unknown modelKey: ${inst.modelKey}`);
    check(typeof inst.hidden === 'boolean', scope, 'hidden-flag', 'Instance hidden must be boolean');
    if (src) {
      check(src.type === inst.type, scope, 'type', 'Instance type differs from source');
      check(inst.hidden === effectiveHidden(src, sourceMap), scope, 'hidden-flag', 'Hidden flag differs from source visible=false / ancestor visibility');
      if (model) check((src.packageId ?? null) === (model.packageId ?? null), scope, 'package-reference', 'Instance model package differs from source');
    }
  }
  if (check(object(manifest.factory), 'factory', 'missing-factory', 'Manifest must contain the final factory entry')) {
    const f = manifest.factory;
    check(f.file === 'models/factory.glb', 'factory', 'factory-file', 'Expected models/factory.glb');
    const glb = await validateGlb(f.file, 'factory');
    report.factory = glb.result;
    checkDeclaredStats(f, glb.result, 'factory');
    const partNodes = new Map();
    for (const index of glb.reachable) {
      const id = glb.nodes[index]?.extras?.partId;
      if (id === undefined) continue;
      check(text(id), 'factory', 'part-id', `Invalid node[${index}] partId`);
      const entries = partNodes.get(id) || [];
      entries.push({ index, name: glb.nodes[index].name ?? null, depth: glb.depths.get(index) });
      partNodes.set(id, entries);
    }
    const expected = [...sourceMap.values()].filter((p) => !effectiveHidden(p, sourceMap));
    const missing = expected.filter((p) => !partNodes.has(p.id)).map((p) => p.id);
    const extra = [...partNodes.keys()].filter((id) => !sourceMap.has(id));
    const duplicates = [...partNodes].filter(([, entries]) => entries.length !== 1).map(([id, entries]) => ({ id, nodes: entries }));
    const hiddenPresent = [...partNodes.keys()].filter((id) => sourceMap.has(id) && effectiveHidden(sourceMap.get(id), sourceMap));
    check(!missing.length, 'factory', 'part-coverage', 'Factory hierarchy is missing nonhidden source partIds (including no-geometry containers)', missing);
    check(!extra.length, 'factory', 'unknown-parts', 'Factory contains unknown source partIds', extra);
    check(!duplicates.length, 'factory', 'duplicate-parts', 'Factory contains repeated partId roots', duplicates);
    check(!hiddenPresent.length, 'factory', 'hidden-parts', 'Factory contains effectively hidden source partIds', hiddenPresent);
    report.coverage.factory = {
      expectedNonhidden: expected.length, foundPartIds: partNodes.size, missing, extra, duplicates, hiddenPresent,
      matching: expected.filter((p) => partNodes.has(p.id)).map((p) => ({ id: p.id, nodes: partNodes.get(p.id) })),
      search: 'Default-scene top-level roots AND all descendants; node.extras.partId, not name-only guesses',
    };
  }
  report.counts = {
    sourceInstances: parts.length, sourceUniqueIds: sourceMap.size, sourceCatalogPackages: packages.length,
    manifestInstances: instances.length, uniqueInstanceIds: instanceMap.size, models: models.length,
    catalogModels: catalogModels.length, variantModels: models.filter((m) => m?.kind === 'variants').length,
    exportedModels: models.filter((m) => m?.status === 'exported').length,
    noGeometryModels: models.filter((m) => m?.status === 'no-geometry').length,
    hiddenInstances: [...sourceMap.values()].filter((p) => effectiveHidden(p, sourceMap)).length,
    validatedModelFiles: report.models.filter((m) => m.glb?.sha256).length,
  };
}

try {
  await main();
} catch (e) {
  error('validator', 'unexpected', e.stack || e.message);
}
for (const [absolute, saved] of inputStates) {
  try {
    const resolved = await realpath(absolute), current = await stat(resolved, { bigint: true });
    check(resolved === saved.resolved && current.size === saved.size && current.mtimeNs === saved.mtimeNs && current.ctimeNs === saved.ctimeNs,
      path.relative(root, absolute), 'input-changed', 'Input changed during validation; rerun after export finishes');
  } catch (e) { error(path.relative(root, absolute), 'input-changed', e.message); }
}
report.status = report.errors.length ? 'failed' : 'passed';
report.finishedAt = new Date().toISOString();
report.counts.errors = report.errors.length;
report.counts.warnings = report.warnings.length;
try {
  // Do not create directories or any secondary output, even on missing manifest.
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ status: report.status, evidence: output, counts: report.counts }));
} catch (e) {
  console.error(`Cannot write ${output}: ${e.message}`);
  process.exitCode = 1;
}
if (report.errors.length) {
  console.error(JSON.stringify(report.errors));
  process.exitCode = 1;
}
