import { build } from 'vite';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

await build({
  root,
  configFile: false,
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: path.join(root, 'src/sim/twin-runtime.mjs'),
    target: 'node24',
    outDir: path.join(root, 'dist/runtime'),
    emptyOutDir: false,
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: ['jolt-physics', 'three'],
      output: {
        format: 'es',
        entryFileNames: 'twin-runtime.mjs',
        codeSplitting: false,
      },
    },
  },
});
await copyFile(path.join(root, 'src/sim/twin-runtime-api.d.ts'), path.join(root, 'dist/runtime/twin-runtime.d.mts'));

console.log('独立运行时已构建：dist/runtime/twin-runtime.mjs（生产无 Vite SSR / editor demo）');
