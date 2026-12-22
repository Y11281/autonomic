import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { 引擎 } = paths;
const { createServer } = await import(pathToFileURL(path.join(引擎, 'node_modules/vite/dist/node/index.js')).href);
const server = await createServer({
  configFile: path.join(引擎, 'vite.config.ts'),
  root: 引擎,
  server: {
    host: '127.0.0.1',
    port: 5199,
    strictPort: true,
    watch: {
      ignored: ['**/digital-twin-migration/**', '**/dist/**', '**/node_modules/**', '**/.cdp*/**'],
    },
  },
});
await server.listen();
console.log(`引擎 ready at http://127.0.0.1:5199 with migration/cache watching disabled`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
