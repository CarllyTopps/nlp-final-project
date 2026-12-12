import { copyFile, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';

await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: { popup: 'src/popup.ts', collector: 'src/content.ts' },
  outdir: 'dist',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
});
for (const name of ['manifest.json', 'popup.html', 'popup.css']) {
  await copyFile(new URL(name, import.meta.url), new URL(`dist/${name}`, import.meta.url));
}
