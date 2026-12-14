import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  unavailableAnalysisProvider,
  validateAnalysisRequest,
  validateAnalysisResult,
  type AnalysisRequest,
  type AnalysisResult,
} from '../app/analysis-contract.ts';
import { createMockAnalysisProvider } from '../app/mock-analysis.ts';
import { getSyntheticFixture, syntheticFixtures } from '../app/synthetic-fixtures.ts';
import { filterIndexedComments, buildClassificationMap, indexComments } from '../app/view-model.ts';

test('all registered synthetic fixtures produce contract-valid results under both reply analysis scopes', async () => {
  const provider = createMockAnalysisProvider(0);
  assert.equal(syntheticFixtures.length, 6);

  for (const fixture of syntheticFixtures) {
    assert.ok(fixture.run.result);
    for (const includeRepliesInAnalysis of [false, true]) {
      const request: AnalysisRequest = {
        schemaVersion: 1,
        batch: fixture.run.result,
        scope: { includeRepliesInAnalysis },
        fixtureId: fixture.id,
      };
      assert.equal(validateAnalysisRequest(request), null);
      const result = await provider.analyze(request);
      assert.equal(validateAnalysisResult(result, request), null, `${fixture.id} (${includeRepliesInAnalysis})`);
    }
  }
});

test('mock provider reconciles reply analysis scope cleanly on infra-complete without relabeling excluded replies', async () => {
  const provider = createMockAnalysisProvider(0);
  const infra = getSyntheticFixture('infra-complete')!;
  const batch = infra.run.result!;

  const topOnlyReq: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: false },
    fixtureId: infra.id,
  };
  const topOnly = await provider.analyze(topOnlyReq);
  assert.equal(topOnly.status, 'complete');
  assert.equal(topOnly.source, 'synthetic_demo');
  assert.equal(topOnly.counts.collected, 18);
  assert.equal(topOnly.counts.analyzed, 14);
  assert.equal(topOnly.counts.excludedByScope, 4);
  assert.equal(topOnly.counts.actionable, 9);
  assert.equal(topOnly.counts.other, 5);
  assert.equal(topOnly.counts.unprocessed, 0);
  assert.ok(Math.abs((topOnly.counts.actionableRate ?? 0) - 9 / 14) < 1e-6);
  assert.equal(topOnly.topics.status, 'available');
  assert.equal(topOnly.topics.items.length, 3);
  assert.deepEqual(topOnly.topics.unassignedCommentRefs, ['c13']);

  const withRepliesReq: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: true },
    fixtureId: infra.id,
  };
  const withReplies = await provider.analyze(withRepliesReq);
  assert.equal(withReplies.counts.collected, 18);
  assert.equal(withReplies.counts.analyzed, 18);
  assert.equal(withReplies.counts.excludedByScope, 0);
  assert.equal(withReplies.counts.actionable, 11);
  assert.equal(withReplies.counts.other, 7);
  assert.ok(Math.abs((withReplies.counts.actionableRate ?? 0) - 11 / 18) < 1e-6);

  // Verify Comment Explorer classification + topic filtering helpers on topOnly.
  const idx = indexComments(batch.comments);
  const clsMap = buildClassificationMap(topOnly);
  assert.equal(filterIndexedComments(idx, '', 'all', 'actionable', clsMap).length, 9);
  assert.equal(filterIndexedComments(idx, '', 'all', 'other', clsMap).length, 5);
  assert.equal(filterIndexedComments(idx, '', 'all', 'unanalyzed', clsMap).length, 4);
  const drainageRefs = new Set(topOnly.topics.items[0].commentRefs);
  assert.equal(filterIndexedComments(idx, '', 'all', 'actionable', clsMap, drainageRefs).length, 3);
});

test('mock provider refuses live Facebook batches lacking a registered fixtureId and unavailable provider stays honest', async () => {
  const provider = createMockAnalysisProvider(0);
  const infra = getSyntheticFixture('infra-complete')!;
  const liveRequest: AnalysisRequest = {
    schemaVersion: 1,
    batch: infra.run.result!,
    scope: { includeRepliesInAnalysis: false },
  };
  const refused = await provider.analyze(liveRequest);
  assert.equal(refused.status, 'unavailable');
  assert.equal(refused.source, 'none');
  assert.equal(refused.counts.analyzed, 0);
  assert.equal(refused.classifications.length, 0);
  assert.equal(validateAnalysisResult(refused, liveRequest), null);

  const unavailable = await unavailableAnalysisProvider.analyze(liveRequest);
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.counts.actionableRate, null);
  assert.equal(validateAnalysisResult(unavailable, liveRequest), null);
});

test('only the registered batch can receive synthetic labels, even when post and comment references match', async () => {
  const provider = createMockAnalysisProvider(0);
  const fixture = getSyntheticFixture('infra-complete')!;
  const batch = fixture.run.result!;
  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: false },
    fixtureId: fixture.id,
  };
  const result = await provider.analyze(request);
  const mismatchedRequest = {
    ...request,
    batch: { ...batch, comments: batch.comments.map(comment => ({ ...comment, text: 'Unregistered batch text' })) },
  };

  assert.equal(typeof validateAnalysisResult(result, mismatchedRequest), 'string');
  await assert.rejects(provider.analyze(mismatchedRequest), TypeError);
});

test('model results validate against eligible records and malformed requests return errors', async () => {
  const fixture = getSyntheticFixture('infra-complete')!;
  const batch = fixture.run.result!;
  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: false },
  };
  const demo = await createMockAnalysisProvider(0).analyze({ ...request, fixtureId: fixture.id });
  const model: AnalysisResult = { ...demo, source: 'model', providerVersion: 'test-model-v1' };
  assert.equal(validateAnalysisResult(model, request), null);
  assert.equal(typeof validateAnalysisResult({ ...model, source: 'none' }, request), 'string');

  for (const record of [null, { ...batch.comments[0], kind: 'unknown' }, batch.comments[1]]) {
    const malformed = {
      ...request,
      batch: { ...batch, comments: [record, ...batch.comments.slice(1)] },
    } as AnalysisRequest;
    assert.equal(typeof validateAnalysisResult(model, malformed), 'string');
  }
});

test('validator rejects synthetic leakage onto live runs, count mismatches, excluded replies, and non-actionable topics', async () => {
  const provider = createMockAnalysisProvider(0);
  const infra = getSyntheticFixture('infra-complete')!;
  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch: infra.run.result!,
    scope: { includeRepliesInAnalysis: false },
    fixtureId: infra.id,
  };
  const valid = await provider.analyze(request);
  assert.equal(validateAnalysisResult(valid, request), null);

  // Synthetic result attached to a live request without fixtureId must be rejected.
  assert.ok(validateAnalysisResult(valid, { ...request, fixtureId: undefined }));

  const mutate = (override: Partial<AnalysisResult>): AnalysisResult => ({ ...valid, ...override });
  assert.ok(validateAnalysisResult(mutate({
    counts: { ...valid.counts, actionable: valid.counts.actionable + 1 },
  }), request));
  assert.ok(validateAnalysisResult(mutate({
    counts: { ...valid.counts, actionableRate: 0.5 },
  }), request));
  assert.ok(validateAnalysisResult(mutate({
    classifications: [...valid.classifications, { commentRef: 'c2', label: 'actionable', confidence: 0.9 }],
    counts: { ...valid.counts, analyzed: 15, actionable: 10, excludedByScope: 3, actionableRate: 10 / 15 },
  }), request));
  assert.ok(validateAnalysisResult(mutate({
    topics: {
      ...valid.topics,
      items: [{ ...valid.topics.items[0], commentRefs: [...valid.topics.items[0].commentRefs, 'c4'] }],
    },
  }), request));
  assert.ok(validateAnalysisResult(mutate({
    classifications: valid.classifications.map((c, i) => (i === 0 ? { ...c, confidence: 1.5 } : c)),
  }), request));
  assert.ok(validateAnalysisResult(mutate({
    status: 'failed',
    issue: { code: 'err', message: 'Failed' },
  }), request));

  // Non-finite actionableRate values (including JS NaN comparison trap) must fail validation.
  for (const badRate of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.ok(validateAnalysisResult(mutate({
      counts: { ...valid.counts, actionableRate: badRate },
    }), request), `Expected non-finite rate ${String(badRate)} to fail`);
  }

  // Inconsistent confidence capability flags must fail validation.
  assert.ok(validateAnalysisResult(mutate({
    capabilities: { supportsConfidence: false, confidenceCalibrated: true },
  }), request));
  assert.ok(validateAnalysisResult(mutate({
    capabilities: { supportsConfidence: 'yes' as unknown as boolean, confidenceCalibrated: false },
  }), request));

  // Malformed response shapes must return clean errors rather than throwing TypeError.
  for (const malformed of [
    null,
    {},
    { ...valid, classifications: null },
    { ...valid, topics: null },
    { ...valid, topics: { ...valid.topics, items: 'bad' } },
    { ...valid, topics: { ...valid.topics, unassignedCommentRefs: null } },
    { ...valid, capabilities: null },
    { ...valid, classifications: [null, ...valid.classifications.slice(1)] },
    { ...valid, topics: { ...valid.topics, items: [{ ...valid.topics.items[0], keywords: [''] }] } },
    { ...valid, source: 'unknown_source' },
    { ...valid, status: 'partial' },
    { ...valid, providerVersion: '   ' },
  ]) {
    assert.equal(typeof validateAnalysisResult(malformed as unknown as AnalysisResult, request), 'string');
  }

  // Malformed requests must return clean errors rather than throwing.
  assert.equal(typeof validateAnalysisRequest(null as unknown as AnalysisRequest), 'string');
  assert.equal(typeof validateAnalysisRequest({ ...request, fixtureId: '   ' }), 'string');
  assert.equal(typeof validateAnalysisRequest({
    ...request,
    batch: { ...request.batch, comments: null as unknown as AnalysisRequest['batch']['comments'] },
  }), 'string');
});

test('mock provider honors AbortSignal cancellation', async () => {
  const provider = createMockAnalysisProvider(500);
  const infra = getSyntheticFixture('infra-complete')!;
  const controller = new AbortController();
  const pending = provider.analyze({
    schemaVersion: 1,
    batch: infra.run.result!,
    scope: { includeRepliesInAnalysis: false },
    fixtureId: infra.id,
  }, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});
