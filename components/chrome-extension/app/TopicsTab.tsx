import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  MessageSquareText,
  RotateCcw,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { AnalysisResult } from './analysis-contract.ts';
import { truncateComment, type CommentIndex } from './view-model.ts';
import styles from './panel.module.css';

export function TopicsTab({
  collectedCount,
  analysis,
  commentIndex,
  focusedTopicId,
  isFullView,
  onOpenComments,
  onOpenActionableComments,
  onFilterByTopic,
  onJumpToComment,
  onRetryAnalysis,
}: {
  collectedCount: number;
  analysis: AnalysisResult;
  commentIndex: CommentIndex;
  focusedTopicId: string | null;
  isFullView: boolean;
  onOpenComments: () => void;
  onOpenActionableComments: () => void;
  onFilterByTopic: (topicId: string) => void;
  onJumpToComment: (commentRef: string) => void;
  onRetryAnalysis?: () => void;
}) {
  const [selectedTopicId, setSelectedTopicId] = useState<string | null>(
    focusedTopicId ?? analysis.topics.items[0]?.topicId ?? null,
  );
  const [expandedTopics, setExpandedTopics] = useState<ReadonlySet<string>>(() => {
    const initial = new Set<string>();
    if (focusedTopicId) initial.add(focusedTopicId);
    else if (analysis.topics.items[0]) initial.add(analysis.topics.items[0].topicId);
    return initial;
  });

  useEffect(() => {
    if (focusedTopicId) {
      setSelectedTopicId(focusedTopicId);
      setExpandedTopics(prev => {
        if (prev.has(focusedTopicId)) return prev;
        const next = new Set(prev);
        next.add(focusedTopicId);
        return next;
      });
    } else if (analysis.topics.items[0] && !analysis.topics.items.some(t => t.topicId === selectedTopicId)) {
      setSelectedTopicId(analysis.topics.items[0].topicId);
    }
  }, [focusedTopicId, analysis.topics.items, selectedTopicId]);

  function toggleTopic(topicId: string) {
    setExpandedTopics(prev => {
      const next = new Set(prev);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
  }

  // 1. NLP engine unavailable (all live Facebook runs today).
  if (analysis.status === 'unavailable') {
    return (
      <section className={styles.stack} aria-label="Topics status">
        <div className={styles.card}>
          <div className={styles.rowBetween}>
            <span className={styles.neutralPill}>NLP engine pending</span>
            <Sparkles size={16} aria-hidden="true" />
          </div>
          <h2>Topics unavailable</h2>
          <p className={styles.subtitle}>
            No approved NLP model is connected yet. CivicLens does not generate placeholder labels
            or fabricated topics for live Facebook comments.
          </p>
          <p className={styles.muted}>
            Once the NLP engine is integrated, CivicLens will classify eligible comments, group
            detected actionable suggestions into topics with representative keywords and supporting
            excerpts, and clearly report when too few suggestions exist for grouping.
          </p>
          {collectedCount > 0 && (
            <button type="button" className={styles.primaryBtn} onClick={onOpenComments}>
              <MessageSquareText size={16} aria-hidden="true" />
              Browse {collectedCount} collected {collectedCount === 1 ? 'comment' : 'comments'}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </section>
    );
  }

  // 2. Classification failed before topic modeling could run.
  if (analysis.status === 'failed') {
    return (
      <section className={styles.stack} aria-label="Topics status">
        <div className={`${styles.banner} ${styles.banner_failed}`} role="status">
          <div className={styles.bannerHeader}>
            <XCircle size={17} aria-hidden="true" />
            <h2>Classification failed</h2>
          </div>
          <p>{analysis.issue?.message ?? 'Classification did not complete, so topics could not be discovered.'}</p>
        </div>
        {onRetryAnalysis && (
          <button type="button" className={styles.primaryBtn} onClick={onRetryAnalysis}>
            <RotateCcw size={16} aria-hidden="true" />
            Retry analysis
          </button>
        )}
        {collectedCount > 0 && (
          <button type="button" className={styles.secondaryBtn} onClick={onOpenComments}>
            <MessageSquareText size={16} aria-hidden="true" />
            Browse {collectedCount} collected {collectedCount === 1 ? 'comment' : 'comments'}
          </button>
        )}
      </section>
    );
  }

  const { topics, counts } = analysis;

  // 3. Classification succeeded, but topic modeling is unavailable, had insufficient input, or failed.
  if (topics.status !== 'available') {
    const isFailure = topics.status === 'failed';
    const isUnavailable = topics.status === 'unavailable';
    const isZero = counts.actionable === 0;
    return (
      <section className={styles.stack} aria-label="Topics status">
        <div
          className={`${styles.banner} ${isFailure ? styles.banner_failed : styles.banner_partial}`}
          role="status"
        >
          <div className={styles.bannerHeader}>
            {isFailure
              ? <XCircle size={17} aria-hidden="true" />
              : <AlertTriangle size={17} aria-hidden="true" />}
            <h2>
              {isFailure
                ? 'Topic modeling failed'
                : isUnavailable
                  ? 'Topics unavailable'
                  : isZero
                    ? 'No actionable suggestions detected'
                    : 'Too few actionable suggestions for topics'}
            </h2>
          </div>
          <p>
            {topics.reason
              ?? (isUnavailable
                ? 'Topic modeling is not yet enabled for this model.'
                : isZero
                  ? 'None of the analyzed comments were classified as actionable suggestions.'
                  : 'There were too few actionable suggestions to form coherent topic groups.')}
          </p>
          <p className={styles.muted}>
            {counts.actionable} actionable {counts.actionable === 1 ? 'suggestion' : 'suggestions'} out
            of {counts.analyzed} analyzed {counts.analyzed === 1 ? 'comment' : 'comments'}.
            Classifications remain available in Comments.
          </p>
        </div>

        {counts.actionable > 0 ? (
          <button type="button" className={styles.primaryBtn} onClick={onOpenActionableComments}>
            <MessageSquareText size={16} aria-hidden="true" />
            Review {counts.actionable} actionable {counts.actionable === 1 ? 'suggestion' : 'suggestions'}
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        ) : collectedCount > 0 ? (
          <button type="button" className={styles.secondaryBtn} onClick={onOpenComments}>
            <MessageSquareText size={16} aria-hidden="true" />
            Browse all {collectedCount} comments
          </button>
        ) : null}
      </section>
    );
  }

  // 4. Topics discovered from actionable suggestions.
  const commentByRef = (ref: string) => {
    const idx = commentIndex.byRef.get(ref);
    return idx !== undefined ? commentIndex.items[idx]?.comment : undefined;
  };

  const unassignedCard = topics.unassignedCommentRefs.length > 0 && (
    <section className={styles.card} aria-label="Unassigned actionable suggestions">
      <div className={styles.rowBetween}>
        <h3>Unassigned suggestions</h3>
        <span className={styles.neutralPill}>
          {topics.unassignedCommentRefs.length}{' '}
          {topics.unassignedCommentRefs.length === 1 ? 'suggestion' : 'suggestions'}
        </span>
      </div>
      <p className={styles.muted}>
        These actionable suggestions did not match a larger group and were not forced into an
        unrelated topic.
      </p>
      <div className={styles.evidenceList}>
        {topics.unassignedCommentRefs.map(ref => {
          const record = commentByRef(ref);
          if (!record) return null;
          return (
            <div key={ref} className={styles.evidenceItem}>
              <div className={styles.rowBetween}>
                <span className={styles.refTag}>{ref}</span>
                <button
                  type="button"
                  className={styles.linkBtn}
                  onClick={() => onJumpToComment(ref)}
                >
                  View in Comments
                </button>
              </div>
              <p className={styles.evidenceText}>{truncateComment(record.text, 160, 3)}</p>
            </div>
          );
        })}
      </div>
    </section>
  );

  if (isFullView) {
    const active = topics.items.find(t => t.topicId === selectedTopicId) ?? topics.items[0];
    const activePct = active && counts.actionable > 0
      ? Math.round((active.commentRefs.length / counts.actionable) * 100)
      : 0;

    return (
      <section className={styles.topicsSplit} aria-label="Discovered topics">
        <div className={styles.stack}>
          <div className={styles.card}>
            <h2>
              {topics.items.length} {topics.items.length === 1 ? 'topic' : 'topics'} from{' '}
              {counts.actionable} actionable {counts.actionable === 1 ? 'suggestion' : 'suggestions'}
            </h2>
            <p className={styles.muted}>
              Derived exclusively from actionable comments in the analyzed sample.
              {topics.overlappingAssignments && ' Suggestions may appear in multiple topics.'}
            </p>
          </div>
          <div className={styles.topicPreviewList}>
            {topics.items.map(topic => {
              const pct = counts.actionable > 0
                ? Math.round((topic.commentRefs.length / counts.actionable) * 100)
                : 0;
              const isSelected = active?.topicId === topic.topicId;
              return (
                <button
                  key={topic.topicId}
                  type="button"
                  aria-current={isSelected ? 'true' : undefined}
                  className={`${styles.topicPreviewRow} ${isSelected ? styles.topicSelected : ''}`}
                  onClick={() => setSelectedTopicId(topic.topicId)}
                >
                  <div className={styles.rowBetween}>
                    <strong>{topic.label}</strong>
                    <span className={styles.chip}>
                      {topic.commentRefs.length} · {pct}%
                    </span>
                  </div>
                  <div className={styles.miniBarTrack} aria-hidden="true">
                    <div className={styles.miniBarFill} style={{ width: `${pct}%` }} />
                  </div>
                  <span className={styles.muted}>{topic.keywords.slice(0, 4).join(' · ')}</span>
                </button>
              );
            })}
          </div>
          {unassignedCard}
        </div>

        {active && (
          <article className={styles.card}>
            <div className={styles.rowBetween}>
              <h2>{active.label}</h2>
              <span className={styles.chip}>
                {active.commentRefs.length} {active.commentRefs.length === 1 ? 'suggestion' : 'suggestions'} ({activePct}%)
              </span>
            </div>
            <div className={styles.miniBarTrack} aria-hidden="true">
              <div className={styles.miniBarFill} style={{ width: `${activePct}%` }} />
            </div>
            <div className={styles.keywordList} aria-label="Representative keywords">
              {active.keywords.map(kw => (
                <span key={kw} className={styles.keywordPill}>{kw}</span>
              ))}
            </div>
            <div className={styles.rowBetween}>
              <strong className={styles.muted}>Supporting comments ({active.commentRefs.length})</strong>
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => onFilterByTopic(active.topicId)}
              >
                Filter in Comments
              </button>
            </div>
            <div className={styles.evidenceList}>
              {active.commentRefs.map(ref => {
                const record = commentByRef(ref);
                if (!record) return null;
                return (
                  <div key={ref} className={styles.evidenceItem}>
                    <div className={styles.rowBetween}>
                      <span className={styles.refTag}>{ref}</span>
                      <button
                        type="button"
                        className={styles.linkBtn}
                        onClick={() => onJumpToComment(ref)}
                      >
                        View in Comments
                      </button>
                    </div>
                    <p className={styles.evidenceText}>{record.text}</p>
                  </div>
                );
              })}
            </div>
          </article>
        )}
      </section>
    );
  }

  return (
    <section className={styles.stack} aria-label="Discovered topics">
      <div className={styles.card}>
        <div className={styles.rowBetween}>
          <h2>
            {topics.items.length} {topics.items.length === 1 ? 'topic' : 'topics'} from{' '}
            {counts.actionable} actionable {counts.actionable === 1 ? 'suggestion' : 'suggestions'}
          </h2>
        </div>
        <p className={styles.muted}>
          Topics are derived exclusively from comments classified as actionable in the analyzed
          sample.
          {topics.overlappingAssignments
            && ' Suggestions may belong to more than one topic, so topic counts can exceed total suggestions.'}
        </p>
      </div>

      {topics.items.map(topic => {
        const expanded = expandedTopics.has(topic.topicId);
        const pct = counts.actionable > 0
          ? Math.round((topic.commentRefs.length / counts.actionable) * 100)
          : 0;
        return (
          <article key={topic.topicId} className={styles.card}>
            <div className={styles.rowBetween}>
              <h3>{topic.label}</h3>
              <span className={styles.chip}>
                {topic.commentRefs.length} {topic.commentRefs.length === 1 ? 'suggestion' : 'suggestions'}
              </span>
            </div>

            <div className={styles.miniBarTrack} aria-hidden="true">
              <div className={styles.miniBarFill} style={{ width: `${pct}%` }} />
            </div>

            <div className={styles.keywordList} aria-label="Representative keywords">
              {topic.keywords.map(kw => (
                <span key={kw} className={styles.keywordPill}>{kw}</span>
              ))}
            </div>

            <div className={styles.rowBetween}>
              <button
                type="button"
                className={styles.iconTextBtn}
                aria-expanded={expanded}
                onClick={() => toggleTopic(topic.topicId)}
              >
                {expanded ? 'Hide supporting comments' : `Show supporting comments (${topic.commentRefs.length})`}
                <ChevronDown
                  size={14}
                  className={expanded ? styles.rotated : undefined}
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => onFilterByTopic(topic.topicId)}
              >
                Filter in Comments
              </button>
            </div>

            {expanded && (
              <div className={styles.evidenceList}>
                {topic.commentRefs.map(ref => {
                  const record = commentByRef(ref);
                  if (!record) return null;
                  return (
                    <div key={ref} className={styles.evidenceItem}>
                      <div className={styles.rowBetween}>
                        <span className={styles.refTag}>{ref}</span>
                        <button
                          type="button"
                          className={styles.linkBtn}
                          onClick={() => onJumpToComment(ref)}
                        >
                          View in Comments
                        </button>
                      </div>
                      <p className={styles.evidenceText}>{truncateComment(record.text, 160, 3)}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </article>
        );
      })}

      {unassignedCard}
    </section>
  );
}
