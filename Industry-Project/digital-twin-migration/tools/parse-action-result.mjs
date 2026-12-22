import { readFileSync } from 'node:fs';
const file = process.argv[2];
const s = readFileSync(file, 'utf8');
const line = s.split('\n').find((l) => l.startsWith('ACTION_RESULT '));
if (!line) { console.log('NO ACTION_RESULT; tail:\n' + s.slice(-600)); process.exit(0); }
const j = JSON.parse(line.slice('ACTION_RESULT '.length));
console.log(JSON.stringify(j.actionResult, null, 1).slice(0, 3000));
const cl = (j.after && j.after.consoleLines) || [];
console.log('consoleLines:', cl.length, 'warnings:', cl.filter((l) => l.includes('warning')).length);