import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import {
  validateAnalysisResult, type AnalysisRequest, type AnalysisResult,
} from '../app/analysis-contract.ts';
import { checkService, HttpAnalysisProvider } from '../app/http-analysis.ts';

// Independent wire fixtures from the Stage 5 API and ADR 0008. No service or artifact required.
const port = 18765;
const token = 'qa-only-'.repeat(4);
const canary = 'synthetic-private-marker';
const health = { schemaVersion: 1, status: 'ok', ready: true, modelLoaded: true };
const metadata = {
  schemaVersion: 1, modelId: 'EXP-10', providerVersion: 'civiclens-nlp-0.1.0-EXP-10',
  normalizationVersion: 'civiclens-v2-parity-1',
  modelSha256: '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378',
  decisionThreshold: 0.335, thresholdPolicy: 'oof_f1', calibrationMethod: 'sigmoid',
  capabilities: { supportsConfidence: true, confidenceCalibrated: true },
  defaults: { includeRepliesInAnalysis: false },
  limits: { maxBodyBytes: 1_048_576, maxComments: 1_000, maxCommentChars: 10_000 },
};

function batch(size = 3): AnalysisRequest {
  const comments: AnalysisRequest['batch']['comments'] = Array.from({ length: size }, (_, i) => ({
    commentRef: 'c' + (i + 1), kind: i === 1 ? 'reply' : 'top_level',
    parentRef: i === 1 ? 'c1' : null, text: canary + ' ' + i,
  }));
  const replies = size >= 2 ? 1 : 0;
  return {
    schemaVersion: 1, scope: { includeRepliesInAnalysis: false },
    batch: {
      schemaVersion: 1, postRef: 'https://example.invalid/posts/42', surface: 'regular',
      status: 'partial', scope: { includeReplies: true }, comments,
      coverage: {
        collected: size, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: size - replies },
        replies: { state: 'unknown', collected: replies },
      },
      issues: [{ code: 'coverage_unknown', message: 'Synthetic partial coverage.' }],
    },
  };
}

function prediction(input: AnalysisRequest): AnalysisResult {
  const eligible = input.batch.comments.filter(c => input.scope.includeRepliesInAnalysis || c.kind !== 'reply');
  const classifications: AnalysisResult['classifications'] = eligible.map(({ commentRef }) => ({
    commentRef, label: commentRef === 'c1' ? 'actionable' : 'other',
    confidence: commentRef === 'c1' ? 0.335 : 0.12,
  }));
  const refs = classifications.filter(c => c.label === 'actionable').map(c => c.commentRef);
  const collected = input.batch.comments.length;
  const analyzed = eligible.length;
  return {
    schemaVersion: 1, source: 'model', providerVersion: metadata.providerVersion, status: 'complete',
    postRef: input.batch.postRef, scope: input.scope, capabilities: { ...metadata.capabilities },
    counts: {
      collected, analyzed, actionable: refs.length, other: analyzed - refs.length,
      excludedByScope: collected - analyzed, unprocessed: 0,
      actionableRate: analyzed ? refs.length / analyzed : null,
    },
    classifications,
    topics: {
      status: 'unavailable', reason: 'Topic modeling is not yet enabled in the classification foundation.',
      overlappingAssignments: false, items: [], unassignedCommentRefs: refs,
    },
  };
}

// Keep even accidental calls outside the injected transport offline.
const offline = mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected global fetch'); });
after(() => {
  offline.mock.restore();
  assert.equal(offline.mock.callCount(), 0);
});

function service(respond: (req: AnalysisRequest, call: Request) => Response | Promise<Response> =
  req => Response.json(prediction(req))) {
  const calls: Request[] = [];
  const posts: AnalysisRequest[] = [];
  const info = structuredClone(metadata);
  const ready = { ...health };
  const fetchImpl: typeof fetch = async (url, init) => {
    const call = new Request(url, init);
    calls.push(call);
    switch (new URL(call.url).pathname) {
      case '/health': return Response.json(ready);
      case '/metadata': return Response.json(info);
      case '/v1/analyze': {
        const req = await call.json() as AnalysisRequest;
        posts.push(req);
        return respond(req, call);
      }
      default: return new Response(null, { status: 404 });
    }
  };
  const provider = new HttpAnalysisProvider({ port, token, fetchImpl });
  return { calls, posts, info, ready, fetchImpl, provider };
}

function assertSafeFailure(result: AnalysisResult, input: AnalysisRequest) {
  assert.ok(result.status === 'failed' || result.status === 'unavailable');
  assert.equal(validateAnalysisResult(result, input), null);
  const excludedByScope = input.scope.includeRepliesInAnalysis
    ? 0 : input.batch.comments.filter(c => c.kind === 'reply').length;
  const collected = input.batch.comments.length;
  assert.deepEqual(result.counts, {
    collected, analyzed: 0, actionable: 0, other: 0, actionableRate: null,
    excludedByScope, unprocessed: collected - excludedByScope,
  });
  assert.deepEqual(result.capabilities, { supportsConfidence: false, confidenceCalibrated: false });
  assert.ok(!JSON.stringify(result).includes(canary));
  assert.ok(!JSON.stringify(result).includes(token));
}

function assertTransport(call: Request, expectedPort: number) {
  const path = new URL(call.url).pathname;
  const post = path === '/v1/analyze';
  assert.equal(call.url, 'http://127.0.0.1:' + expectedPort + path);
  assert.equal(call.method, post ? 'POST' : 'GET');
  assert.equal(call.redirect, 'error');
  assert.equal(call.credentials, 'omit');
  assert.equal(call.cache, 'no-store');
  assert.equal(call.referrerPolicy, 'no-referrer');
  const custom = call.headers.get('X-CivicLens-Token');
  const bearer = call.headers.get('Authorization');
  if (post) {
    assert.ok(custom === token || bearer === 'Bearer ' + token);
    assert.match(call.headers.get('Content-Type') ?? '', /^application\/json\b/i);
  } else {
    assert.equal(custom, null);
    assert.equal(bearer, null);
    assert.equal(call.body, null);
  }
}

test('service check uses both public loopback probes and rejects a service that is not ready', async t => {
  const fake = service();
  t.mock.method(globalThis, 'fetch', fake.fetchImpl);
  await checkService(8765);
  assert.deepEqual(fake.calls.map(c => new URL(c.url).pathname).sort(), ['/health', '/metadata']);
  fake.calls.forEach(c => assertTransport(c, 8765));
  fake.ready.ready = false;
  await assert.rejects(checkService(8765));
  fake.ready.ready = true;
  fake.info.modelId = 'wrong-model';
  await assert.rejects(checkService(8765));
  assert.equal(fake.posts.length, 0);
});

test('metadata redirect, invalid JSON or transport error stops before submitting private input', async () => {
  for (const reply of [
    () => Response.redirect('https://example.invalid/redirect', 307),
    () => new Response(canary, { headers: { 'Content-Type': 'application/json' } }),
    () => { throw new TypeError(canary + token); },
  ]) {
    const calls: Request[] = [];
    const provider = new HttpAnalysisProvider({ port, token, fetchImpl: async (url, init) => {
      const call = new Request(url, init);
      calls.push(call);
      return reply();
    } });
    const input = batch();
    assertSafeFailure(await provider.analyze(input), input);
    assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/metadata']);
    assertTransport(calls[0], port);
  }
});

test('missing or unusable credentials keep the batch offline', async () => {
  const fake = service();
  for (const invalid of ['', 'x'.repeat(15), ' '.repeat(20), token + '\ninvalid']) {
    const provider = new HttpAnalysisProvider({ port, token: invalid, fetchImpl: fake.fetchImpl });
    const input = batch();
    assertSafeFailure(await provider.analyze(input), input);
  }
  assert.equal(fake.calls.length, 0);
});

test('only authenticated loopback POSTs carry analysis input and preserve scoped references', async () => {
  const fake = service();
  const input = batch();
  const result = await fake.provider.analyze(input);
  assert.equal(result.status, 'complete');
  assert.equal(validateAnalysisResult(result, input), null);
  assert.equal(result.source, 'model');
  assert.deepEqual(result.capabilities, metadata.capabilities);
  assert.deepEqual(result.counts, prediction(input).counts);
  assert.deepEqual(result.classifications, prediction(input).classifications);
  assert.deepEqual(result.topics.unassignedCommentRefs, ['c1']);
  assert.equal(fake.posts.length, 1);
  assert.equal(fake.posts[0].scope.includeRepliesInAnalysis, false);
  assert.ok(!JSON.stringify(fake.posts).includes(token));
  fake.calls.forEach(c => assertTransport(c, port));
});

test('six-decimal API rounding permits either decision at exactly 0.335', async () => {
  const fake = service(req => {
    const result = prediction(req);
    result.classifications[1].confidence = 0.335;
    return Response.json(result);
  });
  const input = batch();
  const result = await fake.provider.analyze(input);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.classifications.map(c => [c.label, c.confidence]),
    [['actionable', 0.335], ['other', 0.335]]);
});

for (const [field, value] of Object.entries({
  schemaVersion: 2, modelId: 'EXP-08', modelSha256: '0'.repeat(64), decisionThreshold: 0.5,
  capabilities: { supportsConfidence: true, confidenceCalibrated: false },
})) {
  test('metadata recheck blocks new POST and stale predictions on changed ' + field, async () => {
    const fake = service();
    const input = batch();
    assert.equal((await fake.provider.analyze(input)).status, 'complete');
    Object.assign(fake.info, { [field]: value });
    assertSafeFailure(await fake.provider.analyze(input), input);
    assert.equal(fake.posts.length, 1);
  });
}

const faults: Record<string, (r: AnalysisResult) => void> = {
  'wrong post': r => { r.postRef = canary; },
  'wrong scope': r => { r.scope.includeRepliesInAnalysis = true; },
  'demo source': r => { r.source = 'synthetic_demo'; },
  'wrong provider': r => { r.providerVersion = canary; },
  'uncalibrated scores': r => { r.capabilities.confidenceCalibrated = false; },
  'absent probability': r => { delete r.classifications[0].confidence; },
  'actionable below threshold': r => { r.classifications[0].confidence = 0.01; },
  'other above threshold': r => { r.classifications[1].confidence = 0.99; },
  'invalid probability': r => { r.classifications[0].confidence = 1.1; },
  'duplicate ref': r => { r.classifications[1].commentRef = r.classifications[0].commentRef; },
  'excluded reply': r => { r.classifications[1].commentRef = 'c2'; },
  'unknown ref': r => { r.classifications[1].commentRef = canary; },
  'inflated total': r => { r.counts.collected++; },
  'wrong denominator': r => { r.counts.actionableRate = 1 / 3; },
  'fabricated positives': r => { r.counts.actionable = 2; r.counts.other = 0; r.counts.actionableRate = 1; },
  'non-actionable topic ref': r => { r.topics.unassignedCommentRefs = ['c3']; },
};
for (const [name, corrupt] of Object.entries(faults)) {
  test('invalid response discards all predictions and diagnostics for ' + name, async () => {
    const fake = service(req => {
      const result = prediction(req);
      corrupt(result);
      return Response.json(result);
    });
    const input = batch();
    assertSafeFailure(await fake.provider.analyze(input), input);
    assert.equal(fake.posts.length, 1);
  });
}

test('a valid prediction cannot smuggle service diagnostics into the UI', async () => {
  const fake = service(req => {
    const result = prediction(req);
    result.topics.reason = canary;
    Object.assign(result.scope, { detail: token });
    Object.assign(result.counts, { trace: canary });
    return Response.json(result);
  });
  const input = batch();
  const result = await fake.provider.analyze(input);
  assert.equal(validateAnalysisResult(result, input), null);
  assert.ok(!JSON.stringify(result).includes(canary));
  assert.ok(!JSON.stringify(result).includes(token));
});

for (const status of [307, 401, 413, 422, 500, 503, 200]) {
  test('HTTP ' + status + ' with untrusted body yields a redacted failure without retry', async () => {
    const fake = service(() => new Response(canary + token, {
      status, headers: { Location: 'https://example.invalid/redirect' },
    }));
    const input = batch();
    assertSafeFailure(await fake.provider.analyze(input), input);
    assert.equal(fake.posts.length, 1);
    assert.equal(fake.calls.at(-1)?.url, 'http://127.0.0.1:' + port + '/v1/analyze');
    fake.calls.forEach(c => assertTransport(c, port));
  });
}

test('aborted input never starts discovery or inference', async () => {
  const fake = service();
  await assert.rejects(fake.provider.analyze(batch(), AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(fake.calls.length, 0);
});

function untilAborted(call: Request): Promise<Response> {
  return new Promise((_, reject) => {
    const abort = () => reject(new DOMException(canary, 'AbortError'));
    if (call.signal.aborted) abort();
    else call.signal.addEventListener('abort', abort, { once: true });
  });
}

test('timeout aborts pending transport and returns a safe failure', { timeout: 3000 }, async () => {
  const fake = service((_, call) => untilAborted(call));
  const provider = new HttpAnalysisProvider({ port, token, fetchImpl: fake.fetchImpl, timeoutMs: 50 });
  const input = batch();
  assertSafeFailure(await provider.analyze(input), input);
  assert.equal(fake.posts.length, 1);
  assert.equal(fake.calls.at(-1)?.signal.aborted, true);
});

test('explicit cancellation during a later POST rejects and stops the remaining chunks', { timeout: 3000 }, async () => {
  const controller = new AbortController();
  const fake = service((req, call) => {
    if (fake.posts.length === 1) return Response.json(prediction(req));
    queueMicrotask(() => controller.abort());
    return untilAborted(call);
  });
  fake.info.limits.maxComments = 2;
  await assert.rejects(fake.provider.analyze(batch(9), controller.signal), { name: 'AbortError' });
  assert.equal(fake.posts.length, 2);
  assert.equal(fake.calls.at(-1)?.signal.aborted, true);
});

test('a stale success arriving after cancellation cannot attach to a replacement run', { timeout: 3000 }, async () => {
  const controller = new AbortController();
  const previous = batch();
  const replacement = batch(4);
  replacement.batch.postRef = 'https://example.invalid/posts/43';
  let started!: () => void;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  const fake = service(async req => {
    if (req.batch.postRef === previous.batch.postRef) {
      started();
      await release; // Deliberately return a valid response even if the signal aborted.
    }
    return Response.json(prediction(req));
  });
  const cancelled = assert.rejects(fake.provider.analyze(previous, controller.signal), { name: 'AbortError' });
  await pending;
  controller.abort();
  const current = await fake.provider.analyze(replacement);
  finish();
  await cancelled;
  assert.equal(current.status, 'complete');
  assert.equal(validateAnalysisResult(current, replacement), null);
  assert.deepEqual(current.classifications, prediction(replacement).classifications);
  assert.equal(fake.posts.length, 2);
});

for (const kind of ['comment count', 'UTF-8 bytes']) {
  test('oversized batch by ' + kind + ' reconciles every chunk with the original batch', async () => {
    const input = batch(kind === 'comment count' ? 2000 : 160);
    if (kind === 'UTF-8 bytes') {
      for (const comment of input.batch.comments) comment.text += '\u754c'.repeat(3000);
    }
    const expected = prediction(input);
    const fake = service();
    const result = await fake.provider.analyze(input);
    assert.ok(fake.posts.length > 1);
    for (const req of fake.posts) {
      assert.ok(req.batch.comments.length <= metadata.limits.maxComments);
      assert.ok(Buffer.byteLength(JSON.stringify(req)) <= metadata.limits.maxBodyBytes);
      assert.equal(req.batch.coverage.collected, req.batch.comments.length);
      assert.equal(req.scope.includeRepliesInAnalysis, false);
    }
    assert.equal(validateAnalysisResult(result, input), null);
    assert.equal(result.status, 'complete');
    assert.deepEqual(result.classifications, expected.classifications);
    assert.deepEqual(result.counts, expected.counts);
    assert.deepEqual(result.topics.unassignedCommentRefs, expected.topics.unassignedCommentRefs);
  });
}

test('a later response from a different batch invalidates all earlier chunks', async () => {
  const fake = service(req => {
    const result = prediction(req);
    if (fake.posts.length === 2) result.postRef = canary;
    return Response.json(result);
  });
  fake.info.limits.maxComments = 2;
  const input = batch(8);
  assertSafeFailure(await fake.provider.analyze(input), input);
  assert.equal(fake.posts.length, 2);
});
