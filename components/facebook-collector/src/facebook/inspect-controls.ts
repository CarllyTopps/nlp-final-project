import type { PostTarget } from '../contracts.ts';

// This runs in the inspected tab. Keep the queue local and describe control
// structure with fixed categories. Never capture HTML, input values, or names.
export function inspectControlClicks(target: PostTarget) {
  const expected = new URL(target.url);
  const origin = location.origin;
  const path = location.pathname;
  const landmarkSelector = 'main, [role="main"], article, [role="article"], dialog, [role="dialog"]';
  const panelSelector = '[aria-label="Comments" i]:is(section, [role="region"], [role="dialog"])';
  const matchesPost = (url: URL) => url.pathname.replace(/\/$/, '') === expected.pathname.replace(/\/$/, '')
    && [...expected.searchParams].every(([key, value]) => url.searchParams.get(key) === value);
  const classifyLabel = (value: string) => {
    const name = value.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!name) return 'none';
    if (/^(comment|comments|open comments|view comments|show comments)$/.test(name)) return name;
    if (/^(view|show|see|load) (?:\d[\d,]* )?(more|previous) comments?$/.test(name)) return 'load_comment_label';
    if (/^(\d[\d,.]*[km]? comments?|comments? \(?\d[\d,.]*[km]?\)?|\d[\d,.]*[km]?)$/.test(name)) return 'count_label';
    return 'other';
  };
  const tag = (element: Element) => {
    const name = element.tagName.toLowerCase();
    return ['a', 'article', 'button', 'dialog', 'div', 'main', 'path', 'section', 'span', 'svg', 'use'].includes(name) ? name : 'other';
  };
  const capture = (event: MouseEvent) => {
    if (!event.isTrusted || location.origin !== origin || location.pathname !== path
        || ![...expected.searchParams].every(([key, value]) => new URL(location.href).searchParams.get(key) === value)) return;
    if (!(event.target instanceof Element)
        || event.target.closest('form, input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    const element = event.target.closest('button, [role="button"], a, [role="link"], [tabindex]') ?? event.target;
    const references = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/)
      .map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ');
    const labels = [
      ['labelledby', references], ['aria-label', element.getAttribute('aria-label') ?? ''],
      ['text', element instanceof HTMLElement ? element.innerText : ''],
      ['title', element.getAttribute('title') ?? ''],
      ['icon', element.querySelector('svg title')?.textContent ?? ''],
    ];
    const [labelSource, label] = labels.find(([, value]) => value.trim()) ?? ['none', ''];
    const scope = element.closest(landmarkSelector);
    const postLinkInLandmark = scope && [...scope.querySelectorAll<HTMLAnchorElement>('a[href]')].some(link => {
      if (link.closest(landmarkSelector) !== scope || !URL.canParse(link.href)) return false;
      const url = new URL(link.href);
      return url.origin === origin && !url.searchParams.has('comment_id') && matchesPost(url);
    });
    const role = element.getAttribute('role');
    const popup = element.getAttribute('aria-haspopup');
    const expanded = element.getAttribute('aria-expanded');
    const controls = element.getAttribute('aria-controls');
    const controlled = controls ? document.getElementById(controls) : null;
    return {
      clickedTag: tag(event.target), controlTag: tag(element),
      role: role === 'button' || role === 'link' ? role : role ? 'other' : 'implicit_or_none',
      labelSource, labelShape: classifyLabel(label),
      iconLabelShape: classifyLabel(labels[4][1]),
      landmark: scope ? tag(scope) : 'none',
      postLinkInLandmark: Boolean(postLinkInLandmark),
      inNamedPanel: Boolean(element.closest(panelSelector)),
      expanded: expanded === 'true' || expanded === 'false' ? expanded : expanded ? 'other' : 'none',
      popup: popup === 'dialog' ? 'dialog' : popup ? 'other' : 'none',
      hasControls: Boolean(controls),
      controlledPanelFound: Boolean(controlled),
      controlledPanelNamed: Boolean(controlled?.matches(panelSelector)),
      hasTestId: element.hasAttribute('data-testid'),
    };
  };
  const events: NonNullable<ReturnType<typeof capture>>[] = [];
  const listener = (event: MouseEvent) => {
    if (events.length >= 8) return;
    const shape = capture(event);
    if (shape) events.push(shape);
  };
  window.addEventListener('click', listener, { capture: true, passive: true });
  return {
    drain: () => events.splice(0),
    stop: () => window.removeEventListener('click', listener, true),
  };
}
