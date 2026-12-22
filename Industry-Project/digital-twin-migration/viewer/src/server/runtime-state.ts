// W6b 运行状态留存：控制权租约 + 「已确认但条件还没消失」的告警，要能活过进程重启。
//
// 为什么单独一个文件而并进审计台账不行：台账是给人查的历史（只追加、会滚动、会被裁），
// 这一份是给运行时自己接着用的当下状态（覆盖写、只留最新）。两者的失效方式都不一样，
// 拿台账当状态源，等于让「保留 12 份」这种滚动策略决定谁能锁这条线。
//
// 三条底线：
//   · 写坏不许拖控制面：盘满、目录不可写、进程被硬杀，都只是计数加一行告警，接口照常回；
//   · 读坏不许编恢复：schema 不对、JSON 残缺，一律按「无状态启动」如实报，不猜上一条是谁；
//   · 这里不放凭据：只有 clientId 与值班员署名，令牌、口令、端点地址都不进这个文件。
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const RUNTIME_STATE_SCHEMA = 'digital-twin/runtime-state@1';

export interface RuntimeStateDoc {
  schema: string;
  savedAt: number;
  /** 落盘那一次的租约时长，只作对照：过期与否按恢复时的 --lease-ttl 判。 */
  leaseMs: number;
  control: { clientId: string; claimedAt: number; lastSeenAt: number } | null;
  acks: { id: string; owner: string; at: number; clock: number; note: string }[];
}

export interface RestoreRead {
  doc: RuntimeStateDoc | null;
  error: string | null;
}

export interface RuntimeStateStore {
  readonly enabled: boolean;
  readonly file: string | null;
  readonly writeErrors: number;
  readonly lastSavedAt: number | null;
  /** 攒一下再写：连点确认与心跳都没必要各自触发一次磁盘往返。 */
  schedule(): void;
  flush(): Promise<void>;
}

const DISABLED: RuntimeStateStore = {
  enabled: false,
  file: null,
  writeErrors: 0,
  lastSavedAt: null,
  schedule() {},
  async flush() {},
};

/** 起服时读一次。没有这个文件是常态（第一次起），不算错误、也不报。 */
export async function loadRuntimeState(file: string | null): Promise<RestoreRead> {
  if (!file) return { doc: null, error: null };
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return { doc: null, error: null };
    return { doc: null, error: `读不到（${code ?? String(error)}），按无状态启动` };
  }
  try {
    const parsed = JSON.parse(text) as RuntimeStateDoc;
    if (!parsed || typeof parsed !== 'object' || parsed.schema !== RUNTIME_STATE_SCHEMA || typeof parsed.savedAt !== 'number') {
      return { doc: null, error: 'schema 或时间戳对不上（运行包换过版本？），按无状态启动' };
    }
    return { doc: parsed, error: null };
  } catch (error) {
    return { doc: null, error: `不是合法 JSON（${error instanceof Error ? error.message : String(error)}），按无状态启动`.slice(0, 220) };
  }
}

export function createRuntimeState(file: string | null, options: { read: () => RuntimeStateDoc; debounceMs?: number }): RuntimeStateStore {
  if (!file) return DISABLED;
  const target = path.resolve(file);
  const dir = path.dirname(target);
  const debounceMs = Math.max(50, options.debounceMs ?? 600);
  let queue: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  // 上一次真正落盘的内容指纹（不含 savedAt）：状态没变就别碰盘。
  let written = '';
  let writeErrors = 0;
  let warned = false;
  let lastSavedAt: number | null = null;

  function warnOnce(where: string, error: unknown) {
    writeErrors += 1;
    if (warned) return;
    warned = true;
    console.error(`[state] ${where}，控制面继续运行但状态不再落盘（磁盘满或权限？）：` + (error instanceof Error ? error.message : String(error)));
  }

  async function writeNow() {
    const temp = `${target}.${process.pid}.tmp`;
    try {
      await mkdir(dir, { recursive: true });
      const doc = options.read();
      // 比内容不比整份文档：savedAt 每次都变，拿它当判据等于每 10 秒都实打实写一次盘。
      const body = JSON.stringify({ control: doc.control, acks: doc.acks });
      if (body === written) return;
      const text = `${JSON.stringify(doc, null, 2)}\n`;
      await writeFile(temp, text, 'utf8');
      await rename(temp, target);
      written = body;
      lastSavedAt = doc.savedAt;
    } catch (error) {
      // 半截的 .tmp 不能留着：下次起服读到的是一份没写完的 JSON，比读不到更难解释。
      await rm(temp, { force: true }).catch(() => {});
      warnOnce('写入失败', error);
    }
  }

  return {
    enabled: true,
    file: target,
    get writeErrors() {
      return writeErrors;
    },
    get lastSavedAt() {
      return lastSavedAt;
    },
    schedule() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        queue = queue.then(() => writeNow());
      }, debounceMs);
      // 落盘排程不该留住进程：Ctrl+C 之后还等它，就成了「按停止键没反应」。
      timer.unref?.();
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      // 排在同一条链上，不另起一次写：两次写共用同一个临时文件名，并发就是自己踩自己。
      queue = queue.then(() => writeNow());
      await queue;
    },
  };
}
