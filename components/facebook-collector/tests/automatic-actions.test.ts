import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { collectFixture } from '../src/runner.ts';
import type { CollectionRun } from '../src/runner.ts';

const post = 'https://www.facebook.com/reel/404';
const record = (id: number, text: string, parent?: number) => `<article role="article" aria-label="${parent ? 'Reply' : 'Comment'} by Synthetic">
  <div dir="auto">${text}</div><a href="/reel/404?comment_id=${parent ?? id}${parent ? `&amp;reply_comment_id=${id}` : ''}">1h</a>
</article>`;
const gate = '<div role="dialog" aria-label="Log in to Facebook"><input type="password"></div>';

test('the CLI collects two batches from a closed synthetic Reel using only the fixture URL', async () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/reel-on-demand.html', import.meta.url));
  const { stdout, stderr } = await promisify(execFile)(process.execPath,
    [cli, post, '--fixture', fixture, '--rendered-fixture', '--observation-ms', '1600', '--progress']);
  const result = JSON.parse(stdout);
  assert.deepEqual(result.comments.map((item: { text: string }) => item.text), ['First', 'Next batch']);
  assert.equal(result.coverage.duplicatesSuppressed, 1);
  assert.equal(result.status, 'partial');
  const actions = stderr.split(/\r?\n/).flatMap(line => {
    const fields = line.includes(' {') ? JSON.parse(line.slice(line.indexOf(' {') + 1)) : {};
    return fields.phase === 'action' ? [fields.action] : [];
  });
  assert.deepEqual(actions, ['open_comments', 'load_comments']);
});

function fixture(afterLoad: string) {
  return `<main>
    <a href="/reel/404">Permalink</a>
    <button aria-label="Comments" aria-controls="thread" aria-expanded="false">Open</button>
    <section id="thread" aria-label="Comments" hidden>
      ${record(1, 'First')}
      <button id="load">View more comments</button>
      <button id="replies">View 1 reply</button>
    </section>
  </main>
  <script>
    const thread = document.querySelector('#thread');
    const open = document.querySelector('[aria-controls]');
    open.onclick = () => { thread.hidden = false; open.setAttribute('aria-expanded', 'true'); };
    const load = document.querySelector('#load');
    load.onclick = () => { load.remove(); ${afterLoad} };
    const replies = document.querySelector('#replies');
    replies.onclick = () => { replies.remove(); thread.insertAdjacentHTML('beforeend', ${JSON.stringify(record(3, 'A reply', 1))}); };
  </script>`;
}

function inspect(html: string, includeReplies = false, maxActions = 5, run?: CollectionRun) {
  return collectFixture(post, html, { observationMs: 850, maxActions, includeReplies }, 'rendered-actions', run);
}

test('opens the Reel thread, accumulates incremental records, and enables replies only by request', async () => {
  const html = fixture(`thread.insertAdjacentHTML('beforeend', ${JSON.stringify(record(1, 'First') + record(2, 'Second'))});`);
  for (const includeReplies of [false, true]) {
    const actions: string[] = [];
    const counts: number[] = [];
    // This verifies the action sequence, not the observation deadline.
    const result = await collectFixture(post, html, { observationMs: 6000, includeReplies }, 'rendered-actions', {
      progress: (_, fields) => {
        if (typeof fields.action === 'string') actions.push(fields.action);
        if (typeof fields.collected === 'number') counts.push(fields.collected);
      },
    });
    assert.deepEqual(actions, includeReplies ? ['open_comments', 'load_comments', 'load_replies'] : ['open_comments', 'load_comments']);
    assert.ok(counts.includes(1));
    assert.deepEqual(result.comments.map(record => record.text), includeReplies ? ['First', 'Second', 'A reply'] : ['First', 'Second']);
    assert.equal(result.coverage.duplicatesSuppressed, 1);
    assert.equal(result.coverage.reportedEligibleTotal, null);
    assert.equal(result.status, 'partial');
    if (includeReplies) assert.equal(result.comments.at(-1)?.parentRef, 'c1');
  }
});

test('action limit and cancellation preserve trusted partial records', async () => {
  const html = fixture('').replace('thread.hidden = false;', 'setTimeout(() => { thread.hidden = false; }, 180);');
  const limited = await inspect(html, false, 1);
  assert.equal(limited.issues[0].code, 'action_limit');
  assert.deepEqual(limited.comments.map(record => record.text), ['First']);
  const controller = new AbortController();
  const actions: string[] = [];
  const result = await inspect(html, false, 5, { signal: controller.signal, progress: (_, fields) => {
    if (typeof fields.action === 'string') actions.push(fields.action);
    if (fields.collected === 1) controller.abort();
  } });
  assert.deepEqual(actions, ['open_comments']);
  assert.equal(result.issues[0].code, 'cancelled');
  assert.equal(result.status, 'partial');
  assert.equal(result.coverage.collected, 1);
});

test('loads an open Reel panel without a post link only when the panel verifies its Reel', async () => {
  const loaded = record(2, 'Second');
  const html = fixture(`thread.insertAdjacentHTML('beforeend', ${JSON.stringify(loaded)});`)
    .replace('<a href="/reel/404">Permalink</a>', '')
    .replace('aria-label="Comments" hidden', 'aria-label="Comments"');
  for (const [document, expected] of [
    [html, ['First', 'Second']],
    [html.replace(record(1, 'First'), record(1, 'First') + record(4, 'Foreign').replace('/reel/404', '/reel/999')), ['First']],
    [html.replace('<main>', '<main><a href="/reel/999">Foreign post</a>'), ['First']],
  ] as const) {
    const actions: string[] = [];
    const result = await inspect(document, false, 5, { progress: (_, fields) => {
      if (typeof fields.action === 'string') actions.push(fields.action);
    } });
    assert.deepEqual(result.comments.map(item => item.text), expected);
    assert.deepEqual(actions, expected.length === 2 ? ['load_comments'] : []);
  }
});

test('opens a Reel comments dialog from a scoped icon button with an accessible name', async () => {
  const html = `<main>
    <a href="/reel/404">Permalink</a>
    <span id="comment-label" hidden>Comment</span>
    <button id="opener" type="button" aria-labelledby="comment-label" aria-haspopup="dialog">14</button>
  </main>
  <script>
    document.querySelector('#opener').onclick = () => {
      document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(
        `<section role="dialog" aria-label="Comments">${record(1, 'First')}</section>`
      )});
    };
  </script>`;
  for (const [document, expected] of [
    [html, ['First']],
    [html.replace('aria-labelledby="comment-label"', 'title="Comment"').replace('>14</button>', '></button>'), ['First']],
    [html.replace('aria-haspopup="dialog"', ''), []],
    [html.replace('href="/reel/404"', 'href="/reel/999"'), []],
    [html.replace('aria-haspopup="dialog"', 'aria-haspopup="dialog" aria-controls="elsewhere"'), []],
  ] as const) {
    const actions: string[] = [];
    const result = await inspect(document, false, 5, { progress: (_, fields) => {
      if (typeof fields.action === 'string') actions.push(fields.action);
    } });
    assert.deepEqual(result.comments.map(item => item.text), expected);
    assert.deepEqual(actions, expected.length ? ['open_comments'] : []);
  }
});

test('opens the on-screen direct Reel rail using the observed count label and player evidence', async () => {
  const html = `<main>
    <video width="200" height="100"></video>
    <div role="button" aria-label="Comment, 14 comments" aria-expanded="false" id="opener">14</div>
    <div role="button" aria-label="Comment, 3 comments" aria-expanded="false" id="offscreen" style="position:absolute;top:3000px">3</div>
  </main>
  <script>
    document.querySelector('#opener').onclick = () => {
      document.querySelector('#opener').setAttribute('aria-expanded', 'true');
      document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(record(1, 'First'))});
    };
    document.querySelector('#offscreen').onclick = () => history.pushState({}, '', '/reel/999');
  </script>`;
  const cases = [
    [html, ['First']],
    [html.replace('<video width="200" height="100"></video>', ''), []],
    [html.replace('<video width="200" height="100"></video>', '<video width="200" height="100"></video><video width="200" height="100"></video>'), []],
    [html.replace('<main>', '<main><a href="/reel/999">Other Reel</a>'), []],
    [html.replace(' style="position:absolute;top:3000px"', ''), []],
  ] as const;
  for (const [document, expected] of cases) {
    const actions: string[] = [];
    const result = await inspect(document, false, 5, { progress: (_, fields) => {
      if (typeof fields.action === 'string') actions.push(fields.action);
    } });
    assert.deepEqual(result.comments.map(item => item.text), expected);
    assert.deepEqual(actions, expected.length ? ['open_comments'] : []);
  }
});

test('a Reel can open a panel without accepting unverifiable group-post comment permalinks', async () => {
  const html = fixture('').replace(record(1, 'First'),
    record(1, 'First').replace('/reel/404?comment_id=1', '/groups/synthetic/permalink/303?comment_id=1'));
  const actions: string[] = [];
  const result = await inspect(html, false, 5, { progress: (_, fields) => {
    if (typeof fields.action === 'string') actions.push(fields.action);
  } });
  assert.deepEqual(actions, ['open_comments']);
  assert.equal(result.issues[0].code, 'unrecognized_layout');
  assert.deepEqual(result.comments, []);
});

test('discards observed records if loading displays a gate or changes the target', async () => {
  for (const [action, code] of [
    [`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(gate)});`, 'login_required'],
    [`history.pushState({}, '', '/reel/999');`, 'post_mismatch'],
  ]) {
    const result = await inspect(fixture(action));
    assert.equal(result.issues[0].code, code);
    assert.deepEqual(result.comments, []);
  }
});

test('control diagnostics distinguish unsupported, unscoped, and ambiguous openers without logging page content', async () => {
  for (const [html, field, expected] of [
    [fixture('').replace('href="/reel/404"', 'href="/reel/999"'), 'missingPostScope', 1],
    [fixture('').replace('>Permalink</a>', '>Permalink</a><a href="/reel/999">Other post</a>'), 'missingPostScope', 1],
    [fixture('').replace('<section id="thread"', '<button aria-label="Comments" aria-controls="thread" aria-expanded="false">Duplicate</button><section id="thread"'), 'ambiguous', true],
    [fixture('').replace('aria-controls="thread"', 'aria-controls="unknown"'), 'missingPanelEvidence', 1],
    [fixture('').replace('aria-label="Comments" aria-controls', 'aria-label="Synthetic unknown label" aria-controls'), 'openLabels', 0],
  ]) {
    const events: Record<string, string | number | boolean>[] = [];
    const result = await inspect(String(html), false, 5, { progress: (_, fields) => events.push(fields) });
    assert.equal(result.issues[0].code, 'unrecognized_layout');
    assert.ok(events.some(event => event.phase === 'control_scan' && event[String(field)] === expected
      && event.eligibleAction === 'none'));
    assert.equal(events.some(event => event.phase === 'action'), false);
    assert.doesNotMatch(JSON.stringify(events), /404|999|Synthetic unknown label|Permalink/);
  }
});
