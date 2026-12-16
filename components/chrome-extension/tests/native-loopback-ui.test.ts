import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import type { AnalysisResult } from '../app/analysis-contract.ts';
import type { BrowserModelArtifact } from '../app/browser-analysis.ts';
import { validBatch, type Run } from '../app/protocol.ts';

function makeSyntheticBrowserModel(): BrowserModelArtifact {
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

function collection(id: string): Run {
  const url = 'https://www.facebook.com/synthetic/posts/' + id;
  return {
    id,
    target: { surface: 'regular', id, url },
    stage: 'finished',
    tabId: -1,
    foreground: false,
    automatic: true,
    actions: 1,
    collected: 3,
    started: 1,
    deadline: 300_001,
    firstMs: 100,
    elapsedMs: 300,
    options: { includeReplies: true, maxRecords: 2000, observationMs: 300_000, maxActions: 500 },
    result: {
      schemaVersion: 1,
      surface: 'regular',
      postRef: url,
      status: 'partial',
      scope: { includeReplies: true },
      comments: [
        { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Please fix the streetlight on Rizal Ave.' },
        { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Congrats and thanks everyone!' },
        { commentRef: 'c3', parentRef: 'c1', kind: 'reply', text: 'Please fix streetlight near the school too.' },
      ],
      coverage: {
        collected: 3,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 0,
        skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: 2 },
        replies: { state: 'unknown', collected: 1 },
      },
      issues: [{ code: 'coverage_unknown', message: 'Synthetic partial coverage.' }],
    },
  };
}

test('In-browser analysis UI flow covers Run analysis, confidence badges, scope toggle, caching, cancellation, and run replacement',
  { timeout: 60000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'civiclens-browser-ui-'));
    try {
      const extPath = join(root, 'extension');
      await cp('dist-app', extPath, { recursive: true });
      // Remove any locally bundled model weights so this test proves CI route interception works without weights on disk.
      await rm(join(extPath, 'exp10-model.json'), { force: true });

      const manifestPath = join(extPath, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest.host_permissions = manifest.optional_host_permissions;
      delete manifest.optional_host_permissions;
      await writeFile(manifestPath, JSON.stringify(manifest));

      const context = await chromium.launchPersistentContext(join(root, 'profile'), {
        channel: 'chromium',
        offline: true,
        serviceWorkers: 'allow',
        args: ['--disable-extensions-except=' + extPath, '--load-extension=' + extPath],
      });
      try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
        const panel = context.pages()[0];
        panel.setDefaultTimeout(10000);
        await panel.setViewportSize({ width: 360, height: 600 });

        const external: string[] = [];
        await context.route(/^https?:/, route => {
          external.push(route.request().url());
          return route.abort();
        });

        const modelArtifact = makeSyntheticBrowserModel();
        let modelFetches = 0;
        let holdNextModelFetch: ((mode: 'fulfill' | 'abort') => void) | null = null;
        let shouldHoldNextFetch = false;

        await panel.route('**/exp10-model.json', async route => {
          modelFetches++;
          if (shouldHoldNextFetch) {
            shouldHoldNextFetch = false;
            const decision = await new Promise<'fulfill' | 'abort'>(resolve => {
              holdNextModelFetch = resolve;
            });
            holdNextModelFetch = null;
            if (decision === 'abort') {
              await route.abort();
              return;
            }
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(modelArtifact),
          });
        });

        await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');

        const seed = async (id: string) => {
          const run = collection(id);
          assert.ok(validBatch(run.result!, run));
          await panel.evaluate(r => chrome.storage.session.set({ run: r }), run);
        };

        const runBtn = panel.getByRole('button', { name: 'Run analysis' });

        // 1. Cancellation while exp10-model.json fetch is pending must return cleanly without saving analysis.
        await seed('101');
        await runBtn.waitFor();
        assert.equal(modelFetches, 0);

        shouldHoldNextFetch = true;
        await runBtn.click();
        await panel.getByRole('heading', { name: 'Analyzing comments…' }).waitFor();
        await panel.getByRole('button', { name: 'Cancel analysis' }).click();
        await runBtn.waitFor();
        assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
        assert.ok(holdNextModelFetch, 'Expected exp10-model.json fetch to be intercepted while analyzing');
        // Abort the cancelled fetch so the provider clears its pending promise for the next test step.
        (holdNextModelFetch as (mode: 'fulfill' | 'abort') => void)('abort');
        await panel.waitForTimeout(50);
        assert.equal(
          await panel.evaluate(async () => (await chrome.storage.session.get('liveAnalysis')).liveAnalysis),
          undefined,
        );

        // 2. Run replacement while analysis is in flight must discard stale results even after the model loads.
        shouldHoldNextFetch = true;
        await runBtn.click();
        await panel.getByRole('heading', { name: 'Analyzing comments…' }).waitFor();
        await seed('202');
        await runBtn.waitFor();
        assert.ok(holdNextModelFetch, 'Expected exp10-model.json fetch to be intercepted before run replacement');
        // Fulfill the superseded fetch — the panel must ignore run 101's completion for run 202.
        (holdNextModelFetch as (mode: 'fulfill' | 'abort') => void)('fulfill');
        await panel.waitForTimeout(50);
        assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
        assert.equal(
          await panel.evaluate(async () => (await chrome.storage.session.get('liveAnalysis')).liveAnalysis),
          undefined,
        );

        // 3. Run analysis with default scope (replies excluded): 2 analyzed (1 actionable, 1 other), 1 excluded reply.
        await runBtn.click();
        await panel.getByLabel('Analysis statistics').waitFor();
        await panel.getByText('Actionable suggestions').waitFor();
        await panel.getByRole('button', { name: 'View 1 actionable suggestion' }).waitFor();
        const barHeight = await panel.getByRole('img', { name: /1 actionable and 1 other/i }).evaluate(
          el => el.getBoundingClientRect().height,
        );
        assert.ok(barHeight >= 8, `Expected styled breakdown bar height >= 8px, got ${barHeight}`);
        assert.equal(
          await panel.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1),
          false,
        );

        await panel.waitForFunction(async () => Boolean((await chrome.storage.session.get('liveAnalysis')).liveAnalysis));
        const defaultSnapshot = await panel.evaluate(async () => {
          const { liveAnalysis } = await chrome.storage.session.get('liveAnalysis') as {
            liveAnalysis: { runId: string; configRevision: string; result: AnalysisResult };
          };
          return {
            runId: liveAnalysis.runId,
            configRevision: liveAnalysis.configRevision,
            counts: liveAnalysis.result.counts,
            persistedLocalKeys: Object.keys(await chrome.storage.local.get(null)).length,
          };
        });
        assert.equal(defaultSnapshot.runId, '202');
        assert.equal(defaultSnapshot.configRevision, 'browser-exp10');
        assert.equal(defaultSnapshot.counts.collected, 3);
        assert.equal(defaultSnapshot.counts.analyzed, 2);
        assert.equal(defaultSnapshot.counts.actionable, 1);
        assert.equal(defaultSnapshot.counts.other, 1);
        assert.equal(defaultSnapshot.counts.excludedByScope, 1);
        assert.equal(defaultSnapshot.persistedLocalKeys, 0);

        // Clicking primary CTA jumps to Comments filtered to Actionable with friendly XX% confidence badge.
        await panel.getByRole('button', { name: 'View 1 actionable suggestion' }).click();
        await panel.getByText('Showing 1 of 3 comments').waitFor();
        const c1Text = await panel.locator('#comment-c1').innerText();
        assert.match(c1Text, /Actionable/);
        assert.match(c1Text, /\d+% confidence/);

        // Showing all labels reveals Other on c2 and "Not analyzed" on the excluded reply c3.
        await panel.getByRole('button', { name: 'All labels (3)' }).click();
        await panel.getByText('Showing 3 of 3 comments').waitFor();
        assert.match(await panel.locator('#comment-c2').innerText(), /Other/);
        assert.match(await panel.locator('#comment-c2').innerText(), /\d+% confidence/);
        const c3Text = await panel.locator('#comment-c3').innerText();
        assert.match(c3Text, /Not analyzed/);
        assert.doesNotMatch(c3Text, /Excluded from NLP/);

        // Reload restores cached browser analysis from chrome.storage.session without re-fetching the model.
        const fetchesBeforeReload = modelFetches;
        await panel.reload();
        await panel.getByLabel('Analysis statistics').waitFor();
        assert.equal(modelFetches, fetchesBeforeReload);

        // 4. Scope toggle: seed a new run, check "Include replies in analysis", and run analysis across all 3 comments.
        await seed('303');
        await runBtn.waitFor();
        const includeReplies = panel.getByRole('checkbox', { name: 'Include replies in analysis' });
        assert.equal(await includeReplies.isChecked(), false);
        await includeReplies.check();
        assert.equal(await includeReplies.isChecked(), true);
        await runBtn.click();

        await panel.getByLabel('Analysis statistics').waitFor();
        await panel.getByRole('button', { name: 'View 2 actionable suggestions' }).waitFor();
        const withRepliesCounts = await panel.evaluate(async () => {
          const { liveAnalysis } = await chrome.storage.session.get('liveAnalysis') as {
            liveAnalysis: { runId: string; result: AnalysisResult };
          };
          return { runId: liveAnalysis.runId, counts: liveAnalysis.result.counts };
        });
        assert.equal(withRepliesCounts.runId, '303');
        assert.equal(withRepliesCounts.counts.analyzed, 3);
        assert.equal(withRepliesCounts.counts.actionable, 2);
        assert.equal(withRepliesCounts.counts.other, 1);
        assert.equal(withRepliesCounts.counts.excludedByScope, 0);

        await panel.getByRole('button', { name: 'View 2 actionable suggestions' }).click();
        await panel.getByText('Showing 2 of 3 comments').waitFor();
        assert.match(await panel.locator('#comment-c3').innerText(), /Actionable/);
        assert.match(await panel.locator('#comment-c3').innerText(), /\d+% confidence/);

        // Clearing results clears liveAnalysis and returns to the idle Analyze form.
        await panel.getByRole('button', { name: 'Clear results' }).click();
        await panel.locator('input[name="url"]').waitFor();
        await panel.waitForFunction(async () => (await chrome.storage.session.get('liveAnalysis')).liveAnalysis === undefined);
        assert.deepEqual(external, []);
      } finally {
        await context.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
