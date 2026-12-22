import { motion, useInView, useReducedMotion } from 'motion/react';
import { useRef } from 'react';
import { equipment } from '../content';
import { asset } from '../lib/asset';
import { Reveal } from '../components/Reveal';
import { SectionHeader } from '../components/SectionHeader';

export function Equipment() {
  const body = useRef<HTMLTableSectionElement>(null);
  const inView = useInView(body, { once: true, margin: '0px 0px -6% 0px' });
  const reduce = useReducedMotion();

  return (
    <section id="equipment" className="section bg-white">
      <div className="wrap">
        <SectionHeader eyebrow={equipment.eyebrow} title={equipment.title} />
        <div className="mt-10 grid gap-5 xl:grid-cols-12">
          <Reveal className="xl:col-span-9">
            <div className="equip-scroll">
              <table className="equip-table">
                <caption className="sr-only">{equipment.tableCaption}</caption>
                <thead>
                  <tr>
                    {equipment.columns.map((column) => (
                      <th key={column} scope="col">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody ref={body}>
                  {equipment.rows.map((row, index) => (
                    <motion.tr
                      key={row.machine}
                      initial={reduce ? false : { opacity: 0 }}
                      animate={inView ? { opacity: 1 } : undefined}
                      transition={{ duration: 0.45, delay: reduce ? 0 : index * 0.04 }}
                    >
                      <td className="font-semibold text-ink">{row.machine}</td>
                      <td className="font-mono font-normal text-ink">{row.travel}</td>
                      <td className="font-mono font-normal text-ink">{row.source}</td>
                      <td className="font-mono font-medium text-electric">{row.tolerance}</td>
                      <td className="text-steel-text">{row.note}</td>
                    </motion.tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-[12px] leading-[1.5] text-steel-text">{equipment.note}</p>
          </Reveal>
          <Reveal className="xl:col-span-3" delay={0.06}>
            <figure className="overflow-hidden rounded-machined border border-hairline bg-light-steel xl:h-full">
              <img
                src={asset(equipment.image.src)}
                alt={equipment.image.alt}
                width={2000}
                height={1459}
                loading="lazy"
                decoding="async"
                className="aspect-[16/9] w-full object-contain md:aspect-[21/9] xl:aspect-auto xl:h-full"
              />
            </figure>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
