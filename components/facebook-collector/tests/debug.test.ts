import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { finishBrowser } from '../src/debug.ts';
import { accessIssue, statusAccessSignal } from '../src/facebook/access.ts';
import { collectLive } from '../src/runner.ts';

test('debug waits for the inspected window to close and standard mode closes Chromium', async () => {
  const emitter = new EventEmitter();
  let windowClosed = false;
  let closed = 0;
  let finished = false;
  const browser = {
    close: async () => { closed++; },
  };
  const page = { isClosed: () => windowClosed, once: emitter.once.bind(emitter) };
  const stages: string[] = [];
  const waiting = finishBrowser(browser, stage => stages.push(stage), page).then(() => { finished = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(stages, ['inspection']);
  assert.equal(closed, 0);
  assert.equal(finished, false);

  windowClosed = true;
  emitter.emit('close');
  await waiting;
  await finishBrowser(browser, () => assert.fail('The window is already closed'), page);
  assert.equal(closed, 0);
  await finishBrowser(browser);
  assert.equal(closed, 1);
});

test('debug preflight logs approved surface and stop reason without URLs or identifiers', async () => {
  const events: unknown[] = [];
  const result = await collectLive('https://www.facebook.com/photo/?fbid=43217&session=synthetic',
    'https://www.facebook.com/photo/?fbid=34319', {}, (stage, fields) => events.push([stage, fields]));
  assert.equal(result.issues[0].code, 'authorization_required');
  assert.deepEqual(events, [
    ['preflight', { surface: 'photo', authorized: false, persistentProfile: false }],
    ['termination', { status: 'failed', reason: 'authorization_required', collected: 0 }],
  ]);
});

test('main document HTTP status distinguishes login, restriction and throttling', () => {
  for (const [status, code] of [[401, 'login_required'], [403, 'access_denied'], [429, 'rate_limited']] as const) {
    const signal = statusAccessSignal(status);
    assert.ok(signal);
    assert.equal(accessIssue(signal).code, code);
  }
  assert.equal(statusAccessSignal(200), undefined);
});
