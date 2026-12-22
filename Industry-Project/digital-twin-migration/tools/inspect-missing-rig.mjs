// 勘察：pt_158/319..322 push-button cap 缺失、pt_2 flex-conveyor 未注册的原因
import { readFileSync } from 'node:fs';
const man = JSON.parse(readFileSync('data/manifest.json', 'utf8'));
const instances = man.instances || man.scene?.instances || [];
console.log('manifest top keys:', Object.keys(man));
const ids = ['pt_156', 'pt_157', 'pt_158', 'pt_319', 'pt_320', 'pt_321', 'pt_322', 'pt_2'];
for (const id of ids) {
  const it = instances.find((x) => x.id === id);
  if (!it) { console.log(id, 'NOT IN MANIFEST'); continue; }
  console.log(id, JSON.stringify({ packageId: it.packageId, variant: it.variant, glb: it.glb, model: it.model, params: it.params }));
}
// 所有 push-button / flex-conveyor 实例
for (const pkg of ['dt.push-button', 'dt.flex-conveyor']) {
  const list = instances.filter((x) => x.packageId === pkg);
  console.log(pkg, 'instances:', list.map((x) => `${x.id}${x.variant ? ':' + x.variant : ''}`).join(' '));
}
// catalog 里 push-button / flex-conveyor 的 glb 路径
const catalog = man.catalog || man.packages || [];
for (const c of catalog) {
  if (c.id === 'dt.push-button' || c.id === 'dt.flex-conveyor') console.log('catalog', JSON.stringify(c).slice(0, 600));
}