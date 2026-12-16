import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  failedAnalysis,
  unavailableAnalysis,
  validateAnalysisResult,
  type AnalysisRequest,
  type AnalysisResult,
  type TopicAnalysis,
} from '../app/analysis-contract.ts';
import {
  ENABLE_TOPICS_UI,
  HttpTopicProvider,
  buildLoopbackTopicsUrl,
  extractActionableTopicRequest,
  mergeTopicsIntoAnalysis,
  validateTopicAnalysis,
  validateTopicRequest,
  type TopicRequest,
} from '../app/topic-provider.ts';

const token = 'synthetic-topics-token-0123456789';
const postRef = 'https://www.facebook.com/qa.synthetic.lgu/posts/9001';

function makeAnalysisRequest(): AnalysisRequest {
  return {
    schemaVersion: 1,
    scope: { includeRepliesInAnalysis: false },
    batch: {
      schemaVersion: 1,
      postRef,
      surface: 'regular',
      scope: { includeReplies: true },
      status: 'complete',
      issues: [],
      comments: [
        { commentRef: 'a1', parentRef: null, kind: 'top_level', text: 'Please unclog the drainage canal on Mabini Street.' },
        { commentRef: 'a2', parentRef: null, kind: 'top_level', text: 'Pakiayos po ang baradong kanal malapit sa palengke.' },
        { commentRef: 'a3', parentRef: null, kind: 'top_level', text: 'Kindly repair the busted streetlight bulb at Zone 2.' },
        { commentRef: 'a4', parentRef: null, kind: 'top_level', text: 'Please repaint the faded crosswalk markings near the clinic.' },
        { commentRef: 'o1', parentRef: null, kind: 'top_level', text: 'Salamat po sa maagang abiso sa barangay.' },
        { commentRef: 'r1', parentRef: 'a1', kind: 'reply', text: 'Please check the drainage grate on the corner too.' },
      ],
      coverage: {
        collected: 6,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 0,
        skippedCandidates: 0,
        topLevel: { state: 'complete', collected: 5 },
        replies: { state: 'complete', collected: 1 },
      },
    },
  };
}

function makeCompletedExp10Result(req: AnalysisRequest): AnalysisResult {
  const result: AnalysisResult = {
    schemaVersion: 1,
    postRef: req.batch.postRef,
    source: 'model',
    providerVersion: 'civiclens-nlp-0.1.0-EXP-10',
    scope: { includeRepliesInAnalysis: false },
    capabilities: { supportsConfidence: true, confidenceCalibrated: true },
    status: 'complete',
    counts: {
      collected: 6,
      analyzed: 5,
      actionable: 4,
      other: 1,
      excludedByScope: 1,
      unprocessed: 0,
      actionableRate: 4 / 5,
    },
    classifications: [
      { commentRef: 'a1', label: 'actionable', confidence: 0.912 },
      { commentRef: 'a2', label: 'actionable', confidence: 0.876 },
      { commentRef: 'a3', label: 'actionable', confidence: 0.841 },
      { commentRef: 'a4', label: 'actionable', confidence: 0.618 },
      { commentRef: 'o1', label: 'other', confidence: 0.084 },
    ],
    topics: {
      status: 'unavailable',
      reason: 'Topic modeling is not enabled.',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['a1', 'a2', 'a3', 'a4'],
    },
  };
  assert.equal(validateAnalysisResult(result, req), null);
  return result;
}

function makeTopicRequest(): TopicRequest {
  return {
    schemaVersion: 1,
    postRef,
    actionableComments: [
      { commentRef: 'a1', text: 'Please unclog the drainage canal on Mabini Street.' },
      { commentRef: 'a2', text: 'Pakiayos po ang baradong kanal malapit sa palengke.' },
      { commentRef: 'a3', text: 'Kindly repair the busted streetlight bulb at Zone 2.' },
      { commentRef: 'a4', text: 'Please repaint the faded crosswalk markings near the clinic.' },
    ],
  };
}

function makeValidAvailableTopics(): TopicAnalysis {
  return {
    status: 'available',
    overlappingAssignments: false,
    items: [
      {
        topicId: 'topic-1',
        label: 'drainage canal Â· baradong kanal',
        keywords: ['drainage canal', 'baradong kanal', 'palengke'],
        commentRefs: ['a1', 'a2'],
      },
      {
        topicId: 'topic-2',
        label: 'busted streetlight Â· zone',
        keywords: ['busted streetlight', 'bulb'],
        commentRefs: ['a3'],
      },
    ],
    unassignedCommentRefs: ['a4'],
  };
}

test('PART 4 compile-time feature gate keeps ENABLE_TOPICS_UI strictly false', () => {
  assert.strictEqual(ENABLE_TOPICS_UI, false);
  assert.equal(typeof ENABLE_TOPICS_UI, 'boolean');
});

test('loopback-only enforcement rejects non-127.0.0.1 hosts, invalid ports, and bad config with zero network calls', async () => {
  assert.equal(buildLoopbackTopicsUrl(8765), 'http://127.0.0.1:8765/v1/topics');
  assert.equal(buildLoopbackTopicsUrl(80), 'http://127.0.0.1/v1/topics');

  for (const badHost of [
    '',
    'localhost',
    '0.0.0.0',
    '::1',
    '[::1]',
    '127.0.0.2',
    '192.168.1.50',
    'external.example.invalid',
    'http://127.0.0.1',
    '127.0.0.1@evil.example.invalid',
    ' 127.0.0.1 ',
  ]) {
    assert.throws(() => buildLoopbackTopicsUrl(8765, badHost), RangeError);
  }

  for (const badPort of [0, -1, 1.5, 65536, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => buildLoopbackTopicsUrl(badPort), RangeError);
  }

  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls++;
    return Response.json(makeValidAvailableTopics());
  };

  const req = makeTopicRequest();
  const expectedRefs = req.actionableComments.map(c => c.commentRef);
  for (const override of [
    { host: 'localhost' },
    { host: '0.0.0.0' },
    { host: 'evil.example.invalid' },
    { port: 0 },
    { port: 65536 },
    { port: 8765.5 },
    { token: 'too-short' },
    { token: token + '\nheader-inject' },
    { token: ' ' + token },
    { timeoutMs: 0 },
    { timeoutMs: Number.NaN },
  ]) {
    const provider = new HttpTopicProvider({ port: 8765, token, fetchImpl, ...override });
    assert.ok(!JSON.stringify(provider).includes(token));
    const res = await provider.discover(req);
    assert.equal(res.status, 'failed');
    assert.deepEqual(res.items, []);
    assert.equal(res.overlappingAssignments, false);
    assert.deepEqual(res.unassignedCommentRefs, expectedRefs);
    assert.ok(res.reason && res.reason.trim().length > 0);
    assert.ok(!res.reason.includes(token));
  }

  // Invalid TopicRequest also fails closed before any network call.
  const validProvider = new HttpTopicProvider({ port: 8765, token, fetchImpl });
  assert.ok(!JSON.stringify(validProvider).includes(token));
  for (const badReq of [
    null,
    { schemaVersion: 2, postRef, actionableComments: [] },
    { schemaVersion: 1, postRef: '   ', actionableComments: [] },
    {
      schemaVersion: 1,
      postRef,
      actionableComments: [
        { commentRef: 'a1', text: 'One' },
        { commentRef: 'a1', text: 'Duplicate ref' },
      ],
    },
  ]) {
    assert.notEqual(validateTopicRequest(badReq as unknown as TopicRequest), null);
    const res = await validProvider.discover(badReq as unknown as TopicRequest);
    assert.equal(res.status, 'failed');
    assert.deepEqual(res.items, []);
  }
  assert.equal(calls, 0);
});

test('HttpTopicProvider sends authenticated loopback POST, validates available & insufficient_input responses, and strips extras', async () => {
  const req = makeTopicRequest();
  const seenUrls: string[] = [];

  const availableProvider = new HttpTopicProvider({
    port: 8765,
    token,
    fetchImpl: async (url, init) => {
      seenUrls.push(String(url));
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.cache, 'no-store');
      assert.equal(init?.referrerPolicy, 'no-referrer');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('X-CivicLens-Token'), token);
      assert.equal(headers.get('Content-Type'), 'application/json');
      const rawBody = String(init?.body);
      assert.ok(!rawBody.includes(token));
      assert.deepEqual(JSON.parse(rawBody), req);

      const payload = makeValidAvailableTopics();
      return Response.json({
        ...payload,
        serverDebug: 'Server-only-secret',
        items: payload.items.map(t => ({ ...t, internalScore: 0.99, extra: 'Server-only-secret' })),
      });
    },
  });

  const available = await availableProvider.discover(req);
  assert.deepEqual(seenUrls, ['http://127.0.0.1:8765/v1/topics']);
  assert.equal(available.status, 'available');
  assert.equal(Object.prototype.hasOwnProperty.call(available, 'reason'), false);
  assert.deepEqual(available, makeValidAvailableTopics());
  assert.doesNotMatch(JSON.stringify(available), /Server-only-secret|internalScore/);

  // Valid insufficient_input response preserves honest user-safe reason.
  const insufficientReason = 'Too few actionable comments for topic modeling (4 actionable; minimum 10 required).';
  const insufficientProvider = new HttpTopicProvider({
    port: 8765,
    token,
    fetchImpl: async () => Response.json({
      status: 'insufficient_input',
      reason: insufficientReason,
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['a1', 'a2', 'a3', 'a4'],
      serverExtra: 'Server-only-secret',
    }),
  });
  const insufficient = await insufficientProvider.discover(req);
  assert.equal(insufficient.status, 'insufficient_input');
  assert.equal(insufficient.reason, insufficientReason);
  assert.deepEqual(insufficient.items, []);
  assert.deepEqual(insufficient.unassignedCommentRefs, ['a1', 'a2', 'a3', 'a4']);
  assert.doesNotMatch(JSON.stringify(insufficient), /Server-only-secret/);

  // Sensitive reason containing token or machine path is sanitized to safe fallback.
  for (const leakyReason of [
    `Internal error using ${token}`,
    'Failed loading C:\\Users\\private\\encoder\\weights.bin',
    'Missing /home/alice/secrets/model',
    req.actionableComments[0].text,
    'Internal diagnostic from the embedding provider',
  ]) {
    const sanitizingProvider = new HttpTopicProvider({
      port: 8765,
      token,
      fetchImpl: async () => Response.json({
        status: 'unavailable',
        reason: leakyReason,
        overlappingAssignments: false,
        items: [],
        unassignedCommentRefs: ['a1', 'a2', 'a3', 'a4'],
      }),
    });
    const res = await sanitizingProvider.discover(req);
    assert.equal(res.status, 'unavailable');
    assert.notEqual(res.reason, leakyReason);
    assert.ok(res.reason && !res.reason.includes(token));
    assert.doesNotMatch(res.reason, /Users|home|weights\.bin/);
  }
});

test('HttpTopicProvider fails closed on invalid HTTP responses, redirects, oversized payloads, and contract violations', async () => {
  const req = makeTopicRequest();
  const inputRefs = req.actionableComments.map(c => c.commentRef);
  const secret = 'Server-only ' + token;

  // HTTP error statuses -> fail closed (failed for auth/4xx/500, unavailable for 404/503).
  for (const status of [302, 400, 401, 403, 413, 422, 500]) {
    const provider = new HttpTopicProvider({
      port: 8765,
      token,
      fetchImpl: async () => Response.json({ code: secret, message: secret }, { status }),
    });
    const res = await provider.discover(req);
    assert.equal(res.status, 'failed', `Expected status ${status} to return failed`);
    assert.deepEqual(res.items, []);
    assert.deepEqual(res.unassignedCommentRefs, inputRefs);
    assert.doesNotMatch(JSON.stringify(res), /Server-only|synthetic-topics-token/);
  }

  for (const status of [404, 503]) {
    const provider = new HttpTopicProvider({
      port: 8765,
      token,
      fetchImpl: async () => Response.json({ code: secret, message: secret }, { status }),
    });
    const res = await provider.discover(req);
    assert.equal(res.status, 'unavailable', `Expected status ${status} to return unavailable`);
    assert.deepEqual(res.items, []);
    assert.deepEqual(res.unassignedCommentRefs, inputRefs);
    assert.doesNotMatch(JSON.stringify(res), /Server-only|synthetic-topics-token/);
  }

  // Network transport error -> unavailable without leaking exception message.
  const offlineProvider = new HttpTopicProvider({
    port: 8765,
    token,
    fetchImpl: async () => {
      throw new TypeError(`connect ECONNREFUSED ${secret}`);
    },
  });
  const offlineRes = await offlineProvider.discover(req);
  assert.equal(offlineRes.status, 'unavailable');
  assert.deepEqual(offlineRes.unassignedCommentRefs, inputRefs);
  assert.doesNotMatch(JSON.stringify(offlineRes), /Server-only|synthetic-topics-token|ECONNREFUSED/);

  // Malformed transport responses (bad JSON, wrong content-type, oversized body, redirected URL).
  const redirected = Response.json(makeValidAvailableTopics());
  Object.defineProperty(redirected, 'url', { value: 'https://evil.example.invalid/v1/topics' });
  const badReplies: Array<() => Response> = [
    () => new Response('not-json', { headers: { 'content-type': 'application/json' } }),
    () => new Response(JSON.stringify(makeValidAvailableTopics()), { headers: { 'content-type': 'text/html' } }),
    () => Response.json(makeValidAvailableTopics(), { headers: { 'content-length': '99999999' } }),
    () => Response.json({ ...makeValidAvailableTopics(), pad: 'x'.repeat(2048) }),
    () => redirected,
  ];
  for (const buildReply of badReplies) {
    const provider = new HttpTopicProvider({
      port: 8765,
      token,
      maxResponseBytes: 1024,
      fetchImpl: async () => buildReply(),
    });
    const res = await provider.discover(req);
    assert.equal(res.status, 'failed');
    assert.deepEqual(res.items, []);
    assert.deepEqual(res.unassignedCommentRefs, inputRefs);
  }

  // Contract-violating JSON payloads must all fail closed to status === 'failed'.
  const base = makeValidAvailableTopics();
  const invalidPayloads: unknown[] = [
    null,
    [],
    { ...base, status: 'complete' },
    { ...base, reason: 'Must be omitted when available' },
    { ...base, items: [] },
    // Non-actionable / unknown reference.
    { ...base, items: [{ ...base.items[0], commentRefs: ['a1', 'a2', 'o1'] }, base.items[1]] },
    // Missing actionable reference (incomplete partition).
    { ...base, unassignedCommentRefs: [] },
    // Duplicate reference within same topic.
    { ...base, items: [{ ...base.items[0], commentRefs: ['a1', 'a1', 'a2'] }, base.items[1]] },
    // Duplicate reference across topics when overlappingAssignments is false.
    { ...base, items: [base.items[0], { ...base.items[1], commentRefs: ['a2', 'a3'] }] },
    // Reference present in both assigned and unassigned.
    { ...base, unassignedCommentRefs: ['a1', 'a4'] },
    // Empty or blank keywords.
    { ...base, items: [{ ...base.items[0], keywords: [] }, base.items[1]] },
    { ...base, items: [{ ...base.items[0], keywords: ['drainage', '   '] }, base.items[1]] },
    // Duplicate topicId and blank label.
    { ...base, items: [base.items[0], { ...base.items[1], topicId: 'topic-1' }] },
    { ...base, items: [{ ...base.items[0], label: '  ' }, base.items[1]] },
    // Non-available status carrying items or missing reason.
    { status: 'insufficient_input', reason: 'Too few', overlappingAssignments: false, items: base.items, unassignedCommentRefs: inputRefs },
    { status: 'insufficient_input', reason: '   ', overlappingAssignments: false, items: [], unassignedCommentRefs: inputRefs },
  ];

  const refSet = new Set(inputRefs);
  for (const badPayload of invalidPayloads) {
    assert.notEqual(validateTopicAnalysis(badPayload, refSet), null);
    const provider = new HttpTopicProvider({
      port: 8765,
      token,
      fetchImpl: async () => Response.json(badPayload),
    });
    const res = await provider.discover(req);
    assert.equal(res.status, 'failed');
    assert.deepEqual(res.items, []);
    assert.equal(res.overlappingAssignments, false);
    assert.deepEqual(res.unassignedCommentRefs, inputRefs);
  }

  // Preflight payload limits reject oversized comment count / Unicode code-point count before fetch.
  let preflightCalls = 0;
  const boundedProvider = new HttpTopicProvider({
    port: 8765,
    token,
    maxComments: 3,
    maxCommentChars: 10,
    fetchImpl: async () => {
      preflightCalls++;
      return Response.json(makeValidAvailableTopics());
    },
  });
  assert.equal((await boundedProvider.discover(req)).status, 'failed');
  const unicodeReq: TopicRequest = {
    schemaVersion: 1,
    postRef,
    actionableComments: [{ commentRef: 'u1', text: 'ðŸŒ±'.repeat(11) }],
  };
  assert.equal((await boundedProvider.discover(unicodeReq)).status, 'failed');
  assert.equal(preflightCalls, 0);
});

test('topic transport rejects reflected credentials and enforces request limits before fetch', async () => {
  const request = makeTopicRequest();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls++;
    const topics = makeValidAvailableTopics();
    topics.items[0].keywords.push(token);
    return Response.json(topics);
  };
  for (const limits of [{ maxBodyBytes: 1 }, { maxComments: 3 }, { maxCommentChars: 2 }]) {
    const result = await new HttpTopicProvider({ token, fetchImpl, ...limits }).discover(request);
    assert.equal(result.status, 'failed');
  }
  assert.equal(calls, 0);
  const reflected = await new HttpTopicProvider({ token, fetchImpl }).discover(request);
  assert.equal(calls, 1);
  assert.equal(reflected.status, 'failed');
  assert.ok(!JSON.stringify(reflected).includes(token));
});

test('HttpTopicProvider honors AbortSignal cancellation and enforces timeout deadline on stalled streams', async () => {
  const req = makeTopicRequest();
  let calls = 0;
  let activeSignal: AbortSignal | null | undefined;
  const hangingProvider = new HttpTopicProvider({
    port: 8765,
    token,
    fetchImpl: async (_url, init) => {
      calls++;
      activeSignal = init?.signal;
      return new Promise<Response>(() => {});
    },
  });

  // Pre-aborted signal rejects immediately with AbortError and zero network calls.
  await assert.rejects(
    hangingProvider.discover(req, AbortSignal.abort('private cancel reason')),
    { name: 'AbortError' },
  );
  assert.equal(calls, 0);

  // Mid-flight cancellation aborts underlying fetch and rejects with sanitized AbortError.
  const controller = new AbortController();
  const pending = hangingProvider.discover(req, controller.signal);
  controller.abort('private cancel reason');
  await assert.rejects(pending, { name: 'AbortError', message: 'Topic discovery cancelled.' });
  assert.equal(calls, 1);
  assert.equal(activeSignal?.aborted, true);

  // Internal deadline timeout cancels stalled response stream and returns fail-closed TopicAnalysis.
  let streamCancelled = false;
  const timeoutProvider = new HttpTopicProvider({
    port: 8765,
    token,
    timeoutMs: 30,
    fetchImpl: async () => new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          streamCancelled = true;
        },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    ),
  });
  const timedOut = await timeoutProvider.discover(req);
  assert.equal(timedOut.status, 'failed');
  assert.equal(streamCancelled, true);
  assert.deepEqual(timedOut.items, []);
  assert.deepEqual(timedOut.unassignedCommentRefs, ['a1', 'a2', 'a3', 'a4']);
});

test('mergeTopicsIntoAnalysis isolates topic failures and invalid payloads while preserving EXP-10 classifications', () => {
  const analysisReq = makeAnalysisRequest();
  const exp10 = makeCompletedExp10Result(analysisReq);
  const originalSnapshot = structuredClone(exp10);

  // Helper extracts strictly actionable comments (excluding 'other' o1 and excluded reply r1).
  const extracted = extractActionableTopicRequest(exp10, analysisReq);
  assert.ok(extracted !== null);
  assert.deepEqual(
    extracted.actionableComments.map(c => c.commentRef),
    ['a1', 'a2', 'a3', 'a4'],
  );

  // 1. Valid available topics merge cleanly and pass validateAnalysisResult().
  const validAvailable = makeValidAvailableTopics();
  const mergedAvailable = mergeTopicsIntoAnalysis(exp10, validAvailable);
  assert.equal(validateAnalysisResult(mergedAvailable, analysisReq), null);
  assert.equal(mergedAvailable.status, 'complete');
  assert.deepEqual(mergedAvailable.classifications, originalSnapshot.classifications);
  assert.deepEqual(mergedAvailable.counts, originalSnapshot.counts);
  assert.deepEqual(mergedAvailable.topics, validAvailable);
  assert.deepEqual(exp10, originalSnapshot);
  const invalidAnalysis = { ...exp10, topics: { ...validAvailable, reason: 'unexpected' } };
  assert.equal(extractActionableTopicRequest(invalidAnalysis, analysisReq), null);

  const overlapping = structuredClone(validAvailable);
  overlapping.overlappingAssignments = true;
  overlapping.items[1].commentRefs.push('a2');
  assert.deepEqual(mergeTopicsIntoAnalysis(exp10, overlapping).topics, overlapping);

  // Mutating merged output must never mutate the original EXP-10 result.
  mergedAvailable.classifications[0].label = 'other';
  mergedAvailable.topics.items[0].keywords.push('mutated');
  assert.deepEqual(exp10, originalSnapshot);

  // 2. Valid insufficient_input and failed TopicAnalysis preserve EXP-10 classifications and pass validation.
  for (const validNonAvailable of [
    {
      status: 'insufficient_input' as const,
      reason: 'Too few actionable comments for topic modeling (4 actionable; minimum 10 required).',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['a1', 'a2', 'a3', 'a4'],
    },
    {
      status: 'failed' as const,
      reason: 'The local topic service took too long to respond.',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['a1', 'a2', 'a3', 'a4'],
    },
    {
      status: 'unavailable' as const,
      reason: 'Topic modeling is not enabled on this service.',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['a1', 'a2', 'a3', 'a4'],
    },
  ]) {
    const merged = mergeTopicsIntoAnalysis(exp10, validNonAvailable);
    assert.equal(validateAnalysisResult(merged, analysisReq), null);
    assert.equal(merged.status, 'complete');
    assert.deepEqual(merged.classifications, originalSnapshot.classifications);
    assert.deepEqual(merged.counts, originalSnapshot.counts);
    assert.deepEqual(merged.topics, validNonAvailable);
  }

  // 3. Invalid or mismatched topic payloads NEVER discard or mutate EXP-10 classifications.
  const corruptedInputs: unknown[] = [
    null,
    undefined,
    'malformed',
    { ...validAvailable, reason: 'forbidden reason' },
    // Non-actionable ref 'o1' or excluded reply 'r1' smuggled into topic.
    { ...validAvailable, items: [{ ...validAvailable.items[0], commentRefs: ['a1', 'a2', 'o1'] }, validAvailable.items[1]] },
    { ...validAvailable, items: [{ ...validAvailable.items[0], commentRefs: ['a1', 'a2', 'r1'] }, validAvailable.items[1]] },
    // Even a JSON object that cannot be coerced to a string must fail safely.
    { ...validAvailable, unassignedCommentRefs: [{ toString: null }] },
    // Missing actionable ref 'a4'.
    { ...validAvailable, unassignedCommentRefs: [] },
    // Duplicate ref across non-overlapping topics.
    { ...validAvailable, items: [validAvailable.items[0], { ...validAvailable.items[1], commentRefs: ['a2', 'a3'] }] },
    // Empty keywords.
    { ...validAvailable, items: [{ ...validAvailable.items[0], keywords: [] }, validAvailable.items[1]] },
  ];

  for (const corrupted of corruptedInputs) {
    const merged = mergeTopicsIntoAnalysis(exp10, corrupted);
    assert.equal(validateAnalysisResult(merged, analysisReq), null);
    assert.equal(merged.status, 'complete');
    assert.equal(merged.source, 'model');
    assert.equal(merged.providerVersion, originalSnapshot.providerVersion);
    assert.deepEqual(merged.capabilities, originalSnapshot.capabilities);
    assert.deepEqual(merged.counts, originalSnapshot.counts);
    assert.deepEqual(merged.classifications, originalSnapshot.classifications);
    assert.equal(merged.topics.status, 'failed');
    assert.deepEqual(merged.topics.items, []);
    assert.equal(merged.topics.overlappingAssignments, false);
    assert.deepEqual(merged.topics.unassignedCommentRefs, ['a1', 'a2', 'a3', 'a4']);
    assert.ok(merged.topics.reason && merged.topics.reason.trim().length > 0);
    assert.deepEqual(exp10, originalSnapshot);
  }

  // 4. Non-complete analyses never accept available topics and remain contract-valid.
  for (const incomplete of [
    failedAnalysis(analysisReq, 'model', 'civiclens-nlp-0.1.0-EXP-10', 'analysis_failed', 'Classification failed.'),
    unavailableAnalysis(analysisReq),
  ]) {
    const merged = mergeTopicsIntoAnalysis(incomplete, validAvailable);
    assert.equal(validateAnalysisResult(merged, analysisReq), null);
    assert.notEqual(merged.topics.status, 'available');
    assert.deepEqual(merged.topics.items, []);
    assert.deepEqual(merged.topics.unassignedCommentRefs, []);
    assert.equal(extractActionableTopicRequest(incomplete, analysisReq), null);
  }
});
