export type Surface = 'regular' | 'photo' | 'video' | 'reel';
export type CommentKind = 'top_level' | 'reply';
export type CoverageState = 'complete' | 'incomplete' | 'unknown' | 'excluded';

export interface PostTarget {
  url: string;
  id: string;
  surface: Surface;
}

export interface CollectionOptions {
  includeReplies: boolean;
  observationMs: number;
  maxActions: number;
  maxRecords: number;
}

export const offlineDefaults: CollectionOptions = {
  includeReplies: false,
  observationMs: 15_000,
  maxActions: 5,
  maxRecords: 100,
};

export interface ObservedComment {
  sourceId: string;
  parentId: string | null;
  kind: CommentKind;
  text: string;
}

export type AccessSignal = 'login_route' | 'checkpoint_route' | 'http_401' | 'http_403' | 'http_429'
  | 'login_prompt' | 'restriction_notice' | 'rate_limit_notice' | 'ambiguous_password_field';

export interface CommentObservation {
  records: ObservedComment[];
  skipped: Record<CommentKind, number>;
  // Internal only. A skipped identity can become usable after a panel action.
  omissions?: { sourceId: string; kind: CommentKind; reason: 'translated' | 'truncated' | 'ambiguous' | 'sticker' | 'gif' | 'image' }[];
  top: CoverageState;
  replies: CoverageState;
}

export interface Snapshot extends CommentObservation {
  state: 'recognized' | 'unrecognized_layout' | 'post_mismatch' | 'access_denied';
  canLoad: boolean;
  accessSignal?: AccessSignal;
  nonmodalPasswordBanner?: boolean;
}

export interface Issue {
  code: string;
  message: string;
}

export interface CommentRecord {
  commentRef: string;
  parentRef: string | null;
  kind: CommentKind;
  text: string;
}

export interface CollectionResult {
  schemaVersion: 1;
  postRef: string | null;
  surface: Surface | null;
  scope: { includeReplies: boolean };
  status: 'complete' | 'partial' | 'failed';
  comments: CommentRecord[];
  coverage: {
    collected: number;
    reportedEligibleTotal: number | null;
    duplicatesSuppressed: number;
    skippedCandidates: number;
    topLevel: { state: CoverageState; collected: number };
    replies: { state: CoverageState; collected: number };
  };
  issues: Issue[];
}

export function parsePostUrl(input: string): PostTarget | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !['facebook.com', 'www.facebook.com'].includes(url.hostname)
      || url.port || url.username || url.password) return null;

  const path = url.pathname.replace(/\/$/, '');
  const patterns: Array<[Surface, RegExp]> = [
    ['regular', /^\/[\w.]+\/posts\/(\d+|pfbid[\da-zA-Z]+)$/],
    ['video', /^\/[\w.]+\/videos\/(\d+)$/],
    ['reel', /^\/reel\/(\d+)$/],
  ];
  for (const [surface, pattern] of patterns) {
    const match = path.match(pattern);
    if (match) return { surface, id: match[1], url: `https://www.facebook.com${path}` };
  }
  const queryForms: Array<[Surface, string, string]> = [
    ['photo', '/photo', 'fbid'],
    ['video', '/watch', 'v'],
    ['video', '/video.php', 'v'],
    ['photo', '/photo.php', 'fbid'],
    ['regular', '/permalink.php', 'story_fbid'],
    ['regular', '/story.php', 'story_fbid'],
  ];
  for (const [surface, route, param] of queryForms) {
    const ids = url.searchParams.getAll(param);
    const idPattern = surface === 'regular' ? /^(?:\d+|pfbid[\da-zA-Z]+)$/ : /^\d+$/;
    if (path === route && ids.length === 1 && idPattern.test(ids[0])) {
      const owners = url.searchParams.getAll('id');
      if (surface === 'regular' && (owners.length !== 1 || !/^\d+$/.test(owners[0]))) return null;
      const ending = route.endsWith('.php') ? '' : '/';
      const owner = surface === 'regular' ? `&id=${owners[0]}` : '';
      return { surface, id: ids[0], url: `https://www.facebook.com${route}${ending}?${param}=${ids[0]}${owner}` };
    }
  }
  return null;
}
