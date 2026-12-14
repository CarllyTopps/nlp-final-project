import { parsePostUrl } from './contracts.ts';
import type { Issue, PostTarget } from './contracts.ts';
import { accessIssue, routeAccessSignal, statusAccessSignal } from './facebook/access.ts';

const origin = 'https://www.facebook.com';

function facebookUrl(input: string) {
  if (!URL.canParse(input)) return null;
  const url = new URL(input);
  return [origin, 'https://facebook.com'].includes(url.origin) && !url.username && !url.password ? url : null;
}

export function parseLinkedTarget(input: string): PostTarget | null {
  const url = facebookUrl(input);
  if (!url || ['comment_id', 'reply_comment_id', 'next', 'redirect_uri'].some(key => url.searchParams.has(key))) return null;
  const group = url.pathname.match(/^\/groups\/([\w.]+)\/(?:permalink|posts)\/(\d+)\/?$/);
  if (group) return { surface: 'regular', id: group[2], url: origin + '/groups/' + group[1] + '/permalink/' + group[2] + '/' };
  const target = parsePostUrl(input);
  if (target?.surface !== 'photo') return target;
  const sets = url.searchParams.getAll('set');
  const owners = url.searchParams.getAll('idorvanity');
  if (!sets.length && !owners.length) return target;
  if (sets.length === 1 && /^a\.\d+$/.test(sets[0]) && !owners.length) {
    return { ...target, url: target.url + '&set=' + sets[0] };
  }
  if (sets.length !== 1 || !/^gm\.\d+$/.test(sets[0]) || owners.length !== 1 || !/^\d+$/.test(owners[0])) return null;
  return { ...target, url: target.url + '&set=' + sets[0] + '&idorvanity=' + owners[0] };
}

// Only strip known Copy Link decoration. Never treat the share token as a post ID.
export function cleanShare(input: string): string | null {
  const url = facebookUrl(input);
  if (!url || url.hash || !/^\/share\/[prv]\/[a-zA-Z0-9]+\/?$/.test(url.pathname)
      || [...url.searchParams.keys()].some(key => key !== 'mibextid')
      || url.searchParams.getAll('mibextid').length > 1
      || (url.search && !/^[a-zA-Z0-9_-]+$/.test(url.searchParams.get('mibextid') ?? ''))) return null;
  return origin + url.pathname;
}

export type Resolution = { target: PostTarget } | { issue: Issue };

export function shareDestination(status: number, next?: string | null): Resolution {
  const access = statusAccessSignal(status);
  if (access) return { issue: accessIssue(access) };
  if ([301, 302, 303, 307, 308].includes(status) && next && URL.canParse(next, origin)) {
    const dest = new URL(next, origin);
    if (dest.origin === origin && !dest.username && !dest.password) {
      const gate = routeAccessSignal(dest.href);
      if (gate) return { issue: accessIssue(gate) };
      const target = parseLinkedTarget(dest.href);
      if (target) return { target };
    }
  }
  return { issue: { code: 'unresolved_share', message: 'Could not verify a single Facebook post destination. Use its direct permalink.' } };
}

export async function resolveLinkedTarget(input: string, approved: string, signal?: AbortSignal,
  request: typeof fetch = fetch): Promise<Resolution> {
  const url = facebookUrl(input);
  if (!url || input !== approved) {
    return { issue: { code: 'authorization_required', message: 'Authorize the exact input URL before resolution.' } };
  }
  const direct = parseLinkedTarget(input);
  if (direct) return { target: direct };
  if (url.origin !== origin || !/^\/share\/[prv]\/[a-zA-Z0-9]+\/?$/.test(url.pathname) || url.search || url.hash) {
    return { issue: { code: 'invalid_target', message: 'Use a supported permalink or clean Facebook share URL.' } };
  }

  // Node fetch only. Never send the profile, forward a cookie, or follow a Location automatically.
  const timeout = AbortSignal.timeout(10_000);
  const response = await request(url, {
    redirect: 'manual', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => null);
  await response?.body?.cancel().catch(() => undefined);
  return shareDestination(response?.status ?? 0, response?.headers.get('location'));
}
