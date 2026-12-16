import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrowserAnalysisProvider,
  CompiledBrowserModel,
  normalizeForInference,
  type BrowserModelArtifact,
} from '../app/browser-analysis.ts';
import { validateAnalysisResult, type AnalysisRequest } from '../app/analysis-contract.ts';
import type { CollectionResult } from '../../facebook-collector/src/contracts.ts';

function makeSyntheticArtifact(): BrowserModelArtifact {
  return {
    schemaVersion: 1,
    modelId: 'EXP-10',
    providerVersion: 'civiclens-browser-exp10',
    normalizationVersion: 'civiclens-v2-parity-1',
    modelSha256: 'a'.repeat(64),
    decisionThreshold: 0.335,
    confidenceCalibrated: true,
    intercept: -0.5,
    calibrator: { method: 'sigmoid', a: 3.0, b: 0.0 },
    word: {
      analyzer: 'word',
      ngramRange: [1, 2],
      sublinearTf: true,
      weight: 1.0,
      terms: ['fix', 'streetlight', 'fix streetlight', 'congrats', 'thanks'],
      idf: [2.0, 2.0, 2.5, 2.0, 2.0],
      coef: [1.5, 1.5, 1.8, -1.5, -1.2],
    },
    charWb: {
      analyzer: 'char_wb',
      ngramRange: [3, 5],
      sublinearTf: true,
      weight: 1.0,
      terms: [' fix ', 'fix', 'congr', 'thank'],
      idf: [2.0, 1.8, 2.0, 2.0],
      coef: [1.0, 0.9, -1.0, -0.8],
    },
  };
}

function makeBatch(comments: CollectionResult['comments']): CollectionResult {
  const topLevel = comments.filter(c => c.kind === 'top_level').length;
  const replies = comments.filter(c => c.kind === 'reply').length;
  return {
    schemaVersion: 1,
    postRef: 'https://www.facebook.com/example/posts/1234567890',
    surface: 'regular',
    scope: { includeReplies: replies > 0 },
    status: 'complete',
    coverage: {
      collected: comments.length,
      reportedEligibleTotal: comments.length,
      duplicatesSuppressed: 0,
      skippedCandidates: 0,
      topLevel: { state: 'complete', collected: topLevel },
      replies: { state: replies > 0 ? 'complete' : 'excluded', collected: replies },
    },
    comments,
    issues: [],
  };
}

test('normalizeForInference scrubs URLs, emails, mentions, phones, honorifics, and zero-width chars', () => {
  const raw = 'Please\u200B contact Mayor Juan Cruz at test@example.com or 09171234567 via https://example.com/p/123 @user1';
  const norm = normalizeForInference(raw);
  assert.ok(norm.includes('<NAME>'), `Expected <NAME> in: ${norm}`);
  assert.ok(norm.includes('<EMAIL>'), `Expected <EMAIL> in: ${norm}`);
  assert.ok(norm.includes('<PHONE>'), `Expected <PHONE> in: ${norm}`);
  assert.ok(norm.includes('<URL>'), `Expected <URL> in: ${norm}`);
  assert.ok(norm.includes('<USER>'), `Expected <USER> in: ${norm}`);
  assert.ok(!norm.includes('\u200B'));
  assert.ok(!norm.includes('test@example.com'));
  assert.ok(!norm.includes('09171234567'));
});

test('CompiledBrowserModel separates actionable and other comments deterministically', () => {
  const model = new CompiledBrowserModel(makeSyntheticArtifact());
  const actionable = model.predictNormalized(normalizeForInference('Please fix the streetlight soon.'));
  const other = model.predictNormalized(normalizeForInference('Congrats and thanks everyone!'));
  assert.equal(actionable.label, 'actionable');
  assert.ok(actionable.confidence >= 0.335);
  assert.equal(other.label, 'other');
  assert.ok(other.confidence < 0.335);
});

test('BrowserAnalysisProvider reconciles counts, excludes replies by default, and validates contract', async () => {
  const provider = new BrowserAnalysisProvider(async () => makeSyntheticArtifact());
  const batch = makeBatch([
    { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Please fix the streetlight.' },
    { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Congrats and thanks!' },
    { commentRef: 'c3', parentRef: 'c1', kind: 'reply', text: 'Please fix streetlight on 2nd Ave too.' },
  ]);

  const topOnlyReq: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: false },
  };
  const topOnly = await provider.analyze(topOnlyReq);
  assert.equal(validateAnalysisResult(topOnly, topOnlyReq), null);
  assert.equal(topOnly.status, 'complete');
  assert.equal(topOnly.source, 'model');
  assert.equal(topOnly.counts.analyzed, 2);
  assert.equal(topOnly.counts.excludedByScope, 1);
  assert.equal(topOnly.counts.actionable, 1);
  assert.equal(topOnly.counts.other, 1);
  assert.equal(topOnly.topics.status, 'unavailable');
  assert.deepEqual(topOnly.topics.unassignedCommentRefs, ['c1']);

  const withRepliesReq: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: true },
  };
  const withReplies = await provider.analyze(withRepliesReq);
  assert.equal(validateAnalysisResult(withReplies, withRepliesReq), null);
  assert.equal(withReplies.counts.analyzed, 3);
  assert.equal(withReplies.counts.excludedByScope, 0);
  assert.equal(withReplies.counts.actionable, 2);
  assert.equal(withReplies.counts.other, 1);
});

test('packaged model rejects missing, modified and mismatched assets and retries the same 12 comments', async t => {
  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch: makeBatch(Array.from({ length: 12 }, (_, i) => ({
      commentRef: 'c' + (i + 1), parentRef: null, kind: 'top_level', text: 'Please fix the streetlight.',
    }))),
    scope: { includeRepliesInAnalysis: false },
  };
  // Simulate Vite's production digest with synthetic bytes only.
  const { createHash } = await import('node:crypto');
  const globals = globalThis as typeof globalThis & { __CIVICLENS_MODEL_SHA256__?: string };
  const pin = (body: string) => {
    globals.__CIVICLENS_MODEL_SHA256__ = createHash('sha256').update(body).digest('hex');
  };
  t.after(() => { delete globals.__CIVICLENS_MODEL_SHA256__; });
  const artifact = {
    ...makeSyntheticArtifact(),
    providerVersion: 'civiclens-nlp-0.1.0-EXP-10',
    modelSha256: '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378',
  };
  let body = '';
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: body ? 200 : 404 }));
  const provider = new BrowserAnalysisProvider();
  const checkUnavailable = async (message: RegExp) => {
    const result = await provider.analyze(request);
    assert.equal(validateAnalysisResult(result, request), null);
    assert.equal(result.status, 'unavailable');
    assert.match(result.issue?.message ?? '', message);
    assert.deepEqual(result.classifications, []);
    assert.equal(result.counts.unprocessed, 12);
    assert.equal(result.counts.actionableRate, null);
  };
  await checkUnavailable(/could not be loaded/);
  body = JSON.stringify(artifact);
  pin(body + ' ');
  await checkUnavailable(/failed verification/);
  for (const bad of [
    '{', JSON.stringify(makeSyntheticArtifact()),
    JSON.stringify({ ...artifact, decisionThreshold: 0.5 }),
    JSON.stringify({ ...artifact, confidenceCalibrated: false }),
    JSON.stringify({ ...artifact, word: { ...artifact.word, coef: [] } }),
  ]) {
    body = bad;
    pin(body);
    await checkUnavailable(/failed verification/);
  }
  body = JSON.stringify(artifact);
  pin(body);
  const recovered = await provider.analyze(request);
  assert.equal(validateAnalysisResult(recovered, request), null);
  assert.equal(recovered.status, 'complete');
  assert.equal(recovered.counts.analyzed, 12);
  assert.equal(recovered.capabilities.confidenceCalibrated, true);
  const calls = fetchMock.mock.callCount();
  await provider.analyze(request);
  assert.equal(fetchMock.mock.callCount(), calls);
});

test('BrowserAnalysisProvider honors AbortSignal and fails closed when model artifact is unavailable', async () => {
  const batch = makeBatch([
    { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Please fix the streetlight.' },
  ]);
  const req: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: false },
  };

  const controller = new AbortController();
  controller.abort();
  const provider = new BrowserAnalysisProvider(async () => makeSyntheticArtifact());
  await assert.rejects(
    () => provider.analyze(req, controller.signal),
    (err: unknown) => err instanceof Error && err.name === 'AbortError',
  );

  let shouldFail = true;
  const recoveringProvider = new BrowserAnalysisProvider(async () => {
    if (shouldFail) throw new Error('Model missing');
    return makeSyntheticArtifact();
  });
  const unavailable = await recoveringProvider.analyze(req);
  assert.equal(validateAnalysisResult(unavailable, req), null);
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.counts.analyzed, 0);

  shouldFail = false;
  const recovered = await recoveringProvider.analyze(req);
  assert.equal(validateAnalysisResult(recovered, req), null);
  assert.equal(recovered.status, 'complete');
  assert.equal(recovered.counts.actionable, 1);
});
