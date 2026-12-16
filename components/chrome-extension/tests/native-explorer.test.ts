import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import type { CommentRecord } from '../../facebook-collector/src/contracts.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import type { Run } from '../app/protocol.ts';

function largeSyntheticRun(): Run {
  const comments: CommentRecord[] = [];
  const longText = [
    'Magandang araw po! Pakiayos sana ang lubak at baradong kanal malapit sa public market.',
    'Tuwing umuulan ay bumabaha agad sa kalsada at nahihirapan ang mga estudyante at commuters.',
    'Sana po ay malagyan din ng maayos na streetlight sa kanto para ligtas sa gabi.',
    'Maraming salamat po sa inyong agarang aksyon at patuloy na serbisyo sa komunidad.',
    'Additional note: please inspect the pedestrian lane markings as well. 🙏🏽',
  ].join('\n');

  comments.push({ commentRef: 'c1', parentRef: null, kind: 'top_level', text: longText });
  for (let i = 2; i <= 400; i++) {
    comments.push({
      commentRef: `c${i}`,
      parentRef: null,
      kind: 'top_level',
      text: i === 250
        ? 'Need better bus waiting shed along Commonwealth Avenue.'
        : `Synthetic top-level feedback item ${i}`,
    });
  }
  for (let i = 1; i <= 99; i++) {
    comments.push({
      commentRef: `c${400 + i}`,
      parentRef: 'c1',
      kind: 'reply',
      text: `Supporting reply ${i} about the drainage and streetlights`,
    });
  }
  comments.push({
    commentRef: 'c500',
    parentRef: null,
    kind: 'reply',
    text: 'Unlinked synthetic reply example',
  });

  return {
    id: 'explorer-large',
    target: { surface: 'photo', id: '202', url: 'https://www.facebook.com/photo/?fbid=202&set=a.882' },
    options: { includeReplies: true, observationMs: 300_000, maxActions: 500, maxRecords: 2000 },
    foreground: false,
    automatic: true,
    tabId: 99,
    stage: 'finished',
    started: 1000,
    deadline: 301_000,
    firstMs: 3490,
    elapsedMs: 303_680,
    collected: 500,
    actions: 171,
    result: {
      schemaVersion: 1,
      postRef: 'https://www.facebook.com/photo/?fbid=202&set=a.882',
      surface: 'photo',
      scope: { includeReplies: true },
      status: 'partial',
      comments,
      coverage: {
        collected: 500,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 4,
        skippedCandidates: 7,
        topLevel: { state: 'incomplete', collected: 400 },
        replies: { state: 'incomplete', collected: 100 },
      },
      issues: [
        { code: 'observation_timeout', message: 'The observation deadline elapsed before completeness was verified.' },
        { code: 'translated_text', message: 'A translation was indicated and the original could not be confirmed.' },
      ],
    },
  };
}

test('Comment Explorer handles 500 comments, search, filters, expansion, keyboard tabs, states, and 360x600 reflow', { timeout: 60000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-explorer-'));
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

      const setRun = (run: Run) => panel.evaluate(r => chrome.storage.session.set({ run: r }), run);
      const hasHorizontalOverflow = () => panel.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);

      // 1. Large 500-comment run on 360x600 viewport shows simplified Overview without removed UI clutter.
      await setRun(largeSyntheticRun());
      await panel.getByRole('tab', { name: 'Overview' }).waitFor();
      assert.equal(await hasHorizontalOverflow(), false);

      const overviewBody = await panel.locator('body').innerText();
      assert.match(overviewBody, /Comments collected/);
      assert.match(overviewBody, /500/);
      assert.doesNotMatch(overviewBody, /Partial collection|Local NLP service|Collection details|Synthetic demonstration mode/);

      // Only Overview and Comments tabs exist in a 2-column segmented control (Topics tab removed).
      assert.equal(await panel.getByRole('tab').count(), 2);
      assert.equal(await panel.getByRole('tab', { name: /Topics/ }).count(), 0);
      const tabColumns = await panel.getByRole('tablist').evaluate(el =>
        getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length);
      assert.equal(tabColumns, 2);

      // Primary action and reply scope checkbox should be visible above the 600px fold.
      const includeRepliesCheckbox = panel.getByRole('checkbox', { name: 'Include replies in analysis' });
      assert.equal(await includeRepliesCheckbox.isChecked(), false);
      const runAnalysisBtn = panel.getByRole('button', { name: 'Run analysis' });
      const btnBox = await runAnalysisBtn.boundingBox();
      assert.ok(btnBox && btnBox.y + btnBox.height <= 600, `Run analysis button exceeded 600px fold: ${JSON.stringify(btnBox)}`);

      // Keyboard navigation cycles strictly between Overview and Comments.
      await panel.getByRole('tab', { name: 'Overview' }).focus();
      await panel.keyboard.press('ArrowRight');
      assert.equal(await panel.getByRole('tab', { name: /Comments/ }).getAttribute('aria-selected'), 'true');
      await panel.keyboard.press('ArrowRight');
      assert.equal(await panel.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected'), 'true');
      await panel.keyboard.press('ArrowLeft');
      assert.equal(await panel.getByRole('tab', { name: /Comments/ }).getAttribute('aria-selected'), 'true');

      // 2. Chunked rendering: only 40 cards rendered initially out of 500.
      assert.equal(await panel.locator('article').count(), 40);
      await panel.getByRole('button', { name: /Show next 40 \(460 remaining\)/ }).click();
      const afterLoadMore = await panel.locator('article').count();
      assert.equal(afterLoadMore, 80);

      // Expandable long comment c1 — expansion state and scroll/window persist across tab switches.
      const c1 = panel.locator('#comment-c1');
      assert.doesNotMatch(await c1.innerText(), /pedestrian lane markings/);
      await c1.getByRole('button', { name: 'Show more' }).click();
      assert.match(await c1.innerText(), /pedestrian lane markings/);
      await panel.evaluate(() => {
        const scroller = document.querySelector('main');
        if (scroller) scroller.scrollTop = 420;
      });
      await panel.getByRole('tab', { name: 'Overview' }).click();
      await panel.getByRole('tab', { name: /Comments/ }).click();
      assert.equal(await panel.locator('article').count(), afterLoadMore);
      assert.match(await panel.locator('#comment-c1').innerText(), /pedestrian lane markings/);
      const restoredScroll = await panel.evaluate(() => document.querySelector('main')?.scrollTop ?? 0);
      assert.ok(restoredScroll >= 350, `Expected preserved scrollTop >= 350, got ${restoredScroll}`);
      await panel.locator('#comment-c1').getByRole('button', { name: 'Show less' }).click();
      assert.doesNotMatch(await panel.locator('#comment-c1').innerText(), /pedestrian lane markings/);

      // Search comment text.
      const search = panel.getByRole('searchbox', { name: 'Search comments' });
      await search.fill('Commonwealth Avenue');
      await panel.getByText('Showing 1 of 500 comments').waitFor();
      assert.equal(await panel.locator('article').count(), 1);
      assert.match(await panel.locator('article').first().innerText(), /c250/);

      // Empty search state and reset.
      await search.fill('no-such-phrase-xyz');
      await panel.getByText('No matching comments').waitFor();
      await panel.getByRole('button', { name: 'Reset filters' }).first().click();
      await panel.getByText('Showing 500 of 500 comments').waitFor();

      // Filter by Replies and jump from a reply to its parent c1.
      await panel.getByRole('button', { name: 'Replies (100)' }).click();
      await panel.getByText('Showing 100 of 500 comments').waitFor();
      await panel.getByRole('button', { name: 'Reply to c1' }).first().click();
      await panel.getByText('Showing 500 of 500 comments').waitFor();
      assert.equal(await panel.evaluate(() => document.activeElement?.id), 'comment-c1');
      assert.equal(await hasHorizontalOverflow(), false);

      // Change post warning & Clear results.
      await panel.getByRole('button', { name: 'Change post' }).click();
      await panel.getByText(/Analyzing another post will clear/).waitFor();
      await panel.getByRole('button', { name: 'Keep results' }).click();
      await panel.getByRole('button', { name: 'Clear results' }).click();
      await panel.locator('[name=url]').waitFor();

      // 3. Replies excluded + narrow viewport (320x420) reflow check.
      await panel.setViewportSize({ width: 320, height: 420 });
      const topOnlyRun = largeSyntheticRun();
      topOnlyRun.id = 'explorer-top-only';
      topOnlyRun.options.includeReplies = false;
      topOnlyRun.result!.scope.includeReplies = false;
      topOnlyRun.result!.comments = topOnlyRun.result!.comments.slice(0, 3);
      topOnlyRun.result!.coverage = {
        collected: 3, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: 3 }, replies: { state: 'excluded', collected: 0 },
      };
      await setRun(topOnlyRun);
      await panel.getByRole('button', { name: 'Run analysis' }).waitFor();
      assert.equal(await panel.getByRole('checkbox', { name: 'Include replies in analysis' }).count(), 0);
      await panel.getByRole('tab', { name: /Comments/ }).click();
      assert.equal(await panel.getByRole('button', { name: 'Replies (Excluded)' }).isDisabled(), true);
      assert.equal(await hasHorizontalOverflow(), false);

      // 4. Empty non-failed run and failed login_required run.
      const emptyRun = largeSyntheticRun();
      emptyRun.id = 'explorer-empty';
      emptyRun.collected = 0;
      emptyRun.result!.comments = [];
      emptyRun.result!.coverage = {
        collected: 0, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 2,
        topLevel: { state: 'incomplete', collected: 0 }, replies: { state: 'excluded', collected: 0 },
      };
      await setRun(emptyRun);
      await panel.getByText('No comments were found on this post.').waitFor();
      await panel.getByRole('button', { name: 'Analyze another post' }).waitFor();
      await panel.getByRole('tab', { name: /Comments/ }).click();
      await panel.getByText('No eligible comments collected').waitFor();

      const failedRun = largeSyntheticRun();
      failedRun.id = 'explorer-failed';
      failedRun.collected = 0;
      failedRun.result = failure(null, false, 'login_required', 'Facebook required authentication.');
      await setRun(failedRun);
      await panel.getByText('Facebook sign-in required').waitFor();
      assert.equal(await panel.getByRole('tablist').count(), 0);
      assert.equal(await hasHorizontalOverflow(), false);
    } finally {
      await context.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
