/// <reference types="vite/client" />
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ScanText, ShieldCheck } from 'lucide-react';
import type { Run } from './protocol.ts';
import { CommentsTab } from './CommentsTab.tsx';
import { OverviewTab } from './OverviewTab.tsx';
import { AnalyzeForm, FailedView, RunningView, SourceBar } from './RunStates.tsx';
import { TopicsTab } from './TopicsTab.tsx';
import {
  indexComments,
  summarizeOutcome,
  type ExplorerTab,
  type KindFilter,
} from './view-model.ts';
import styles from './panel.module.css';

const TABS: readonly { id: ExplorerTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'comments', label: 'Comments' },
  { id: 'topics', label: 'Topics' },
];

function useRun() {
  const [run, setRun] = useState<Run>();
  useEffect(() => {
    let changed = false;
    function update(changes: Record<string, chrome.storage.StorageChange>) {
      if ('run' in changes) {
        changed = true;
        setRun(changes.run.newValue as Run | undefined);
      }
    }
    chrome.storage.session.onChanged.addListener(update);
    void chrome.storage.session.get('run').then(data => {
      const current = data.run as Run | undefined;
      if (!changed) setRun(current);
      if (current && current.stage !== 'finished') {
        void chrome.runtime.sendMessage({ type: 'reconcile', id: current.id }).catch(() => {});
      }
    });
    return () => chrome.storage.session.onChanged.removeListener(update);
  }, []);
  return run;
}

function App() {
  const run = useRun();
  const [error, setError] = useState('');
  const [tab, setTab] = useState<ExplorerTab>('overview');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const scrollPositions = useRef<Record<ExplorerTab, number>>({
    overview: 0,
    comments: 0,
    topics: 0,
  });

  // Reset explorer state whenever a new run begins or session clears.
  const runId = run?.id;
  useEffect(() => {
    setTab('overview');
    setQuery('');
    setKind('all');
    scrollPositions.current = { overview: 0, comments: 0, topics: 0 };
  }, [runId]);

  const outcome = useMemo(
    () => (run?.result ? summarizeOutcome(run) : null),
    [run],
  );
  const commentIndex = useMemo(
    () => indexComments(run?.result?.comments ?? []),
    [run?.result?.comments],
  );

  function switchTab(next: ExplorerTab) {
    if (next === tab) return;
    if (scrollAreaRef.current) {
      scrollPositions.current[tab] = scrollAreaRef.current.scrollTop;
    }
    setTab(next);
    requestAnimationFrame(() => {
      if (scrollAreaRef.current) {
        scrollAreaRef.current.scrollTop = scrollPositions.current[next] ?? 0;
      }
    });
  }

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const currentIndex = TABS.findIndex(item => item.id === tab);
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === -1) return;
    event.preventDefault();
    const nextTab = TABS[nextIndex].id;
    switchTab(nextTab);
    document.getElementById(`tab-${nextTab}`)?.focus();
  }

  async function command(type: 'cancel' | 'clear') {
    setError('');
    const ok = await chrome.runtime.sendMessage({ type, id: run?.id }).catch(() => false);
    if (!ok) setError('The run changed. Reopen the panel to see its current state.');
  }

  const hasResult = Boolean(run?.result && outcome);
  const showExplorerTabs = Boolean(hasResult && run!.result!.status !== 'failed');

  return (
    <div className={styles.shell}>
      <header className={styles.appHeader}>
        <div className={styles.brand}>
          <ScanText size={21} aria-hidden="true" />
          <b>CivicLens</b>
        </div>
        <small className={styles.headerMeta}>
          {showExplorerTabs ? 'Comment Explorer' : 'Collector'}
        </small>
      </header>

      {hasResult && run && outcome && (
        <SourceBar run={run} outcome={outcome} onClear={() => command('clear')} />
      )}

      {showExplorerTabs && run?.result && (
        <nav className={styles.tabBar} aria-label="Results sections">
          <div role="tablist" className={styles.tabList} onKeyDown={handleTabKeyDown}>
            {TABS.map(item => {
              const selected = tab === item.id;
              return (
                <button
                  key={item.id}
                  id={`tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`panel-${item.id}`}
                  tabIndex={selected ? 0 : -1}
                  className={`${styles.tabBtn} ${selected ? styles.tabActive : ''}`}
                  onClick={() => switchTab(item.id)}
                >
                  {item.label}
                  {item.id === 'comments' && (
                    <span className={styles.tabCount}>{run.result!.coverage.collected}</span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      )}

      <main ref={scrollAreaRef} className={styles.scrollArea}>
        {!run && <AnalyzeForm onError={setError} />}

        {run && !run.result && (
          <RunningView run={run} onCancel={() => command('cancel')} />
        )}

        {hasResult && run?.result && outcome && run.result.status === 'failed' && (
          <FailedView outcome={outcome} onClear={() => command('clear')} />
        )}

        {showExplorerTabs && run?.result && outcome && (
          <div
            id={`panel-${tab}`}
            role="tabpanel"
            aria-labelledby={`tab-${tab}`}
            className={styles.tabPanel}
          >
            {tab === 'overview' && (
              <OverviewTab
                run={run}
                outcome={outcome}
                analysis={null}
                unlinkedReplies={commentIndex.unlinkedReplies}
                onOpenComments={() => switchTab('comments')}
                onOpenTopics={() => switchTab('topics')}
                onAnalyzeAnother={() => command('clear')}
              />
            )}
            {tab === 'comments' && (
              <CommentsTab
                index={commentIndex}
                includeReplies={run.options.includeReplies}
                topLevelCount={run.result.coverage.topLevel.collected}
                repliesCount={run.result.coverage.replies.collected}
                query={query}
                kind={kind}
                onQueryChange={setQuery}
                onKindChange={setKind}
              />
            )}
            {tab === 'topics' && (
              <TopicsTab
                collectedCount={run.result.coverage.collected}
                analysis={null}
                onOpenComments={() => switchTab('comments')}
              />
            )}
          </div>
        )}

        {error && (
          <p role="alert" className={styles.alertBox}>
            {error}
          </p>
        )}
      </main>

      <footer className={styles.appFooter}>
        <ShieldCheck size={15} aria-hidden="true" />
        <span>Local session only · Background tab closes when finished</span>
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
