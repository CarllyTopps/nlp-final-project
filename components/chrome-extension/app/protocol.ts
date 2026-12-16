import type { CollectionOptions, CollectionResult, PostTarget } from '../../facebook-collector/src/contracts.ts';

export const host = { origins: ['https://www.facebook.com/*'] };
export const shareGrant = { ...host, permissions: ['webRequest' as const] };
export const actionNames = ['open_comments', 'load_comments', 'load_replies', 'show_original', 'expand_text', 'scroll_comments', 'verify_photo'];
export const limits = { observationMs: 300_000, maxRecords: 2000, maxActions: 500 };
export const defaultCollectionOptions = { observationMs: 90_000, maxRecords: 1000, maxActions: 200 };

export interface ViewHandoff {
  runId: string;
  tab: 'overview' | 'comments' | 'topics';
  kind: 'all' | 'top_level' | 'reply';
  labelFilter: 'all' | 'actionable' | 'other' | 'unanalyzed';
  topicFilterId: string | null;
  focusedTopicId: string | null;
  query: string;
  isDemo: boolean;
  demoFixtureId?: string;
  demoIncludeReplies?: boolean;
}

export interface Run {
  id: string;
  target: PostTarget;
  options: CollectionOptions;
  foreground: boolean;
  inPlace?: boolean;
  automatic?: boolean;
  activated?: boolean;
  tabId: number;
  documentId?: string;
  stage: 'opening' | 'collecting' | 'cancelling' | 'finished';
  started: number;
  deadline: number;
  firstMs: number | null;
  resolutionMs?: number;
  elapsedMs?: number;
  collected: number;
  actions: number;
  action?: string;
  result?: CollectionResult;
}

export function validOptions(value: CollectionOptions) {
  return typeof value?.includeReplies === 'boolean' && only(value, ['includeReplies', ...Object.keys(limits)])
    && (Object.keys(limits) as (keyof typeof limits)[]).every(key =>
    Number.isSafeInteger(value[key]) && value[key] >= (key === 'maxActions' ? 0 : 1) && value[key] <= limits[key]);
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const only = (value: object, fields: string[]) => !!value && Object.keys(value).every(key => fields.includes(key));
const partialIssues = new Set([
  'coverage_unknown', 'cancelled', 'action_limit', 'record_limit', 'observation_timeout', 'load_action_failed',
  'collection_stalled', 'displayed_count_gap', 'more_comments_visible', 'identity_conflict', 'unsupported_media',
  'translated_text', 'truncated_text', 'ambiguous_record',
]);

// The DOM provider cannot establish exhaustive or empty live coverage.
export function validBatch(value: CollectionResult, run: Run) {
  if (value?.schemaVersion !== 1 || !only(value, ['schemaVersion','postRef','surface','scope','status','comments','coverage','issues'])
      || value.scope?.includeReplies !== run.options.includeReplies || !only(value.scope, ['includeReplies'])
      || !Array.isArray(value.comments) || value.comments.length > run.options.maxRecords
      || !Array.isArray(value.issues) || !value.issues.length || !value.issues.every(issue =>
        only(issue, ['code','message']) && typeof issue.message === 'string' && typeof issue.code === 'string'
        && /^[a-z_]{1,64}$/.test(issue.code))) return false;
  const { coverage: c, comments } = value;
  if (!only(c, ['collected','topLevel','replies','duplicatesSuppressed','skippedCandidates','reportedEligibleTotal'])
      || !only(c.topLevel, ['state','collected']) || !only(c.replies, ['state','collected'])
      || c.collected !== comments.length || !count(c.duplicatesSuppressed) || !count(c.skippedCandidates)
      || c.reportedEligibleTotal !== null || !['incomplete','unknown'].includes(c.topLevel.state)
      || !(run.options.includeReplies ? ['incomplete','unknown'] : ['excluded']).includes(c.replies.state)) return false;
  const refs = new Set(comments.map(item => item?.commentRef));
  if (!comments.every((item, i) => only(item, ['commentRef','parentRef','kind','text']) && item.commentRef === 'c' + (i + 1)
      && typeof item.text === 'string' && item.text.trim()
      && (item.kind === 'top_level' ? item.parentRef === null : item.kind === 'reply' && run.options.includeReplies
        && (item.parentRef === null || (refs.has(item.parentRef) && item.parentRef !== item.commentRef))))) return false;
  const replies = comments.filter(item => item.kind === 'reply').length;
  if (c.replies.collected !== replies || c.topLevel.collected !== comments.length - replies) return false;
  return value.status === 'failed' ? comments.length === 0 && value.postRef === null && value.surface === null
    : value.status === 'partial' && value.issues.every(issue => partialIssues.has(issue.code))
      && value.postRef === run.target.url && value.surface === run.target.surface;
}
