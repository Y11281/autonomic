import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const file = process.argv[2];
if (!file) throw new Error('usage: node tools/dedup-glb.mjs <file.glb> [--write]');
const write = process.argv.includes('--write');
const input = await readFile(file);
if (input.readUInt32LE(0) !== 0x46546c67 || input.readUInt32LE(4) !== 2) throw new Error('not glTF 2.0');
const jsonLength = input.readUInt32LE(12);
if (input.readUInt32LE(16) !== 0x4e4f534a) throw new Error('first chunk is not JSON');
const document = JSON.parse(input.toString('utf8', 20, 20 + jsonLength));
const binHeader = 20 + jsonLength;
const binLength = input.readUInt32LE(binHeader);
if (input.readUInt32LE(binHeader + 4) !== 0x004e4942) throw new Error('second chunk is not BIN');
const binary = input.subarray(binHeader + 8, binHeader + 8 + binLength);
const before = { bytes: input.length, bufferViews: document.bufferViews?.length ?? 0, images: document.images?.length ?? 0, textures: document.textures?.length ?? 0 };

const uniqueViews = [];
const viewMap = new Map();
const viewHashes = new Map();
for (let i = 0; i < (document.bufferViews?.length ?? 0); i++) {
  const view = document.bufferViews[i];
  const bytes = binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const key = `${hash}:${view.byteStride ?? 0}:${view.target ?? 0}`;
  let index = viewHashes.get(key);
  if (index === undefined) {
    index = uniqueViews.length;
    viewHashes.set(key, index);
    uniqueViews.push({ view, bytes });
  }
  viewMap.set(i, index);
}
function remapBufferViews(value) {
  if (Array.isArray(value)) for (const item of value) remapBufferViews(item);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'bufferView' && typeof child === 'number') value[key] = viewMap.get(child);
      else remapBufferViews(child);
    }
  }
}
for (const [key, value] of Object.entries(document)) if (key !== 'bufferViews') remapBufferViews(value);
const chunks = [];
let offset = 0;
document.bufferViews = uniqueViews.map(({ view, bytes }) => {
  const aligned = (offset + 3) & ~3;
  if (aligned > offset) chunks.push(Buffer.alloc(aligned - offset));
  offset = aligned;
  chunks.push(bytes);
  const result = { ...view, byteOffset: offset, byteLength: bytes.length };
  offset += bytes.length;
  return result;
});
const outputBinary = Buffer.concat(chunks);
if (document.buffers?.[0]) document.buffers[0].byteLength = outputBinary.length;

const imageMap = new Map();
const uniqueImages = [];
const imageKeys = new Map();
for (let i = 0; i < (document.images?.length ?? 0); i++) {
  const image = document.images[i];
  const key = `${image.bufferView}:${image.mimeType ?? ''}`;
  let index = imageKeys.get(key);
  if (index === undefined) {
    index = uniqueImages.length;
    imageKeys.set(key, index);
    uniqueImages.push(image);
  }
  imageMap.set(i, index);
}
document.images = uniqueImages;
for (const texture of document.textures ?? []) {
  if (typeof texture.source === 'number') texture.source = imageMap.get(texture.source);
  if (texture.extensions) {
    for (const extension of Object.values(texture.extensions)) {
      if (extension && typeof extension === 'object' && typeof extension.source === 'number') extension.source = imageMap.get(extension.source);
    }
  }
}

const samplerMap = new Map();
const uniqueSamplers = [];
const samplerKeys = new Map();
for (let i = 0; i < (document.samplers?.length ?? 0); i++) {
  const sampler = document.samplers[i];
  const key = JSON.stringify(sampler);
  let index = samplerKeys.get(key);
  if (index === undefined) {
    index = uniqueSamplers.length;
    samplerKeys.set(key, index);
    uniqueSamplers.push(sampler);
  }
  samplerMap.set(i, index);
}
document.samplers = uniqueSamplers;
for (const texture of document.textures ?? []) if (typeof texture.sampler === 'number') texture.sampler = samplerMap.get(texture.sampler);

const textureMap = new Map();
const uniqueTextures = [];
const textureKeys = new Map();
for (let i = 0; i < (document.textures?.length ?? 0); i++) {
  const texture = document.textures[i];
  const key = JSON.stringify(texture);
  let index = textureKeys.get(key);
  if (index === undefined) {
    index = uniqueTextures.length;
    textureKeys.set(key, index);
    uniqueTextures.push(texture);
  }
  textureMap.set(i, index);
}
document.textures = uniqueTextures;
const textureProperties = new Set(['baseColorTexture', 'metallicRoughnessTexture', 'normalTexture', 'occlusionTexture', 'emissiveTexture', 'diffuseTexture', 'specularGlossinessTexture']);
function remapTextures(value) {
  if (Array.isArray(value)) for (const item of value) remapTextures(item);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (textureProperties.has(key) && child && typeof child.index === 'number') child.index = textureMap.get(child.index);
      else remapTextures(child);
    }
  }
}
for (const material of document.materials ?? []) remapTextures(material);

const jsonBytes = Buffer.from(JSON.stringify(document));
const paddedJson = Buffer.concat([jsonBytes, Buffer.alloc((4 - jsonBytes.length % 4) % 4, 0x20)]);
const paddedBinary = Buffer.concat([outputBinary, Buffer.alloc((4 - outputBinary.length % 4) % 4)]);
const output = Buffer.alloc(12);
output.writeUInt32LE(0x46546c67, 0);
output.writeUInt32LE(2, 4);
output.writeUInt32LE(12 + 8 + paddedJson.length + 8 + paddedBinary.length, 8);
const jsonHeader = Buffer.alloc(8);
jsonHeader.writeUInt32LE(paddedJson.length, 0);
jsonHeader.writeUInt32LE(0x4e4f534a, 4);
const binHeaderOut = Buffer.alloc(8);
binHeaderOut.writeUInt32LE(paddedBinary.length, 0);
binHeaderOut.writeUInt32LE(0x004e4942, 4);
const result = Buffer.concat([output, jsonHeader, paddedJson, binHeaderOut, paddedBinary]);
if (write) await writeFile(file, result);
console.log(JSON.stringify({ file, write, before, after: { bytes: result.length, bufferViews: document.bufferViews.length, images: document.images.length, textures: document.textures.length }, savedBytes: input.length - result.length }, null, 2));
