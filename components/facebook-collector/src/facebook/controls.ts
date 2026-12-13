import type { PostTarget } from '../contracts.ts';

export type CommentAction = 'open_comments' | 'load_comments' | 'load_replies';

// Runs inside the browser. Return element identity and intent without performing
// the action. The caller owns deadlines and native interaction.
export function findCommentControl({ target, includeReplies, acted }: {
  target: PostTarget; includeReplies: boolean; acted: Node[];
}) {
  const landmark = 'main, [role="main"], article, [role="article"], [role="dialog"]';
  const thread = '[aria-label="Comments" i]:is(section, [role="region"], [role="dialog"])';
  const visible = (element: Element) => element.getClientRects().length > 0
    && getComputedStyle(element).visibility === 'visible' && !element.closest('[hidden], [inert], [aria-hidden="true"]');
  const expected = new URL(target.url);
  const postLink = (link: HTMLAnchorElement) => {
    if (!URL.canParse(link.href)) return null;
    const url = new URL(link.href);
    if (url.protocol !== 'https:' || !['facebook.com', 'www.facebook.com'].includes(url.hostname)
        || url.port || url.username || url.password
        || url.searchParams.has('comment_id') || url.searchParams.has('reply_comment_id')) return null;
    const path = url.pathname.replace(/\/$/, '');
    const slugPermalink = /^\/(?:[\w.]+\/(?:posts|videos)\/|reel\/)[\w]+$/.test(path);
    const queryPermalink = /^\/(?:photo(?:\.php)?|watch|video\.php|permalink\.php|story\.php)$/.test(path)
      && ['fbid', 'v', 'story_fbid'].some(key => url.searchParams.has(key));
    return slugPermalink || queryPermalink ? url : null;
  };
  const samePost = (url: URL) => {
    if (url.pathname.replace(/\/$/, '') !== expected.pathname.replace(/\/$/, '')) return false;
    return [...expected.searchParams].every(([key, value]) =>
      url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value);
  };
  const modal = [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')].filter(visible);
  const strongestScope = (element: Element) => {
    for (let scope = element.closest(landmark); scope; scope = scope.parentElement?.closest(landmark) ?? null) {
      if (!scope.matches(thread) && !/^(comment|reply) by\s/i.test(scope.getAttribute('aria-label') ?? '')) return scope;
    }
    return null;
  };
  const postScopes = new Map<Element, boolean>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (!visible(link) || link.closest(thread)) continue;
    const url = postLink(link);
    const scope = url && strongestScope(link);
    if (url && scope) postScopes.set(scope, postScopes.get(scope) !== false && samePost(url));
  }
  const candidates: { kind: CommentAction; element: HTMLElement }[] = [];
  const diagnostics = {
    openLabels: 0, loadLabels: 0, replyLabels: 0, missingPostScope: 0,
    missingPanelEvidence: 0, blockedOrDisabled: 0, ambiguous: false, alreadyTried: 0,
  };
  for (const element of document.querySelectorAll<HTMLElement>('button, [role="button"]')) {
    if (!visible(element)) continue;
    const name = (element.getAttribute('aria-label') ?? element.innerText).trim().replace(/\s+/g, ' ');
    const kind = /^(comments|open comments|view comments|show comments)$/i.test(name) ? 'open_comments'
      : /^(view|show|see|load) (more|previous) comments$/i.test(name) ? 'load_comments'
      : includeReplies && /^(view|show|see|load) (more replies|\d+ repl(?:y|ies)|replies)$/i.test(name) ? 'load_replies'
      : null;
    if (!kind) continue;
    if (kind === 'open_comments') diagnostics.openLabels++;
    else if (kind === 'load_comments') diagnostics.loadLabels++;
    else diagnostics.replyLabels++;
    if (element.closest('a, form, [role="alert"]')
        || element.matches(':disabled, [aria-disabled="true"]') || modal.some(dialog => !dialog.contains(element))) {
      diagnostics.blockedOrDisabled++;
      continue;
    }
    const scope = strongestScope(element);
    if (!scope || postScopes.get(scope) !== true) {
      diagnostics.missingPostScope++;
      continue;
    }
    const region = element.closest(thread);
    const panelId = element.getAttribute('aria-controls');
    const controlled = panelId ? document.getElementById(panelId) : null;
    const hasPanel = kind === 'open_comments'
      ? !region && element.getAttribute('aria-expanded') === 'false'
        && controlled?.matches(thread) && scope.contains(controlled) && !visible(controlled)
      : region && scope.contains(region);
    if (!hasPanel) {
      diagnostics.missingPanelEvidence++;
      continue;
    }
    candidates.push({ kind, element });
  }
  for (const kind of ['open_comments', 'load_comments', 'load_replies'] as const) {
    const matches = candidates.filter(candidate => candidate.kind === kind);
    if (matches.length > 1 && kind !== 'load_replies') {
      diagnostics.ambiguous = true;
      break;
    }
    const next = matches.find(candidate => !acted.includes(candidate.element));
    if (next) return { ...next, diagnostics };
    diagnostics.alreadyTried += matches.length;
  }
  return { kind: null, element: null, diagnostics };
}
