import { chromium } from 'playwright';
import { emptyResult, CommentBatch } from './result.ts';
import { offlineDefaults, parsePostUrl } from './contracts.ts';
import type { CollectionOptions, CollectionResult, Issue, PostTarget } from './contracts.ts';
import { fixtureAdapterFor } from './facebook/adapter.ts';

export { parsePostUrl };

function failure(target: PostTarget | null, replies: boolean, code: string, message: string): CollectionResult {
  const result = emptyResult(target, replies);
  result.issues.push({ code, message });
  return result;
}

export async function collectFixture(url: string, html: string, overrides: Partial<CollectionOptions> = {}): Promise<CollectionResult> {
  const options = { ...offlineDefaults, ...overrides };
  const { includeReplies, maxActions, maxRecords, observationMs } = options;
  const target = parsePostUrl(url);
  if (typeof includeReplies !== 'boolean' || !Number.isSafeInteger(maxActions) || maxActions < 0
      || !Number.isSafeInteger(maxRecords) || maxRecords < 1
      || !Number.isSafeInteger(observationMs) || observationMs < 1 || observationMs > 2_147_483_647) {
    return failure(null, includeReplies === true, 'invalid_budget', 'Choose valid action, record, and observation budgets.');
  }
  if (!target) return failure(null, includeReplies, 'invalid_target', 'The URL is not a recognized Facebook post permalink.');
  const adapter = fixtureAdapterFor(target.surface);
  if (!adapter) return failure(null, includeReplies, 'unsupported_surface', 'No offline adapter supports this post surface yet.');
  const layout = adapter.layout;

  const browser = await chromium.launch().catch(() => null);
  if (!browser) return failure(null, includeReplies, 'browser_failure', 'Could not start Chromium. Install the Playwright browser and retry.');
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
    let served = false;
    await context.route('**/*', async route => {
      // The URL is exercised in Chromium, but this document is fulfilled locally.
      const request = route.request();
      if (served || request.url() !== target.url || request.resourceType() !== 'document') {
        await route.abort();
        return;
      }
      served = true;
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" },
        body: html,
      });
    });
    const page = await context.newPage();
    await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 5_000 });
    const deadline = performance.now() + observationMs;
    const batch = new CommentBatch(maxRecords, includeReplies);
    let actions = 0;
    let recognized = false;
    let stop: Issue | undefined;
    while (true) {
      if (page.url() !== target.url) {
        return failure(null, includeReplies, 'post_mismatch', 'The browser left the requested synthetic post.');
      }
      const snapshot = await page.evaluate(adapter.read, { adapter: layout, postId: target.id, includeReplies });
      if (snapshot.state === 'access_denied') return failure(null, includeReplies, 'access_denied', 'The fixture indicates an access restriction.');
      if (snapshot.state === 'post_mismatch') return failure(null, includeReplies, 'post_mismatch', 'The rendered post did not match the requested post.');
      if (snapshot.state === 'recognized') {
        recognized = true;
        batch.observe(snapshot);
        if (batch.hasOverflow) {
          stop = { code: 'record_limit', message: 'The configured record budget excluded observed comments.' };
          break;
        }
        if (snapshot.top === 'complete' && ['complete', 'excluded'].includes(snapshot.replies)) break;
        if (batch.atCapacity) {
          stop = { code: 'record_limit', message: 'The configured record budget was reached before completeness was verified.' };
          break;
        }
      } else if (recognized) {
        stop = { code: 'unrecognized_layout', message: 'The recognized thread disappeared before collection finished.' };
        break;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        stop = { code: 'observation_timeout', message: 'The observation deadline elapsed before completeness was verified.' };
        break;
      }
      if (snapshot.canLoad) {
        if (actions >= maxActions) {
          stop = { code: 'action_limit', message: 'The configured load action budget was reached.' };
          break;
        }
        const root = page.locator(layout.root).and(page.locator(`[${layout.postIdAttribute}="${target.id}"]`));
        const button = root.locator(layout.thread).locator(layout.loadControl).filter({ visible: true });
        try {
          await button.click({ timeout: Math.ceil(remaining) });
        } catch {
          stop = { code: 'load_action_failed', message: 'The fixture load control could not be activated within the observation budget.' };
          break;
        }
        actions++;
      } else if (recognized && actions === 0) {
        break; // A known fixture layout with no eligible loading control.
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(25, Math.max(0, deadline - performance.now()))));
    }
    if (!recognized) return failure(null, includeReplies, 'unrecognized_layout', 'No supported synthetic comment thread was recognized.');
    if (page.url() !== target.url) return failure(null, includeReplies, 'post_mismatch', 'The browser left the requested synthetic post.');
    return batch.finish(target, stop);
  } catch {
    return failure(null, includeReplies, 'browser_failure', 'The offline browser runner could not finish.');
  } finally {
    await browser.close();
  }
}
