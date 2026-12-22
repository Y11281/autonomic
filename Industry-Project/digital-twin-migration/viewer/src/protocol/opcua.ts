// OPC UA 适配器：可选依赖 node-opcua（npm i -O node-opcua）。
// 未安装时抛出明确错误而非静默降级；地址表 UI 会显示依赖缺失。
// 仅做真实会话读写，不发明 nodeId。
import type { DataType } from './types.ts';

let mod: any = null;
async function load() {
  if (mod) return mod;
  try { mod = await import('node-opcua'); }
  catch { throw new Error('node-opcua 未安装：在 viewer/ 执行 npm install --save-optional node-opcua'); }
  return mod;
}

export function opcuaAvailable(): Promise<boolean> {
  return load().then(() => true, () => false);
}

const DT: Record<DataType, string> = {
  bool: 'Boolean', int16: 'Int16', uint16: 'UInt16', int32: 'Int32', uint32: 'UInt32', float32: 'Float',
};

export class OpcUaClient {
  private client: any = null;
  private session: any = null;

  private endpoint: string;

  constructor(endpoint: string) { this.endpoint = endpoint; }

  private async ensure() {
    if (this.session) return this.session;
    const { OPCUAClient, MessageSecurityMode, SecurityPolicy } = await load();
    this.client = OPCUAClient.create({
      endpointMustExist: false,
      securityMode: MessageSecurityMode.None,
      securityPolicy: SecurityPolicy.None,
      connectionStrategy: { maxRetry: 1, initialDelay: 200, maxDelay: 1000 },
    });
    await this.client.connect(this.endpoint);
    this.session = await this.client.createSession();
    return this.session;
  }

  async read(nodeId: string, type: DataType): Promise<number | boolean> {
    const session = await this.ensure();
    const dv = await session.readVariableValue(nodeId);
    if (!dv || !dv.value) throw new Error('OPC UA 读返回空: ' + nodeId);
    const raw = dv.value.value;
    if (type === 'bool') return Boolean(raw);
    return Number(raw);
  }

  async write(nodeId: string, type: DataType, value: number | boolean): Promise<void> {
    const session = await this.ensure();
    const { DataType: DTEnum, Variant, DataValue, AttributeIds } = await load();
    const variant = new Variant({ dataType: DTEnum[DT[type]], value });
    const results = await session.write([{ nodeId, attributeId: AttributeIds.Value, value: new DataValue({ value: variant }) }]);
    const sc = Array.isArray(results) ? results[0] : results;
    if (sc && typeof sc.isNotGood === 'function' && sc.isNotGood()) throw new Error('OPC UA 写被拒绝: ' + String(sc));
  }

  async close() {
    try { if (this.session) await this.session.close(); } catch { /* 会话已断 */ }
    try { if (this.client) await this.client.disconnect(); } catch { /* 已断 */ }
    this.session = null; this.client = null;
  }
}