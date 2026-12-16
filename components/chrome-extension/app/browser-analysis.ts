import { emptyResult } from '../../facebook-collector/src/result.ts';
import {
  failedAnalysis,
  unavailableAnalysis,
  validateAnalysisRequest,
  validateAnalysisResult,
  type AnalysisProvider,
  type AnalysisRequest,
  type AnalysisResult,
  type CommentClassification,
} from './analysis-contract.ts';

export interface BrowserTfidfSection {
  analyzer: string;
  ngramRange: [number, number];
  sublinearTf: boolean;
  weight: number;
  terms: string[];
  idf: number[];
  coef: number[];
}

export interface BrowserModelArtifact {
  schemaVersion: 1;
  modelId: string;
  providerVersion: string;
  normalizationVersion: string;
  modelSha256: string;
  decisionThreshold: number;
  confidenceCalibrated: boolean;
  intercept: number;
  calibrator: { method: 'sigmoid'; a: number; b: number };
  word: BrowserTfidfSection;
  charWb: BrowserTfidfSection;
}

// --- Stage 1 & 2 normalization (100% parity with civiclens_nlp/normalize.py) ---

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g;
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+|\b[\w.-]+\.(?:com|ph|net|org|gov|edu|io|co)(?:\/[^\s<>"']*)?/gi;
const URL_STRICT_RE = /(?:https?:\/\/|www\.)[^\s<>"']+/g;
const MENTION_RE = /@[\w.$-]+/g;
const PHONE_RE = /(?<!\w)(?:\+?63|0)\d[\d\s\-().]{5,}\d(?!\w)/g;
const LONG_DIGITS_RE = /\d{4,}/g;
const WS_RE = /\s+/g;

const HONORIFICS = [
  'Mr', 'Mrs', 'Ms', 'Mister', "Ma'am", 'Mam', 'Sir', 'Madam',
  'Dr', 'Engr', 'Atty', 'Hon', 'Governor', 'Mayor', 'President',
];
const NAME_AFTER_HONORIFIC_RE = new RegExp(
  '\\b(?:' + HONORIFICS.map(h => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  + ')\\.?\\s+(?:[A-Z][a-z]+\\s+){0,2}[A-Z][a-z]+\\b',
  'g',
);
const SIR_MADAM_RE = /\b(?:si\s+[A-Z][a-z]+|kung\s+si\s+[A-Z][a-z]+|Mr\.?\s*[A-Z][a-z]+|Mrs\.?\s*[A-Z][a-z]+|Ms\.?\s*[A-Z][a-z]+)\b/g;
const NATIVE_NAME_RE = /\b(?:ni|si|kay|niya|nila)\s+[A-Z][a-z]{2,}\b/g;
const ADDRESS_RE = /\b\d{1,4}\s+[A-Z][a-z]+\s+(?:Street|St\.|Avenue|Ave\.|Road|Rd\.|Barangay|Blk\.|Block|Floor|Fl\.|Phase|Puro| sitio)\b/gi;
const PLATE_RE = /\b[A-Z]{3}\s?\d{3}\s?[A-Z]{1,2}\b/g;

const SPLIT_PLACEHOLDER_RE = /(<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>)/g;
const EXACT_PLACEHOLDER_RE = /^<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>$/;
const WORD_TOKEN_RE = /<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>|(?<![\p{L}\p{N}_])[\p{L}\p{N}_]{2,}(?![\p{L}\p{N}_])/gu;

export function normalizeForInference(text: string): string {
  if (!text) return '';
  let out = text.normalize('NFC');
  out = out.replace(ZERO_WIDTH_RE, '');
  out = out.replace(EMAIL_RE, '<EMAIL>');
  out = out.replace(URL_RE, '<URL>');
  out = out.replace(MENTION_RE, '<USER>');
  out = out.replace(PHONE_RE, '<PHONE>');
  out = out.replace(LONG_DIGITS_RE, '<NUM>');
  out = out.replace(WS_RE, ' ').trim();
  if (!out) return '';

  // Stage 2 PII scrubbing in exact Python order
  out = out.replace(EMAIL_RE, '<EMAIL>');
  out = out.replace(URL_STRICT_RE, '<URL>');
  out = out.replace(MENTION_RE, '<USER>');
  out = out.replace(PHONE_RE, '<PHONE>');
  out = out.replace(ADDRESS_RE, m => m.replace(/\d+/g, '<NUM>'));
  out = out.replace(PLATE_RE, '<NUM>');
  out = out.replace(NAME_AFTER_HONORIFIC_RE, '<NAME>');
  out = out.replace(SIR_MADAM_RE, '<NAME>');
  out = out.replace(NATIVE_NAME_RE, m => m.split(' ')[0] + ' <NAME>');
  out = out.replace(LONG_DIGITS_RE, '<NUM>');
  return out;
}

function placeholderSafeLowercase(text: string): string {
  if (!text) return '';
  const parts = text.split(SPLIT_PLACEHOLDER_RE);
  let res = '';
  for (const part of parts) {
    if (!part) continue;
    res += EXACT_PLACEHOLDER_RE.test(part) ? part : part.toLowerCase();
  }
  return res;
}

interface CompiledSection {
  minN: number;
  maxN: number;
  sublinearTf: boolean;
  weight: number;
  idf: Float64Array;
  coef: Float64Array;
  index: Map<string, number>;
}

function compileSection(sec: BrowserTfidfSection): CompiledSection {
  const index = new Map<string, number>();
  const n = sec.terms.length;
  const idf = new Float64Array(n);
  const coef = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    index.set(sec.terms[i], i);
    idf[i] = sec.idf[i];
    coef[i] = sec.coef[i];
  }
  return {
    minN: sec.ngramRange[0],
    maxN: sec.ngramRange[1],
    sublinearTf: sec.sublinearTf,
    weight: sec.weight,
    idf,
    coef,
    index,
  };
}

function dotTfidf(counts: Map<number, number>, sec: CompiledSection): number {
  if (counts.size === 0) return 0;
  let normSq = 0;
  let dot = 0;
  for (const [idx, tf] of counts) {
    const val = (sec.sublinearTf ? 1 + Math.log(tf) : tf) * sec.idf[idx];
    normSq += val * val;
    dot += val * sec.coef[idx];
  }
  if (normSq <= 0) return 0;
  return (dot / Math.sqrt(normSq)) * sec.weight;
}

function wordCounts(preprocessed: string, sec: CompiledSection): Map<number, number> {
  const tokens = preprocessed.match(WORD_TOKEN_RE) ?? [];
  const counts = new Map<number, number>();
  const len = tokens.length;
  for (let i = 0; i < len; i++) {
    const u = sec.index.get(tokens[i]);
    if (u !== undefined) counts.set(u, (counts.get(u) ?? 0) + 1);
    if (sec.maxN >= 2 && i + 1 < len) {
      const bi = sec.index.get(tokens[i] + ' ' + tokens[i + 1]);
      if (bi !== undefined) counts.set(bi, (counts.get(bi) ?? 0) + 1);
    }
  }
  return counts;
}

function charWbCounts(preprocessed: string, sec: CompiledSection): Map<number, number> {
  const collapsed = preprocessed.replace(WS_RE, ' ');
  const counts = new Map<number, number>();
  const words = collapsed.split(' ');
  for (const w of words) {
    if (!w) continue;
    const chars = Array.from(' ' + w + ' ');
    const n = chars.length;
    for (let k = sec.minN; k <= Math.min(sec.maxN, n); k++) {
      for (let i = 0; i <= n - k; i++) {
        const gram = chars.slice(i, i + k).join('');
        const idx = sec.index.get(gram);
        if (idx !== undefined) counts.set(idx, (counts.get(idx) ?? 0) + 1);
      }
    }
  }
  return counts;
}

export class CompiledBrowserModel {
  readonly modelId: string;
  readonly providerVersion: string;
  readonly decisionThreshold: number;
  readonly confidenceCalibrated: boolean;
  private readonly intercept: number;
  private readonly calA: number;
  private readonly calB: number;
  private readonly word: CompiledSection;
  private readonly charWb: CompiledSection;

  constructor(artifact: BrowserModelArtifact) {
    this.modelId = artifact.modelId;
    this.providerVersion = artifact.providerVersion;
    this.decisionThreshold = artifact.decisionThreshold;
    this.confidenceCalibrated = artifact.confidenceCalibrated;
    this.intercept = artifact.intercept;
    this.calA = artifact.calibrator.a;
    this.calB = artifact.calibrator.b;
    this.word = compileSection(artifact.word);
    this.charWb = compileSection(artifact.charWb);
  }

  predictNormalized(normalizedText: string): { label: 'actionable' | 'other'; confidence: number } {
    const pre = placeholderSafeLowercase(normalizedText);
    const score =
      dotTfidf(wordCounts(pre, this.word), this.word) +
      dotTfidf(charWbCounts(pre, this.charWb), this.charWb) +
      this.intercept;
    const logit = this.calA * score + this.calB;
    const prob = logit >= 0
      ? 1 / (1 + Math.exp(-logit))
      : Math.exp(logit) / (1 + Math.exp(logit));
    const label = prob >= this.decisionThreshold ? 'actionable' : 'other';
    return { label, confidence: Math.round(prob * 1e6) / 1e6 };
  }
}

export type BrowserModelLoader = () => Promise<BrowserModelArtifact>;

declare const __CIVICLENS_TEST_BUILD__: boolean;
declare const __CIVICLENS_MODEL_SHA256__: string;

class InvalidModel extends Error {}

function validSection(section: BrowserTfidfSection, analyzer: string): boolean {
  const { terms, idf, coef, ngramRange } = section;
  return section.analyzer === analyzer && typeof section.sublinearTf === 'boolean'
    && Number.isFinite(section.weight)
    && Array.isArray(ngramRange) && ngramRange.length === 2 && ngramRange.every(Number.isSafeInteger)
    && ngramRange[0] >= 1 && ngramRange[0] <= ngramRange[1]
    && (analyzer === 'word' ? ngramRange[0] === 1 && ngramRange[1] <= 2 : ngramRange[0] <= 3)
    && Array.isArray(terms) && terms.length > 0 && terms.every(t => typeof t === 'string' && t.length > 0)
    && new Set(terms).size === terms.length
    && Array.isArray(idf) && idf.length === terms.length && idf.every(v => Number.isFinite(v) && v > 0)
    && Array.isArray(coef) && coef.length === terms.length && coef.every(Number.isFinite);
}

function compileArtifact(artifact: BrowserModelArtifact): CompiledBrowserModel {
  try {
    if (artifact.schemaVersion !== 1 || artifact.modelId !== 'EXP-10'
        || artifact.decisionThreshold !== 0.335 || artifact.confidenceCalibrated !== true
        || artifact.normalizationVersion !== 'civiclens-v2-parity-1'
        || typeof artifact.providerVersion !== 'string' || !artifact.providerVersion.trim()
        || !/^[a-f0-9]{64}$/.test(artifact.modelSha256)
        || !Number.isFinite(artifact.intercept) || artifact.calibrator.method !== 'sigmoid'
        || !Number.isFinite(artifact.calibrator.a) || !Number.isFinite(artifact.calibrator.b)
        || !validSection(artifact.word, 'word') || !validSection(artifact.charWb, 'char_wb')) {
      throw new InvalidModel();
    }
    return new CompiledBrowserModel(artifact);
  } catch {
    throw new InvalidModel();
  }
}

async function defaultExtensionModelLoader(): Promise<BrowserModelArtifact> {
  const url = typeof chrome !== 'undefined' && chrome.runtime?.getURL
    ? chrome.runtime.getURL('exp10-model.json')
    : './exp10-model.json';
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('Model unavailable');
  const bytes = await res.arrayBuffer();
  try {
    const testBuild = typeof __CIVICLENS_TEST_BUILD__ !== 'undefined' && __CIVICLENS_TEST_BUILD__ === true;
    if (!testBuild) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      if (typeof __CIVICLENS_MODEL_SHA256__ !== 'string' || hex !== __CIVICLENS_MODEL_SHA256__) {
        throw new InvalidModel();
      }
    }
    const artifact: BrowserModelArtifact = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!testBuild && (artifact.providerVersion !== 'civiclens-nlp-0.1.0-EXP-10'
        || artifact.modelSha256 !== '3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378')) {
      throw new InvalidModel();
    }
    return artifact;
  } catch {
    throw new InvalidModel();
  }
}

export class BrowserAnalysisProvider implements AnalysisProvider {
  readonly id = 'browser-exp10';
  private compiledPromise: Promise<CompiledBrowserModel> | null = null;
  private readonly loader: BrowserModelLoader;

  constructor(loader: BrowserModelLoader = defaultExtensionModelLoader) {
    this.loader = loader;
  }

  private async getModel(): Promise<CompiledBrowserModel> {
    if (!this.compiledPromise) {
      this.compiledPromise = this.loader()
        .then(compileArtifact)
        .catch(err => {
          this.compiledPromise = null;
          throw err;
        });
    }
    return this.compiledPromise;
  }

  async analyze(request: AnalysisRequest, signal?: AbortSignal): Promise<AnalysisResult> {
    const reqErr = validateAnalysisRequest(request);
    if (reqErr) {
      const safeReq: AnalysisRequest = {
        schemaVersion: 1,
        batch: emptyResult(null, false),
        scope: { includeRepliesInAnalysis: Boolean(request?.scope?.includeRepliesInAnalysis) },
      };
      return failedAnalysis(safeReq, 'model', 'civiclens-browser-exp10', 'invalid_request', reqErr);
    }
    if (request.fixtureId !== undefined) {
      return failedAnalysis(
        request,
        'model',
        'civiclens-browser-exp10',
        'invalid_request',
        'Synthetic fixture IDs are not accepted by the live browser model.',
      );
    }
    if (signal?.aborted) {
      throw new DOMException('Analysis cancelled.', 'AbortError');
    }

    let model: CompiledBrowserModel;
    try {
      model = await this.getModel();
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Analysis cancelled.', 'AbortError');
      return unavailableAnalysis(
        request,
        error instanceof InvalidModel
          ? 'The built-in model failed verification. You can still read Comments. Install the complete CivicLens package before trying again.'
          : 'The built-in model could not be loaded. You can still read Comments. Retry analysis or reinstall the complete CivicLens package.',
      );
    }
    if (signal?.aborted) {
      throw new DOMException('Analysis cancelled.', 'AbortError');
    }

    const { comments, coverage, postRef } = request.batch;
    const includeReplies = request.scope.includeRepliesInAnalysis;
    const classifications: CommentClassification[] = [];
    const actionableRefs: string[] = [];
    let excludedByScope = 0;
    let unprocessed = 0;

    for (let i = 0; i < comments.length; i++) {
      if (signal?.aborted) {
        throw new DOMException('Analysis cancelled.', 'AbortError');
      }
      const c = comments[i];
      if (!includeReplies && c.kind === 'reply') {
        excludedByScope++;
        continue;
      }
      const norm = normalizeForInference(c.text);
      if (!norm.trim()) {
        unprocessed++;
        continue;
      }
      const pred = model.predictNormalized(norm);
      classifications.push({
        commentRef: c.commentRef,
        label: pred.label,
        confidence: pred.confidence,
      });
      if (pred.label === 'actionable') {
        actionableRefs.push(c.commentRef);
      }
    }

    const analyzed = classifications.length;
    const actionable = actionableRefs.length;
    const other = analyzed - actionable;
    const result: AnalysisResult = {
      schemaVersion: 1,
      postRef,
      source: 'model',
      providerVersion: model.providerVersion,
      scope: { includeRepliesInAnalysis: includeReplies },
      capabilities: {
        supportsConfidence: true,
        confidenceCalibrated: model.confidenceCalibrated,
      },
      status: 'complete',
      counts: {
        collected: coverage.collected,
        analyzed,
        actionable,
        other,
        excludedByScope,
        unprocessed,
        actionableRate: analyzed > 0 ? actionable / analyzed : null,
      },
      classifications,
      topics: {
        status: 'unavailable',
        reason: 'Topic modeling is not enabled.',
        overlappingAssignments: false,
        items: [],
        unassignedCommentRefs: actionableRefs,
      },
    };

    const resErr = validateAnalysisResult(result, request);
    if (resErr) {
      return failedAnalysis(request, 'model', model.providerVersion, 'invalid_result', resErr);
    }
    return result;
  }
}

export const browserAnalysisProvider = new BrowserAnalysisProvider();
