import { motion, useReducedMotion } from 'motion/react';
import { hero } from '../content';
import { asset } from '../lib/asset';
import { Reveal } from '../components/Reveal';
import { btnOutlineLight, btnPrimary, cn } from '../components/ui';

export function Hero() {
  const reduce = useReducedMotion();
  return <section id="hero" className="on-dark relative isolate overflow-hidden bg-steel">
    <div className="absolute inset-0 overflow-hidden">
      <motion.img src={asset(hero.image.src)} alt={hero.image.alt} width={1920} height={1080}
        fetchPriority="high" decoding="async" className="h-full w-full object-cover object-[55%_50%]"
        initial={reduce ? false : { scale: 1.04 }} animate={{ scale: 1 }} transition={{ duration: 0.8, ease: [0.2, 0.6, 0.2, 1] }}/>
    </div>
    <div className="hero-scrim pointer-events-none absolute inset-0" aria-hidden="true" />
    <div className="hero-grid pointer-events-none absolute inset-0" aria-hidden="true" />
    <div className="wrap relative grid min-h-[560px] items-center py-10 md:min-h-[80vh] md:py-16">
      <div className="grid-cols-12 lg:grid"><div className="max-w-[610px] lg:col-span-7">
        <Reveal><p className="eyebrow text-electric-bright">{hero.eyebrow}</p></Reveal>
        <Reveal delay={0.06}><h1 className="mt-4 whitespace-pre-line font-display text-[clamp(40px,5.6vw,72px)] font-bold leading-[1.08] tracking-[-0.015em] text-white">{hero.title}</h1></Reveal>
        <Reveal delay={0.12}><p className="mt-5 max-w-[560px] text-[17px] leading-[1.65] text-[#E3E8ED] md:text-[18px]">{hero.body}</p></Reveal>
        <Reveal delay={0.18}><div className="mt-7 flex flex-wrap gap-3"><a className={btnPrimary} href={hero.primaryCta.href}>{hero.primaryCta.label}</a><a className={btnOutlineLight} href={hero.secondaryCta.href}>{hero.secondaryCta.label}</a></div></Reveal>
        <Reveal delay={0.24}><ul className="mt-7 flex flex-wrap gap-2">{hero.proof.map(item => <li key={item} className={cn('rounded-machined border border-white/25 bg-steel/75 px-2 py-1 font-mono text-[12px] leading-5 text-[#E3E8ED]')}>{item}</li>)}</ul>
          <p className="mt-5 text-[13px] font-semibold text-[#D9E1E9]">{hero.scope}</p>
        </Reveal>
      </div></div>
    </div>
  </section>;
}
