import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { collectFixture, collectLive, parsePostUrl } from '../src/runner.ts';

const regularUrl = 'https://www.facebook.com/testpage/posts/101';
const photoUrl = 'https://www.facebook.com/photo/?fbid=202';
const fixture = (name: string) => readFile(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');

test('recognizes four URL families and rejects lookalike hosts and credentials', () => {
  assert.equal(parsePostUrl(regularUrl)?.surface, 'regular');
  assert.equal(parsePostUrl(photoUrl)?.surface, 'photo');
  assert.equal(parsePostUrl('https://www.facebook.com/watch/?v=303')?.surface, 'video');
  assert.equal(parsePostUrl('https://www.facebook.com/reel/404/')?.surface, 'reel');
  for (const url of ['https://facebook.com.evil.test/testpage/posts/101',
    'https://x@www.facebook.com/testpage/posts/101', 'https://www.facebook.com/testpage/']) {
    assert.equal(parsePostUrl(url), null);
  }
});

test('loads delayed records, preserves original text, and links replies by batch reference', async () => {
  const result = await collectFixture(regularUrl, await fixture('regular'), { includeReplies: true });
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.comments.map(({ text }) => text),
    ['Pakiayos po ang daan.\nSalamat 🚧', 'Agree po!', 'Pakiayos po ang daan.\nSalamat 🚧', 'New arrival.']);
  assert.equal(result.comments[1].kind, 'reply');
  assert.equal(result.comments[1].parentRef, result.comments[0].commentRef);
  assert.equal(result.coverage.topLevel.collected, 3);
  assert.equal(result.coverage.replies.collected, 1);
  assert.equal(result.coverage.duplicatesSuppressed, 1);
});

test('share links stop before browser launch even with a separately authorized direct post', async () => {
  for (const [share, authorized] of [
    ['https://www.facebook.com/share/v/SyntheticReel/', 'https://www.facebook.com/reel/404'],
    ['https://www.facebook.com/share/p/SyntheticPost/', regularUrl],
  ]) {
    const stages: string[] = [];
    const result = await collectLive(share, authorized, {}, stage => stages.push(stage), true);
    assert.deepEqual(stages, ['preflight', 'termination']);
    assert.equal(result.issues[0].code, 'invalid_target');
    assert.deepEqual(result.comments, []);
  }
});

test('photo URL canonicalization retains one photo ID and rejects ambiguous or different targets', async () => {
  const qualifiedPhoto = `${photoUrl}&set=gm.901&idorvanity=902`;
  assert.deepEqual(parsePostUrl(qualifiedPhoto), { id: '202', surface: 'photo', url: photoUrl });
  assert.equal(parsePostUrl(`${qualifiedPhoto}&fbid=203`), null);

  const stages: string[] = [];
  const result = await collectLive(qualifiedPhoto, 'https://www.facebook.com/photo/?fbid=203',
    {}, stage => stages.push(stage), true);
  assert.deepEqual(stages, ['preflight', 'termination']);
  assert.equal(result.issues[0].code, 'authorization_required');
  assert.deepEqual(result.comments, []);
});

test('legacy post routes preserve an opaque post ID and numeric owner without accepting conflicting values', async () => {
  const permalink = 'https://www.facebook.com/permalink.php?story_fbid=pfbidSynthetic778&id=101';
  assert.deepEqual(parsePostUrl(permalink + '&rdid=synthetic'), {
    id: 'pfbidSynthetic778', surface: 'regular', url: permalink,
  });
  assert.equal(parsePostUrl(permalink + '&story_fbid=pfbidOther'), null);
  assert.equal(parsePostUrl(permalink.replace('id=101', 'id=unknown')), null);
  const html = `<article role="article" aria-label="Comment by Synthetic">
    <div dir="auto">A verified record</div><a href="/example/posts/pfbidSynthetic778?comment_id=1">1h</a>
    </article>`;
  const result = await collectFixture(permalink, html, { observationMs: 200 }, 'rendered');
  assert.equal(result.postRef, permalink);
  assert.equal(result.coverage.collected, 1);
});

test('photo adapter shares result format, retains orphan replies, and reports independent coverage', async () => {
  const html = await fixture('photo');
  const tops = await collectFixture(photoUrl, html);
  assert.equal(tops.status, 'complete');
  assert.equal(tops.coverage.replies.state, 'excluded');
  assert.deepEqual(tops.comments.map(c => c.text), ['Ayusin ang ilaw 💡']);
  const all = await collectFixture(photoUrl, html, { includeReplies: true });
  assert.equal(all.status, 'partial');
  assert.equal(all.coverage.topLevel.state, 'complete');
  assert.equal(all.coverage.replies.state, 'incomplete');
  assert.deepEqual(all.comments[1], { commentRef: 'c2', text: 'Sa may gate po.', kind: 'reply', parentRef: null });
});

test('record limit is a testing budget that can be raised beyond 100', async () => {
  const articles = Array.from({ length: 105 }, (_, i) =>
    `<article data-record="${i}"><span data-body>Sample ${i}</span></article>`).join('');
  const html = `<main data-post="101"><section data-top="complete" data-replies="complete">${articles}</section></main>`;
  const limited = await collectFixture(regularUrl, html);
  assert.equal(limited.status, 'partial');
  assert.equal(limited.comments.length, 100);
  assert.ok(limited.issues.some(issue => issue.code === 'record_limit'));
  const expanded = await collectFixture(regularUrl, html, { maxRecords: 110 });
  assert.equal(expanded.status, 'complete');
  assert.equal(expanded.comments.length, 105);
});

test('distinguishes invalid, unsupported, unrecognized, denied, and verified empty', async () => {
  for (const [url, html, code] of [
    ['https://example.com', '<p>Unused</p>', 'invalid_target'],
    ['https://www.facebook.com/reel/404/', '<p>Unused</p>', 'unsupported_surface'],
    [regularUrl, '<main data-post="999"><section data-top="complete"></section></main>', 'post_mismatch'],
    [regularUrl, '<main data-post="101"><p>Not a thread</p></main>', 'unrecognized_layout'],
    [regularUrl, '<main data-access-denied></main>', 'access_denied'],
  ]) {
    const result = await collectFixture(url, html, { observationMs: 200 });
    assert.equal(result.status, 'failed');
    assert.equal(result.comments.length, 0);
    assert.equal(result.issues[0].code, code);
  }
  const empty = await collectFixture(regularUrl, '<main data-post="101"><section data-top="complete"></section></main>');
  assert.equal(empty.status, 'complete');
  assert.equal(empty.coverage.collected, 0);
  assert.equal(empty.coverage.reportedEligibleTotal, null);
});

test('reports action and observation budgets separately', async () => {
  const html = await fixture('regular');
  const capped = await collectFixture(regularUrl, html, { maxActions: 0 });
  assert.equal(capped.status, 'partial');
  assert.ok(capped.issues.some(issue => issue.code === 'action_limit'));
  const timed = await collectFixture(regularUrl, html.replace("}, 75);", "}, 60000);"), { observationMs: 650 });
  assert.equal(timed.status, 'partial');
  assert.equal(timed.coverage.topLevel.state, 'incomplete');
  assert.ok(timed.issues.some(issue => issue.code === 'observation_timeout'));
});

test('wrapper changes preserve extraction and an uncertain candidate prevents complete coverage', async () => {
  const html = `<main data-post="101" class="changed"><div><section data-top="complete">
    <div><article data-record="one"><div><div data-body>Valid text.</div></div></article></div>
    <article data-record="two" data-truncated><div data-body>Incomplete…</div></article>
    <article data-record="one"><div data-body>Conflicting observation.</div></article>
    <article data-record="wrapper"><article data-record="child"><div data-body>Nested reply.</div></article></article>
    </section></div></main>`;
  const result = await collectFixture(regularUrl, html);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.comments.map(comment => comment.text), ['Valid text.']);
  assert.equal(result.coverage.skippedCandidates, 2);
  assert.deepEqual(result.issues.map(issue => issue.code), ['ambiguous_record', 'identity_conflict']);
});

test('discard observations if an incremental action changes the target post', async () => {
  const html = `<main data-post="101"><section data-top="pending">
    <article data-record="one"><span data-body>First post only.</span></article>
    <button data-more onclick="history.pushState(null, '', '/testpage/posts/999')">Next</button>
    </section></main>`;
  const result = await collectFixture(regularUrl, html);
  assert.equal(result.status, 'failed');
  assert.equal(result.postRef, null);
  assert.equal(result.comments.length, 0);
  assert.equal(result.issues[0].code, 'post_mismatch');
});
