import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveShare } from '../app/share.ts';

const input = 'https://www.facebook.com/share/p/Example/';
const destination = 'https://www.facebook.com/example/posts/101';
const origin = 'chrome-extension://test';
type Redirect = (event: Partial<chrome.webRequest.OnBeforeRedirectDetails>) => void;

test('share lookup observes only the scoped worker redirect and removes the listener on every exit', async t => {
  let listener: Redirect | undefined;
  let granted = true;
  const api = {
    permissions: { contains: async () => granted },
    webRequest: { onBeforeRedirect: {
      addListener(callback: Redirect, filter: object) {
        assert.deepEqual(filter, { urls: [input], tabId: -1, types: ['xmlhttprequest'] });
        listener = callback;
      },
      removeListener(callback: Redirect) {
        assert.equal(callback, listener);
        listener = undefined;
      },
    } },
  };
  Object.assign(globalThis, { chrome: api, location: { origin } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'chrome');
    Reflect.deleteProperty(globalThis, 'location');
  });
  let mode = 'ok';
  const requests = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, input);
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    if (mode === 'error') throw new Error('offline');
    if (mode === 'limit') return new Response(null, { status: 429 });
    const event = { url, method: 'GET', tabId: -1, initiator: origin, statusCode: 302 };
    const other = { ...event, redirectUrl: destination + '2' };
    listener!({ ...other, url: input + 'other' });
    listener!({ ...other, tabId: 10 });
    listener!({ ...other, initiator: 'https://www.facebook.com' });
    listener!({ ...event, redirectUrl: destination });
    if (mode === 'revoked') granted = false;
    return { type: 'opaqueredirect' };
  });
  const ok = await resolveShare(input);
  assert.ok('target' in ok && ok.target.url === destination);
  assert.equal(listener, undefined);
  for (mode of ['error', 'limit', 'revoked']) {
    const result = await resolveShare(input);
    assert.ok('issue' in result);
    if (mode === 'limit') assert.equal(result.issue.code, 'rate_limited');
    assert.equal(listener, undefined);
  }
  assert.ok('issue' in await resolveShare(input));
  assert.equal(requests.mock.callCount(), 4);
});
