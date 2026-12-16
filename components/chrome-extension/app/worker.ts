import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { resolveShare } from './share.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import type { CollectionResult, PostTarget } from '../../facebook-collector/src/contracts.ts';
import { actionNames, host, type Run, validBatch, validOptions } from './protocol.ts';

type WorkerRun = Run & { tabUrl?: string };

const dnr = chrome.declarativeNetRequest;
const ruleIds = [1, 2, 3];
const alarm = 'collection-deadline';
const loopbackHost = { origins: ['http://127.0.0.1/*'] };
const serviceSettingsKey = 'nlpServiceSettings';
const liveAnalysisKey = 'liveAnalysis';
const read = async () => (await chrome.storage.session.get('run')).run as WorkerRun | undefined;
const write = (run: WorkerRun) => chrome.storage.session.set({ run });
const running = (run?: WorkerRun): run is WorkerRun => !!run && run.stage !== 'finished';
const allowed = () => chrome.permissions.contains(host);
const panelUrl = chrome.runtime.getURL('index.html');
const isPanelPage = (url?: string) => url === panelUrl || url === panelUrl + '?view=full';
const facebookOriginPrefix = 'https://www.facebook.com/';
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
void chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

function matchesTarget(candidate: PostTarget | null, target: PostTarget): boolean {
  return !!candidate && candidate.url === target.url && candidate.surface === target.surface && candidate.id === target.id;
}

function matchesRunUrl(url: string | undefined, run: WorkerRun): boolean {
  if (!url) return false;
  if (url === run.target.url) return true;
  if (!run.inPlace) return false;
  if (run.tabUrl && url === run.tabUrl) return true;
  return url.startsWith(facebookOriginPrefix) && matchesTarget(parseLinkedTarget(url), run.target);
}

function stripFragment(url: string): string {
  const hash = url.indexOf('#');
  return hash === -1 ? url : url.slice(0, hash);
}

// DNR interprets *, ^ and | as operators even in an anchored urlFilter.
function literalFilterUrl(url: string): boolean {
  return url.startsWith(facebookOriginPrefix) && !/[^a-zA-Z0-9.:/?&=_~%+-]/.test(url);
}

async function findInPlaceTab(target: PostTarget): Promise<chrome.tabs.Tab | undefined> {
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  if (!activeTab || activeTab.id === undefined || activeTab.discarded || activeTab.status !== 'complete'
      || activeTab.pendingUrl || !activeTab.url || !literalFilterUrl(stripFragment(activeTab.url))) {
    return undefined;
  }
  if (typeof chrome.windows?.get === 'function' && activeTab.windowId !== undefined) {
    const win = await chrome.windows.get(activeTab.windowId).catch(() => undefined);
    if (win && win.type !== 'normal') return undefined;
  }
  if (activeTab.url === target.url || matchesTarget(parseLinkedTarget(activeTab.url), target)) {
    return activeTab;
  }
  return undefined;
}

// Serialize transitions (including cancellation and tab events), never the collection loop.
let tail = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>) {
  const task = tail.then(fn);
  tail = task.then(() => {}, () => {});
  return task;
}

async function guard(run: WorkerRun) {
  const base = { tabIds: [run.tabId], resourceTypes: [dnr.ResourceType.MAIN_FRAME] };
  const allowedUrls = new Set([stripFragment(run.target.url)]);
  if (run.inPlace && run.tabUrl) allowedUrls.add(stripFragment(run.tabUrl));
  if (![...allowedUrls].every(literalFilterUrl)) throw new Error('Unsafe navigation filter');
  const allowRules = [...allowedUrls].map((url, index) => ({
    id: 2 + index,
    priority: 2,
    action: { type: dnr.RuleActionType.ALLOW },
    condition: { ...base, isUrlFilterCaseSensitive: true, urlFilter: '|' + url + '|' },
  }));
  await dnr.updateSessionRules({ removeRuleIds: ruleIds, addRules: [
    { id: 1, priority: 1, action: { type: dnr.RuleActionType.BLOCK }, condition: base },
    ...allowRules,
  ] });
}

async function cleanup(run: WorkerRun) {
  if (run.documentId) await chrome.tabs.sendMessage(run.tabId, { type: 'cancel', id: run.id },
    { documentId: run.documentId }).catch(() => {});
  // Mode A (in-place): never close or remove the user's active tab.
  if (!run.inPlace) {
    const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
    const win = tab && typeof chrome.windows?.get === 'function'
      ? await chrome.windows.get(tab.windowId).catch(() => undefined)
      : undefined;
    // Never close a temporary tab that the user explicitly activated and navigated elsewhere.
    const activeInFocusedWindow = Boolean(tab?.active && (win ? win.focused : true));
    const untouched = !run.foreground && !run.activated && !activeInFocusedWindow;
    const currentUrl = tab?.pendingUrl ?? tab?.url;
    if (tab && (untouched || currentUrl === run.target.url || currentUrl === 'about:blank')) {
      await chrome.tabs.remove(run.tabId).catch(() => {});
    }
  }
  await dnr.updateSessionRules({ removeRuleIds: ruleIds });
  await chrome.alarms.clear(alarm);
}

function failed(run: WorkerRun, code: string, message: string) {
  return failure(null, run.options.includeReplies, code, message);
}

async function finish(run: WorkerRun, result: CollectionResult) {
  run.stage = 'finished';
  delete run.tabUrl;
  run.elapsedMs = Date.now() - run.started;
  run.collected = result.coverage.collected;
  run.result = result;
  try {
    await chrome.storage.session.remove(liveAnalysisKey);
    await write(run);
  } catch {
    run.result = failed(run, 'result_too_large', 'Could not store the result. Try a smaller record budget.');
    run.collected = 0;
    await write(run);
  } finally {
    await cleanup(run);
  }
}
const stop = (run: WorkerRun, code: string, message: string) => finish(run, failed(run, code, message));

async function verify(run: WorkerRun) {
  const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
  if (!tab || tab.discarded) await stop(run, 'tab_interrupted',
    run.inPlace ? 'The active Facebook tab was closed or discarded before finishing.'
      : 'The collection tab was closed or discarded before finishing.');
  else if (!await allowed()) await stop(run, 'permission_lost', 'Facebook site access was revoked during collection.');
  else if (Date.now() >= run.deadline) await stop(run, run.stage === 'cancelling' ? 'cancelled' : 'host_timeout',
    run.stage === 'cancelling' ? 'Collection was cancelled before the collection tab returned a batch.'
      : 'The collection tab did not respond in time. Try again.');
  else if (!matchesRunUrl(tab.url, run) || (tab.pendingUrl && !matchesRunUrl(tab.pendingUrl, run))) {
    await stop(run, run.inPlace ? 'document_changed' : 'post_mismatch',
      run.inPlace ? 'The active tab navigated away from the approved post. No comments were retained.'
        : 'Chrome left the approved post or blocked an off-target navigation. No comments were retained.');
  } else return true;
  return false;
}

async function reconcile(run: WorkerRun) {
  if (run.stage === 'opening') {
    const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
    if (!tab || tab.discarded) await stop(run, 'tab_interrupted',
      run.inPlace ? 'The active Facebook tab was closed or discarded before finishing.'
        : 'The collection tab was closed or discarded before finishing.');
    else if (!await allowed()) await stop(run, 'permission_lost', 'Facebook site access was revoked during collection.');
    else if (Date.now() >= run.deadline) await stop(run, 'host_timeout', 'The collection tab did not finish loading in time.');
    else if (!run.inPlace && tab.status === 'complete' && matchesRunUrl(tab.url, run)) await inject(run);
    return;
  }
  if (!await verify(run) || !run.documentId) return;
  const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
  const expectedUrl = tab && matchesRunUrl(tab.url, run) ? tab.url : run.tabUrl ?? run.target.url;
  const same = await chrome.tabs.sendMessage(run.tabId, { type: 'verify', id: run.id, url: expectedUrl },
    { documentId: run.documentId }).catch(() => false);
  if (!same) await stop(run, 'document_changed', 'The original post document is no longer available.');
}

async function inject(run: WorkerRun) {
  if (!await verify(run)) return;
  try {
    const [installed] = await chrome.scripting.executeScript({
      target: { tabId: run.tabId, frameIds: [0] }, world: 'ISOLATED', files: ['content.js'],
    });
    if (!installed?.documentId || installed.frameId !== 0) throw new Error();
    run.documentId = installed.documentId;
    run.stage = 'collecting';
    run.deadline = Date.now() + run.options.observationMs + 5000;
    await chrome.alarms.create(alarm, { when: run.deadline });
    await write(run);
    if (!await verify(run)) return;
    const ok = await chrome.tabs.sendMessage(run.tabId, { ...run, type: 'collect' }, { documentId: run.documentId });
    if (!ok) throw new Error();
  } catch {
    await stop(run, 'injection_failed', 'Chrome could not start the reader on this document.');
  }
}

async function start(message: { url: string; authorizedUrl: string; foreground: boolean; automatic: boolean; options: Run['options'] }) {
  if (typeof message.url !== 'string' || message.authorizedUrl !== message.url || typeof message.foreground !== 'boolean'
      || typeof message.automatic !== 'boolean'
      || !validOptions(message.options) || !await allowed()) return false;
  const started = Date.now();
  const share = cleanShare(message.url);
  const resolved = share ? await resolveShare(share) : { target: parseLinkedTarget(message.url) };
  if ('issue' in resolved) return resolved;
  const target = resolved.target;
  if (!target || !await allowed()) return false;
  const resolvedAt = Date.now();

  // Mode A: reuse the active tab in place when it is already on the target post (zero new tabs or windows).
  const inPlaceTab = await findInPlaceTab(target);
  if (inPlaceTab?.id !== undefined) {
    const run: WorkerRun = {
      id: crypto.randomUUID(), target, options: message.options, tabId: inPlaceTab.id, foreground: message.foreground,
      automatic: message.automatic, inPlace: true, tabUrl: inPlaceTab.url,
      started, deadline: resolvedAt + 15000, stage: 'opening', collected: 0, actions: 0, firstMs: null,
      ...(share && { resolutionMs: resolvedAt - started }),
    };
    try {
      await chrome.storage.session.remove(liveAnalysisKey);
      await write(run);
      await guard(run);
      await chrome.alarms.create(alarm, { when: run.deadline });
      await inject(run);
    } catch {
      if (run.stage !== 'finished') {
        await stop(run, 'injection_failed', 'Chrome could not start the reader on the active tab.');
      }
    }
    return true;
  }

  // Mode B: create a quiet inactive tab in the current window (zero new OS windows, zero focus steal).
  const tab = await chrome.tabs.create({ url: 'about:blank', active: message.foreground });
  if (tab.id === undefined) return false;
  const run: WorkerRun = {
    id: crypto.randomUUID(), target, options: message.options, tabId: tab.id, foreground: message.foreground,
    automatic: message.automatic, inPlace: false,
    started, deadline: resolvedAt + 15000, stage: 'opening', collected: 0, actions: 0, firstMs: null,
    ...(share && { resolutionMs: resolvedAt - started }),
  };
  try {
    await chrome.storage.session.remove(liveAnalysisKey);
    await write(run);
    await guard(run);
    await chrome.alarms.create(alarm, { when: run.deadline });
    const updated = await chrome.tabs.update(run.tabId, { url: target.url });
    if (updated?.status === 'complete' && matchesRunUrl(updated.url, run)) await inject(run);
  } catch {
    if (run.stage !== 'finished') {
      await stop(run, 'navigation_failed', 'Chrome could not start a guarded post navigation.');
    }
  }
  return true;
}

async function cancel(run: WorkerRun) {
  if (run.documentId) {
    run.stage = 'cancelling';
    run.deadline = Math.min(run.deadline, Date.now() + 5000);
    await write(run);
    await chrome.alarms.create(alarm, { when: run.deadline });
    const ack = await chrome.tabs.sendMessage(run.tabId, { type: 'cancel', id: run.id },
      { documentId: run.documentId }).catch(() => false);
    if (ack) return;
  }
  await stop(run, 'cancelled', 'Collection cancelled before a batch was available.');
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !message?.type) return;
  void enqueue(async () => {
    const run = await read();
    if (isPanelPage(sender.url)) {
      if (message.type === 'start' && !run) return start(message);
      if (!run || run.id !== message.id) return false;
      if (message.type === 'clear' && run.stage === 'finished') await chrome.storage.session.remove(['run', 'handoff', liveAnalysisKey]);
      else if (message.type === 'cancel' && running(run)) await cancel(run);
      else if (message.type === 'reconcile' && running(run)) await reconcile(run);
      else return false;
      return true;
    }

    if (!running(run) || !run.documentId || message.id !== run.id || sender.frameId !== 0
        || sender.tab?.id !== run.tabId || sender.documentId !== run.documentId) return false;
    if (!await verify(run)) return false;
    if (message.type === 'departed') {
      await stop(run, 'document_changed', 'The collection document was unloaded.');
      return false;
    }
    if (!matchesRunUrl(sender.url, run)) {
      await stop(run, run.inPlace ? 'document_changed' : 'post_mismatch', 'The reading document changed.');
      return false;
    }
    if (message.type === 'authorize') return run.stage === 'cancelling' ? 'cancel' : true;
    if (message.type === 'progress') {
      if (!Number.isSafeInteger(message.actions) || message.actions < run.actions || message.actions > run.options.maxActions) return false;
      if (message.action !== undefined) {
        if (!actionNames.includes(message.action)) return false;
        run.action = message.action;
      } else {
        if (!Number.isSafeInteger(message.collected) || message.collected < 0 || message.collected > run.options.maxRecords) return false;
        run.collected = message.collected;
        if (run.collected) run.firstMs ??= Date.now() - run.started;
      }
      run.actions = message.actions;
      await write(run);
      return true;
    }
    if (message.type !== 'finish') return false;
    if (!validBatch(message.result, run)) await stop(run, 'invalid_result', 'The returned batch failed validation.');
    else await finish(run, message.result);
    return true;
  }).then(respond, () => respond(false));
  return true;
});

chrome.tabs.onUpdated.addListener((id, changes) => {
  if (!changes.status && !changes.url && !changes.discarded) return;
  void enqueue(async () => {
    const run = await read();
    if (!running(run) || run.tabId !== id || changes.url === 'about:blank') return;
    if (changes.discarded || (changes.url && !matchesRunUrl(changes.url, run))) {
      await stop(run, 'document_changed', 'The approved document changed or was discarded.');
    } else if (run.documentId && changes.status && run.stage === 'collecting') {
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      const expectedUrl = tab && matchesRunUrl(tab.url, run) ? tab.url : run.tabUrl ?? run.target.url;
      // A history update can emit loading/complete without replacing the document.
      // Require the originally pinned reader to answer on that exact document.
      const same = await chrome.tabs.sendMessage(id, { type: 'verify', id: run.id, url: expectedUrl },
        { documentId: run.documentId }).catch(() => false);
      if (!same) await stop(run, 'document_changed', 'The original post document is no longer available.');
    } else if ((changes.status === 'complete' || changes.url) && run.stage === 'opening' && !run.inPlace) {
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      if (tab?.status === 'complete' && matchesRunUrl(tab.url, run)) await inject(run);
    }
  });
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => void enqueue(async () => {
  const run = await read();
  if (!running(run) || run.tabId !== tabId || run.activated || run.inPlace) return;
  const win = typeof chrome.windows?.get === 'function'
    ? await chrome.windows.get(windowId).catch(() => undefined)
    : undefined;
  if (!win || win.focused) await write({ ...run, activated: true });
}));
chrome.windows?.onFocusChanged?.addListener(windowId => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  void enqueue(async () => {
    const run = await read();
    if (!running(run) || run.activated || run.inPlace) return;
    const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
    if (tab?.windowId === windowId && tab.active) await write({ ...run, activated: true });
  });
});
chrome.tabs.onRemoved.addListener(id => void enqueue(async () => {
  const run = await read();
  if (running(run) && run.tabId === id) await stop(run, 'tab_closed', 'The collection tab was closed.');
}));
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === alarm) void enqueue(async () => {
    const run = await read();
    if (!running(run)) return;
    if (Date.now() >= run.deadline) {
      await stop(run, run.stage === 'cancelling' ? 'cancelled' : 'host_timeout',
        run.stage === 'cancelling' ? 'Collection was cancelled before the collection tab returned a batch.'
          : 'The collection tab did not respond in time. Try again.');
    } else {
      await chrome.alarms.create(alarm, { when: run.deadline });
    }
  });
});
chrome.permissions.onRemoved.addListener(() => void enqueue(async () => {
  if (!await chrome.permissions.contains(loopbackHost)) {
    await chrome.storage.session.remove([serviceSettingsKey, liveAnalysisKey]);
  }
  if (await allowed()) return;
  const run = await read();
  if (running(run)) await stop(run, 'permission_lost', 'Facebook site access was revoked.');
  else await chrome.storage.session.remove(['run', 'handoff', liveAnalysisKey]);
}));
