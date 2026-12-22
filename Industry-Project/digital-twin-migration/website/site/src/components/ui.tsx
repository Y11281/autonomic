import { ArrowRight } from 'lucide-react';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/* Buttons: square corners — 0 radius is the identity. */
const BTN =
  'inline-flex h-11 items-center justify-center gap-2 rounded-none whitespace-nowrap px-5 font-display text-[15px] font-semibold leading-none transition-colors duration-150 select-none';

export const btnPrimary = cn(BTN, 'bg-electric text-white hover:bg-[#1A5FE6] active:bg-[#1755CC]');
export const btnOutlineLight = cn(
  BTN,
  'border border-white/80 text-white hover:bg-white/10 active:bg-white/20',
);
export const btnOutlineDark = cn(
  BTN,
  'border border-steel text-ink hover:border-ink hover:bg-light-steel active:bg-hairline',
);
export const iconBtn =
  'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-none border border-white/25 text-white transition-colors duration-150 hover:bg-white/10 active:bg-white/20';

export const chip =
  'inline-flex items-center rounded-machined border border-hairline bg-white px-2 py-0.5 font-mono text-[12px] leading-5 whitespace-nowrap text-steel-text';

/** Blue text link. A trailing "→" in the copy renders as an arrow icon. */
export function ArrowLink({
  label,
  href,
  className,
}: {
  label: string;
  href: string;
  className?: string;
}) {
  const text = label.replace(/\s*→$/, '');
  return (
    <a
      href={href}
      className={cn(
        'group inline-flex items-center gap-1.5 text-[14px] font-semibold text-electric transition-colors duration-150 hover:text-[#1755CC] hover:underline hover:underline-offset-4',
        className,
      )}
    >
      {text}
      {text !== label && (
        <ArrowRight
          size={16}
          strokeWidth={2.25}
          aria-hidden="true"
          className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:group-hover:translate-x-0"
        />
      )}
    </a>
  );
}
