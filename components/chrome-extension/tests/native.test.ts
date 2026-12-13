import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { host, shareGrant, type Run } from '../app/protocol.ts';

const reel = 'https://www.facebook.com/reel/404';
const fixture = (name: string) => readFile('../facebook-collector/tests/fixtures/' + name + '.html', 'utf8');
const article = (reply = false) => '<article role="article" aria-label="' + (reply ? 'Reply' : 'Comment') +
  ' by Synthetic"><div dir="auto">Buses po</div><a href="/reel/404?comment_id=1' +
  (reply ? '&amp;reply_comment_id=2' : '') + '">1h</a></article>';

test('native MV3 collection from only a URL, with no browser actions on the target by the test', { timeout: 90000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-native-'));
  try {
    const extension = join(temp, 'extension');
    await cp('dist-app', extension, { recursive: true });
    const path = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(manifest.optional_host_permissions, host.origins);
    assert.deepEqual(manifest.optional_permissions, shareGrant.permissions);
    assert.deepEqual(manifest.permissions.sort(), ['alarms','declarativeNetRequest','scripting','sidePanel','storage']);
    assert.equal(manifest.host_permissions, undefined);
    for (const file of ['worker.js', 'content.js']) {
      assert.doesNotMatch(await readFile(join(extension, file), 'utf8'), /playwright|node:fs|chrome\.cookies|chrome\.debugger/i);
    }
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
        requests.push(route.request().url());
        return route.request().url() === reel
          ? route.fulfill({ contentType: 'text/html', body: html, status,
              headers: status === 302 ? { location: 'https://www.facebook.com/reel/999' } : {} })
          : route.abort();
      });
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const panel = context.pages()[0];
      panel.setDefaultTimeout(10000);
      panel.on('pageerror', err => t.diagnostic(err.message));
      await panel.setViewportSize({ width: 360, height: 600 });
      await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');
      const state = () => panel.evaluate(async () => (await chrome.storage.session.get('run')).run as Run);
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
      async function start(background = false, replies = false, maxActions = 2) {
        await panel.locator('[name=url]').fill(reel);
        if (replies) await panel.locator('[name=replies]').check();
        await panel.locator('summary').click();
        if (!background) await panel.locator('[name=foreground]').check();
        await panel.locator('[name=manual]').check();
        await panel.locator('[name=actions]').fill(String(maxActions));
        await panel.locator('[name=seconds]').fill('6');
        await panel.getByRole('button', { name: 'Analyze' }).click();
      }
      async function finish() {
        try {
          await panel.getByRole('button', { name: 'Clear results' }).waitFor();
        } catch (error) {
          t.diagnostic(await panel.locator('body').innerText());
          throw error;
        }
        const run = await state();
        t.diagnostic(JSON.stringify({ foreground: run.foreground, firstMs: run.firstMs, elapsedMs: run.elapsedMs,
          collected: run.collected, actions: run.actions, reason: run.result?.issues[0].code }));
        assert.ok(run.result);
        assert.equal(run.result.coverage.collected, run.collected);
        await panel.getByRole('button', { name: 'Clear results' }).click();
        await panel.locator('[name=url]').waitFor();
        assert.equal(await state(), undefined);
        assert.equal(await panel.evaluate(async () => (await chrome.declarativeNetRequest.getSessionRules()).length), 0);
        assert.equal(await panel.evaluate(async id => (await chrome.tabs.query({})).some(tab => tab.id === id), run.tabId), false);
        return run.result;
      }
      await panel.locator('[name=url]').fill('https://www.facebook.com/share/v/Token/?next=outside');
      await panel.getByRole('button', { name: 'Analyze' }).click();
      await panel.getByRole('alert').waitFor();
      assert.equal(requests.length, 0);

      await panel.locator('[name=url]').fill(reel);
      await panel.getByRole('button', { name: 'Analyze' }).click();
      const defaults = await firstObservation();
      assert.ok(defaults.automatic && !defaults.foreground && defaults.options.maxRecords > 100);
      assert.equal(await panel.evaluate(() => document.visibilityState), 'visible');
      await panel.getByRole('button', { name: 'Cancel collection' }).click();
      assert.equal((await finish()).issues[0].code, 'cancelled');

      for (const background of [false, true]) {
        await start(background);
        const run = await firstObservation();
        assert.ok(run.firstMs !== null);
        const active = await panel.evaluate(async tabId => (await chrome.tabs.get(tabId)).active, run.tabId);
        assert.equal(active, !background);
        const rules = await panel.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
        assert.equal(rules.length, 2);
        assert.ok(rules.every(rule => rule.condition.tabIds?.length === 1 && rule.condition.tabIds[0] === run.tabId));
        assert.equal(await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'cancel', id: 'stale' })), false);
        const result = await finish();
        assert.equal(result.status, 'partial', JSON.stringify(result.issues));
        assert.equal(result.issues[0].code, 'action_limit');
        assert.deepEqual(result.comments.map(c => c.text), ['First', 'Next batch']);
        assert.equal(result.coverage.duplicatesSuppressed, 1);
      }
      html = await fixture('numbered-reel');
      await start(true, false, 1);
      const media = await finish();
      assert.equal(media.comments.length, 6);
      assert.equal(media.coverage.skippedCandidates, 3);
      assert.equal(media.comments[0].text, 'Ayusin po.\nPlease fix the road. 🙏🏽');
      html = '<main>' + article() + '<button id="load">View 1 reply</button></main>' +
        '<script>document.querySelector("button").onclick=function(){this.outerHTML=' + JSON.stringify(article(true)) + '}</script>';
      await start(true, true, 1);
      const replies = await finish();
      assert.deepEqual(replies.comments.map(c => c.parentRef), [null, 'c1']);

      html = '<main>' + article() + '</main>';
      await start(true);
      await firstObservation();
      await panel.reload();
      await panel.getByRole('button', { name: 'Cancel collection' }).click();
      const cancelled = await finish();
      assert.equal(cancelled.issues[0].code, 'cancelled');
      assert.equal(cancelled.comments.length, 1);

      html = '<main>' + article() + '<button>View more comments</button></main>' +
        '<script>document.querySelector("button").onclick=function(){history.replaceState({}, "", location.href);this.remove()}</script>';
      await start(true, false, 1);
      assert.equal((await finish()).comments.length, 1);
      for (const [action, reason] of [
        ["location.reload()", 'target'],
        ["document.body.insertAdjacentHTML('beforeend', '<div role=dialog><h2>Log in to Facebook</h2><input type=password></div>')", 'login_required'],
        ["history.pushState({}, '', '/reel/999')", 'target'],
      ]) {
        html = '<main>' + article() + '<button>View more comments</button></main>' +
          '<script>document.querySelector("button").onclick=function(){' + action + '}</script>';
        await start(true);
        const blocked = await finish();
        assert.equal(blocked.status, 'failed');
        assert.equal(blocked.comments.length, 0);
        assert.match(blocked.issues[0].code, reason === 'target' ? /post_mismatch|document_changed/ : /login_required/);
      }
      status = 429;
      html = '<main>' + article() + '</main>';
      await start(true);
      const limited = await finish();
      assert.equal(limited.issues[0].code, 'rate_limited');
      assert.equal(limited.comments.length, 0);
      status = 302;
      await start(true);
      const redirect = await finish();
      assert.equal(redirect.status, 'failed');
      assert.equal(redirect.comments.length, 0);
      assert.ok(requests.every(url => url === reel));
    } finally { await context.close(); }
  } finally { await rm(temp, { recursive: true, force: true }); }
});
