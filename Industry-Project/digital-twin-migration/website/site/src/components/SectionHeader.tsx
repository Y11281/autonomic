import { Reveal } from './Reveal';
import { cn } from './ui';

/** Section header: 4px hazard-stripe rule, letter-spaced eyebrow, Archivo 700 title. */
export function SectionHeader({
  eyebrow,
  title,
  dark = false,
  className,
}: {
  eyebrow: string;
  title?: string;
  dark?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      <Reveal>
        <div className="hazard-rule" aria-hidden="true" />
        <p className={cn('eyebrow mt-5', dark ? 'text-electric-bright' : 'text-steel')}>{eyebrow}</p>
      </Reveal>
      {title && (
        <Reveal delay={0.05}>
          <h2 className={cn('title mt-2', dark ? 'text-white' : 'text-ink')}>{title}</h2>
        </Reveal>
      )}
    </div>
  );
}

/** Crosshair logomark, drawn in code: electric-blue crosshair in a steel square. */
export function CrosshairMark({ square, className }: { square: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect x="0.5" y="0.5" width="31" height="31" rx="1.5" fill={square} stroke="rgba(255,255,255,0.18)" />
      <g fill="none" stroke="#1F6FFF" strokeWidth="1.75">
        <rect x="8" y="8" width="16" height="16" rx="1" />
        <path d="M16 3v6M16 23v6M3 16h6M23 16h6" />
      </g>
      <circle cx="16" cy="16" r="1.75" fill="#1F6FFF" />
    </svg>
  );
}
