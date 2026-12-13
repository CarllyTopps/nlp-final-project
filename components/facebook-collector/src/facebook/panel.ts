import type { PostTarget } from '../contracts.ts';

// Keep the panel, pinned thread key and action history inside the document.
export function createPanelSession({ target, includeReplies }: { target: PostTarget; includeReplies: boolean }) {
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
        const direct = path === expected.pathname.replace(/\/$/, '')
          && [...expected.searchParams].every(([key, value]) => single(u, key) === value);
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
        } else if (!direct) return 'mismatch';
        const key = match ? match[1] + '/' + match[2] : target.url;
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
    const buttons = [...(pane ?? root).querySelectorAll<HTMLElement>('button,[role="button"]')].filter(el => {
      if (!inView(el) || acted.has(el) || el.closest('a,form,[role="alert"],[contenteditable=true],[aria-disabled=true],:disabled')
          || el.closest(panels) !== root || el.closest('[dir="auto"]')?.closest(article)) return false;
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    const name = (el: HTMLElement) => (el.ariaLabel || el.innerText).trim().replace(/\s+/g, ' ');
    const loads = buttons.filter(el => /^(view|show|see|load) (more|previous) comments$/i.test(name(el)));
    if (loads.length === 1) return { kind: 'load_comments', el: loads[0] };
    if (includeReplies) {
      const reply = buttons.find(el => /^(view|show|see|load) (more replies|\d+ repl(?:y|ies)|replies)$/i.test(name(el)));
      if (reply) return { kind: 'load_replies', el: reply };
    }
    if (pane && inView(pane) && pane.scrollHeight > pane.scrollTop + pane.clientHeight + 2) {
      return { kind: 'scroll_comments', el: pane };
    }
  }

  let planned: ReturnType<typeof select>;
  return {
    arm, inspect,
    plan() {
      planned = select();
      return planned?.kind;
    },
    perform() {
      const next = select();
      if (!next || next.el !== planned?.el || next.kind !== planned.kind) return false;
      if (next.kind === 'scroll_comments') next.el.scrollBy({ top: next.el.clientHeight * 0.9, behavior: 'instant' });
      else {
        acted.add(next.el);
        next.el.click();
      }
      return true;
    },
  };
}
