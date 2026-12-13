import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { failure } from './result.ts';
import { offlineDefaults, parsePostUrl } from './contracts.ts';
import type { CollectionOptions, CollectionResult, PostTarget, Snapshot } from './contracts.ts';
import { fixtureAdapterFor } from './facebook/adapter.ts';
import type { BrowserAdapter } from './facebook/adapter.ts';
import { readFacebookThread } from './facebook/rendered.ts';
import { accessIssue, routeAccessSignal, statusAccessSignal } from './facebook/access.ts';
import { finishBrowser, reportResult, waitForWindowClose } from './debug.ts';
import type { DebugLog } from './debug.ts';
import { launchCollectorProfile } from './profile.ts';
import { PlaywrightCommentControls } from './playwright-controls.ts';
import { inspectControlClicks } from './facebook/inspect-controls.ts';
import { actionLimit, cancelled, collectFromProvider } from './provider.ts';
import type { CollectionProvider } from './provider.ts';
import { parseLinkedTarget, resolveLinkedTarget } from './linked-target.ts';
import { createPanelSession } from './facebook/panel.ts';

export { parsePostUrl };

export interface CollectionRun {
  linkedPanel?: boolean;
  signal?: AbortSignal;
  progress?: DebugLog;
  inspectControls?: DebugLog;
}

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
  const target = run?.linkedPanel ? parseLinkedTarget(url) : parsePostUrl(url);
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
  if (!validOptions(options)) {
    return reportResult(failure(null, includeReplies === true, 'invalid_budget', 'Choose valid action, record, and observation budgets.'), debug);
  }
  const linked = control?.linkedPanel;
  const resolved = linked && !control?.signal?.aborted ? await resolveLinkedTarget(url, authorizedPost, control?.signal) : undefined;
  if (control?.signal?.aborted) return reportResult(failure(null, includeReplies, cancelled.code, cancelled.message), debug);
  if (resolved && 'issue' in resolved) return reportResult(failure(null, includeReplies, resolved.issue.code, resolved.issue.message), debug);
  const target = resolved?.target ?? parsePostUrl(url);
  const authorized = target !== null && (linked ? authorizedPost === url : parsePostUrl(authorizedPost)?.url === target.url);
  debug?.('preflight', { surface: target?.surface ?? 'unknown', authorized, persistentProfile, ...(linked && { linkedPanel: true }) });
  if (linked && target) control?.progress?.('navigation', { phase: 'resolved', surface: target.surface,
    group: target.url.includes('/groups/'), share: url.includes('/share/') });
  if (!target) return reportResult(failure(null, includeReplies, 'invalid_target', 'The URL is not a recognized Facebook post permalink.'), debug);
  if (!authorized) {
    return reportResult(failure(null, includeReplies, 'authorization_required', 'Provide the exact post permalink you are authorized to collect.'), debug);
  }
  const run = async (context: BrowserContext, page: Page) => {
    debug?.('navigation', { phase: 'opening_post', timeoutMs: 15_000 });
    let blockedNavigation: CollectionResult | undefined;
    if (linked) {
      // Playwright routes see only the first request of a redirect chain.
      // Guard each main document hop before Chromium sends it. Do not inspect subresource data.
      const session = await context.newCDPSession(page);
      const { frameTree } = await session.send('Page.getFrameTree');
      session.on('Fetch.requestPaused', ({ frameId, requestId, request }) => {
        if (frameId === frameTree.frame.id) {
          blockedNavigation ??= checkPage(request.url, target, includeReplies, false, debug, true);
        }
        const pending = blockedNavigation
          ? session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
          : session.send('Fetch.continueRequest', { requestId });
        void pending.catch(() => undefined);
      });
      await session.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] });
    }
    await context.route('**/*', async route => {
      const request = route.request();
      if (!request.isNavigationRequest()) return route.continue();
      // A new window can start navigating before Chromium creates its frame.
      const frame = (() => { try { return request.frame(); } catch { return null; } })();
      if (!frame) return route.abort();
      if (frame.parentFrame()) return route.continue();
      if (frame !== page.mainFrame()) return route.abort();
      const invalid = checkPage(request.url(), target, includeReplies, false, debug, linked);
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

function checkPage(url: string, target: PostTarget, includeReplies: boolean, fixture: boolean, debug?: DebugLog, linked = false): CollectionResult | undefined {
  if (fixture && url === target.url) return undefined;
  const current = parsePostUrl(url);
  if (!fixture && (linked ? parseLinkedTarget(url)?.url === target.url
    : current?.surface === target.surface && current.id === target.id)) return undefined;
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
  const { includeReplies, maxActions } = options;
  const progress = run?.progress;
  const inspect = run?.inspectControls;
  const panel = run?.linkedPanel && !adapter ? await page.evaluateHandle(createPanelSession, { target, includeReplies }) : undefined;
  const controls = !inspect && allowActions && maxActions > 0 ? new PlaywrightCommentControls(page, target, includeReplies) : undefined;
  const startProbe = () => page.evaluateHandle(inspectControlClicks, target);
  let probe: Awaited<ReturnType<typeof startProbe>> | undefined;
  let latest: Snapshot | undefined;
  let sawThread = false;
  let previousDiagnostic = '';
  let previousControls = '';
  let idleSince = 0;
  let lastPanel = '';
  let outstandingLoad = false;
  let countGap = false;
  const provider: CollectionProvider = {
    checkTarget: () => (blockedNavigation() ?? checkPage(page.url(), target, includeReplies, fixture, debug, run?.linkedPanel))?.issues[0],
    async observe() {
      latest = adapter
        ? await page.evaluate(adapter.read, { adapter: adapter.layout, postId: target.id, includeReplies })
        : await page.evaluate(readFacebookThread, { target, includeReplies, panel });
      if (debug || (panel && progress)) {
        const reasons = { ambiguous: 0, translated: 0, truncated: 0, sticker: 0, gif: 0, image: 0 };
        for (const omission of latest.omissions ?? []) reasons[omission.reason]++;
        const fields = {
          state: latest.state,
          signal: latest.accessSignal ?? (latest.nonmodalPasswordBanner ? 'nonmodal_banner_password_field' : 'none'),
          recognizedRecords: latest.records.length,
          skippedCandidates: latest.skipped.top_level + latest.skipped.reply,
          ...(panel && { phase: 'extraction', ...reasons }),
        };
        const signature = JSON.stringify(fields);
        if (signature !== previousDiagnostic) {
          debug?.('observation', fields);
          if (panel && progress !== debug) progress?.('observation', fields);
        }
        previousDiagnostic = signature;
      }
      if (latest.state === 'access_denied') {
        const issue = latest.accessSignal ? accessIssue(latest.accessSignal)
          : { code: 'access_denied', message: 'The browser displayed an access restriction.' };
        return { state: 'failed', issue };
      }
      if (latest.state === 'post_mismatch') {
        return { state: 'failed', issue: { code: 'post_mismatch', message: 'The rendered post did not match the requested post.' } };
      }
      if (inspect) {
        if (!probe) {
          probe = await startProbe();
          inspect('observation', { phase: 'control_probe_ready', action: 'Click Comments, then click Load more once if available.' });
        }
        const clicks = await probe.evaluate(handle => handle.drain());
        const moved = provider.checkTarget();
        if (moved) return { state: 'failed', issue: moved };
        for (const shape of clicks) inspect('observation', { phase: 'operator_control', ...shape });
      }
      if (latest.state === 'recognized') {
        sawThread = true;
        return { state: 'recognized', postRef: target.url, batch: latest };
      }
      return { state: 'unrecognized_layout' };
    },
  };
  if (adapter) {
    provider.plan = async (_, actions) => {
      if (sawThread && latest?.state !== 'recognized') {
        return { stop: { code: 'unrecognized_layout', message: 'The recognized thread disappeared before collection finished.' } };
      }
      if (!latest?.canLoad) return sawThread && actions === 0 ? { settled: true } : {};
      if (actions >= maxActions) return { stop: actionLimit };
      const layout = adapter.layout;
      const root = page.locator(layout.root).and(page.locator(`[${layout.postIdAttribute}="${target.id}"]`));
      const button = root.locator(layout.thread).locator(layout.loadControl).filter({ visible: true });
      return { action: { kind: 'load_comments', perform: timeout => button.click({ timeout }) } };
    };
  } else if (controls) {
    provider.plan = async (collected, actions) => {
      if (actions >= maxActions) return { stop: actionLimit };
      if (panel && sawThread) {
        if (latest?.state !== 'recognized') return {};
        const { kind, diagnostics } = await panel.evaluate(session => session.plan());
        outstandingLoad = Number(diagnostics.loaders) > 0;
        countGap = Number(diagnostics.displayed) >= 0 && Number(diagnostics.displayedTotal) > Number(diagnostics.displayed);
        const scan = { phase: 'panel_scan', ...diagnostics, eligibleAction: kind ?? 'none', collected };
        const signature = JSON.stringify(scan);
        if (signature !== lastPanel) {
          debug?.('observation', scan);
          if (progress !== debug) progress?.('observation', scan);
          lastPanel = signature;
          idleSince = performance.now();
        }
        if (!kind) {
          if (!diagnostics.busy && performance.now() - idleSince >= (fixture ? 600 : 6000)) {
            return { stop: { code: 'collection_stalled', message: 'No new records or eligible comment controls appeared during the idle window. Coverage remains unverified.' } };
          }
          return {};
        }
        return { action: { kind, perform: async () => {
          if (provider.checkTarget() || run?.signal?.aborted || !await panel.evaluate(session => session.perform())) {
            throw new Error('Changed panel');
          }
        } } };
      }
      const { next, diagnostics } = await controls.next(collected, latest?.state === 'recognized');
      const scan = { phase: 'control_scan', ...diagnostics, eligibleAction: next?.kind ?? 'none' };
      const signature = JSON.stringify(scan);
      if (signature !== previousControls) {
        debug?.('observation', scan);
        if (progress !== debug) progress?.('observation', scan);
        previousControls = signature;
      }
      return next ? {
        action: { kind: next.kind, perform: async timeout => {
          if (panel && diagnostics.verifiedReelOpener) {
            await panel.evaluate((session, button) => session.arm(button as Element), next.element);
          }
          try {
            const clickBudget = panel && next.kind === 'open_comments' ? 2500 : 750;
            await next.element.click({ timeout: Math.min(clickBudget, timeout) });
          } catch (error) {
            const event = { phase: 'action_failed', kind: next.kind,
              reason: error instanceof Error && error.name === 'TimeoutError' ? 'action_timeout' : 'element_unavailable' };
            debug?.('observation', event);
            if (progress !== debug) progress?.('observation', event);
            throw error;
          }
        } },
      } : {};
    };
  }
  try {
    const result = await collectFromProvider(provider, target, options, {
      pollMs: fixture ? 25 : 250,
      actionSettleMs: controls ? (fixture ? 100 : 750) : 0,
    }, run?.signal, progress, debug);
    if (outstandingLoad && result.issues[0]?.code === 'collection_stalled') {
      result.coverage.topLevel.state = 'incomplete';
      result.issues.push({ code: 'more_comments_visible', message: 'A comment loading control remained in the panel when progress stopped.' });
    }
    if (countGap && result.issues[0]?.code === 'collection_stalled') {
      result.issues.push({ code: 'displayed_count_gap', message: 'Facebook displayed fewer items than its counter total. The eligible count is unknown.' });
    }
    if (progress && progress !== debug) reportResult(result, progress);
    return result;
  } finally {
    if (probe) {
      await probe.evaluate(handle => handle.stop()).catch(() => undefined);
      await probe.dispose();
    }
    await controls?.dispose();
    await panel?.dispose();
  }
}
