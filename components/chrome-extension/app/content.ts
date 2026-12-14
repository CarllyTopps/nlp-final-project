import { collectDocument } from '../../facebook-collector/src/browser-provider.ts';
import { accessIssue, statusAccessSignal } from '../../facebook-collector/src/facebook/access.ts';
import { failure } from '../../facebook-collector/src/result.ts';
import type { Run } from './protocol.ts';

let active: string | undefined;
let departed = false;
const controller = new AbortController();

async function runCollector({ id, target, options, automatic }: Run) {
  const send = (type: string, fields = {}) => chrome.runtime.sendMessage({ id, type, ...fields });
  const fail = (code: string, message: string) => failure(null, options.includeReplies, code, message);
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const status = navigation?.responseStatus;
  const gate = status && statusAccessSignal(status);
  if (!status || status < 200 || status >= 300) {
    const issue = gate ? accessIssue(gate) : { code: 'navigation_failed', message: 'Could not verify the document response.' };
    return send('finish', { result: fail(issue.code, issue.message) });
  }
  const result = await collectDocument(target, options, controller.signal, (_, fields) => {
    const { collected, actions, action } = fields;
    void send('progress', { collected, actions, action }).then(ok => {
      if (!ok) controller.abort();
    }).catch(() => controller.abort());
  }, async () => {
    const allowed = await send('authorize').catch(() => false);
    if (allowed === 'cancel') controller.abort();
    return !!allowed;
  }, automatic).catch(() => fail('collector_error', 'The document reader stopped unexpectedly.'));
  if (departed) return;
  if (JSON.stringify(result).length > 2_000_000) {
    return send('finish', { result: fail('result_too_large', 'Reduce the record budget and retry.') });
  }
  return send('finish', { result });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab || !message?.id) return;
  if (message.type === 'collect' && !active) {
    active = message.id;
    respond(true);
    void runCollector(message).catch(() => controller.abort());
  } else if (message.id === active && message.type === 'verify') {
    respond(location.href === message.url && !departed);
  } else if (message.id === active && message.type === 'cancel') {
    controller.abort();
    respond(true);
  }
});
window.addEventListener('pagehide', () => {
  departed = true;
  controller.abort();
  if (active) void chrome.runtime.sendMessage({ type: 'departed', id: active }).catch(() => {});
}, { once: true });
