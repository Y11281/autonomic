import { ChevronRight, Menu, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { brand, header, nav } from '../content';
import { CrosshairMark } from '../components/SectionHeader';
import { btnPrimary, cn, iconBtn } from '../components/ui';

export function Header() {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion();
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1280px)');
    const listener = (event: MediaQueryListEvent) => { if (event.matches) setOpen(false); };
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, []);
  useEffect(() => {
    if (!open) return;
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [open]);
  return <header className="on-dark sticky top-0 z-50 bg-steel">
    <div className="wrap flex h-[68px] items-center justify-between gap-3">
      <a href="#hero" aria-label={brand.name} className="flex min-w-0 items-center gap-2.5">
        <CrosshairMark square="#2C3138" className="h-8 w-8 shrink-0" />
        <span className="truncate font-display text-[14px] font-bold leading-none text-white min-[380px]:text-[15px] min-[400px]:text-[17px]">{brand.name}</span>
      </a>
      <nav aria-label="主导航" className="hidden items-center gap-1 xl:flex">{nav.map(item => <a className="nav-link" href={item.href} key={item.href}>{item.label}</a>)}</nav>
      <div className="flex shrink-0 items-center gap-2">
        <a href="#quality" className="hidden h-10 items-center border border-white/25 px-3 text-[14px] font-semibold text-white transition-colors hover:bg-white/10 sm:inline-flex">{header.callLabel}</a>
        <a href="#quality" aria-label={header.callLabel} className={cn(iconBtn, 'sm:hidden')}><CrosshairMark square="#2C3138" className="h-5 w-5" /></a>
        <a href={header.cta.href} className={cn(btnPrimary, 'hidden h-10 md:inline-flex')}>{header.cta.label}</a>
        <button type="button" className={cn(iconBtn, 'xl:hidden')} aria-expanded={open} aria-controls="site-menu" aria-label={open ? header.menuClose : header.menuOpen} onClick={() => setOpen(v => !v)}>
          {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        </button>
      </div>
    </div>
    <AnimatePresence>{open && <motion.nav id="site-menu" aria-label="页面章节" className="absolute inset-x-0 top-full border-t border-white/10 bg-steel shadow-[0_16px_32px_rgba(27,31,36,0.35)] xl:hidden" initial={reduce ? false : {opacity:0,y:-4}} animate={{opacity:1,y:0}} exit={{opacity:0}} transition={{duration:0.15}}>
      {nav.map(item => <a href={item.href} key={item.href} onClick={() => setOpen(false)} className="flex items-center justify-between border-b border-white/10 px-5 py-3.5 text-[15px] font-semibold text-white min-[400px]:px-8">{item.label}<ChevronRight size={16} className="text-electric" aria-hidden="true" /></a>)}
    </motion.nav>}</AnimatePresence>
  </header>;
}
