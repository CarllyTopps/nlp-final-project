import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { build as bundle } from 'esbuild';
import { build } from 'vite';

// Digest of the exact exported browser JSON bytes, independent of the Python checkpoint digest.
const modelSha256 = '4344286f5af7da4115d02fd447c4be80d262896781a00a50275d3276485176a1';
const root = import.meta.dirname;
const args = process.argv.slice(2);
const isTestBuild = args.length === 1 && args[0] === '--test';
if (args.length && !isTestBuild) throw new Error('Usage: node build-app.mjs [--test]');

async function verifiedModel() {
  const source = process.env.CIVICLENS_BROWSER_MODEL_PATH;
  if (!source?.trim()) throw new Error('Production requires CIVICLENS_BROWSER_MODEL_PATH.');
  const unreadable = new Error('Unable to read the external browser model file.');
  const file = await realpath(source).catch(() => { throw unreadable; });
  const fromRepo = relative(resolve(root, '../..'), file);
  if (!isAbsolute(fromRepo) && fromRepo !== '..' && !fromRepo.startsWith('..' + sep)) {
    throw new Error('Keep the browser model outside the project checkout.');
  }
  const info = await stat(file).catch(() => { throw unreadable; });
  if (!info.isFile()) throw unreadable;
  const bytes = await readFile(file).catch(() => { throw unreadable; });
  if (createHash('sha256').update(bytes).digest('hex') !== modelSha256) {
    throw new Error('Browser model SHA-256 mismatch. Use the approved external export.');
  }
  return bytes;
}

async function buildPackage(outDir, model) {
  await build({
    root: join(root, 'app'), base: './', configFile: false, publicDir: false, envDir: false,
    define: {
      __CIVICLENS_TEST_BUILD__: JSON.stringify(isTestBuild),
      __CIVICLENS_MODEL_SHA256__: JSON.stringify(modelSha256),
    },
    build: { target: 'chrome120', outDir, emptyOutDir: false },
  });
  await bundle({
    absWorkingDir: root, entryPoints: ['app/worker.ts', 'app/content.ts'], bundle: true,
    platform: 'browser', target: 'chrome120', format: 'iife', outdir: outDir,
  });
  await copyFile(join(root, 'app/manifest.json'), join(outDir, 'manifest.json'));
  // Use the verified buffer, even if the source file changes during bundling.
  if (model) await writeFile(join(outDir, 'exp10-model.json'), model, { flag: 'wx' });
}

const model = isTestBuild ? null : await verifiedModel();
const destination = join(root, isTestBuild ? 'dist-test-app' : 'dist-app');
const stage = await mkdtemp(join(root, '.package-'));
const next = join(stage, 'next');
const previous = join(stage, 'previous');
let keepBackup = false;
try {
  await buildPackage(next, model);
  const current = await lstat(destination).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (current && !current.isDirectory()) throw new Error('Expected a regular package directory.');
  if (current) await rename(destination, previous);
  try {
    await rename(next, destination);
  } catch (error) {
    if (current) {
      // Keep the previous package for manual recovery if restoration itself fails.
      keepBackup = true;
      await rename(previous, destination);
      keepBackup = false;
    }
    throw error;
  }
} finally {
  if (!keepBackup) await rm(stage, { recursive: true, force: true, maxRetries: 3 });
}
