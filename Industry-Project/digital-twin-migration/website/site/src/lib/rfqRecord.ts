import {
  estimator,
  rfq,
  type EstimatorFinishId,
  type EstimatorMaterialId,
  type RfqNeedById,
} from '../content';
import { storageKeys } from './brand';
import { isOneOf, isRecord, isText, readStored, removeStored, writeStored } from './storage';

/* ------------------------------------------------------------------ */
/* RFQ record: what a submitted form stores in this browser only.      */
/* ------------------------------------------------------------------ */

export type RfqRecord = {
  v: 1;
  name: string;
  company: string;
  email: string;
  phone: string;
  description: string;
  material: EstimatorMaterialId;
  finish: EstimatorFinishId;
  quantity: number | null;
  needBy: RfqNeedById | null;
  attachment: boolean;
};

const NAME_MAX = 80;
const COMPANY_MAX = 120;
const EMAIL_MAX = 120;
const PHONE_MAX = 40;
const DESCRIPTION_MAX = 2000;
const QTY_MAX = 9_999_999;

const materialIds: readonly EstimatorMaterialId[] = estimator.materials.map((item) => item.id);
const finishIds: readonly EstimatorFinishId[] = estimator.finishes.map((item) => item.id);
const needByOptions: readonly RfqNeedById[] = rfq.needBy.map((option) => option.id);

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/** Whole pieces only: "250", "1,000". Returns null when the text is not a quantity. */
export function parseQuantity(text: string): number | null {
  const cleaned = text.replace(/[\s,]/g, '');
  if (!/^[1-9]\d*$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isSafeInteger(value) && value <= QTY_MAX ? value : null;
}

function isQuantity(value: unknown): value is number | null {
  return (
    value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= QTY_MAX)
  );
}

/** Restored submissions are shown again only when every field has a sane shape. */
export function validateRfqRecord(value: unknown): RfqRecord | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const { name, company, email, phone, description, material, finish, quantity, needBy, attachment } = value;
  if (
    !isText(name, NAME_MAX) ||
    !name.trim() ||
    !isText(company, COMPANY_MAX) ||
    !company.trim() ||
    !isText(email, EMAIL_MAX) ||
    !isValidEmail(email.trim()) ||
    !isText(phone, PHONE_MAX) ||
    !isText(description, DESCRIPTION_MAX) ||
    !isOneOf(material, materialIds) ||
    !isOneOf(finish, finishIds) ||
    !isQuantity(quantity) ||
    !(needBy === null || isOneOf(needBy, needByOptions)) ||
    typeof attachment !== 'boolean'
  ) {
    return null;
  }
  return {
    v: 1,
    name: name.trim(),
    company: company.trim(),
    email: email.trim(),
    phone: phone.trim(),
    description: description.trim(),
    material,
    finish,
    quantity,
    needBy,
    attachment,
  };
}

export function readRfqRecord(): RfqRecord | null {
  return readStored(storageKeys.rfq, validateRfqRecord);
}

export function saveRfqRecord(record: RfqRecord): void {
  writeStored(storageKeys.rfq, record);
}

export function clearRfqRecord(): void {
  removeStored(storageKeys.rfq);
}
