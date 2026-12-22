/**
 * localStorage wrapper that never throws. When storage is blocked
 * (private mode, embedded view, quota) values fall back to memory so the
 * page still works for the session.
 */

export type Validator<T> = (value: unknown) => T | null;

const memory = new Map<string, string>();

function area(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Read, parse and validate. Malformed or unknown data is dropped silently. */
export function readStored<T>(key: string, validate: Validator<T>): T | null {
  const store = area();
  let raw: string | null = null;
  try {
    raw = store ? store.getItem(key) : (memory.get(key) ?? null);
  } catch {
    raw = null;
  }
  if (raw === null) return null;
  try {
    const valid = validate(JSON.parse(raw) as unknown);
    if (valid === null) throw new Error('shape');
    return valid;
  } catch {
    removeStored(key);
    return null;
  }
}

export function writeStored(key: string, value: unknown): void {
  const json = JSON.stringify(value);
  const store = area();
  try {
    if (store) store.setItem(key, json);
    else memory.set(key, json);
  } catch {
    memory.set(key, json);
  }
}

export function removeStored(key: string): void {
  memory.delete(key);
  try {
    area()?.removeItem(key);
  } catch {
    /* nothing to clear */
  }
}

/* ---- small validators shared by the estimator and the RFQ record ---- */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isText(value: unknown, max = 500): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function isOneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}
