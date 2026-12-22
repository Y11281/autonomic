import { writeFile } from 'node:fs/promises';
import { createDtRuntime } from '../viewer/src/sim/scene-runtime.mjs';
import { createTwinRuntime } from '../viewer/dist/runtime/twin-runtime.mjs';

const seconds = Number(process.env.PARITY_SECONDS || 90);
const steps = Math.round(seconds * 60);
const failures = [];
const channels = new Map();
let checks = 0;
let failureCount = 0;
let maxAbsDelta = 0;

function record(channel, ok) {
  const current = channels.get(channel) ?? { checks: 0, failures: 0, maxAbsDelta: 0 };
  current.checks++;
  if (!ok) {
    current.failures++;
    failureCount++;
  }
  channels.set(channel, current);
  checks++;
  return current;
}

function compare(channel, a, b, path = '') {
  if (a === b) {
    record(channel, true);
    return;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    const delta = Math.abs(a - b);
    const ok = delta === 0 || (Number.isNaN(a) && Number.isNaN(b));
    const current = record(channel, ok);
    if (Number.isFinite(delta)) {
      maxAbsDelta = Math.max(maxAbsDelta, delta);
      current.maxAbsDelta = Math.max(current.maxAbsDelta, delta);
    }
    if (!ok && failures.length < 30) failures.push({ channel, path, expected: a, actual: b, delta });
    return;
  }
  if (Array.isArray(a) || ArrayBuffer.isView(a)) {
    const lengthA = a?.length ?? -1;
    const lengthB = b?.length ?? -1;
    const ok = lengthA === lengthB;
    record(channel, ok);
    if (!ok && failures.length < 30) failures.push({ channel, path, expectedLength: lengthA, actualLength: lengthB });
    const length = Math.min(lengthA, lengthB);
    for (let i = 0; i < length; i++) compare(channel, a[i], b[i], `${path}[${i}]`);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) compare(channel, a[key], b[key], path ? `${path}.${key}` : key);
    return;
  }
  const ok = a === b;
  record(channel, ok);
  if (!ok && failures.length < 30) failures.push({ channel, path, expected: a, actual: b });
}

function compareFrame(index, expected, actual, expectedWatch, actualWatch) {
  for (const channel of ['simTime', 'count', 'ids', 'positions', 'quats', 'halfExtents', 'colors', 'kinds', 'caps', 'partIds', 'shapeRefs', 'joints', 'subPoses', 'copySpeeds', 'lamps', 'displays', 'values', 'conveyorSpeeds', 'basePoses', 'beamHits', 'dressings', 'tags']) {
    compare(channel, expected[channel], actual[channel], `frame${index}`);
  }
  compare('watch', expectedWatch, actualWatch, `scan${index}`);
}

let oracle;
let twin;
const startedAt = Date.now();
try {
  oracle = await createDtRuntime();
  twin = await createTwinRuntime();
  compareFrame(0, oracle.frame(), twin.frame(), oracle.watch(), twin.watch());
  for (let i = 1; i <= steps; i++) {
    const expected = oracle.step();
    const actual = twin.step();
    compareFrame(i, expected, actual, oracle.watch(), twin.watch());
    if (i % 600 === 0) console.log(`[independent-parity] ${i}/${steps} checks=${checks} failures=${failures.length} maxAbsDelta=${maxAbsDelta}`);
  }
} finally {
  await Promise.all([oracle?.dispose(), twin?.dispose()]);
}

const report = {
  schema: 'digital-twin/independent-runtime-parity@1',
  generatedAt: new Date().toISOString(),
  seconds,
  steps: steps + 1,
  checks,
  failureCount,
  maxAbsDelta,
  failures,
  channels: Object.fromEntries(channels),
  twinMeta: twin?.meta ?? null,
  wallMs: Date.now() - startedAt,
};
await writeFile(process.env.PARITY_OUTPUT || 'evidence/parity-independent-runtime.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ seconds, checks, failures: failureCount, maxAbsDelta, wallMs: report.wallMs }, null, 2));
process.exitCode = failureCount || maxAbsDelta !== 0 ? 1 : 0;
