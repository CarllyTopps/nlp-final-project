import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePostUrl } from '../../facebook-collector/src/contracts.ts';
import type { CommentRecord } from '../../facebook-collector/src/contracts.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import type { Run } from '../app/protocol.ts';
import {
  collectionTab,
  filterIndexedComments,
  formatDuration,
  indexComments,
  needsExpansion,
  shortPostLabel,
  summarizeOutcome,
  truncateComment,
} from '../app/view-model.ts';

const target = parsePostUrl('https://www.facebook.com/agency/posts/101')!;

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    target,
    options: { includeReplies: true, observationMs: 300_000, maxActions: 500, maxRecords: 2000 },
    foreground: false,
    automatic: true,
    tabId: 10,
    stage: 'finished',
    started: 1000,
    deadline: 301_000,
    firstMs: 3500,
    elapsedMs: 14_460,
    collected: 2,
    actions: 4,
    result: {
      schemaVersion: 1,
      postRef: target.url,
      surface: target.surface,
      scope: { includeReplies: true },
      status: 'partial',
      comments: [
        { commentRef: 'c1', parentRef: null, kind: 'top_level', text: 'Pakiayos po ang drainage.' },
        { commentRef: 'c2', parentRef: 'c1', kind: 'reply', text: 'Same issue near the market.' },
      ],
      coverage: {
        collected: 2,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 1,
        skippedCandidates: 3,
        topLevel: { state: 'incomplete', collected: 1 },
        replies: { state: 'unknown', collected: 1 },
      },
      issues: [
        { code: 'collection_stalled', message: 'Stopped after no new comments appeared.' },
        { code: 'unsupported_media', message: 'Media-only candidates were excluded.' },
      ],
    },
    ...overrides,
  };
}

test('opening guidance and diagnostics identify the tab used for collection', () => {
  for (const [flags, mode, opening] of [
    [{ inPlace: true, foreground: false }, 'Existing post tab', /existing tab/],
    [{ inPlace: true, foreground: true }, 'Existing post tab', /existing tab/],
    [{ inPlace: false, foreground: true }, 'Foreground tab', /new foreground tab/],
    [{ foreground: false }, 'Background tab', /new background tab/],
  ] as const) {
    const run = makeRun(flags);
    assert.match(collectionTab(run).opening, opening);
    assert.equal(summarizeOutcome(run).diagnostics.find(row => row.label === 'Collection mode')?.value,
      `${mode} · Automatic limits`);
  }
});

test('interruption guidance also applies to a reused post tab', () => {
  for (const code of ['tab_closed', 'tab_interrupted'] as const) {
    const outcome = summarizeOutcome(makeRun({ inPlace: true, result: failure(null, false, code, 'Interrupted.') }));
    assert.doesNotMatch(`${outcome.headline} ${outcome.guidance}`, /temporary|background/i);
    assert.match(outcome.guidance ?? '', /Reopen the post/);
  }
});

test('indexes 500 comments, counts linked and unlinked replies, and filters by text, ref, and kind', () => {
  const comments: CommentRecord[] = [];
  for (let i = 1; i <= 400; i++) {
    comments.push({
      commentRef: `c${i}`,
      parentRef: null,
      kind: 'top_level',
      text: i === 42 ? 'Pakiayos po ang streetlight sa Barangay 4' : `Top comment ${i}`,
    });
  }
  for (let i = 1; i <= 99; i++) {
    comments.push({
      commentRef: `c${400 + i}`,
      parentRef: 'c1',
      kind: 'reply',
      text: `Reply ${i} supporting drainage repair`,
    });
  }
  comments.push({
    commentRef: 'c500',
    parentRef: null,
    kind: 'reply',
    text: 'Orphan reply without parent in batch',
  });

  const idx = indexComments(comments);
  assert.equal(idx.items.length, 500);
  assert.equal(idx.replyCounts.get('c1'), 99);
  assert.equal(idx.unlinkedReplies, 1);

  assert.equal(filterIndexedComments(idx, '', 'all').length, 500);
  assert.equal(filterIndexedComments(idx, '', 'top_level').length, 400);
  assert.equal(filterIndexedComments(idx, '', 'reply').length, 100);
  assert.deepEqual(
    filterIndexedComments(idx, 'STREETLIGHT', 'all').map(x => x.comment.commentRef),
    ['c42'],
  );
  assert.deepEqual(
    filterIndexedComments(idx, 'c42', 'top_level').map(x => x.comment.commentRef),
    ['c42'],
  );
  assert.equal(filterIndexedComments(idx, 'drainage', 'top_level').length, 0);
  assert.equal(filterIndexedComments(idx, 'drainage', 'reply').length, 99);
  assert.equal(filterIndexedComments(idx, 'nonexistent-term', 'all').length, 0);
});

test('handles long comments and surrogate-pair emoji cleanly during preview truncation', () => {
  assert.equal(needsExpansion('Short comment 🙏🏽'), false);
  assert.equal(needsExpansion('Line 1\nLine 2\nLine 3\nLine 4\nLine 5'), true);
  const longEmoji = 'Pakiayos po '.repeat(22) + '🙏🏽🚌🇵🇭';
  assert.equal(needsExpansion(longEmoji), true);
  const preview = truncateComment(longEmoji);
  assert.ok(preview.endsWith('…'));
  assert.ok(Array.from(preview).length <= 222);
  // Ensure no unpaired surrogate code units were created.
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(preview), false);
});

test('summarizes partial, complete, empty, cancelled, and failed outcomes accurately', () => {
  const partial = summarizeOutcome(makeRun({ resolutionMs: 250 }));
  assert.equal(partial.tone, 'partial');
  assert.equal(partial.badge, 'Partial');
  assert.equal(partial.caveats.length, 1);
  assert.ok(partial.diagnostics.some(d => d.label === 'Share resolved' && d.value === '0.25 s'));

  const cancelledPartial = summarizeOutcome(makeRun({
    result: {
      ...makeRun().result!,
      issues: [{ code: 'cancelled', message: 'Cancelled by operator.' }],
    },
  }));
  assert.equal(cancelledPartial.tone, 'cancelled');
  assert.match(cancelledPartial.headline, /partial batch saved/i);

  const empty = summarizeOutcome(makeRun({
    collected: 0,
    result: {
      ...makeRun().result!,
      status: 'partial',
      comments: [],
      coverage: {
        collected: 0,
        reportedEligibleTotal: null,
        duplicatesSuppressed: 0,
        skippedCandidates: 2,
        topLevel: { state: 'incomplete', collected: 0 },
        replies: { state: 'excluded', collected: 0 },
      },
    },
  }));
  assert.equal(empty.tone, 'empty');
  assert.equal(empty.badge, 'Empty');

  const complete = summarizeOutcome(makeRun({
    result: { ...makeRun().result!, status: 'complete', issues: [] },
  }));
  assert.equal(complete.tone, 'complete');
  assert.equal(complete.badge, 'Complete');

  const loginFail = summarizeOutcome(makeRun({
    collected: 0,
    result: failure(null, false, 'login_required', 'Facebook required authentication.'),
  }));
  assert.equal(loginFail.tone, 'failed');
  assert.match(loginFail.headline, /sign-in required/i);
  assert.ok(loginFail.guidance);

  const cancelledFail = summarizeOutcome(makeRun({
    collected: 0,
    result: failure(null, false, 'cancelled', 'Cancelled before batch.'),
  }));
  assert.equal(cancelledFail.tone, 'cancelled');
  assert.equal(cancelledFail.badge, 'Cancelled');
});

test('formats durations and short post labels compactly', () => {
  assert.equal(formatDuration(14_460), '14.5 s');
  assert.equal(formatDuration(303_680), '5m 04s');
  assert.equal(shortPostLabel('https://www.facebook.com/agency/posts/101'), 'facebook.com/agency/posts/101');
});
