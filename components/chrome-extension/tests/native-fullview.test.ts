import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import type { Run } from '../app/protocol.ts';

function sampleLiveRun(id: string, text: string): Run {
  const url = `https://www.facebook.com/agency/posts/${id}`;
  return {
    id: `live-${id}`,
    target: { surface: 'regular', id, url },
    options: { includeReplies: true, observationMs: 300_000, maxActions: 500, maxRecords: 2000 },
    foreground: false,
    automatic: true,
    tabId: 50,
    stage: 'finished',
    started: 1000,
    deadline: 301_000,
    firstMs: 2100,
    elapsedMs: 12_400,
    collected: 2,
    actions: 2,
    result: {
      schemaVersion: 1,
      postRef: url,
      surface: 'regular',
      scope: { includeReplies: true },
      status: 'partial',
      comments: [
        { commentRef: 'c1', parentRef: null, kind: 'top_level', text },
        { commentRef: 'c2', parentRef: 'c1', kind: 'reply', text: 'Reply acknowledging the comment.' },
      ],
      coverage: {
        collected: 2,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 0,
        skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: 1 },
        replies: { state: 'unknown', collected: 1 },
      },
      issues: [{ code: 'collection_stalled', message: 'Stopped after no more comments loaded.' }],
    },
  };
}

test('Phase 5 optional full-page view shares session without recollecting and handles replacement/expiry cleanly', { timeout: 60000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-fullview-'));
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
      const externalRequests: string[] = [];
      await context.route(/^https?:/, route => {
        externalRequests.push(route.request().url());
        return route.abort();
      });

      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const panel = context.pages()[0];
      panel.setDefaultTimeout(10000);
      await panel.setViewportSize({ width: 360, height: 600 });
      await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');

      // 1. Live session handoff to full-page view carries over tab, filter, and search without recollecting.
      await panel.evaluate(r => chrome.storage.session.set({ run: r }), sampleLiveRun('101', 'Please repair the footbridge roof.'));
      await panel.getByRole('tab', { name: /Comments/ }).click();
      await panel.getByRole('button', { name: 'Top-level (1)' }).click();
      await panel.getByRole('searchbox', { name: 'Search comments' }).fill('footbridge');
      await panel.getByText('Showing 1 of 2 comments').waitFor();

      const fullPagePromise = context.waitForEvent('page');
      await panel.getByRole('button', { name: 'Open in full view' }).click();
      const fullPage = await fullPagePromise;
      await fullPage.setViewportSize({ width: 1120, height: 800 });
      await fullPage.getByText('Full Analysis View').waitFor();
      assert.equal(new URL(fullPage.url()).search, '?view=full');
      assert.equal(await fullPage.getByRole('tab', { name: /Comments/ }).getAttribute('aria-selected'), 'true');
      await fullPage.getByText('Showing 1 of 2 comments').waitFor();
      assert.match(await fullPage.locator('article').first().innerText(), /footbridge roof/);
      assert.equal(externalRequests.length, 0);
      // Full-page live view must never show simulated labels.
      assert.doesNotMatch(await fullPage.locator('body').innerText(), /Synthetic demo/);

      // Replacing the session with a newer post must NOT silently swap the full-page view.
      await panel.evaluate(r => chrome.storage.session.set({ run: r }), sampleLiveRun('202', 'Different post comment.'));
      await fullPage.getByRole('heading', { name: 'A newer session is active' }).waitFor();
      await fullPage.getByRole('button', { name: 'View current session' }).click();
      await fullPage.getByRole('tab', { name: 'Overview' }).waitFor();

      // Clearing the session in the side panel shows an explicit expired/cleared notice in the full-page tab.
      await panel.getByRole('button', { name: 'Clear results' }).click();
      await panel.locator('[name=url]').waitFor();
      await fullPage.getByRole('heading', { name: 'Session unavailable' }).waitFor();
      await fullPage.close();

      // 2. Synthetic demo handoff to full-page view preserves demo banner and wide split Topics workspace.
      await panel.getByRole('button', { name: 'Synthetic demonstration mode' }).click();
      await panel.getByRole('button', { name: /Road & Drainage Advisory/ }).click();
      await panel.getByRole('tab', { name: /Topics/ }).waitFor();
      await panel.getByRole('tab', { name: /Topics/ }).click();

      const demoFullPromise = context.waitForEvent('page');
      await panel.getByRole('button', { name: 'Open in full view' }).click();
      const demoFull = await demoFullPromise;
      await demoFull.setViewportSize({ width: 1120, height: 800 });
      await demoFull.getByRole('region', { name: 'Synthetic demonstration notice' }).waitFor();
      await demoFull.getByText('3 topics from 9 actionable suggestions').waitFor();
      // Select the second topic in the split desktop workspace and verify its detail panel renders.
      await demoFull.getByRole('button', { name: /Street lighting & pedestrian safety/ }).click();
      await demoFull.getByRole('heading', { name: 'Street lighting & pedestrian safety' }).waitFor();
      const overflow = await demoFull.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      assert.equal(overflow, false);
      assert.equal(externalRequests.length, 0);
      await demoFull.close();
    } finally {
      await context.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
