(async () => {
  const warns = [];
  const origWarn = console.warn.bind(console);
  console.warn = (...args) => { warns.push(args.map(a => (a instanceof Error ? a.message + ' | ' + (a.stack || '').split('\n')[1] : String(a))).join(' ')); origWarn(...args); };
  const origError = console.error.bind(console);
  console.error = (...args) => { warns.push('ERROR ' + args.map(a => (a instanceof Error ? a.message : String(a))).join(' ')); origError(...args); };
  const waitReady = async () => {
    for (let i = 0; i < 120; i++) {
      const t = window.twin;
      if (t?.model && t?.dashboard?.getLastFrame?.()?.raw && t?.live?.describe?.().length > 0) return true;
      await new Promise(r => setTimeout(r, 250));
    }
    return false;
  };
  const ready = await waitReady();
  const calls = [];
  const c = window.twin?.cargo;
  if (c?.update) {
    const orig = c.update.bind(c);
    c.update = (f, d) => {
      const r = f?.raw;
      if (calls.length < 8) calls.push({ schema: f?.schema ?? null, half: r?.halfExtents?.length ?? null, dress: r?.dressings?.length ?? null, pos: r?.positions?.length ?? null, delta: d ?? null });
      return orig(f, d);
    };
  }
  const statics = [];
  const es = new EventSource('/api/stream');
  es.addEventListener('pose', ev => {
    try {
      const r = JSON.parse(ev.data).raw || {};
      if (typeof r.staticSig === 'string') statics.push({ t: Date.now(), sig: r.staticSig.slice(0, 40), dressings: (r.dressings || []).length, half: (r.halfExtents || []).length });
    } catch {}
  });
  const batch = await (await fetch('/api/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commands: [{ kind: 'resume' }, { kind: 'step', seconds: 1 / 60 }, { kind: 'pause' }] }) })).json();
  const timeline = [];
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 500));
    const raw = window.twin?.dashboard?.getLastFrame?.()?.raw;
    timeline.push({ ms: i * 500, films: window.twin?.cargo?.summary?.()?.films ?? null, rawDressings: raw?.dressings?.length ?? null, clock: window.twin?.dashboard?.getLastFrame?.()?.simTime ?? null });
  }
  es.close();
  return JSON.stringify({ ready, batchOk: batch.ok, statics, warns: warns.slice(0, 6), warnCount: warns.length, calls, timeline: timeline.slice(0, 4) });
})()