import { emptyResult } from '../../facebook-collector/src/result.ts';
import {
  failedAnalysis, unavailableAnalysis, validateAnalysisRequest, validateAnalysisResult,
  type AnalysisProvider, type AnalysisRequest, type AnalysisResult, type CommentClassification,
} from './analysis-contract.ts';

const providerVersion = 'civiclens-nlp-0.1.0-EXP-10';
const modelSha256 = '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378';
export const VERIFIED_MODEL_THRESHOLD = 0.335;
export const VERIFIED_MODEL_ID = 'EXP-10';
const roundingRadius = 0.5e-6;
const encoder = new TextEncoder();
const messages = {
  configuration: 'Check the local service port and token.',
  unavailable: 'The local analysis service is unavailable. Check that it is running.',
  timeout: 'The local analysis service took too long to respond.',
  incompatible: 'The local service does not match the expected CivicLens model and settings.',
  unauthorized: 'The local service rejected the token. Check your analysis settings.',
  too_large: 'The collection exceeds the local service limits. Try a smaller collection.',
  invalid_request: 'This collection cannot be submitted for analysis.',
  invalid_response: 'The local service returned an invalid analysis response.',
  analysis_failed: 'The local service could not complete the analysis.',
};

class ServiceError extends Error {
  readonly code: keyof typeof messages;

  constructor(code: keyof typeof messages) {
    super(messages[code]);
    this.code = code;
  }
}

function abortError() {
  return new DOMException('Analysis cancelled.', 'AbortError');
}

// One deadline covers discovery, every POST and reading the response bodies.
async function bounded<T>(signal: AbortSignal | undefined, timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal?.aborted) throw abortError();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(
      signal?.aborted ? abortError() : new ServiceError('timeout'),
    ), { once: true });
  });
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    return await Promise.race([operation(controller.signal), stopped]);
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (controller.signal.aborted) throw new ServiceError('timeout');
    throw error instanceof ServiceError ? error : new ServiceError('unavailable');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function baseUrl(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ServiceError('configuration');
  return 'http://127.0.0.1:' + port;
}

async function readJson(fetchImpl: typeof fetch, url: string, signal: AbortSignal,
  post?: { token: string; body: string }): Promise<unknown> {
  signal.throwIfAborted();
  const response = await fetchImpl(url, {
    method: post ? 'POST' : 'GET',
    headers: post ? { 'Content-Type': 'application/json', 'X-CivicLens-Token': post.token } : {},
    body: post?.body, signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
  });
  const limit = post ? 1_048_576 : 16_384;
  const reader = response.body?.getReader();
  const cancel = () => { void reader?.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (response.redirected || (response.url && response.url !== new URL(url).href)) {
      throw new ServiceError('invalid_response');
    }
    if (response.status !== 200) {
      if (response.status === 401 || response.status === 403) throw new ServiceError('unauthorized');
      if (response.status === 413) throw new ServiceError('too_large');
      if (response.status === 503) throw new ServiceError('unavailable');
      throw new ServiceError('analysis_failed');
    }
    if (!reader || Number(response.headers.get('content-length')) > limit
        || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new ServiceError('invalid_response');
    }
    // Content-Length may be missing or describe compressed bytes.
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let raw = '';
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new ServiceError('invalid_response');
      raw += decoder.decode(value, { stream: true });
    }
    return JSON.parse(raw + decoder.decode());
  } catch (error) {
    cancel();
    throw error instanceof ServiceError ? error : new ServiceError('invalid_response');
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

interface Limits {
  maxComments: number;
  maxBodyBytes: number;
  maxCommentChars: number;
}

async function metadata(fetchImpl: typeof fetch, base: string, signal: AbortSignal): Promise<Limits> {
  const m = await readJson(fetchImpl, base + '/metadata', signal);
  if (!record(m) || m.schemaVersion !== 1 || m.modelId !== VERIFIED_MODEL_ID || m.modelSha256 !== modelSha256
      || m.providerVersion !== providerVersion || m.normalizationVersion !== 'civiclens-v2-parity-1'
      || m.decisionThreshold !== VERIFIED_MODEL_THRESHOLD || m.thresholdPolicy !== 'oof_f1' || m.calibrationMethod !== 'sigmoid'
      || !record(m.capabilities) || m.capabilities.supportsConfidence !== true || m.capabilities.confidenceCalibrated !== true
      || !record(m.defaults) || m.defaults.includeRepliesInAnalysis !== false
      || !record(m.limits) || !positive(m.limits.maxComments) || !positive(m.limits.maxBodyBytes)
      || !positive(m.limits.maxCommentChars)) {
    throw new ServiceError('incompatible');
  }
  return {
    maxComments: Math.min(m.limits.maxComments, 1000),
    maxBodyBytes: Math.min(m.limits.maxBodyBytes, 1_048_576),
    maxCommentChars: m.limits.maxCommentChars,
  };
}

export async function checkService(port = 8765, signal?: AbortSignal): Promise<void> {
  await bounded(signal, 5_000, async active => {
    const base = baseUrl(port);
    const h = await readJson(fetch, base + '/health', active);
    if (!record(h) || h.schemaVersion !== 1 || h.status !== 'ok' || h.ready !== true || h.modelLoaded !== true) {
      throw new ServiceError('unavailable');
    }
    await metadata(fetch, base, active);
  });
}

function sliceRequest(request: AnalysisRequest, start: number, end: number): AnalysisRequest {
  const { batch } = request;
  if (start === 0 && end === batch.comments.length) return request;
  const rows = batch.comments.slice(start, end);
  const refs = new Set(rows.map(c => c.commentRef));
  const replies = rows.filter(c => c.kind === 'reply').length;
  return {
    schemaVersion: 1, scope: request.scope,
    batch: {
      schemaVersion: 1, postRef: batch.postRef, surface: batch.surface, scope: batch.scope, status: 'partial',
      comments: rows.map(c => c.parentRef && !refs.has(c.parentRef) ? { ...c, parentRef: null } : c),
      coverage: {
        collected: rows.length, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 0,
        topLevel: { state: 'unknown', collected: rows.length - replies },
        replies: { state: batch.scope.includeReplies ? 'unknown' : 'excluded', collected: replies },
      },
      issues: [{ code: 'coverage_unknown', message: 'Subset of the collected batch.' }],
    },
  };
}

function prepare(request: AnalysisRequest, limits: Limits) {
  const chunks: { part: AnalysisRequest; body: string }[] = [];
  const { comments } = request.batch;
  for (const c of comments) {
    // Match Python len() for Unicode code points without expanding long strings.
    if (c.text.length > limits.maxCommentChars) {
      let length = 0;
      for (const _ of c.text) if (++length > limits.maxCommentChars) throw new ServiceError('too_large');
    }
  }
  function split(start: number, end: number) {
    const part = sliceRequest(request, start, end);
    const body = JSON.stringify(part);
    if (encoder.encode(body).byteLength <= limits.maxBodyBytes) {
      chunks.push({ part, body });
      return;
    }
    if (end - start <= 1) throw new ServiceError('too_large');
    const middle = Math.floor((start + end) / 2);
    split(start, middle);
    split(middle, end);
  }
  // Preflight every chunk before sending any text, including a single empty batch.
  for (let start = 0; start < Math.max(1, comments.length); start += limits.maxComments) {
    split(start, Math.min(start + limits.maxComments, comments.length));
  }
  return chunks;
}

// Apply the same model-specific constraints to validated wire and session results.
export function matchesFrozenModel(r: AnalysisResult): boolean {
  return r.source === 'model' && r.status === 'complete'
    && r.providerVersion === providerVersion && r.capabilities.supportsConfidence
    && r.capabilities.confidenceCalibrated && r.issue === undefined
    && r.topics.status === 'unavailable' && !r.topics.overlappingAssignments
    && r.topics.unassignedCommentRefs.length === r.counts.actionable
    // The server assigns labels before rounding. Either decision can print as 0.335.
    && r.classifications.every(({ label, confidence }) => confidence !== undefined
      && (label === 'actionable'
        ? confidence + roundingRadius >= VERIFIED_MODEL_THRESHOLD
        : confidence - roundingRadius <= VERIFIED_MODEL_THRESHOLD));
}

function validateChunk(raw: unknown, part: AnalysisRequest): CommentClassification[] {
  const r = raw as AnalysisResult;
  if (validateAnalysisResult(r, part) || !matchesFrozenModel(r)) {
    throw new ServiceError('invalid_response');
  }
  return r.classifications.map(({ commentRef, label, confidence }) => ({ commentRef, label, confidence }));
}

function merge(request: AnalysisRequest, classifications: CommentClassification[]): AnalysisResult {
  const collected = request.batch.comments.length;
  const excludedByScope = request.scope.includeRepliesInAnalysis
    ? 0 : request.batch.comments.filter(c => c.kind === 'reply').length;
  const analyzed = classifications.length;
  const refs = classifications.filter(c => c.label === 'actionable').map(c => c.commentRef);
  const actionable = refs.length;
  const result: AnalysisResult = {
    schemaVersion: 1, postRef: request.batch.postRef, source: 'model', providerVersion, status: 'complete',
    scope: { includeRepliesInAnalysis: request.scope.includeRepliesInAnalysis },
    capabilities: { supportsConfidence: true, confidenceCalibrated: true },
    counts: {
      collected, analyzed, actionable, other: analyzed - actionable, excludedByScope,
      unprocessed: collected - excludedByScope - analyzed, actionableRate: analyzed ? actionable / analyzed : null,
    },
    classifications,
    topics: {
      status: 'unavailable', reason: 'Topic modeling is not enabled for this model.',
      overlappingAssignments: false, items: [], unassignedCommentRefs: refs,
    },
  };
  if (validateAnalysisResult(result, request)) throw new ServiceError('invalid_response');
  return result;
}

interface Options {
  port: number;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpAnalysisProvider implements AnalysisProvider {
  readonly id = 'http-exp-10';
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = { ...options };
  }

  async analyze(request: AnalysisRequest, signal?: AbortSignal): Promise<AnalysisResult> {
    if (signal?.aborted) throw abortError();
    const { port = 8765, token, timeoutMs = 15_000, fetchImpl = fetch } = this.#options;
    try {
      if (validateAnalysisRequest(request)) {
        // A malformed envelope may lack even the fields used by failedAnalysis.
        return failedAnalysis({
          schemaVersion: 1, batch: emptyResult(null, false), scope: { includeRepliesInAnalysis: false },
        }, 'none', 'unavailable', 'invalid_request', messages.invalid_request);
      }
      if (request.fixtureId !== undefined) throw new ServiceError('invalid_request');
      if (!positive(timeoutMs) || typeof token !== 'string' || token.trim().length < 16
          || token !== token.trim() || /[^ -~]/.test(token)) throw new ServiceError('configuration');
      const base = baseUrl(port);
      return await bounded(signal, Math.min(timeoutMs, 60_000), async active => {
        const limits = await metadata(fetchImpl, base, active);
        const classifications: CommentClassification[] = [];
        for (const { part, body } of prepare(request, limits)) {
          const raw = await readJson(fetchImpl, base + '/v1/analyze', active, { token, body });
          classifications.push(...validateChunk(raw, part));
        }
        return merge(request, classifications);
      });
    } catch (error) {
      if (signal?.aborted) throw abortError();
      const code = error instanceof ServiceError ? error.code : 'invalid_request';
      return code === 'unavailable'
        ? unavailableAnalysis(request, messages[code])
        : failedAnalysis(request, 'model', providerVersion, code, messages[code]);
    }
  }
}
