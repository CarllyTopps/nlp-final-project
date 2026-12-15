import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { validBatch, type Run } from '../app/protocol.ts';
import type { AnalysisRequest, AnalysisResult } from '../app/analysis-contract.ts';

function collection(id: string): Run {
  const url = 'https://www.facebook.com/synthetic/posts/' + id;
  return {
    id, target: { surface: 'regular', id, url }, stage: 'finished', tabId: -1,
    foreground: false, automatic: true, actions: 1, collected: 2,
    started: 1, deadline: 300001, firstMs: 100, elapsedMs: 300,
    options: { includeReplies: true, maxRecords: 2000, observationMs: 300000, maxActions: 500 },
    result: {
      schemaVersion: 1, surface: 'regular', postRef: url, status: 'partial',
      scope: { includeReplies: true },
      comments: [
        { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Sana po ayusin ang kalsada.' },
        { commentRef: 'c2', parentRef: 'c1', kind: 'reply', text: 'Salamat!' },
      ],
      coverage: {
        collected: 2, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: 1 }, replies: { state: 'unknown', collected: 1 },
      },
      issues: [{ code: 'coverage_unknown', message: 'Synthetic partial coverage.' }],
    },
  };
}

// Only the opt-in Python launcher supplies a real, short-lived loopback service.
const real = process.argv.includes('--local-service');
const { port, token }: { port: number; token: string } = real
  ? JSON.parse(readFileSync(0, 'utf8'))
  : { port: 18765, token: randomBytes(24).toString('hex') };
const origin = 'http://127.0.0.1:' + port;

test('session settings, cancellation, run replacement and scoped model results in the panel',
  { timeout: 60000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'civiclens-local-'));
    try {
      const path = join(root, 'extension');
      await cp('dist-app', path, { recursive: true });
      // Pregrant only loopback in this disposable profile. No Facebook page is opened.
      const file = join(path, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      const loopback = 'http://127.0.0.1/*';
      assert.ok(manifest.optional_host_permissions.includes(loopback));
      manifest.host_permissions = [loopback];
      manifest.optional_host_permissions = manifest.optional_host_permissions.filter((h: string) => h !== loopback);
      await writeFile(file, JSON.stringify(manifest));
      const context = await chromium.launchPersistentContext(join(root, 'profile'), {
        channel: 'chromium', offline: !real,
        args: ['--disable-extensions-except=' + path, '--load-extension=' + path],
      });
      try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
        const panel = context.pages()[0];
        panel.setDefaultTimeout(8000);
        await panel.setViewportSize({ width: 360, height: 600 });
        const external: string[] = [];
        let posts = 0;
        const version = 'civiclens-nlp-0.1.0-EXP-10';
        await context.route(/^https?:/, async route => {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin !== origin) {
            external.push(url.origin);
            return route.abort();
          }
          if (req.method() === 'POST') posts++;
          if (real) return route.continue();
          if (url.pathname === '/health') return route.fulfill({
            json: { schemaVersion: 1, status: 'ok', ready: true, modelLoaded: true },
          });
          if (url.pathname === '/metadata') return route.fulfill({ json: {
            schemaVersion: 1, modelId: 'EXP-10', providerVersion: version,
            modelSha256: '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378',
            normalizationVersion: 'civiclens-v2-parity-1', decisionThreshold: 0.335,
            thresholdPolicy: 'oof_f1', calibrationMethod: 'sigmoid',
            capabilities: { supportsConfidence: true, confidenceCalibrated: true },
            defaults: { includeRepliesInAnalysis: false },
            limits: { maxComments: 1000, maxCommentChars: 10000, maxBodyBytes: 1048576 },
          } });
          assert.equal(url.pathname, '/v1/analyze');
          const input: AnalysisRequest = req.postDataJSON();
          assert.equal(input.scope.includeRepliesInAnalysis, false);
          const result: AnalysisResult = {
            schemaVersion: 1, postRef: input.batch.postRef, scope: input.scope,
            status: 'complete', source: 'model', providerVersion: version,
            capabilities: { supportsConfidence: true, confidenceCalibrated: true },
            counts: { collected: 2, analyzed: 1, actionable: 1, other: 0, actionableRate: 1,
              unprocessed: 0, excludedByScope: 1 },
            classifications: [{ commentRef: 'c1', label: 'actionable', confidence: 0.78 }],
            topics: { status: 'unavailable', reason: 'No topic model.', items: [],
              overlappingAssignments: false, unassignedCommentRefs: ['c1'] },
          };
          return route.fulfill({ json: result });
        });
        await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');
        const button = (name: string | RegExp) => panel.getByRole('button', { name });
        await button(/Local NLP service/).click();
        await panel.getByLabel('Loopback port').fill(String(port));
        await panel.getByLabel('Session token').fill(token);
        await button('Save settings').click();
        await panel.getByText(/Saved for 127/).waitFor();
        await button('Check health').click();
        await panel.getByText(/reachable and verified/).waitFor();
        const seed = async (id: string) => {
          const run = collection(id);
          assert.ok(validBatch(run.result!, run));
          await panel.evaluate(run => chrome.storage.session.set({ run }), run);
        };
        await seed('101');
        const start = button('Run local NLP analysis');
        await start.waitFor();
        assert.equal(posts, 0);
        if (!real) {
          for (const action of ['cancel', 'replace']) {
            // Intercept the POST without responding. The panel must abort the request.
            const endpoint = origin + '/v1/analyze';
            const pending = panel.waitForRequest(endpoint);
            const failed = panel.waitForEvent('requestfailed', r => r.url() === endpoint);
            await panel.route(endpoint, () => {}, { times: 1 });
            await start.click();
            await pending;
            if (action === 'cancel') await button('Cancel analysis').click();
            else await seed('202');
            assert.match((await failed).failure()?.errorText ?? '', /ABORTED/);
            await start.waitFor();
            assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
          }
        }
        await start.click();
        await panel.getByLabel('Analysis statistics').waitFor();
        await panel.waitForFunction(async () => (await chrome.storage.session.get('liveAnalysis')).liveAnalysis);
        const summary = await panel.evaluate(async () => {
          const { liveAnalysis, nlpServiceSettings } = await chrome.storage.session.get(null) as {
            liveAnalysis: { runId: string; result: AnalysisResult };
            nlpServiceSettings: { token: string };
          };
          return { runId: liveAnalysis.runId, counts: liveAnalysis.result.counts,
            leaked: JSON.stringify(liveAnalysis).includes(nlpServiceSettings.token),
            persisted: Object.keys(await chrome.storage.local.get(null)).length };
        });
        assert.equal(summary.runId, real ? '101' : '202');
        assert.equal(summary.counts.collected, 2);
        assert.equal(summary.counts.analyzed, 1);
        assert.equal(summary.counts.excludedByScope, 1);
        assert.equal(summary.leaked, false);
        assert.equal(summary.persisted, 0);
        await panel.getByRole('tab', { name: /Comments/ }).click();
        await panel.getByText(/P\(actionable\) 0\./).first().waitFor();
        await panel.getByRole('tab', { name: 'Topics' }).click();
        await panel.getByText('Topics unavailable', { exact: true }).first().waitFor();
        const submitted = posts;
        await panel.reload();
        await panel.getByLabel('Analysis statistics').waitFor();
        assert.equal(posts, submitted);
        await button(/Local NLP service/).click();
        await button('Forget').click();
        await panel.waitForFunction(async () => {
          const data = await chrome.storage.session.get(null);
          return !data.liveAnalysis && !data.nlpServiceSettings;
        });
        await panel.getByText(/Analysis unavailable/).first().waitFor();
        assert.equal(await panel.getByLabel('Analysis statistics').count(), 0);
        assert.deepEqual(external, []);
      } finally {
        await context.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
