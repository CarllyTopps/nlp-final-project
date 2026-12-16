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
    await cp('dist-test-app', extension, { recursive: true });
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

      // 1. Idle form has URL input, collapsed Advanced options (Defaults), and Analyze button.
      await panel.getByRole('heading', { name: 'Analyze a Facebook post' }).waitFor();
      await panel.locator('input[name="url"]').waitFor();
      await panel.getByRole('button', { name: 'Analyze' }).waitFor();
      const advancedToggle = panel.getByRole('button', { name: /Advanced options/i });
      await advancedToggle.waitFor();
      assert.equal(await advancedToggle.getAttribute('aria-expanded'), 'false');
      assert.match(await advancedToggle.innerText(), /Defaults/);
      assert.equal(await panel.locator('#advanced-options-panel').getAttribute('data-open'), 'false');
      assert.equal(await panel.locator('input[name="replies"]').isVisible(), false);
      assert.equal(await panel.locator('input[name="maxWaitSeconds"]').isVisible(), false);
      assert.equal(await panel.locator('input[name="maxComments"]').isVisible(), false);
      assert.equal(await panel.locator('input[name="loadingDepth"]').isVisible(), false);
      assert.equal(await hasHorizontalOverflow(), false);

      // Removed demo, topics, local service, and developer controls must not appear.
      assert.equal(await panel.getByRole('button', { name: /Synthetic demonstration mode/i }).count(), 0);
      assert.equal(await panel.getByRole('button', { name: /Local NLP service/i }).count(), 0);
      assert.equal(await panel.getByRole('button', { name: /Advanced settings/i }).count(), 0);
      assert.equal(await panel.locator('summary, [name=foreground], [name=manual]').count(), 0);
      const idleText = await panel.locator('body').innerText();
      assert.doesNotMatch(idleText, /Synthetic demonstration mode|Local NLP service|Advanced settings|Topics/i);

      // 2. Expand Advanced options: verify plain-English controls, zero jargon, validation, custom payload, and Reset.
      await advancedToggle.click();
      assert.equal(await advancedToggle.getAttribute('aria-expanded'), 'true');
      assert.equal(await panel.locator('#advanced-options-panel').getAttribute('data-open'), 'true');
      const repliesCheckbox = panel.getByRole('checkbox', { name: /Include replies to comments/i });
      const waitInput = panel.getByRole('spinbutton', { name: /Maximum wait time/i });
      const maxCommentsInput = panel.getByRole('spinbutton', { name: /Maximum comments to read/i });
      const depthInput = panel.getByRole('spinbutton', { name: /Comment loading depth/i });
      const resetBtn = panel.getByRole('button', { name: 'Reset to defaults' });

      await repliesCheckbox.waitFor({ state: 'visible' });
      assert.equal(await repliesCheckbox.isChecked(), false);
      assert.equal(await waitInput.inputValue(), '90');
      assert.equal(await maxCommentsInput.inputValue(), '1000');
      assert.equal(await depthInput.inputValue(), '200');
      assert.equal(await resetBtn.isDisabled(), true);

      const expandedText = await panel.locator('#advanced-options-panel').innerText();
      assert.doesNotMatch(
        expandedText,
        /\brecords\b|\bactions\b|\bdenominators\b|processing limits|model configuration|\bforeground\b/i,
      );

      // Verify zero horizontal overflow across 320x420, 360x600, and 1280x800 with Advanced options expanded.
      for (const viewport of [
        { width: 320, height: 420 },
        { width: 360, height: 600 },
        { width: 1280, height: 800 },
      ]) {
        await panel.setViewportSize(viewport);
        assert.equal(await hasHorizontalOverflow(), false, `Horizontal overflow at ${viewport.width}x${viewport.height}`);
      }
      await panel.setViewportSize({ width: 360, height: 600 });

      // Inline validation blocks out-of-range values and preserves error feedback.
      await panel.locator('input[name="url"]').fill('https://www.facebook.com/agency/posts/999');
      await waitInput.fill('5');
      assert.equal(await waitInput.getAttribute('aria-invalid'), 'true');
      await panel.getByText(/between 10 and 300 seconds/i).waitFor();
      await panel.getByRole('button', { name: 'Analyze' }).click();
      await panel.getByRole('alert').waitFor();

      // Custom options submit exact start payload shape.
      await repliesCheckbox.check();
      await waitInput.fill('120');
      await maxCommentsInput.fill('250');
      await depthInput.fill('75');
      assert.match(await advancedToggle.innerText(), /Customized/);
      assert.equal(await resetBtn.isDisabled(), false);

      await panel.evaluate(() => {
        const win = window as unknown as {
          __capturedStart?: unknown;
          __origSendMessage?: typeof chrome.runtime.sendMessage;
          __origRequestPerm?: typeof chrome.permissions.request;
        };
        win.__capturedStart = null;
        win.__origSendMessage = chrome.runtime.sendMessage;
        win.__origRequestPerm = chrome.permissions.request;
        chrome.permissions.request = (async () => true) as unknown as typeof chrome.permissions.request;
        chrome.runtime.sendMessage = (async (msg: unknown) => {
          win.__capturedStart = msg;
          return true;
        }) as unknown as typeof chrome.runtime.sendMessage;
      });
      await panel.getByRole('button', { name: 'Analyze' }).click();
      const capturedStart = await panel.evaluate(() => {
        const win = window as unknown as {
          __capturedStart?: unknown;
          __origSendMessage?: typeof chrome.runtime.sendMessage;
          __origRequestPerm?: typeof chrome.permissions.request;
        };
        if (win.__origSendMessage) chrome.runtime.sendMessage = win.__origSendMessage;
        if (win.__origRequestPerm) chrome.permissions.request = win.__origRequestPerm;
        return win.__capturedStart;
      });
      assert.deepEqual(capturedStart, {
        type: 'start',
        authorizedUrl: 'https://www.facebook.com/agency/posts/999',
        foreground: false,
        automatic: true,
        url: 'https://www.facebook.com/agency/posts/999',
        options: {
          includeReplies: true,
          observationMs: 120_000,
          maxRecords: 250,
          maxActions: 75,
        },
      });

      // Reset to defaults restores all 4 controls and Defaults badge.
      await resetBtn.click();
      assert.equal(await repliesCheckbox.isChecked(), false);
      assert.equal(await waitInput.inputValue(), '90');
      assert.equal(await maxCommentsInput.inputValue(), '1000');
      assert.equal(await depthInput.inputValue(), '200');
      assert.match(await advancedToggle.innerText(), /Defaults/);
      assert.equal(await resetBtn.isDisabled(), true);

      // 3. Runtime guard: a synthetic_demo snapshot injected into session storage must never attach to a live run.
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
