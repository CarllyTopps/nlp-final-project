import { cleanShare, shareDestination, type Resolution } from '../../facebook-collector/src/linked-target.ts';
import { shareGrant } from './protocol.ts';

// Browser manual fetch exposes an opaque redirect. Observe only our own exact,
// credential-free request. Never follow it or ask for headers or response bodies.
export async function resolveShare(url: string): Promise<Resolution> {
  if (cleanShare(url) !== url || !await chrome.permissions.contains(shareGrant)) {
    return { issue: { code: 'permission_lost', message: 'Share verification requires permission. Try a direct permalink.' } };
  }
  const deadline = AbortSignal.timeout(10_000);
  let resolve!: (value: Resolution) => void;
  const destination = new Promise<Resolution>(done => { resolve = done; });
  const onRedirect = (event: chrome.webRequest.OnBeforeRedirectDetails) => {
    if (event.initiator !== location.origin || event.method !== 'GET' || event.tabId !== -1 || event.url !== url) return;
    resolve(shareDestination(event.statusCode, event.redirectUrl));
  };
  const redirects = chrome.webRequest.onBeforeRedirect;
  redirects.addListener(onRedirect, { urls: [url], tabId: -1, types: ['xmlhttprequest'] });
  try {
    deadline.addEventListener('abort', () => resolve(shareDestination(0)), { once: true });
    const response = await fetch(url, {
      redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: deadline,
    });
    await response.body?.cancel();
    if (response.type !== 'opaqueredirect') return shareDestination(response.status);
    const result = await destination;
    return await chrome.permissions.contains(shareGrant) ? result : shareDestination(0);
  } catch {
    return shareDestination(0);
  } finally {
    redirects.removeListener(onRedirect);
  }
}
