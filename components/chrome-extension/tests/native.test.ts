import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { defaultCollectionOptions, host, shareGrant, type Run } from '../app/protocol.ts';

type TestRun = Run & { tabUrl?: string };

const reel = 'https://www.facebook.com/reel/404';
const reelVariant = 'https://www.facebook.com/reel/404/?s=single_unit';
const photo = 'https://www.facebook.com/photo/?fbid=202&set=a.882';
const album = (post: string, owner = 'page', after = '') => `
  <main><img width="220" height="190" alt="Test image"></main>
  <aside role="complementary">
    <h2><a href="/${owner}">Page</a></h2>
    <a id="stamp" href="/photo/?preview=1#time">1d</a>
    <article role="article" aria-label="Comment by Synthetic">
      <div dir="auto">Ayusin po.</div>
      <a href="/page/posts/pfbidOne?comment_id=10">1h</a>
    </article>
    <button>View 1 more comment</button>
  </aside>
  <script>
    const stamp = document.getElementById('stamp');
    stamp.onclick = () => location.replace('/wrong');
    stamp.onfocus = () => stamp.href = '/page/posts/${post}';
    document.querySelector('button').onclick = function () { this.remove(); ${after} };
  </script>`;
const fixture = (name: string) => readFile('../facebook-collector/tests/fixtures/' + name + '.html', 'utf8');
const article = (reply = false) => '<article role="article" aria-label="' + (reply ? 'Reply' : 'Comment') +
  ' by Synthetic"><div dir="auto">Buses po</div><a href="/reel/404?comment_id=1' +
  (reply ? '&amp;reply_comment_id=2' : '') + '">1h</a></article>';

test('native MV3 collection from only a URL, with no browser actions on the target by the test', { timeout: 150000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-native-'));
  try {
    const extension = join(temp, 'extension');
    await cp('dist-test-app', extension, { recursive: true });
    const path = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(manifest.optional_host_permissions, [...host.origins, 'http://127.0.0.1/*']);
    assert.deepEqual(manifest.optional_permissions, shareGrant.permissions);
    assert.deepEqual(manifest.permissions.sort(), ['alarms','declarativeNetRequest','scripting','sidePanel','storage']);
    assert.equal(manifest.host_permissions, undefined);
    for (const file of ['worker.js', 'content.js']) {
      assert.doesNotMatch(await readFile(join(extension, file), 'utf8'), /playwright|node:fs|chrome\.cookies|chrome\.debugger/i);
    }
    assert.doesNotMatch(await readFile(join(extension, 'worker.js'), 'utf8'), /windows\s*\??\.\s*create/i);
    // Grant the intercepted origin to this disposable copy. Real Chrome permission UI is a separate smoke test.
    manifest.host_permissions = manifest.optional_host_permissions;
    manifest.permissions.push(...manifest.optional_permissions);
    delete manifest.optional_permissions;
    delete manifest.optional_host_permissions;
    await writeFile(path, JSON.stringify(manifest));
    const context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      channel: 'chromium', offline: true, serviceWorkers: 'allow',
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    try {
      let html = await fixture('reel-on-demand');
      let status = 200;
      const requests: string[] = [];
      await context.route(/^https?:/, route => {
        const url = route.request().url();
        if (url === 'https://example.invalid/work') {
          return route.fulfill({ contentType: 'text/html', body: '<p>User work</p>' });
        }
        requests.push(url);
        return [reel, reelVariant, photo].includes(url)
          ? route.fulfill({ contentType: 'text/html', body: html, status,
              headers: status === 302 ? { location: 'https://www.facebook.com/reel/999' } : {} })
          : route.abort();
      });
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const panel = context.pages()[0];
      panel.setDefaultTimeout(20000);
      panel.on('pageerror', err => t.diagnostic(err.message));
      await panel.setViewportSize({ width: 360, height: 600 });
      await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');
      const panelWindowId = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
      assert.ok(panelWindowId !== undefined);
      const state = () => panel.evaluate(async () => (await chrome.storage.session.get('run')).run as TestRun);
      async function firstObservation() {
        for (let attempt = 0; attempt < 100; attempt++) {
          const run = await state();
          if (run?.collected && run.firstMs !== null) return run;
          if (run?.result) assert.fail(JSON.stringify(run.result.issues));
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.fail('The panel did not receive any records.');
      }
      t.diagnostic('Chromium ' + context.browser()?.version());
      async function setReplies(replies: boolean) {
        if (!replies) return;
        const checkbox = panel.locator('[name=replies]');
        if (!await checkbox.isVisible()) {
          await panel.getByRole('button', { name: /advanced options/i }).click();
          await checkbox.waitFor({ state: 'visible' });
        }
        await checkbox.check();
      }
      async function start(url = reel, replies = false) {
        await panel.locator('[name=url]').fill(url);
        await setReplies(replies);
        await panel.getByRole('button', { name: 'Analyze' }).click();
      }
      async function finish(expectTabKept = false) {
        try {
          await panel.getByRole('button', { name: 'Clear results' }).waitFor();
        } catch (error) {
          t.diagnostic(await panel.locator('body').innerText());
          throw error;
        }
        const run = await state();
        t.diagnostic(JSON.stringify({ foreground: run.foreground, inPlace: run.inPlace, firstMs: run.firstMs, elapsedMs: run.elapsedMs,
          collected: run.collected, actions: run.actions, reason: run.result?.issues[0].code }));
        assert.ok(run.result);
        assert.equal(Object.hasOwn(run, 'tabUrl'), false);
        assert.equal(run.result.coverage.collected, run.collected);
        await panel.getByRole('button', { name: 'Clear results' }).click();
        await panel.locator('[name=url]').waitFor();
        assert.equal(await state(), undefined);
        assert.equal(await panel.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).length), 0);
        assert.equal(await panel.evaluate(async id => (await chrome.tabs.query({})).some(tab => tab.id === id), run.tabId), expectTabKept);
        assert.equal(await panel.evaluate(async winId => (await chrome.windows.getAll()).every(win => win.id === winId), panelWindowId), true);
        return run.result;
      }
      assert.equal(await panel.locator('summary, [name=foreground], [name=manual], [name=actions], [name=seconds]').count(), 0);
      await panel.locator('[name=url]').fill('https://www.facebook.com/share/v/Token/?next=outside');
      await panel.getByRole('button', { name: 'Analyze' }).click();
      await panel.getByRole('alert').waitFor();
      assert.equal(requests.length, 0);

      // Mode B: quiet inactive auto-closing tab in existing window (zero new OS windows, zero focus steal).
      await start();
      const defaults = await firstObservation();
      assert.ok(defaults.automatic && !defaults.foreground && !defaults.activated && !defaults.inPlace);
      assert.deepEqual(defaults.options, { ...defaultCollectionOptions, includeReplies: false });
      const defaultPlacement = await panel.evaluate(async (tabId) => {
        const tab = await chrome.tabs.get(tabId);
        const windows = await chrome.windows.getAll();
        return { windowId: tab.windowId, active: tab.active, windowCount: windows.length };
      }, defaults.tabId);
      assert.equal(defaultPlacement.windowId, panelWindowId);
      assert.equal(defaultPlacement.active, false);
      assert.equal(defaultPlacement.windowCount, 1);
      assert.equal(await panel.evaluate(() => document.visibilityState), 'visible');
      await panel.getByRole('button', { name: 'Cancel collection' }).click();
      assert.equal((await finish()).issues[0].code, 'cancelled');

      await start();
      const run = await firstObservation();
      assert.ok(run.firstMs !== null && !run.foreground && !run.activated && !run.inPlace);
      const placement = await panel.evaluate(async (tabId) => {
        const tab = await chrome.tabs.get(tabId);
        const windows = await chrome.windows.getAll();
        return { windowId: tab.windowId, active: tab.active, windowCount: windows.length };
      }, run.tabId);
      assert.equal(placement.windowId, panelWindowId);
      assert.equal(placement.active, false);
      assert.equal(placement.windowCount, 1);
      const rules = await panel.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
      assert.equal(rules.length, 2);
      assert.ok(rules.every(rule => rule.condition.tabIds?.length === 1 && rule.condition.tabIds[0] === run.tabId));
      assert.equal(await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'cancel', id: 'stale' })), false);
      const result = await finish();
      assert.equal(result.status, 'partial', JSON.stringify(result.issues));
      assert.equal(result.issues[0].code, 'collection_stalled');
      assert.deepEqual(result.comments.map(c => c.text), ['First', 'Next batch']);
      assert.equal(result.coverage.duplicatesSuppressed, 1);

      html = await fixture('numbered-reel');
      await start();
      const media = await finish();
      assert.equal(media.comments.length, 6);
      assert.equal(media.coverage.skippedCandidates, 3);
      assert.equal(media.comments[0].text, 'Ayusin po.\nPlease fix the road. 🙏🏽');
      html = '<main>' + article() + '<button id="load">View 1 reply</button></main>' +
        '<script>document.querySelector("button").onclick=function(){this.outerHTML=' + JSON.stringify(article(true)) + '}</script>';
      await start(reel, true);
      const replies = await finish();
      assert.deepEqual(replies.comments.map(c => c.parentRef), [null, 'c1']);

      html = '<main>' + article() + '</main>';
      await start();
      await firstObservation();
      await panel.reload();
      await panel.getByRole('button', { name: 'Cancel collection' }).click();
      const cancelled = await finish();
      assert.equal(cancelled.issues[0].code, 'cancelled');
      assert.equal(cancelled.comments.length, 1);

      html = '<main>' + article() + '<button>View more comments</button></main>' +
        '<script>document.querySelector("button").onclick=function(){history.replaceState({}, "", location.href);this.remove()}</script>';
      await start();
      assert.equal((await finish()).comments.length, 1);
      for (const [action, reason] of [
        ["location.reload()", 'target'],
        ["document.body.insertAdjacentHTML('beforeend', '<div role=dialog><h2>Log in to Facebook</h2><input type=password></div>')", 'login_required'],
        ["history.pushState({}, '', '/reel/999')", 'target'],
      ]) {
        html = '<main>' + article() + '<button>View more comments</button></main>' +
          '<script>document.querySelector("button").onclick=function(){' + action + '}</script>';
        await start();
        const blocked = await finish();
        assert.equal(blocked.status, 'failed');
        assert.equal(blocked.comments.length, 0);
        assert.match(blocked.issues[0].code, reason === 'target' ? /post_mismatch|document_changed/ : /login_required/);
      }
      status = 429;
      html = '<main>' + article() + '</main>';
      await start();
      const limited = await finish();
      assert.equal(limited.issues[0].code, 'rate_limited');
      assert.equal(limited.comments.length, 0);
      status = 302;
      await start();
      const redirect = await finish();
      assert.equal(redirect.status, 'failed');
      assert.equal(redirect.comments.length, 0);
      assert.ok(requests.every(url => url === reel));

      status = 200;
      html = album('pfbidOne');
      await start(photo);
      const verified = await finish();
      assert.equal(verified.postRef, photo);
      assert.equal(verified.comments[0]?.text, 'Ayusin po.');
      for (html of [
        album('pfbidWrong'),
        album('pfbidOne', 'different'),
        album('pfbidOne', 'page', "stamp.href = '/page/posts/pfbidTwo'"),
        album('pfbidOne', 'page', "document.querySelector('aside').outerHTML = document.querySelector('aside').outerHTML"),
      ]) {
        await start(photo);
        const rejected = await finish();
        assert.equal(rejected.issues[0]?.code, 'post_mismatch');
        assert.equal(rejected.comments.length, 0);
      }

      // Delayed album hydration (>3s before sidebar comments appear) still verifies cleanly.
      html = `<main><img width="220" height="190" alt="Test image"></main><script>
        setTimeout(() => {
          document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(`
            <aside role="complementary">
              <h2><a href="/page">Page</a></h2>
              <a id="stamp" href="/photo/?preview=1#time">1d</a>
              <article role="article" aria-label="Comment by Synthetic">
                <div dir="auto">Delayed album comment.</div>
                <a href="/page/posts/pfbidOne?comment_id=11">1h</a>
              </article>
            </aside>`)});
          const stamp = document.getElementById('stamp');
          stamp.addEventListener('focusin', () => stamp.href = '/page/posts/pfbidOne');
        }, 3100);
      </script>`;
      await start(photo);
      const delayed = await finish();
      assert.equal(delayed.postRef, photo);
      assert.equal(delayed.comments[0]?.text, 'Delayed album comment.');

      // Mode B: background collection never switches away from a separate active browsing tab or opens a new OS window.
      html = '<main>' + article() + '</main>';
      const workTab = await context.newPage();
      await workTab.goto('https://example.invalid/work');
      const workTabId = await panel.evaluate(async () =>
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id);
      assert.ok(workTabId !== undefined);
      await panel.bringToFront();
      await start();
      await workTab.bringToFront();
      const bgRun = await firstObservation();
      const activeId = await panel.evaluate(async () =>
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id);
      assert.equal(activeId, workTabId);
      assert.equal(bgRun.foreground, false);
      assert.equal(bgRun.inPlace, false);
      const bgPlacement = await panel.evaluate(async (tabId) => {
        const tab = await chrome.tabs.get(tabId);
        const windows = await chrome.windows.getAll();
        return { windowId: tab.windowId, active: tab.active, windowCount: windows.length };
      }, bgRun.tabId);
      assert.equal(bgPlacement.windowId, panelWindowId);
      assert.equal(bgPlacement.active, false);
      assert.equal(bgPlacement.windowCount, 1);
      await panel.bringToFront();
      await panel.getByRole('button', { name: 'Cancel collection' }).click();
      assert.equal((await finish()).issues[0]?.code, 'cancelled');
      await workTab.close();

      // Closing the owned tab mid-run terminates cleanly and clears DNR rules.
      html = '<main>' + article() + '</main>';
      await start();
      const closingRun = await firstObservation();
      await panel.evaluate(id => chrome.tabs.remove(id), closingRun.tabId);
      const closedResult = await finish();
      assert.equal(closedResult.status, 'failed');
      assert.equal(closedResult.comments.length, 0);
      assert.match(closedResult.issues[0]?.code ?? '', /^(?:tab_closed|tab_interrupted|document_changed)$/);

      // Reconcile recovers if the worker missed a deadline while suspended.
      html = '<main>' + article() + '</main>';
      await start();
      const expired = await firstObservation();
      await panel.evaluate(async () => {
        const { run } = await chrome.storage.session.get('run') as { run: Run };
        await chrome.storage.session.set({ run: { ...run, deadline: Date.now() - 1000 } });
      });
      await panel.reload();
      const recovered = await finish();
      assert.equal(recovered.issues[0]?.code, 'host_timeout');
      assert.equal(recovered.comments.length, 0);
      assert.ok(expired.tabId >= 0);

      // A user-focused collection tab navigated elsewhere is preserved rather than closed.
      html = '<main>' + article() + '</main>';
      await start();
      const taken = await firstObservation();
      await panel.evaluate(async id => {
        const tab = await chrome.tabs.get(id);
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.update(id, { active: true });
        await chrome.tabs.update(id, { url: 'https://example.invalid/work' });
      }, taken.tabId);
      await panel.bringToFront();
      await panel.getByRole('button', { name: 'Clear results' }).waitFor();
      const takenState = await state();
      assert.equal(takenState.result?.status, 'failed');
      assert.equal(takenState.result?.comments.length, 0);
      assert.equal(await panel.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).length), 0);
      assert.equal(await panel.evaluate(async id => (await chrome.tabs.query({})).some(tab => tab.id === id), taken.tabId), true);
      await panel.evaluate(id => chrome.tabs.remove(id), taken.tabId);
      assert.equal(await panel.evaluate(async winId => (await chrome.windows.getAll()).every(win => win.id === winId), panelWindowId), true);
      await panel.getByRole('button', { name: 'Clear results' }).click();
      await panel.locator('[name=url]').waitFor();

      // Mode A: in-place active-tab collection reuses the active Facebook post tab with zero new tabs/windows
      // and never closes the user's tab on completion or mid-run navigation away.
      html = await fixture('reel-on-demand');
      const fbTab = await context.newPage();
      await fbTab.goto(reel);
      await fbTab.evaluate(() => { (globalThis as { __inPlaceMarker?: string }).__inPlaceMarker = 'kept'; });
      const fbTabId = await panel.evaluate(async () =>
        (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id);
      assert.ok(fbTabId !== undefined);
      const tabCountBeforeModeA = await panel.evaluate(async () => (await chrome.tabs.query({})).length);
      const winCountBeforeModeA = await panel.evaluate(async () => (await chrome.windows.getAll()).length);

      await panel.locator('[name=url]').fill(reel);
      await fbTab.bringToFront();
      assert.equal(await panel.evaluate(async () =>
        (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id), fbTabId);
      await panel.getByRole('button', { name: 'Analyze' }).evaluate(el => (el as HTMLButtonElement).click());

      const inPlaceRun = await firstObservation();
      assert.equal(inPlaceRun.inPlace, true);
      assert.equal(inPlaceRun.tabId, fbTabId);
      assert.equal(await panel.evaluate(async () => (await chrome.tabs.query({})).length), tabCountBeforeModeA);
      assert.equal(await panel.evaluate(async () => (await chrome.windows.getAll()).length), winCountBeforeModeA);
      const inPlaceRules = await panel.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
      assert.equal(inPlaceRules.length, 2);
      assert.ok(inPlaceRules.every(rule => rule.condition.tabIds?.length === 1 && rule.condition.tabIds[0] === fbTabId));

      await panel.bringToFront();
      const inPlaceResult = await finish(true);
      assert.equal(inPlaceResult.status, 'partial');
      assert.equal(inPlaceResult.issues[0]?.code, 'collection_stalled');
      assert.deepEqual(inPlaceResult.comments.map(c => c.text), ['First', 'Next batch']);
      assert.equal(await fbTab.evaluate(() => (globalThis as { __inPlaceMarker?: string }).__inPlaceMarker), 'kept');

      // Mode A with canonical target match (query param/trailing slash on active tab) also runs in place cleanly.
      html = '<main>' + article() + '</main>';
      await fbTab.goto(reelVariant);
      await fbTab.evaluate(() => { (globalThis as { __inPlaceMarker?: string }).__inPlaceMarker = 'variant-kept'; });
      await panel.locator('[name=url]').fill(reel);
      await fbTab.bringToFront();
      await panel.getByRole('button', { name: 'Analyze' }).evaluate(el => (el as HTMLButtonElement).click());
      const variantRun = await firstObservation();
      assert.equal(variantRun.inPlace, true);
      assert.equal(variantRun.tabId, fbTabId);
      const variantRules = await panel.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
      assert.deepEqual(variantRules.filter(rule => rule.action.type === 'allow').map(rule => rule.condition.urlFilter).sort(),
        [`|${reel}|`, `|${reelVariant}|`].sort());
      assert.equal(await panel.evaluate(async () => (await chrome.tabs.query({})).length), tabCountBeforeModeA);
      assert.equal(await panel.evaluate(async () => (await chrome.windows.getAll()).length), winCountBeforeModeA);
      await panel.bringToFront();
      const variantResult = await finish(true);
      assert.equal(variantResult.status, 'partial');
      assert.equal(variantResult.comments.length, 1);
      assert.equal(await fbTab.evaluate(() => (globalThis as { __inPlaceMarker?: string }).__inPlaceMarker), 'variant-kept');

      // A wildcard in the active URL must never become part of an allow rule.
      const unsafeVariant = reel + '/?tracking=*#extra';
      await fbTab.evaluate(url => history.replaceState({}, '', url), unsafeVariant);
      await panel.locator('[name=url]').fill(reel);
      await fbTab.bringToFront();
      await panel.getByRole('button', { name: 'Analyze' }).evaluate(el => (el as HTMLButtonElement).click());
      const fallback = await firstObservation();
      assert.equal(fallback.inPlace, false);
      assert.notEqual(fallback.tabId, fbTabId);
      assert.equal(await panel.evaluate(async id => (await chrome.tabs.get(id)).active, fallback.tabId), false);
      const fallbackRules = await panel.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
      assert.equal(fallbackRules.length, 2);
      for (const rule of fallbackRules) assert.deepEqual(rule.condition.tabIds, [fallback.tabId]);
      assert.ok(fallbackRules.some(rule => rule.action.type === 'block'));
      assert.ok(fallbackRules.some(rule => rule.action.type === 'allow' && rule.condition.isUrlFilterCaseSensitive
        && rule.condition.urlFilter === `|${reel}|`));
      await panel.bringToFront();
      assert.equal((await finish()).comments.length, 1);
      assert.equal(await panel.evaluate(async id => (await chrome.tabs.get(id)).url, fbTabId), unsafeVariant);

      // Mode A mid-run navigation away fails closed with document_changed, clears DNR rules, and keeps the user's tab open.
      html = '<main>' + article() + '</main>';
      await fbTab.goto(reel);
      await panel.locator('[name=url]').fill(reel);
      await fbTab.bringToFront();
      await panel.getByRole('button', { name: 'Analyze' }).evaluate(el => (el as HTMLButtonElement).click());
      const navAwayRun = await firstObservation();
      assert.equal(navAwayRun.inPlace, true);
      assert.equal(navAwayRun.tabId, fbTabId);
      await fbTab.evaluate(() => history.pushState({}, '', '/reel/999'));
      await panel.bringToFront();
      const navAwayResult = await finish(true);
      assert.equal(navAwayResult.status, 'failed');
      assert.equal(navAwayResult.comments.length, 0);
      assert.equal(navAwayResult.issues[0]?.code, 'document_changed');
      assert.equal(await panel.evaluate(async id => (await chrome.tabs.query({})).some(tab => tab.id === id), fbTabId), true);
      await fbTab.close();
    } finally { await context.close(); }
  } finally { await rm(temp, { recursive: true, force: true }); }
});
