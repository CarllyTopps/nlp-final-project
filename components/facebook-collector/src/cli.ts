import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { offlineDefaults } from './contracts.ts';
import { emptyResult } from './result.ts';
import { collectFixture, collectLive } from './runner.ts';
import { terminalDebugLog } from './debug.ts';
import { openLoginProfile } from './profile.ts';
import type { CollectionResult } from './contracts.ts';
import type { CollectionRun } from './runner.ts';

async function run(signal: AbortSignal): Promise<CollectionResult> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      fixture: { type: 'string' },
      'rendered-fixture': { type: 'boolean', default: false },
      live: { type: 'boolean', default: false },
      'linked-panel': { type: 'boolean', default: false },
      debug: { type: 'boolean', default: false },
      progress: { type: 'boolean', default: false },
      'inspect-controls': { type: 'boolean', default: false },
      'persistent-profile': { type: 'boolean', default: false },
      'authorized-post': { type: 'string' },
      'include-replies': { type: 'boolean', default: false },
      'observation-ms': { type: 'string' },
      'max-actions': { type: 'string' },
      'max-records': { type: 'string' },
    },
  });
  if (positionals.length !== 1 || values.live === Boolean(values.fixture)
      || (values['linked-panel'] && (values['inspect-controls'] || (!values.live && !values['rendered-fixture'])))
      || (values['rendered-fixture'] && !values.fixture)
      || (!values.live && (values['authorized-post'] !== undefined || values.debug || values['persistent-profile'] || values['inspect-controls']))) {
    const result = emptyResult(null, values['include-replies']);
    result.issues.push({ code: 'invalid_arguments', message: 'Provide one Facebook post URL with either --fixture <local HTML> or --live --authorized-post <permalink>. Use --debug, --persistent-profile, and --inspect-controls only with --live.' });
    return result;
  }
  const budget = (value: string | undefined, fallback: number) =>
    value === undefined ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
  const options = {
    includeReplies: values['include-replies'],
    observationMs: budget(values['observation-ms'], offlineDefaults.observationMs),
    maxActions: values['inspect-controls'] ? 0 : budget(values['max-actions'], offlineDefaults.maxActions),
    maxRecords: budget(values['max-records'], offlineDefaults.maxRecords),
  };
  const control: CollectionRun = {
    linkedPanel: values['linked-panel'],
    signal, progress: values.progress ? terminalDebugLog : undefined,
    inspectControls: values['inspect-controls'] ? terminalDebugLog : undefined,
  };
  if (values.live) {
    return collectLive(positionals[0], values['authorized-post'] ?? '', options, values.debug ? terminalDebugLog : undefined,
      values['persistent-profile'], control);
  }

  const html = await readFile(values.fixture!, 'utf8').catch(() => null);
  if (html === null) {
    const result = emptyResult(null, values['include-replies']);
    result.issues.push({ code: 'fixture_unreadable', message: 'The local synthetic HTML file could not be read.' });
    return result;
  }
  return collectFixture(positionals[0], html, options, values['rendered-fixture'] ? 'rendered-actions' : 'synthetic', control);
}

if (process.argv.length === 3 && process.argv[2] === '--login') {
  process.exitCode = await openLoginProfile().catch(() => {
    console.error('The dedicated login session could not finish. Close the collector window and retry.');
    return false;
  }) ? 0 : 1;
} else {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  const result = await run(controller.signal).catch(() => {
    const failure = emptyResult(null, false);
    failure.issues.push({ code: 'invalid_arguments', message: 'Check the post URL and collection mode options.' });
    return failure;
  });
  await new Promise<void>(resolve => process.stderr.write('', () => resolve()));
  await new Promise<void>(resolve => process.stdout.write(JSON.stringify(result) + '\n', () => resolve()));
  // On Windows, the Playwright connection can outlive the operator's closed window.
  process.exit(result.status === 'failed' ? 1 : 0);
}
