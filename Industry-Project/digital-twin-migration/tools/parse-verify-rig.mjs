// 解析 verify-rig.log：输出 counts/gaps、关键部件两次采样差异
import { readFileSync } from 'node:fs';
const log = readFileSync('evidence/verify-rig.log', 'utf8');
const line = log.split('\n').find((l) => l.startsWith('ACTION_RESULT '));
if (!line) { console.log('NO_ACTION_RESULT'); console.log(log.slice(0, 2000)); process.exit(1); }
const outer = JSON.parse(line.slice('ACTION_RESULT '.length));
const data = typeof outer.actionResult === 'string' ? JSON.parse(outer.actionResult) : outer.actionResult;
if (!data.ready) { console.log('NOT_READY', JSON.stringify(data)); process.exit(1); }
const { s1, s2 } = data;
const P1 = s1.probe.parts || s1.probe;
const P2 = s2.probe.parts || s2.probe;
console.log('counts:', JSON.stringify(s1.counts));
console.log('gaps:', JSON.stringify(s1.gaps, null, 1));
console.log('enabled:', s1.enabled);
console.log('tick:', s1.frame.tick, '->', s2.frame.tick);
const keys = ['pt_152', 'pt_156', 'pt_158', 'pt_159', 'pt_143', 'pt_193', 'pt_207', 'pt_209', 'pt_151', 'pt_179', 'pt_2', 'pt_145'];
for (const k of keys) {
  const a = P1[k], b = P2[k];
  if (!a && !b) { console.log(k, 'ABSENT'); continue; }
  console.log('---', k);
  console.log(' s1', JSON.stringify(a));
  console.log(' s2', JSON.stringify(b));
}
// 帧通道里与上述部件相关的值
for (const k of keys) {
  console.log('frame', k, 'values1', JSON.stringify(s1.frame.values?.[k]), 'values2', JSON.stringify(s2.frame.values?.[k]), 'lamps1', JSON.stringify(s1.frame.lamps?.[k]), 'lamps2', JSON.stringify(s2.frame.lamps?.[k]), 'beams1', JSON.stringify(s1.frame.beams?.[k]), 'beams2', JSON.stringify(s2.frame.beams?.[k]));
}
// 其余部件概览（名字+目标计数）
const rest = Object.keys(P1).filter((k) => !keys.includes(k));
console.log('other parts:', rest.map((k) => { const p = P1[k]; return `${k}(L${p.lamps?.length ?? 0} B${p.banks?.length ?? 0} S${p.spins?.length ?? 0} C${p.scrolls?.length ?? 0} M${p.beams?.length ?? 0} Q${p.squashes?.length ?? 0})`; }).join(' '));
// console 异常检查
const tail = log.slice(log.indexOf('"consoleLines"'));
console.log('console tail:', tail.slice(0, 1500));
if (data.s3) {
  const A = data.s3.a.probe.parts || data.s3.a.probe;
  const B = data.s3.b.probe.parts || data.s3.b.probe;
  console.log('=== chain window ===');
  for (const k of ['pt_151', 'pt_179', 'pt_207', 'pt_209', 'pt_2', 'pt_158']) {
    console.log(k, 'A', JSON.stringify(A[k]?.scrolls || A[k]?.spins || A[k]?.beams?.slice(0, 4) || A[k]?.lamps));
    console.log(k, 'B', JSON.stringify(B[k]?.scrolls || B[k]?.spins || B[k]?.beams?.slice(0, 4) || B[k]?.lamps));
    console.log(k, 'speedA', JSON.stringify(data.s3.a.frame.values?.[k]), 'speedB', JSON.stringify(data.s3.b.frame.values?.[k]));
  }
}