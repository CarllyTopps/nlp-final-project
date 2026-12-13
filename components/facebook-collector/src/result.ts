import type { CollectionResult, CommentKind, CommentObservation, CoverageState, Issue, ObservedComment, PostTarget } from './contracts.ts';

export function emptyResult(target: PostTarget | null, includeReplies: boolean): CollectionResult {
  return {
    schemaVersion: 1, postRef: target?.url ?? null, surface: target?.surface ?? null,
    scope: { includeReplies }, status: 'failed', comments: [], issues: [],
    coverage: {
      collected: 0, reportedEligibleTotal: null, duplicatesSuppressed: 0, skippedCandidates: 0,
      topLevel: { state: 'unknown', collected: 0 },
      replies: { state: includeReplies ? 'unknown' : 'excluded', collected: 0 },
    },
  };
}

export function failure(target: PostTarget | null, replies: boolean, code: string, message: string): CollectionResult {
  const result = emptyResult(target, replies);
  result.issues.push({ code, message });
  return result;
}

export class CommentBatch {
  private records = new Map<string, ObservedComment>();
  private duplicates = new Map<string, number>();
  private skipped = { top_level: 0, reply: 0 };
  private omissions = new Map<string, NonNullable<CommentObservation['omissions']>[number]>();
  private limited = new Set<CommentKind>();
  private conflicts = new Set<CommentKind>();
  private latest?: CommentObservation;
  private readonly maxRecords: number;
  private readonly includeReplies: boolean;

  constructor(maxRecords: number, includeReplies: boolean) {
    this.maxRecords = maxRecords;
    this.includeReplies = includeReplies;
  }

  observe(snapshot: CommentObservation): void {
    this.latest = snapshot;
    if (snapshot.omissions) {
      for (const item of snapshot.omissions) {
        if (item.reason === 'translated') this.records.delete(item.sourceId);
        if (!this.records.has(item.sourceId)) this.omissions.set(item.sourceId, item);
      }
    } else {
      this.skipped.top_level = Math.max(this.skipped.top_level, snapshot.skipped.top_level);
      this.skipped.reply = Math.max(this.skipped.reply, snapshot.skipped.reply);
    }
    const seenHere = new Map<string, number>();
    for (const record of snapshot.records) {
      this.omissions.delete(record.sourceId);
      const previous = this.records.get(record.sourceId);
      if (previous) {
        if (previous.text !== record.text || previous.parentId !== record.parentId || previous.kind !== record.kind) {
          this.conflicts.add(previous.kind);
          this.conflicts.add(record.kind);
          continue;
        }
        const seen = seenHere.get(record.sourceId) ?? 0;
        if (seen > 0) this.duplicates.set(record.sourceId, Math.max(seen, this.duplicates.get(record.sourceId) ?? 0));
        seenHere.set(record.sourceId, seen + 1);
        continue;
      }
      if (this.records.size === this.maxRecords) {
        this.limited.add(record.kind);
        continue;
      }
      this.records.set(record.sourceId, record);
      seenHere.set(record.sourceId, 1);
    }
  }

  get hasOverflow(): boolean {
    return this.limited.size > 0;
  }

  get atCapacity(): boolean {
    return this.records.size === this.maxRecords;
  }

  get collected(): number {
    return this.records.size;
  }

  finish(target: PostTarget, stop?: Issue): CollectionResult {
    const result = emptyResult(target, this.includeReplies);
    const skipped = { ...this.skipped };
    const reasons = new Set<string>();
    for (const item of this.omissions.values()) {
      skipped[item.kind]++;
      reasons.add(item.reason);
    }
    const refs = new Map([...this.records.keys()].map((sourceId, index) => [sourceId, `c${index + 1}`]));
    for (const [sourceId, record] of this.records) {
      const parentRef = record.kind === 'reply' && record.parentId ? refs.get(record.parentId) ?? null : null;
      result.comments.push({ commentRef: refs.get(sourceId)!, text: record.text, kind: record.kind, parentRef });
    }
    const state = (kind: CommentKind, observed: CoverageState): CoverageState =>
      observed !== 'excluded' && (skipped[kind] || this.limited.has(kind) || this.conflicts.has(kind))
        ? 'incomplete' : observed;
    const replies = result.comments.filter(comment => comment.kind === 'reply').length;
    result.coverage = {
      collected: result.comments.length,
      reportedEligibleTotal: null,
      duplicatesSuppressed: [...this.duplicates.values()].reduce((sum, count) => sum + count, 0),
      skippedCandidates: skipped.top_level + skipped.reply,
      topLevel: { state: state('top_level', this.latest?.top ?? 'unknown'), collected: result.comments.length - replies },
      replies: { state: state('reply', this.latest?.replies ?? 'excluded'), collected: replies },
    };
    if (stop) result.issues.push(stop);
    if (reasons.has('translated')) result.issues.push({ code: 'translated_text', message: 'A translation was indicated and the original could not be confirmed.' });
    if (reasons.has('truncated')) result.issues.push({ code: 'truncated_text', message: 'Some text remained collapsed.' });
    if (['gif', 'sticker', 'image'].some(reason => reasons.has(reason))) {
      result.issues.push({ code: 'unsupported_media', message: 'Media-only candidates were excluded from the text batch.' });
    }
    if (this.skipped.top_level || this.skipped.reply || reasons.has('ambiguous')) {
      result.issues.push({ code: 'ambiguous_record', message: 'Some rendered candidates had missing, ambiguous, or truncated text or identity.' });
    }
    if (this.conflicts.size) {
      result.issues.push({ code: 'identity_conflict', message: 'A record identifier was observed with conflicting contents; the first observation was retained.' });
    }
    result.status = result.coverage.topLevel.state === 'complete'
      && ['complete', 'excluded'].includes(result.coverage.replies.state) ? 'complete' : 'partial';
    if (result.status === 'partial' && !result.issues.length) {
      result.issues.push({ code: 'coverage_unknown', message: 'The eligible comment thread could not be verified as exhausted.' });
    }
    return result;
  }
}
