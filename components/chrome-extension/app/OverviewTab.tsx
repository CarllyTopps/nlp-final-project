import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  MessageSquareText,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { Run } from './protocol.ts';
import {
  formatDuration,
  type AnalysisSnapshot,
  type OutcomeSummary,
} from './view-model.ts';
import styles from './panel.module.css';

export function OverviewTab({
  run,
  outcome,
  analysis,
  unlinkedReplies,
  onOpenComments,
  onOpenTopics,
  onAnalyzeAnother,
}: {
  run: Run;
  outcome: OutcomeSummary;
  analysis: AnalysisSnapshot | null;
  unlinkedReplies: number;
  onOpenComments: () => void;
  onOpenTopics: () => void;
  onAnalyzeAnother: () => void;
}) {
  const result = run.result!;
  const { coverage } = result;
  const hasComments = coverage.collected > 0;

  return (
    <section className={styles.stack} aria-label="Collection overview">
      <div className={`${styles.banner} ${styles['banner_' + outcome.tone]}`} role="status">
        <div className={styles.bannerHeader}>
          {outcome.tone === 'complete'
            ? <CheckCircle2 size={17} aria-hidden="true" />
            : <AlertTriangle size={17} aria-hidden="true" />}
          <h2>{outcome.headline}</h2>
        </div>
        <p>{outcome.summary}</p>
        {outcome.caveats.length > 0 && (
          <ul className={styles.caveatList}>
            {outcome.caveats.map(issue => (
              <li key={issue.code}>{issue.message}</li>
            ))}
          </ul>
        )}
        {outcome.guidance && <p className={styles.guidance}>{outcome.guidance}</p>}
      </div>

      <div className={styles.statsGrid} aria-label="Collection statistics">
        <div className={styles.statTile}>
          <strong>{coverage.collected}</strong>
          <span>Collected</span>
        </div>
        <div className={styles.statTile}>
          <strong>{coverage.topLevel.collected}</strong>
          <span>Top-level</span>
        </div>
        <div className={styles.statTile}>
          <strong>{run.options.includeReplies ? coverage.replies.collected : 'Excluded'}</strong>
          <span>Replies</span>
        </div>
        <div className={styles.statTile}>
          <strong>{formatDuration(run.elapsedMs ?? 0)}</strong>
          <span>Elapsed · {run.actions} actions</span>
        </div>
      </div>

      <p className={styles.coverageLine}>
        {outcome.coverageLine}
        {unlinkedReplies > 0 && ` · ${unlinkedReplies} unlinked ${unlinkedReplies === 1 ? 'reply' : 'replies'}`}
      </p>

      {hasComments ? (
        <button type="button" className={styles.primaryBtn} onClick={onOpenComments}>
          <MessageSquareText size={16} aria-hidden="true" />
          Explore {coverage.collected} {coverage.collected === 1 ? 'comment' : 'comments'}
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      ) : (
        <button type="button" className={styles.primaryBtn} onClick={onAnalyzeAnother}>
          <RotateCcw size={16} aria-hidden="true" />
          Analyze another post
        </button>
      )}

      <section className={styles.readinessCard} aria-label="NLP analysis status">
        <div className={styles.rowBetween}>
          <h3>NLP classification &amp; topics</h3>
          <span className={styles.neutralPill}>
            {analysis ? analysis.modelVersion : 'Not connected'}
          </span>
        </div>
        {!analysis ? (
          <>
            <p className={styles.muted}>
              Analysis unavailable. No NLP model is connected to classify actionable suggestions or
              discover topics for live Facebook comments yet.
            </p>
            <div className={styles.rowBetween}>
              <span className={styles.muted}>0 analyzed · Actionable rate unavailable</span>
              <button type="button" className={styles.linkBtn} onClick={onOpenTopics}>
                <Sparkles size={13} aria-hidden="true" />
                Topics status
              </button>
            </div>
          </>
        ) : (
          <p className={styles.muted}>
            {analysis.analyzed} analyzed · {analysis.actionable} actionable · {analysis.other} other
          </p>
        )}
      </section>

      <details className={styles.disclosure}>
        <summary>
          Collection details <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <dl className={styles.diagList}>
          {outcome.diagnostics.map(row => (
            <div key={row.label} className={styles.diagRow}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}
