import { Cog, Gauge, Layers, Package, Ruler, ScanLine, Wrench } from 'lucide-react';
import type { CapabilityIcon, IndustryIcon } from '../content';

/** The only icon set on the site: lucide-react, restricted to the brief's list. */
const registry = {
  ruler: Ruler,
  cog: Cog,
  wrench: Wrench,
  layers: Layers,
  scanLine: ScanLine,
  gauge: Gauge,
  package: Package,
} satisfies Record<CapabilityIcon | IndustryIcon, unknown>;

export function Icon({ name, size = 18, className }: { name: keyof typeof registry; size?: number; className?: string }) {
  const Component = registry[name];
  return <Component size={size} strokeWidth={1.75} aria-hidden="true" className={className} />;
}
