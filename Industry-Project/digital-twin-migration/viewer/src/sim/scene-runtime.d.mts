// 类型声明（仅类型，零运行时改动）—— 为 scene-runtime.mjs 提供 TypeScript 接口，使 scene-world.ts 在
// `tsc --noEmit` 下通过。声明逐一对应 scene-runtime.mjs 的实际返回形状（createDtRuntime 的 return 对象），
// 不发明任何成员。BoxFrame 各通道按 引擎 src/core/frame.ts 的真实结构宽松建模（适配器以 any 消费 frame）。

/** 引擎 真实运行时每步产出的帧（src/core/frame.ts BoxFrame 的相关通道；其余通道以索引签名容纳）。 */
export interface DtBoxFrame {
  count: number;
  simTime: number;
  joints?: Record<string, Record<string, number>>;
  subPoses?: Record<string, unknown>;
  copySpeeds?: Record<string, Record<string, number[]>>;
  lamps?: Record<string, Record<string, boolean>>;
  values?: Record<string, Record<string, number | boolean>>;
  displays?: Record<string, Record<string, number | boolean | string>>;
  tags?: Record<string, Record<string, number | boolean>>;
  basePoses?: Record<string, { pos: [number, number, number]; yaw: number }>;
  conveyorSpeeds?: Record<string, number>;
  [channel: string]: unknown;
}

/** overlay 输入（与 引擎 ladderSpec.inputs 同形：at 秒、tag 名、number/boolean 值）。 */
export interface DtOverlayInput {
  at: number;
  tag: string;
  value: number | boolean;
}

export interface DtRuntimeOptions {
  /** 覆盖 overlay schedule（默认 ladderSpec(scene).inputs，即 Stop/Guard/Start）。 */
  inputs?: DtOverlayInput[];
  duration?: number;
  /** 每步被动回调（不改轨迹）。 */
  onFrame?: (frame: DtBoxFrame) => void;
  /** vite SSR 缓存目录（默认 viewer/src/sim/.vite-cache）。 */
  cacheDir?: string;
}

export interface DtRuntimeMeta {
  runtimeRoot: string;
  parts: number;
  devicesWithPackage: number;
  hz: number;
  dt: number;
  defaultMs: number;
  scanPeriod: number;
  controllerTasks: Array<{ name: string; intervalMs: number }>;
  drivenTags: number;
  otherControllers: string[];
  inputs: DtOverlayInput[];
  duration: number;
}

/** createDtRuntime 解析后的运行时句柄（成员与 scene-runtime.mjs 的 return 对象逐一对应）。 */
export interface DtRuntime {
  readonly hz: number;
  readonly dt: number;
  readonly stepCount: number;
  readonly index: number;
  readonly scanned: boolean;
  step(): DtBoxFrame;
  frame(): DtBoxFrame;
  watch(): Record<string, number | boolean>;
  tagView(): Record<string, unknown>;
  usePart(partId: string): unknown;
  setOverlayTag(tag: string, value: number | boolean): void;
  cargoContacts(): unknown;
  dispose(): Promise<void>;
  meta: DtRuntimeMeta;
}

export function createDtRuntime(opts?: DtRuntimeOptions): Promise<DtRuntime>;