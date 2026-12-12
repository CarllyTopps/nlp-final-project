import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { offlineDefaults } from './contracts.ts';
import { emptyResult } from './result.ts';
import { collectFixture } from './runner.ts';
import type { CollectionResult } from './contracts.ts';

async function run(): Promise<CollectionResult> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      fixture: { type: 'string' },
      'include-replies': { type: 'boolean', default: false },
      'observation-ms': { type: 'string' },
      'max-actions': { type: 'string' },
      'max-records': { type: 'string' },
    },
  });
  if (positionals.length !== 1 || !values.fixture) {
    const result = emptyResult(null, values['include-replies']);
    result.issues.push({ code: 'fixture_required', message: 'Provide one Facebook post URL and --fixture with a local synthetic HTML file.' });
    return result;
  }
  const html = await readFile(values.fixture, 'utf8').catch(() => null);
  if (html === null) {
    const result = emptyResult(null, values['include-replies']);
    result.issues.push({ code: 'fixture_unreadable', message: 'The local synthetic HTML file could not be read.' });
    return result;
  }
  const budget = (value: string | undefined, fallback: number) =>
    value === undefined ? fallback : /^\d+$/.test(value) ? Number(value) : NaN;
  return collectFixture(positionals[0], html, {
    includeReplies: values['include-replies'],
    observationMs: budget(values['observation-ms'], offlineDefaults.observationMs),
    maxActions: budget(values['max-actions'], offlineDefaults.maxActions),
    maxRecords: budget(values['max-records'], offlineDefaults.maxRecords),
  });
}

const result = await run().catch(() => {
  const failure = emptyResult(null, false);
  failure.issues.push({ code: 'invalid_arguments', message: 'Check the URL, fixture path, and supported options.' });
  return failure;
});
console.log(JSON.stringify(result));
process.exitCode = result.status === 'failed' ? 1 : 0;
