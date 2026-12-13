import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectFixture, collectLive } from '../src/runner.ts';
import { parseLinkedTarget, resolveLinkedTarget } from '../src/linked-target.ts';

const origin = 'https://www.facebook.com';
const share = origin + '/share/v/Test123/';
const group = origin + '/groups/example/permalink/901/';
const reel = origin + '/reel/404';
const photo = origin + '/photo/?fbid=202&set=gm.901&idorvanity=902';
const record = (id: number, post = '901', parent?: number) =>
  '<article role="article" aria-label="' + (parent ? 'Reply' : 'Comment') + ' by Sample">' +
  '<div dir="auto">Test ' + id + '</div><a href="/groups/example/posts/' + post + '/?comment_id=' +
  (parent ?? id) + (parent ? '&amp;reply_comment_id=' + id : '') + '">1h</a></article>';

function run(url: string, html: string, includeReplies = true, actions: string[] = []) {
  return collectFixture(url, html, { observationMs: 950, includeReplies }, 'rendered-actions', {
    linkedPanel: true, progress: (_, event) => { if (typeof event.action === 'string') actions.push(event.action); },
  });
}

test('share resolution requires exact opt-in and accepts one same-origin document redirect without credentials', async () => {
  let calls = 0;
  const redirect = (dest: string, status = 302): typeof fetch => async (input, init) => {
    calls++;
    assert.equal(String(input), share);
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.credentials, 'omit');
    return new Response(null, { status, headers: { location: dest } });
  };
  for (const input of [share, share + '?next=bad', share.replace('www.', 'evil.'), share + '#extra']) {
    assert.ok('issue' in await resolveLinkedTarget(input, input === share ? group : input, undefined, redirect(group)));
  }
  assert.equal(calls, 0);
  for (const dest of ['https://example.org/posts/1', share, origin + '/login/', group + '?comment_id=1',
    origin + '/groups/example/', 'https://user@www.facebook.com/example/posts/1']) {
    const result = await resolveLinkedTarget(share, share, undefined, redirect(dest));
    assert.ok('issue' in result);
  }
  assert.deepEqual(await resolveLinkedTarget(share, share, undefined, redirect(group + '?rdid=dummy')),
    { target: { id: '901', url: group, surface: 'regular' } });
  const reelShare = origin + '/share/r/Reel123/';
  assert.deepEqual(await resolveLinkedTarget(reelShare, reelShare, undefined, async () =>
    new Response(null, { status: 302, headers: { location: reel } })),
    { target: { id: '404', url: reel, surface: 'reel' } });
  const limited = await resolveLinkedTarget(share, share, undefined, redirect(group, 429));
  assert.ok('issue' in limited && limited.issue.code === 'rate_limited');
  const unauthorized = await collectLive(share, group, {}, undefined, false, { linkedPanel: true });
  assert.equal(unauthorized.issues[0].code, 'authorization_required');
});

test('group aliases retain the owner and group photo context cannot be silently dropped', () => {
  assert.equal(parseLinkedTarget(group.replace('permalink', 'posts'))?.url, group);
  assert.notEqual(parseLinkedTarget(group.replace('example', 'other'))?.url, group);
  assert.equal(parseLinkedTarget(photo)?.url, photo);
  for (const bad of [photo + '&set=gm.902', photo + '&fbid=203', photo.replace('gm.901', 'album'),
    photo.replace('&idorvanity=902', ''), group + 'other']) assert.equal(parseLinkedTarget(bad), null);
});

test('group share destination supports bounded loading, deduplication and opt-in reply expansion', async () => {
  const html = '<div role="dialog">' + record(1) + '<button id="more">View more comments</button>' +
    '<button id="reply">View 1 reply</button></div><script>' +
    'document.querySelector("#more").onclick=function(){this.outerHTML=' + JSON.stringify(record(1) + record(2)) + '};' +
    'document.querySelector("#reply").onclick=function(){this.outerHTML=' + JSON.stringify(record(3, '901', 1)) + '};</script>';
  for (const replies of [true, false]) {
    const actions: string[] = [];
    const result = await run(group, html, replies, actions);
    assert.equal(result.status, 'partial');
    assert.equal(result.coverage.duplicatesSuppressed, 1);
    assert.equal(result.coverage.collected, replies ? 3 : 2);
    assert.deepEqual(actions, replies ? ['load_comments', 'load_replies'] : ['load_comments']);
    if (replies) assert.equal(result.comments[2].parentRef, 'c1');
  }
});

test('only a matching photo context binds a group thread, with no out-of-panel clicks or feed scrolling', async () => {
  const html = '<button onclick="history.pushState({},0,\'/wrong\')">View more comments</button>' +
    '<aside role="complementary"><div style="height:60px;overflow-y:auto" id="pane">' + record(1) +
    '<div style="height:120px"></div></div></aside><script>' +
    'document.querySelector("#pane").onscroll=function(){this.onscroll=null;this.insertAdjacentHTML("beforeend",' +
    JSON.stringify(record(2)) + ')};</script>';
  const actions: string[] = [];
  const result = await run(photo, html, false, actions);
  assert.equal(result.coverage.collected, 2);
  assert.ok(actions.length && actions.every(a => a === 'scroll_comments'));
  assert.equal((await run(photo.replace('901', '903'), html)).status, 'failed');
});

test('a Reel requires a new Comments panel, the same player and an expanded verified opener', async () => {
  const html = '<main><video></video><button aria-label="Comment, 6 comments" aria-expanded="false">Open</button></main>' +
    '<script>document.querySelector("button").onclick=function(){this.ariaExpanded="true";' +
    'document.body.insertAdjacentHTML("beforeend",' + JSON.stringify('<aside role="complementary"><h2>Comments</h2>' +
      record(1) + '</aside>') + ')}</script>';
  const actions: string[] = [];
  const result = await run(reel, html, false, actions);
  assert.deepEqual(actions, ['open_comments']);
  assert.equal(result.coverage.collected, 1);
  for (const bad of [html.replace('ariaExpanded="true"', 'ariaExpanded="false"'),
    html.replace('this.ariaExpanded', 'document.querySelector("video").remove();this.ariaExpanded'),
    html.replace('>Comments<', '>Unrelated<')]) assert.equal((await run(reel, bad)).status, 'failed');
});

test('discard accepted data after a changed group or an access gate', async () => {
  for (const [addition, reason] of [[record(2, '902'), 'post_mismatch'],
    [record(2).replace('/example/', '/other/'), 'post_mismatch'],
    ['<div role="dialog" aria-label="Log in to Facebook"><input type="password"></div>', 'login_required']]) {
    const html = '<div role="dialog">' + record(1) + '<button>Load more comments</button></div>' +
      '<script>document.querySelector("button").onclick=function(){this.outerHTML=' + JSON.stringify(addition) + '}</script>';
    const result = await run(group, html);
    assert.equal(result.issues[0].code, reason);
    assert.equal(result.coverage.collected, 0);
  }
});

test('a covered button cannot consume the action budget and a direct video stays scoped to its own thread', async () => {
  const url = origin + '/watch/?v=303';
  const html = '<main>' + record(1).replace('/groups/example/posts/901/?', '/watch/?v=303&amp;') +
    '<button onclick="history.pushState({},0,\'/wrong\')">View more comments</button>' +
    '<div style="position:fixed;inset:0;background:white"></div></main>';
  const actions: string[] = [];
  const result = await run(url, html, false, actions);
  assert.equal(result.coverage.collected, 1);
  assert.deepEqual(actions, []);
  assert.equal((await run(url, html.replace('v=303', 'v=304'))).issues[0].code, 'post_mismatch');
});

test('a linked panel navigating away on load loses its partial batch', async () => {
  const result = await run(group, '<div role="dialog">' + record(1) +
    '<button onclick="history.pushState({},0,\'/groups/other/posts/901/\')">View more comments</button></div>');
  assert.equal(result.issues[0].code, 'post_mismatch');
  assert.equal(result.coverage.collected, 0);
});
