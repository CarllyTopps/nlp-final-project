import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offlineDefaults, parsePostUrl } from '../../facebook-collector/src/contracts.ts';
import { CommentBatch, failure } from '../../facebook-collector/src/result.ts';
import { validBatch, validOptions, type Run } from '../app/protocol.ts';
import { cleanShare, shareDestination } from '../../facebook-collector/src/linked-target.ts';

const target = parsePostUrl('https://www.facebook.com/reel/404')!;

test('share verification strips only recognized decoration and accepts one scoped destination', () => {
  const origin = 'https://www.facebook.com';
  const share = origin + '/share/v/Example42/';
  assert.equal(cleanShare(share + '?mibextid=ABC_123'), share);
  assert.equal(cleanShare('https://facebook.com/share/p/Example42/'), origin + '/share/p/Example42/');
  assert.equal(cleanShare('https://www.facebook.com/share/r/ReelShare9/'), origin + '/share/r/ReelShare9/');
  for (const input of [share + '#next', share + '?next=/posts/1', share + '?mibextid=x&mibextid=y',
    share.replace('www.', 'evil.'), share.replace('www.', 'admin@www.'), share + 'more']) {
    assert.equal(cleanShare(input), null);
  }
  assert.deepEqual(shareDestination(302, target.url + '?rdid=sample'), { target });
  for (const next of [share, origin + '/login/', origin + '/checkpoint/', 'https://other.invalid/reel/404',
    target.url + '?comment_id=10', target.url + '?next=other', 'https://admin@www.facebook.com/reel/404']) {
    assert.ok('issue' in shareDestination(302, next));
  }
  for (const status of [200, 401, 403, 429, 500]) assert.ok('issue' in shareDestination(status, target.url));
});
const run: Run = {
  target, options: { ...offlineDefaults, includeReplies: true }, foreground: true, id: 'fixture',
  tabId: 5, stage: 'collecting', started: 0, deadline: 15000, actions: 0, collected: 0, firstMs: null,
};

test('validate extension limits and reject unrecognized fields', () => {
  assert.ok(validOptions({ ...offlineDefaults, maxActions: 0 }));
  for (const override of [{ observationMs: 0 }, { maxActions: 0.5 }, { maxRecords: -1 }, { maxRecords: 99999 },
    { includeReplies: 'yes' }, { extra: 'unexpected' }]) {
    assert.equal(validOptions(Object.assign({}, offlineDefaults, override)), false);
  }
});

test('only accept reconciled v1 records for the approved run and scope', () => {
  const batch = new CommentBatch(10, true);
  batch.observe({
    records: [
      { sourceId: 'one', text: 'Ayusin po.', kind: 'top_level', parentId: null },
      { sourceId: 'two', text: 'Saan?', kind: 'reply', parentId: 'one' },
    ],
    top: 'unknown', replies: 'unknown', skipped: { top_level: 0, reply: 0 },
  });
  const result = batch.finish(target);
  assert.ok(validBatch(result, run));
  assert.ok(validBatch(failure(null, true, 'login_required', 'Sign in'), run));
  assert.equal(validBatch(result, { ...run, options: offlineDefaults }), false);
  for (const override of [
    { postRef: target.url + '9' }, { status: 'complete' }, { status: 'failed' }, { schemaVersion: 2 },
    { comments: [result.comments[0], { ...result.comments[1], parentRef: 'missing' }] },
    { comments: [result.comments[0], { ...result.comments[1], commentRef: 'c1' }] },
    { comments: [result.comments[0], { ...result.comments[1], author: 'Unexpected' }] },
    { coverage: { ...result.coverage, collected: 1 } }, { coverage: { ...result.coverage, reportedEligibleTotal: 2 } },
    { issues: [{ code: 'access_denied', message: 'Denied' }] },
  ]) {
    assert.equal(validBatch(Object.assign({}, result, override), run), false);
  }
});
