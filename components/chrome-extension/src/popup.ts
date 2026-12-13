import { routeAccessSignal, accessIssue } from '../../facebook-collector/src/facebook/access.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import { activeTab, collect, targetFor } from './bridge.ts';
import type { Capture } from './content.ts';

const element = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
const form = document.querySelector('form')!;
const status = element('status');
const button = form.querySelector('button')!;
const approved = element<HTMLInputElement>('approved');
const replies = element<HTMLInputElement>('replies');

function show({ result, signal }: Capture) {
  const { coverage } = result;
  status.textContent = result.status === 'failed' ? result.issues[0]?.message ?? 'Collection failed.'
    : result.status === 'partial' ? 'Partial collection' : 'Collection complete';
  element('total').textContent = String(coverage.collected);
  element('top').textContent = `${coverage.topLevel.collected} · ${coverage.topLevel.state}`;
  element('reply').textContent = `${coverage.replies.collected} · ${coverage.replies.state}`;
  element('eligible').textContent = String(coverage.reportedEligibleTotal ?? 'unknown');
  element('counts').hidden = false;
  element('details').hidden = false;
  element('diagnostics').textContent = JSON.stringify({
    schemaVersion: result.schemaVersion,
    status: result.status,
    collected: coverage.collected,
    duplicatesSuppressed: coverage.duplicatesSuppressed,
    skippedCandidates: coverage.skippedCandidates,
    signal: signal ?? 'none',
    issues: result.issues.map(issue => issue.code),
  }, null, 2);
}

async function initialize() {
  const tab = await activeTab();
  const target = targetFor(tab);
  if (tab?.id === undefined || !target) {
    element('target').textContent = 'Open an approved Facebook post and click the toolbar icon again.';
    const signal = tab?.url ? routeAccessSignal(tab.url) : undefined;
    const issue = signal ? accessIssue(signal)
      : { code: tab?.url ? 'invalid_target' : 'tab_access_unavailable', message: 'Chrome did not provide a supported post permalink.' };
    show({ result: failure(null, false, issue.code, issue.message), signal });
    return;
  }
  const tabId = tab.id;
  element('target').textContent = `Active Facebook post · ${target.surface}`;
  form.hidden = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!approved.checked || button.disabled) return;
    button.disabled = true;
    element('counts').hidden = true;
    element('details').hidden = true;
    status.textContent = 'Reading the active post…';
    try {
      show(await collect(tabId, target, replies.checked));
    } finally {
      button.disabled = false;
    }
  });
}

void initialize().catch(() => {
  element('target').textContent = 'Open the harness again from the Facebook tab.';
  show({ result: failure(null, false, 'tab_access_unavailable', 'Chrome could not identify the active tab.') });
});
