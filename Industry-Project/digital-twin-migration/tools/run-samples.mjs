const p=pages().find(p=>p.url().includes(':5180/'));const result=await p.evaluate(()=>window.migration.samples());return {result,errors:globalThis.builderErrors?.slice(-20)};
