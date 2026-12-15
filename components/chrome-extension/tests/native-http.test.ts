import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAnalysisRequest, validateAnalysisResult, type AnalysisRequest, type AnalysisResult } from '../app/analysis-contract.ts';
import { HttpAnalysisProvider, checkService } from '../app/http-analysis.ts';
import { getSyntheticFixture } from '../app/synthetic-fixtures.ts';

const token = 'synthetic-test-only'.repeat(2);
const health = { schemaVersion: 1, ready: true, modelLoaded: true, status: 'ok' };
const metadata = {
  schemaVersion: 1, modelId: 'EXP-10', providerVersion: 'civiclens-nlp-0.1.0-EXP-10',
  modelSha256: '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378',
  normalizationVersion: 'civiclens-v2-parity-1', decisionThreshold: 0.335,
  calibrationMethod: 'sigmoid', thresholdPolicy: 'oof_f1',
  capabilities: { supportsConfidence: true, confidenceCalibrated: true },
  defaults: { includeRepliesInAnalysis: false },
  limits: { maxComments: 1000, maxBodyBytes: 1048576, maxCommentChars: 10000 },
};

function request(n = 5, includeRepliesInAnalysis = false): AnalysisRequest {
  const replies = Math.floor(n / 2);
  return {
    schemaVersion: 1, scope: { includeRepliesInAnalysis },
    batch: {
      schemaVersion: 1, postRef: 'https://example.invalid/synthetic', surface: 'regular',
      scope: { includeReplies: true }, status: 'partial',
      issues: [{ code: 'coverage_unknown', message: 'Synthetic partial collection.' }],
      comments: Array.from({ length: n }, (_, i) => ({
        commentRef: 'c' + (i + 1), kind: i % 2 ? 'reply' : 'top_level',
        parentRef: i % 2 ? 'c1' : null, text: 'Synthetic row ' + i,
      })),
      coverage: {
        collected: n, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: n - replies },
        replies: { state: 'unknown', collected: replies },
      },
    },
  };
}

function result(q: AnalysisRequest): AnalysisResult {
  const eligible = q.batch.comments.filter(c => c.kind === 'top_level' || q.scope.includeRepliesInAnalysis);
  const classifications = eligible.filter(c => c.text !== '\u200b').map(({ commentRef }) => ({
    commentRef, label: commentRef === 'c1' ? 'actionable' as const : 'other' as const,
    confidence: commentRef === 'c1' ? 0.8 : 0.335, // Boundary scores may round up after classification.
  }));
  const refs = classifications.filter(c => c.label === 'actionable').map(c => c.commentRef);
  const analyzed = classifications.length;
  const collected = q.batch.comments.length;
  return {
    schemaVersion: 1, source: 'model', providerVersion: metadata.providerVersion, status: 'complete',
    postRef: q.batch.postRef, scope: q.scope, capabilities: { ...metadata.capabilities }, classifications,
    counts: {
      collected, analyzed, actionable: refs.length, other: analyzed - refs.length,
      excludedByScope: collected - eligible.length, unprocessed: eligible.length - analyzed,
      actionableRate: analyzed ? refs.length / analyzed : null,
    },
    topics: { status: 'unavailable', reason: 'Server-only detail', overlappingAssignments: false,
      items: [], unassignedCommentRefs: refs },
  };
}

function mockService(onPost: (q: AnalysisRequest, init: RequestInit) => Response | Promise<Response>,
  limits = metadata.limits): typeof fetch {
  return async (url, init) => {
    if (String(url).endsWith('/metadata')) return Response.json({ ...metadata, limits });
    return onPost(JSON.parse(String(init?.body)), init!);
  };
}

function provider(fetchImpl: typeof fetch, timeoutMs?: number) {
  return new HttpAnalysisProvider({ token, port: 8765, fetchImpl, timeoutMs });
}

function safeFailure(r: AnalysisResult, q: AnalysisRequest) {
  assert.equal(validateAnalysisResult(r, q), null);
  assert.notEqual(r.status, 'complete');
  assert.equal(r.counts.analyzed, 0);
  assert.equal(r.counts.actionableRate, null);
  assert.doesNotMatch(JSON.stringify(r), /Server-only|synthetic-test-only|raw-exception/);
}

test('checkService probes only public endpoints and rejects a stale model or unhealthy service', async t => {
  const calls: string[] = [];
  let ready = true;
  let sha = metadata.modelSha256;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).has('X-CivicLens-Token'), false);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    calls.push(String(url));
    return Response.json(url.endsWith('/health') ? { ...health, ready } : { ...metadata, modelSha256: sha });
  });
  await checkService(8877);
  assert.deepEqual(calls, ['http://127.0.0.1:8877/health', 'http://127.0.0.1:8877/metadata']);
  sha = 'Server-only detail';
  await assert.rejects(checkService(8877), e => e instanceof Error && !e.message.includes(sha));
  ready = false;
  sha = metadata.modelSha256;
  await assert.rejects(checkService(8877));
  const count = calls.length;
  await assert.rejects(checkService(65536));
  await assert.rejects(checkService(8765, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(calls.length, count);
});

test('each analysis verifies metadata before an authenticated, fixed loopback POST and strips server extras', async () => {
  const calls: string[] = [];
  const p = provider(async (url, init) => {
    calls.push(String(url));
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.referrerPolicy, 'no-referrer');
    const headers = new Headers(init.headers);
    if (String(url).endsWith('/metadata')) {
      assert.equal(headers.has('X-CivicLens-Token'), false);
      return Response.json(metadata);
    }
    assert.equal(init.method, 'POST');
    assert.equal(headers.get('X-CivicLens-Token'), token);
    assert.equal(headers.get('Content-Type'), 'application/json');
    assert.ok(!String(init.body).includes(token));
    const r = result(JSON.parse(String(init.body)));
    Object.assign(r.classifications[0], { detail: 'Server-only' });
    return Response.json({ ...r, extra: 'Server-only' });
  });
  for (const replies of [false, true]) {
    const q = request(5, replies);
    const r = await p.analyze(q);
    assert.equal(r.status, 'complete');
    assert.equal(validateAnalysisResult(r, q), null);
    assert.deepEqual(r.counts, result(q).counts);
    assert.deepEqual(r.classifications, result(q).classifications);
    assert.doesNotMatch(JSON.stringify(r), /Server-only|synthetic-test-only/);
  }
  const endpoints = ['http://127.0.0.1:8765/metadata', 'http://127.0.0.1:8765/v1/analyze'];
  assert.deepEqual(calls, [...endpoints, ...endpoints]);
  assert.ok(!JSON.stringify(p).includes(token));
});

test('count and UTF-8 byte splits preserve references, coverage, reply scope and global denominators', async () => {
  for (const replies of [true, false]) {
    for (const byBytes of [true, false]) {
      const q = request(9, replies);
      q.batch.comments[4].text = '\u200b';
      if (byBytes) for (const c of q.batch.comments) if (c.text !== '\u200b') c.text = '🌱"'.repeat(90);
      const original = structuredClone(q);
      const limits = { maxComments: byBytes ? 1000 : 3, maxBodyBytes: byBytes ? 1500 : 1048576, maxCommentChars: 10000 };
      const sent: string[] = [];
      let chunks = 0;
      const r = await provider(mockService((part, init) => {
        chunks++;
        const { comments, coverage } = part.batch;
        assert.equal(validateAnalysisRequest(part), null);
        assert.equal(part.scope.includeRepliesInAnalysis, replies);
        assert.equal(part.batch.scope.includeReplies, true);
        assert.equal(part.batch.status, 'partial');
        assert.equal(coverage.reportedEligibleTotal, null);
        assert.equal(coverage.topLevel.collected, comments.filter(c => c.kind === 'top_level').length);
        assert.equal(coverage.replies.collected, comments.length - coverage.topLevel.collected);
        for (const c of comments) {
          assert.equal(c.parentRef, c.kind === 'reply' && comments.some(x => x.commentRef === 'c1') ? 'c1' : null);
          sent.push(c.commentRef);
        }
        assert.ok(comments.length <= limits.maxComments);
        assert.ok(Buffer.byteLength(String(init.body)) <= limits.maxBodyBytes);
        return Response.json(result(part));
      }, limits)).analyze(q);
      assert.ok(chunks > 1);
      assert.deepEqual(sent, q.batch.comments.map(c => c.commentRef));
      assert.deepEqual(q, original);
      assert.equal(r.status, 'complete');
      assert.equal(validateAnalysisResult(r, q), null);
      assert.deepEqual(r.counts, result(q).counts);
      assert.deepEqual(r.classifications, result(q).classifications);
      assert.deepEqual(r.topics.unassignedCommentRefs, ['c1']);
    }
  }
});

test('zero eligible or processable records keep a null rate and never fabricate labels', async () => {
  const p = provider(mockService(q => Response.json(result(q))));
  for (const n of [0, 2]) {
    const q = request(n);
    if (n) q.batch.comments[0].text = '\u200b';
    const r = await p.analyze(q);
    assert.equal(validateAnalysisResult(r, q), null);
    assert.equal(r.status, 'complete');
    assert.equal(r.counts.actionableRate, null);
    assert.deepEqual(r.counts, result(q).counts);
    assert.deepEqual(r.classifications, []);
  }
});

test('wrong model, settings or limits block all authenticated traffic even after an earlier success', async () => {
  const q = request();
  let posts = 0;
  let fields: object = {};
  const p = provider(async (url, init) => {
    if (String(url).endsWith('/metadata')) {
      assert.equal(new Headers(init?.headers).has('X-CivicLens-Token'), false);
      return Response.json({ ...metadata, ...fields });
    }
    posts++;
    return Response.json(result(q));
  });
  assert.equal((await p.analyze(q)).status, 'complete');
  for (fields of [
    { schemaVersion: 2 }, { modelId: 'EXP-08' }, { modelSha256: 'wrong' }, { decisionThreshold: 0.34 },
    { providerVersion: 'wrong' }, { normalizationVersion: 'wrong' }, { thresholdPolicy: 'fixed' },
    { calibrationMethod: 'isotonic' }, { capabilities: { ...metadata.capabilities, confidenceCalibrated: false } },
    { capabilities: { ...metadata.capabilities, supportsConfidence: false } },
    { defaults: { includeRepliesInAnalysis: true } }, { limits: null },
    { limits: { ...metadata.limits, maxComments: 0 } }, { limits: { ...metadata.limits, maxBodyBytes: 1.5 } },
    { limits: { ...metadata.limits, maxCommentChars: '10000' } },
  ]) safeFailure(await p.analyze(q), q);
  assert.equal(posts, 1);
});

test('invalid configuration, duplicate references and demo requests never start network access', async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => { calls++; return Response.json(metadata); };
  const q = request();
  for (const options of [{ port: 0 }, { port: 1.5 }, { port: 65536 }, { token: 'short' },
    { token: token + '\nsecond-line' }, { timeoutMs: Number.NaN }]) {
    safeFailure(await new HttpAnalysisProvider({ port: 8765, token, fetchImpl, ...options }).analyze(q), q);
  }
  const p = provider(fetchImpl);
  assert.equal((await p.analyze(null as unknown as AnalysisRequest)).status, 'failed');
  assert.equal((await p.analyze({ ...q, fixtureId: 'infra-complete' })).status, 'failed');
  const demo = getSyntheticFixture('infra-complete')!;
  const registered = { ...q, fixtureId: demo.id, batch: demo.run.result! };
  assert.equal(validateAnalysisRequest(registered), null);
  safeFailure(await p.analyze(registered), registered);
  q.batch.comments[1].commentRef = 'c1';
  assert.equal((await p.analyze(q)).status, 'failed');
  assert.equal(calls, 0);
});

test('oversized individual records fail before the first POST, with Python Unicode character counting', async () => {
  const q = request(3);
  let posts = 0;
  const p = provider(mockService(part => {
    posts++;
    return Response.json(result(part));
  }, { maxBodyBytes: 900, maxComments: 1, maxCommentChars: 200 }));
  q.batch.comments[2].text = '🌱'.repeat(200);
  safeFailure(await p.analyze(q), q);
  q.batch.comments[2].text = 'x'.repeat(201);
  safeFailure(await p.analyze(q), q);
  assert.equal(posts, 0);
  q.batch.comments[2].text = '🌱'.repeat(50) + 'a'.repeat(110);
  assert.equal((await p.analyze(q)).status, 'complete');
  assert.equal(posts, 3);
});

test('invalid or unavailable service responses never return server details or partial classifications', async () => {
  const q = request(5);
  const secret = 'Server-only ' + token;
  for (const status of [302, 400, 401, 403, 413, 422, 500, 503]) {
    let posts = 0;
    const p = provider(mockService(part => ++posts === 1
      ? Response.json(result(part))
      : Response.json({ code: secret, message: secret }, { status }), { ...metadata.limits, maxComments: 2 }));
    const r = await p.analyze(q);
    assert.equal(posts, 2);
    safeFailure(r, q);
    if (status === 401) assert.equal(r.issue?.code, 'unauthorized');
  }
  for (const reply of [
    () => new Response('bogus', { headers: { 'content-type': 'application/json' } }),
    () => Response.json(result(q), { headers: { 'content-length': '99999999' } }),
    () => Response.json({ ...result(q), detail: 'x'.repeat(1_048_577) }),
    () => new Response(JSON.stringify(result(q)), { headers: { 'content-type': 'text/html' } }),
    () => { throw new Error('raw-exception ' + token); },
  ]) safeFailure(await provider(mockService(reply)).analyze(q), q);
});

test('rejects mismatched, uncalibrated, incomplete and malformed model results', async () => {
  const q = request();
  const mutations: ((r: AnalysisResult) => void)[] = [
    r => { r.source = 'synthetic_demo'; }, r => { r.postRef = 'Server-only'; },
    r => { r.providerVersion = 'Server-only'; }, r => { r.capabilities.confidenceCalibrated = false; },
    r => { r.counts.analyzed--; }, r => { r.counts.actionableRate = 0.8; },
    r => { r.classifications[0].commentRef = 'c2'; }, r => { r.classifications[1].commentRef = 'c1'; },
    r => { delete r.classifications[1].confidence; }, r => { r.classifications[0].confidence = 1.1; },
    r => { r.classifications[0].confidence = 0.334999; }, r => { r.classifications[1].confidence = 0.335001; },
    r => { r.topics.unassignedCommentRefs = []; }, r => { r.topics.unassignedCommentRefs = ['c3']; },
    r => { r.topics.status = 'insufficient_input'; }, r => { r.topics.overlappingAssignments = true; },
    r => { r.issue = { code: 'unsafe', message: 'Server-only detail' }; },
  ];
  for (const mutate of mutations) {
    const p = provider(mockService(part => {
      const r = result(part);
      mutate(r);
      return Response.json(r);
    }));
    safeFailure(await p.analyze(q), q);
  }
});

test('the printed threshold is compatible with both original labels', async () => {
  const q = request();
  const p = provider(mockService(part => {
    const r = result(part);
    r.classifications[0].confidence = 0.335;
    return Response.json(r);
  }));
  const r = await p.analyze(q);
  assert.equal(r.status, 'complete');
  assert.deepEqual(r.classifications.map(c => c.label), ['actionable', 'other', 'other']);
  assert.ok(r.classifications.every(c => c.confidence === 0.335));
});

test('a valid classification from another chunk invalidates the entire analysis', async () => {
  let posts = 0;
  const q = request(7);
  const p = provider(mockService(part => {
    const r = result(part);
    if (++posts === 2) r.classifications[0].commentRef = 'c7';
    return Response.json(r);
  }, { ...metadata.limits, maxComments: 2 }));
  safeFailure(await p.analyze(q), q);
  assert.equal(posts, 2);
});

test('explicit cancellation rejects with AbortError, including before dispatch and during a stalled fetch', async () => {
  const q = request();
  const controller = new AbortController();
  let calls = 0;
  let active: AbortSignal | null | undefined;
  const p = provider(async (_url, init) => {
    calls++;
    active = init?.signal;
    return new Promise<Response>(() => {});
  });
  await assert.rejects(p.analyze(q, AbortSignal.abort('private reason')), { name: 'AbortError' });
  assert.equal(calls, 0);
  const pending = p.analyze(q, controller.signal);
  controller.abort('private reason');
  await assert.rejects(pending, { name: 'AbortError', message: 'Analysis cancelled.' });
  assert.equal(calls, 1);
  assert.ok(active?.aborted);
});

test('deadline covers a stalled response body and cancels its reader', async () => {
  const q = request();
  let cancelled = false;
  const p = provider(mockService(() => new Response(new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; },
  }), { headers: { 'Content-Type': 'application/json' } })), 30);
  const r = await p.analyze(q);
  assert.equal(r.issue?.code, 'timeout');
  assert.equal(cancelled, true);
  safeFailure(r, q);
});
