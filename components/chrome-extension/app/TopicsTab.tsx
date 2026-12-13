import React from 'react';
import { ArrowRight, MessageSquareText, Sparkles } from 'lucide-react';
import type { AnalysisSnapshot } from './view-model.ts';
import styles from './panel.module.css';

export function TopicsTab({
  collectedCount,
  analysis,
  onOpenComments,
}: {
  collectedCount: number;
  analysis: AnalysisSnapshot | null;
  onOpenComments: () => void;
}) {
  if (!analysis) {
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

  return (
    <section className={styles.stack} aria-label="Discovered topics">
      {analysis.topics.status !== 'available' ? (
        <div className={styles.card}>
          <h2>
            {analysis.topics.status === 'insufficient_input'
              ? 'Too few actionable suggestions for topics'
              : 'Topic modeling failed'}
          </h2>
          <p className={styles.muted}>
            {analysis.topics.reason ?? 'Topic groups could not be generated for this batch.'}
          </p>
        </div>
      ) : (
        analysis.topics.items.map(topic => (
          <article key={topic.topicId} className={styles.card}>
            <div className={styles.rowBetween}>
              <h3>{topic.label}</h3>
              <span className={styles.chip}>{topic.commentRefs.length} suggestions</span>
            </div>
            <p className={styles.muted}>{topic.keywords.join(' · ')}</p>
          </article>
        ))
      )}
    </section>
  );
}
