// 自包含 Modbus TCP 客户端（node:net，零第三方依赖）。
// 支持 FC1/2/3/4 读、FC5/6/15/16 写；MBAP 事务号 + 超时 + 异常码译名。
// 仅实现协议本身，不发明任何现场地址。
import net from 'node:net';
import type { DataType } from './types.ts';

const EXCEPTION: Record<number, string> = {
  1: '非法功能', 2: '非法数据地址', 3: '非法数据值', 4: '从站设备故障',
  5: '确认', 6: '从站设备忙', 8: '存储奇偶校验错', 10: '网关路径不可用', 11: '网关目标无响应',
};

export interface ModbusArea { kind: 'coil' | 'discrete' | 'holding' | 'input'; start: number }

/** hr:0 / ir:0 / coil:0 / di:0（0 基）或 legacy 40001/30001/00001/10001（1 基偏移）。 */
export function parseAddress(address: string): ModbusArea {
  const m = /^(hr|ir|coil|di):(\d+)$/.exec(address);
  if (m) return { kind: ({ hr: 'holding', ir: 'input', coil: 'coil', di: 'discrete' } as const)[m[1] as 'hr'], start: Number(m[2]) };
  const legacy = /^([0134])(\d{4})$/.exec(address);
  if (legacy) {
    const kind = ({ '0': 'coil', '1': 'discrete', '3': 'input', '4': 'holding' } as const)[legacy[1] as '0'];
    return { kind, start: Number(legacy[2]) - 1 };
  }
  throw new Error('无法解析 Modbus 地址: ' + address);
}

export function registerCount(type: DataType): number {
  return type === 'int32' || type === 'uint32' || type === 'float32' ? 2 : 1;
}

export function decodeRegisters(buf: Buffer, type: DataType, wordOrder: 'be' | 'le' = 'be'): number {
  if (type === 'int16') return buf.readInt16BE(0);
  if (type === 'uint16') return buf.readUInt16BE(0);
  const words = wordOrder === 'be' ? [buf.readUInt16BE(0), buf.readUInt16BE(2)] : [buf.readUInt16BE(2), buf.readUInt16BE(0)];
  const joined = Buffer.alloc(4);
  joined.writeUInt16BE(words[0], 0); joined.writeUInt16BE(words[1], 2);
  if (type === 'int32') return joined.readInt32BE(0);
  if (type === 'uint32') return joined.readUInt32BE(0);
  return joined.readFloatBE(0);
}

export function encodeRegisters(value: number, type: DataType, wordOrder: 'be' | 'le' = 'be'): Buffer {
  const out = Buffer.alloc(registerCount(type) * 2);
  if (type === 'int16') { out.writeInt16BE(Math.round(value), 0); return out; }
  if (type === 'uint16') { out.writeUInt16BE(Math.round(value) & 0xffff, 0); return out; }
  const joined = Buffer.alloc(4);
  if (type === 'int32') joined.writeInt32BE(Math.round(value), 0);
  else if (type === 'uint32') joined.writeUInt32BE(Math.round(value) >>> 0, 0);
  else joined.writeFloatBE(value, 0);
  const w = [joined.readUInt16BE(0), joined.readUInt16BE(2)];
  const order = wordOrder === 'be' ? w : [w[1], w[0]];
  out.writeUInt16BE(order[0], 0); out.writeUInt16BE(order[1], 2);
  return out;
}

export class ModbusTcpClient {
  private socket: net.Socket | null = null;
  private tx = 0;
  private pending = new Map<number, { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private queue: Buffer[] = [];
  private connecting: Promise<void> | null = null;

  private endpoint: string;
  private unitId: number;
  private timeoutMs: number;

  constructor(endpoint: string, unitId = 1, timeoutMs = 3000) {
    this.endpoint = endpoint; this.unitId = unitId; this.timeoutMs = timeoutMs;
  }

  private connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return Promise.resolve();
    if (this.connecting) return this.connecting;
    const [host, port] = this.endpoint.split(':');
    this.connecting = new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host, port: Number(port || 502) });
      socket.setNoDelay(true);
      const fail = (e: Error) => { this.connecting = null; this.socket = null; reject(e); };
      socket.once('error', fail);
      socket.once('connect', () => {
        socket.removeListener('error', fail);
        socket.on('error', (e) => this.abort(e));
        socket.on('data', (chunk: Buffer) => this.onData(chunk));
        socket.on('close', () => this.abort(new Error('Modbus 连接关闭')));
        this.socket = socket; this.connecting = null; resolve();
      });
      socket.setTimeout(this.timeoutMs, () => { socket.destroy(); fail(new Error('Modbus 连接超时')); });
    });
    return this.connecting;
  }

  private abort(error: Error) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(error); }
    this.pending.clear();
    this.socket?.destroy();
    this.socket = null;
  }

  private onData(chunk: Buffer) {
    this.queue.push(chunk);
    let buf = Buffer.concat(this.queue);
    while (buf.length >= 8) {
      const len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) break;
      const frame = buf.subarray(0, 6 + len);
      buf = buf.subarray(6 + len);
      const tx = frame.readUInt16BE(0);
      const pdu = frame.subarray(7);
      const p = this.pending.get(tx);
      if (p) {
        this.pending.delete(tx); clearTimeout(p.timer);
        if (pdu[0] & 0x80) p.reject(new Error('Modbus 异常 ' + (EXCEPTION[pdu[1]] ?? pdu[1])));
        else p.resolve(pdu);
      }
    }
    this.queue = [buf];
  }

  private async request(fc: number, payload: Buffer): Promise<Buffer> {
    await this.connect();
    const socket = this.socket!;
    const tx = ++this.tx & 0xffff;
    const pdu = Buffer.concat([Buffer.from([fc]), payload]);
    const mbap = Buffer.alloc(7);
    mbap.writeUInt16BE(tx, 0); mbap.writeUInt16BE(0, 2); mbap.writeUInt16BE(pdu.length + 1, 4); mbap.writeUInt8(this.unitId, 6);
    const frame = Buffer.concat([mbap, pdu]);
    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(tx); reject(new Error('Modbus 请求超时 fc=' + fc)); }, this.timeoutMs);
      this.pending.set(tx, { resolve, reject, timer });
      socket.write(frame);
    });
  }

  async readBits(area: ModbusArea, count: number): Promise<boolean[]> {
    const fc = area.kind === 'coil' ? 1 : 2;
    const payload = Buffer.alloc(4); payload.writeUInt16BE(area.start, 0); payload.writeUInt16BE(count, 2);
    const pdu = await this.request(fc, payload);
    const bytes = pdu.subarray(2, 2 + pdu[1]);
    return Array.from({ length: count }, (_, i) => ((bytes[i >> 3] >> (i & 7)) & 1) === 1);
  }

  async readRegisters(area: ModbusArea, count: number): Promise<Buffer> {
    const fc = area.kind === 'holding' ? 3 : 4;
    const payload = Buffer.alloc(4); payload.writeUInt16BE(area.start, 0); payload.writeUInt16BE(count, 2);
    const pdu = await this.request(fc, payload);
    return pdu.subarray(2, 2 + pdu[1]);
  }

  async writeCoil(start: number, value: boolean): Promise<void> {
    const payload = Buffer.alloc(4); payload.writeUInt16BE(start, 0); payload.writeUInt16BE(value ? 0xff00 : 0, 2);
    await this.request(5, payload);
  }

  async writeRegisters(start: number, data: Buffer): Promise<void> {
    const count = data.length / 2;
    if (count === 1) {
      const payload = Buffer.alloc(4); payload.writeUInt16BE(start, 0); payload.writeUInt16BE(data.readUInt16BE(0), 2);
      await this.request(6, payload);
      return;
    }
    const payload = Buffer.alloc(5 + data.length);
    payload.writeUInt16BE(start, 0); payload.writeUInt16BE(count, 2); payload.writeUInt8(data.length, 4);
    data.copy(payload, 5);
    await this.request(16, payload);
  }

  close() { this.abort(new Error('client closed')); }
}