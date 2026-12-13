import type { PostTarget } from '../contracts.ts';

export type CommentAction = 'open_comments' | 'load_comments' | 'load_replies';

// Runs inside the browser. Return element identity and intent without performing
// the action. The caller owns deadlines and native interaction.
export function findCommentControl({ target, includeReplies, acted }: {
  target: PostTarget; includeReplies: boolean; acted: Node[];
}) {
  const landmark = 'main, [role="main"], article, [role="article"], [role="dialog"]';
  const thread = '[aria-label="Comments" i]:is(section, [role="region"], dialog, [role="dialog"])';
  const reelDialog = 'dialog[open], [role="dialog"]';
  const visible = (element: Element) => element.getClientRects().length > 0
    && getComputedStyle(element).visibility === 'visible' && !element.closest('[hidden], [inert], [aria-hidden="true"]');
  const expected = new URL(target.url);
  const facebookLink = (link: HTMLAnchorElement) => {
    if (!URL.canParse(link.href)) return null;
    const url = new URL(link.href);
    if (url.protocol !== 'https:' || !['facebook.com', 'www.facebook.com'].includes(url.hostname)
        || url.port || url.username || url.password) return null;
    return url;
  };
  const postLink = (link: HTMLAnchorElement) => {
    const url = facebookLink(link);
    if (!url || url.searchParams.has('comment_id') || url.searchParams.has('reply_comment_id')) return null;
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
  const modal = [...document.querySelectorAll(`${reelDialog}, [role="alertdialog"], [aria-modal="true"]`)].filter(visible);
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
  const verifiedPanels = new Map<Element, boolean>();
  const hasSameReelComments = (region: Element) => {
    const verified = verifiedPanels.get(region);
    if (verified !== undefined) return verified;
    let matched = false;
    for (const link of region.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (!visible(link) || link.closest(`${thread}, ${reelDialog}`) !== region) continue;
      const article = link.closest('[role="article"][aria-label]');
      if (!article || !region.contains(article) || !/^(comment|reply) by\s/i.test(article.getAttribute('aria-label') ?? '')) continue;
      const textBody = link.closest('[dir="auto"]');
      if (textBody && textBody !== article && article.contains(textBody)) continue;
      const url = facebookLink(link);
      if (!url?.searchParams.has('comment_id')) continue;
      const ids = url.searchParams.getAll('comment_id');
      if (!samePost(url) || ids.length !== 1 || !ids[0]) {
        verifiedPanels.set(region, false);
        return false;
      }
      matched = true;
    }
    verifiedPanels.set(region, matched);
    return matched;
  };
  const candidates: { kind: CommentAction; element: HTMLElement }[] = [];
  const diagnostics = {
    openLabels: 0, loadLabels: 0, replyLabels: 0, missingPostScope: 0,
    missingPanelEvidence: 0, blockedOrDisabled: 0, ambiguous: false, alreadyTried: 0, verifiedReelPanel: 0,
  };
  for (const element of document.querySelectorAll<HTMLElement>('button, [role="button"]')) {
    if (!visible(element)) continue;
    const linkedLabel = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/)
      .map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ');
    const name = (linkedLabel || element.getAttribute('aria-label')?.trim()
      || element.innerText.trim() || element.getAttribute('title') || '').trim().replace(/\s+/g, ' ');
    const hasCommentName = /^(comment|comments|open comments|view comments|show comments)$/i.test(name);
    const hasReelCommentCount = target.surface === 'reel'
      && /^(?:\d[\d,.]*[km]? comments?|comments? \(?\d[\d,.]*[km]?\)?)$/i.test(name);
    const kind = hasCommentName || hasReelCommentCount ? 'open_comments'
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
    const postScope = scope ? postScopes.get(scope) : undefined;
    const region = element.closest(thread);
    const panel = region ?? element.closest(reelDialog);
    const reelPanel = kind === 'load_comments' && target.surface === 'reel' && postScope !== false
      && scope && panel && scope.contains(panel) && hasSameReelComments(panel)
      && ![...postScopes].some(([ancestor, matches]) => !matches && ancestor.contains(panel));
    if (!scope || (postScope !== true && !reelPanel)) {
      diagnostics.missingPostScope++;
      continue;
    }
    if (reelPanel) diagnostics.verifiedReelPanel++;
    const panelId = element.getAttribute('aria-controls');
    const controlled = panelId ? document.getElementById(panelId) : null;
    const expanded = element.getAttribute('aria-expanded');
    const opensNewDialog = kind === 'open_comments' && target.surface === 'reel'
      && !element.hasAttribute('aria-controls') && element.getAttribute('aria-haspopup') === 'dialog'
      && (expanded === null || expanded === 'false') && ![...scope.querySelectorAll(thread)].some(visible);
    const hasPanel = kind === 'open_comments'
      ? !region && (opensNewDialog || (expanded === 'false'
        && controlled?.matches(thread) && scope.contains(controlled) && !visible(controlled)))
      : reelPanel || (region && scope.contains(region));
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
