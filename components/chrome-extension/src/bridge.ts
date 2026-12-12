import { parsePostUrl } from '../../facebook-collector/src/contracts.ts';
import type { PostTarget } from '../../facebook-collector/src/contracts.ts';
import { accessIssue, routeAccessSignal } from '../../facebook-collector/src/facebook/access.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import type { Capture, CollectorWorld } from './content.ts';

export async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

export function targetFor(tab: chrome.tabs.Tab | undefined) {
  return tab?.url ? parsePostUrl(tab.url) : null;
}

export async function collect(tabId: number, target: PostTarget, includeReplies: boolean): Promise<Capture> {
  const mismatch = () => ({ result: failure(null, includeReplies, 'post_mismatch', 'Reopen the harness on the confirmed post.') });
  try {
    const before = await activeTab();
    if (before?.id !== tabId || targetFor(before)?.url !== target.url) {
      const signal = before?.id === tabId && before.url ? routeAccessSignal(before.url) : undefined;
      if (!signal) return mismatch();
      const issue = accessIssue(signal);
      return { result: failure(null, includeReplies, issue.code, issue.message), signal };
    }
    const [installed] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'ISOLATED', files: ['collector.js'],
    });
    if (!installed?.documentId) return mismatch();
    const [scan] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [installed.documentId] },
      world: 'ISOLATED',
      func: (approvedUrl: string, replies: boolean) => (globalThis as CollectorWorld).civicLensCapture?.(approvedUrl, replies),
      args: [target.url, includeReplies],
    });
    const after = await activeTab();
    if (after?.id !== tabId || targetFor(after)?.url !== target.url) return mismatch();
    const output = scan?.result;
    if (scan?.documentId !== installed.documentId || output?.result.schemaVersion !== 1
        || output.result.comments.length !== output.result.coverage.collected
        || (output.result.status === 'failed' ? output.result.comments.length !== 0 : output.result.postRef !== target.url)) {
      return { result: failure(null, includeReplies, 'invalid_result', 'The collector returned an unusable response.') };
    }
    return output;
  } catch {
    return { result: failure(null, includeReplies, 'tab_access_unavailable', 'Chrome could not read the tab. Reopen the harness from the post’s toolbar action.') };
  }
}
