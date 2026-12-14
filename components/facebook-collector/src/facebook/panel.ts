import type { PostTarget } from '../contracts.ts';

// Keep the panel, pinned thread key and action history inside the document.
export function createPanelSession({ target, includeReplies, album }: {
  target: PostTarget; includeReplies: boolean;
  album?: { matches(region: Element, url: URL): boolean };
}) {
  const expected = new URL(target.url);
  const groupPath = /^\/groups\/([\w.]+)\/(?:permalink|posts)\/(\d+)\/?$/;
  const group = expected.pathname.match(groupPath);
  const photoPost = target.surface === 'photo' ? expected.searchParams.get('set')?.match(/^gm\.(\d+)$/)?.[1] : undefined;
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
    && !el.closest('[hidden], [inert], [aria-hidden="true"]');
  const inView = (el: Element) => {
    const r = el.getBoundingClientRect();
    return visible(el) && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  };
  const players = () => [...document.querySelectorAll('video')].filter(inView);
  const sides = () => [...document.querySelectorAll('[role="complementary"]')].filter(inView);
  let opened: { button: Element; player: Element } | undefined;
  let pinned: string | undefined;
  const acted = new WeakSet<Element>();
  const translations = new Map<string, string>();
  let lastLoad = -1;
  let generation = 0;
  let lastKeys = '';
  const article = '[role="article"][aria-label]';
  const panels = '[role="complementary"], [role="dialog"], section[aria-label="Comments" i], main, [role="main"]';
  const single = (url: URL, key: string) => url.searchParams.getAll(key).length === 1 ? url.searchParams.get(key) : null;

  function arm(button: Element) {
    const video = players();
    if (target.surface !== 'reel' || video.length !== 1 || sides().length || !inView(button)
        || button.getAttribute('aria-expanded') !== 'false'
        || !video[0].closest('main,[role="main"]')?.contains(button)) return;
    opened = { button, player: video[0] };
  }

  function inspect() {
    const links = new Set<HTMLAnchorElement>();
    let root: Element | null = null;
    let thread: string | undefined;
    for (const record of document.querySelectorAll(article)) {
      if (!visible(record) || !/^(comment|reply) by\s/i.test(record.ariaLabel ?? '')) continue;
      const region = record.closest(panels);
      if (!region) continue;
      for (const a of record.querySelectorAll<HTMLAnchorElement>('a[href*="comment_id"]')) {
        if (!visible(a) || a.closest(article) !== record || !URL.canParse(a.href)) continue;
        const body = a.closest('[dir="auto"]');
        if (body && record.contains(body)) continue;
        const u = new URL(a.href);
        if (u.origin !== expected.origin || u.username || u.password || !single(u, 'comment_id')
            || (u.searchParams.has('reply_comment_id') && !single(u, 'reply_comment_id'))) continue;
        const match = u.pathname.match(groupPath);
        const path = u.pathname.replace(/\/$/, '');
        const direct = (path === expected.pathname.replace(/\/$/, '')
          && [...expected.searchParams].every(([key, value]) => single(u, key) === value))
          || (target.surface === 'video' && path === '/reel/' + target.id && !u.searchParams.has('v'));
        const postRoute = /^\/(?:[\w.]+\/(?:posts|videos)\/[\w]+|reel\/\d+|permalink\.php|story\.php|photo(?:\.php)?|video\.php|watch)$/.test(path);
        if (!direct && !match && !postRoute) continue; // e.g. an author's profile link
        if (match) {
          const sameGroup = group && match[1] === group[1] && match[2] === group[2];
          const side = region.matches('[role="complementary"]') && sides().length === 1 && inView(region);
          const samePhoto = side && match[2] === photoPost;
          const video = opened && players();
          const sameReel = side && opened && video?.length === 1 && video[0] === opened.player
            && inView(opened.button) && opened.button.getAttribute('aria-expanded') === 'true'
            && [...region.querySelectorAll('h1,h2,h3,[role="heading"]')].some(h => visible(h) && h.textContent?.trim() === 'Comments');
          if (!sameGroup && !samePhoto && !sameReel) return pinned ? 'mismatch' : null;
        } else if (!direct && !album?.matches(region, u)) return 'mismatch';
        const key = match ? match[1] + '/' + match[2] : direct ? target.url : path;
        if ((pinned && pinned !== key) || (thread && thread !== key) || (root && root !== region)) return 'mismatch';
        thread = key;
        root = region;
        links.add(a);
      }
    }
    if (!root || !thread) return null;
    pinned = thread;
    return { root, links };
  }

  function select() {
    const scope = inspect();
    if (!scope || scope === 'mismatch') return;
    const { root, links } = scope;
    if ([...document.querySelectorAll('dialog[open],[role="alertdialog"],[role="dialog"],[aria-modal=true]')]
      .some(el => visible(el) && !el.contains(root))) return;
    if ([...document.querySelectorAll('input[type="password"]')].some(el => visible(el) && !el.closest('[role="banner"]'))) return;
    // Never scroll the feed, player, or document. Require one pane around all verified links.
    let pane: HTMLElement | undefined;
    const anchors = [...links];
    for (let el = anchors[0].parentElement; el && root.contains(el); el = el.parentElement) {
      if (el.matches('main,[role="main"]') || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) continue;
      if (el.clientHeight && anchors.every(a => el!.contains(a))) {
        pane = el;
        break;
      }
    }
    const keys = anchors.map(a => {
      const u = new URL(a.href);
      return u.searchParams.get('reply_comment_id') || u.searchParams.get('comment_id');
    }).join(',');
    if (keys !== lastKeys) {
      generation++;
      lastKeys = keys;
    }
    const records = new Set(anchors.map(a => a.closest(article)));
    const name = (el: HTMLElement) => (el.ariaLabel || el.innerText).trim().replace(/\s+/g, ' ');
    const region = pane ?? root;
    const counter = [...region.querySelectorAll<HTMLElement>('span,[role="status"],div')].find(el =>
      !el.closest(article) && el.childElementCount <= 3 && /^\d[\d,]*\s+of\s+\d[\d,]*$/i.test(el.textContent?.trim() ?? '') && visible(el));
    const counts = counter?.innerText.trim().replaceAll(',', '').split(/\s+of\s+/i).map(Number);
    const info = {
      displayed: counts?.[0] ?? -1, displayedTotal: counts?.[1] ?? -1, candidates: records.size,
      busy: [...region.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(el => !el.closest(article) && visible(el))
        || region.ariaBusy === 'true',
      blocked: 0, repeated: 0, loaders: 0, numbered: 0, remainingScroll: pane ? Math.max(0, Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight)) : 0,
    };
    diagnostics = info;
    const choices: { kind: string; el: HTMLElement }[] = [];
    for (const el of region.querySelectorAll<HTMLElement>('button,[role="button"]')) {
      if (!visible(el) || el.closest('a,form,[role="alert"],[contenteditable=true]') || el.closest(panels) !== root) continue;
      const owner = el.closest(article);
      const label = name(el);
      const body = el.closest('[dir="auto"]');
      const insideBody = owner && body && owner.contains(body);
      const verifiedOwner = owner && records.has(owner)
        && (includeReplies || (!/^reply by /i.test(owner.ariaLabel ?? '') && !owner.querySelector('a[href*="reply_comment_id"]')));
      const kind = verifiedOwner && /^(see|show|view) original( text| comment)?( \([\p{L}\p{M} .-]+\))?$/iu.test(label) && !insideBody ? 'show_original'
        : verifiedOwner && insideBody && /^(see|show) more$/i.test(label) ? 'expand_text'
        : !owner && /^(view|show|see|load) (?:\d[\d,]* )?(more|previous) comments?$/i.test(label) ? 'load_comments'
        : !insideBody && includeReplies && (!owner || verifiedOwner) && /^(view|show|see|load) (?:\d[\d,]* )?(?:more )?repl(?:y|ies)$/i.test(label) ? 'load_replies'
        : null;
      if (!kind) continue;
      if (kind === 'load_comments') {
        info.loaders++;
        if (/\d/.test(label)) info.numbered++;
      }
      if (kind === 'load_comments' ? lastLoad === generation : acted.has(el)) {
        info.repeated++;
        continue;
      }
      const r = el.getBoundingClientRect();
      if (!inView(el) || el.closest('[aria-disabled=true],:disabled') ||
          !el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
        info.blocked++;
        continue;
      }
      choices.push({ kind, el });
    }
    if (info.busy) return;
    for (const kind of ['show_original', 'expand_text', 'load_comments', 'load_replies']) {
      const matches = choices.filter(choice => choice.kind === kind);
      if (kind === 'load_comments' && matches.length > 1) return;
      if (matches.length) return matches[0];
    }
    if (pane && inView(pane) && pane.scrollHeight > pane.scrollTop + pane.clientHeight + 2) {
      return { kind: 'scroll_comments', el: pane };
    }
  }

  let planned: ReturnType<typeof select>;
  let diagnostics: Record<string, number | boolean>;
  return {
    arm, inspect,
    isTranslation(id: string, text: string, marked: boolean) {
      if (marked) translations.set(id, text);
      return translations.get(id) === text;
    },
    plan() {
      diagnostics = { blocked: 1 };
      planned = select();
      return { kind: planned?.kind, diagnostics };
    },
    perform() {
      const next = select();
      if (!next || next.el !== planned?.el || next.kind !== planned.kind) return false;
      if (next.kind === 'scroll_comments') next.el.scrollBy({ top: next.el.clientHeight * 0.9, behavior: 'instant' });
      else {
        if (next.kind === 'load_comments') lastLoad = generation;
        else acted.add(next.el);
        next.el.click();
      }
      return true;
    },
  };
}
