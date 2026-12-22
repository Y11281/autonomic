// W1a 验收探针：位姿通道速率与间隔。判据：pose ≥25 Hz 且 p95 ≤45 ms（33 ms 定时器含事件循环抖动），
// 聚合帧维持 3–5 Hz。用法：先 node serve.mjs（默认或 --no-auto 均可），再 node tools/probe-pose-pacing.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const res = spawnSync(process.execPath, ['tools/capture_viewer_cdp.mjs', 'http://127.0.0.1:4174/', 'evidence/pose-pacing.png', '60000', '@tools/actions/pose-pacing.js'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const line = (res.stdout || '').split('\n').find((l) => l.startsWith('ACTION_RESULT '));
if (!line) {
  console.error('no ACTION_RESULT', res.stdout?.slice(-800), res.stderr?.slice(-800));
  process.exit(1);
}
const { actionResult } = JSON.parse(line.slice('ACTION_RESULT '.length));
const m = JSON.parse(actionResult);
const ok = m.pose.hz >= 25 && m.pose.p95 <= 45 && m.frame.hz >= 3 && m.frame.hz <= 5;
const report = { schema: 'digital-twin/pose-pacing@1', generatedAt: new Date().toISOString(), ok, ...m };
writeFileSync('evidence/pose-pacing.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
process.exitCode = ok ? 0 : 1;