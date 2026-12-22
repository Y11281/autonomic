const p=pages().find(p=>p.url().startsWith('http://127.0.0.1:4174'));usePage(p);return await p.screenshot({fullPage:false});
