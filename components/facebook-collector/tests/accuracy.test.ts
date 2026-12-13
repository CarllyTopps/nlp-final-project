import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { collectFixture } from '../src/runner.ts';
import { parseLinkedTarget } from '../src/linked-target.ts';

const reel = 'https://www.facebook.com/reel/404';
function inspect(html: string, url = reel, maxActions = 10, observationMs = 1200) {
  const events: Record<string, string | boolean | number>[] = [];
  return collectFixture(url, html, { observationMs, maxActions, maxRecords: 300, includeReplies: true },
    'rendered-actions', { linkedPanel: true, progress: (_, fields) => events.push(fields) })
    .then(result => ({ result, events, actions: events.flatMap(e => e.action ? [e.action] : []) }));
}
function row(id: number, body: string, parent?: number) {
  return '<article role="article" aria-label="' + (parent ? 'Reply' : 'Comment') + ' by Synthetic">' + body +
    '<a href="/reel/404?comment_id=' + (parent ?? id) + (parent ? '&amp;reply_comment_id=' + id : '') + '">1h</a></article>';
}

test('numbered Reel load retains six text bodies and separates three media from the displayed nine', async () => {
  const html = await readFile(new URL('./fixtures/numbered-reel.html', import.meta.url), 'utf8');
  const { result, events, actions } = await inspect(html);
  assert.deepEqual(actions, ['load_comments']);
  assert.deepEqual(result.comments.map(c => c.text), ['Ayusin po.\nPlease fix the road. 🙏🏽', '🇵🇭❤️', 'Salamat!', 'Salamat!', 'More buses po.', '🚌']);
  assert.equal(result.coverage.skippedCandidates, 3);
  assert.ok(result.issues.some(i => i.code === 'unsupported_media'));
  assert.ok(!result.issues.some(i => i.code === 'ambiguous_record'));
  assert.ok(events.some(e => e.sticker === 1 && e.image === 1 && e.gif === 1));
  assert.ok(events.some(e => e.displayed === 6 && e.displayedTotal === 9));
  assert.ok(events.some(e => e.displayed === 9 && e.displayedTotal === 9));
  assert.equal(result.coverage.reportedEligibleTotal, null);
  assert.equal(result.status, 'partial');
});

test('expand only verified text, recover originals, suppress unresolved translations and remove resolved skips', async () => {
  const long = 'Pakiayos ang drainage po. '.repeat(150) + 'Flooded pa rin.';
  const html = '<main>' + row(1, '<div dir="auto">Paki…<div role="button" id="more">See more</div></div>') +
    row(2, '<div dir="auto">Please fix</div><button id="original">See original (Filipino)</button>') +
    row(3, '<div dir="auto">Malinis na!</div><button>See translation</button>') +
    row(4, '<div dir="auto">English only</div><button disabled>Show original</button>') +
    row(5, '<div dir="auto">Cut…<button disabled>See more</button></div>') +
    row(6, '<div dir="auto">First</div><div dir="auto">Second</div>') +
    '</main><script>document.querySelector("#more").onclick=function(){this.parentElement.innerText=' +
    JSON.stringify(long) + '};document.querySelector("#original").onclick=function(){this.previousElementSibling.innerText="Ayusin po";this.remove()};</script>';
  const { result, events, actions } = await inspect(html);
  assert.deepEqual(result.comments.map(c => c.text).sort(), [long, 'Ayusin po', 'Malinis na!'].sort());
  assert.ok(actions.includes('expand_text') && actions.includes('show_original'));
  assert.equal(result.coverage.skippedCandidates, 3);
  for (const code of ['translated_text', 'ambiguous_record', 'truncated_text']) assert.ok(result.issues.some(i => i.code === code));
  assert.doesNotMatch(JSON.stringify(events), /English only|Ayusin|Paki|Synthetic/);
});

test('a reused numbered button can advance again after new identities, but stops after no progress', async () => {
  const html = '<main>' + row(1, '<div dir="auto">A</div>') + '<button>View 1 more comment</button></main>' +
    '<script>let n=0;document.querySelector("button").onclick=function(){if(!n++) this.insertAdjacentHTML("beforebegin",' +
    JSON.stringify(row(2, '<div dir="auto">B</div>')) + ')}</script>';
  const { result, actions } = await inspect(html, reel, 8, 2500);
  assert.deepEqual(actions, ['load_comments', 'load_comments']);
  assert.equal(result.coverage.collected, 2);
  assert.equal(result.issues[0].code, 'collection_stalled');
  assert.ok(result.issues.some(issue => issue.code === 'more_comments_visible'));
  assert.equal(result.status, 'partial');
});

test('a disappearing translation control alone cannot confirm the original text', async () => {
  const html = '<main>' + row(1, '<div dir="auto">Auto translation</div><button onclick="this.remove()">See original</button>') +
    row(2, '<div dir="auto">Please fix</div><span>Translated by Facebook</span>') +
    row(3, '<div dir="auto">Salamat po!</div>') + '</main>';
  const { result } = await inspect(html);
  assert.deepEqual(result.comments.map(c => c.text), ['Salamat po!']);
  assert.equal(result.coverage.skippedCandidates, 2);
});

test('hidden spinners cannot block a numbered loader or cause retries on replacement without progress', async () => {
  const html = '<main><div hidden role="progressbar"></div>' + row(1, '<div dir="auto">4 of 9</div>') +
    '<span>1 of <b>5</b></span><button onclick="this.replaceWith(this.cloneNode(true))">View 4 more comments</button></main>';
  const { actions, events, result } = await inspect(html);
  assert.deepEqual(actions, ['load_comments']);
  assert.ok(events.some(e => e.displayed === 1 && e.displayedTotal === 5));
  assert.equal(result.coverage.topLevel.state, 'incomplete');
  assert.ok(events.some(e => e.reason === 'collection_stalled' && e.collected === 1));
});

test('the original rendered mode recognizes numbered comments on a verified named thread', async () => {
  const html = '<main><a href="/reel/404">Post</a><section aria-label="Comments">' +
    row(1, '<div dir="auto">A</div>') + '<button>View 1 more comment</button></section></main>' +
    '<script>document.querySelector("button").onclick=function(){this.outerHTML=' +
    JSON.stringify(row(2, '<div dir="auto">B</div>')) + '};</script>';
  const result = await collectFixture(reel, html, { observationMs: 1000 }, 'rendered-actions');
  assert.equal(result.coverage.collected, 2);
});

test('preserve numeric photo album context, rejecting duplicate or mixed album identities', () => {
  const url = 'https://www.facebook.com/photo/?fbid=123&set=a.456';
  assert.equal(parseLinkedTarget(url)?.url, url);
  assert.equal(parseLinkedTarget(url + '&set=a.123'), null);
  assert.equal(parseLinkedTarget(url + '&idorvanity=999'), null);
});

test('a covered Reel opener waits for visibility before spending an action', async () => {
  const html = '<main><video></video><button aria-expanded="false" aria-label="Comment, 9 comments">Open</button></main>' +
    '<div id="loading" style="position:fixed;inset:0"></div><script>' +
    'setTimeout(()=>document.querySelector("#loading").remove(),1100);' +
    'document.querySelector("button").onclick=function(){this.ariaExpanded="true";document.body.insertAdjacentHTML("beforeend",' +
    JSON.stringify('<aside role="complementary">' + row(1, '<div dir="auto">Hello</div>') + '<span>1 of 9</span></aside>') + ')}</script>';
  const { result, actions } = await inspect(html, reel, 5, 3000);
  assert.deepEqual(actions, ['open_comments']);
  assert.equal(result.coverage.collected, 1);
  assert.ok(result.issues.some(i => i.code === 'displayed_count_gap'));
  assert.equal(result.coverage.reportedEligibleTotal, null);
});

test('unresolved parent links stay null and are counted without guessing the nearest parent', async () => {
  const { result, events } = await inspect('<main>' + row(1, '<div dir="auto">A</div>') +
    row(2, '<div dir="auto">B</div>', 500) + '</main>');
  assert.equal(result.comments[1].parentRef, null);
  assert.ok(events.some(e => e.unlinkedReplies === 1));
});

test('a moving Reel opener can settle within the observation budget without a second click', async () => {
  const html = '<main><video></video><button aria-expanded="false" aria-label="Comment, 9 comments">Open</button></main>' +
    '<script>const button=document.querySelector("button");' +
    'button.animate([{transform:"translateX(0)"},{transform:"translateX(200px)"}],{duration:1300,fill:"forwards"});' +
    'button.onclick=function(){this.ariaExpanded="true";document.body.insertAdjacentHTML("beforeend",' +
    JSON.stringify('<aside role="complementary">' + row(1, '<div dir="auto">Hello</div>') + '</aside>') + ')}</script>';
  const { result, actions } = await inspect(html, reel, 5, 3500);
  assert.equal(result.coverage.collected, 1);
  assert.deepEqual(actions, ['open_comments']);
});

test('reject album comments from an unverified regular permalink', async () => {
  const { result } = await inspect('<aside role="complementary">' +
    row(1, '<div dir="auto">A</div>').replace('/reel/404', '/other/posts/pfbidOther') + '</aside>',
    'https://www.facebook.com/photo/?fbid=123&set=a.456');
  assert.equal(result.issues[0].code, 'post_mismatch');
  assert.equal(result.comments.length, 0);
});

test('Watch accepts only Reel comment permalinks with its exact video ID', async () => {
  const html = '<main>' + row(1, '<div dir="auto">Test</div>') + '</main>';
  const url = 'https://www.facebook.com/watch/?ref=saved&v=404';
  const { result } = await inspect(html, url);
  assert.equal(result.surface, 'video');
  assert.equal(result.coverage.collected, 1);
  assert.equal((await inspect(html.replace('/reel/404', '/reel/4045'), url)).result.status, 'failed');
});

test('a media button with an avatar or sticker is not a missing text body or reaction', async () => {
  const html = '<main>' + row(1, '<div role="button" aria-label="Avatar"><img width="120" alt="Animated avatar"></div>') +
    row(2, '<div role="button"><img width="80" alt="Animated sticker"></div>') +
    row(3, '<div role="button"><img width="16" alt="Like"></div>') + '</main>';
  const { events, result } = await inspect(html);
  assert.ok(events.some(e => e.sticker === 2 && e.ambiguous === 1));
  assert.equal(result.coverage.skippedCandidates, 3);
  assert.equal(result.comments.length, 0);
});

test('standalone video URL collects 200 seeded records across batches, including duplicates and parent links', async () => {
  const video = (id: number, parent?: number) => row(id, '<div dir="auto">Same text</div>', parent)
    .replace('/reel/404?', '/watch/?v=303&amp;');
  const first = Array.from({ length: 100 }, (_, i) => video(i + 1)).join('');
  const second = Array.from({ length: 100 }, (_, i) => video(i + 101, i + 1)).join('');
  const html = '<main><button>View 100 more comments</button>' + first + '</main><script>' +
    'document.querySelector("button").onclick=function(){this.outerHTML=' + JSON.stringify(second + video(1)) + '};</script>';
  const { result } = await inspect(html, 'https://www.facebook.com/watch/?v=303', 2, 2200);
  assert.equal(result.coverage.collected, 200);
  assert.equal(result.coverage.duplicatesSuppressed, 1);
  assert.equal(result.coverage.topLevel.collected, 100);
  assert.equal(result.coverage.replies.collected, 100);
  for (const [index, reply] of result.comments.slice(100).entries()) {
    assert.equal(reply.parentRef, 'c' + (index + 1));
    assert.equal(reply.text, 'Same text');
  }
});
