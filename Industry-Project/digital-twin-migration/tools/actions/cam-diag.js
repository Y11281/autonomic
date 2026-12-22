(async () => {
  const t = window.twin;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  t.camera.position.set(3.4, 2.9, 2.75);
  t.controls.target.set(2, 2.03, 1.35);
  t.controls.update();
  t.render();
  const p0 = t.camera.position.toArray().map(x => +x.toFixed(3));
  await sleep(2000);
  const p1 = t.camera.position.toArray().map(x => +x.toFixed(3));
  return JSON.stringify({ p0, p1, fov: t.camera.fov, damping: t.controls.enableDamping, minD: t.controls.minDistance, maxD: t.controls.maxDistance, zoom: t.camera.zoom });
})()
