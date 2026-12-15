import React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  MessageSquareText,
  Play,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { AnalysisResult } from './analysis-contract.ts';
import type { Run } from './protocol.ts';
import {
  getVerifiedModelDisplay,
  type LocalServiceSettings,
} from './service-settings.ts';
import { ServiceSettings } from './ServiceSettings.tsx';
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
  isDemo,
  isFullView,
  serviceSettings,
  liveIncludeReplies,
  onLiveIncludeRepliesChange,
  onRunLiveAnalysis,
  onServiceSettingsChange,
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
  isDemo: boolean;
  isFullView: boolean;
  serviceSettings: LocalServiceSettings | null;
  liveIncludeReplies: boolean;
  onLiveIncludeRepliesChange?: (next: boolean) => void;
  onRunLiveAnalysis?: () => void;
  onServiceSettingsChange?: (next: LocalServiceSettings | null) => void;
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
  const modelDisplay = getVerifiedModelDisplay(analysis);
  const canRunLocalNlp = !isDemo && Boolean(serviceSettings) && hasComments && Boolean(onRunLiveAnalysis);
  const { counts } = analysis;
  const actionablePct = counts.actionableRate !== null ? counts.actionableRate * 100 : 0;
  const otherPct = counts.analyzed > 0 ? 100 - actionablePct : 0;
  const leadingTopics = analysis.topics.status === 'available'
    ? [...analysis.topics.items]
      .sort((a, b) => b.commentRefs.length - a.commentRefs.length)
      .slice(0, 3)
    : [];

  const coverageBanner = (
    <div className={`${styles.bannerCompact} ${styles['banner_' + outcome.tone]}`} role="status">
      <div className={styles.bannerHeader}>
        {outcome.tone === 'complete'
          ? <CheckCircle2 size={15} aria-hidden="true" />
          : <AlertTriangle size={15} aria-hidden="true" />}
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
  );

  const modelDiagnostics = modelDisplay ? [
    { label: 'Model', value: modelDisplay.modelId },
    { label: 'Decision threshold', value: String(modelDisplay.threshold) },
    { label: 'Confidence', value: modelDisplay.confidenceCalibrated ? 'Calibrated P(actionable)' : 'Uncalibrated' },
    { label: 'Provider version', value: modelDisplay.providerVersion },
  ] : [];

  const diagnosticsDisclosure = (
    <details className={styles.disclosure}>
      <summary>
        Collection details <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <dl className={styles.diagList}>
        {modelDiagnostics.map(row => (
          <div key={row.label} className={styles.diagRow}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
        {outcome.diagnostics.map(row => (
          <div key={row.label} className={styles.diagRow}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );

  if (!analyzedComplete) {
    return (
      <section
        className={isFullView ? styles.overviewGridWide : styles.stack}
        aria-label="Collection overview"
      >
        <div className={styles.stack}>
          {coverageBanner}

          <div className={styles.statsGrid} aria-label="Collection statistics">
            <div className={`${styles.statTile} ${styles.statPrimary}`}>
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
              <span>Time · {run.actions} actions</span>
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
        </div>

        <div className={styles.stack}>
          <section className={styles.readinessCard} aria-label="NLP analysis status">
            <div className={styles.rowBetween}>
              <h3>NLP classification &amp; topics</h3>
              <span
                className={analysis.status === 'failed'
                  ? `${styles.badge} ${styles.tone_failed}`
                  : canRunLocalNlp
                    ? styles.chip
                    : styles.neutralPill}
              >
                {analysis.status === 'failed' ? (
                  <>
                    <XCircle size={12} aria-hidden="true" />
                    Analysis failed
                  </>
                ) : canRunLocalNlp
                  ? 'Ready (local)'
                  : 'Not connected'}
              </span>
            </div>
            <p className={styles.muted}>
              {analysis.status === 'failed'
                ? (analysis.issue?.message ?? 'Classification failed. No classification counts are reported.')
                : isDemo
                  ? 'Analysis unavailable. No NLP model is connected to classify actionable suggestions or discover topics for live Facebook comments yet.'
                  : (analysis.issue?.message ?? 'Analysis unavailable. Configure the local loopback NLP service (127.0.0.1) to classify actionable suggestions.')}
            </p>
            {analysis.status === 'unavailable' && canRunLocalNlp && (
              <div className={styles.localRunBlock}>
                {coverage.replies.collected > 0 && onLiveIncludeRepliesChange && (
                  <label className={styles.checkbox}>
                    <input
                      type="checkbox"
                      checked={liveIncludeReplies}
                      onChange={e => onLiveIncludeRepliesChange(e.target.checked)}
                    />
                    <span>Include collected replies in local NLP analysis (default off)</span>
                  </label>
                )}
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={onRunLiveAnalysis}
                >
                  <Play size={14} aria-hidden="true" />
                  Run local NLP analysis
                </button>
              </div>
            )}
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

          {!isDemo && onServiceSettingsChange && (
            <ServiceSettings
              settings={serviceSettings}
              onSettingsChange={onServiceSettingsChange}
            />
          )}

          {diagnosticsDisclosure}
        </div>
      </section>
    );
  }

  return (
    <section
      className={isFullView ? styles.overviewGridWide : styles.stack}
      aria-label="Collection overview"
    >
      <div className={styles.stack}>
        {coverageBanner}

        <section className={styles.heroCard} aria-label="Analysis statistics">
          <div className={styles.heroTop}>
            <div>
              <span className={styles.heroEyebrow}>Actionable suggestions</span>
              <div className={styles.heroNumberRow}>
                <strong className={styles.heroNumber}>{counts.actionable}</strong>
                <span className={styles.ratePill}>{formatPercent(counts.actionableRate)}</span>
              </div>
            </div>
            <div className={styles.heroSubStats}>
              <div>
                <strong>{counts.analyzed}</strong>
                <span>Analyzed ({counts.other} other)</span>
              </div>
              <div>
                <strong>{counts.collected}</strong>
                <span>Collected · {formatDuration(run.elapsedMs ?? 0)}</span>
              </div>
            </div>
          </div>

          {counts.analyzed > 0 && (
            <div className={styles.barBlock} aria-label="Classification breakdown">
              <div className={styles.barHeader}>
                <span className={styles.legendActionable}>Actionable ({counts.actionable})</span>
                <span className={styles.legendOther}>Other ({counts.other})</span>
              </div>
              <div
                className={styles.stackedBar}
                role="img"
                aria-label={`${counts.actionable} actionable (${formatPercent(counts.actionableRate)}) and ${counts.other} other out of ${counts.analyzed} analyzed comments`}
              >
                {counts.actionable > 0 && (
                  <div className={styles.barActionable} style={{ width: `${actionablePct}%` }} />
                )}
                {counts.other > 0 && (
                  <div className={styles.barOther} style={{ width: `${otherPct}%` }} />
                )}
              </div>
              <p className={styles.muted}>
                Denominator: {counts.analyzed} analyzed
                {counts.excludedByScope > 0 && ` · ${counts.excludedByScope} ${counts.excludedByScope === 1 ? 'reply' : 'replies'} excluded from NLP scope`}
                {counts.unprocessed > 0 && ` · ${counts.unprocessed} unprocessed`}
              </p>
            </div>
          )}

          {modelDisplay && (
            <div className={styles.modelMetaBar} aria-label="Verified model identity">
              <span className={styles.modelPill}>Model {modelDisplay.modelId}</span>
              <span className={styles.modelPill}>Threshold {modelDisplay.threshold}</span>
              {modelDisplay.confidenceCalibrated && (
                <span className={styles.modelPill}>Calibrated P(actionable)</span>
              )}
            </div>
          )}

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
        </section>

        <p className={styles.coverageLine}>
          {outcome.coverageLine}
          {unlinkedReplies > 0 && ` · ${unlinkedReplies} unlinked ${unlinkedReplies === 1 ? 'reply' : 'replies'}`}
        </p>
      </div>

      <div className={styles.stack}>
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
                        {topic.commentRefs.length} {topic.commentRefs.length === 1 ? 'suggestion' : 'suggestions'} · {pct}%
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

        {canRunLocalNlp && coverage.replies.collected > 0 && onLiveIncludeRepliesChange && (
          <section className={styles.card} aria-label="Local NLP reply scope">
            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={liveIncludeReplies}
                onChange={e => onLiveIncludeRepliesChange(e.target.checked)}
              />
              <span>Include collected replies in local NLP analysis</span>
            </label>
            <button type="button" className={styles.secondaryBtn} onClick={onRunLiveAnalysis}>
              <RotateCcw size={14} aria-hidden="true" />
              Re-run local NLP analysis
            </button>
          </section>
        )}

        {!isDemo && onServiceSettingsChange && (
          <ServiceSettings
            settings={serviceSettings}
            onSettingsChange={onServiceSettingsChange}
          />
        )}

        {diagnosticsDisclosure}
      </div>
    </section>
  );
}
