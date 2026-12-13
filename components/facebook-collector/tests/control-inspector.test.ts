import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { parsePostUrl } from '../src/contracts.ts';
import { inspectControlClicks } from '../src/facebook/inspect-controls.ts';

test('inspector reports only the structure of trusted clicks on the target post', async () => {
  const target = parsePostUrl('https://www.facebook.com/reel/404')!;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ offline: true });
    await context.route('**/*', route => route.request().url() === target.url && route.request().isNavigationRequest()
      ? route.fulfill({
        contentType: 'text/html',
        body: `<main>
          <a href="/reel/404">Synthetic permalink</a>
          <button id="opener" aria-label="14 comments" aria-controls="private-id" aria-expanded="false">
            <svg width="20" height="20"><title>Comment</title><rect width="20" height="20"/></svg>
          </button>
          <section id="private-id" aria-label="Comments">
            <button role="button">View more comments</button>
            <button id="private-name" aria-label="Synthetic private value">Synthetic private value</button>
            <form><button type="button">Account control</button></form>
          </section>
        </main>`,
      })
      : route.abort());
    const page = await context.newPage();
    await page.goto(target.url);
    const probe = await page.evaluateHandle(inspectControlClicks, target);
    await page.locator('#opener').evaluate((button: HTMLElement) => button.click());
    assert.deepEqual(await probe.evaluate(inspector => inspector.drain()), []);

    await page.locator('#opener svg').click();
    await page.getByRole('button', { name: 'View more comments' }).click();
    await page.locator('#private-name').click();
    await page.getByRole('button', { name: 'Account control' }).click();
    const clicks = await probe.evaluate(inspector => inspector.drain());
    assert.equal(clicks.length, 3);
    assert.equal(clicks[0].controlTag, 'button');
    assert.equal(clicks[0].labelShape, 'count_label');
    assert.equal(clicks[0].iconLabelShape, 'comment');
    assert.equal(clicks[0].controlledPanelNamed, true);
    assert.equal(clicks[1].inNamedPanel, true);
    assert.equal(clicks[1].labelShape, 'load_comment_label');
    assert.equal(clicks[2].labelShape, 'other');
    assert.doesNotMatch(JSON.stringify(clicks), /14|404|private|Account control/);

    await page.evaluate(() => history.pushState({}, '', '/reel/999'));
    await page.locator('#opener').click();
    assert.deepEqual(await probe.evaluate(inspector => inspector.drain()), []);
    await probe.evaluate(inspector => inspector.stop());
  } finally {
    await browser.close();
  }
});
