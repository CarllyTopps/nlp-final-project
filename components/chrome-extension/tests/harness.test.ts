import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright';

const origin = 'https://www.facebook.com';
const post = `${origin}/photo/?fbid=202`;
const comment = (id: string, text: string) => `<article role="article" aria-label="Comment by Synthetic">
  <div dir="auto">${text}</div><a href="/photo/?fbid=202&amp;comment_id=${id}">1h</a>
</article>`;
const blocked = '<div role="dialog" aria-label="Log in to Facebook"><input type="password"></div>';

test('the unpacked harness collects synthetic comments and preserves access and target guards', { timeout: 30_000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-extension-'));
  try {
    const dist = fileURLToPath(new URL('../dist/', import.meta.url));
    const testExtension = join(temp, 'extension');
    await cp(dist, testExtension, { recursive: true });
    const manifestFile = join(testExtension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    assert.deepEqual(manifest.permissions, ['activeTab', 'scripting']);
    assert.equal(manifest.host_permissions, undefined);
    assert.equal(manifest.content_scripts, undefined);

    // Playwright cannot click Chrome's toolbar. The temporary test copy gets
    // access to the intercepted fixture origin so the real injection can run.
    manifest.host_permissions = [`${origin}/*`];
    manifest.background = { service_worker: 'test-worker.js' };
    await writeFile(manifestFile, JSON.stringify(manifest));
    await writeFile(join(testExtension, 'test-worker.js'), '// Test-only extension origin discovery.\n');
    const context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      channel: 'chromium', offline: true,
      args: [`--disable-extensions-except=${testExtension}`, `--load-extension=${testExtension}`],
    });
    try {
      let fixture = comment('1', 'Synthetic private marker') + comment('1', 'Synthetic private marker')
        + comment('2', 'Second comment') + `<article role="article" aria-label="Reply by Synthetic">
          <div dir="auto">Synthetic reply</div>
          <a href="/photo/?fbid=202&amp;comment_id=2&amp;reply_comment_id=3">1h</a>
        </article>`;
      await context.route(/^https?:/, route => route.request().isNavigationRequest()
          && [post, `${origin}/`, 'https://example.invalid/'].includes(route.request().url())
        ? route.fulfill({ contentType: 'text/html', body: fixture })
        : route.abort());
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const extensionOrigin = `chrome-extension://${new URL(worker.url()).hostname}`;
      const fixtureTab = context.pages()[0] ?? await context.newPage();
      const popup = await context.newPage();

      async function loadPopup(url = post) {
        await fixtureTab.goto(url);
        await fixtureTab.bringToFront();
        await popup.goto(`${extensionOrigin}/popup.html`);
        await popup.waitForFunction(() => !document.querySelector('form')!.hidden
          || Boolean(document.querySelector('#status')!.textContent?.trim()));
      }
      async function readDiagnostics() {
        await popup.locator('#details').waitFor({ state: 'visible' });
        return JSON.parse((await popup.locator('#diagnostics').textContent())!);
      }
      async function submit() {
        await popup.locator('#approved').evaluate((input: HTMLInputElement) => { input.checked = true; });
        await popup.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
        return readDiagnostics();
      }

      await loadPopup();
      assert.match((await popup.locator('#target').textContent())!, /photo/);
      await popup.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
      assert.equal(await popup.locator('#details').isHidden(), true);
      const result = await submit();
      assert.deepEqual(result, {
        schemaVersion: 1, status: 'partial', collected: 2, duplicatesSuppressed: 1,
        skippedCandidates: 0, signal: 'none', issues: ['coverage_unknown'],
      });
      assert.equal(await popup.locator('#eligible').textContent(), 'unknown');
      assert.match((await popup.locator('#reply').textContent())!, /0.*excluded/);
      assert.doesNotMatch(await popup.locator('main').textContent() ?? '', /Synthetic private marker|fbid=202/);

      await loadPopup();
      await popup.locator('#replies').evaluate((input: HTMLInputElement) => { input.checked = true; });
      assert.equal((await submit()).collected, 3);
      assert.match((await popup.locator('#reply').textContent())!, /1.*unknown/);

      await loadPopup();
      await fixtureTab.evaluate(() => history.pushState({}, '', '/photo/?fbid=203'));
      assert.deepEqual((await submit()).issues, ['post_mismatch']);

      fixture += blocked;
      await loadPopup();
      const denied = await submit();
      assert.deepEqual(denied.issues, ['login_required']);
      assert.equal(denied.signal, 'login_prompt');
      assert.equal(denied.collected, 0);

      fixture = '<p>Synthetic layout without verifiable comments.</p>';
      await loadPopup();
      assert.deepEqual((await submit()).issues, ['unrecognized_layout']);

      await loadPopup(`${origin}/`);
      assert.deepEqual((await readDiagnostics()).issues, ['invalid_target']);
      await loadPopup('https://example.invalid/');
      assert.deepEqual((await readDiagnostics()).issues, ['tab_access_unavailable']);
    } finally {
      await context.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
