import { matchesFrozenModel, VERIFIED_MODEL_ID, VERIFIED_MODEL_THRESHOLD } from './http-analysis.ts';
import {
  failedAnalysis,
  unavailableAnalysis,
  validateAnalysisResult,
  type AnalysisProvider,
  type AnalysisRequest,
  type AnalysisResult,
} from './analysis-contract.ts';
import type { Run } from './protocol.ts';

export const DEFAULT_SERVICE_PORT = 8765;
export const MIN_SERVICE_PORT = 1;
export const MAX_SERVICE_PORT = 65535;
export const MIN_SERVICE_TOKEN_LENGTH = 16;
export const LOOPBACK_HOST = '127.0.0.1';
export const LOOPBACK_ORIGIN = 'http://127.0.0.1/*';
export const loopbackHost: chrome.permissions.Permissions = { origins: [LOOPBACK_ORIGIN] };

export const SERVICE_SETTINGS_STORAGE_KEY = 'nlpServiceSettings';
export const LIVE_ANALYSIS_STORAGE_KEY = 'liveAnalysis';

export { VERIFIED_MODEL_ID, VERIFIED_MODEL_THRESHOLD };

export interface LocalServiceSettings {
  port: number;
  // Session-only secret stored in trusted chrome.storage.session memory; never hardcoded or logged.
  token: string;
  updatedAt: number;
}

// Shared between side panel and full-page view via chrome.storage.session; never carries credentials.
export interface LiveAnalysisSnapshot {
  runId: string;
  configRevision: string;
  result: AnalysisResult;
}

export interface SessionStorageLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  setAccessLevel?: (accessOptions: {
    accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS';
  }) => Promise<void>;
}

export interface PermissionsLike {
  request(permissions: chrome.permissions.Permissions): Promise<boolean>;
  contains?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
}

export interface LiveContextSnapshot {
  runId: string | null;
  runFinished: boolean;
  configRevision: string;
  isDemo: boolean;
}

export interface VerifiedModelDisplay {
  modelId: string;
  threshold: number;
  providerVersion: string;
  confidenceCalibrated: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseServicePort(value: string | number): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= MIN_SERVICE_PORT && value <= MAX_SERVICE_PORT
      ? value
      : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= MIN_SERVICE_PORT && parsed <= MAX_SERVICE_PORT ? parsed : null;
}

export function validateServiceToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < MIN_SERVICE_TOKEN_LENGTH) return null;
  // Require printable ASCII only (matching local provider token rules and safe for HTTP headers).
  if (!/^[\x20-\x7E]+$/.test(trimmed)) return null;
  return trimmed;
}

export function isValidServiceSettings(value: unknown): value is LocalServiceSettings {
  if (!isRecord(value)) return false;
  const port = parseServicePort(value.port as number);
  const token = validateServiceToken(value.token);
  const updatedAt = value.updatedAt;
  return port !== null
    && port === value.port
    && token !== null
    && token === value.token
    && typeof updatedAt === 'number'
    && Number.isFinite(updatedAt)
    && updatedAt > 0;
}

// Non-secret config revision used for stale detection and session cache validation.
export function settingsConfigRevision(settings: LocalServiceSettings | null | undefined): string {
  if (!settings) return 'unconfigured';
  return `${settings.port}:${settings.updatedAt}`;
}

export function buildLoopbackBaseUrl(port: number): string {
  const valid = parseServicePort(port);
  if (valid === null) {
    throw new RangeError('Invalid loopback port.');
  }
  return `http://${LOOPBACK_HOST}:${valid}`;
}

export async function enforceTrustedSessionAccess(
  storage: SessionStorageLike = chrome.storage.session,
): Promise<void> {
  if (typeof storage.setAccessLevel !== 'function') return;
  try {
    await storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  } catch {
    // Some runtimes lock session storage to trusted contexts by default without allowing re-calls.
  }
}

export async function readServiceSettings(
  storage: SessionStorageLike = chrome.storage.session,
): Promise<LocalServiceSettings | null> {
  const data = await storage.get(SERVICE_SETTINGS_STORAGE_KEY);
  const raw = data[SERVICE_SETTINGS_STORAGE_KEY];
  return isValidServiceSettings(raw) ? raw : null;
}

export async function saveServiceSettings(
  input: { port: string | number; token: string },
  prev?: LocalServiceSettings | null,
  storage: SessionStorageLike = chrome.storage.session,
): Promise<{ settings: LocalServiceSettings } | { error: string }> {
  const port = parseServicePort(input.port);
  if (port === null) {
    return {
      error: `Enter a valid loopback port between ${MIN_SERVICE_PORT} and ${MAX_SERVICE_PORT} (default ${DEFAULT_SERVICE_PORT}).`,
    };
  }
  const hasDraftToken = input.token.trim().length > 0;
  const portChanged = Boolean(prev && prev.port !== port);
  if (portChanged && !hasDraftToken) {
    return {
      error: 'Re-enter the session token when changing the loopback port so credentials are never forwarded to another process.',
    };
  }
  const token = hasDraftToken
    ? validateServiceToken(input.token)
    : (prev && isValidServiceSettings(prev) ? prev.token : null);
  if (!token) {
    return {
      error: `Enter an ASCII session token of at least ${MIN_SERVICE_TOKEN_LENGTH} characters matching CIVICLENS_API_TOKEN.`,
    };
  }
  const settings: LocalServiceSettings = {
    port,
    token,
    updatedAt: Math.max(Date.now(), (prev?.updatedAt ?? 0) + 1),
  };
  await enforceTrustedSessionAccess(storage);
  // Config change invalidates any cached live analysis from an earlier configuration.
  await storage.set({ [SERVICE_SETTINGS_STORAGE_KEY]: settings });
  await storage.remove(LIVE_ANALYSIS_STORAGE_KEY);
  return { settings };
}

export async function forgetServiceSettings(
  storage: SessionStorageLike = chrome.storage.session,
): Promise<void> {
  await storage.remove([SERVICE_SETTINGS_STORAGE_KEY, LIVE_ANALYSIS_STORAGE_KEY]);
}

export function isValidLiveAnalysisSnapshot(value: unknown): value is LiveAnalysisSnapshot {
  if (!isRecord(value)) return false;
  if ('token' in value) return false;
  return typeof value.runId === 'string'
    && value.runId.trim().length > 0
    && typeof value.configRevision === 'string'
    && value.configRevision.trim().length > 0
    && isRecord(value.result);
}

export async function readLiveAnalysis(
  storage: SessionStorageLike = chrome.storage.session,
): Promise<LiveAnalysisSnapshot | null> {
  const data = await storage.get(LIVE_ANALYSIS_STORAGE_KEY);
  const raw = data[LIVE_ANALYSIS_STORAGE_KEY];
  return isValidLiveAnalysisSnapshot(raw) ? raw : null;
}

export async function writeLiveAnalysis(
  snapshot: LiveAnalysisSnapshot,
  storage: SessionStorageLike = chrome.storage.session,
): Promise<void> {
  await enforceTrustedSessionAccess(storage);
  await storage.set({
    [LIVE_ANALYSIS_STORAGE_KEY]: {
      runId: snapshot.runId,
      configRevision: snapshot.configRevision,
      result: snapshot.result,
    },
  });
}

export async function clearLiveAnalysis(
  storage: SessionStorageLike = chrome.storage.session,
): Promise<void> {
  await storage.remove(LIVE_ANALYSIS_STORAGE_KEY);
}

export function reconcileLiveAnalysis(
  snapshot: LiveAnalysisSnapshot | null | undefined,
  run: Run | undefined,
  settings: LocalServiceSettings | null | undefined,
): AnalysisResult | null {
  if (!snapshot || !run || run.stage !== 'finished' || !run.result || run.result.status === 'failed') {
    return null;
  }
  if (run.result.coverage.collected === 0) return null;
  if (!settings || !isValidServiceSettings(settings)) return null;
  if (snapshot.runId !== run.id) return null;
  if (snapshot.configRevision !== settingsConfigRevision(settings)) return null;
  if (snapshot.result.source === 'synthetic_demo') return null;

  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch: run.result,
    scope: {
      includeRepliesInAnalysis: Boolean(snapshot.result.scope?.includeRepliesInAnalysis),
    },
  };
  if (validateAnalysisResult(snapshot.result, request) !== null) return null;
  if (snapshot.result.status === 'complete' && !matchesFrozenModel(snapshot.result)) return null;
  return snapshot.result;
}

export function isLiveAnalysisStale(
  started: { seq: number; runId: string; configRevision: string },
  currentSeq: number,
  current: LiveContextSnapshot,
  aborted: boolean,
): boolean {
  if (aborted) return true;
  if (currentSeq !== started.seq) return true;
  if (current.isDemo) return true;
  if (!current.runFinished || current.runId !== started.runId) return true;
  if (current.configRevision !== started.configRevision) return true;
  return false;
}

export async function requestLoopbackPermission(
  permissions: PermissionsLike = chrome.permissions,
): Promise<boolean> {
  try {
    return await permissions.request(loopbackHost);
  } catch {
    return false;
  }
}

export function sanitizeUserMessage(raw: unknown, fallback: string, secretToStrip?: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 180) return fallback;
  if (secretToStrip && secretToStrip.length >= 4 && cleaned.includes(secretToStrip)) return fallback;
  if (/[A-Za-z]:\\|\/(?:Users|home|var|tmp|etc)\//i.test(cleaned)) return fallback;
  if (/bearer\s+\S+|x-civiclens-token/i.test(cleaned)) return fallback;
  return cleaned;
}

export type GuardedLiveAnalysisOutcome =
  | { kind: 'stale' }
  | { kind: 'cancelled' }
  | { kind: 'permission_denied'; message: string }
  | { kind: 'result'; result: AnalysisResult };

export async function runLiveAnalysisWithGuard(params: {
  run: Run;
  settings: LocalServiceSettings;
  includeRepliesInAnalysis: boolean;
  seq: number;
  signal: AbortSignal;
  getCurrentSeq: () => number;
  getCurrentContext: () => LiveContextSnapshot;
  provider: AnalysisProvider;
  permissions?: PermissionsLike;
}): Promise<GuardedLiveAnalysisOutcome> {
  const {
    run,
    settings,
    includeRepliesInAnalysis,
    seq,
    signal,
    getCurrentSeq,
    getCurrentContext,
    provider,
    permissions = chrome.permissions,
  } = params;

  if (run.stage !== 'finished' || !run.result || run.result.status === 'failed' || run.result.coverage.collected === 0) {
    return { kind: 'stale' };
  }

  const configRevision = settingsConfigRevision(settings);
  const started = { seq, runId: run.id, configRevision };
  const checkStale = () => isLiveAnalysisStale(started, getCurrentSeq(), getCurrentContext(), signal.aborted);

  const granted = await requestLoopbackPermission(permissions);
  if (checkStale()) return { kind: 'stale' };
  if (!granted) {
    return {
      kind: 'permission_denied',
      message: 'Allow http://127.0.0.1/* access to send collected comments to the local NLP service.',
    };
  }

  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch: run.result,
    scope: { includeRepliesInAnalysis },
  };

  try {
    const raw = await provider.analyze(request, signal);
    if (checkStale()) return { kind: 'stale' };
    const validationError = validateAnalysisResult(raw, request);
    if (validationError) {
      return {
        kind: 'result',
        result: failedAnalysis(
          request,
          'model',
          'http-loopback',
          'invalid_analysis',
          sanitizeUserMessage(validationError, 'Local NLP response failed contract validation.', settings.token),
        ),
      };
    }
    if (raw.source === 'synthetic_demo') {
      return {
        kind: 'result',
        result: failedAnalysis(
          request,
          'model',
          'http-loopback',
          'invalid_analysis',
          'Synthetic demonstration results cannot be applied to live Facebook collections.',
        ),
      };
    }
    return { kind: 'result', result: raw };
  } catch (err) {
    // A superseded operation cannot clear its successor, even when fetch rejects on abort.
    if (isLiveAnalysisStale(started, getCurrentSeq(), getCurrentContext(), false)) return { kind: 'stale' };
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return { kind: 'cancelled' };
    }
    const fallback = `Local NLP analysis failed on ${LOOPBACK_HOST}:${settings.port}. Check service status and token.`;
    const message = sanitizeUserMessage(err instanceof Error ? err.message : '', fallback, settings.token);
    return {
      kind: 'result',
      result: failedAnalysis(request, 'model', 'http-loopback', 'analysis_error', message),
    };
  }
}

export type GuardedHealthCheckOutcome =
  | { kind: 'stale' }
  | { kind: 'invalid_port'; message: string }
  | { kind: 'permission_denied'; message: string }
  | { kind: 'ok'; port: number; message: string }
  | { kind: 'error'; port: number; message: string };

export async function runHealthCheckWithGuard(params: {
  rawPort: string | number;
  seq: number;
  signal: AbortSignal;
  getCurrentSeq: () => number;
  checkService: (port: number, signal?: AbortSignal) => Promise<void>;
  permissions?: PermissionsLike;
}): Promise<GuardedHealthCheckOutcome> {
  const { rawPort, seq, signal, getCurrentSeq, checkService, permissions = chrome.permissions } = params;
  const port = parseServicePort(rawPort);
  if (port === null) {
    return {
      kind: 'invalid_port',
      message: `Enter a valid loopback port between ${MIN_SERVICE_PORT} and ${MAX_SERVICE_PORT} (default ${DEFAULT_SERVICE_PORT}).`,
    };
  }

  const isStale = () => signal.aborted || getCurrentSeq() !== seq;
  const granted = await requestLoopbackPermission(permissions);
  if (isStale()) return { kind: 'stale' };
  if (!granted) {
    return {
      kind: 'permission_denied',
      message: 'Allow http://127.0.0.1/* access to check local NLP service health.',
    };
  }

  try {
    await checkService(port, signal);
    if (isStale()) return { kind: 'stale' };
    return {
      kind: 'ok',
      port,
      message: `Local NLP service reachable and verified on ${LOOPBACK_HOST}:${port}.`,
    };
  } catch (err) {
    if (isStale() || (err instanceof Error && err.name === 'AbortError')) {
      return { kind: 'stale' };
    }
    const fallback = `Local NLP service unavailable on ${LOOPBACK_HOST}:${port}.`;
    const message = sanitizeUserMessage(err instanceof Error ? err.message : '', fallback);
    return { kind: 'error', port, message };
  }
}

export function getVerifiedModelDisplay(
  analysis: AnalysisResult | null | undefined,
): VerifiedModelDisplay | null {
  if (!analysis || !matchesFrozenModel(analysis)) return null;
  return {
    modelId: VERIFIED_MODEL_ID,
    threshold: VERIFIED_MODEL_THRESHOLD,
    providerVersion: analysis.providerVersion,
    confidenceCalibrated: Boolean(
      analysis.capabilities.supportsConfidence && analysis.capabilities.confidenceCalibrated,
    ),
  };
}

export function formatConfidenceBadge(
  confidence: number,
  analysis: Pick<AnalysisResult, 'source' | 'status' | 'capabilities'>,
): { text: string; title: string } {
  const isCalibratedModel = analysis.status === 'complete'
    && analysis.source === 'model'
    && analysis.capabilities.supportsConfidence
    && analysis.capabilities.confidenceCalibrated;
  if (isCalibratedModel) {
    return {
      text: `P(actionable) ${confidence.toFixed(3)}`,
      title: `Calibrated P(actionable) probability (${VERIFIED_MODEL_ID} threshold ${VERIFIED_MODEL_THRESHOLD})`,
    };
  }
  const isDemo = analysis.source === 'synthetic_demo';
  if (analysis.capabilities.confidenceCalibrated && !isDemo) {
    return {
      text: `Conf ${(confidence * 100).toFixed(0)}%`,
      title: 'Calibrated model confidence',
    };
  }
  return {
    text: `${isDemo ? 'Demo' : 'Uncalibrated'} score ${confidence.toFixed(2)}`,
    title: 'Uncalibrated score (not a calibrated probability)',
  };
}

export function liveUnavailableAnalysis(
  run: Run,
  configuredPort: number | null,
  cancelled = false,
): AnalysisResult {
  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch: run.result!,
    scope: { includeRepliesInAnalysis: false },
  };
  if (cancelled) {
    return unavailableAnalysis(
      request,
      'Local NLP analysis was cancelled before completing. No classification counts are reported.',
    );
  }
  if (configuredPort !== null) {
    return unavailableAnalysis(
      request,
      `Analysis unavailable until started. Click "Run local NLP analysis" to send this validated batch to http://${LOOPBACK_HOST}:${configuredPort}.`,
    );
  }
  return unavailableAnalysis(
    request,
    'Analysis unavailable. Configure the local loopback NLP service (127.0.0.1) to classify actionable suggestions.',
  );
}
