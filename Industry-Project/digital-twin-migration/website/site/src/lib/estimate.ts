import { estimator, type EstimatorFinishId, type EstimatorMaterialId, type EstimatorProcessId } from '../content';
import { isOneOf, isRecord } from './storage';

// 仅用于页面工艺阶段选择与恢复，不计算原制造商模板的价格或交期。
export type EstimateInput = { process: EstimatorProcessId; material: EstimatorMaterialId; finish: EstimatorFinishId; qty: number };
const processIds: readonly EstimatorProcessId[] = estimator.processes.map(item => item.id);
const materialIds: readonly EstimatorMaterialId[] = estimator.materials.map(item => item.id);
const finishIds: readonly EstimatorFinishId[] = estimator.finishes.map(item => item.id);
export function isEstimateQty(qty: unknown): qty is number { return typeof qty === 'number' && estimator.quantityTiers.some(t => t.qty === qty); }
export function validateEstimateInput(value: unknown): EstimateInput | null {
  if (!isRecord(value)) return null;
  const { process, material, finish, qty } = value;
  if (!isOneOf(process, processIds) || !isOneOf(material, materialIds) || !isOneOf(finish, finishIds) || !isEstimateQty(qty)) return null;
  return { process, material, finish, qty };
}
