// 位姿播放器：把 ~30 Hz 抖动脉冲式的权威位姿包，还原成 60 Hz 匀速的画面。
//
// 为什么要它（实测 tools/cadence-probe.mjs，证据 evidence/cadence-probe-agv*.json）：仿真按
// dt=1/60 步进，但 Windows 时钟粒度 15.625 ms 让步进循环每次触发跑 1~2 步，位姿包因此携带 2 或
// 3 个 tick、到达间隔 33~50 ms。恒定 1.0 m/s 直行的叉车逐包位移是 33/50 mm 交替，而页面又是
// "收到包才重绘"，观感就是卡帧。
//
// 做法是快照插值（snapshot interpolation），只插两个**权威**状态之间的呈现时刻：
//   · 不外推：播放钟 play 夹在 [prev.simTime, next.simTime]，永不越过最新收到的真实状态；
//   · 不回退：play 单调不减，包间隔抖动时宁可短暂停在 next 上，也不倒回上一帧；
//   · 不造数据：只插 joints / basePoses / subPoses 的 position|rotation|quat / 货物 positions|quats，
//     其余字段（count/ids/半尺寸/裹膜/传感命中/灯/值）一律取新包原值；
//   · 暂停即失效：首包、两包 simTime 相同、或超过三个包长没有新包 → 原样应用权威包并停循环。
// 所以同钟判据（--no-auto + stepTo 的四视图矩阵、matched 97 链节）看到的仍是逐字权威位姿。
import { readComponent } from './raw-frame.js';

const DEFAULT_MAX_HZ = 60;
const MIN_LAG_S = 0.033; // 至少缓冲一个包长，否则没有前一个权威状态可插
const PI2 = Math.PI * 2;

type Handlers = {
  /** 应用一帧：与直接订阅位姿包时同一份处理函数，本模块只替换喂给它的对象。 */
  apply: (pose: any) => void;
  /** 上限帧率：默认 60 Hz，与权威 dt 同率，不随显示器刷新率无限上升。 */
  maxHz?: number;
  now?: () => number;
  schedule?: (cb: (t: number) => void) => number;
  unschedule?: (handle: number) => void;
};

export type PosePlayer = {
  push: (pose: any) => void;
  reset: () => void;
  dispose: () => void;
  stats: () => { renders: number; interpolated: number; exact: number; lagMs: number; simRate: number; hz: number };
};

const num = (v: unknown, fallback = 0): number => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/** 最短角差（−π, π]：yaw 直接线性插会在跨 ±180° 时反转一整圈。 */
function angDelta(from: number, to: number): number {
  let d = (to - from) % PI2;
  if (d > Math.PI) d -= PI2;
  else if (d < -Math.PI) d += PI2;
  return d;
}

/** 逐零件映射表（partId → 通道表）：只按新包的键构造，本 tick 没下命令的零件保持消费端现值。 */
function lerpTable(a: any, b: any, u: number, mix: (x: any, y: any, t: number) => any): any {
  if (!b) return b ?? a;
  if (!a) return b;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(b)) {
    const prev = a[key];
    const next = b[key];
    out[key] = prev === undefined || next === null || typeof next !== 'object' || typeof prev !== 'object'
      ? next
      : mix(prev, next, u);
  }
  return out;
}

function lerpScalars(a: Record<string, unknown>, b: Record<string, unknown>, u: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(b)) {
    const x = a[name];
    const y = b[name];
    out[name] = typeof y === 'number' && typeof x === 'number' ? x + (y - x) * u : y;
  }
  return out;
}

function lerpVec(a: unknown, b: unknown, u: number): unknown {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return b;
  return a.map((v, i) => num(v) + (num(b[i]) - num(v)) * u);
}

/** 四元数 nlerp：点积为负先翻符号（q 与 −q 同转），否则近 180° 的相对转体会走长路。 */
function lerpQuat(a: unknown, b: unknown, u: number): unknown {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 4 || b.length !== 4) return b;
  const sign = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const out = a.map((v, i) => {
    const y = num(b[i]) * sign;
    return num(v) + (y - num(v)) * u;
  });
  const len = Math.hypot(out[0], out[1], out[2], out[3]) || 1;
  return out.map((v) => v / len);
}

function lerpSubPose(a: Record<string, unknown>, b: Record<string, unknown>, u: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...b };
  if (Array.isArray(a.position)) out.position = lerpVec(a.position, b.position, u);
  if (Array.isArray(a.rotation)) out.rotation = lerpVec(a.rotation, b.rotation, u);
  if (Array.isArray(a.quat)) out.quat = lerpQuat(a.quat, b.quat, u);
  // instances（可位姿阵列链）不插：保持新包原值，与修复前一致，不会更差。
  return out;
}

function lerpBasePose(a: Record<string, unknown>, b: Record<string, unknown>, u: number): Record<string, unknown> {
  const out: Record<string, unknown> = { ...b };
  if (Array.isArray(a.pos)) out.pos = lerpVec(a.pos, b.pos, u);
  if (typeof a.yaw === 'number' && typeof b.yaw === 'number') out.yaw = a.yaw + angDelta(a.yaw, b.yaw) * u;
  return out;
}

/** 货物 positions(3n) / quats(4n)：同长时逐分量（四元数按每 4 个一组 nlerp）插值。 */
function lerpCargo(a: unknown, b: unknown, n: number, per: number, u: number): unknown {
  if (b === undefined || b === null || a === undefined || a === null || n <= 0) return b;
  const total = n * per;
  const out = new Array<number>(total);
  if (per === 4) {
    for (let q = 0; q + 3 < total; q += 4) {
      const sign = readComponent(a, q) * readComponent(b, q) + readComponent(a, q + 1) * readComponent(b, q + 1)
        + readComponent(a, q + 2) * readComponent(b, q + 2) + readComponent(a, q + 3) * readComponent(b, q + 3) < 0 ? -1 : 1;
      const parts = [0, 1, 2, 3].map((k) => {
        const x = readComponent(a, q + k);
        const y = readComponent(b, q + k) * sign;
        return x + (y - x) * u;
      });
      const len = Math.hypot(parts[0], parts[1], parts[2], parts[3]) || 1;
      for (let k = 0; k < 4; k++) out[q + k] = parts[k] / len;
    }
    return out;
  }
  for (let i = 0; i < total; i++) {
    const x = readComponent(a, i);
    out[i] = x + (readComponent(b, i) - x) * u;
  }
  return out;
}

export function createPosePlayer(handlers: Handlers): PosePlayer {
  const maxHz = handlers.maxHz ?? DEFAULT_MAX_HZ;
  const minInterval = 1000 / maxHz;
  const now = handlers.now ?? (() => performance.now());
  const schedule = handlers.schedule ?? ((cb) => requestAnimationFrame(cb));
  const unschedule = handlers.unschedule ?? ((h) => cancelAnimationFrame(h));

  let prev: any = null;
  let next: any = null;
  let nextAt = 0; // next 到达的墙钟 ms
  let lastRun = 0;
  let startedAt = 0;
  let gapEmaMs = minInterval * 2; // 包长平滑值（同时用作缓冲深度）
  let gapPeakMs = gapEmaMs; // 包间隔上包络：滞后深度要盖住最晚的一包，否则播放钟先到顶、画面停一下等包
  let rateSim = 0, rateWall = 0, rateN = 0; // 速率用长窗口统计：单包 dSim/gap 在 2/3 tick 混发时会在 0.66~1.43 摆动
  let simRate = 1; // 仿真钟 / 墙钟速率（实测 ~1.00）
  let play = -Infinity; // 单调不减的播放钟，单位=仿真秒
  let raf = 0;
  let renders = 0;
  let interpolated = 0;
  let exact = 0;
  let disposed = false;

  const stop = () => {
    if (raf) unschedule(raf);
    raf = 0;
  };

  const frameAt = (u: number): any => {
    const rawNext = next?.raw;
    if (u >= 1 || !prev?.raw || !rawNext) return next;
    const raw: Record<string, unknown> = { ...rawNext };
    if (rawNext.joints) raw.joints = lerpTable(prev.raw.joints, rawNext.joints, u, lerpScalars);
    if (rawNext.subPoses) raw.subPoses = lerpTable(prev.raw.subPoses, rawNext.subPoses, u, lerpSubPose);
    if (rawNext.basePoses) raw.basePoses = lerpTable(prev.raw.basePoses, rawNext.basePoses, u, lerpBasePose);
    const count = num(rawNext.count);
    // 货物行数在两包之间变化（上盘/下线）时整段取新包：prev 里没有这一行，插值会把新货物
    // 从坐标原点"飞"进来。行数相同才逐行插。
    const cargoLerped = num(prev.raw.count) === count && count > 0;
    if (cargoLerped && rawNext.positions !== undefined && rawNext.positions !== null) {
      raw.positions = lerpCargo(prev.raw.positions, rawNext.positions, count, 3, u);
    }
    if (cargoLerped && rawNext.quats !== undefined && rawNext.quats !== null) {
      raw.quats = lerpCargo(prev.raw.quats, rawNext.quats, count, 4, u);
    }
    return { ...next, raw };
  };

  const tick = () => {
    raf = 0;
    if (disposed || !next) return;
    const t = now();
    if (t - lastRun < minInterval - 1) {
      raf = schedule(tick);
      return;
    }
    const prevTime = num(prev?.simTime);
    const nextTime = num(next.simTime);
    let frame = next;
    if (prev && nextTime - prevTime > 1e-9) {
      // 播放钟两条来源取大：墙钟积分（保证单调）与锚在最新包上的目标（消除长期漂移）。
      // 滞后取包长平滑与上包络的较大值（封顶 120ms）：盖住晚包，播放钟不会在包末先到顶再停一下。
      const lagS = Math.max(MIN_LAG_S, Math.min(0.12, Math.max(gapEmaMs, gapPeakMs) / 1000));
      const target = nextTime - lagS + (t - nextAt) / 1000;
      play = Math.max(play, prevTime, play + ((t - lastRun) / 1000) * simRate, target);
      if (play >= nextTime) play = nextTime;
      const u = (play - prevTime) / (nextTime - prevTime);
      frame = frameAt(u);
      if (frame === next) exact++;
      else interpolated++;
    } else {
      exact++;
    }
    lastRun = t;
    renders++;
    handlers.apply(frame);
    if (t - nextAt > Math.max(gapEmaMs * 3, minInterval * 3)) stop();
    else raf = schedule(tick);
  };

  return {
    push(pose: any) {
      if (disposed) return;
      const t = now();
      if (!startedAt) startedAt = t;
      if (next) {
        const rewound = num(pose.simTime) < num(next.simTime)
          || (pose.cycleId !== undefined && next.cycleId !== undefined && pose.cycleId !== next.cycleId);
        if (rewound) {
          // 复位 / 忠实重演：清缓冲，新周期的首包原样应用。
          prev = null;
          play = -Infinity;
        } else {
          const gap = t - nextAt;
          if (gap > 0 && gap < 1000) {
            gapEmaMs += (Math.min(gap, minInterval * 8) - gapEmaMs) * 0.2;
            // 上包络衰减慢（约 2s 半衰）：滞后深度盖住偶尔的 50~70ms 晚包，避免播放钟到顶夹住。
            gapPeakMs = Math.max(gapPeakMs * 0.975, Math.min(gap, 200));
            const dSim = num(pose.simTime) - num(next.simTime);
            if (dSim > 0) {
              rateSim += dSim;
              rateWall += gap / 1000;
              rateN += 1;
              if (rateN >= 32) { // 约 1s 一个统计窗：2/3 tick 混发的瞬时 0.66/1.43 不再带进播放钟积分
                if (rateWall > 1e-6) simRate = rateSim / rateWall;
                rateSim = 0;
                rateWall = 0;
                rateN = 0;
              }
            }
          }
          prev = next;
        }
      }
      next = pose;
      nextAt = t;
      if (!prev) {
        // 只有一包时无从插值：立即原样应用权威包（暂停后手动步进走这条）。
        stop();
        handlers.apply(pose);
        exact++;
        renders++;
        return;
      }
      if (!raf) {
        lastRun = t;
        play = Math.max(play, num(prev.simTime));
        raf = schedule(tick);
      }
    },
    reset() {
      prev = null;
      next = null;
      play = -Infinity;
      stop();
    },
    dispose() {
      disposed = true;
      stop();
    },
    stats() {
      const secs = startedAt ? (now() - startedAt) / 1000 : 0;
      return {
        renders,
        interpolated,
        exact,
        lagMs: Number(gapEmaMs.toFixed(1)),
        simRate: Number(simRate.toFixed(4)),
        hz: secs > 0 ? Number((renders / secs).toFixed(1)) : 0,
      };
    },
  };
}
