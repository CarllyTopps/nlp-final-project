import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import {
  validateAnalysisRequest,
  validateAnalysisResult,
  type AnalysisRequest,
  type AnalysisResult,
} from '../app/analysis-contract.ts';
import type { Run } from '../app/protocol.ts';

function liveRun(id: string): Run {
  const url = `https://www.facebook.com/agency/posts/${id}`;
  return {
    id,
    target: { surface: 'regular', id, url },
    options: { includeReplies: false, observationMs: 90_000, maxActions: 200, maxRecords: 1000 },
    foreground: false,
    automatic: true,
    tabId: 12,
    stage: 'finished',
    started: 1000,
    deadline: 91_000,
    firstMs: 500,
    elapsedMs: 1800,
    collected: 1,
    actions: 1,
    result: {
      schemaVersion: 1,
      postRef: url,
      surface: 'regular',
      scope: { includeReplies: false },
      status: 'partial',
      comments: [
        { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Please repair the street lighting.' },
      ],
      coverage: {
        collected: 1,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 0,
        skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: 1 },
        replies: { state: 'excluded', collected: 0 },
      },
      issues: [{ code: 'coverage_unknown', message: 'Synthetic partial coverage.' }],
    },
  };
}

function syntheticDemoResult(postRef: string): AnalysisResult {
  return {
    schemaVersion: 1,
    postRef,
    source: 'synthetic_demo',
    providerVersion: 'synthetic-demo-v1',
    scope: { includeRepliesInAnalysis: false },
    capabilities: { supportsConfidence: true, confidenceCalibrated: false },
    status: 'complete',
    counts: {
      collected: 1,
      analyzed: 1,
      actionable: 1,
      other: 0,
      excludedByScope: 0,
      unprocessed: 0,
      actionableRate: 1,
    },
    classifications: [{ commentRef: 'c1', label: 'actionable', confidence: 0.91 }],
    topics: {
      status: 'unavailable',
      reason: 'Topics are disabled.',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: ['c1'],
    },
  };
}

test('Simplified idle UI removes Synthetic demonstration mode, Topics, and Local NLP clutter while blocking synthetic_demo leakage', { timeout: 60000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-demo-'));
  try {
    const extension = join(temp, 'extension');
    await cp('dist-app', extension, { recursive: true });
    const manifestPath = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.host_permissions = manifest.optional_host_permissions;
    delete manifest.optional_host_permissions;
    await writeFile(manifestPath, JSON.stringify(manifest));

    const context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      channel: 'chromium', offline: true, serviceWorkers: 'allow',
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const panel = context.pages()[0];
      panel.setDefaultTimeout(10000);
      await panel.setViewportSize({ width: 360, height: 600 });
      await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');

      const hasHorizontalOverflow = () => panel.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);

      // 1. Idle form has only Facebook post URL, Include replies checkbox, and Analyze button.
      await panel.getByRole('heading', { name: 'Analyze a Facebook post' }).waitFor();
      await panel.locator('input[name="url"]').waitFor();
      await panel.getByRole('checkbox', { name: 'Include replies when available' }).waitFor();
      await panel.getByRole('button', { name: 'Analyze' }).waitFor();
      assert.equal(await panel.locator('form input').count(), 2);
      assert.equal(await panel.locator('form button').count(), 1);
      assert.equal(await hasHorizontalOverflow(), false);

      // Removed demo, topics, local service, and advanced controls must not appear.
      assert.equal(await panel.getByRole('button', { name: /Synthetic demonstration mode/i }).count(), 0);
      assert.equal(await panel.getByRole('button', { name: /Local NLP service/i }).count(), 0);
      assert.equal(await panel.getByRole('button', { name: /Advanced settings/i }).count(), 0);
      const idleText = await panel.locator('body').innerText();
      assert.doesNotMatch(idleText, /Synthetic demonstration mode|Local NLP service|Advanced settings|Topics/);

      // 2. Runtime guard: a synthetic_demo snapshot injected into session storage must never attach to a live run.
      const run = liveRun('live-guard-1');
      const forgedSnapshot = {
        runId: run.id,
        configRevision: 'browser-exp10',
        result: syntheticDemoResult(run.result!.postRef!),
      };
      await panel.evaluate(
        ({ r, snapshot }) => chrome.storage.session.set({ run: r, liveAnalysis: snapshot }),
        { r: run, snapshot: forgedSnapshot },
      );

      await panel.getByRole('button', { name: 'Run analysis' }).waitFor();
      await panel.waitForFunction(async () => (await chrome.storage.session.get('liveAnalysis')).liveAnalysis === undefined);
      assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
      assert.doesNotMatch(await panel.locator('body').innerText(), /Synthetic demo/);
    } finally {
      await context.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('Analysis contract prevents synthetic_demo results and forged fixture IDs from attaching to live batches', () => {
  const run = liveRun('live-contract-1');
  const batch = run.result!;

  const liveRequest: AnalysisRequest = {
    schemaVersion: 1,
    batch,
    scope: { includeRepliesInAnalysis: false },
  };
  assert.equal(validateAnalysisRequest(liveRequest), null);
  assert.equal(
    validateAnalysisResult(syntheticDemoResult(batch.postRef!), liveRequest),
    'Synthetic demonstration results cannot be applied to live Facebook collections.',
  );

  const forgedFixtureRequest: AnalysisRequest = {
    ...liveRequest,
    fixtureId: 'infra-complete',
  };
  assert.equal(
    validateAnalysisRequest(forgedFixtureRequest),
    'Analysis fixture does not match the registered synthetic batch.',
  );
  assert.equal(
    validateAnalysisResult(syntheticDemoResult(batch.postRef!), forgedFixtureRequest),
    'Analysis fixture does not match the registered synthetic batch.',
  );
});
