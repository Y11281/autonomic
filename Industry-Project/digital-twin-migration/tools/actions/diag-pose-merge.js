(async () => {
  const seen = [];
  const es = new EventSource('/api/stream');
  es.addEventListener('pose', ev => {
    try {
      const p = JSON.parse(ev.data);
      const r = p.raw || {};
      seen.push({
        tick: p.tick,
        keys: Object.keys(r).sort().join(','),
        staticSig: r.staticSig ?? null,
        dressings: Array.isArray(r.dressings) ? r.dressings.length : null,
        halfExtents: Array.isArray(r.halfExtents) ? r.halfExtents.length : null,
        positions: Array.isArray(r.positions) ? r.positions.length : null,
        count: r.count ?? null,
      });
    } catch (e) { seen.push({ parseError: String(e) }); }
  });
  await new Promise(resolve => setTimeout(resolve, 4000));
  es.close();
  const cargo = window.twin?.cargo?.summary?.() ?? null;
  return JSON.stringify({ events: seen.length, first: seen[0] ?? null, last: seen[seen.length - 1] ?? null, withStatic: seen.filter(s => s.staticSig !== null).length, cargo });
})()