import type { CommentRecord, Issue, Surface } from '../../facebook-collector/src/contracts.ts';
import type { AnalysisResult, CommentClassification } from './analysis-contract.ts';
import type { Run } from './protocol.ts';

export type ExplorerTab = 'overview' | 'comments' | 'topics';
export type KindFilter = 'all' | 'top_level' | 'reply';
export type LabelFilter = 'all' | 'actionable' | 'other' | 'unanalyzed';

export function formatPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return 'Unavailable';
  return (rate * 100).toFixed(1) + '%';
}

export const actionLabels: Record<string, string> = {
  verify_photo: 'Verifying photo post identity',
  open_comments: 'Opening comment section',
  load_comments: 'Loading more comments',
  load_replies: 'Loading comment replies',
  show_original: 'Switching translated text to original',
  expand_text: 'Expanding truncated comment text',
  scroll_comments: 'Scrolling comment panel',
};

export function formatSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(2) + ' s';
}

export function formatDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 60_000) return (safe / 1000).toFixed(1) + ' s';
  const totalSeconds = Math.round(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatSurface(surface: Surface): string {
  switch (surface) {
    case 'regular': return 'Post';
    case 'photo': return 'Photo';
    case 'video': return 'Video';
    case 'reel': return 'Reel';
  }
}

export function shortPostLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const cleaned = parsed.pathname.replace(/\/$/, '') + parsed.search;
    const text = cleaned.length > 42 ? cleaned.slice(0, 39) + '…' : cleaned;
    return parsed.hostname.replace(/^www\./, '') + text;
  } catch {
    return url;
  }
}

export interface DiagnosticRow {
  label: string;
  value: string;
}

export interface OutcomeSummary {
  tone: 'complete' | 'partial' | 'cancelled' | 'empty' | 'failed';
  badge: string;
  headline: string;
  summary: string;
  guidance: string | null;
  coverageLine: string;
  primaryIssue: Issue | undefined;
  caveats: Issue[];
  diagnostics: DiagnosticRow[];
}

const stopReasons: Record<string, string> = {
  observation_timeout: 'Reached the time limit before all comments could be confirmed; more comments may exist on Facebook.',
  collection_stalled: 'Stopped after no more eligible comments loaded.',
  action_limit: 'Reached the comment loading depth limit before all comments could be confirmed.',
  record_limit: 'Reached the maximum comment limit for this run.',
  cancelled: 'Stopped at your request; comments collected before cancellation were kept.',
  load_action_failed: 'Stopped because a Facebook comment control could not be activated safely.',
  coverage_unknown: 'Collected visible comments; Facebook does not expose a verifiable eligible total.',
};

const failureDetails: Record<string, { headline: string; guidance: string | null }> = {
  login_required: {
    headline: 'Facebook sign-in required',
    guidance: 'Sign in to Facebook in another tab in this Chrome profile, then try again.',
  },
  access_denied: {
    headline: 'Access restricted',
    guidance: 'Verify you have permission to view this post. Do not retry repeatedly through a restriction.',
  },
  rate_limited: {
    headline: 'Temporarily rate limited',
    guidance: 'Facebook signaled a rate limit. Wait before trying another run and do not retry rapidly.',
  },
  possible_false_positive: {
    headline: 'Ambiguous access prompt detected',
    guidance: 'Inspect the post manually in Chrome to confirm whether Facebook displayed an access gate.',
  },
  post_mismatch: {
    headline: 'Could not verify post thread',
    guidance: 'CivicLens discarded unverified comments to avoid mixing posts. Try the post’s direct permalink.',
  },
  document_changed: {
    headline: 'Post page changed during collection',
    guidance: 'The collection tab reloaded or navigated away, so partial records were discarded. Try running again.',
  },
  unrecognized_layout: {
    headline: 'No verifiable comment thread found',
    guidance: 'Check that the post has visible text comments and try again.',
  },
  host_timeout: {
    headline: 'Collection timed out',
    guidance: 'Collection took longer than the wait limit. Try again or increase the maximum wait time under Advanced options.',
  },
  tab_interrupted: {
    headline: 'Collection interrupted',
    guidance: 'Reopen the post and keep its tab open until collection finishes.',
  },
  tab_closed: {
    headline: 'Collection tab was closed',
    guidance: 'Reopen the post and start a new run.',
  },
  permission_lost: {
    headline: 'Facebook site access revoked',
    guidance: 'Re-grant Facebook site access when clicking Analyze to collect comments.',
  },
  cancelled: {
    headline: 'Collection cancelled',
    guidance: 'No comments were retained because collection stopped before a verified batch was ready.',
  },
  result_too_large: {
    headline: 'Batch exceeded session storage limit',
    guidance: 'Open Advanced options, choose a smaller maximum comments limit, and try again.',
  },
};

export function collectionTab(run: Run) {
  if (run.inPlace) return { mode: 'Existing post tab', opening: 'Preparing to read the post in your existing tab' };
  return run.foreground
    ? { mode: 'Foreground tab', opening: 'Loading the post in a new foreground tab' }
    : { mode: 'Background tab', opening: 'Loading the post in a new background tab' };
}

export function summarizeOutcome(run: Run): OutcomeSummary {
  const result = run.result!;
  const primaryIssue = result.issues[0];
  const caveats = result.issues.slice(1);
  const { coverage } = result;
  const replySummary = run.options.includeReplies
    ? `${coverage.replies.collected} ${coverage.replies.collected === 1 ? 'reply' : 'replies'}`
    : 'Replies excluded';
  const eligibleSummary = coverage.reportedEligibleTotal === null
    ? 'Eligible total unknown'
    : `${coverage.reportedEligibleTotal} reported`;
  const coverageLine = `${coverage.topLevel.collected} top-level · ${replySummary} · ${eligibleSummary}`;

  const coverageStateLabel = (state: string) =>
    state === 'incomplete' ? 'partial' : state;

  const diagnostics: DiagnosticRow[] = [
    { label: 'Collection mode', value: `${collectionTab(run).mode} · ${run.automatic ? 'Automatic limits' : 'Custom limits'}` },
    ...(run.resolutionMs !== undefined ? [{ label: 'Share resolved', value: formatSeconds(run.resolutionMs) }] : []),
    { label: 'First comments', value: run.firstMs === null ? 'None observed' : formatSeconds(run.firstMs) },
    { label: 'Total time', value: formatSeconds(run.elapsedMs ?? 0) },
    { label: 'Actions used', value: `${run.actions} / ${run.options.maxActions}` },
    { label: 'Top-level comments', value: `${coverage.topLevel.collected} (${coverageStateLabel(coverage.topLevel.state)})` },
    { label: 'Replies', value: `${coverage.replies.collected} (${coverageStateLabel(coverage.replies.state)})` },
    { label: 'Excluded items', value: String(coverage.skippedCandidates) },
    { label: 'Duplicates removed', value: String(coverage.duplicatesSuppressed) },
    { label: 'Diagnostic codes', value: result.issues.map(i => i.code).join(', ') || 'none' },
  ];

  if (result.status === 'failed') {
    const code = primaryIssue?.code ?? 'collector_error';
    const detail = failureDetails[code] ?? {
      headline: 'Collection stopped',
      guidance: 'Review the diagnostic details below before retrying.',
    };
    return {
      tone: code === 'cancelled' ? 'cancelled' : 'failed',
      badge: code === 'cancelled' ? 'Cancelled' : 'Failed',
      headline: detail.headline,
      summary: primaryIssue?.message ?? 'Collection could not complete.',
      guidance: detail.guidance,
      coverageLine,
      primaryIssue,
      caveats,
      diagnostics,
    };
  }

  if (coverage.collected === 0) {
    return {
      tone: 'empty',
      badge: 'Empty',
      headline: 'No eligible comments collected',
      summary: primaryIssue?.message ?? 'No eligible text comments were found within the collection scope.',
      guidance: 'Check whether comments are media-only, restricted, or collapsed, or try another post.',
      coverageLine,
      primaryIssue,
      caveats,
      diagnostics,
    };
  }

  if (result.status === 'complete') {
    return {
      tone: 'complete',
      badge: 'Complete',
      headline: 'Collection complete',
      summary: 'All eligible comments within the selected scope were collected.',
      guidance: null,
      coverageLine,
      primaryIssue,
      caveats,
      diagnostics,
    };
  }

  const isCancelled = primaryIssue?.code === 'cancelled';
  const summary = (primaryIssue && stopReasons[primaryIssue.code])
    ?? primaryIssue?.message
    ?? 'Collection returned a partial batch; additional comments may exist on Facebook.';
  return {
    tone: isCancelled ? 'cancelled' : 'partial',
    badge: isCancelled ? 'Cancelled' : 'Partial',
    headline: isCancelled ? 'Cancelled — partial batch saved' : 'Partial collection',
    summary,
    guidance: null,
    coverageLine,
    primaryIssue,
    caveats,
    diagnostics,
  };
}

export interface IndexedComment {
  comment: CommentRecord;
  index: number;
  lowerText: string;
  lowerRef: string;
}

export interface CommentIndex {
  items: IndexedComment[];
  byRef: Map<string, number>;
  replyCounts: Map<string, number>;
  unlinkedReplies: number;
}

export function indexComments(comments: CommentRecord[]): CommentIndex {
  const items: IndexedComment[] = new Array(comments.length);
  const byRef = new Map<string, number>();
  const replyCounts = new Map<string, number>();
  let unlinkedReplies = 0;

  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i];
    byRef.set(comment.commentRef, i);
    items[i] = {
      comment,
      index: i,
      lowerText: comment.text.toLowerCase(),
      lowerRef: comment.commentRef.toLowerCase(),
    };
  }
  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i];
    if (comment.kind === 'reply') {
      if (comment.parentRef && byRef.has(comment.parentRef)) {
        replyCounts.set(comment.parentRef, (replyCounts.get(comment.parentRef) ?? 0) + 1);
      } else {
        unlinkedReplies++;
      }
    }
  }
  return { items, byRef, replyCounts, unlinkedReplies };
}

export function buildClassificationMap(
  analysis: AnalysisResult | null,
): Map<string, CommentClassification> {
  const map = new Map<string, CommentClassification>();
  if (!analysis || analysis.status !== 'complete') return map;
  for (const item of analysis.classifications) {
    map.set(item.commentRef, item);
  }
  return map;
}

export function filterIndexedComments(
  index: CommentIndex,
  query: string,
  kind: KindFilter,
  labelFilter: LabelFilter = 'all',
  classifications?: Map<string, CommentClassification>,
  topicRefs?: ReadonlySet<string> | null,
): IndexedComment[] {
  const needle = query.trim().toLowerCase();
  if (!needle && kind === 'all' && labelFilter === 'all' && !topicRefs) return index.items;
  const out: IndexedComment[] = [];
  for (const item of index.items) {
    if (kind !== 'all' && item.comment.kind !== kind) continue;
    if (topicRefs && !topicRefs.has(item.comment.commentRef)) continue;
    if (labelFilter !== 'all' && classifications) {
      const cls = classifications.get(item.comment.commentRef);
      if (labelFilter === 'unanalyzed') {
        if (cls) continue;
      } else if (cls?.label !== labelFilter) {
        continue;
      }
    }
    if (needle && !item.lowerText.includes(needle) && item.lowerRef !== needle) continue;
    out.push(item);
  }
  return out;
}

export const PREVIEW_CHARS = 220;
export const PREVIEW_LINES = 4;

export function needsExpansion(text: string, maxChars = PREVIEW_CHARS, maxLines = PREVIEW_LINES): boolean {
  if (text.split('\n').length > maxLines) return true;
  return Array.from(text).length > maxChars;
}

export function truncateComment(text: string, maxChars = PREVIEW_CHARS, maxLines = PREVIEW_LINES): string {
  const lines = text.split('\n');
  let candidate = lines.length > maxLines ? lines.slice(0, maxLines).join('\n') : text;
  const chars = Array.from(candidate);
  if (chars.length > maxChars) {
    candidate = chars.slice(0, maxChars).join('').replace(/\s+\S*$/, '') || chars.slice(0, maxChars).join('');
  }
  return candidate.trimEnd() + '…';
}
