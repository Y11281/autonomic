(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(3000);
  const t = window.twin;
  return JSON.stringify({
    cargo: t?.cargo?.summary?.() ?? null,
    clock: t?.dashboard?.getLastFrame?.()?.clock ?? null,
    rawCount: t?.dashboard?.getLastFrame?.()?.raw?.count ?? null,
    dressings: (t?.dashboard?.getLastFrame?.()?.raw?.dressings ?? []).length,
  });
})()
