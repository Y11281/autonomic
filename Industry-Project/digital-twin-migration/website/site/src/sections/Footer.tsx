import { brand, credit, footer, mobileBar } from '../content';
import { CrosshairMark } from '../components/SectionHeader';
import { btnOutlineLight, btnPrimary, cn } from '../components/ui';

export function Footer() {
  return <footer id="footer" className="on-dark bg-steel-deep text-white">
    <div className="wrap grid gap-10 py-[60px] md:grid-cols-12 md:gap-5 md:py-[88px]">
      <div className="md:col-span-4">
        <div className="flex items-center gap-2.5"><CrosshairMark square="#3A4048" className="h-8 w-8 shrink-0"/><span className="font-display text-[17px] font-bold text-white">{brand.name}</span></div>
        <ul className="mt-5 space-y-2 text-[13px] leading-[1.6] text-steel-text-dark"><li>项目负责人：{brand.founder}</li><li>{footer.hours}</li></ul>
      </div>
      {footer.columns.map(column=><div key={column.title} className="md:col-span-4"><h2 className="eyebrow text-steel-text-dark">{column.title}</h2>
        {column.links && <ul className="mt-5 space-y-2">{column.links.map(link=><li key={link.href}><a className="text-[14px] font-semibold text-white hover:underline" href={link.href}>{link.label}</a></li>)}</ul>}
        {column.lines && <div className="mt-5 space-y-2 text-[13px] leading-[1.6] text-steel-text-dark">{column.lines.map(line=><p key={line}>{line}</p>)}{credit && <p><a href={credit.href} target="_blank" rel="noopener noreferrer" className="text-electric-bright hover:underline">{credit.label}</a></p>}</div>}
      </div>)}
    </div>
  </footer>;
}
export function MobileBar() {
  return <div className="on-dark fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-steel/95 backdrop-blur-md md:hidden" style={{paddingBottom:'env(safe-area-inset-bottom)'}}>
    <div className="wrap flex gap-2.5 py-2.5"><a href={mobileBar.call.href} className={cn(btnOutlineLight,'flex-1')}>{mobileBar.call.label}</a><a href={mobileBar.rfq.href} className={cn(btnPrimary,'flex-1')}>{mobileBar.rfq.label}</a></div>
  </div>;
}
