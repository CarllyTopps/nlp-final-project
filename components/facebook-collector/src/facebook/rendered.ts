import type { PostTarget, Snapshot } from '../contracts.ts';
import type { createPanelSession } from './panel.ts';

// Browser-side reader. The expected permalink and each comment permalink supply
// independent post identity evidence. No page globals or private requests are used.
export function readFacebookThread({ target, includeReplies, panel }: {
  target: PostTarget;
  includeReplies: boolean;
  panel?: ReturnType<typeof createPanelSession>;
}): Snapshot {
  const snapshot: Snapshot = {
    state: 'unrecognized_layout', records: [], skipped: { top_level: 0, reply: 0 },
    top: 'unknown', replies: includeReplies ? 'unknown' : 'excluded', canLoad: false,
  };
  const visible = (element: Element) =>
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
    && !element.closest('[hidden], [aria-hidden="true"]');
  const modal = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const notices = [...document.querySelectorAll<HTMLElement>(
    'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="alert"], h1',
  )].filter(notice => visible(notice) && !notice.closest('[role="article"]'));
  const labels = notices.flatMap(notice => [
    notice.getAttribute('aria-label') ?? '',
    notice.matches('[role="alert"], h1') ? notice.innerText : '',
    ...[...notice.querySelectorAll<HTMLElement>('h1, h2, [role="heading"]')]
      .filter(heading => visible(heading) && !heading.closest('[role="article"]')).map(heading => heading.innerText),
  ]).map(label => label.trim().replace(/\s+/g, ' '));
  if (labels.some(label => /^(too many requests|rate limit exceeded)[.!]?$/i.test(label))) {
    return { ...snapshot, state: 'access_denied', accessSignal: 'rate_limit_notice' };
  }
  if (labels.some(label => /^(access denied|this (content|page) (is not|isn['’]t) available( right now)?|you don['’]t have permission to view this content)[.!]?$/i.test(label))) {
    return { ...snapshot, state: 'access_denied', accessSignal: 'restriction_notice' };
  }
  for (const input of document.querySelectorAll('input[type="password"]')) {
    const dialog = input.closest(modal);
    const form = input.closest('form');
    if ((!dialog && !form?.closest('main, [role="main"]')) || !visible(input)) continue;
    if (!dialog && input.closest('[role="banner"]')) {
      snapshot.nonmodalPasswordBanner = true;
      continue;
    }
    const action = form?.getAttribute('action');
    const formUrl = action && URL.canParse(action, document.baseURI) ? new URL(action, document.baseURI) : null;
    const loginAction = formUrl?.origin === location.origin && /^\/login(?:\.php|\/|$)/i.test(formUrl.pathname);
    const dialogLabels = dialog ? [dialog.getAttribute('aria-label') ?? '',
      ...[...dialog.querySelectorAll<HTMLElement>('h1, h2, [role="heading"]')].filter(visible).map(heading => heading.innerText)] : [];
    const loginHeading = dialogLabels.some(label => /^(log in|sign in)( to (facebook|continue))?[.!]?$/i.test(label.trim()));
    return { ...snapshot, state: 'access_denied', accessSignal: loginAction || loginHeading ? 'login_prompt' : 'ambiguous_password_field' };
  }

  const verified = panel?.inspect();
  if (verified === 'mismatch') return { ...snapshot, state: 'post_mismatch' };
  if (panel && !verified) return snapshot;
  const container = '[role="article"][aria-label]';
  const isComment = (element: Element) => /^(comment|reply) by\s/i.test(element.getAttribute('aria-label') ?? '');
  const closestComment = (element: Element | null): Element | null => {
    let match = element?.closest(container);
    while (match && !isComment(match)) match = match.parentElement?.closest(container);
    return match ?? null;
  };
  const postIdentity = (url: URL) => {
    const path = url.pathname.replace(/\/$/, '');
    switch (target.surface) {
      case 'regular': return path.match(/^\/[\w.]+\/posts\/([\w]+)$/)?.[1]
        ?? (/^\/(permalink|story)\.php$/.test(path) ? url.searchParams.get('story_fbid') : null);
      case 'photo': return /^\/photo(?:\.php)?$/.test(path) ? url.searchParams.get('fbid') : null;
      case 'video': return path.match(/^\/[\w.]+\/videos\/(\d+)$/)?.[1]
        ?? (/^\/(watch|video\.php)$/.test(path) ? url.searchParams.get('v') : null);
      case 'reel': return path.match(/^\/reel\/(\d+)$/)?.[1];
    }
  };
  const evidence = (record: Element) => {
    const links = new Map<string, { comment: string; reply: string | null }>();
    for (const anchor of record.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (!visible(anchor) || closestComment(anchor) !== record || !URL.canParse(anchor.href)) continue;
      const url = new URL(anchor.href);
      if (url.protocol !== 'https:' || !['facebook.com', 'www.facebook.com', 'm.facebook.com'].includes(url.hostname)
          || (verified ? !verified.links.has(anchor) : postIdentity(url) !== target.id)) continue;
      const comment = url.searchParams.get('comment_id');
      const reply = url.searchParams.get('reply_comment_id');
      if (!comment || (reply && reply === comment)) continue;
      links.set(JSON.stringify([comment, reply]), { comment, reply });
    }
    return links.size === 1 ? links.values().next().value : undefined;
  };

  // innerText omits inline emoji rendered as images. Accept only actual Unicode
  // emoji sequences, never arbitrary alt descriptions or accessibility labels.
  const emoji = new RegExp('^(?:\\p{RGI_Emoji})+$', 'v');
  function readBody(body: HTMLElement): string {
    if (!body.querySelector('img,button,[role="button"]')) return body.innerText;
    let text = '';
    function visit(node: Node) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
        return;
      }
      if (!(node instanceof HTMLElement) || !visible(node) || node.matches('button,[role="button"]')) return;
      if (node instanceof HTMLImageElement) {
        if (emoji.test(node.alt)) text += node.alt;
        return;
      }
      if (node.matches('br')) {
        text += '\n';
        return;
      }
      if (node !== body && node.matches('div,p') && text && !text.endsWith('\n')) text += '\n';
      node.childNodes.forEach(visit);
    }
    visit(body);
    return text;
  }
  snapshot.omissions = [];
  for (const record of (verified?.root ?? document).querySelectorAll(container)) {
    if (!visible(record) || !isComment(record)) continue;
    const id = evidence(record);
    if (!id) continue;
    snapshot.state = 'recognized';
    const parent = closestComment(record.parentElement);
    const parentEvidence = parent ? evidence(parent) : undefined;
    const kind = id.reply || parent || /^reply by\s/i.test(record.getAttribute('aria-label') ?? '')
      ? 'reply' : 'top_level';
    if (kind === 'reply' && !includeReplies) continue;
    const sourceId = id.reply ?? id.comment;
    const parentId = kind === 'reply'
      ? (parentEvidence?.reply ?? parentEvidence?.comment ?? (id.reply ? id.comment : null)) : null;

    const own = (el: Element) => visible(el) && closestComment(el) === record;
    const label = (el: Element) => (el.ariaLabel || (el as HTMLElement).innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const controls = [...record.querySelectorAll('button,[role="button"],a')].filter(own);
    const marked = controls.some(el => /^(see|show|view) original( text| comment)?( \([\p{L}\p{M} .-]+\))?$/iu.test(label(el)))
      || [...record.querySelectorAll('[aria-label],span')].some(el => own(el) && !el.closest('[dir="auto"]')
        && /^(automatically translated|translated by (facebook|meta)( ai)?|translated from [\p{L} -]+)$/iu.test(label(el)));
    const collapsed = controls.some(el => /^(see more|show more)$/i.test(label(el)));
    const bodies = [...record.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]')]
      .filter(body => visible(body) && closestComment(body) === record
        && !body.closest('a, button, [role="button"], [role="toolbar"]')
        && !body.querySelector('[role="article"], a[href*="comment_id"]')
        && ![...body.querySelectorAll('button,[role="button"]')].some(el => visible(el) && !/^(see|show) less$/i.test(label(el)))
        && (body.innerText.trim() || [...body.querySelectorAll('img')].some(img => own(img) && emoji.test(img.alt))));
    const outerBodies = bodies.filter(body => !bodies.some(other => other !== body && other.contains(body)));
    const text = outerBodies.length === 1 ? readBody(outerBodies[0]) : '';
    const translated = panel ? panel.isTranslation(sourceId, text, marked) : marked;
    const ownNestedParent = parentEvidence?.reply ?? parentEvidence?.comment;
    if (translated || collapsed || !text.trim() || sourceId === parentId
        || (id.reply && ownNestedParent && ownNestedParent !== id.comment)) {
      let reason: NonNullable<Snapshot['omissions']>[number]['reason'] = 'ambiguous';
      if (translated) reason = 'translated';
      else if (collapsed) reason = 'truncated';
      else if (!outerBodies.length) {
        const media = [...record.querySelectorAll('img,[role="img"],video')].filter(el =>
          own(el) && !el.closest('[role="toolbar"]') && (!el.closest('button,[role="button"]') || el.clientWidth >= 40)
          && (!el.closest('a') || el.closest('a[href*="/photo"]')));
        const descriptions = media.map(el => el.ariaLabel || el.getAttribute('alt') || '');
        if (descriptions.some(t => /\b(sticker|avatar)\b/i.test(t))) reason = 'sticker';
        else if (descriptions.some(t => /\bgif\b/i.test(t))) reason = 'gif';
        else if (media.some(el => el.matches('img') && (el.closest('a[href*="/photo"]') || /^(photo|image)$/i.test(label(el))))) reason = 'image';
      }
      snapshot.omissions.push({ sourceId, kind, reason });
      snapshot.skipped[kind]++;
      continue;
    }
    snapshot.records.push({ sourceId, parentId, kind, text });
  }
  return snapshot;
}
