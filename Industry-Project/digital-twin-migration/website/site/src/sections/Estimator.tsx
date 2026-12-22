import { ChevronRight, ArrowRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { estimator, estimatorUi } from '../content';
import { storageKeys } from '../lib/brand';
import { SectionHeader } from '../components/SectionHeader';
import { Reveal } from '../components/Reveal';
import { btnPrimary } from '../components/ui';

const DEFAULT = 0;
function restoredStep(): number {
  try {
    const raw = localStorage.getItem(storageKeys.estimate);
    if (!raw) return DEFAULT;
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const step = (value as {step?: unknown}).step;
      if (typeof step === 'number' && Number.isInteger(step) && step >= 0 && step < estimator.steps.length) return step;
    }
  } catch { /* malformed/unavailable localStorage: use the first step */ }
  return DEFAULT;
}
export function Estimator() {
  const [step, setStep] = useState(restoredStep);
  useEffect(() => {
    try { localStorage.setItem(storageKeys.estimate, JSON.stringify({step})); }
    catch { /* optional local persistence */ }
  }, [step]);
  const reduce = useReducedMotion();
  const current = estimator.steps[step];
  const progress = Math.round(((step + 1) / estimator.steps.length) * 100);
  return <section id="estimator" className="section blueprint on-dark">
    <div className="wrap"><SectionHeader dark eyebrow={estimator.eyebrow} title={estimator.title} />
      <div className="mt-10 grid gap-5 lg:grid-cols-2">
        <Reveal><div className="flex h-full flex-col rounded-machined bg-white p-6">
          <p className="label">{estimatorUi.hint}</p>
          <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label={estimatorUi.stage}>
            {estimator.steps.map((item, index) => <button key={item.id} type="button" aria-pressed={step === index}
              onClick={() => setStep(index)} className={step === index ? 'border-2 border-electric bg-electric-tint px-3 py-2 text-[14px] font-semibold text-ink' : 'border border-hairline bg-white px-3 py-2 text-[14px] font-medium text-ink hover:border-electric'}>
              <span className="font-mono text-electric">{String(index + 1).padStart(2,'0')}</span> {item.title}
            </button>)}
          </div>
          <p className="mt-7 text-[14px] font-semibold text-steel-text">{estimatorUi.main}：{estimator.steps.map(x=>x.title).join(' → ')}</p>
          <div className="mt-6 border-l-2 border-electric bg-light-steel px-4 py-3 text-[14px] text-ink"><b>{estimatorUi.supply}：</b>{estimator.supply.join(' → ')}</div>
          <p className="mt-5 text-[12px] leading-5 text-steel-text">{estimator.disclaimer}</p>
        </div></Reveal>
        <Reveal delay={0.06}><div className="flex h-full flex-col rounded-machined bg-steel-deep p-6 text-white">
          <p className="eyebrow text-electric-bright">{estimatorUi.stage} · {step + 1} / {estimator.steps.length}</p>
          <motion.div key={current.id} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity:1, y:0 }} transition={{ duration: reduce ? 0 : 0.18 }} aria-live="polite">
            <p className="mt-5 font-mono text-[clamp(42px,5vw,64px)] font-medium leading-none text-electric-bright">{String(step + 1).padStart(2,'0')}</p>
            <h3 className="mt-5 font-display text-[28px] font-bold">{current.title}</h3>
            <p className="mt-4 text-[16px] leading-relaxed text-[#DFE8F1]">{current.detail}</p>
            <p className="mt-6 border-t border-white/15 pt-4 font-mono text-[13px] leading-relaxed text-[#D4DDE7]">{estimatorUi.signal}：{current.signal}</p>
          </motion.div>
          <div className="mt-auto pt-8"><div className="h-1 bg-white/15" aria-label={`${estimatorUi.progress} ${progress}%`}><div className="h-full bg-electric" style={{ width: `${progress}%` }}/></div>
            <div className="mt-5 flex flex-wrap gap-3"><button type="button" disabled={step === 0} onClick={() => setStep(step - 1)} className="border border-white/60 px-4 py-2 text-[14px] disabled:opacity-40">{estimatorUi.prev}</button>
              <button type="button" disabled={step === estimator.steps.length - 1} onClick={() => setStep(step + 1)} className="inline-flex items-center gap-2 border border-white/60 px-4 py-2 text-[14px] disabled:opacity-40">{estimatorUi.next} <ArrowRight size={15}/></button>
              <a href={estimator.ctaHref} className={btnPrimary}>{estimatorUi.deviceCta} <ChevronRight size={16}/></a></div>
          </div>
        </div></Reveal>
      </div>
    </div>
  </section>;
}
