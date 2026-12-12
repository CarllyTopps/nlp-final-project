import type { AccessSignal, Issue } from '../contracts.ts';

export function routeAccessSignal(url: string): AccessSignal | undefined {
  const location = new URL(url);
  if (!['facebook.com', 'www.facebook.com', 'm.facebook.com'].includes(location.hostname)) return;
  if (/^\/login(?:\.php)?(?:\/|$)/i.test(location.pathname)) return 'login_route';
  if (/^\/(checkpoint|recover)(?:\/|$)/i.test(location.pathname)) return 'checkpoint_route';
}

export function statusAccessSignal(status: number): AccessSignal | undefined {
  switch (status) {
    case 401: return 'http_401';
    case 403: return 'http_403';
    case 429: return 'http_429';
  }
}

export function accessIssue(signal: AccessSignal): Issue {
  switch (signal) {
    case 'login_route':
    case 'http_401':
    case 'login_prompt':
      return { code: 'login_required', message: 'Facebook required authentication. Collection stopped.' };
    case 'http_429':
    case 'rate_limit_notice':
      return { code: 'rate_limited', message: 'Facebook indicated a rate limit. Collection stopped.' };
    case 'ambiguous_password_field':
      return { code: 'possible_false_positive', message: 'A visible password field may indicate an access gate. Collection stopped because the signal was inconclusive.' };
    case 'checkpoint_route':
    case 'http_403':
    case 'restriction_notice':
      return { code: 'access_denied', message: 'Facebook indicated an access restriction or checkpoint. Collection stopped.' };
  }
}
