import type { CoverageState, Snapshot, Surface } from '../contracts.ts';

export interface LayoutAdapter {
  root: string;
  postIdAttribute: string;
  thread: string;
  record: string;
  idAttribute: string;
  parentAttribute: string;
  body: string;
  loadControl: string;
}

interface ReaderInput {
  adapter: LayoutAdapter;
  postId: string;
  includeReplies: boolean;
}

export interface BrowserAdapter {
  layout: LayoutAdapter;
  read: (input: ReaderInput) => Snapshot;
}

// These adapters describe synthetic markup only. No live Facebook selectors are registered.
const fixtureLayouts: Partial<Record<Surface, LayoutAdapter>> = {
  regular: {
    root: 'main[data-post]', postIdAttribute: 'data-post',
    thread: 'section[data-top]', record: 'article[data-record]',
    idAttribute: 'data-record', parentAttribute: 'data-parent', body: '[data-body]', loadControl: 'button[data-more]:enabled',
  },
  photo: {
    root: '[role="dialog"][data-media]', postIdAttribute: 'data-media',
    thread: '[role="list"][data-top]', record: '[role="listitem"][data-item]',
    idAttribute: 'data-item', parentAttribute: 'data-in-reply-to', body: '[data-caption]', loadControl: 'button[data-more]:enabled',
  },
};

export function fixtureAdapterFor(surface: Surface): BrowserAdapter | undefined {
  const layout = fixtureLayouts[surface];
  return layout ? { layout, read: readFixtureThread } : undefined;
}

// Standalone by design: Playwright serializes this function into the browser.
export function readFixtureThread({ adapter, postId, includeReplies }: ReaderInput): Snapshot {
  const snapshot: Snapshot = {
    state: 'unrecognized_layout', records: [], skipped: { top_level: 0, reply: 0 },
    top: 'unknown', replies: includeReplies ? 'unknown' : 'excluded', canLoad: false,
  };
  if (document.querySelector('[data-access-denied]')) {
    snapshot.state = 'access_denied';
    return snapshot;
  }
  const roots = [...document.querySelectorAll(adapter.root)];
  const matches = roots.filter(root => root.getAttribute(adapter.postIdAttribute) === postId);
  if (roots.length && !matches.length) snapshot.state = 'post_mismatch';
  if (matches.length !== 1) return snapshot;
  const threads = matches[0].querySelectorAll(adapter.thread);
  if (threads.length !== 1) return snapshot;
  const thread = threads[0];
  const coverage = (attribute: string): CoverageState => {
    const state = thread.getAttribute(attribute);
    if (state === 'complete') return 'complete';
    return state === 'pending' ? 'incomplete' : 'unknown';
  };
  snapshot.state = 'recognized';
  snapshot.top = coverage('data-top');
  if (includeReplies) snapshot.replies = coverage('data-replies');
  snapshot.canLoad = [...thread.querySelectorAll(adapter.loadControl)].filter(control =>
    control.getClientRects().length && getComputedStyle(control).visibility === 'visible').length === 1;

  for (const record of thread.querySelectorAll(adapter.record)) {
    if (!record.getClientRects().length || getComputedStyle(record).visibility !== 'visible') continue;
    const ancestor = record.parentElement?.closest(adapter.record);
    const ancestorId = ancestor && thread.contains(ancestor) ? ancestor.getAttribute(adapter.idAttribute) : null;
    const explicitParent = record.getAttribute(adapter.parentAttribute);
    const parentId = explicitParent ?? ancestorId;
    const kind = explicitParent !== null || (ancestor && thread.contains(ancestor)) ? 'reply' : 'top_level';
    if (kind === 'reply' && !includeReplies) continue;
    const sourceId = record.getAttribute(adapter.idAttribute);
    const bodies = [...record.querySelectorAll<HTMLElement>(adapter.body)]
      .filter(body => body.closest(adapter.record) === record && body.getClientRects().length
        && getComputedStyle(body).visibility === 'visible');
    const text = bodies.length === 1 ? bodies[0].innerText : '';
    if (!sourceId || sourceId === parentId || (explicitParent && ancestorId && explicitParent !== ancestorId)
        || !text.trim() || record.hasAttribute('data-truncated')
        || bodies[0]?.querySelector(adapter.record)) {
      snapshot.skipped[kind]++;
      continue;
    }
    snapshot.records.push({ sourceId, parentId: parentId || null, kind, text });
  }
  return snapshot;
}
