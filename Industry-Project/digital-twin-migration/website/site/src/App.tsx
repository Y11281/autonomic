import { MotionConfig } from 'motion/react';
import { skipLink } from './content';
import { Header } from './sections/Header';
import { Hero } from './sections/Hero';
import { Capabilities } from './sections/Capabilities';
import { Equipment } from './sections/Equipment';
import { Estimator } from './sections/Estimator';
import { CaseStudies } from './sections/CaseStudies';
import { IndustriesQuality } from './sections/IndustriesQuality';
import { Rfq } from './sections/Rfq';
import { Careers } from './sections/Careers';
import { Footer, MobileBar } from './sections/Footer';

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <a
        href="#capabilities"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:bg-white focus:px-4 focus:py-2 focus:text-[14px] focus:font-semibold focus:text-ink"
      >
        {skipLink}
      </a>
      <Header />
      <main>
        <Hero />
        <Capabilities />
        <Equipment />
        <Estimator />
        <CaseStudies />
        <IndustriesQuality />
        <Rfq />
        <Careers />
      </main>
      <Footer />
      <MobileBar />
    </MotionConfig>
  );
}
