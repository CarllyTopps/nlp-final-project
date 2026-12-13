import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchCollectorProfile } from '../src/profile.ts';
import { collectLive } from '../src/runner.ts';

test('persistent browser reuses local site state across launches without an export', { timeout: 25_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'civiclens-profile-'));
  const site = 'https://profile.example.invalid/';
  try {
    for (const reopen of [false, true]) {
      const context = await launchCollectorProfile(profile, true);
      try {
        await context.setOffline(true);
        await context.route('**/*', async route => {
          const request = route.request();
          if (request.url() !== site || !request.isNavigationRequest()) return route.abort();
          const seen = (await request.headerValue('cookie')) === 'synthetic_session=fixture';
          return route.fulfill({
            contentType: 'text/html',
            body: seen ? '<p>State survived</p>' : '<p>Fresh context</p>',
            headers: reopen ? {} : { 'Set-Cookie': 'synthetic_session=fixture; Secure; HttpOnly; Path=/; Max-Age=3600' },
          });
        });
        const page = context.pages()[0] ?? await context.newPage();
        await page.goto(site);
        assert.equal(await page.locator('p').textContent(), reopen ? 'State survived' : 'Fresh context');
      } finally {
        await context.close();
      }
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('persistent mode still rejects a different authorized post before opening the profile', async () => {
  const result = await collectLive('https://www.facebook.com/photo/?fbid=101', 'https://www.facebook.com/photo/?fbid=102',
    {}, undefined, true);
  assert.equal(result.status, 'failed');
  assert.equal(result.issues[0].code, 'authorization_required');
  assert.deepEqual(result.comments, []);
});
