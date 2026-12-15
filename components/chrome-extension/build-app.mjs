import { access, copyFile } from 'node:fs/promises';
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

// Bundle the exported in-browser EXP-10 model into dist-app when CIVICLENS_BROWSER_MODEL_PATH is set
// (kept outside public Git; CI tests inject synthetic browser models directly).
const modelSrc = process.env.CIVICLENS_BROWSER_MODEL_PATH;
if (modelSrc) {
  try {
    await access(modelSrc);
    await copyFile(modelSrc, 'dist-app/exp10-model.json');
  } catch {
    // Optional in CI / clean checkouts without local external artifacts.
  }
}
