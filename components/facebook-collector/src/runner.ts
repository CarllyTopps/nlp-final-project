import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import { CommentBatch, failure } from './result.ts';
import { offlineDefaults, parsePostUrl } from './contracts.ts';
import type { CollectionOptions, CollectionResult, Issue, PostTarget } from './contracts.ts';
import { fixtureAdapterFor } from './facebook/adapter.ts';
import type { BrowserAdapter } from './facebook/adapter.ts';
import { readFacebookThread } from './facebook/rendered.ts';
import { accessIssue, routeAccessSignal, statusAccessSignal } from './facebook/access.ts';
import { finishBrowser, reportResult, waitForWindowClose } from './debug.ts';
import type { DebugLog } from './debug.ts';
import { launchCollectorProfile } from './profile.ts';
import { PlaywrightCommentControls } from './playwright-controls.ts';
import { inspectControlClicks } from './facebook/inspect-controls.ts';

export { parsePostUrl };

export interface CollectionRun {
  signal?: AbortSignal;
  progress?: DebugLog;
  inspectControls?: DebugLog;
}

const cancelled: Issue = { code: 'cancelled', message: 'Collection was cancelled by the operator.' };
const actionLimit: Issue = { code: 'action_limit', message: 'The action budget was reached before completeness was verified.' };

function validOptions(options: CollectionOptions): boolean {
  const { includeReplies, maxActions, maxRecords, observationMs } = options;
  return typeof includeReplies === 'boolean' && Number.isSafeInteger(maxActions) && maxActions >= 0
    && Number.isSafeInteger(maxRecords) && maxRecords >= 1
    && Number.isSafeInteger(observationMs) && observationMs >= 1 && observationMs <= 2_147_483_647;
}

async function inBrowser(includeReplies: boolean, headless: boolean, run: (browser: Browser) => Promise<CollectionResult>,
  debug?: DebugLog) {
  debug?.('launch', { headless });
  const browser = await chromium.launch({ headless, handleSIGINT: false }).catch(() => null);
  if (!browser) return reportResult(failure(null, includeReplies, 'browser_failure',
    'Could not start Chromium. Install the Playwright browser and retry.'), debug);
  let result: CollectionResult;
  try {
    result = await run(browser);
  } catch {
    result = browser.isConnected()
      ? failure(null, includeReplies, 'browser_failure', 'The browser runner could not finish.')
      : failure(null, includeReplies, 'browser_closed', 'Chromium closed before the collector finished.');
  }
  reportResult(result, debug);
  await finishBrowser(browser, debug, browser.contexts()[0]?.pages()[0]);
  return result;
}

export async function collectFixture(url: string, html: string, overrides: Partial<CollectionOptions> = {},
  mode: 'synthetic' | 'rendered' | 'rendered-actions' = 'synthetic', run?: CollectionRun): Promise<CollectionResult> {
  const options = { ...offlineDefaults, ...overrides };
  const { includeReplies } = options;
  const target = parsePostUrl(url);
  if (!validOptions(options)) {
    return failure(null, includeReplies === true, 'invalid_budget', 'Choose valid action, record, and observation budgets.');
  }
  if (!target) return failure(null, includeReplies, 'invalid_target', 'The URL is not a recognized Facebook post permalink.');
  if (run?.signal?.aborted) return failure(null, includeReplies, cancelled.code, cancelled.message);
  const adapter = mode === 'synthetic' ? fixtureAdapterFor(target.surface) : undefined;
  if (mode === 'synthetic' && !adapter) return failure(null, includeReplies, 'unsupported_surface', 'No synthetic adapter supports this post surface yet.');

  return inBrowser(includeReplies, true, async browser => {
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
    return observePage(page, target, options, adapter, true, undefined, undefined, run, mode === 'rendered-actions');
  });
}

export async function collectLive(url: string, authorizedPost: string, overrides: Partial<CollectionOptions> = {},
  debug?: DebugLog, persistentProfile = false, control?: CollectionRun) {
  const options = { ...offlineDefaults, ...overrides };
  const { includeReplies } = options;
  const target = parsePostUrl(url);
  const authorized = target !== null && parsePostUrl(authorizedPost)?.url === target.url;
  debug?.('preflight', { surface: target?.surface ?? 'unknown', authorized, persistentProfile });
  if (!validOptions(options)) {
    return reportResult(failure(null, includeReplies === true, 'invalid_budget', 'Choose valid action, record, and observation budgets.'), debug);
  }
  if (!target) return reportResult(failure(null, includeReplies, 'invalid_target', 'The URL is not a recognized Facebook post permalink.'), debug);
  if (!authorized) {
    return reportResult(failure(null, includeReplies, 'authorization_required', 'Provide the exact post permalink you are authorized to collect.'), debug);
  }
  if (control?.signal?.aborted) {
    return reportResult(failure(null, includeReplies, cancelled.code, cancelled.message), debug);
  }
  const run = async (context: BrowserContext, page: Page) => {
    debug?.('navigation', { phase: 'opening_post', timeoutMs: 15_000 });
    let blockedNavigation: CollectionResult | undefined;
    await context.route('**/*', async route => {
      const request = route.request();
      if (!request.isNavigationRequest()) return route.continue();
      // A new window can start navigating before Chromium creates its frame.
      const frame = (() => { try { return request.frame(); } catch { return null; } })();
      if (!frame) return route.abort();
      if (frame.parentFrame()) return route.continue();
      if (frame !== page.mainFrame()) return route.abort();
      const invalid = checkPage(request.url(), target, includeReplies, false, debug);
      if (!invalid) return route.continue();
      blockedNavigation = invalid;
      await route.abort();
    });
    if (control?.signal?.aborted) return failure(null, includeReplies, cancelled.code, cancelled.message);
    const response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(error => {
      debug?.('navigation', { phase: 'load_failed', reason: error?.name === 'TimeoutError' ? 'timeout' : 'navigation_error' });
      return null;
    });
    if (blockedNavigation) return blockedNavigation;
    if (control?.signal?.aborted && !response) return failure(null, includeReplies, cancelled.code, cancelled.message);
    if (!response) return failure(null, includeReplies, 'navigation_failed', 'Chromium could not open the authorized post within the navigation budget.');
    const status = response.status();
    debug?.('navigation', { phase: 'response', status });
    const signal = statusAccessSignal(status);
    if (signal) {
      const issue = accessIssue(signal);
      return failure(null, includeReplies, issue.code, issue.message);
    }
    if (!response.ok()) return failure(null, includeReplies, 'navigation_failed', 'Facebook did not return a usable post page.');
    const result = await observePage(page, target, options, undefined, false, () => blockedNavigation, debug, control, true);
    return blockedNavigation ?? result;
  };
  if (!persistentProfile) {
    return inBrowser(includeReplies, false, async browser => {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      return run(context, await context.newPage());
    }, debug);
  }

  debug?.('launch', { headless: false, persistentProfile: true });
  const context = await launchCollectorProfile().catch(() => null);
  if (!context) {
    return reportResult(failure(null, includeReplies, 'profile_unavailable',
      'Could not open the dedicated profile. Close other collector windows and check the Chromium installation.'), debug);
  }
  try {
    const page = context.pages()[0] ?? await context.newPage();
    const result = await run(context, page).catch(() => page.isClosed()
      ? failure(null, includeReplies, 'browser_closed', 'Chromium closed before the collector finished.')
      : failure(null, includeReplies, 'browser_failure', 'The browser runner could not finish.'));
    if (result.issues[0]?.code === 'login_required') {
      result.issues[0].message += ' Reopen the dedicated profile with --login, sign in normally, and rerun collection.';
    }
    reportResult(result, debug);
    if (debug && !page.isClosed()) {
      debug('inspection', { reason: 'collection_stopped', action: 'Close the Chromium window to finish the command.' });
      await waitForWindowClose(page);
    }
    return result;
  } finally {
    await context.close();
  }
}

function checkPage(url: string, target: PostTarget, includeReplies: boolean, fixture: boolean, debug?: DebugLog): CollectionResult | undefined {
  if (fixture && url === target.url) return undefined;
  const current = parsePostUrl(url);
  if (!fixture && current?.surface === target.surface && current.id === target.id) return undefined;
  const signal = fixture ? undefined : routeAccessSignal(url);
  if (signal) {
    debug?.('navigation', { phase: 'blocked', signal });
    const issue = accessIssue(signal);
    return failure(null, includeReplies, issue.code, issue.message);
  }
  debug?.('navigation', { phase: 'blocked', signal: 'off_target' });
  return failure(null, includeReplies, 'post_mismatch', 'The browser left the requested post.');
}

async function observePage(page: Page, target: PostTarget, options: CollectionOptions, adapter?: BrowserAdapter,
  fixture = false, blockedNavigation: () => CollectionResult | undefined = () => undefined, debug?: DebugLog,
  run?: CollectionRun, allowActions = false): Promise<CollectionResult> {
  const { includeReplies, maxActions, maxRecords, observationMs } = options;
  const deadline = performance.now() + observationMs;
  const batch = new CommentBatch(maxRecords, includeReplies);
  let actions = 0;
  let recognized = false;
  let stop: Issue | undefined;
  let previousDiagnostic = '';
  let previousProgress = '';
  let previousControls = '';
  let nextActionAt = 0;
  const signal = run?.signal;
  const progress = run?.progress;
  const inspect = run?.inspectControls;
  const controls = !inspect && allowActions && maxActions > 0 ? new PlaywrightCommentControls(page, target, includeReplies) : undefined;
  let probe: Awaited<ReturnType<typeof startProbe>> | undefined;
  const startProbe = () => page.evaluateHandle(inspectControlClicks, target);
  debug?.('observation', { phase: 'started', observationMs, maxRecords, includeReplies });
  try {
    while (true) {
      const invalid = blockedNavigation() ?? checkPage(page.url(), target, includeReplies, fixture, debug);
      if (invalid) return invalid;
      const snapshot = adapter
        ? await page.evaluate(adapter.read, { adapter: adapter.layout, postId: target.id, includeReplies })
        : await page.evaluate(readFacebookThread, { target, includeReplies });
      if (debug) {
        const fields = {
          state: snapshot.state,
          signal: snapshot.accessSignal ?? (snapshot.nonmodalPasswordBanner ? 'nonmodal_banner_password_field' : 'none'),
          recognizedRecords: snapshot.records.length,
          skippedCandidates: snapshot.skipped.top_level + snapshot.skipped.reply,
        };
        const signature = JSON.stringify(fields);
        if (signature !== previousDiagnostic) debug('observation', fields);
        previousDiagnostic = signature;
      }
      if (snapshot.state === 'access_denied') {
        const issue = snapshot.accessSignal ? accessIssue(snapshot.accessSignal)
          : { code: 'access_denied', message: 'The browser displayed an access restriction.' };
        return failure(null, includeReplies, issue.code, issue.message);
      }
      if (snapshot.state === 'post_mismatch') return failure(null, includeReplies, 'post_mismatch', 'The rendered post did not match the requested post.');
      if (inspect) {
        if (!probe) {
          probe = await startProbe();
          inspect('observation', { phase: 'control_probe_ready', action: 'Click Comments, then click Load more once if available.' });
        }
        const clicks = await probe.evaluate(handle => handle.drain());
        const moved = blockedNavigation() ?? checkPage(page.url(), target, includeReplies, fixture, debug);
        if (moved) return moved;
        for (const shape of clicks) inspect('observation', { phase: 'operator_control', ...shape });
      }
      if (snapshot.state === 'recognized') {
        recognized = true;
        batch.observe(snapshot);
      }
      const fields = { state: snapshot.state, collected: batch.collected, actions, maxActions };
      const signature = JSON.stringify(fields);
      if (signature !== previousProgress) progress?.('observation', fields);
      previousProgress = signature;
      if (signal?.aborted) {
        stop = cancelled;
        break;
      }
      if (stop?.code === 'load_action_failed') break;
      if (snapshot.state === 'recognized') {
        if (batch.hasOverflow) {
          stop = { code: 'record_limit', message: 'The configured record budget excluded observed comments.' };
          break;
        }
        if (snapshot.top === 'complete' && ['complete', 'excluded'].includes(snapshot.replies)) break;
        if (batch.atCapacity) {
          stop = { code: 'record_limit', message: 'The configured record budget was reached before completeness was verified.' };
          break;
        }
      } else if (adapter && recognized) {
        stop = { code: 'unrecognized_layout', message: 'The recognized thread disappeared before collection finished.' };
        break;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        stop = controls && actions >= maxActions ? actionLimit
          : { code: 'observation_timeout', message: 'The observation deadline elapsed before completeness was verified.' };
        break;
      }
      if (adapter && snapshot.canLoad) {
        if (actions >= maxActions) {
          stop = { code: 'action_limit', message: 'The configured load action budget was reached.' };
          break;
        }
        const layout = adapter.layout;
        const root = page.locator(layout.root).and(page.locator(`[${layout.postIdAttribute}="${target.id}"]`));
        const button = root.locator(layout.thread).locator(layout.loadControl).filter({ visible: true });
        try {
          await button.click({ timeout: Math.ceil(remaining) });
        } catch {
          stop = { code: 'load_action_failed', message: 'The fixture load control could not be activated within the observation budget.' };
          break;
        }
        actions++;
      } else if (adapter && recognized && actions === 0) {
        break; // A known fixture layout with no eligible loading control.
      } else if (controls && performance.now() >= nextActionAt) {
        if (actions >= maxActions) {
          stop = actionLimit;
          break;
        }
        const { next, diagnostics } = await controls.next(batch.collected);
        const moved = blockedNavigation() ?? checkPage(page.url(), target, includeReplies, fixture, debug);
        if (moved) return moved;
        const scan = { phase: 'control_scan', ...diagnostics, eligibleAction: next?.kind ?? 'none' };
        const scanSignature = JSON.stringify(scan);
        if (scanSignature !== previousControls) {
          debug?.('observation', scan);
          if (progress !== debug) progress?.('observation', scan);
          previousControls = scanSignature;
        }
        const timeLeft = deadline - performance.now();
        if (next && !signal?.aborted && timeLeft > 0) {
          const details = { phase: 'action', action: next.kind, actions: ++actions, maxActions };
          debug?.('observation', details);
          if (progress !== debug) progress?.('observation', details);
          if (signal?.aborted) continue;
          try {
            await next.element.click({ timeout: Math.min(750, Math.ceil(timeLeft)) });
          } catch {
            const invalidAfterAction = blockedNavigation() ?? checkPage(page.url(), target, includeReplies, fixture, debug);
            if (invalidAfterAction) return invalidAfterAction;
            stop = { code: 'load_action_failed', message: 'The scoped comment control could not be activated safely.' };
            continue;
          }
          // The last click may still have a response in flight.
          nextActionAt = performance.now() + (actions === maxActions ? 2_000 : fixture ? 100 : 750);
        }
      }
      // Still inspect the DOM after a click so a newly displayed gate takes priority over cancellation.
      await delay(Math.min(fixture ? 25 : 250, Math.max(0, deadline - performance.now())), undefined, { signal })
        .catch(error => { if (!signal?.aborted) throw error; });
    }
    if (!recognized) {
      const issue = stop && stop.code !== 'observation_timeout' ? stop
        : { code: 'unrecognized_layout', message: 'No supported comment thread with verifiable post identity was recognized.' };
      return failure(null, includeReplies, issue.code, issue.message);
    }
    const invalid = blockedNavigation() ?? checkPage(page.url(), target, includeReplies, fixture, debug);
    if (invalid) return invalid;
    return batch.finish(target, stop);
  } finally {
    if (probe) {
      await probe.evaluate(handle => handle.stop()).catch(() => undefined);
      await probe.dispose();
    }
    await controls?.dispose();
  }
}
