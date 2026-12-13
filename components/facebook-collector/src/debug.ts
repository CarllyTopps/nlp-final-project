import type { Browser, Page } from 'playwright';
import type { CollectionResult } from './contracts.ts';

type Stage = 'preflight' | 'launch' | 'navigation' | 'observation' | 'termination' | 'inspection';
export type DebugLog = (stage: Stage, fields: Record<string, string | number | boolean>) => void;

export const terminalDebugLog: DebugLog = (stage, fields) =>
  console.error('[facebook-collector] %s %s', stage, JSON.stringify(fields));

export function reportResult(result: CollectionResult, debug?: DebugLog): CollectionResult {
  debug?.('termination', {
    status: result.status,
    reason: result.issues[0]?.code ?? 'scope_complete',
    collected: result.coverage.collected,
    ...(result.scope.includeReplies && result.status !== 'failed' && {
      unlinkedReplies: result.comments.filter(c => c.kind === 'reply' && c.parentRef === null).length,
    }),
  });
  return result;
}

type InspectablePage = Pick<Page, 'isClosed'> & { once(event: 'close', listener: () => void): void };

export async function waitForWindowClose(page: InspectablePage): Promise<void> {
  if (!page.isClosed()) {
    await new Promise<void>(resolve => page.once('close', () => resolve()));
  }
}

export async function finishBrowser(browser: Pick<Browser, 'close'>, debug?: DebugLog,
  page?: InspectablePage): Promise<void> {
  if (!debug) {
    await browser.close();
  } else if (page && !page.isClosed()) {
    debug('inspection', { reason: 'collection_stopped', action: 'Close the Chromium window to finish the command.' });
    await waitForWindowClose(page);
  }
}
