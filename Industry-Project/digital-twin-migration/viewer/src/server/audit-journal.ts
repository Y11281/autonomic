// 操作审计账本（W6b）—— 谁、以什么角色、从哪台机器、对哪条命令、成了还是被拒了。
//
// 三条规矩写死在这里：
//   1. 只追加，不改写。台账的价值是「事后没人能悄悄改过」，所以没有 update，也没有按 id 删除。
//   2. 记账绝不让控制面挂。写盘失败只累计 writeErrors 并在 stderr 说一次——
//      一个满盘的审计分区不能变成「按停止键没反应」。
//   3. 不落令牌、不落请求体。记的是路径 + 命令 kind + 结果码 + 一行摘要；
//      摘要由调用方拼好传进来，本模块不顺手存 body。
//
// 被拒的请求同样是条目：现场查事故先查「谁试过但没成」，只记成功动作的台账等于没记。

import { appendFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

export interface AuditActor {
  label: string;
  role: string | null;
  ip: string;
}

export interface AuditRecord {
  /** 墙钟（ms）：换班对的是值班表，不是仿真秒。 */
  at: number;
  /** 仿真时钟（秒），世界还没起来时为 null。 */
  clock: number | null;
  method: string;
  path: string;
  actor: AuditActor;
  /** 命令 kind 列表：批量把每一条都列出来，靠打包降级就藏不住了。 */
  kinds?: string[];
  requestId?: string | null;
  status: number;
  ok: boolean;
  code: string | null;
  /** 一行摘要（owner / 设备 id / 执行计数），由调用方负责里面没有敏感值。 */
  summary?: string;
}

export interface AuditJournal {
  readonly enabled: boolean;
  readonly file: string | null;
  /** 裁痕侧账：每删一份旧账本就在这一份里落一行，它自己不参与滚动。 */
  readonly pruneFile: string | null;
  readonly writeErrors: number;
  record(entry: AuditRecord): void;
  tail(limit?: number): Promise<{ records: AuditRecord[]; unreadable: number; file: string | null }>;
  /** 等已排队的写入落盘：探针与退出路径要用，不等就会丢尾条。 */
  flush(): Promise<void>;
}

const DISABLED: AuditJournal = {
  enabled: false,
  file: null,
  pruneFile: null,
  writeErrors: 0,
  record() {},
  async tail() {
    return { records: [], unreadable: 0, file: null };
  },
  async flush() {},
};

export function createAuditJournal(file: string | null, options: { maxBytes?: number; keep?: number } = {}): AuditJournal {
  if (!file) return DISABLED;
  const target = path.resolve(file);
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const keep = options.keep ?? 12;
  const dir = path.dirname(target);
  const base = path.basename(target, '.jsonl');
  // 侧账名不能撞 `${base}-*.jsonl` 那个代次前缀，否则会被自己的保留逻辑裁掉。
  const pruneFile = path.join(dir, `${base}.pruned.jsonl`);
  // 同一进程内所有滚动文件共用这个时间戳，序号负责区分；ISO 串可按名字排序。
  const openedAt = new Date().toISOString().replace(/[:.]/g, '-');
  let bytes = 0;
  let writeErrors = 0;
  let warned = false;
  let seq = 0;

  /** 记账失败只说一次：满盘时每条请求都往 stderr 写一遍，等于把故障日志盖在故障上面。 */
  const warnOnce = (where: string, error: unknown) => {
    writeErrors += 1;
    if (warned) return;
    warned = true;
    console.error(`[audit] ${where}，控制面继续运行但操作不再留痕（磁盘满或权限？）：` + (error instanceof Error ? error.message : String(error)));
  };

  const ready = mkdir(dir, { recursive: true })
    .then(async () => {
      try {
        bytes = (await stat(target)).size;
      } catch {
        bytes = 0;
      }
    })
    // 目录建不出来（只读挂载、权限）也不能把链头变成 rejected：那样后面每条账都被跳过，
    // 而 flush() 会在退出路径上抛未处理拒绝——记账失败不该变成控制面崩溃。
    .catch(error => warnOnce('目录不可用', error));
  // 写入串成一条链：追加顺序必须等于请求顺序，两份并发 appendFile 会写出交叉的半行。
  // 链头挂在 ready 上，第一条账不会抢在 mkdir 之前落盘。
  let queue: Promise<void> = ready;

  async function appendRaw(line: string) {
    await appendFile(target, line);
    bytes += Buffer.byteLength(line);
  }

  /**
   * 满上限就滚动到带时间戳的同级文件。覆盖最旧一代等于销毁证据，所以只新建、不覆写；
   * 超出保留份数才删最旧，并且把「删过哪一份」写进活账——账本要能自证被裁过。
   * 排序键是「滚动时刻 + 该时刻内的序号」：ISO 串定宽可以按字典序比，序号必须按数值比，
   * 否则两位数一出现，-10 就排到 -2 前面，「删最旧」变成删掉较新的一代——这本账最不能犯的错。
   * 扫描跨进程可见：反复重启各留一份的话，保留份数就只是个装饰。
   */
  const stem = `${base}-`;
  function ageKey(name: string): [string, number] {
    const body = name.slice(stem.length, name.length - '.jsonl'.length);
    const cut = body.lastIndexOf('-');
    return cut < 0 ? [body, 0] : [body.slice(0, cut), Number(body.slice(cut + 1)) || 0];
  }
  async function rotate() {
    seq += 1;
    await rename(target, path.join(dir, `${stem}${openedAt}-${seq}.jsonl`));
    bytes = 0;
    const generations = (await readdir(dir))
      .filter(name => name.startsWith(stem) && name.endsWith('.jsonl'))
      .sort((a, b) => {
        const left = ageKey(a);
        const right = ageKey(b);
        return left[0] === right[0] ? left[1] - right[1] : left[0] < right[0] ? -1 : 1;
      });
    for (const old of generations.slice(0, Math.max(0, generations.length - keep))) {
      await rm(path.join(dir, old), { force: true });
      const line = JSON.stringify({
        at: Date.now(), clock: null, method: 'INTERNAL', path: '/journal/prune',
        actor: { label: 'runtime', role: null, ip: '' }, status: 200, ok: true,
        code: 'JOURNAL_PRUNED', summary: `超出保留份数（${keep} 份），已删除旧账本 ${old}`,
      }) + '\n';
      // 活账里也写一条（值班员当场看得见最近裁过谁），但那份自己也会滚动，
      // 过两轮就把「我裁过」这条证据一起滚没——所以另存一份不参与滚动的侧账。
      await appendRaw(line);
      await appendFile(pruneFile, line);
    }
  }

  async function append(line: string) {
    try {
      await appendRaw(line);
      if (bytes >= maxBytes) await rotate();
    } catch (error) {
      warnOnce('写入失败', error);
    }
  }

  return {
    enabled: true,
    file: target,
    pruneFile,
    get writeErrors() {
      return writeErrors;
    },
    record(entry) {
      const line = JSON.stringify(entry) + '\n';
      queue = queue.then(() => append(line));
    },
    async tail(limit = 200) {
      await queue;
      let text: string;
      try {
        text = await readFile(target, 'utf8');
      } catch {
        return { records: [], unreadable: 0, file: target };
      }
      const records: AuditRecord[] = [];
      let unreadable = 0;
      for (const line of text.split('\n').filter(Boolean).slice(-Math.max(1, Math.min(limit, 5000)))) {
        try {
          records.push(JSON.parse(line) as AuditRecord);
        } catch {
          unreadable += 1;
        }
      }
      // 最新一条在前：值班员与探针看的都是「刚刚发生了什么」。
      return { records: records.reverse(), unreadable, file: target };
    },
    async flush() {
      await ready;
      await queue;
    },
  };
}
