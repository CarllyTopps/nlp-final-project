import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { validBatch, type Run } from '../app/protocol.ts';
import type { AnalysisRequest, AnalysisResult } from '../app/analysis-contract.ts';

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

test('Stage 7 E2E: offline recovery, 401 token recovery, full-page view, and console/URL privacy',
  { timeout: 60000 }, async () => {
    const port = 18767;
    const origin = 'http://127.0.0.1:' + port;
    const badToken = 'wrong-' + randomBytes(16).toString('hex');
    const goodToken = 'valid-' + randomBytes(16).toString('hex');
    const version = 'civiclens-nlp-0.1.0-EXP-10';
    const root = await mkdtemp(join(tmpdir(), 'civiclens-stage7-'));

    try {
      const extDir = join(root, 'extension');
      await cp('dist-app', extDir, { recursive: true });
      const manifestPath = join(extDir, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      const loopback = 'http://127.0.0.1/*';
      assert.ok(manifest.optional_host_permissions.includes(loopback));
      manifest.host_permissions = [loopback];
      manifest.optional_host_permissions = manifest.optional_host_permissions.filter((h: string) => h !== loopback);
      await writeFile(manifestPath, JSON.stringify(manifest));

      const context = await chromium.launchPersistentContext(join(root, 'profile'), {
        channel: 'chromium',
        offline: true,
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
        panel.on('console', msg => consoleLogs.push(msg.text()));
        panel.on('pageerror', err => pageErrors.push(err.message));

        let serviceOnline = false;
        const externalOrigins: string[] = [];

        await context.route(/^https?:/, async route => {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin !== origin) {
            externalOrigins.push(url.origin);
            return route.abort();
          }
          if (!serviceOnline) {
            return route.abort('connectionrefused');
          }
          if (url.pathname === '/health') {
            return route.fulfill({
              json: { schemaVersion: 1, status: 'ok', ready: true, modelLoaded: true },
            });
          }
          if (url.pathname === '/metadata') {
            return route.fulfill({
              json: {
                schemaVersion: 1,
                modelId: 'EXP-10',
                providerVersion: version,
                modelSha256: '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378',
                normalizationVersion: 'civiclens-v2-parity-1',
                decisionThreshold: 0.335,
                thresholdPolicy: 'oof_f1',
                calibrationMethod: 'sigmoid',
                capabilities: { supportsConfidence: true, confidenceCalibrated: true },
                defaults: { includeRepliesInAnalysis: false },
                limits: { maxComments: 1000, maxCommentChars: 10000, maxBodyBytes: 1048576 },
              },
            });
          }
          assert.equal(url.pathname, '/v1/analyze');
          const tokenHeader = req.headers()['x-civiclens-token'];
          if (tokenHeader !== goodToken) {
            return route.fulfill({
              status: 401,
              json: { code: 'unauthorized', message: 'Missing or invalid authentication token.' },
            });
          }
          const input: AnalysisRequest = req.postDataJSON();
          assert.equal(input.scope.includeRepliesInAnalysis, false);
          const result: AnalysisResult = {
            schemaVersion: 1,
            postRef: input.batch.postRef,
            scope: input.scope,
            status: 'complete',
            source: 'model',
            providerVersion: version,
            capabilities: { supportsConfidence: true, confidenceCalibrated: true },
            counts: {
              collected: 3,
              analyzed: 2,
              actionable: 1,
              other: 1,
              actionableRate: 0.5,
              unprocessed: 0,
              excludedByScope: 1,
            },
            classifications: [
              { commentRef: 'c1', label: 'actionable', confidence: 0.8123 },
              { commentRef: 'c2', label: 'other', confidence: 0.0912 },
            ],
            topics: {
              status: 'unavailable',
              reason: 'Topic modeling is not yet enabled in the classification foundation.',
              items: [],
              overlappingAssignments: false,
              unassignedCommentRefs: ['c1'],
            },
          };
          return route.fulfill({ json: result });
        });

        await panel.goto(`chrome-extension://${extHost}/index.html`);
        const btn = (name: string | RegExp) => panel.getByRole('button', { name });

        // 1. Save settings with badToken while service is offline
        await btn(/Local NLP service/).click();
        await panel.getByLabel('Loopback port').fill(String(port));
        await panel.getByLabel('Session token').fill(badToken);
        await btn('Save settings').click();
        await panel.getByText(/Saved for 127/).waitFor();

        // Seed collected run
        const run = stage7Run('701');
        assert.ok(validBatch(run.result!, run));
        await panel.evaluate(r => chrome.storage.session.set({ run: r }), run);

        // 2. Service offline -> honest unavailable state
        await btn('Run local NLP analysis').click();
        await panel.getByText(/local analysis service is unavailable/i).first().waitFor();
        assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);

        // 3. Service online with wrong token -> clean 401 failure, zero token echo
        serviceOnline = true;
        await btn('Run local NLP analysis').click();
        await panel.getByText(/rejected the token/i).first().waitFor();
        const bodyAfter401 = await panel.locator('body').innerText();
        assert.ok(!bodyAfter401.includes(badToken), '401 UI must never echo the token');

        // 4. Update to valid token -> re-run succeeds with EXP-10 metadata
        await btn(/Local NLP service/).click();
        await panel.getByLabel('Session token').fill(goodToken);
        await btn('Save settings').click();
        await panel.getByText(/Saved for 127/).waitFor();
        await btn('Run local NLP analysis').click();
        await panel.getByLabel('Analysis statistics').waitFor();
        await panel.getByText('Model EXP-10').first().waitFor();
        await panel.getByText('Threshold 0.335').first().waitFor();
        await panel.getByText('Calibrated P(actionable)').first().waitFor();

        // 5. Open full-page view (index.html?view=full) and verify shared session + URL privacy
        const fullPage = await context.newPage();
        fullPage.setDefaultTimeout(8000);
        await fullPage.setViewportSize({ width: 1280, height: 800 });
        fullPage.on('console', msg => consoleLogs.push(msg.text()));
        fullPage.on('pageerror', err => pageErrors.push(err.message));

        await fullPage.goto(`chrome-extension://${extHost}/index.html?view=full`);
        await fullPage.getByLabel('Analysis statistics').waitFor();
        await fullPage.getByText('Model EXP-10').first().waitFor();
        await fullPage.getByRole('tab', { name: /Comments/ }).click();
        await fullPage.getByText(/P\(actionable\) 0\.81/).first().waitFor();
        await fullPage.getByRole('tab', { name: 'Topics' }).click();
        await fullPage.getByText('Topics unavailable', { exact: true }).first().waitFor();

        // URL must never contain comment text or token
        const fullUrl = fullPage.url();
        for (const sensitive of [goodToken, badToken, 'Pakiayos', 'traffic light', 'Maraming salamat']) {
          assert.ok(!fullUrl.includes(sensitive), `Full-page URL leaked sensitive value: ${sensitive}`);
        }

        // Console / pageerror / storage privacy audit
        assert.deepEqual(pageErrors, []);
        assert.deepEqual(externalOrigins, []);
        const combinedLogs = consoleLogs.join('\n');
        for (const sensitive of [goodToken, badToken, 'Pakiayos po ang traffic light', 'Maraming salamat']) {
          assert.ok(!combinedLogs.includes(sensitive), `Console leaked sensitive value: ${sensitive}`);
        }
        const localPersisted = await panel.evaluate(async () => Object.keys(await chrome.storage.local.get(null)).length);
        assert.equal(localPersisted, 0);

        await fullPage.close();
      } finally {
        await context.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
