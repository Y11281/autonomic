// 从 after-*.log 提取 ACTION_RESULT → evidence/after-*.json，并汇总三路驱动响应（双采样网格探针对比）
import { readFileSync, writeFileSync, statSync } from 'node:fs';
const views = ['lamps-stack', 'lamps-buttons', 'sensors', 'conveyor', 'chain', 'roller-close', 'chain-close'];
const nz = (a) => Array.isArray(a) && a.some((x) => x !== 0);
for (const v of views) {
  const log = readFileSync(`evidence/after-${v}.log`, 'utf8');
  const line = log.split('\n').find((l) => l.startsWith('ACTION_RESULT '));
  if (!line) { console.log(v, 'NO_ACTION_RESULT'); continue; }
  const outer = JSON.parse(line.slice('ACTION_RESULT '.length));
  const data = typeof outer.actionResult === 'string' ? JSON.parse(outer.actionResult) : outer.actionResult;
  writeFileSync(`evidence/after-${v}.json`, JSON.stringify(data, null, 1));
  const png = statSync(`evidence/after-${v}.png`).size;
  console.log(`== ${v} active=${data.active} waitedMs=${data.waitedMs} png=${png}B samples=${data.samples?.length} rigCounts=${JSON.stringify(data.rig?.counts)}`);
  const [s0, s1] = data.samples ?? [];
  if (!s0 || !s1) continue;
  const m0 = new Map(s0.probe.map((p) => [p.partId, p.meshes]));
  for (const p of s1.probe) {
    const prev = m0.get(p.partId) ?? [];
    const rows = [];
    p.meshes.forEach((m, i) => {
      const q = prev[i];
      const lit = nz(m.e);
      const scrolled = m.off != null && JSON.stringify(m.off) !== JSON.stringify(q?.off);
      const moved = JSON.stringify(m.m0) !== JSON.stringify(q?.m0);
      const icChanged = JSON.stringify(m.ic) !== JSON.stringify(q?.ic);
      if (lit || scrolled || moved || icChanged || m.glow) {
        rows.push(`v${m.v}${m.count > 1 ? 'x' + m.count : ''} e=${JSON.stringify(m.e)} off=${JSON.stringify(m.off)}${moved ? ' MOVED' : ''}${icChanged ? ' IC_CHANGED' : ''}${m.glow ? ' glow=' + m.glow : ''}`);
      }
    });
    if (rows.length) console.log(`  ${p.partId}:`, rows.join(' | '));
  }
  for (const pid of ['pt_207', 'pt_209', 'pt_151', 'pt_179', 'pt_2']) {
    const v0 = s0.frame.values?.[pid], v1 = s1.frame.values?.[pid];
    if (v0 || v1) console.log(`  frame ${pid}`, JSON.stringify(v0), '->', JSON.stringify(v1));
  }
}