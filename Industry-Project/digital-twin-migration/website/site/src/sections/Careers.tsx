import { Clock } from 'lucide-react';
import { careers } from '../content';
import { Reveal, RevealGroup } from '../components/Reveal';
import { SectionHeader } from '../components/SectionHeader';
import { ArrowLink, cn } from '../components/ui';

export function Careers() {
  return <section id="careers" className="section bg-light-steel"><div className="wrap">
    <SectionHeader eyebrow={careers.eyebrow} title={careers.title}/>
    <RevealGroup className="mt-10 grid gap-5 min-[900px]:grid-cols-3">
      {careers.roles.map((role,index)=><Reveal key={role.title} delay={index*.07}><article className="flex h-full flex-col rounded-machined border border-hairline bg-white p-6">
        <h3 className="font-display text-[18px] font-bold leading-[1.2] text-ink">{role.title}</h3>
        <p className="mt-3 text-[14px] leading-[1.6] text-steel-text">{role.line}</p>
        <ul className="mt-5 flex flex-wrap gap-2">{role.chips.map(chip=><li key={chip} className={cn('inline-flex items-center gap-1.5 rounded-machined bg-light-steel px-2 py-0.5 font-mono text-[12px] leading-5 text-steel')}><Clock size={12} aria-hidden="true" className="text-electric"/>{chip}</li>)}</ul>
      </article></Reveal>)}
    </RevealGroup>
    <Reveal className="mt-8 flex flex-wrap items-center justify-between gap-5 border-t border-hairline pt-6"><p className="text-[15px] text-ink">{careers.note}</p><ArrowLink label={careers.link} href={careers.linkHref}/></Reveal>
  </div></section>;
}
