// 产线启停：控制字必须真的穿过协议环（浏览器 → /api/command → 从站寄存器 → 解码回灌 → PLC 输入），
// 不在前端直接改仿真内存。启动时序照迁移程序的原始输入时间线（source/plc/runtime.json inputs：
// Stop/Guard=true @0s，Start 0.5→1s 脉冲）：Stop/Guard 先置安全位（true=允许运行），再给 Start
// 上升沿脉冲，最后撤下 Start；停止就是撤销 Stop 位（false=停止按钮按下），梯形图运行锁存当场复位
// （见 source/plc/stProgram.st:246，实测 ctl.stop=false → Main.running=false）。
import type { TwinCommand, TwinCommandResult } from '../sim/twin-source.js';

type Send = (body: TwinCommand) => Promise<TwinCommandResult>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// Start 脉冲宽度：PLC 扫描周期 100ms、解码回灌 20Hz；600ms 保证至少扫到一次上升沿。
const START_PULSE_MS = 600;

/** 停止：撤销 Stop 位（false = 停止按钮按下），运行锁存复位，设备停在当前位置。 */
export async function stopLine(send: Send): Promise<{ ok: boolean; message: string }> {
  const r = await send({ kind: 'tag', tag: 'Stop', value: false, writer: 'manual' });
  return r.ok
    ? { ok: true, message: '已停止线体：Stop 位撤销 → PLC 运行锁存复位（设备停在当前位置）' }
    : { ok: false, message: `停止被拒绝：${r.message}` };
}

/**
 * 启动：恢复时钟 → Stop/Guard 置位 → Start 脉冲 → 撤销 Start。
 * 只写控制字，不给仿真时钟打补丁：环启用时走线是唯一驱动路径。
 */
export async function startLine(send: Send, opts: { resume?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  if (opts.resume !== false) {
    const resumed = await send({ kind: 'auto', on: true });
    if (!resumed.ok) return { ok: false, message: `恢复运行被拒绝：${resumed.message}` };
    await sleep(120);
  }
  for (const tag of ['Stop', 'Guard'] as const) {
    const r = await send({ kind: 'tag', tag, value: true, writer: 'manual' });
    if (!r.ok) return { ok: false, message: `写 ${tag} 被拒绝：${r.message}` };
    await sleep(120);
  }
  const on = await send({ kind: 'tag', tag: 'Start', value: true, writer: 'manual' });
  if (!on.ok) return { ok: false, message: `写 Start 被拒绝：${on.message}` };
  await sleep(START_PULSE_MS);
  const off = await send({ kind: 'tag', tag: 'Start', value: false, writer: 'manual' });
  if (!off.ok) return { ok: false, message: `撤销 Start 失败：${off.message}` };
  return { ok: true, message: '已启动线体：Stop/Guard 置位 → Start 脉冲 → PLC 运行锁存' };
}

/**
 * 复位并重放启动时序：复位会重建运行时、清掉运行锁存（首帧全部回到静止位）。
 * 等新周期首帧就绪（/api/health resetting=false）后再下发控制字，画面才回得来。
 */
export async function resetAndStartLine(
  send: Send,
  opts: { healthUrl?: string; timeoutMs?: number } = {},
): Promise<{ ok: boolean; message: string }> {
  const reset = await send({ kind: 'reset' });
  if (!reset.ok) return { ok: false, message: `复位被拒绝：${reset.message}` };
  const healthUrl = opts.healthUrl ?? new URL('api/health', document.baseURI).toString();
  const deadline = Date.now() + (opts.timeoutMs ?? 15000);
  let ready = false;
  while (Date.now() < deadline) {
    await sleep(250);
    try {
      const health = await (await fetch(healthUrl, { cache: 'no-store' })).json() as { resetting?: boolean };
      if (!health.resetting) { ready = true; break; }
    } catch {
      // 重建期间请求失败属正常，继续等
    }
  }
  if (!ready) return { ok: false, message: '复位超过 15s 未完成，启动时序未下发' };
  const started = await startLine(send, { resume: true });
  return started.ok ? { ok: true, message: `已复位并从首帧启动：${started.message}` } : started;
}
