import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectFixture, collectLive } from '../src/runner.ts';

const target = 'https://www.facebook.com/example/posts/101';

test('live mode rejects a different approved URL before contacting the browser', async () => {
  const result = await collectLive(target, 'https://www.facebook.com/example/posts/102');
  assert.equal(result.status, 'failed');
  assert.equal(result.issues[0].code, 'authorization_required');
});

test('rendered DOM adapter isolates post identity, preserves text, and distinguishes replies', async () => {
  const html = `<main>
    <p>Post caption</p>
    <article role="article" aria-label="Comment by Alex">
      <a href="/alex"><div dir="auto">Alex</div></a>
      <div dir="auto">Pakiayos po.<br>Salamat 🚧</div>
      <a href="/example/posts/101?comment_id=7">1h</a>
      <article role="article" aria-label="Comment by Jamie">
        <div dir="auto">Agree po.</div>
        <a href="/example/posts/101?comment_id=7&amp;reply_comment_id=8">30m</a>
      </article>
    </article>
    <article role="article" aria-label="Comment by Another account">
      <div dir="auto">Unrelated post.</div>
      <a href="/example/posts/999?comment_id=9">1h</a>
    </article>
    <article role="article" aria-label="Comment by Ambiguous">
      <div dir="auto">First text</div><div dir="auto">Second text</div>
      <a href="/example/posts/101?comment_id=10">1h</a>
    </article>
  </main>`;
  const result = await collectFixture(target, html, { includeReplies: true, observationMs: 350 }, 'rendered');
  assert.equal(result.status, 'partial');
  assert.equal(result.coverage.reportedEligibleTotal, null);
  assert.equal(result.coverage.skippedCandidates, 1);
  assert.deepEqual(result.comments.map(c => [c.text, c.kind, c.parentRef]), [
    ['Pakiayos po.\nSalamat 🚧', 'top_level', null],
    ['Agree po.', 'reply', 'c1'],
  ]);
  const tops = await collectFixture(target, html, { observationMs: 350 }, 'rendered');
  assert.equal(tops.coverage.replies.state, 'excluded');
  assert.deepEqual(tops.comments.map(c => c.text), ['Pakiayos po.\nSalamat 🚧']);
});

test('candidate rendered adapter handles photo, video and Reel permalink forms offline', async () => {
  for (const [post, permalink] of [
    ['https://www.facebook.com/photo/?fbid=202', '/photo.php?fbid=202&amp;comment_id=1'],
    ['https://www.facebook.com/watch/?v=303', '/watch/?v=303&amp;comment_id=1'],
    ['https://www.facebook.com/reel/404/', '/reel/404/?comment_id=1'],
  ]) {
    const html = `<div role="dialog"><div role="article" aria-label="Comment by Alex">
      <div dir="auto">Test comment.</div><a href="${permalink}">2h</a>
      </div></div>`;
    const result = await collectFixture(post, html, { observationMs: 250 }, 'rendered');
    assert.equal(result.status, 'partial', post);
    assert.deepEqual(result.comments.map(c => c.text), ['Test comment.'], post);
  }
});

test('a login dialog, unverified post, or hidden collapsed body cannot produce usable live-style comments', async () => {
  for (const [html, code] of [
    ['<div role="dialog" aria-label="Log in to Facebook"><form><input type="password"></form></div>', 'login_required'],
    ['<div role="article" aria-label="Comment by Alex"><div dir="auto">Other</div><a href="/example/posts/999?comment_id=1">1h</a></div>', 'unrecognized_layout'],
  ]) {
    const result = await collectFixture(target, html, { observationMs: 200 }, 'rendered');
    assert.equal(result.status, 'failed');
    assert.equal(result.issues[0].code, code);
  }
  const collapsed = await collectFixture(target, `<div role="article" aria-label="Comment by Alex">
    <div dir="auto">Partial <button aria-expanded="false">See more</button></div>
    <a href="/example/posts/101?comment_id=1">1h</a></div>`, { observationMs: 250 }, 'rendered');
  assert.equal(collapsed.status, 'partial');
  assert.equal(collapsed.comments.length, 0);
  assert.equal(collapsed.coverage.skippedCandidates, 1);
});

test('a nonmodal header login form does not block a verified photo thread', async () => {
  const result = await collectFixture('https://www.facebook.com/photo/?fbid=202', `<main>
    <header role="banner"><form action="/login"><input type="password"></form></header>
    <div role="dialog"><article role="article" aria-label="Comment by Alex">
      <div dir="auto">Visible comment.</div><a href="/photo/?fbid=202&amp;comment_id=1">1h</a>
    </article></div>
  </main>`, { observationMs: 200 }, 'rendered');
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.comments.map(comment => comment.text), ['Visible comment.']);
});

test('ambiguous password fields and explicit blocking notices stop even with comments present', async () => {
  for (const [gate, code] of [
    ['<div role="dialog"><input type="password"></div>', 'possible_false_positive'],
    ['<div role="alertdialog"><h2>This content isn’t available right now</h2></div>', 'access_denied'],
    ['<div role="alert">Too many requests</div>', 'rate_limited'],
  ]) {
    const result = await collectFixture(target, `${gate}<article role="article" aria-label="Comment by Alex">
      <div dir="auto">Comment behind gate.</div><a href="/example/posts/101?comment_id=1">1h</a>
    </article>`, { observationMs: 200 }, 'rendered');
    assert.equal(result.status, 'failed');
    assert.equal(result.issues[0].code, code);
    assert.deepEqual(result.comments, []);
  }
});

test('a login prompt appearing during observation discards previously observed records', async () => {
  const result = await collectFixture(target, `<article role="article" aria-label="Comment by Alex">
    <div dir="auto">A comment observed before the prompt.</div><a href="/example/posts/101?comment_id=1">1h</a>
  </article>
  <div role="dialog" aria-label="Log in to Facebook" hidden><input type="password"></div>
  <script>setTimeout(() => document.querySelector('[role="dialog"]').hidden = false, 120)</script>`,
  { observationMs: 700 }, 'rendered');
  assert.equal(result.status, 'failed');
  assert.equal(result.issues[0].code, 'login_required');
  assert.deepEqual(result.comments, []);
});

test('rendered DOM polling collects later comments once and ignores a malformed link', async () => {
  const html = `<main>
    <article role="article" aria-label="Comment by Alex">
      <div dir="auto">Same text</div><a href="/example/posts/101?comment_id=1">1h</a>
      <a href="http://[">Malformed link</a>
    </article>
    <script>
      setTimeout(() => {
        const clone = document.querySelector('article').cloneNode(true);
        clone.querySelector('a').href = '/example/posts/101?comment_id=2';
        document.querySelector('main').append(clone);
      }, 100);
    </script>
  </main>`;
  const result = await collectFixture(target, html, { observationMs: 500 }, 'rendered');
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.comments.map(c => [c.commentRef, c.text]), [['c1', 'Same text'], ['c2', 'Same text']]);
  assert.equal(result.issues.some(issue => issue.code === 'observation_timeout'), true);
});
