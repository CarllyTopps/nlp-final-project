import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  failedAnalysis,
  unavailableAnalysis,
  type AnalysisProvider,
  type AnalysisRequest,
  type AnalysisResult,
} from '../app/analysis-contract.ts';
import type { Run } from '../app/protocol.ts';
import {
  DEFAULT_SERVICE_PORT,
  LIVE_ANALYSIS_STORAGE_KEY,
  LOOPBACK_ORIGIN,
  MIN_SERVICE_TOKEN_LENGTH,
  SERVICE_SETTINGS_STORAGE_KEY,
  VERIFIED_MODEL_ID,
  VERIFIED_MODEL_THRESHOLD,
  forgetServiceSettings,
  formatConfidenceBadge,
  getVerifiedModelDisplay,
  isValidLiveAnalysisSnapshot,
  liveUnavailableAnalysis,
  parseServicePort,
  readLiveAnalysis,
  readServiceSettings,
  reconcileLiveAnalysis,
  runHealthCheckWithGuard,
  runLiveAnalysisWithGuard,
  sanitizeUserMessage,
  saveServiceSettings,
  settingsConfigRevision,
  validateServiceToken,
  writeLiveAnalysis,
  type LiveContextSnapshot,
  type PermissionsLike,
  type SessionStorageLike,
} from '../app/service-settings.ts';

function createMemorySessionStorage() {
  const store = new Map<string, unknown>();
  const accessLevels: string[] = [];
  const storage: SessionStorageLike = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    async setAccessLevel(opts) {
      accessLevels.push(opts.accessLevel);
    },
  };
  return { storage, store, accessLevels };
}

function makePermissions(granted: boolean): { permissions: PermissionsLike; requested: chrome.permissions.Permissions[] } {
  const requested: chrome.permissions.Permissions[] = [];
  return {
    requested,
    permissions: {
      async request(perms) {
        requested.push(perms);
        return granted;
      },
      async contains() {
        return granted;
      },
    },
  };
}

function sampleFinishedRun(id = 'run-1', withComments = true): Run {
  const url = `https://www.facebook.com/agency/posts/${id}`;
  const comments = withComments
    ? [
        { commentRef: 'c1', parentRef: null, kind: 'top_level' as const, text: 'Please repair the drainage canal.' },
        { commentRef: 'c2', parentRef: 'c1', kind: 'reply' as const, text: 'Salamat po sa update.' },
      ]
    : [];
  return {
    id,
    target: { surface: 'regular', id, url },
    options: { includeReplies: true, observationMs: 300_000, maxActions: 500, maxRecords: 2000 },
    foreground: false,
    automatic: true,
    tabId: 12,
    stage: 'finished',
    started: 1000,
    deadline: 301_000,
    firstMs: 1200,
    elapsedMs: 5400,
    collected: comments.length,
    actions: 1,
    result: {
      schemaVersion: 1,
      postRef: url,
      surface: 'regular',
      scope: { includeReplies: true },
      status: 'partial',
      comments,
      coverage: {
        collected: comments.length,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 0,
        skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: withComments ? 1 : 0 },
        replies: { state: 'unknown', collected: withComments ? 1 : 0 },
      },
      issues: [{ code: 'collection_stalled', message: 'Stopped after no more comments loaded.' }],
    },
  };
}

function sampleValidModelResult(run: Run, calibrated = true): AnalysisResult {
  return {
    schemaVersion: 1,
    postRef: run.result!.postRef,
    source: 'model',
    providerVersion: 'civiclens-nlp-0.1.0-EXP-10',
    scope: { includeRepliesInAnalysis: false },
    capabilities: { supportsConfidence: true, confidenceCalibrated: calibrated },
    status: 'complete',
    counts: {
      collected: 2,
      analyzed: 1,
      actionable: 1,
      other: 0,
      excludedByScope: 1,
      unprocessed: 0,
      actionableRate: 1,
    },
    classifications: [{ commentRef: 'c1', label: 'actionable', confidence: 0.724 }],
    topics: {
      status: 'unavailable',
      reason: 'Topic modeling is not yet enabled in the classification foundation.',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['c1'],
    },
  };
}

test('manifest declares narrow optional loopback permission and no standing host permissions', async () => {
  const manifest = JSON.parse(await readFile(new URL('../app/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.optional_host_permissions, [
    'https://www.facebook.com/*',
    LOOPBACK_ORIGIN,
  ]);
});

test('port and ASCII token validators enforce loopback bounds and minimum 16 ASCII characters', () => {
  assert.equal(DEFAULT_SERVICE_PORT, 8765);
  assert.equal(MIN_SERVICE_TOKEN_LENGTH, 16);

  assert.equal(parseServicePort(8765), 8765);
  assert.equal(parseServicePort('1'), 1);
  assert.equal(parseServicePort('65535'), 65535);
  for (const bad of [0, -1, 65536, 8765.5, Number.NaN, '', '   ', '8765abc', '127.0.0.1:8765']) {
    assert.equal(parseServicePort(bad as string | number), null, `Expected port ${String(bad)} to be rejected`);
  }

  const validToken = 'local-test-token-123456';
  assert.equal(validateServiceToken(validToken), validToken);
  assert.equal(validateServiceToken(`  ${validToken}  `), validToken);
  for (const bad of [
    '',
    '   ',
    'short-15-chars!',
    'token-with-newline\nabcdef',
    'token-with-cr\rabcdef123456',
    'token-with-nul\0abcdef123456',
    'non-ascii-tökën-123456789',
  ]) {
    assert.equal(validateServiceToken(bad), null, `Expected token ${JSON.stringify(bad)} to be rejected`);
  }
});

test('session settings enforce trusted storage, require token re-entry on port change, and clear cache on save/forget', async () => {
  const { storage, store, accessLevels } = createMemorySessionStorage();
  const tokenA = 'session-secret-alpha-0001';
  const tokenB = 'session-secret-bravo-0002';

  const savedA = await saveServiceSettings({ port: '8765', token: tokenA }, null, storage);
  assert.ok('settings' in savedA);
  assert.equal(savedA.settings.port, 8765);
  assert.equal(savedA.settings.token, tokenA);
  assert.deepEqual(accessLevels, ['TRUSTED_CONTEXTS']);
  assert.doesNotMatch(settingsConfigRevision(savedA.settings), new RegExp(tokenA));

  const readBack = await readServiceSettings(storage);
  assert.deepEqual(readBack, savedA.settings);

  // Seed cached live analysis, then verify changing port without re-entering token is rejected.
  const run = sampleFinishedRun('run-port');
  await writeLiveAnalysis({
    runId: run.id,
    configRevision: settingsConfigRevision(savedA.settings),
    result: sampleValidModelResult(run),
  }, storage);
  assert.ok(await readLiveAnalysis(storage));

  const portChangeNoToken = await saveServiceSettings({ port: '9001', token: '' }, savedA.settings, storage);
  assert.ok('error' in portChangeNoToken);
  assert.match(portChangeNoToken.error, /Re-enter the session token/i);
  assert.equal((await readServiceSettings(storage))?.port, 8765);

  // Changing port WITH explicit re-entered token succeeds, bumps configRevision, and clears cached analysis.
  const savedB = await saveServiceSettings({ port: '9001', token: tokenB }, savedA.settings, storage);
  assert.ok('settings' in savedB);
  assert.equal(savedB.settings.port, 9001);
  assert.equal(savedB.settings.token, tokenB);
  assert.notEqual(settingsConfigRevision(savedB.settings), settingsConfigRevision(savedA.settings));
  assert.equal(await readLiveAnalysis(storage), null);

  // Forgetting removes both settings and any cached live analysis.
  await writeLiveAnalysis({
    runId: run.id,
    configRevision: settingsConfigRevision(savedB.settings),
    result: sampleValidModelResult(run),
  }, storage);
  await forgetServiceSettings(storage);
  assert.equal(store.has(SERVICE_SETTINGS_STORAGE_KEY), false);
  assert.equal(store.has(LIVE_ANALYSIS_STORAGE_KEY), false);
  assert.equal(await readServiceSettings(storage), null);
});

test('health check works without a token, requests narrow loopback permission, and drops stale/aborted probes', async () => {
  const { permissions, requested } = makePermissions(true);
  const checkedPorts: number[] = [];
  const controller = new AbortController();

  const ok = await runHealthCheckWithGuard({
    rawPort: '8765',
    seq: 1,
    signal: controller.signal,
    getCurrentSeq: () => 1,
    checkService: async port => {
      checkedPorts.push(port);
    },
    permissions,
  });
  assert.equal(ok.kind, 'ok');
  assert.deepEqual(checkedPorts, [8765]);
  assert.deepEqual(requested, [{ origins: [LOOPBACK_ORIGIN] }]);

  // Permission denied never invokes checkService.
  const denied = makePermissions(false);
  let invoked = false;
  const deniedOutcome = await runHealthCheckWithGuard({
    rawPort: '8765',
    seq: 1,
    signal: new AbortController().signal,
    getCurrentSeq: () => 1,
    checkService: async () => { invoked = true; },
    permissions: denied.permissions,
  });
  assert.equal(deniedOutcome.kind, 'permission_denied');
  assert.equal(invoked, false);

  // Stale probe (superseded seq) returns stale.
  let currentSeq = 1;
  const staleOutcome = await runHealthCheckWithGuard({
    rawPort: '8765',
    seq: 1,
    signal: new AbortController().signal,
    getCurrentSeq: () => currentSeq,
    checkService: async () => {
      currentSeq = 2;
    },
    permissions,
  });
  assert.equal(staleOutcome.kind, 'stale');
});

test('live analysis guard enforces permission, cancellation, contract validation, demo isolation, and stale rejection', async () => {
  const run = sampleFinishedRun('run-live');
  const settings = { port: 8765, token: 'secret-token-for-live-test-01', updatedAt: 100 };
  const configRevision = settingsConfigRevision(settings);
  const { permissions } = makePermissions(true);

  const validContext = (): LiveContextSnapshot => ({
    runId: run.id,
    runFinished: true,
    configRevision,
    isDemo: false,
  });

  // 1. Validated success.
  const okProvider: AnalysisProvider = {
    id: 'http-test',
    async analyze() {
      return sampleValidModelResult(run, true);
    },
  };
  const ok = await runLiveAnalysisWithGuard({
    run,
    settings,
    includeRepliesInAnalysis: false,
    seq: 1,
    signal: new AbortController().signal,
    getCurrentSeq: () => 1,
    getCurrentContext: validContext,
    provider: okProvider,
    permissions,
  });
  assert.equal(ok.kind, 'result');
  assert.equal(ok.result.status, 'complete');
  assert.equal(ok.result.source, 'model');

  // 2. Permission denied blocks sending.
  let called = false;
  const deniedOutcome = await runLiveAnalysisWithGuard({
    run,
    settings,
    includeRepliesInAnalysis: false,
    seq: 1,
    signal: new AbortController().signal,
    getCurrentSeq: () => 1,
    getCurrentContext: validContext,
    provider: { id: 'noop', async analyze() { called = true; return sampleValidModelResult(run); } },
    permissions: makePermissions(false).permissions,
  });
  assert.equal(deniedOutcome.kind, 'permission_denied');
  assert.equal(called, false);

  // 3. Empty collection batch is never sent.
  const emptyRun = sampleFinishedRun('run-empty', false);
  const emptyOutcome = await runLiveAnalysisWithGuard({
    run: emptyRun,
    settings,
    includeRepliesInAnalysis: false,
    seq: 1,
    signal: new AbortController().signal,
    getCurrentSeq: () => 1,
    getCurrentContext: () => ({ runId: emptyRun.id, runFinished: true, configRevision, isDemo: false }),
    provider: { id: 'noop', async analyze() { called = true; return sampleValidModelResult(run); } },
    permissions,
  });
  assert.equal(emptyOutcome.kind, 'stale');
  assert.equal(called, false);

  // 4. Explicit cancellation rejects AbortError cleanly without fabricating counts.
  const abortController = new AbortController();
  const cancelProvider: AnalysisProvider = {
    id: 'cancel-test',
    async analyze(_req, signal) {
      abortController.abort();
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      return sampleValidModelResult(run);
    },
  };
  const cancelled = await runLiveAnalysisWithGuard({
    run,
    settings,
    includeRepliesInAnalysis: false,
    seq: 1,
    signal: abortController.signal,
    getCurrentSeq: () => 1,
    getCurrentContext: validContext,
    provider: cancelProvider,
    permissions,
  });
  assert.equal(cancelled.kind, 'cancelled');

  const old = new AbortController();
  let seq = 1;
  const superseded = await runLiveAnalysisWithGuard({
    run, settings, includeRepliesInAnalysis: false, seq, signal: old.signal,
    getCurrentSeq: () => seq, getCurrentContext: validContext, permissions,
    provider: { id: 'superseded', async analyze() {
      seq++;
      old.abort();
      throw new DOMException('Cancelled', 'AbortError');
    } },
  });
  assert.equal(superseded.kind, 'stale');

  // 5. Synthetic demo leakage onto a live request is rejected cleanly as failedAnalysis.
  const leakedDemoProvider: AnalysisProvider = {
    id: 'leak-test',
    async analyze() {
      return { ...sampleValidModelResult(run), source: 'synthetic_demo' };
    },
  };
  const rejected = await runLiveAnalysisWithGuard({
    run,
    settings,
    includeRepliesInAnalysis: false,
    seq: 1,
    signal: new AbortController().signal,
    getCurrentSeq: () => 1,
    getCurrentContext: validContext,
    provider: leakedDemoProvider,
    permissions,
  });
  assert.equal(rejected.kind, 'result');
  assert.equal(rejected.result.status, 'failed');
  assert.equal(rejected.result.counts.analyzed, 0);

  // 6. Stale rejection across run change, clear, config change, forget, demo switch, and seq bump.
  const mutations: Array<{ name: string; mutate: (state: { seq: number; ctx: LiveContextSnapshot }) => void }> = [
    { name: 'run replaced', mutate: s => { s.ctx = { ...s.ctx, runId: 'run-newer' }; } },
    { name: 'session cleared', mutate: s => { s.ctx = { ...s.ctx, runId: null, runFinished: false }; } },
    { name: 're-collecting', mutate: s => { s.ctx = { ...s.ctx, runFinished: false }; } },
    { name: 'config changed', mutate: s => { s.ctx = { ...s.ctx, configRevision: '8765:999' }; } },
    { name: 'config forgotten', mutate: s => { s.ctx = { ...s.ctx, configRevision: 'unconfigured' }; } },
    { name: 'switched to demo', mutate: s => { s.ctx = { ...s.ctx, isDemo: true }; } },
    { name: 'retry seq bumped', mutate: s => { s.seq = 2; } },
  ];

  for (const scenario of mutations) {
    const state = { seq: 1, ctx: validContext() };
    const staleProvider: AnalysisProvider = {
      id: 'slow',
      async analyze() {
        scenario.mutate(state);
        return sampleValidModelResult(run);
      },
    };
    const outcome = await runLiveAnalysisWithGuard({
      run,
      settings,
      includeRepliesInAnalysis: false,
      seq: 1,
      signal: new AbortController().signal,
      getCurrentSeq: () => state.seq,
      getCurrentContext: () => state.ctx,
      provider: staleProvider,
      permissions,
    });
    assert.equal(outcome.kind, 'stale', `Expected stale rejection on ${scenario.name}`);
  }
});

test('reconcileLiveAnalysis rejects stale, mismatched, unconfigured, or synthetic snapshots and strips token fields', () => {
  const run = sampleFinishedRun('run-rec');
  const settings = { port: 8765, token: 'secret-token-reconcile-01', updatedAt: 42 };
  const validResult = sampleValidModelResult(run);
  const snapshot = {
    runId: run.id,
    configRevision: settingsConfigRevision(settings),
    result: validResult,
  };

  assert.equal(reconcileLiveAnalysis(snapshot, run, settings)?.status, 'complete');
  assert.equal(reconcileLiveAnalysis(snapshot, { ...run, id: 'other' }, settings), null);
  assert.equal(reconcileLiveAnalysis(snapshot, run, { ...settings, updatedAt: 43 }), null);
  assert.equal(reconcileLiveAnalysis(snapshot, run, null), null);
  assert.equal(reconcileLiveAnalysis({ ...snapshot, result: { ...validResult, source: 'synthetic_demo' } }, run, settings), null);
  for (const result of [
    { ...validResult, providerVersion: 'other-model' },
    sampleValidModelResult(run, false),
    { ...validResult, classifications: validResult.classifications.map(c => ({ ...c, confidence: undefined })) },
  ]) {
    assert.equal(reconcileLiveAnalysis({ ...snapshot, result }, run, settings), null);
    assert.equal(getVerifiedModelDisplay(result), null);
  }
  assert.equal(isValidLiveAnalysisSnapshot({ ...snapshot, token: 'should-not-exist' }), false);
});

test('model identity and calibrated P(actionable) appear only on validated model success', () => {
  const run = sampleFinishedRun('run-ui');
  const calibrated = sampleValidModelResult(run, true);
  const uncalibrated = sampleValidModelResult(run, false);
  const demo: AnalysisResult = { ...uncalibrated, source: 'synthetic_demo' };
  const req: AnalysisRequest = { schemaVersion: 1, batch: run.result!, scope: { includeRepliesInAnalysis: false } };
  const failed = failedAnalysis(req, 'model', 'http-loopback', 'unauthorized', 'Invalid token.');
  const unavail = unavailableAnalysis(req);

  const identity = getVerifiedModelDisplay(calibrated);
  assert.deepEqual(identity, {
    modelId: VERIFIED_MODEL_ID,
    threshold: VERIFIED_MODEL_THRESHOLD,
    providerVersion: 'civiclens-nlp-0.1.0-EXP-10',
    confidenceCalibrated: true,
  });
  assert.equal(formatConfidenceBadge(0.724, calibrated).text, 'P(actionable) 0.724');
  assert.match(formatConfidenceBadge(0.724, calibrated).title, /0\.335/);

  assert.equal(getVerifiedModelDisplay(uncalibrated), null);
  assert.equal(formatConfidenceBadge(0.724, uncalibrated).text, 'Uncalibrated score 0.72');

  assert.equal(getVerifiedModelDisplay(demo), null);
  assert.equal(formatConfidenceBadge(0.724, demo).text, 'Demo score 0.72');

  assert.equal(getVerifiedModelDisplay(failed), null);
  assert.equal(getVerifiedModelDisplay(unavail), null);

  // Unconfigured live unavailable message retains "Analysis unavailable" for offline contract.
  const unconfiguredMsg = liveUnavailableAnalysis(run, null, false).issue?.message ?? '';
  assert.match(unconfiguredMsg, /Analysis unavailable/);

  // User error sanitizer never echoes tokens or local paths.
  assert.equal(
    sanitizeUserMessage('Failed with secret-token-123456', 'Safe fallback', 'secret-token-123456'),
    'Safe fallback',
  );
  assert.equal(
    sanitizeUserMessage('Error at C:\\Users\\dev\\secret\\model.joblib', 'Safe fallback'),
    'Safe fallback',
  );
});

test('UI and worker sources preserve session-only credentials, zero hardcoded secrets, and clean handoff', async () => {
  const files = [
    '../app/service-settings.ts',
    '../app/ServiceSettings.tsx',
    '../app/panel.tsx',
    '../app/OverviewTab.tsx',
    '../app/CommentsTab.tsx',
    '../app/TopicsTab.tsx',
    '../app/RunStates.tsx',
    '../app/worker.ts',
  ];
  for (const rel of files) {
    const source = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /chrome\.storage\.local|chrome\.storage\.sync|localStorage|sessionStorage/, `Forbidden storage in ${rel}`);
  }

  const panelSource = await readFile(new URL('../app/panel.tsx', import.meta.url), 'utf8');
  const handoffBlock = panelSource.match(/const handoff: ViewHandoff = \{[\s\S]*?\};/);
  assert.ok(handoffBlock, 'Expected ViewHandoff block in panel.tsx');
  assert.doesNotMatch(handoffBlock[0], /token|serviceSettings/i);

  const workerSource = await readFile(new URL('../app/worker.ts', import.meta.url), 'utf8');
  assert.match(workerSource, /http:\/\/127\.0\.0\.1\/\*/);
  assert.match(workerSource, /serviceSettingsKey,\s*liveAnalysisKey/);
  assert.match(workerSource, /remove\(\['run', 'handoff', liveAnalysisKey\]\)/);
});
