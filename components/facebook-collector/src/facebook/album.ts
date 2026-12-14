import type { PostTarget } from '../contracts.ts';

// An album viewer can expose its post permalink only when the sidebar timestamp
// receives focus. Never follow this link, or derive an alias from comments alone.
export function albumVerification(target: PostTarget) {
  const expected = new URL(target.url);
  if (target.surface !== 'photo' || !/^a\.\d+$/.test(expected.searchParams.get('set') ?? '')) return;
  const article = '[role="article"][aria-label]';
  const excluded = '[role="article"],[role="feed"],form,[contenteditable=true],[role="alert"]';
  const visible = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
    && !el.closest('[hidden],[inert],[aria-hidden=true]');
  const onScreen = (el: Element) => {
    const r = el.getBoundingClientRect();
    return visible(el) && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  };
  const precedes = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const local = (url: URL) => url.origin === expected.origin && !url.username && !url.password;
  const post = (url: URL) => local(url) && !['fbid', 'story_fbid', 'v', 'redirect_uri', 'next'].some(key => url.searchParams.has(key))
    ? url.pathname.match(/^\/([\w.]+)\/posts\/(pfbid[\da-zA-Z]+|\d+)\/?$/) : null;
  const headerPath = (anchor: HTMLAnchorElement) => {
    const url = new URL(anchor.href);
    return !url.searchParams.has('comment_id') && !url.searchParams.has('reply_comment_id') ? post(url)?.[0] : undefined;
  };

  function candidate() {
    if (location.href !== target.url || [...document.querySelectorAll('dialog[open],[aria-modal=true],[role=dialog],[role=alertdialog]')].some(visible)) return;
    const regions = [...document.querySelectorAll('[role=complementary]')].filter(onScreen);
    if (regions.length !== 1 || regions[0].closest(excluded)) return;
    const root = regions[0];
    const pictures = [...document.images].filter(img => {
      const r = img.getBoundingClientRect();
      return !root.contains(img) && onScreen(img) && r.width >= 170 && r.height >= 170;
    });
    if (pictures.length !== 1) return;
    const first = [...root.querySelectorAll(article)].find(el => visible(el) && /^(comment|reply) by /i.test(el.ariaLabel ?? ''));
    if (!first) return;
    const header = [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(a =>
      visible(a) && !a.closest(excluded) && precedes(a, first) && URL.canParse(a.href));
    const owners = header.filter(a => a.closest('h1,h2,h3,[role=heading]'));
    if (owners.length !== 1 || header.some(headerPath)) return;
    const owner = new URL(owners[0].href);
    if (!local(owner) || !/^\/[\w.]+\/?$/.test(owner.pathname)) return;
    const stamps = header.filter(a => {
      const url = new URL(a.href);
      return local(url) && url.pathname === expected.pathname && !!url.hash && !url.searchParams.has('fbid')
        && !url.searchParams.has('comment_id') && !url.searchParams.has('reply_comment_id') && precedes(owners[0], a);
    });
    if (stamps.length !== 1 || !onScreen(stamps[0])) return;
    const stamp = stamps[0];
    const r = stamp.getBoundingClientRect();
    if (!stamp.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) return;
    return { root, stamp, picture: pictures[0], src: pictures[0].currentSrc, owner: owners[0], name: owner.pathname.split('/')[1] };
  }

  let planned: ReturnType<typeof candidate>;
  let evidence: ReturnType<typeof candidate>;
  let pinned: string | undefined;
  return {
    plan() {
      if (evidence) return false;
      planned = candidate();
      return !!planned;
    },
    focus() {
      const next = candidate();
      if (!next || next.stamp !== planned?.stamp || next.picture !== planned.picture || next.root !== planned.root
          || next.name !== planned.name || next.src !== planned.src) return false;
      evidence = next;
      next.stamp.focus({ preventScroll: true });
      // Inactive tabs in unfocused windows can defer native focus events; trigger
      // non-navigating hover/focus delegation so Facebook hydrates the post href.
      next.stamp.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      next.stamp.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      next.stamp.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      return true;
    },
    matches(region: Element, url: URL) {
      if (!evidence || location.href !== target.url || evidence.root !== region) return false;
      const { picture, src, stamp, owner, name } = evidence;
      if (!picture.isConnected || picture.currentSrc !== src || !onScreen(picture) || !region.contains(stamp)
          || !region.contains(owner) || stamp.closest(excluded) || !URL.canParse(stamp.href) || !URL.canParse(owner.href)
          || !local(new URL(owner.href)) || new URL(owner.href).pathname.replace(/\/$/, '') !== '/' + name) return false;
      const path = headerPath(stamp)?.replace(/\/$/, '');
      const comment = post(url);
      if (!path || !comment || comment[1] !== name || comment[0].replace(/\/$/, '') !== path) return false;
      pinned ??= path;
      return pinned === path;
    },
  };
}
