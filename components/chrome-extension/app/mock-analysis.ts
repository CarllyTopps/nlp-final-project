import {
  failedAnalysis,
  unavailableAnalysis,
  validateAnalysisRequest,
  validateAnalysisResult,
  type AnalysisProvider,
  type AnalysisRequest,
  type AnalysisResult,
  type DiscoveredTopic,
} from './analysis-contract.ts';
import { getSyntheticFixture } from './synthetic-fixtures.ts';

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Analysis cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Deterministic mock provider keyed strictly to registered synthetic fixtures.
// Never uses keyword heuristics and never classifies live Facebook comments.
export function createMockAnalysisProvider(delayMs = 350): AnalysisProvider {
  return {
    id: 'mock-synthetic-v1',
    async analyze(request: AnalysisRequest, signal?: AbortSignal): Promise<AnalysisResult> {
      const reqError = validateAnalysisRequest(request);
      if (reqError) {
        return failedAnalysis(request, 'synthetic_demo', 'mock-v1-fixture', 'invalid_request', reqError);
      }
      if (!request.fixtureId) {
        return unavailableAnalysis(
          request,
          'Mock analysis is restricted to labeled synthetic demonstration fixtures and never runs on live Facebook comments.',
        );
      }
      const fixture = getSyntheticFixture(request.fixtureId);
      if (!fixture || fixture.run.result?.postRef !== request.batch.postRef) {
        return unavailableAnalysis(
          request,
          'No registered synthetic demonstration fixture matched this request.',
        );
      }

      if (delayMs > 0) await wait(delayMs, signal);
      if (signal?.aborted) {
        return failedAnalysis(
          request,
          'synthetic_demo',
          'mock-v1-fixture',
          'analysis_cancelled',
          'Synthetic analysis was cancelled before results completed.',
        );
      }

      const { predetermined } = fixture;
      if (predetermined.mode === 'unavailable') {
        return unavailableAnalysis(request, predetermined.reason);
      }
      if (predetermined.mode === 'failed') {
        return failedAnalysis(
          request,
          'synthetic_demo',
          'mock-v1-fixture',
          predetermined.code,
          predetermined.message,
        );
      }

      const includeReplies = request.scope.includeRepliesInAnalysis;
      const batchByRef = new Map(request.batch.comments.map(c => [c.commentRef, c]));
      const excludedByScope = includeReplies
        ? 0
        : request.batch.comments.filter(c => c.kind === 'reply').length;

      // Apply reply analysis scope deterministically without relabeling excluded replies.
      const classifications = predetermined.classifications.filter(item => {
        const source = batchByRef.get(item.commentRef);
        if (!source) return false;
        return includeReplies || source.kind !== 'reply';
      });
      const actionableRefs = new Set(
        classifications.filter(c => c.label === 'actionable').map(c => c.commentRef),
      );
      const analyzed = classifications.length;
      const actionable = actionableRefs.size;
      const other = analyzed - actionable;
      const collected = request.batch.coverage.collected;
      const unprocessed = collected - excludedByScope - analyzed;

      // Reconcile predetermined topic assignments with the active analysis scope.
      let topics = predetermined.topics;
      let items: DiscoveredTopic[] = [];
      let unassignedCommentRefs: string[] = [];
      let topicStatus = topics.status;
      let topicReason = topics.reason;

      if (topicStatus === 'available') {
        items = topics.items
          .map(topic => ({
            ...topic,
            commentRefs: topic.commentRefs.filter(ref => actionableRefs.has(ref)),
          }))
          .filter(topic => topic.commentRefs.length > 0);
        const assigned = new Set(items.flatMap(t => t.commentRefs));
        unassignedCommentRefs = [...actionableRefs].filter(ref => !assigned.has(ref));
        if (!items.length || actionable === 0) {
          topicStatus = 'insufficient_input';
          topicReason = 'Too few actionable suggestions remained in the active analysis scope for topic grouping.';
          items = [];
        }
      } else {
        unassignedCommentRefs = topics.unassignedCommentRefs.filter(ref => actionableRefs.has(ref));
      }

      const result: AnalysisResult = {
        schemaVersion: 1,
        postRef: request.batch.postRef,
        source: 'synthetic_demo',
        providerVersion: 'mock-v1-fixture',
        scope: { includeRepliesInAnalysis: includeReplies },
        capabilities: {
          supportsConfidence: predetermined.supportsConfidence,
          confidenceCalibrated: false,
        },
        status: 'complete',
        counts: {
          collected,
          analyzed,
          actionable,
          other,
          excludedByScope,
          unprocessed,
          actionableRate: analyzed > 0 ? actionable / analyzed : null,
        },
        classifications,
        topics: {
          status: topicStatus,
          ...(topicReason ? { reason: topicReason } : {}),
          overlappingAssignments: topics.overlappingAssignments,
          items,
          unassignedCommentRefs,
        },
      };

      const validationError = validateAnalysisResult(result, request);
      if (validationError) {
        return failedAnalysis(request, 'synthetic_demo', 'mock-v1-fixture', 'invalid_analysis', validationError);
      }
      return result;
    },
  };
}
