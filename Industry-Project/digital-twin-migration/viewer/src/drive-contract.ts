// 驱动契约读取层 —— 只消费 contracts/device-drive-contract.json（由真实 manifest 生成）。
// 本模块不做任何推断：关节名/链接/轴/限位/实例位姿均逐字来自契约。
export type V3 = [number, number, number];

export interface DriveJoint {
  name: string;
  link: string;
  type: string;
  axis: V3;
  min: number;
  max: number;
  cosmetic?: boolean;
}

export interface DriveInstance {
  id: string;
  name: string;
  modelKey: string;
  position: V3;
  rotation: V3;
  rotationOrder?: string;
  params?: Record<string, unknown>;
}

export interface DriveDevice {
  key: string;
  packageId: string;
  kind: 'catalog' | 'variants';
  file: string;
  triangles: number;
  bounds: { min: V3; max: V3 };
  joints: DriveJoint[];
  inScene: { instanceCount: number; instances: DriveInstance[] };
  packageVariantKeys?: string[];
}

export interface DriveContract {
  schema: string;
  generatedFrom: string;
  generatedAt: string;
  conventions?: Record<string, unknown>;
  deviceCount: number;
  devices: DriveDevice[];
}

export const DRIVE_CONTRACT_SCHEMA = 'digital-twin/device-drive-contract@1';
export const DRIVE_CONTRACT_FILE = 'contracts/device-drive-contract.json';

const isV3 = (value: unknown): value is V3 =>
  Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));

function checkJoint(raw: unknown, where: string): DriveJoint {
  const joint = raw as Partial<DriveJoint> | null;
  if (!joint || typeof joint.name !== 'string' || !joint.name) throw new Error(`${where} 关节缺少 name`);
  if (typeof joint.link !== 'string' || !joint.link) throw new Error(`${where} 关节 ${joint.name} 缺少 link`);
  if (typeof joint.type !== 'string' || !joint.type) throw new Error(`${where} 关节 ${joint.name} 缺少 type`);
  if (!isV3(joint.axis)) throw new Error(`${where} 关节 ${joint.name} 的 axis 不是三元数值`);
  if (typeof joint.min !== 'number' || typeof joint.max !== 'number') throw new Error(`${where} 关节 ${joint.name} 缺少 min/max`);
  return {
    name: joint.name,
    link: joint.link,
    type: joint.type,
    axis: joint.axis,
    min: joint.min,
    max: joint.max,
    cosmetic: joint.cosmetic === true ? true : undefined,
  };
}

export async function loadDriveContract(baseURI: string): Promise<DriveContract> {
  const response = await fetch(new URL(DRIVE_CONTRACT_FILE, baseURI));
  if (!response.ok) throw new Error(`${DRIVE_CONTRACT_FILE} HTTP ${response.status}`);
  const data = (await response.json()) as Partial<DriveContract>;
  if (data.schema !== DRIVE_CONTRACT_SCHEMA) throw new Error(`驱动契约 schema 不符：${String(data.schema)}`);
  if (!Array.isArray(data.devices) || data.devices.length === 0) throw new Error('驱动契约没有 devices');
  if (data.deviceCount !== data.devices.length) {
    throw new Error(`驱动契约 deviceCount=${String(data.deviceCount)} 与实际 ${data.devices.length} 条不一致`);
  }
  data.devices.forEach((device, index) => {
    if (!device || typeof device.key !== 'string' || !device.key) throw new Error(`驱动契约第 ${index} 条缺少 key`);
    if (!Array.isArray(device.joints)) throw new Error(`设备 ${device.key} 缺少 joints`);
    device.joints = device.joints.map((joint, jointIndex) => checkJoint(joint, `设备 ${device.key} 第 ${jointIndex} 个`));
  });
  return data as DriveContract;
}

export function jointAxisLabel(axis: V3): string {
  const [x, y, z] = axis;
  if (x === 0 && y === 1 && z === 0) return 'Y';
  if (x === 1 && y === 0 && z === 0) return 'X';
  if (x === 0 && y === 0 && z === 1) return 'Z';
  if (x === -1 && y === 0 && z === 0) return '−X';
  if (x === 0 && y === -1 && z === 0) return '−Y';
  if (x === 0 && y === 0 && z === -1) return '−Z';
  return `(${x}, ${y}, ${z})`;
}

export function jointRangeLabel(joint: DriveJoint): string {
  const digits = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, '').replace(/\.$/, ''));
  return `${digits(joint.min)} – ${digits(joint.max)}`;
}

export function jointLabel(joint: DriveJoint): string {
  return `${joint.name} · ${joint.link} · ${joint.type} · ${jointAxisLabel(joint.axis)} · ${jointRangeLabel(joint)}`;
}

export function paramEntries(params: Record<string, unknown> | undefined): [string, string][] {
  if (!params) return [];
  return Object.entries(params).map(([key, value]) => [
    key,
    typeof value === 'string' ? (value || '（空）') : String(value),
  ]);
}
