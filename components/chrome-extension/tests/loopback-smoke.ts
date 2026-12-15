// Invoked by tests/nlp/loopback_smoke.py with a fresh loopback port and ephemeral token.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { validateAnalysisResult, type AnalysisRequest } from '../app/analysis-contract.ts';
import { HttpAnalysisProvider, checkService } from '../app/http-analysis.ts';

const { port, token, requests }: { port: number; token: string; requests: AnalysisRequest[] } =
  JSON.parse(readFileSync(0, 'utf8'));
await checkService(port);
const denied = await new HttpAnalysisProvider({ port, token: randomBytes(24).toString('hex') })
  .analyze(requests[0]);
assert.ok(denied.status !== 'complete' && denied.counts.analyzed === 0);
assert.equal(validateAnalysisResult(denied, requests[0]), null);

let posts = 0;
const provider = new HttpAnalysisProvider({
  port, token,
  fetchImpl: async (url, init) => {
    if (init?.method === 'POST') posts++;
    return fetch(url, init);
  },
});
const results = [];
for (const request of requests) {
  posts = 0;
  const result = await provider.analyze(request);
  assert.equal(result.status, 'complete', result.issue?.code);
  assert.equal(validateAnalysisResult(result, request), null);
  assert.equal(result.topics.status, 'unavailable');
  assert.equal(result.capabilities.confidenceCalibrated, true);
  if (request.batch.comments.length > 1000 || Buffer.byteLength(JSON.stringify(request)) > 1048576) {
    assert.ok(posts > 1, 'Oversized request must be split');
  }
  results.push(result);
}
process.stdout.write(JSON.stringify(results));
