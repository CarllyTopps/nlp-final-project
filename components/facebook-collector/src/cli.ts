import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { offlineDefaults } from './contracts.ts';
import { emptyResult } from './result.ts';
import { collectFixture, collectLive } from './runner.ts';
import type { CollectionResult } from './contracts.ts';

async function run(): Promise<CollectionResult> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      fixture: { type: 'string' },
      live: { type: 'boolean', default: false },
      'authorized-post': { type: 'string' },
      'include-replies': { type: 'boolean', default: false },
      'observation-ms': { type: 'string' },
      'max-actions': { type: 'string' },
      'max-records': { type: 'string' },
    },
  });
  if (positionals.length !== 1 || values.live === Boolean(values.fixture)
      || (!values.live && values['authorized-post'] !== undefined)) {
    const result = emptyResult(null, values['include-replies']);
    result.issues.push({ code: 'invalid_arguments', message: 'Provide one Facebook post URL with either --fixture <local HTML> or --live --authorized-post <permalink>.' });
    return result;
  }
  const budget = (value: string | undefined, fallback: number) =>
    value === undefined ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
  const options = {
    includeReplies: values['include-replies'],
    observationMs: budget(values['observation-ms'], offlineDefaults.observationMs),
    maxActions: budget(values['max-actions'], values.live ? 0 : offlineDefaults.maxActions),
    maxRecords: budget(values['max-records'], offlineDefaults.maxRecords),
  };
  if (values.live) return collectLive(positionals[0], values['authorized-post'] ?? '', options);

  const html = await readFile(values.fixture!, 'utf8').catch(() => null);
  if (html === null) {
    const result = emptyResult(null, values['include-replies']);
    result.issues.push({ code: 'fixture_unreadable', message: 'The local synthetic HTML file could not be read.' });
    return result;
  }
  return collectFixture(positionals[0], html, options);
}

const result = await run().catch(() => {
  const failure = emptyResult(null, false);
  failure.issues.push({ code: 'invalid_arguments', message: 'Check the post URL and collection mode options.' });
  return failure;
});
console.log(JSON.stringify(result));
process.exitCode = result.status === 'failed' ? 1 : 0;
