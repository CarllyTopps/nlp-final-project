import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import type { BrowserModelArtifact } from '../app/browser-analysis.ts';
import { validBatch, type Run } from '../app/protocol.ts';
import { LIVE_ANALYSIS_STORAGE_KEY, type LiveAnalysisSnapshot } from '../app/service-settings.ts';

function syntheticBrowserModel(): BrowserModelArtifact {
  return {
    schemaVersion: 1,
    modelId: 'EXP-10',
    providerVersion: 'civiclens-browser-exp10-synth',
    normalizationVersion: 'civiclens-v2-parity-1',
    modelSha256: 'a'.repeat(64),
    decisionThreshold: 0.335,
    confidenceCalibrated: true,
    intercept: -0.2,
    calibrator: { method: 'sigmoid', a: 1.0, b: 0.0 },
    word: {
      analyzer: 'word',
      ngramRange: [1, 2],
      sublinearTf: true,
      weight: 1.0,
      terms: ['pakiayos', 'traffic', 'light', 'traffic light', 'sana', 'maaksyunan', 'salamat', 'maraming salamat'],
      idf: [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
      coef: [0.6, 0.6, 0.6, 0.6, 0.6, 0.6, -0.8, -0.8],
    },
    charWb: {
      analyzer: 'char_wb',
      ngramRange: [3, 5],
      sublinearTf: true,
      weight: 1.0,
      terms: [' paki', 'traff', 'salam', 'maram'],
      idf: [1.0, 1.0, 1.0, 1.0],
      coef: [0.5, 0.5, -0.5, -0.5],
    },
  };
}

function stage7Run(id: string): Run {
  const url = 'https://www.facebook.com/synthetic/posts/' + id;
  return {
    id,
    target: { surface: 'regular', id, url },
    stage: 'finished',
    tabId: -1,
    foreground: false,
    automatic: true,
    actions: 2,
    collected: 3,
    started: 1,
    deadline: 300001,
    firstMs: 120,
    elapsedMs: 420,
    options: { includeReplies: true, maxRecords: 2000, observationMs: 300000, maxActions: 500 },
    result: {
      schemaVersion: 1,
      surface: 'regular',
      postRef: url,
      status: 'partial',
      scope: { includeReplies: true },
      comments: [
        { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Pakiayos po ang traffic light sa kanto.' },
        { commentRef: 'c2', parentRef: null, kind: 'top_level', text: 'Maraming salamat po sa update!' },
        { commentRef: 'c3', parentRef: 'c1', kind: 'reply', text: 'Sana maaksyunan agad ito.' },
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

test('Stage 7 E2E: zero-setup in-browser inference, missing-model 404 retry, full view, and privacy',
  { timeout: 60000 }, async () => {
    const syntheticModel = syntheticBrowserModel();
    const root = await mkdtemp(join(tmpdir(), 'civiclens-stage7-'));

    try {
      const extDir = join(root, 'extension');
      await cp('dist-test-app', extDir, { recursive: true });
      // Remove any locally bundled weights so CI and local runs both verify intercepted synthetic artifacts.
      await rm(join(extDir, 'exp10-model.json'), { force: true });

      const context = await chromium.launchPersistentContext(join(root, 'profile'), {
        channel: 'chromium',
        offline: true,
        serviceWorkers: 'allow',
        args: ['--disable-extensions-except=' + extDir, '--load-extension=' + extDir],
      });

      try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
        const extHost = new URL(worker.url()).hostname;
        const panel = context.pages()[0];
        panel.setDefaultTimeout(8000);
        await panel.setViewportSize({ width: 380, height: 680 });

        const consoleLogs: string[] = [];
        const pageErrors: string[] = [];
        const attachPageListeners = (page: typeof panel) => {
          page.on('console', msg => consoleLogs.push(msg.text()));
          page.on('pageerror', err => pageErrors.push(err.message));
        };
        attachPageListeners(panel);
        context.on('page', attachPageListeners);

        const externalOrigins: string[] = [];
        await context.route(/^https?:/, async route => {
          externalOrigins.push(new URL(route.request().url()).origin);
          return route.abort();
        });

        let modelAvailable = false;
        let modelFetchCount = 0;
        await context.route('**/exp10-model.json', async route => {
          modelFetchCount += 1;
          if (!modelAvailable) {
            return route.fulfill({
              status: 404,
              contentType: 'text/plain',
              body: 'Not Found',
            });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(modelFetchCount === 2 ? { ...syntheticModel, confidenceCalibrated: false } : syntheticModel),
          });
        });

        await panel.goto(`chrome-extension://${extHost}/index.html`);
        const btn = (name: string | RegExp) => panel.getByRole('button', { name });

        // 0. Simplified landing UI: zero-setup, collapsed Advanced options, no demo/local-service controls
        await panel.getByRole('heading', { name: 'Analyze a Facebook post' }).waitFor();
        const landingToggle = panel.getByRole('button', { name: /Advanced options/i });
        assert.equal(await landingToggle.getAttribute('aria-expanded'), 'false');
        const landingBody = await panel.locator('body').innerText();
        assert.doesNotMatch(landingBody, /Synthetic demonstration|Local NLP service|Advanced settings/i);
        await panel.getByText('Runs locally in your browser · No data leaves your device').waitFor();
        for (const vp of [{ width: 320, height: 420 }, { width: 360, height: 600 }]) {
          await panel.setViewportSize(vp);
          const overflow = await panel.evaluate(() =>
            document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
          assert.equal(overflow, false, `Unexpected landing overflow at ${vp.width}x${vp.height}`);
        }
        await panel.setViewportSize({ width: 380, height: 680 });

        // Seed collected batch
        const run = stage7Run('701');
        assert.ok(validBatch(run.result!, run));
        await panel.evaluate(r => chrome.storage.session.set({ run: r }), run);
        await panel.getByLabel('Ready to analyze').waitFor();
        assert.equal(await panel.getByRole('tab', { name: /Topics/i }).count(), 0);

        // 1. Missing model (404) -> graceful unavailable degradation without crashing, retry stays available
        await btn('Run analysis').click();
        await panel.waitForFunction(
          async ({ key, runId }) => {
            const data = await chrome.storage.session.get(key);
            const snap = data[key] as LiveAnalysisSnapshot | undefined;
            return snap?.runId === runId && snap?.result?.status === 'unavailable';
          },
          { key: LIVE_ANALYSIS_STORAGE_KEY, runId: run.id },
        );
        assert.equal(modelFetchCount, 1);
        const unavailableSnapshot = await panel.evaluate(async key => {
          const data = await chrome.storage.session.get(key);
          return data[key] as LiveAnalysisSnapshot;
        }, LIVE_ANALYSIS_STORAGE_KEY);
        assert.equal(unavailableSnapshot.result.status, 'unavailable');
        assert.equal(unavailableSnapshot.result.source, 'none');
        assert.equal(unavailableSnapshot.result.counts.analyzed, 0);
        assert.equal(unavailableSnapshot.result.issue?.code, 'nlp_unavailable');
        assert.match(unavailableSnapshot.result.issue?.message ?? '', /could not be loaded/i);
        assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
        await panel.getByLabel('Ready to analyze').waitFor();

        await panel.getByText(/built-in model could not be loaded/i).waitFor();
        await panel.getByRole('tab', { name: /Comments/ }).click();
        await panel.getByText('Showing 3 of 3 comments').waitFor();
        assert.doesNotMatch(await panel.locator('#comment-c1').innerText(), /% confidence/);
        await panel.getByRole('tab', { name: 'Overview' }).click();

        // Reject an uncalibrated replacement before accepting a valid retry.
        modelAvailable = true;
        await btn('Retry analysis').click();
        await panel.getByText(/built-in model failed verification/i).waitFor();
        assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
        await btn('Retry analysis').click();
        await panel.getByLabel('Analysis statistics').waitFor();
        assert.equal(modelFetchCount, 3);
        const overviewCard = await panel.getByLabel('Analysis statistics').innerText();
        assert.match(overviewCard, /Actionable suggestions/);
        assert.match(overviewCard, /50\.0%/);
        assert.match(overviewCard, /Actionable \(1\)/);
        assert.match(overviewCard, /Other \(1\)/);
        await btn('View 1 actionable suggestion').waitFor();
        assert.equal(await panel.getByRole('tab', { name: /Topics/i }).count(), 0);

        // 3. Comments tab -> friendly "XX% confidence" badges, no "Excluded from NLP"
        await panel.getByRole('tab', { name: /Comments/ }).click();
        await panel.getByText('Showing 3 of 3 comments').waitFor();
        const c1Text = await panel.locator('#comment-c1').innerText();
        const c2Text = await panel.locator('#comment-c2').innerText();
        const c3Text = await panel.locator('#comment-c3').innerText();
        assert.match(c1Text, /Actionable/);
        assert.match(c1Text, /\b\d{1,3}% confidence\b/);
        assert.match(c1Text, /85% confidence/);
        assert.match(c2Text, /Other/);
        assert.match(c2Text, /\b\d{1,3}% confidence\b/);
        assert.match(c2Text, /12% confidence/);
        assert.match(c3Text, /Not analyzed/);
        assert.match(c3Text, /Reply/);

        const commentsBody = await panel.locator('body').innerText();
        assert.ok(!commentsBody.includes('Excluded from NLP'), 'Comments UI must not show "Excluded from NLP"');
        assert.ok(!commentsBody.includes('P(actionable)'), 'Comments UI must not show technical P(actionable) label');

        // 4. Open in full view -> Full View shares cached analysis without recollecting or refetching model
        const fullPagePromise = context.waitForEvent('page');
        await btn('Open in full view').click();
        const fullPage = await fullPagePromise;
        fullPage.setDefaultTimeout(8000);
        await fullPage.setViewportSize({ width: 1280, height: 800 });

        await fullPage.getByText('Full View', { exact: true }).waitFor();
        assert.equal(new URL(fullPage.url()).search, '?view=full');
        assert.equal(await fullPage.getByRole('tab', { name: /Comments/ }).getAttribute('aria-selected'), 'true');
        await fullPage.getByText('Showing 3 of 3 comments').waitFor();
        const fullCommentsBody = await fullPage.locator('body').innerText();
        assert.match(fullCommentsBody, /85% confidence/);
        assert.match(fullCommentsBody, /12% confidence/);
        assert.ok(!fullCommentsBody.includes('Excluded from NLP'));

        await fullPage.getByRole('tab', { name: 'Overview' }).click();
        await fullPage.getByLabel('Analysis statistics').waitFor();
        assert.match(await fullPage.getByLabel('Analysis statistics').innerText(), /Actionable suggestions/);
        assert.equal(await fullPage.getByRole('tab', { name: /Topics/i }).count(), 0);
        const fullOverviewOverflow = await fullPage.evaluate(() =>
          document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
        assert.equal(fullOverviewOverflow, false);
        const fullBarHeight = await fullPage.getByRole('img', { name: /1 actionable and 1 other/i }).evaluate(
          el => el.getBoundingClientRect().height,
        );
        assert.ok(fullBarHeight >= 8, `Expected styled breakdown bar height >= 8px in full view, got ${fullBarHeight}`);
        // Full view reused cached session analysis without re-fetching the model or touching external URLs.
        assert.equal(modelFetchCount, 3);

        // 5. URL, console, pageerror, network, and storage privacy audit
        const sensitiveValues = [
          'Pakiayos',
          'traffic light',
          'Maraming salamat',
          'Sana maaksyunan',
          'x-civiclens-token',
          'CIVICLENS_API_TOKEN',
        ];
        for (const pageUrl of [panel.url(), fullPage.url()]) {
          for (const sensitive of sensitiveValues) {
            assert.ok(!pageUrl.toLowerCase().includes(sensitive.toLowerCase()),
              `Extension URL leaked sensitive value: ${sensitive}`);
          }
        }
        assert.deepEqual(pageErrors, []);
        assert.deepEqual(externalOrigins, []);
        const combinedLogs = consoleLogs.join('\n').toLowerCase();
        for (const sensitive of sensitiveValues) {
          assert.ok(!combinedLogs.includes(sensitive.toLowerCase()),
            `Console leaked sensitive value: ${sensitive}`);
        }
        const localPersisted = await panel.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).length);
        assert.equal(localPersisted, 0);
        const sessionKeys = await panel.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
        assert.ok(!sessionKeys.includes('nlpServiceSettings'), 'Pure browser flow must not persist service credentials');

        await fullPage.close();
      } finally {
        await context.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
