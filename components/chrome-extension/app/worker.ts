import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { resolveShare } from './share.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import type { CollectionResult } from '../../facebook-collector/src/contracts.ts';
import { actionNames, host, type Run, validBatch, validOptions } from './protocol.ts';

const dnr = chrome.declarativeNetRequest;
const ruleIds = [1, 2];
const alarm = 'collection-deadline';
const loopbackHost = { origins: ['http://127.0.0.1/*'] };
const serviceSettingsKey = 'nlpServiceSettings';
const liveAnalysisKey = 'liveAnalysis';
const read = async () => (await chrome.storage.session.get('run')).run as Run | undefined;
const write = (run: Run) => chrome.storage.session.set({ run });
const running = (run?: Run): run is Run => !!run && run.stage !== 'finished';
const allowed = () => chrome.permissions.contains(host);
const panelUrl = chrome.runtime.getURL('index.html');
const isPanelPage = (url?: string) => url === panelUrl || url === panelUrl + '?view=full';
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
void chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

// Serialize transitions (including cancellation and tab events), never the collection loop.
let tail = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>) {
  const task = tail.then(fn);
  tail = task.then(() => {}, () => {});
  return task;
}

async function guard(run: Run) {
  const base = { tabIds: [run.tabId], resourceTypes: [dnr.ResourceType.MAIN_FRAME] };
  await dnr.updateSessionRules({ removeRuleIds: ruleIds, addRules: [
    { id: 1, priority: 1, action: { type: dnr.RuleActionType.BLOCK }, condition: base },
    { id: 2, priority: 2, action: { type: dnr.RuleActionType.ALLOW },
      condition: { ...base, isUrlFilterCaseSensitive: true, urlFilter: '|' + run.target.url + '|' } },
  ] });
}

async function cleanup(run: Run) {
  if (run.documentId) await chrome.tabs.sendMessage(run.tabId, { type: 'cancel', id: run.id },
    { documentId: run.documentId }).catch(() => {});
  const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
  const win = tab && typeof chrome.windows?.get === 'function'
    ? await chrome.windows.get(tab.windowId).catch(() => undefined)
    : undefined;
  // Never close a tab that the user has taken elsewhere.
  const activeInFocusedWindow = Boolean(tab?.active && (win ? win.focused : true));
  const untouched = !run.foreground && !run.activated && !activeInFocusedWindow;
  const currentUrl = tab?.pendingUrl ?? tab?.url;
  if (tab && (untouched || currentUrl === run.target.url || currentUrl === 'about:blank')) {
    await chrome.tabs.remove(run.tabId).catch(() => {});
  }
  await dnr.updateSessionRules({ removeRuleIds: ruleIds });
  await chrome.alarms.clear(alarm);
}

function failed(run: Run, code: string, message: string) {
  return failure(null, run.options.includeReplies, code, message);
}

async function finish(run: Run, result: CollectionResult) {
  run.stage = 'finished';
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
const stop = (run: Run, code: string, message: string) => finish(run, failed(run, code, message));

async function verify(run: Run) {
  const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
  if (!tab || tab.discarded) await stop(run, 'tab_interrupted', 'The background collection tab was closed or discarded before finishing.');
  else if (!await allowed()) await stop(run, 'permission_lost', 'Facebook site access was revoked during collection.');
  else if (Date.now() >= run.deadline) await stop(run, run.stage === 'cancelling' ? 'cancelled' : 'host_timeout',
    run.stage === 'cancelling' ? 'Collection was cancelled before the background tab returned a batch.'
      : 'Collection timed out while waiting on the background tab. Try again or use foreground troubleshooting.');
  else if (tab.url !== run.target.url || (tab.pendingUrl && tab.pendingUrl !== run.target.url)) {
    await stop(run, 'post_mismatch', 'Chrome left the approved post or blocked an off-target navigation. No comments were retained.');
  } else return true;
  return false;
}

async function reconcile(run: Run) {
  if (run.stage === 'opening') {
    const tab = await chrome.tabs.get(run.tabId).catch(() => undefined);
    if (!tab || tab.discarded) await stop(run, 'tab_interrupted', 'The background collection tab was closed or discarded before finishing.');
    else if (!await allowed()) await stop(run, 'permission_lost', 'Facebook site access was revoked during collection.');
    else if (Date.now() >= run.deadline) await stop(run, 'host_timeout', 'The collection tab did not finish loading in time.');
    return;
  }
  if (!await verify(run) || !run.documentId) return;
  const same = await chrome.tabs.sendMessage(run.tabId, { type: 'verify', id: run.id, url: run.target.url },
    { documentId: run.documentId }).catch(() => false);
  if (!same) await stop(run, 'document_changed', 'The original post document is no longer available.');
}

async function inject(run: Run) {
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
  let tab: chrome.tabs.Tab | undefined;
  if (!message.foreground && typeof chrome.windows?.create === 'function') {
    const win = await chrome.windows.create({
      url: 'about:blank',
      state: 'minimized',
      focused: false,
    }).catch(() => undefined);
    tab = win?.tabs?.[0];
    if (tab?.id === undefined) {
      if (win?.id !== undefined) await chrome.windows.remove(win.id).catch(() => {});
      tab = undefined;
    }
  }
  if (!tab) {
    tab = await chrome.tabs.create({ url: 'about:blank', active: message.foreground });
  }
  if (tab.id === undefined) return false;
  const run: Run = {
    id: crypto.randomUUID(), target, options: message.options, tabId: tab.id, foreground: message.foreground,
    automatic: message.automatic, started, deadline: resolvedAt + 15000, stage: 'opening', collected: 0, actions: 0, firstMs: null,
    ...(share && { resolutionMs: resolvedAt - started }),
  };
  try {
    await chrome.storage.session.remove(liveAnalysisKey);
    await write(run);
    await guard(run);
    await chrome.alarms.create(alarm, { when: run.deadline });
    await chrome.tabs.update(run.tabId, { url: target.url });
  } catch {
    await stop(run, 'navigation_failed', 'Chrome could not start a guarded post navigation.');
  }
  return true;
}

async function cancel(run: Run) {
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
    if (sender.url !== run.target.url) {
      await stop(run, 'post_mismatch', 'The reading document changed.');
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
    if (changes.discarded || (changes.url && changes.url !== run.target.url)) {
      await stop(run, 'document_changed', 'The approved document changed or was discarded.');
    } else if (run.documentId && changes.status && run.stage === 'collecting') {
      // A history update can emit loading/complete without replacing the document.
      // Require the originally pinned reader to answer on that exact document.
      const same = await chrome.tabs.sendMessage(id, { type: 'verify', id: run.id, url: run.target.url },
        { documentId: run.documentId }).catch(() => false);
      if (!same) await stop(run, 'document_changed', 'The original post document is no longer available.');
    } else if (changes.status === 'complete' && run.stage === 'opening') {
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      if (tab?.status === 'complete' && tab.url !== 'about:blank') await inject(run);
    }
  });
});
chrome.tabs.onActivated.addListener(({ tabId, windowId }) => void enqueue(async () => {
  const run = await read();
  if (!running(run) || run.tabId !== tabId || run.activated) return;
  const win = typeof chrome.windows?.get === 'function'
    ? await chrome.windows.get(windowId).catch(() => undefined)
    : undefined;
  if (!win || win.focused) await write({ ...run, activated: true });
}));
chrome.windows?.onFocusChanged?.addListener(windowId => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  void enqueue(async () => {
    const run = await read();
    if (!running(run) || run.activated) return;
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
        run.stage === 'cancelling' ? 'Collection was cancelled before the background tab returned a batch.'
          : 'Collection timed out while waiting on the background tab. Try again or use foreground troubleshooting.');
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
