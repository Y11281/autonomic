import { CheckCircle2, FileText, Upload, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useState, type FormEvent } from 'react';
import { brand, rfq, demoFormNote, localNotice } from '../content';
import { storageKeys } from '../lib/brand';
import { SectionHeader } from '../components/SectionHeader';
import { Reveal } from '../components/Reveal';
import { btnOutlineDark, btnPrimary } from '../components/ui';

type RecordEntry = { name: string; team: string; topic: string; notes: string; attachment: boolean; v: 1 };
function restore(): RecordEntry | null {
  try {
    const raw = localStorage.getItem(storageKeys.rfq);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const r = value as Record<string, unknown>;
      if (r.v === 1 && typeof r.name === 'string' && r.name.length <= 80 &&
        typeof r.team === 'string' && r.team.length <= 120 && typeof r.topic === 'string' && r.topic.length <= 80 &&
        typeof r.notes === 'string' && r.notes.length <= 2000 && typeof r.attachment === 'boolean') return r as RecordEntry;
    }
  } catch { /* invalid stored demo data falls back to an empty form */ }
  return null;
}
export function Rfq() {
  const reduce = useReducedMotion();
  const [saved, setSaved] = useState<RecordEntry | null>(restore);
  const [name, setName] = useState('');
  const [team, setTeam] = useState('');
  const [topic, setTopic] = useState<string>(rfq.needBy[0].label);
  const [notes, setNotes] = useState('');
  const [attachment, setAttachment] = useState(false);
  const [errors, setErrors] = useState<{name?: string; team?: string}>({});
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: typeof errors = {};
    if (!name.trim()) next.name = rfq.errors.required;
    if (!team.trim()) next.team = rfq.errors.required;
    setErrors(next);
    if (Object.keys(next).length) { document.getElementById(next.name ? 'project-name' : 'project-team')?.focus(); return; }
    const record: RecordEntry = { v:1, name:name.trim().slice(0,80), team:team.trim().slice(0,120), topic, notes:notes.trim().slice(0,2000), attachment };
    try { localStorage.setItem(storageKeys.rfq, JSON.stringify(record)); } catch { /* still show in-memory success */ }
    setSaved(record);
  }
  function reset() {
    try { localStorage.removeItem(storageKeys.rfq); } catch { /* unavailable storage */ }
    setSaved(null); setName(''); setTeam(''); setTopic(rfq.needBy[0].label); setNotes(''); setAttachment(false); setErrors({});
  }
  return <section id="rfq" className="section blueprint on-dark pb-[96px] md:pb-[88px]">
    <div className="wrap grid items-start gap-10 lg:grid-cols-12 lg:gap-5">
      <div className="lg:col-span-4"><SectionHeader dark eyebrow={rfq.eyebrow} title={rfq.title} />
        <Reveal><p className="mt-7 max-w-[34ch] text-[15px] leading-[1.65] text-[#DFE8F1]">{rfq.aside.promise}</p>
          <p className="mt-5 text-[14px] font-semibold text-white">{rfq.aside.callLabel}：{brand.founder}</p>
          <p className="mt-4 text-[13px] leading-relaxed text-[#D0D9E3]">{localNotice}</p>
        </Reveal>
      </div>
      <Reveal className="lg:col-span-8"><div className="max-w-[780px] rounded-machined bg-white p-6 md:p-8">
        <AnimatePresence mode="wait" initial={false}>{saved ? <motion.div key="saved" role="status" initial={reduce ? false : { opacity:0, y:12 }} animate={{ opacity:1,y:0 }} transition={{duration:reduce?0:0.25}} className="flex min-h-[320px] flex-col items-start justify-center">
          <CheckCircle2 size={44} className="text-electric" aria-hidden="true" />
          <h3 className="mt-5 font-display text-[clamp(24px,2.6vw,32px)] font-bold text-ink">{rfq.success.title(saved.name)}</h3>
          <p className="mt-3 text-[15px] leading-relaxed text-steel-text">{rfq.success.body}</p>
          <p className="mt-3 font-mono text-[13px] text-steel-text">{saved.team} · {saved.topic}</p>
          <button type="button" onClick={reset} className={`${btnOutlineDark} mt-6`}>{rfq.success.again}</button>
        </motion.div> : <motion.form key="form" noValidate onSubmit={submit} initial={false} className="grid gap-x-5 gap-y-5 md:grid-cols-2">
          <div><label htmlFor="project-name" className="label">{rfq.fields.name} *</label><input id="project-name" value={name} onChange={e=>{setName(e.target.value);setErrors(x=>({...x,name:undefined}));}} maxLength={80} className="field mt-2.5" aria-invalid={!!errors.name}/>{errors.name && <p className="mt-1 text-[13px] text-electric" role="alert">{errors.name}</p>}</div>
          <div><label htmlFor="project-team" className="label">{rfq.fields.company} *</label><input id="project-team" value={team} onChange={e=>{setTeam(e.target.value);setErrors(x=>({...x,team:undefined}));}} maxLength={120} className="field mt-2.5" aria-invalid={!!errors.team}/>{errors.team && <p className="mt-1 text-[13px] text-electric" role="alert">{errors.team}</p>}</div>
          <div className="md:col-span-2"><label htmlFor="project-notes" className="label">{rfq.fields.description}</label><textarea id="project-notes" rows={4} className="field mt-2.5" maxLength={2000} placeholder={rfq.placeholders.description} value={notes} onChange={e=>setNotes(e.target.value)}/></div>
          <div className="md:col-span-2"><label htmlFor="project-topic" className="label">{rfq.fields.needBy}</label><select id="project-topic" className="field mt-2.5" value={topic} onChange={e=>setTopic(e.target.value)}>{rfq.needBy.map(x=><option value={x.label} key={x.id}>{x.label}</option>)}</select></div>
          <div className="md:col-span-2"><span className="label">{rfq.fields.attachment}</span><AnimatePresence mode="wait" initial={false}>{attachment ? <motion.div key="chip" initial={reduce?false:{scale:.96,opacity:0}} animate={{scale:1,opacity:1}} transition={{duration:reduce?0:.15}} className="mt-3 flex min-h-14 items-center justify-between gap-3 border border-electric bg-electric-tint px-4"><span className="inline-flex min-w-0 items-center gap-2 font-mono text-[13px]"><FileText size={17} className="shrink-0 text-electric"/><span className="truncate">{rfq.upload.sample}</span></span><button type="button" aria-label={rfq.upload.removeLabel} onClick={()=>setAttachment(false)}><X size={18}/></button></motion.div> : <button key="add" type="button" onClick={()=>setAttachment(true)} className="mt-3 flex min-h-14 w-full items-center justify-center gap-2 border border-dashed border-steel-text px-4 text-[14px] font-semibold text-steel hover:border-electric hover:text-electric"><Upload size={18}/>{rfq.upload.idle}</button>}</AnimatePresence><p className="mt-2 text-[12px] text-steel-text">{rfq.upload.note}</p></div>
          <div className="flex flex-wrap items-center gap-4 md:col-span-2"><button type="submit" className={btnPrimary}>{rfq.submit}</button><span className="text-[12px] text-steel-text">{demoFormNote}</span></div>
        </motion.form>}</AnimatePresence>
      </div></Reveal>
    </div>
  </section>;
}
