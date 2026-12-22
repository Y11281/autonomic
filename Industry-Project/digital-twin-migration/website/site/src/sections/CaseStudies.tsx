import { caseStudies } from '../content';
import { asset } from '../lib/asset';
import { Reveal, RevealGroup } from '../components/Reveal';
import { SectionHeader } from '../components/SectionHeader';
import { ArrowLink } from '../components/ui';

export function CaseStudies() {
  return (
    <section id="case-studies" className="section bg-light-steel">
      <div className="wrap">
        <SectionHeader eyebrow={caseStudies.eyebrow} title={caseStudies.title} />
        <RevealGroup className="mt-10 grid gap-5 min-[900px]:grid-cols-3">
          {caseStudies.cards.map((card, index) => (
            <Reveal key={card.name} delay={index * 0.07}>
              <article className="group flex h-full flex-col rounded-machined border border-hairline bg-white p-6">
                <div className="overflow-hidden rounded-photo border border-hairline">
                  <img
                    src={asset(card.image.src)}
                    alt={card.image.alt}
                    width={2000}
                    height={1459}
                    loading="lazy"
                    decoding="async"
                    className="aspect-[4/3] w-full bg-steel-deep object-contain transition-transform duration-500 ease-out group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                  />
                </div>
                <h3 className="mt-5 font-display text-[18px] font-bold leading-[1.2] text-ink">{card.name}</h3>
                <p className="mt-2 font-mono text-[12px] font-medium leading-[1.5] text-electric">{card.spec}</p>
                <p className="mt-3 text-[14px] leading-[1.6] text-ink">{card.story}</p>
                <div className="mt-auto pt-5">
                  <ArrowLink label={caseStudies.quoteLink} href={caseStudies.quoteHref} />
                </div>
              </article>
            </Reveal>
          ))}
        </RevealGroup>
      </div>
    </section>
  );
}
