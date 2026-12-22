#!/usr/bin/env node
// 现场仿真从站：独立进程的 Modbus TCP slave，只做寄存器镜像。
//
// 设计红线（这份文件为什么可信）：
//  · 不含任何设备工艺逻辑。它只存储客户端写入的 16 位字，读回同一批字。
//    一台"会自己动"的从站可以伪造设备行为；这台不会，它只能证明字节真的走过一次 TCP。
//  · 不解析标签语义、不解码浮点。32 位值的字序交换由客户端负责（modbus.ts encode/decodeRegisters），
//    从站按 Modbus 规范原样存取两个 16 位字——这样字序逻辑才是在真实路径上被检验的。
//  · 写 holding 区同时镜像到 input 区，让 ir: 绑定读到同一份输入映像（常见从站行为，文档已注明）。
//  · 由 serve.mjs 以子进程拉起（--no-field-sim 可关），也可单独 `node field-sim.mjs` 对接。
//
// 用法：
//   node field-sim.mjs --port 1502 --size 160 [--init init.json] [--stats stats.json] [--verbose]
// 统计文件（每 250ms 覆盖写）供验收脚本断言"字节是否真的落到了对端"：
//   { requests, reads, writes, rejected, connections, lastWrite:{at,addr,count,words}, lastRead:{at,addr,count} }
import net from 'node:net';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const host = String(argOf('--host', '127.0.0.1'));
const port = Math.max(1, Number(argOf('--port', '1502')) | 0);
const unitId = Math.max(0, Math.min(255, Number(argOf('--unit', '1')) | 0));
const size = Math.max(16, Math.min(4096, Number(argOf('--size', '160')) | 0));
const statsFile = argOf('--stats', null);
const initFile = argOf('--init', null);
const verbose = args.includes('--verbose');

const holding = new Uint16Array(size);
const inputImage = new Uint16Array(size);
const coils = new Uint8Array(size);
const discrete = new Uint8Array(size);

const stats = {
  schema: 'digital-twin/field-sim-stats@1',
  startedAt: new Date().toISOString(),
  host,
  port,
  unitId,
  size,
  requests: 0,
  reads: 0,
  writes: 0,
  rejected: 0,
  connections: 0,
  lastWrite: null,
  lastRead: null,
  writeLog: [],
};

if (initFile) {
  try {
    const init = JSON.parse(readFileSync(initFile, 'utf8'));
    for (const [addr, value] of Object.entries(init.hr ?? {})) {
      const at = Number(addr);
      if (Number.isInteger(at) && at >= 0 && at < size) holding[at] = Number(value) & 0xffff;
    }
    for (const [addr, value] of Object.entries(init.coils ?? {})) {
      const at = Number(addr);
      if (Number.isInteger(at) && at >= 0 && at < size) coils[at] = value ? 1 : 0;
    }
    inputImage.set(holding);
    if (verbose) console.log('[field-sim] init 已加载 ' + initFile);
  } catch (error) {
    console.error('[field-sim] init 读取失败：' + error.message);
    process.exit(2);
  }
}

function exceptionFor(start, count, areaSize) {
  if (!Number.isInteger(start) || !Number.isInteger(count) || count < 1) return 3; // 非法数据值
  if (start < 0 || start + count > areaSize) return 2; // 非法数据地址
  return null;
}

function respond(socket, tx, pdu) {
  const mbap = Buffer.alloc(7);
  mbap.writeUInt16BE(tx, 0);
  mbap.writeUInt16BE(0, 2);
  mbap.writeUInt16BE(pdu.length + 1, 4);
  mbap.writeUInt8(unitId, 6);
  if (verbose) console.log(`[field-sim] resp tx=${tx} pdu=${pdu.toString('hex')} len=${pdu.length + 1}`);
  socket.write(Buffer.concat([mbap, pdu]));
}

function exception(socket, tx, fc, code) {
  stats.rejected += 1;
  respond(socket, tx, Buffer.from([fc | 0x80, code]));
  if (verbose) console.log(`[field-sim] exception fc=${fc} code=${code}`);
}

function handlePdu(socket, tx, pdu) {
  const fc = pdu[0];
  stats.requests += 1;
  if (verbose) console.log(`[field-sim] pdu fc=${fc} hex=${pdu.toString('hex')}`);

  if (fc === 3 || fc === 4) {
    const start = pdu.readUInt16BE(1);
    const count = pdu.readUInt16BE(3);
    const area = fc === 3 ? holding : inputImage;
    const err = exceptionFor(start, count, size);
    if (err) return exception(socket, tx, fc, err);
    // 响应体布局：[byteCount, 数据...]——数据必须紧跟 byteCount，不能留填充字节，
    // 否则客户端按规范从 index 1 取数据会整体错位一格（读出来的浮点会是天文数字）。
    const body = Buffer.alloc(1 + count * 2);
    body.writeUInt8(count * 2, 0);
    for (let i = 0; i < count; i++) body.writeUInt16BE(area[start + i], 1 + i * 2);
    stats.reads += 1;
    stats.lastRead = { at: new Date().toISOString(), fc, addr: start, count };
    return respond(socket, tx, Buffer.concat([Buffer.from([fc]), body]));
  }

  if (fc === 1 || fc === 2) {
    const start = pdu.readUInt16BE(1);
    const count = pdu.readUInt16BE(3);
    const area = fc === 1 ? coils : discrete;
    const err = exceptionFor(start, count, size);
    if (err) return exception(socket, tx, fc, err);
    const bytes = Math.ceil(count / 8);
    const body = Buffer.alloc(1 + bytes);
    body.writeUInt8(bytes, 0);
    for (let i = 0; i < count; i++) if (area[start + i]) body[1 + (i >> 3)] |= 1 << (i & 7);
    stats.reads += 1;
    stats.lastRead = { at: new Date().toISOString(), fc, addr: start, count };
    return respond(socket, tx, Buffer.concat([Buffer.from([fc]), body]));
  }

  if (fc === 5) {
    const addr = pdu.readUInt16BE(1);
    const value = pdu.readUInt16BE(3);
    const err = exceptionFor(addr, 1, size);
    if (err) return exception(socket, tx, fc, err);
    coils[addr] = value === 0xff00 ? 1 : 0;
    stats.writes += 1;
    noteWrite(addr, 1, [coils[addr]]);
    return respond(socket, tx, pdu.subarray(0, 5));
  }

  if (fc === 6) {
    const addr = pdu.readUInt16BE(1);
    const value = pdu.readUInt16BE(3);
    const err = exceptionFor(addr, 1, size);
    if (err) return exception(socket, tx, fc, err);
    holding[addr] = value;
    inputImage[addr] = value;
    stats.writes += 1;
    noteWrite(addr, 1, [value]);
    return respond(socket, tx, pdu.subarray(0, 5));
  }

  if (fc === 15) {
    const start = pdu.readUInt16BE(1);
    const count = pdu.readUInt16BE(3);
    const err = exceptionFor(start, count, size);
    if (err) return exception(socket, tx, fc, err);
    const bytes = pdu[5];
    const words = [];
    for (let i = 0; i < count; i++) {
      const on = (pdu[6 + (i >> 3)] >> (i & 7)) & 1;
      coils[start + i] = on;
      words.push(on);
    }
    stats.writes += 1;
    noteWrite(start, count, words);
    return respond(socket, tx, pdu.subarray(0, 5));
  }

  if (fc === 16) {
    const start = pdu.readUInt16BE(1);
    const count = pdu.readUInt16BE(3);
    const err = exceptionFor(start, count, size);
    if (err) return exception(socket, tx, fc, err);
    const words = [];
    for (let i = 0; i < count; i++) {
      const word = pdu.readUInt16BE(6 + i * 2);
      holding[start + i] = word;
      inputImage[start + i] = word;
      words.push(word);
    }
    stats.writes += 1;
    noteWrite(start, count, words);
    return respond(socket, tx, pdu.subarray(0, 5));
  }

  return exception(socket, tx, fc, 1); // 非法功能
}

function noteWrite(addr, count, words) {
  const at = new Date().toISOString();
  stats.lastWrite = { at, addr, count, words };
  stats.writeLog.push({ at, addr, count, words });
  if (stats.writeLog.length > 200) stats.writeLog.shift();
  if (verbose) console.log(`[field-sim] write addr=${addr} count=${count} words=[${words.join(',')}]`);
}

const server = net.createServer((socket) => {
  stats.connections += 1;
  socket.setNoDelay(true);
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 8) return;
      const len = buffer.readUInt16BE(4);
      if (buffer.length < 6 + len) return;
      const frame = buffer.subarray(0, 6 + len);
      buffer = buffer.subarray(6 + len);
      const tx = frame.readUInt16BE(0);
      const frameUnit = frame.readUInt8(6);
      const pdu = frame.subarray(7);
      // 单元号不符不回包（Modbus 规范：从站忽略非本单元请求），但计数便于排查。
      if (frameUnit !== unitId && frameUnit !== 255) { stats.rejected += 1; continue; }
      try { handlePdu(socket, tx, pdu); } catch (error) {
        stats.rejected += 1;
        if (verbose) console.error('[field-sim] PDU 处理异常：' + error.message);
        try { exception(socket, tx, pdu[0] ?? 0, 4); } catch { /* 连接已断 */ }
      }
    }
  });
  socket.on('error', () => { /* 客户端断开是常态，不计错 */ });
});

let flushTimer = null;
function flushStats() {
  if (!statsFile) return;
  try {
    mkdirSync(dirname(statsFile), { recursive: true });
    writeFileSync(statsFile, JSON.stringify(stats, null, 2));
  } catch (error) {
    console.error('[field-sim] 统计写入失败：' + error.message);
  }
}

server.on('error', (error) => {
  console.error('[field-sim] 监听失败：' + error.message);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`[field-sim] ready ${host}:${port} unit=${unitId} size=${size} (镜像从站，无工艺逻辑)`);
  flushStats();
  flushTimer = setInterval(flushStats, 250);
  flushTimer.unref?.();
});

function shutdown(signal) {
  try { if (flushTimer) clearInterval(flushTimer); } catch { /* ignore */ }
  flushStats();
  server.close(() => process.exit(0));
  // 客户端可能半开连接，5s 后强制退出，避免父进程等不到子进程。
  setTimeout(() => process.exit(0), 5000).unref();
  if (verbose) console.log('[field-sim] 收到 ' + signal + '，已停止');
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
