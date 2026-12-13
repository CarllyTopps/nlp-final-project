import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offlineDefaults, parsePostUrl } from '../../facebook-collector/src/contracts.ts';
import { CommentBatch, failure } from '../../facebook-collector/src/result.ts';
import { validBatch, validOptions, type Run } from '../app/protocol.ts';

const target = parsePostUrl('https://www.facebook.com/reel/404')!;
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
