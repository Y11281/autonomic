import { CheckCircle2 } from 'lucide-react';
import { industries, quality } from '../content';
import { asset } from '../lib/asset';
import { Icon } from '../components/Icon';
import { Reveal, RevealGroup } from '../components/Reveal';
import { SectionHeader } from '../components/SectionHeader';

/** 'MOST QUOTED: milling + anodize' → yellow label + white detail. */
function splitTag(tag: string): [string, string] {
  const index = tag.indexOf(': ');
  return index === -1 ? [tag, ''] : [tag.slice(0, index + 1), tag.slice(index + 2)];
}

export function IndustriesQuality() {
  const [tagLabel, tagRest] = splitTag(quality.tag);

  return (
    <section id="quality" className="section bg-white">
      <div className="wrap grid gap-12 lg:grid-cols-2 lg:gap-5">
        {/* Industries */}
        <div>
          <SectionHeader eyebrow={industries.eyebrow} />
          <RevealGroup className="mt-8 grid gap-5 sm:grid-cols-2">
            {industries.tiles.map((tile, index) => (
              <Reveal key={tile.name} delay={index * 0.06}>
                <div className="h-full rounded-machined border border-hairline bg-light-steel p-6">
                  <Icon name={tile.icon} size={22} className="text-electric" />
                  <h3 className="mt-4 font-display text-[17px] font-bold leading-[1.2] text-ink">{tile.name}</h3>
                  <p className="mt-2 text-[14px] leading-[1.55] text-steel-text">{tile.line}</p>
                </div>
              </Reveal>
            ))}
          </RevealGroup>
        </div>

        {/* Quality */}
        <div className="relative self-start lg:mt-0">
          <div className="absolute -top-3 right-4 z-10 flex items-stretch overflow-hidden rounded-machined bg-ink shadow-[0_2px_8px_rgba(27,31,36,0.28)]">
            <span className="hazard-stripes w-6" aria-hidden="true" />
            <span className="px-3 py-1 font-mono text-[12px] font-medium leading-5 whitespace-nowrap text-white">
              <span className="font-semibold text-hazard">{tagLabel}</span> {tagRest}
            </span>
          </div>

          <div className="rounded-machined border border-hairline bg-white p-6">
            <SectionHeader eyebrow={quality.eyebrow} />
            <Reveal delay={0.05}>
              <div className="mt-6 overflow-hidden rounded-photo border border-hairline">
                <img
                  src={asset(quality.image.src)}
                  alt={quality.image.alt}
                  width={2000}
                  height={1459}
                  loading="lazy"
                  decoding="async"
                  className="aspect-[16/9] w-full object-contain bg-steel-deep"
                />
              </div>
            </Reveal>
            <RevealGroup>
              <div role="list" className="mt-6 space-y-3.5">
                {quality.items.map((item, index) => (
                  <Reveal key={item} delay={index * 0.06} role="listitem">
                    <div className="flex gap-3 text-[15px] leading-[1.5] text-ink">
                      <CheckCircle2
                        size={20}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="mt-px shrink-0 text-electric"
                      />
                      <span>{item}</span>
                    </div>
                  </Reveal>
                ))}
              </div>
            </RevealGroup>
          </div>
        </div>
      </div>
    </section>
  );
}
