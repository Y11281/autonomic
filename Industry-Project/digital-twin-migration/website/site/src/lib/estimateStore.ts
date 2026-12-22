import { useSyncExternalStore } from 'react';
import { estimator } from '../content';
import { storageKeys } from './brand';
import { validateEstimateInput, type EstimateInput } from './estimate';
import { readStored, writeStored } from './storage';

/**
 * Tiny external store for the estimator inputs. The Estimator writes to it,
 * the RFQ form mirrors Material / Finish / Quantity from it, and the value
 * is persisted under [BRAND_SLUG]-estimate.
 */

let current: EstimateInput | null = null;
const listeners = new Set<() => void>();

function load(): EstimateInput {
  return readStored(storageKeys.estimate, validateEstimateInput) ?? { ...estimator.defaults } as EstimateInput;
}

export function getEstimateInput(): EstimateInput {
  if (current === null) current = load();
  return current;
}

export function setEstimateInput(next: EstimateInput): void {
  current = next;
  writeStored(storageKeys.estimate, next);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useEstimateInput(): EstimateInput {
  return useSyncExternalStore(subscribe, getEstimateInput, getEstimateInput);
}
