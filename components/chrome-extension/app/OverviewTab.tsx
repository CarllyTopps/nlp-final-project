import React from 'react';
import {
  ArrowRight,
  Play,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import type { AnalysisResult } from './analysis-contract.ts';
import type { Run } from './protocol.ts';
import { formatPercent, type OutcomeSummary } from './view-model.ts';
import styles from './panel.module.css';

export function OverviewTab({
  run,
  analysis,
  isFullView,
  liveIncludeReplies,
  onLiveIncludeRepliesChange,
  onRunLiveAnalysis,
  onOpenComments,
  onOpenActionableComments,
  onRetryAnalysis,
  onAnalyzeAnother,
}: {
  run: Run;
  outcome?: OutcomeSummary;
  analysis: AnalysisResult;
  unlinkedReplies?: number;
  isDemo?: boolean;
  isFullView: boolean;
  liveIncludeReplies: boolean;
  onLiveIncludeRepliesChange?: (next: boolean) => void;
  onRunLiveAnalysis?: () => void;
  onOpenComments: () => void;
  onOpenActionableComments: () => void;
  onRetryAnalysis?: () => void;
  onAnalyzeAnother: () => void;
}) {
  const result = run.result!;
  const { coverage } = result;
  const hasComments = coverage.collected > 0;
  const analyzedComplete = analysis.status === 'complete';
  const { counts } = analysis;
  const actionablePct = counts.actionableRate !== null ? counts.actionableRate * 100 : 0;
  const otherPct = counts.analyzed > 0 ? 100 - actionablePct : 0;

  // Before analysis runs: clean summary + single "Run analysis" button
  if (!analyzedComplete) {
    return (
      <section
        className={isFullView ? styles.overviewGridWide : styles.stack}
        aria-label="Collection overview"
      >
        <section className={styles.heroCard} aria-label="Ready to analyze">
          <div className={styles.heroTop}>
            <span className={styles.heroLabel}>Comments collected</span>
            <div className={styles.heroMetric}>
              <strong>{coverage.collected}</strong>
            </div>
          </div>

          {(analysis.status === 'failed' || (analysis.status === 'unavailable' && analysis.issue?.message?.startsWith('Built-in'))) && (
            <p className={styles.inlineNotice} role="status">
              <XCircle size={14} aria-hidden="true" />
              <span>{analysis.issue?.message ?? 'Analysis could not complete. Please try again.'}</span>
            </p>
          )}

          {hasComments ? (
            <div className={styles.localRunBlock}>
              {coverage.replies.collected > 0 && onLiveIncludeRepliesChange && (
                <label className={styles.checkbox}>
                  <input
                    type="checkbox"
                    checked={liveIncludeReplies}
                    onChange={e => onLiveIncludeRepliesChange(e.target.checked)}
                  />
                  <span>Include replies in analysis</span>
                </label>
              )}
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={analysis.status === 'failed' && onRetryAnalysis ? onRetryAnalysis : onRunLiveAnalysis}
              >
                <Play size={16} aria-hidden="true" />
                {analysis.status === 'failed' ? 'Retry analysis' : 'Run analysis'}
              </button>
            </div>
          ) : (
            <div className={styles.localRunBlock}>
              <p className={styles.muted}>No comments were found on this post.</p>
              <button type="button" className={styles.primaryBtn} onClick={onAnalyzeAnother}>
                <RotateCcw size={16} aria-hidden="true" />
                Analyze another post
              </button>
            </div>
          )}
        </section>
      </section>
    );
  }

  // After analysis finishes: simple, scannable results card (no technical jargon or topics)
  return (
    <section
      className={isFullView ? styles.overviewGridWide : styles.stack}
      aria-label="Analysis overview"
    >
      <section className={styles.heroCard} aria-label="Analysis statistics">
        <div className={styles.heroTop}>
          <span className={styles.heroLabel}>Actionable suggestions</span>
          <div className={styles.heroMetric}>
            <strong>{counts.actionable}</strong>
            <span className={styles.heroRate}>{formatPercent(counts.actionableRate)}</span>
          </div>
        </div>

        <div className={styles.heroMetaRow}>
          <div>
            <strong>{counts.analyzed}</strong>
            <span>Analyzed</span>
          </div>
          <div>
            <strong>{counts.other}</strong>
            <span>Other</span>
          </div>
        </div>

        <div className={styles.barBlock} aria-label="Classification breakdown">
          <div className={styles.barHeader}>
            <span>Actionable ({counts.actionable})</span>
            <span>Other ({counts.other})</span>
          </div>
          <div className={styles.barTrack} role="img" aria-label={`${counts.actionable} actionable and ${counts.other} other`}>
            <div className={styles.barFillActionable} style={{ width: `${actionablePct}%` }} />
            <div className={styles.barFillOther} style={{ width: `${otherPct}%` }} />
          </div>
        </div>

        {counts.actionable > 0 ? (
          <button type="button" className={styles.primaryBtn} onClick={onOpenActionableComments}>
            View {counts.actionable} actionable {counts.actionable === 1 ? 'suggestion' : 'suggestions'}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className={styles.primaryBtn} onClick={onOpenComments}>
            View {counts.analyzed} {counts.analyzed === 1 ? 'comment' : 'comments'}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        )}
      </section>
    </section>
  );
}
