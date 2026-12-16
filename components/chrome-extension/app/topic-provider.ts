import {
  validateAnalysisResult,
  type AnalysisRequest,
  type AnalysisResult,
  type DiscoveredTopic,
  type TopicAnalysis,
  type TopicAvailability,
} from './analysis-contract.ts';

// PART 4 compile-time feature gate: Topics UI must remain hidden in production
// until topic modeling evaluation and owner sign-off are complete.
export const ENABLE_TOPICS_UI = false;

export const LOOPBACK_HOST = '127.0.0.1';
export const DEFAULT_TOPICS_PORT = 8765;
export const DEFAULT_TOPICS_TIMEOUT_MS = 30_000;
export const MAX_TOPICS_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_TOPICS_BODY_BYTES = 1_048_576;
export const DEFAULT_MAX_TOPICS_RESPONSE_BYTES = 1_048_576;
export const DEFAULT_MAX_TOPICS_COMMENTS = 1_000;
export const DEFAULT_MAX_TOPICS_COMMENT_CHARS = 10_000;
export const MIN_TOPICS_TOKEN_LENGTH = 16;

export interface ActionableTopicComment {
  commentRef: string;
  text: string;
}

export interface TopicRequest {
  schemaVersion: 1;
  postRef: string;
  actionableComments: ActionableTopicComment[];
}

export interface TopicProvider {
  readonly id: string;
  discover(request: TopicRequest, signal?: AbortSignal): Promise<TopicAnalysis>;
}

export interface HttpTopicProviderOptions {
  port?: number;
  host?: string;
  token: string;
  timeoutMs?: number;
  maxBodyBytes?: number;
  maxResponseBytes?: number;
  maxComments?: number;
  maxCommentChars?: number;
  fetchImpl?: typeof fetch;
}

const encoder = new TextEncoder();
const validTopicStatuses = new Set<TopicAvailability>([
  'available',
  'insufficient_input',
  'failed',
  'unavailable',
]);

const messages = {
  configuration: 'Check the local topic service loopback address, port, and token.',
  unavailable: 'The local topic service is unavailable. Check that it is running.',
  timeout: 'The local topic service took too long to respond.',
  unauthorized: 'The local topic service rejected the token. Check your analysis settings.',
  too_large: 'The actionable comment set exceeds local topic service limits.',
  invalid_request: 'This actionable comment set cannot be submitted for topic discovery.',
  invalid_response: 'The local topic service returned an invalid topic response.',
  topic_failed: 'The local topic service could not complete topic discovery.',
  merge_failed: 'Topic modeling returned an invalid result. Classifications remain available.',
} as const;

type TopicErrorCode = keyof typeof messages;

class TopicServiceError extends Error {
  readonly code: TopicErrorCode;

  constructor(code: TopicErrorCode) {
    super(messages[code]);
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function abortError(): DOMException {
  return new DOMException('Topic discovery cancelled.', 'AbortError');
}

function isValidToken(token: unknown): token is string {
  return typeof token === 'string'
    && token.length >= MIN_TOPICS_TOKEN_LENGTH
    && token === token.trim()
    && !/[^ -~]/.test(token);
}

// An error body can contain arbitrary diagnostics, even on HTTP 200.
// Keep only known messages and the service's bounded numeric count template.
const safeReasons = new Set<string>([
  ...Object.values(messages),
  'Topic modeling is not enabled on this service.',
  'Topic modeling could not run because classification did not complete.',
]);

function sanitizeTopicReason(raw: unknown, fallback: string, secretToStrip?: string): string {
  if (typeof raw !== 'string' || (secretToStrip && raw.includes(secretToStrip))) return fallback;
  if (safeReasons.has(raw)) return raw;
  return /^Too few actionable comments for topic modeling \(\d{1,10} actionable; minimum \d{1,10} required\)\.$/.test(raw)
    ? raw
    : fallback;
}

function defaultReasonForStatus(status: Exclude<TopicAvailability, 'available'>): string {
  if (status === 'insufficient_input') {
    return 'The actionable comments did not provide enough information to identify topics.';
  }
  if (status === 'unavailable') {
    return messages.unavailable;
  }
  return messages.topic_failed;
}

function fallbackTopicAnalysis(
  status: Exclude<TopicAvailability, 'available'>,
  reason: string,
  unassignedCommentRefs: readonly string[],
): TopicAnalysis {
  return {
    status,
    reason,
    overlappingAssignments: false,
    items: [],
    unassignedCommentRefs: [...unassignedCommentRefs],
  };
}

function extractSafeInputRefs(request: unknown): string[] {
  if (!isRecord(request) || !Array.isArray(request.actionableComments)) return [];
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const item of request.actionableComments) {
    if (!isRecord(item) || typeof item.commentRef !== 'string' || !item.commentRef.trim()) continue;
    if (seen.has(item.commentRef)) continue;
    seen.add(item.commentRef);
    refs.push(item.commentRef);
  }
  return refs;
}

function exceedsCodePointLimit(text: string, maxChars: number): boolean {
  if (text.length <= maxChars) return false;
  let count = 0;
  for (const _ of text) {
    if (++count > maxChars) return true;
  }
  return false;
}

/**
 * Strictly construct the loopback-only `POST /v1/topics` endpoint URL.
 * Rejects every non-`127.0.0.1` host (including `localhost`, `0.0.0.0`, IPv6, and external domains)
 * and any port outside `[1, 65535]`.
 */
export function buildLoopbackTopicsUrl(
  port = DEFAULT_TOPICS_PORT,
  host = LOOPBACK_HOST,
): string {
  if (host !== LOOPBACK_HOST) {
    throw new RangeError('Topic service requires the IPv4 loopback address 127.0.0.1.');
  }
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('Topic service port must be an integer between 1 and 65535.');
  }
  const url = new URL(`http://${LOOPBACK_HOST}:${port}/v1/topics`);
  const expectedPort = port === 80 ? '' : String(port);
  if (
    url.protocol !== 'http:'
    || url.hostname !== LOOPBACK_HOST
    || url.port !== expectedPort
    || url.pathname !== '/v1/topics'
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    throw new RangeError('Invalid loopback topic service URL.');
  }
  return url.href;
}

/**
 * Validate a v1 `TopicRequest` matching `POST /v1/topics` contract rules.
 */
export function validateTopicRequest(request: TopicRequest): string | null {
  if (!isRecord(request) || request.schemaVersion !== 1) {
    return 'Unsupported topic request version.';
  }
  if (typeof request.postRef !== 'string' || !request.postRef.trim()) {
    return 'Topic request requires a non-empty postRef.';
  }
  if (!Array.isArray(request.actionableComments)) {
    return 'Malformed actionableComments list.';
  }
  const seenRefs = new Set<string>();
  for (const item of request.actionableComments) {
    if (
      !isRecord(item)
      || typeof item.commentRef !== 'string'
      || !item.commentRef.trim()
      || seenRefs.has(item.commentRef)
      || typeof item.text !== 'string'
    ) {
      return 'Invalid or duplicate actionable comment entry.';
    }
    seenRefs.add(item.commentRef);
  }
  return null;
}

/**
 * Strict validator for a `TopicAnalysis` payload against `analysis-contract.ts` v1 rules
 * plus the `reason`-omitted-when-available invariant.
 */
export function validateTopicAnalysis(
  topics: unknown,
  actionableRefs: ReadonlySet<string>,
): string | null {
  if (
    !isRecord(topics)
    || typeof topics.status !== 'string'
    || !validTopicStatuses.has(topics.status as TopicAvailability)
    || typeof topics.overlappingAssignments !== 'boolean'
    || !Array.isArray(topics.items)
    || !Array.isArray(topics.unassignedCommentRefs)
  ) {
    return 'Malformed topic analysis payload.';
  }

  if (topics.status !== 'available') {
    if (topics.items.length !== 0) {
      return 'Unavailable topic analysis must not include topic groups.';
    }
    if (typeof topics.reason !== 'string' || !topics.reason.trim()) {
      return 'Unavailable topic analysis must provide a reason.';
    }
    const seenUnassigned = new Set<string>();
    for (const ref of topics.unassignedCommentRefs) {
      if (typeof ref !== 'string' || !actionableRefs.has(ref) || seenUnassigned.has(ref)) {
        return 'Invalid unassigned reference in non-available topic result.';
      }
      seenUnassigned.add(ref);
    }
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(topics, 'reason')) {
    return 'Available topic analysis must omit reason.';
  }
  if (actionableRefs.size === 0 || topics.items.length === 0) {
    return 'Available topics require at least one actionable suggestion and topic group.';
  }

  const topicIds = new Set<string>();
  const assignedRefs = new Set<string>();
  for (const topic of topics.items) {
    if (
      !isRecord(topic)
      || typeof topic.topicId !== 'string'
      || !topic.topicId.trim()
      || topicIds.has(topic.topicId)
      || typeof topic.label !== 'string'
      || !topic.label.trim()
    ) {
      return 'Invalid or duplicate topic definition.';
    }
    if (
      !Array.isArray(topic.keywords)
      || topic.keywords.length === 0
      || !topic.keywords.every(kw => typeof kw === 'string' && kw.trim().length > 0)
      || !Array.isArray(topic.commentRefs)
      || topic.commentRefs.length === 0
    ) {
      return 'Topic must include valid keywords and supporting comments.';
    }
    topicIds.add(topic.topicId);
    const localRefs = new Set<string>();
    for (const ref of topic.commentRefs) {
      if (typeof ref !== 'string' || !actionableRefs.has(ref)) {
        return 'Invalid or duplicate actionable reference.';
      }
      if (localRefs.has(ref)) {
        return 'Invalid or duplicate actionable reference.';
      }
      if (!topics.overlappingAssignments && assignedRefs.has(ref)) {
        return 'Invalid or duplicate actionable reference.';
      }
      localRefs.add(ref);
      assignedRefs.add(ref);
    }
  }

  const unassignedSet = new Set<string>();
  for (const ref of topics.unassignedCommentRefs) {
    if (
      typeof ref !== 'string'
      || !actionableRefs.has(ref)
      || assignedRefs.has(ref)
      || unassignedSet.has(ref)
    ) {
      return 'Invalid or duplicate actionable reference.';
    }
    unassignedSet.add(ref);
  }
  if (assignedRefs.size + unassignedSet.size !== actionableRefs.size) {
    return 'Assigned plus unassigned topic references must cover all actionable suggestions.';
  }
  return null;
}

function sanitizeValidatedTopicAnalysis(
  raw: TopicAnalysis,
  secretToStrip?: string,
): TopicAnalysis {
  if (raw.status === 'available') {
    const cleanItems: DiscoveredTopic[] = raw.items.map(topic => ({
      topicId: topic.topicId,
      label: topic.label,
      keywords: [...topic.keywords],
      commentRefs: [...topic.commentRefs],
    }));
    return {
      status: 'available',
      overlappingAssignments: raw.overlappingAssignments,
      items: cleanItems,
      unassignedCommentRefs: [...raw.unassignedCommentRefs],
    };
  }
  return {
    status: raw.status,
    reason: sanitizeTopicReason(raw.reason, defaultReasonForStatus(raw.status), secretToStrip),
    overlappingAssignments: raw.overlappingAssignments,
    items: [],
    unassignedCommentRefs: [...raw.unassignedCommentRefs],
  };
}

/**
 * Extract a v1 `TopicRequest` containing ONLY comments classified as `actionable`
 * from a validated, completed `AnalysisResult`. Returns `null` if analysis is not
 * complete, lacks a valid `postRef`, or fails v1 contract validation.
 */
export function extractActionableTopicRequest(
  analysis: AnalysisResult,
  request: AnalysisRequest,
): TopicRequest | null {
  if (
    !isRecord(analysis)
    || analysis.status !== 'complete'
    || typeof analysis.postRef !== 'string'
    || !analysis.postRef.trim()
    || validateAnalysisResult(analysis, request) !== null
    || (analysis.topics.status === 'available' && Object.hasOwn(analysis.topics, 'reason'))
  ) {
    return null;
  }
  const commentByRef = new Map(request.batch.comments.map(c => [c.commentRef, c]));
  const actionableComments: ActionableTopicComment[] = [];
  for (const item of analysis.classifications) {
    if (item.label !== 'actionable') continue;
    const source = commentByRef.get(item.commentRef);
    if (!source) return null;
    actionableComments.push({
      commentRef: source.commentRef,
      text: source.text,
    });
  }
  return {
    schemaVersion: 1,
    postRef: analysis.postRef,
    actionableComments,
  };
}

function cloneAnalysisBase(analysis: AnalysisResult, topics: TopicAnalysis): AnalysisResult {
  return {
    schemaVersion: analysis.schemaVersion,
    postRef: analysis.postRef,
    source: analysis.source,
    providerVersion: analysis.providerVersion,
    scope: { includeRepliesInAnalysis: analysis.scope.includeRepliesInAnalysis },
    capabilities: {
      supportsConfidence: analysis.capabilities.supportsConfidence,
      confidenceCalibrated: analysis.capabilities.confidenceCalibrated,
    },
    status: analysis.status,
    counts: { ...analysis.counts },
    classifications: analysis.classifications.map(item =>
      item.confidence !== undefined
        ? { commentRef: item.commentRef, label: item.label, confidence: item.confidence }
        : { commentRef: item.commentRef, label: item.label },
    ),
    topics,
    ...(analysis.issue !== undefined
      ? { issue: { code: analysis.issue.code, message: analysis.issue.message } }
      : {}),
  };
}

/**
 * Fault-isolated merger attaching a `TopicAnalysis` result onto an existing `AnalysisResult`.
 *
 * Guarantees:
 * - Never mutates `analysis` or `topicResult`.
 * - Never discards, alters, or invalidates completed EXP-10 classifications or counts
 *   if topic discovery fails, times out, is unavailable, or returns invalid/mismatched data.
 * - Never attaches `available` topics to non-complete (`failed` / `unavailable`) analyses.
 * - Always produces a contract-valid `AnalysisResult` when `analysis` itself is valid.
 */
export function mergeTopicsIntoAnalysis(
  analysis: AnalysisResult,
  topicResult: TopicAnalysis | unknown,
): AnalysisResult {
  if (analysis.status !== 'complete') {
    const existingTopics: TopicAnalysis = {
      status: analysis.topics.status === 'available' ? 'unavailable' : analysis.topics.status,
      reason: sanitizeTopicReason(
        analysis.topics.reason,
        'Topic modeling could not run because classification did not complete.',
      ),
      overlappingAssignments: false,
      items: [],
      unassignedCommentRefs: [],
    };
    return cloneAnalysisBase(analysis, existingTopics);
  }

  const actionableRefsList = analysis.classifications
    .filter(item => item.label === 'actionable')
    .map(item => item.commentRef);
  const actionableRefsSet = new Set(actionableRefsList);

  const err = validateTopicAnalysis(topicResult, actionableRefsSet);
  if (err !== null) {
    return cloneAnalysisBase(
      analysis,
      fallbackTopicAnalysis('failed', messages.merge_failed, actionableRefsList),
    );
  }

  return cloneAnalysisBase(
    analysis,
    sanitizeValidatedTopicAnalysis(topicResult as TopicAnalysis),
  );
}

async function bounded<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => reject(signal?.aborted ? abortError() : new TopicServiceError('timeout')),
      { once: true },
    );
  });
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    return await Promise.race([operation(controller.signal), stopped]);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (controller.signal.aborted) throw new TopicServiceError('timeout');
    throw error instanceof TopicServiceError ? error : new TopicServiceError('unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function postTopicJson(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  body: string,
  maxResponseBytes: number,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CivicLens-Token': token,
    },
    body,
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  const reader = response.body?.getReader();
  const cancel = () => {
    void reader?.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (response.redirected || (response.url && response.url !== url)) {
      throw new TopicServiceError('invalid_response');
    }
    if (response.status !== 200) {
      if (response.status === 401 || response.status === 403) {
        throw new TopicServiceError('unauthorized');
      }
      if (response.status === 413) {
        throw new TopicServiceError('too_large');
      }
      if (response.status === 404 || response.status === 503) {
        throw new TopicServiceError('unavailable');
      }
      throw new TopicServiceError('topic_failed');
    }
    const contentLengthHeader = response.headers.get('content-length');
    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (
      !reader
      || (contentLengthHeader !== null && Number(contentLengthHeader) > maxResponseBytes)
      || contentType !== 'application/json'
    ) {
      throw new TopicServiceError('invalid_response');
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let raw = '';
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) {
        throw new TopicServiceError('invalid_response');
      }
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } catch (error) {
    cancel();
    throw error instanceof TopicServiceError ? error : new TopicServiceError('invalid_response');
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/**
 * Decoupled loopback-only HTTP topic provider targeting `http://127.0.0.1:<port>/v1/topics`.
 *
 * Stores credentials in a private field so `JSON.stringify(provider)` never leaks secrets,
 * enforces strict IPv4 loopback routing, validates responses against `analysis-contract.ts`
 * rules, and fails closed without leaking server internals or tokens.
 */
export class HttpTopicProvider implements TopicProvider {
  readonly id = 'http-topics-v1';
  readonly #options: HttpTopicProviderOptions;

  constructor(options: HttpTopicProviderOptions) {
    this.#options = { ...options };
  }

  async discover(request: TopicRequest, signal?: AbortSignal): Promise<TopicAnalysis> {
    if (signal?.aborted) throw abortError();
    const fallbackRefs = extractSafeInputRefs(request);

    const {
      port = DEFAULT_TOPICS_PORT,
      host = LOOPBACK_HOST,
      token,
      timeoutMs = DEFAULT_TOPICS_TIMEOUT_MS,
      maxBodyBytes = DEFAULT_MAX_TOPICS_BODY_BYTES,
      maxResponseBytes = DEFAULT_MAX_TOPICS_RESPONSE_BYTES,
      maxComments = DEFAULT_MAX_TOPICS_COMMENTS,
      maxCommentChars = DEFAULT_MAX_TOPICS_COMMENT_CHARS,
      fetchImpl = fetch,
    } = this.#options;

    try {
      if (validateTopicRequest(request) !== null) {
        throw new TopicServiceError('invalid_request');
      }
      if (
        !isPositiveInt(timeoutMs)
        || !isPositiveInt(maxBodyBytes)
        || !isPositiveInt(maxResponseBytes)
        || !isPositiveInt(maxComments)
        || !isPositiveInt(maxCommentChars)
        || !isValidToken(token)
      ) {
        throw new TopicServiceError('configuration');
      }

      let endpointUrl: string;
      try {
        endpointUrl = buildLoopbackTopicsUrl(port, host);
      } catch {
        throw new TopicServiceError('configuration');
      }

      if (request.actionableComments.length > maxComments) {
        throw new TopicServiceError('too_large');
      }
      for (const comment of request.actionableComments) {
        if (exceedsCodePointLimit(comment.text, maxCommentChars)) {
          throw new TopicServiceError('too_large');
        }
      }

      const wirePayload: TopicRequest = {
        schemaVersion: 1,
        postRef: request.postRef,
        actionableComments: request.actionableComments.map(({ commentRef, text }) => ({
          commentRef,
          text,
        })),
      };
      const body = JSON.stringify(wirePayload);
      if (encoder.encode(body).byteLength > maxBodyBytes) {
        throw new TopicServiceError('too_large');
      }

      const actionableRefs = new Set(wirePayload.actionableComments.map(c => c.commentRef));
      const raw = await bounded(signal, Math.min(timeoutMs, MAX_TOPICS_TIMEOUT_MS), active =>
        postTopicJson(fetchImpl, endpointUrl, token, body, maxResponseBytes, active),
      );

      if (validateTopicAnalysis(raw, actionableRefs) !== null) {
        throw new TopicServiceError('invalid_response');
      }
      const topics = sanitizeValidatedTopicAnalysis(raw as TopicAnalysis, token);
      if (topics.items.some(item =>
        [item.topicId, item.label, ...item.keywords].some(value => value.includes(token))
      )) {
        throw new TopicServiceError('invalid_response');
      }
      return topics;
    } catch (error) {
      if (signal?.aborted) throw abortError();
      const code: TopicErrorCode = error instanceof TopicServiceError ? error.code : 'topic_failed';
      return fallbackTopicAnalysis(
        code === 'unavailable' ? 'unavailable' : 'failed',
        messages[code],
        fallbackRefs,
      );
    }
  }
}
