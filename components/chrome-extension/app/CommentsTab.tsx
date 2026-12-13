import React, { memo, useDeferredValue, useEffect, useMemo, useRef } from 'react';
import { CornerDownRight, Search, Tag, X } from 'lucide-react';
import type { CommentRecord } from '../../facebook-collector/src/contracts.ts';
import type {
  AnalysisResult,
  CommentClassification,
  DiscoveredTopic,
} from './analysis-contract.ts';
import {
  filterIndexedComments,
  needsExpansion,
  truncateComment,
  type CommentIndex,
  type KindFilter,
  type LabelFilter,
} from './view-model.ts';
import styles from './panel.module.css';

export const CHUNK_SIZE = 40;

const CommentRow = memo(function CommentRow({
  comment,
  replyCount,
  hasParentInBatch,
  classification,
  analysisComplete,
  confidenceCalibrated,
  isDemo,
  expanded,
  highlighted,
  onToggleExpand,
  onJumpToParent,
}: {
  comment: CommentRecord;
  replyCount: number;
  hasParentInBatch: boolean;
  classification: CommentClassification | undefined;
  analysisComplete: boolean;
  confidenceCalibrated: boolean;
  isDemo: boolean;
  expanded: boolean;
  highlighted: boolean;
  onToggleExpand: (ref: string) => void;
  onJumpToParent: (parentRef: string) => void;
}) {
  const long = needsExpansion(comment.text);
  const displayText = long && !expanded ? truncateComment(comment.text) : comment.text;

  return (
    <article
      id={`comment-${comment.commentRef}`}
      tabIndex={-1}
      className={`${styles.commentCard} ${comment.kind === 'reply' ? styles.replyCard : ''} ${highlighted ? styles.highlighted : ''}`}
    >
      <div className={styles.commentMeta}>
        <span className={styles.refTag}>{comment.commentRef}</span>
        {classification ? (
          <span
            className={classification.label === 'actionable' ? styles.actionableTag : styles.otherTag}
          >
            {classification.label === 'actionable' ? 'Actionable' : 'Other'}
          </span>
        ) : analysisComplete ? (
          <span className={styles.excludedTag}>Excluded from NLP</span>
        ) : null}
        {classification?.confidence !== undefined && (
          <span
            className={styles.scoreTag}
            title={confidenceCalibrated
              ? 'Calibrated model confidence'
              : 'Uncalibrated score (not a calibrated probability)'}
          >
            {confidenceCalibrated
              ? `Conf ${(classification.confidence * 100).toFixed(0)}%`
              : `${isDemo ? 'Demo' : 'Uncalibrated'} score ${classification.confidence.toFixed(2)}`}
          </span>
        )}
        <span className={comment.kind === 'reply' ? styles.replyTag : styles.topTag}>
          {comment.kind === 'reply' ? 'Reply' : 'Top-level'}
        </span>
        {comment.kind === 'reply' && (
          hasParentInBatch && comment.parentRef ? (
            <button
              type="button"
              className={styles.parentLink}
              onClick={() => onJumpToParent(comment.parentRef!)}
            >
              <CornerDownRight size={12} aria-hidden="true" />
              Reply to {comment.parentRef}
            </button>
          ) : (
            <span className={styles.mutedInline}>Parent not in batch</span>
          )
        )}
        {comment.kind === 'top_level' && replyCount > 0 && (
          <span className={styles.mutedInline}>
            {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
          </span>
        )}
      </div>
      <p className={styles.commentBody}>{displayText}</p>
      {long && (
        <button
          type="button"
          className={styles.expandBtn}
          aria-expanded={expanded}
          onClick={() => onToggleExpand(comment.commentRef)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </article>
  );
});

export function CommentsTab({
  index,
  includeReplies,
  topLevelCount,
  repliesCount,
  analysis,
  classifications,
  query,
  kind,
  labelFilter,
  activeTopic,
  expandedRefs,
  visibleCount,
  highlightedRef,
  pendingJumpRef,
  scrollRootRef,
  isFullView,
  onQueryChange,
  onKindChange,
  onLabelFilterChange,
  onClearTopicFilter,
  onToggleExpand,
  onVisibleCountChange,
  onJumpToParent,
  onFinishJump,
}: {
  index: CommentIndex;
  includeReplies: boolean;
  topLevelCount: number;
  repliesCount: number;
  analysis: AnalysisResult;
  classifications: Map<string, CommentClassification>;
  query: string;
  kind: KindFilter;
  labelFilter: LabelFilter;
  activeTopic: DiscoveredTopic | null;
  expandedRefs: ReadonlySet<string>;
  visibleCount: number;
  highlightedRef: string | null;
  pendingJumpRef: string | null;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  isFullView: boolean;
  onQueryChange: (next: string) => void;
  onKindChange: (next: KindFilter) => void;
  onLabelFilterChange: (next: LabelFilter) => void;
  onClearTopicFilter: () => void;
  onToggleExpand: (ref: string) => void;
  onVisibleCountChange: (updater: (prev: number) => number) => void;
  onJumpToParent: (parentRef: string) => void;
  onFinishJump: (ref: string) => void;
}) {
  const deferredQuery = useDeferredValue(query);
  const topicRefs = useMemo(
    () => (activeTopic ? new Set(activeTopic.commentRefs) : null),
    [activeTopic],
  );
  const filtered = useMemo(
    () => filterIndexedComments(index, deferredQuery, kind, labelFilter, classifications, topicRefs),
    [index, deferredQuery, kind, labelFilter, classifications, topicRefs],
  );
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || visibleCount >= filtered.length) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          onVisibleCountChange(prev => Math.min(filtered.length, prev + CHUNK_SIZE));
        }
      },
      { root: scrollRootRef.current, rootMargin: '220px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, filtered.length, scrollRootRef, onVisibleCountChange]);

  useEffect(() => {
    if (!pendingJumpRef) return;
    const targetIdx = filtered.findIndex(item => item.comment.commentRef === pendingJumpRef);
    if (targetIdx === -1) return;
    if (targetIdx >= visibleCount) {
      onVisibleCountChange(() => Math.min(filtered.length, targetIdx + 10));
      return;
    }
    const el = document.getElementById(`comment-${pendingJumpRef}`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.focus({ preventScroll: true });
      onFinishJump(pendingJumpRef);
    }
  }, [pendingJumpRef, filtered, visibleCount, onVisibleCountChange, onFinishJump]);

  const total = index.items.length;
  const shown = filtered.slice(0, visibleCount);
  const remaining = filtered.length - shown.length;
  const analysisComplete = analysis.status === 'complete';
  const unanalyzedCount = analysis.counts.excludedByScope + analysis.counts.unprocessed;
  const hasFilters = query.trim().length > 0
    || kind !== 'all'
    || labelFilter !== 'all'
    || activeTopic !== null;

  function resetAllFilters() {
    onQueryChange('');
    onKindChange('all');
    onLabelFilterChange('all');
    onClearTopicFilter();
  }

  if (total === 0) {
    return (
      <section className={styles.emptyCard} aria-label="Comments list">
        <h2>No eligible comments collected</h2>
        <p className={styles.muted}>
          No validated text comments were retained in this run. Check Overview for collection
          details.
        </p>
      </section>
    );
  }

  return (
    <section
      className={isFullView ? styles.commentsWide : styles.commentsShell}
      aria-label="Comment explorer"
    >
      <div className={isFullView ? styles.controlsRail : styles.controlsBlock}>
        <label className={styles.searchWrap}>
          <span className={styles.srOnly}>Search comments</span>
          <Search size={15} className={styles.searchIcon} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => onQueryChange(e.target.value)}
            placeholder="Search comments or ref (e.g. c12)…"
            className={styles.searchInput}
          />
          {query && (
            <button
              type="button"
              className={styles.clearSearchBtn}
              aria-label="Clear search"
              onClick={() => onQueryChange('')}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </label>

        {analysisComplete && (
          <div className={styles.filterGroup} role="group" aria-label="Filter by classification">
            <button
              type="button"
              className={`${styles.filterPill} ${labelFilter === 'all' ? styles.filterActive : ''}`}
              aria-pressed={labelFilter === 'all'}
              onClick={() => onLabelFilterChange('all')}
            >
              All labels ({total})
            </button>
            <button
              type="button"
              className={`${styles.filterPill} ${labelFilter === 'actionable' ? styles.filterActive : ''}`}
              aria-pressed={labelFilter === 'actionable'}
              onClick={() => onLabelFilterChange('actionable')}
            >
              Actionable ({analysis.counts.actionable})
            </button>
            <button
              type="button"
              className={`${styles.filterPill} ${labelFilter === 'other' ? styles.filterActive : ''}`}
              aria-pressed={labelFilter === 'other'}
              onClick={() => onLabelFilterChange('other')}
            >
              Other ({analysis.counts.other})
            </button>
            {unanalyzedCount > 0 && (
              <button
                type="button"
                className={`${styles.filterPill} ${labelFilter === 'unanalyzed' ? styles.filterActive : ''}`}
                aria-pressed={labelFilter === 'unanalyzed'}
                onClick={() => onLabelFilterChange('unanalyzed')}
              >
                Unanalyzed ({unanalyzedCount})
              </button>
            )}
          </div>
        )}

        <div className={styles.filterGroup} role="group" aria-label="Filter by comment type">
          <button
            type="button"
            className={`${styles.filterPill} ${kind === 'all' ? styles.filterActive : ''}`}
            aria-pressed={kind === 'all'}
            onClick={() => onKindChange('all')}
          >
            All ({total})
          </button>
          <button
            type="button"
            className={`${styles.filterPill} ${kind === 'top_level' ? styles.filterActive : ''}`}
            aria-pressed={kind === 'top_level'}
            onClick={() => onKindChange('top_level')}
          >
            Top-level ({topLevelCount})
          </button>
          <button
            type="button"
            className={`${styles.filterPill} ${kind === 'reply' ? styles.filterActive : ''}`}
            aria-pressed={kind === 'reply'}
            disabled={!includeReplies}
            title={includeReplies ? undefined : 'Replies were excluded in this collection run'}
            onClick={() => onKindChange('reply')}
          >
            {includeReplies ? `Replies (${repliesCount})` : 'Replies (Excluded)'}
          </button>
        </div>

        {activeTopic && (
          <div className={styles.activeTopicChip} role="status">
            <Tag size={13} aria-hidden="true" />
            <span>Topic: {activeTopic.label}</span>
            <button
              type="button"
              className={styles.clearTopicBtn}
              aria-label="Clear topic filter"
              onClick={onClearTopicFilter}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        <div className={styles.countBar} role="status" aria-live="polite">
          <span>
            Showing {filtered.length} of {total} {total === 1 ? 'comment' : 'comments'}
          </span>
          {hasFilters && (
            <button type="button" className={styles.linkBtn} onClick={resetAllFilters}>
              Reset filters
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className={styles.emptyCard}>
          <h3>No matching comments</h3>
          <p className={styles.muted}>
            No collected comments match your current search or filter. Run-level statistics remain
            unchanged.
          </p>
          <button type="button" className={styles.secondaryBtn} onClick={resetAllFilters}>
            Reset filters
          </button>
        </div>
      ) : (
        <div className={styles.commentList}>
          {shown.map(({ comment }) => (
            <CommentRow
              key={comment.commentRef}
              comment={comment}
              replyCount={index.replyCounts.get(comment.commentRef) ?? 0}
              hasParentInBatch={Boolean(comment.parentRef && index.byRef.has(comment.parentRef))}
              classification={classifications.get(comment.commentRef)}
              analysisComplete={analysisComplete}
              confidenceCalibrated={analysis.capabilities.confidenceCalibrated}
              isDemo={analysis.source === 'synthetic_demo'}
              expanded={expandedRefs.has(comment.commentRef)}
              highlighted={highlightedRef === comment.commentRef}
              onToggleExpand={onToggleExpand}
              onJumpToParent={onJumpToParent}
            />
          ))}
          {remaining > 0 && (
            <div ref={sentinelRef} className={styles.loadMoreWrap}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => onVisibleCountChange(prev => Math.min(filtered.length, prev + CHUNK_SIZE))}
              >
                Show next {Math.min(CHUNK_SIZE, remaining)} ({remaining} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
