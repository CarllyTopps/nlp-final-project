import type { PostTarget, Snapshot } from '../contracts.ts';

// Browser-side reader. The expected permalink and each comment permalink supply
// independent post identity evidence. No page globals or private requests are used.
export function readFacebookThread({ target, includeReplies }: {
  target: PostTarget;
  includeReplies: boolean;
}): Snapshot {
  const snapshot: Snapshot = {
    state: 'unrecognized_layout', records: [], skipped: { top_level: 0, reply: 0 },
    top: 'unknown', replies: includeReplies ? 'unknown' : 'excluded', canLoad: false,
  };
  const visible = (element: Element) =>
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible'
    && !element.closest('[hidden], [aria-hidden="true"]');
  if ([...document.querySelectorAll('[role="dialog"] input[type="password"], main form input[type="password"]')].some(visible)) {
    snapshot.state = 'access_denied';
    return snapshot;
  }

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
          || postIdentity(url) !== target.id) continue;
      const comment = url.searchParams.get('comment_id');
      const reply = url.searchParams.get('reply_comment_id');
      if (!comment || (reply && reply === comment)) continue;
      links.set(JSON.stringify([comment, reply]), { comment, reply });
    }
    return links.size === 1 ? links.values().next().value : undefined;
  };

  for (const record of document.querySelectorAll(container)) {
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

    const bodies = [...record.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]')]
      .filter(body => visible(body) && closestComment(body) === record
        && !body.closest('a, button, [role="button"], [role="toolbar"]')
        && !body.querySelector('button, [role="button"], [role="article"], a[href*="comment_id"]')
        && body.innerText.trim());
    const outerBodies = bodies.filter(body => !bodies.some(other => other !== body && other.contains(body)));
    const collapsed = [...record.querySelectorAll('button, [role="button"]')].some(control =>
      visible(control) && closestComment(control) === record
      && /^(see more|show more)$/i.test((control.getAttribute('aria-label') ?? control.textContent ?? '').trim()));
    const ownNestedParent = parentEvidence?.reply ?? parentEvidence?.comment;
    if (collapsed || outerBodies.length !== 1 || sourceId === parentId
        || (id.reply && ownNestedParent && ownNestedParent !== id.comment)) {
      snapshot.skipped[kind]++;
      continue;
    }
    snapshot.records.push({ sourceId, parentId, kind, text: outerBodies[0].innerText });
  }
  return snapshot;
}
