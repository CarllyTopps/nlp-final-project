import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const extension = resolve(import.meta.dirname, '..');
const pin = '4344286f5af7da4115d02fd447c4be80d262896781a00a50275d3276485176a1';
const fixture = Buffer.from('{"synthetic":"packaging fixture only"}');
const digest = createHash('sha256').update(fixture).digest('hex');
const modelName = 'exp10-model.json';

test('native tests build and copy only the isolated package', async () => {
  const { scripts } = JSON.parse(await readFile(join(extension, 'package.json'), 'utf8'));
  assert.equal(scripts['build:app'], 'node build-app.mjs');
  assert.equal(scripts['build:test-app'], 'node build-app.mjs --test');
  assert.equal(scripts['test:app'], 'npm run build:test-app && node --test tests/native*.test.ts');
  for (const name of await readdir(import.meta.dirname)) {
    if (!/^native.*\.test\.ts$/.test(name)) continue;
    const source = await readFile(join(import.meta.dirname, name), 'utf8');
    assert.doesNotMatch(source, /\bcp\(\s*['"`]dist-app['"`]/, name);
  }
});

// Nest a disposable project under the extension so the copied CLI can resolve
// installed dependencies without symlinks, an install, or the real app sources.
async function sandbox(t) {
  const root = await mkdtemp(join(extension, '.package-test-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const cwd = join(root, 'project', 'components', 'chrome-extension');
  const app = join(cwd, 'app');
  const prod = join(cwd, 'dist-app');
  const isolated = join(cwd, 'dist-test-app');
  const artifact = join(root, 'synthetic.json');
  const cli = join(cwd, 'build-app.mjs');
  await mkdir(app, { recursive: true });
  await mkdir(prod);
  await writeFile(join(prod, 'keep'), 'existing package');
  await writeFile(artifact, fixture);
  const script = await readFile(join(extension, 'build-app.mjs'), 'utf8');
  await writeFile(cli, script);
  await writeFile(join(app, 'index.html'), '<script type="module" src="./main.js"></script>');
  await writeFile(join(app, 'main.js'),
    'globalThis.buildType = __CIVICLENS_TEST_BUILD__ ? "fixture-only" : "production-only";' +
    'globalThis.modelDigest = __CIVICLENS_MODEL_SHA256__;');
  await writeFile(join(app, 'manifest.json'), '{"manifest_version":3}');
  // A public directory must not supply extra files to either build.
  await mkdir(join(app, 'public'));
  await writeFile(join(app, 'public', modelName), 'unexpected asset');
  for (const file of ['content.ts', 'worker.ts']) await writeFile(join(app, file), 'void 0;');

  function run(args, modelPath, success) {
    const env = Object.fromEntries(Object.keys(process.env)
      .filter(key => key.toUpperCase() !== 'CIVICLENS_BROWSER_MODEL_PATH')
      .map(key => [key, process.env[key]]));
    if (modelPath !== undefined) env.CIVICLENS_BROWSER_MODEL_PATH = modelPath;
    const child = spawnSync(process.execPath, ['build-app.mjs', ...args], {
      cwd, env, encoding: 'utf8', timeout: 30_000,
    });
    assert.ifError(child.error);
    assert.equal(child.signal, null);
    assert.equal(child.status === 0, success, 'unexpected package command exit ' + child.status);
    if (!success) {
      assert.ok(!child.stderr.includes(artifact));
      assert.ok(!child.stderr.includes(fixture.toString()));
    }
    return child.stderr;
  }

  async function unchanged() {
    assert.deepEqual(await readdir(prod), ['keep']);
    assert.equal(await readFile(join(prod, 'keep'), 'utf8'), 'existing package');
    assert.ok(!(await readdir(cwd)).some(name => name.startsWith('.package-')));
  }
  return { cli, script, app, prod, isolated, artifact, run, unchanged };
}

async function checkBundle(dir, mode, sha) {
  for (const path of ['manifest.json', 'index.html', 'worker.js', 'content.js']) await readFile(join(dir, path));
  const assets = join(dir, 'assets');
  const script = (await readdir(assets)).find(name => name.endsWith('.js'));
  assert.ok(script);
  const code = await readFile(join(assets, script), 'utf8');
  assert.ok(code.includes(mode));
  assert.ok(code.includes(sha));
  assert.ok(!code.includes('__CIVICLENS_'));
}

test('test builds ignore inherited model paths and replace only the test package', async t => {
  const { isolated, artifact, run, unchanged } = await sandbox(t);
  await mkdir(isolated);
  await writeFile(join(isolated, modelName), 'stale synthetic file');
  for (const path of [artifact, undefined]) {
    run(['--test'], path, true);
    await unchanged();
    await checkBundle(isolated, 'fixture-only', pin);
    assert.ok(!(await readdir(isolated)).includes(modelName));
  }
});

test('production rejects missing, unreadable, wrong and in-project inputs before replacement', async t => {
  const { app, artifact, run, unchanged } = await sandbox(t);
  for (const [input, reason] of [
    [undefined, /CIVICLENS_BROWSER_MODEL_PATH/],
    [artifact + '.missing', /read/i],
    [artifact, /SHA-256/i],
    [join(app, 'manifest.json'), /outside/i],
  ]) {
    assert.match(run([], input, false), reason);
    await unchanged();
  }
  run(['--unknown'], artifact, false);
  await unchanged();
});

test('staged production replacement preserves the last package on bundler failure', async t => {
  const { cli, script, artifact, prod, app, run, unchanged } = await sandbox(t);
  // Only the disposable copy pins synthetic bytes. The actual CLI has no digest override.
  assert.ok(script.includes(pin));
  await writeFile(cli, script.replace(pin, digest));
  await writeFile(join(app, 'worker.ts'), 'const broken = ;');
  run([], artifact, false);
  await unchanged();
  await writeFile(join(app, 'worker.ts'), 'void 0;');
  run([], artifact, true);
  await checkBundle(prod, 'production-only', digest);
  assert.deepEqual(await readFile(join(prod, modelName)), fixture);
  assert.ok(!(await readdir(prod)).includes('keep'));
  run(['--test'], artifact, true);
  await checkBundle(prod, 'production-only', digest);
  assert.deepEqual(await readFile(join(prod, modelName)), fixture);
});
