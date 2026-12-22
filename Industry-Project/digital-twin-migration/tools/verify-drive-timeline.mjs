import { readFile, writeFile } from 'node:fs/promises';

const load = async file => JSON.parse(await readFile(file, 'utf8'));
const [story, analysis, observation, equivalence, timeline] = await Promise.all([
  load('evidence/reference-story-timeline.json'),
  load('evidence/reference-story-analysis.json'),
  load('evidence/reference-observe-round4/observe-round4.json'),
  load('evidence/gate1-copy-equivalence.json'),
  readFile('DRIVE_TIMELINE.md', 'utf8'),
]);
const checks = [];
function check(id, ok, detail) {
  checks.push({ id, ok: Boolean(ok), detail });
}
const cargo = story.cargo;
const initial = new Set(cargo.initialIds);
const initialEntities = cargo.entities.filter(entity => initial.has(entity.id));
const laterEntities = cargo.entities.filter(entity => !initial.has(entity.id));
const processMoved = initialEntities.filter(entity => entity.maxDisplacement > 0.05);
const rack = initialEntities.filter(entity => entity.firstPos[0] > 12.5);
const targets = new Map(observation.dumps.map(dump => [dump.target, dump]));

check('original-acceptance', story.acceptance.ok && story.acceptance.checks.every(item => item.ok), `${story.acceptance.checks.length} checks`);
check('full-story-scans', story.sim.duration === 1400, `${story.sim.duration}s`);
check('copy-equivalence', equivalence.differences.every(item => item.source === null && item.file === 'src/render/drive-effects.ts'), `${equivalence.fileCount} files`);
check('initial-count', cargo.summary.initial === 1053 && initialEntities.length === 1053, cargo.summary.initial);
check('initial-kinds', initialEntities.filter(entity => entity.kind === 0).length === 964 && initialEntities.filter(entity => entity.kind === 1).length === 89, '964 boxes + 89 pallets');
check('later-count', laterEntities.length === 211 && laterEntities.every(entity => entity.kind === 0), '211 boxes, 0 pallets');
check('final-count', cargo.countEvents.at(-1).value === 1264, cargo.countEvents.at(-1).value);
check('initial-process-movement', processMoved.length === 38 && processMoved.filter(entity => entity.kind === 0).length === 20 && processMoved.filter(entity => entity.kind === 1).length === 18, '20 boxes + 18 pallets');
check('rack-stock', rack.filter(entity => entity.kind === 0).length === 810 && rack.filter(entity => entity.kind === 1).length === 55, '810 boxes + 55 pallets');
check('layer-arithmetic', analysis.casesPerLayer === 5 && analysis.courses === 3 && analysis.casesPerCompletedPallet === 15, '5 × 3 = 15');
check('robot-cycles', analysis.cycles.robotLayerPicks === 39, analysis.cycles.robotLayerPicks);
check('outfeed-cycles', analysis.cycles.outfeedStartsIncludingInitial === 14, analysis.cycles.outfeedStartsIncludingInitial);
check('rack-trips', analysis.cycles.rackTrips === 12, analysis.cycles.rackTrips);
check('supply-trips', analysis.cycles.supplyTrips === 2, analysis.cycles.supplyTrips);
check('last-cargo-first-seen', cargo.countEvents.at(-1).t === 1050.266667, cargo.countEvents.at(-1).t);
check('last-device-event', cargo.summary.finalFrameT === 1400 && analysis.cargo.lastDeviceEventT === 1059.066667, analysis.cargo.lastDeviceEventT);
check('wrap-milestone', targets.get(36)?.state.phase['Main.OutStep'] === 107, targets.get(36)?.state.phase['Main.OutStep']);
check('lift-milestone', targets.get(80)?.state.phase['Main.Truck.Step'] === 20, targets.get(80)?.state.phase['Main.Truck.Step']);
check('deposit-milestone', targets.get(94)?.state.phase['Main.Truck.Step'] === 30, targets.get(94)?.state.phase['Main.Truck.Step']);
check('browser-console', observation.logs.length === 0, observation.logs);
check('timeline-key-facts', ['1053 件', '211 箱', '810 箱 + 55 托', '15 箱/完成托', '1059.067s', '174.87s', '93.88s'].every(text => timeline.includes(text)), 'corrected facts present');
check('timeline-no-superseded-claims', !['每托 ≈17 箱', '1054 件静止', '新生 210', '100?'].some(text => timeline.includes(text)), 'no superseded wording');

const failures = checks.filter(item => !item.ok);
const report = {
  schema: 'digital-twin/drive-timeline-verification@1',
  verifiedAt: new Date().toISOString(),
  ok: failures.length === 0,
  checks,
  failures,
};
await writeFile('evidence/drive-timeline-verification.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
