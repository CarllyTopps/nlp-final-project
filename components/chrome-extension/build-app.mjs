import { copyFile } from 'node:fs/promises';
import { build as bundle } from 'esbuild';
import { build } from 'vite';

await build({
  root: 'app', base: './', configFile: false,
  build: { target: 'chrome120', outDir: '../dist-app', emptyOutDir: true },
});
await bundle({
  entryPoints: ['app/worker.ts', 'app/content.ts'], bundle: true, platform: 'browser',
  target: 'chrome120', format: 'iife', outdir: 'dist-app',
});
await copyFile('app/manifest.json', 'dist-app/manifest.json');
