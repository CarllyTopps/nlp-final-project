import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offlineDefaults, parsePostUrl } from '../src/contracts.ts';
import { collectFromProvider } from '../src/provider.ts';
import type { ProviderObservation } from '../src/provider.ts';

const target = parsePostUrl('https://www.facebook.com/reel/404')!;
const timing = { pollMs: 1, actionSettleMs: 0 };

function page(ids: string[], top: 'incomplete' | 'complete'): Extract<ProviderObservation, { state: 'recognized' }> {
  return {
    state: 'recognized',
    postRef: target.url,
    batch: {
      records: ids.map(sourceId => ({ sourceId, parentId: null, kind: 'top_level', text: `Comment ${sourceId}` })),
      skipped: { top_level: 0, reply: 0 },
      top,
      replies: 'excluded',
    },
  };
}

test('independent provider batches share normalized output and must verify completeness', async () => {
  const pages = [page(['1'], 'incomplete'), page(['1', '2'], 'complete')];
  const result = await collectFromProvider({
    checkTarget: () => undefined,
    observe: async () => pages.shift()!,
  }, target, offlineDefaults, timing);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.comments.map(record => record.text), ['Comment 1', 'Comment 2']);
});

test('a mismatched provider thread or access failure discards previously observed comments', async () => {
  for (const [last, issue] of [
    [{ ...page(['2'], 'complete'), postRef: 'https://www.facebook.com/reel/999' }, 'post_mismatch'],
    [{ state: 'failed', issue: { code: 'access_denied', message: 'Fixture access denied' } }, 'access_denied'],
  ] as const) {
    const pages: ProviderObservation[] = [page(['1'], 'incomplete'), last];
    const result = await collectFromProvider({
      checkTarget: () => undefined,
      observe: async () => pages.shift()!,
    }, target, offlineDefaults, timing);
    assert.equal(result.status, 'failed');
    assert.equal(result.issues[0].code, issue);
    assert.deepEqual(result.comments, []);
  }
});
