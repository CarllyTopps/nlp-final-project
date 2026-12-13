import type { CollectionResult, Issue } from '../../facebook-collector/src/contracts.ts';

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
  // Present only for explicitly registered synthetic demonstration fixtures.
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

const isNonNegInt = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

export function validateAnalysisRequest(request: AnalysisRequest): string | null {
  if (!request || request.schemaVersion !== 1) return 'Unsupported analysis request version.';
  if (!request.batch || request.batch.schemaVersion !== 1) return 'Invalid collection batch version.';
  if (typeof request.scope?.includeRepliesInAnalysis !== 'boolean') return 'Invalid reply analysis scope.';
  if (request.batch.status === 'failed') return 'Cannot analyze a failed collection batch.';
  if (request.batch.comments.length !== request.batch.coverage.collected) {
    return 'Collection batch count mismatch.';
  }
  return null;
}

export function validateAnalysisResult(
  result: AnalysisResult,
  request: AnalysisRequest,
): string | null {
  if (!result || result.schemaVersion !== 1) return 'Unsupported analysis result version.';
  if (result.postRef !== request.batch.postRef) return 'Analysis post reference does not match the batch.';
  if (result.scope?.includeRepliesInAnalysis !== request.scope.includeRepliesInAnalysis) {
    return 'Analysis reply scope does not match the request.';
  }
  // Never permit synthetic demo results to attach to live Facebook batches.
  if (result.source === 'synthetic_demo' && !request.fixtureId) {
    return 'Synthetic demonstration results cannot be applied to live Facebook collections.';
  }
  const { counts } = result;
  if (!counts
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
      || Math.abs(counts.actionableRate - expectedRate) > 1e-6) {
    return 'Actionable rate does not equal actionable / analyzed.';
  }

  if (result.status !== 'complete') {
    if (counts.analyzed !== 0 || result.classifications.length !== 0 || result.topics.items.length !== 0) {
      return 'Failed or unavailable analysis must not expose classification counts or topics.';
    }
    if (!result.issue?.code || !result.issue?.message) {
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
    if (!topics.reason?.trim()) return 'Unavailable topic analysis must provide a reason.';
    return null;
  }

  if (actionableCount === 0 || topics.items.length === 0) {
    return 'Available topics require at least one actionable suggestion and topic group.';
  }

  const topicIds = new Set<string>();
  const assignedRefs = new Set<string>();
  for (const topic of topics.items) {
    if (!topic.topicId || topicIds.has(topic.topicId) || !topic.label.trim()) {
      return 'Invalid or duplicate topic definition.';
    }
    if (!topic.keywords.length || !topic.commentRefs.length) {
      return `Topic ${topic.topicId} must include keywords and supporting comments.`;
    }
    topicIds.add(topic.topicId);
    const localRefs = new Set<string>();
    for (const ref of topic.commentRefs) {
      if (!actionableRefs.has(ref)) {
        return `Topic ${topic.topicId} references non-actionable comment ${ref}.`;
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
    if (!actionableRefs.has(ref) || assignedRefs.has(ref) || unassignedSet.has(ref)) {
      return `Invalid unassigned actionable reference ${ref}.`;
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
