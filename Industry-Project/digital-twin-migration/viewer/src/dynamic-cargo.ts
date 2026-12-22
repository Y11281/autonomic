const DYNAMIC_CARGO_PACKAGES = new Set(['dt.box', 'dt.pallet', 'dt.unit-load', 'dt.tote']);

export function isDynamicCargoPackage(packageId: string | null | undefined): boolean {
  return DYNAMIC_CARGO_PACKAGES.has(packageId ?? '');
}
