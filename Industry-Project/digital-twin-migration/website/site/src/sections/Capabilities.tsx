import { capabilities } from '../content';
import { Icon } from '../components/Icon';
import { Reveal, RevealGroup } from '../components/Reveal';
import { SectionHeader } from '../components/SectionHeader';
import { ArrowLink, cn } from '../components/ui';

export function Capabilities() {
  return (
    <section id="capabilities" className="section bg-light-steel">
      <div className="wrap">
        <SectionHeader eyebrow={capabilities.eyebrow} title={capabilities.title} />
        <RevealGroup className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {capabilities.cards.map((card, index) => (
            <Reveal key={card.name} delay={index * 0.06}>
              <article className="flex h-full flex-col rounded-machined border border-hairline bg-white p-6">
                <IconTile icon={card.icon} />
                <h3 className="mt-5 font-display text-[18px] font-bold leading-[1.2] text-ink">{card.name}</h3>
                <p className="mt-2 font-mono text-[13px] font-medium leading-[1.5] text-electric">
                  {card.tolerance}
                </p>
                <p className="mt-3 text-[14px] leading-[1.55] text-steel-text">{card.detail}</p>
                <ul className="no-scrollbar mt-4 flex gap-2 overflow-x-auto sm:flex-wrap sm:overflow-visible">
                  {card.materials.map((material) => (
                    <li key={material} className={chipClass}>
                      {material}
                    </li>
                  ))}
                </ul>
                <div className="mt-auto border-t border-hairline pt-4">
                  <ArrowLink label={capabilities.quoteLink} href={capabilities.quoteHref} />
                </div>
              </article>
            </Reveal>
          ))}
        </RevealGroup>
      </div>
    </section>
  );
}

const chipClass = cn(
  'inline-flex shrink-0 items-center rounded-machined border border-hairline bg-white px-2 py-0.5',
  'font-mono text-[12px] font-normal leading-5 whitespace-nowrap text-steel-text',
);

function IconTile({ icon }: { icon: (typeof capabilities.cards)[number]['icon'] }) {
  return (
    <span className="inline-flex h-9 w-9 items-center justify-center rounded-machined border border-hairline bg-light-steel text-steel">
      <Icon name={icon} />
    </span>
  );
}
