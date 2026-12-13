import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  MessageSquareText,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { AnalysisResult } from './analysis-contract.ts';
import type { Run } from './protocol.ts';
import {
  formatDuration,
  formatPercent,
  type OutcomeSummary,
} from './view-model.ts';
import styles from './panel.module.css';

export function OverviewTab({
  run,
  outcome,
  analysis,
  unlinkedReplies,
  onOpenComments,
  onOpenActionableComments,
  onOpenTopics,
  onSelectTopic,
  onRetryAnalysis,
  onAnalyzeAnother,
}: {
  run: Run;
  outcome: OutcomeSummary;
  analysis: AnalysisResult;
  unlinkedReplies: number;
  onOpenComments: () => void;
  onOpenActionableComments: () => void;
  onOpenTopics: () => void;
  onSelectTopic: (topicId: string) => void;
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
  const leadingTopics = analysis.topics.status === 'available'
    ? [...analysis.topics.items]
      .sort((a, b) => b.commentRefs.length - a.commentRefs.length)
      .slice(0, 3)
    : [];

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

      {analyzedComplete ? (
        <>
          <div className={styles.statsGrid} aria-label="Analysis statistics">
            <div className={`${styles.statTile} ${styles.statActionable}`}>
              <strong>{counts.actionable}</strong>
              <span>Actionable</span>
            </div>
            <div className={styles.statTile}>
              <strong>{formatPercent(counts.actionableRate)}</strong>
              <span>Actionable rate</span>
            </div>
            <div className={styles.statTile}>
              <strong>{counts.analyzed}</strong>
              <span>Analyzed ({counts.other} other)</span>
            </div>
            <div className={styles.statTile}>
              <strong>{counts.collected}</strong>
              <span>Collected · {formatDuration(run.elapsedMs ?? 0)}</span>
            </div>
          </div>

          {counts.analyzed > 0 && (
            <div className={styles.barCard} aria-label="Classification breakdown">
              <div className={styles.barHeader}>
                <span>Actionable ({counts.actionable})</span>
                <span>Other ({counts.other})</span>
              </div>
              <div
                className={styles.stackedBar}
                role="img"
                aria-label={`${counts.actionable} actionable (${formatPercent(counts.actionableRate)}) and ${counts.other} other out of ${counts.analyzed} analyzed comments`}
              >
                {counts.actionable > 0 && (
                  <div
                    className={styles.barActionable}
                    style={{ width: `${actionablePct}%` }}
                  />
                )}
                {counts.other > 0 && (
                  <div
                    className={styles.barOther}
                    style={{ width: `${otherPct}%` }}
                  />
                )}
              </div>
              <p className={styles.muted}>
                Denominator: {counts.analyzed} analyzed
                {counts.excludedByScope > 0 && ` · ${counts.excludedByScope} ${counts.excludedByScope === 1 ? 'reply' : 'replies'} excluded from NLP scope`}
                {counts.unprocessed > 0 && ` · ${counts.unprocessed} unprocessed`}
              </p>
            </div>
          )}

          <p className={styles.coverageLine}>
            {outcome.coverageLine}
            {unlinkedReplies > 0 && ` · ${unlinkedReplies} unlinked ${unlinkedReplies === 1 ? 'reply' : 'replies'}`}
          </p>

          {counts.actionable > 0 ? (
            <button type="button" className={styles.primaryBtn} onClick={onOpenActionableComments}>
              <MessageSquareText size={16} aria-hidden="true" />
              Review {counts.actionable} actionable {counts.actionable === 1 ? 'suggestion' : 'suggestions'}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          ) : hasComments ? (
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

          <section className={styles.readinessCard} aria-label="Leading discovered topics">
            <div className={styles.rowBetween}>
              <h3>Leading topics</h3>
              <button type="button" className={styles.linkBtn} onClick={onOpenTopics}>
                <Sparkles size={13} aria-hidden="true" />
                View all topics
              </button>
            </div>

            {analysis.topics.status === 'available' ? (
              <div className={styles.topicPreviewList}>
                {leadingTopics.map(topic => {
                  const pct = counts.actionable > 0
                    ? Math.round((topic.commentRefs.length / counts.actionable) * 100)
                    : 0;
                  return (
                    <button
                      key={topic.topicId}
                      type="button"
                      className={styles.topicPreviewRow}
                      onClick={() => onSelectTopic(topic.topicId)}
                    >
                      <div className={styles.rowBetween}>
                        <strong>{topic.label}</strong>
                        <span className={styles.chip}>
                          {topic.commentRefs.length} {topic.commentRefs.length === 1 ? 'suggestion' : 'suggestions'}
                        </span>
                      </div>
                      <div className={styles.miniBarTrack} aria-hidden="true">
                        <div className={styles.miniBarFill} style={{ width: `${pct}%` }} />
                      </div>
                      <span className={styles.muted}>{topic.keywords.slice(0, 4).join(' · ')}</span>
                    </button>
                  );
                })}
                {analysis.topics.unassignedCommentRefs.length > 0 && (
                  <p className={styles.muted}>
                    {analysis.topics.unassignedCommentRefs.length} unassigned actionable{' '}
                    {analysis.topics.unassignedCommentRefs.length === 1 ? 'suggestion' : 'suggestions'}
                  </p>
                )}
              </div>
            ) : (
              <p className={styles.muted}>
                {analysis.topics.reason ?? 'Topics are unavailable for this batch.'}
              </p>
            )}
          </section>
        </>
      ) : (
        <>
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
              <span className={analysis.status === 'failed' ? `${styles.badge} ${styles.tone_failed}` : styles.neutralPill}>
                {analysis.status === 'failed' ? (
                  <>
                    <XCircle size={12} aria-hidden="true" />
                    Analysis failed
                  </>
                ) : 'Not connected'}
              </span>
            </div>
            <p className={styles.muted}>
              {analysis.status === 'failed'
                ? (analysis.issue?.message ?? 'Classification failed. No classification counts are reported.')
                : 'Analysis unavailable. No NLP model is connected to classify actionable suggestions or discover topics for live Facebook comments yet.'}
            </p>
            <div className={styles.rowBetween}>
              <span className={styles.muted}>0 analyzed · Actionable rate unavailable</span>
              {analysis.status === 'failed' && onRetryAnalysis ? (
                <button type="button" className={styles.linkBtn} onClick={onRetryAnalysis}>
                  <RotateCcw size={13} aria-hidden="true" />
                  Retry analysis
                </button>
              ) : (
                <button type="button" className={styles.linkBtn} onClick={onOpenTopics}>
                  <Sparkles size={13} aria-hidden="true" />
                  Topics status
                </button>
              )}
            </div>
          </section>
        </>
      )}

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
