// P3 现场协议绑定 —— 类型与地址表 schema。
// 红线：禁止猜测现场地址。verified 只能由真实读写往返（gateway.test）置位；
// 配置保存接口会剥离客户端传入的 verified，防止伪造。
export type ProtocolKind = 'modbus-tcp' | 'opcua';
export type DataType = 'bool' | 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32';
export type Direction = 'read' | 'write' | 'rw';

export interface FieldBinding {
  /** 稳定 slug，地址表主键 */
  id: string;
  /** 仿真总线 PLC 标签名（如 Shift / DeckRun），仅用于写通与显示对照 */
  tag: string;
  protocol: ProtocolKind;
  /** modbus: host:port；opcua: opc.tcp://host:port/path */
  endpoint: string;
  /** modbus: hr:0 / ir:0 / coil:0 / di:0（0 基），或 legacy 40001/30001/00001/10001；opcua: nodeId（ns=2;s=Tag） */
  address: string;
  dataType: DataType;
  /** 32 位跨双寄存器字序 */
  wordOrder?: 'be' | 'le';
  /** 工程值 = raw * scale + offset */
  scale?: number;
  offset?: number;
  direction: Direction;
  pollMs?: number;
  /** 仅真实往返后置位 */
  verified: boolean;
  verifiedAt?: string;
  /** 'loopback-sim' | 'field'：往返对手是谁，诚实标注 */
  verifiedBy?: string;
  note?: string;
}

export interface ProtocolConfig {
  schema: 'digital-twin/field-addresses@1';
  /** 写通：把仿真标签值写入现场（默认 false；三维驱动权威仍是 引擎 忠实运行时） */
  writeThrough: boolean;
  bindings: FieldBinding[];
  updatedAt?: string;
}

export interface BindingStatus {
  id: string;
  ok: boolean;
  lastRaw?: number | boolean;
  lastValue?: number | boolean;
  error?: string;
  latencyMs?: number;
  updatedAt?: string;
  verified: boolean;
  verifiedBy?: string;
}

export const EMPTY_CONFIG: ProtocolConfig = {
  schema: 'digital-twin/field-addresses@1',
  writeThrough: false,
  bindings: [],
};

export function validateBinding(b: any): string | null {
  if (!b || typeof b !== 'object') return 'binding 必须是对象';
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(b.id ?? ''))) return 'id 需为小写 slug';
  if (!String(b.tag ?? '').trim()) return 'tag 不能为空';
  if (b.protocol !== 'modbus-tcp' && b.protocol !== 'opcua') return 'protocol 仅支持 modbus-tcp / opcua';
  if (!String(b.endpoint ?? '').trim()) return 'endpoint 不能为空';
  if (!String(b.address ?? '').trim()) return 'address 不能为空（禁止猜测：留空即不绑定）';
  if (!['bool', 'int16', 'uint16', 'int32', 'uint32', 'float32'].includes(b.dataType)) return 'dataType 非法';
  if (!['read', 'write', 'rw'].includes(b.direction)) return 'direction 非法';
  if (b.protocol === 'modbus-tcp' && !/^(hr|ir|coil|di):\d+$/.test(String(b.address)) && !/^[0134]\d{4}$/.test(String(b.address))) return 'modbus 地址格式：hr:0 / coil:0 / 40001 …';
  if (b.protocol === 'opcua' && !String(b.address).includes('=')) return 'opcua 地址需为 nodeId（ns=2;s=Tag）';
  return null;
}

/** 从 modbus 的 host:port 或 opcua 的 opc.tcp://host:port/path 取主机名（小写、去 IPv6 方括号与 zone）。 */
export function endpointHost(endpoint: string): string {
  let rest = String(endpoint ?? '');
  const scheme = rest.indexOf('://');
  if (scheme >= 0) rest = rest.slice(scheme + 3);
  rest = rest.split('/')[0].split('?')[0];
  const close = rest.indexOf(']');
  const host = rest.startsWith('[') && close > 0 ? rest.slice(1, close) : rest.split(':')[0];
  return host.split('%')[0].toLowerCase();
}

/** 端点主机是否本机回环：回环上的往返对手只可能是模拟器，不能标成现场。 */
export function isLoopbackEndpoint(endpoint: string): boolean {
  const host = endpointHost(endpoint);
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}