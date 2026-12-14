import type { CollectionResult, Issue } from '../../facebook-collector/src/contracts.ts';
import { getSyntheticFixture } from './synthetic-fixtures.ts';

export type ClassificationLabel = 'actionable' | 'other';
export type AnalysisSource = 'model' | 'synthetic_demo' | 'none';
export type AnalysisStatus = 'complete' | 'failed' | 'unavailable';
export type TopicAvailability = 'available' | 'insufficient_input' | 'failed' | 'unavailable';

export interface AnalysisRequest {
  schemaVersion: 1;
  batch: CollectionResult;
  scope: {
    // Independent of collection scope; defaults to false pending research approval.
    includeRepliesInAnalysis: boolean;
  };
  // Present only when using the registered in-memory synthetic batch.
  fixtureId?: string;
}

export interface CommentClassification {
  commentRef: string;
  label: ClassificationLabel;
  // Optional score when supported by the model contract; never assumed calibrated unless flagged.
  confidence?: number;
}

export interface DiscoveredTopic {
  topicId: string;
  label: string;
  keywords: string[];
  commentRefs: string[];
}

export interface TopicAnalysis {
  status: TopicAvailability;
  reason?: string;
  overlappingAssignments: boolean;
  items: DiscoveredTopic[];
  unassignedCommentRefs: string[];
}

export interface AnalysisCounts {
  collected: number;
  analyzed: number;
  actionable: number;
  other: number;
  excludedByScope: number;
  unprocessed: number;
  actionableRate: number | null;
}

export interface AnalysisResult {
  schemaVersion: 1;
  postRef: string | null;
  source: AnalysisSource;
  providerVersion: string;
  scope: {
    includeRepliesInAnalysis: boolean;
  };
  capabilities: {
    supportsConfidence: boolean;
    confidenceCalibrated: boolean;
  };
  status: AnalysisStatus;
  counts: AnalysisCounts;
  classifications: CommentClassification[];
  topics: TopicAnalysis;
  issue?: Issue;
}

export interface AnalysisProvider {
  readonly id: string;
  analyze(request: AnalysisRequest, signal?: AbortSignal): Promise<AnalysisResult>;
}

export function unavailableAnalysis(
  request: AnalysisRequest,
  reason = 'No approved NLP model is connected to classify live Facebook comments yet.',
): AnalysisResult {
  const collected = request.batch.coverage.collected;
  const excludedByScope = request.scope.includeRepliesInAnalysis
    ? 0
    : request.batch.comments.filter(c => c.kind === 'reply').length;
  return {
    schemaVersion: 1,
    postRef: request.batch.postRef,
    source: 'none',
    providerVersion: 'unavailable',
    scope: { includeRepliesInAnalysis: request.scope.includeRepliesInAnalysis },
    capabilities: { supportsConfidence: false, confidenceCalibrated: false },
    status: 'unavailable',
    counts: {
      collected,
      analyzed: 0,
      actionable: 0,
      other: 0,
      excludedByScope,
      unprocessed: collected - excludedByScope,
      actionableRate: null,
    },
    classifications: [],
    topics: {
      status: 'unavailable',
      reason,
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: [],
    },
    issue: { code: 'nlp_unavailable', message: reason },
  };
}

export function failedAnalysis(
  request: AnalysisRequest,
  source: AnalysisSource,
  providerVersion: string,
  code: string,
  message: string,
): AnalysisResult {
  const collected = request.batch.coverage.collected;
  const excludedByScope = request.scope.includeRepliesInAnalysis
    ? 0
    : request.batch.comments.filter(c => c.kind === 'reply').length;
  return {
    schemaVersion: 1,
    postRef: request.batch.postRef,
    source,
    providerVersion,
    scope: { includeRepliesInAnalysis: request.scope.includeRepliesInAnalysis },
    capabilities: { supportsConfidence: false, confidenceCalibrated: false },
    status: 'failed',
    counts: {
      collected,
      analyzed: 0,
      actionable: 0,
      other: 0,
      excludedByScope,
      unprocessed: collected - excludedByScope,
      actionableRate: null,
    },
    classifications: [],
    topics: {
      status: 'unavailable',
      reason: 'Topic modeling could not run because classification did not complete.',
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: [],
    },
    issue: { code, message },
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonNegInt = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const validSources = new Set<AnalysisSource>(['model', 'synthetic_demo', 'none']);
const validStatuses = new Set<AnalysisStatus>(['complete', 'failed', 'unavailable']);
const validTopicStatuses = new Set<TopicAvailability>(['available', 'insufficient_input', 'failed', 'unavailable']);

export function validateAnalysisRequest(request: AnalysisRequest): string | null {
  if (!isRecord(request) || request.schemaVersion !== 1) return 'Unsupported analysis request version.';
  if (!isRecord(request.batch) || request.batch.schemaVersion !== 1) return 'Invalid collection batch version.';
  if (!Array.isArray(request.batch.comments) || !isRecord(request.batch.coverage)) {
    return 'Malformed collection batch payload.';
  }
  if (!isRecord(request.scope) || typeof request.scope.includeRepliesInAnalysis !== 'boolean') {
    return 'Invalid reply analysis scope.';
  }
  if (request.fixtureId !== undefined && (typeof request.fixtureId !== 'string'
      || getSyntheticFixture(request.fixtureId)?.run.result !== request.batch)) {
    return 'Analysis fixture does not match the registered synthetic batch.';
  }
  if (request.batch.status !== 'complete' && request.batch.status !== 'partial') {
    return 'Analysis requires a complete or partial collection batch.';
  }
  if (request.batch.comments.length !== request.batch.coverage.collected) {
    return 'Collection batch count mismatch.';
  }
  const refs = new Set<string>();
  for (const comment of request.batch.comments) {
    if (!isRecord(comment) || typeof comment.commentRef !== 'string' || !comment.commentRef.trim()
        || typeof comment.text !== 'string' || !comment.text.trim()
        || (comment.kind !== 'top_level' && comment.kind !== 'reply') || refs.has(comment.commentRef)) {
      return 'Invalid or duplicate analysis input comment.';
    }
    refs.add(comment.commentRef);
  }
  return null;
}

export function validateAnalysisResult(
  result: AnalysisResult,
  request: AnalysisRequest,
): string | null {
  const reqErr = validateAnalysisRequest(request);
  if (reqErr) return reqErr;
  if (!isRecord(result) || result.schemaVersion !== 1) return 'Unsupported analysis result version.';
  if (typeof result.providerVersion !== 'string' || !result.providerVersion.trim()) {
    return 'Missing analysis provider version.';
  }
  if (!validSources.has(result.source)) return 'Unsupported analysis source.';
  if (!validStatuses.has(result.status)) return 'Unsupported analysis status.';
  if (result.postRef !== request.batch.postRef) return 'Analysis post reference does not match the batch.';
  if (!isRecord(result.scope) || result.scope.includeRepliesInAnalysis !== request.scope.includeRepliesInAnalysis) {
    return 'Analysis reply scope does not match the request.';
  }
  // Never permit synthetic demo results to attach to live Facebook batches.
  if (result.source === 'synthetic_demo' && !request.fixtureId) {
    return 'Synthetic demonstration results cannot be applied to live Facebook collections.';
  }
  if (result.source === 'none' && result.status === 'complete') {
    return 'Complete analysis must come from a provider.';
  }

  // Validate capabilities and reject inconsistent confidence flags.
  if (!isRecord(result.capabilities)
      || typeof result.capabilities.supportsConfidence !== 'boolean'
      || typeof result.capabilities.confidenceCalibrated !== 'boolean') {
    return 'Malformed analysis capability flags.';
  }
  if (result.capabilities.confidenceCalibrated && !result.capabilities.supportsConfidence) {
    return 'Calibrated confidence cannot be enabled when confidence scores are unsupported.';
  }

  if (!Array.isArray(result.classifications)) return 'Malformed classifications list.';
  if (!isRecord(result.topics)
      || !validTopicStatuses.has(result.topics.status)
      || typeof result.topics.overlappingAssignments !== 'boolean'
      || !Array.isArray(result.topics.items)
      || !Array.isArray(result.topics.unassignedCommentRefs)) {
    return 'Malformed topic analysis payload.';
  }

  const { counts } = result;
  if (!isRecord(counts)
      || !isNonNegInt(counts.collected)
      || !isNonNegInt(counts.analyzed)
      || !isNonNegInt(counts.actionable)
      || !isNonNegInt(counts.other)
      || !isNonNegInt(counts.excludedByScope)
      || !isNonNegInt(counts.unprocessed)) {
    return 'Invalid analysis count fields.';
  }
  if (counts.collected !== request.batch.coverage.collected) {
    return 'Collected count does not match the input batch.';
  }
  if (counts.actionable + counts.other !== counts.analyzed) {
    return 'Actionable plus other must equal analyzed.';
  }
  if (counts.analyzed + counts.excludedByScope + counts.unprocessed !== counts.collected) {
    return 'Analyzed, excluded, and unprocessed counts must sum to collected.';
  }

  const expectedRate = counts.analyzed > 0 ? counts.actionable / counts.analyzed : null;
  if (expectedRate === null) {
    if (counts.actionableRate !== null) return 'Actionable rate must be null when analyzed is zero.';
  } else if (typeof counts.actionableRate !== 'number'
      || !Number.isFinite(counts.actionableRate)
      || Math.abs(counts.actionableRate - expectedRate) > 1e-6) {
    return 'Actionable rate must be a finite number equal to actionable / analyzed.';
  }

  if (result.status !== 'complete') {
    if (counts.analyzed !== 0
        || result.classifications.length !== 0
        || result.topics.items.length !== 0
        || result.topics.unassignedCommentRefs.length !== 0
        || result.topics.status === 'available') {
      return 'Failed or unavailable analysis must not expose classification counts or topics.';
    }
    if (!isRecord(result.issue)
        || typeof result.issue.code !== 'string' || !result.issue.code.trim()
        || typeof result.issue.message !== 'string' || !result.issue.message.trim()) {
      return 'Failed or unavailable analysis must include a user-safe issue.';
    }
    return null;
  }

  const batchByRef = new Map(request.batch.comments.map(c => [c.commentRef, c]));
  const expectedExcluded = request.scope.includeRepliesInAnalysis
    ? 0
    : request.batch.comments.filter(c => c.kind === 'reply').length;
  if (counts.excludedByScope !== expectedExcluded) {
    return 'Excluded-by-scope count does not match reply analysis scope.';
  }

  const seenRefs = new Set<string>();
  const actionableRefs = new Set<string>();
  let actionableCount = 0;
  let otherCount = 0;
  for (const item of result.classifications) {
    if (!isRecord(item) || typeof item.commentRef !== 'string') {
      return 'Malformed classification entry.';
    }
    const sourceComment = batchByRef.get(item.commentRef);
    if (!sourceComment) return `Classification references unknown comment ${item.commentRef}.`;
    if (seenRefs.has(item.commentRef)) return `Duplicate classification for ${item.commentRef}.`;
    if (!request.scope.includeRepliesInAnalysis && sourceComment.kind === 'reply') {
      return `Excluded reply ${item.commentRef} cannot be classified.`;
    }
    if (item.label !== 'actionable' && item.label !== 'other') {
      return `Invalid label for ${item.commentRef}.`;
    }
    if (item.confidence !== undefined) {
      if (!result.capabilities.supportsConfidence || typeof item.confidence !== 'number'
          || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) {
        return `Invalid confidence score for ${item.commentRef}.`;
      }
    }
    seenRefs.add(item.commentRef);
    if (item.label === 'actionable') {
      actionableCount++;
      actionableRefs.add(item.commentRef);
    } else {
      otherCount++;
    }
  }
  if (seenRefs.size !== counts.analyzed || actionableCount !== counts.actionable || otherCount !== counts.other) {
    return 'Classification records do not reconcile with summary counts.';
  }

  const { topics } = result;
  if (topics.status !== 'available') {
    if (topics.items.length !== 0) return 'Unavailable topic analysis must not include topic groups.';
    if (typeof topics.reason !== 'string' || !topics.reason.trim()) {
      return 'Unavailable topic analysis must provide a reason.';
    }
    const seenUnassigned = new Set<string>();
    for (const ref of topics.unassignedCommentRefs) {
      if (typeof ref !== 'string' || !actionableRefs.has(ref) || seenUnassigned.has(ref)) {
        return 'Invalid unassigned reference in unavailable topic result.';
      }
      seenUnassigned.add(ref);
    }
    return null;
  }

  if (actionableCount === 0 || topics.items.length === 0) {
    return 'Available topics require at least one actionable suggestion and topic group.';
  }

  const topicIds = new Set<string>();
  const assignedRefs = new Set<string>();
  for (const topic of topics.items) {
    if (!isRecord(topic) || typeof topic.topicId !== 'string' || !topic.topicId.trim()
        || topicIds.has(topic.topicId) || typeof topic.label !== 'string' || !topic.label.trim()) {
      return 'Invalid or duplicate topic definition.';
    }
    if (!Array.isArray(topic.keywords) || !topic.keywords.length
        || !topic.keywords.every(kw => typeof kw === 'string' && kw.trim())
        || !Array.isArray(topic.commentRefs) || !topic.commentRefs.length) {
      return `Topic ${topic.topicId} must include valid keywords and supporting comments.`;
    }
    topicIds.add(topic.topicId);
    const localRefs = new Set<string>();
    for (const ref of topic.commentRefs) {
      if (typeof ref !== 'string' || !actionableRefs.has(ref)) {
        return `Topic ${topic.topicId} references non-actionable comment ${String(ref)}.`;
      }
      if (localRefs.has(ref)) return `Topic ${topic.topicId} repeats comment ${ref}.`;
      if (!topics.overlappingAssignments && assignedRefs.has(ref)) {
        return `Non-overlapping topics cannot repeat comment ${ref}.`;
      }
      localRefs.add(ref);
      assignedRefs.add(ref);
    }
  }

  const unassignedSet = new Set<string>();
  for (const ref of topics.unassignedCommentRefs) {
    if (typeof ref !== 'string' || !actionableRefs.has(ref) || assignedRefs.has(ref) || unassignedSet.has(ref)) {
      return `Invalid unassigned actionable reference ${String(ref)}.`;
    }
    unassignedSet.add(ref);
  }
  if (assignedRefs.size + unassignedSet.size !== actionableRefs.size) {
    return 'Assigned plus unassigned topic references must cover all actionable suggestions.';
  }
  return null;
}

export const unavailableAnalysisProvider: AnalysisProvider = {
  id: 'unavailable',
  async analyze(request) {
    return unavailableAnalysis(request);
  },
};
