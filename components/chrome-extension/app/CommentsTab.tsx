import React, { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownRight, Search, X } from 'lucide-react';
import type { CommentRecord } from '../../facebook-collector/src/contracts.ts';
import {
  filterIndexedComments,
  needsExpansion,
  truncateComment,
  type CommentIndex,
  type KindFilter,
} from './view-model.ts';
import styles from './panel.module.css';

const CHUNK_SIZE = 40;

const CommentRow = memo(function CommentRow({
  comment,
  replyCount,
  hasParentInBatch,
  expanded,
  highlighted,
  onToggleExpand,
  onJumpToParent,
}: {
  comment: CommentRecord;
  replyCount: number;
  hasParentInBatch: boolean;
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
  query,
  kind,
  onQueryChange,
  onKindChange,
}: {
  index: CommentIndex;
  includeReplies: boolean;
  topLevelCount: number;
  repliesCount: number;
  query: string;
  kind: KindFilter;
  onQueryChange: (next: string) => void;
  onKindChange: (next: KindFilter) => void;
}) {
  const deferredQuery = useDeferredValue(query);
  const filtered = useMemo(
    () => filterIndexedComments(index, deferredQuery, kind),
    [index, deferredQuery, kind],
  );
  const [visibleCount, setVisibleCount] = useState(CHUNK_SIZE);
  const [expandedRefs, setExpandedRefs] = useState<ReadonlySet<string>>(() => new Set());
  const [highlightedRef, setHighlightedRef] = useState<string | null>(null);
  const [pendingJumpRef, setPendingJumpRef] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVisibleCount(CHUNK_SIZE);
  }, [deferredQuery, kind, index]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || visibleCount >= filtered.length) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisibleCount(prev => Math.min(filtered.length, prev + CHUNK_SIZE));
        }
      },
      { rootMargin: '220px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCount, filtered.length]);

  useEffect(() => {
    if (!pendingJumpRef) return;
    const targetIdx = filtered.findIndex(item => item.comment.commentRef === pendingJumpRef);
    if (targetIdx === -1) return;
    if (targetIdx >= visibleCount) {
      setVisibleCount(Math.min(filtered.length, targetIdx + 10));
      return;
    }
    const el = document.getElementById(`comment-${pendingJumpRef}`);
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.focus({ preventScroll: true });
      setHighlightedRef(pendingJumpRef);
      setPendingJumpRef(null);
    }
  }, [pendingJumpRef, filtered, visibleCount]);

  function toggleExpand(ref: string) {
    setExpandedRefs(prev => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  }

  function jumpToParent(parentRef: string) {
    const inFiltered = filtered.some(item => item.comment.commentRef === parentRef);
    if (!inFiltered) {
      if (query) onQueryChange('');
      if (kind !== 'all') onKindChange('all');
    }
    setPendingJumpRef(parentRef);
  }

  const total = index.items.length;
  const shown = filtered.slice(0, visibleCount);
  const remaining = filtered.length - shown.length;
  const hasFilters = query.trim().length > 0 || kind !== 'all';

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
    <section className={styles.commentsShell} aria-label="Comment explorer">
      <div className={styles.controlsBlock}>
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

        <div className={styles.countBar} role="status" aria-live="polite">
          <span>
            Showing {filtered.length} of {total} {total === 1 ? 'comment' : 'comments'}
          </span>
          {hasFilters && (
            <button
              type="button"
              className={styles.linkBtn}
              onClick={() => {
                onQueryChange('');
                onKindChange('all');
              }}
            >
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
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => {
              onQueryChange('');
              onKindChange('all');
            }}
          >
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
              expanded={expandedRefs.has(comment.commentRef)}
              highlighted={highlightedRef === comment.commentRef}
              onToggleExpand={toggleExpand}
              onJumpToParent={jumpToParent}
            />
          ))}
          {remaining > 0 && (
            <div ref={sentinelRef} className={styles.loadMoreWrap}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setVisibleCount(prev => Math.min(filtered.length, prev + CHUNK_SIZE))}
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
