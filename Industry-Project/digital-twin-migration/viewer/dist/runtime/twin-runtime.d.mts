export interface TwinRuntime {
  readonly hz: number;
  readonly dt: number;
  readonly stepCount: number;
  readonly index: number;
  readonly scanned: boolean;
  step(): any;
  frame(): any;
  watch(): Record<string, number | boolean>;
  tagView(): Record<string, unknown>;
  usePart(partId: string): unknown;
  setOverlayTag(tag: string, value: number | boolean): void;
  cargoContacts(): unknown;
  dispose(): Promise<void>;
  readonly meta: Record<string, unknown>;
}

export declare function createTwinRuntime(opts?: {
  inputs?: { at: number; tag: string; value: number | boolean }[];
  onFrame?: (frame: any) => void;
}): Promise<TwinRuntime>;
