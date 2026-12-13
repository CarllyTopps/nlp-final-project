/// <reference types="vite/client" />
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ScanText, ShieldCheck } from 'lucide-react';
import {
  failedAnalysis,
  unavailableAnalysis,
  validateAnalysisResult,
  type AnalysisRequest,
  type AnalysisResult,
} from './analysis-contract.ts';
import { createMockAnalysisProvider } from './mock-analysis.ts';
import type { Run, ViewHandoff } from './protocol.ts';
import { getSyntheticFixture } from './synthetic-fixtures.ts';
import { CHUNK_SIZE, CommentsTab } from './CommentsTab.tsx';
import { OverviewTab } from './OverviewTab.tsx';
import {
  AnalyzeForm,
  AnalyzingView,
  DemoBanner,
  FailedView,
  RunningView,
  SessionUnavailableView,
  SourceBar,
} from './RunStates.tsx';
import { TopicsTab } from './TopicsTab.tsx';
import {
  buildClassificationMap,
  indexComments,
  summarizeOutcome,
  type ExplorerTab,
  type KindFilter,
  type LabelFilter,
} from './view-model.ts';
import styles from './panel.module.css';

const TABS: readonly { id: ExplorerTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'comments', label: 'Comments' },
  { id: 'topics', label: 'Topics' },
];

const mockProvider = createMockAnalysisProvider(260);
const isFullView = new URLSearchParams(location.search).get('view') === 'full';

function useRun() {
  const [run, setRun] = useState<Run>();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let changed = false;
    function update(changes: Record<string, chrome.storage.StorageChange>) {
      if ('run' in changes) {
        changed = true;
        setRun(changes.run.newValue as Run | undefined);
        setLoaded(true);
      }
    }
    chrome.storage.session.onChanged.addListener(update);
    void chrome.storage.session.get('run').then(data => {
      const current = data.run as Run | undefined;
      if (!changed) setRun(current);
      setLoaded(true);
      if (current && current.stage !== 'finished') {
        void chrome.runtime.sendMessage({ type: 'reconcile', id: current.id }).catch(() => {});
      }
    });
    return () => chrome.storage.session.onChanged.removeListener(update);
  }, []);
  return { run, loaded };
}

interface DemoSession {
  fixtureId: string;
  title: string;
  run: Run;
  includeRepliesInAnalysis: boolean;
  stage: 'analyzing' | 'ready';
  analysis: AnalysisResult | null;
}

function App() {
  const { run: liveRun, loaded: sessionLoaded } = useRun();
  const [demo, setDemo] = useState<DemoSession | null>(null);
  const demoAbortRef = useRef<AbortController | null>(null);

  // For full-page tabs: pin the opened run ID so clearing or replacing never silently swaps posts.
  const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
  const [handoffLoaded, setHandoffLoaded] = useState(!isFullView);
  const preserveInitialFilters = useRef(false);

  const [error, setError] = useState('');
  const [tab, setTab] = useState<ExplorerTab>('overview');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [labelFilter, setLabelFilter] = useState<LabelFilter>('all');
  const [topicFilterId, setTopicFilterId] = useState<string | null>(null);
  const [focusedTopicId, setFocusedTopicId] = useState<string | null>(null);

  // Preserved across Overview <-> Comments <-> Topics switches within a run.
  const [expandedRefs, setExpandedRefs] = useState<ReadonlySet<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(CHUNK_SIZE);
  const [highlightedRef, setHighlightedRef] = useState<string | null>(null);
  const [pendingJumpRef, setPendingJumpRef] = useState<string | null>(null);

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const scrollPositions = useRef<Record<ExplorerTab, number>>({
    overview: 0,
    comments: 0,
    topics: 0,
  });
  const skipNextScrollRestore = useRef(false);

  const runSyntheticAnalysis = useCallback(
    (fixtureId: string, includeRepliesInAnalysis: boolean) => {
      const spec = getSyntheticFixture(fixtureId);
      if (!spec || !spec.run.result) return;
      demoAbortRef.current?.abort();
      const controller = new AbortController();
      demoAbortRef.current = controller;
      setError('');
      setDemo({
        fixtureId: spec.id,
        title: spec.title,
        run: spec.run,
        includeRepliesInAnalysis,
        stage: 'analyzing',
        analysis: null,
      });

      const request: AnalysisRequest = {
        schemaVersion: 1,
        batch: spec.run.result,
        scope: { includeRepliesInAnalysis },
        fixtureId: spec.id,
      };
      void mockProvider.analyze(request, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        const invalid = validateAnalysisResult(result, request);
        const safe = invalid
          ? failedAnalysis(request, 'synthetic_demo', 'mock-v1-fixture', 'invalid_analysis', invalid)
          : result;
        setDemo(prev => (prev && prev.fixtureId === spec.id
          ? { ...prev, stage: 'ready', analysis: safe }
          : prev));
      }).catch(err => {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setDemo(prev => (prev && prev.fixtureId === spec.id
          ? {
              ...prev,
              stage: 'ready',
              analysis: failedAnalysis(
                request,
                'synthetic_demo',
                'mock-v1-fixture',
                'analysis_error',
                'The mock analysis provider stopped unexpectedly.',
              ),
            }
          : prev));
      });
    },
    [],
  );

  // Hydrate optional full-page tab from chrome.storage.session without recollecting.
  useEffect(() => {
    if (!isFullView) return;
    let active = true;
    void chrome.storage.session.get(['run', 'handoff']).then(data => {
      if (!active) return;
      const handoff = data.handoff as ViewHandoff | undefined;
      const storedRun = data.run as Run | undefined;
      if (handoff) {
        preserveInitialFilters.current = true;
        setTab(handoff.tab);
        setKind(handoff.kind);
        setLabelFilter(handoff.labelFilter);
        setTopicFilterId(handoff.topicFilterId);
        setFocusedTopicId(handoff.focusedTopicId);
        setQuery(handoff.query);
        if (handoff.isDemo && handoff.demoFixtureId) {
          setPinnedRunId(handoff.runId);
          runSyntheticAnalysis(handoff.demoFixtureId, Boolean(handoff.demoIncludeReplies));
        } else {
          setPinnedRunId(handoff.runId);
        }
      } else if (storedRun) {
        setPinnedRunId(storedRun.id);
      }
      setHandoffLoaded(true);
    });
    return () => { active = false; };
  }, [runSyntheticAnalysis]);

  // Live session takes precedence over synthetic demo in the side panel if a live run starts.
  useEffect(() => {
    if (!isFullView && liveRun && demo) {
      demoAbortRef.current?.abort();
      setDemo(null);
    }
  }, [liveRun, demo]);

  const isDemo = demo !== null && (isFullView || !liveRun);
  const fullViewSessionStale = isFullView
    && handoffLoaded
    && sessionLoaded
    && !isDemo
    && pinnedRunId !== null
    && (!liveRun || liveRun.id !== pinnedRunId);

  const activeRun = fullViewSessionStale ? undefined : (isDemo ? demo?.run : liveRun);
  const activeRunId = activeRun?.id;

  // Reset explorer state only when the active run changes (preserving carried-over full-view handoff).
  useEffect(() => {
    if (preserveInitialFilters.current && activeRunId) {
      preserveInitialFilters.current = false;
      return;
    }
    setTab('overview');
    setQuery('');
    setKind('all');
    setLabelFilter('all');
    setTopicFilterId(null);
    setFocusedTopicId(null);
    setExpandedRefs(new Set());
    setVisibleCount(CHUNK_SIZE);
    setHighlightedRef(null);
    setPendingJumpRef(null);
    scrollPositions.current = { overview: 0, comments: 0, topics: 0 };
  }, [activeRunId]);

  // Reset chunk window when active filter criteria change (not on tab switches).
  useEffect(() => {
    setVisibleCount(CHUNK_SIZE);
  }, [query, kind, labelFilter, topicFilterId]);

  // Restore saved scroll position after the target tab renders its preserved DOM height.
  useLayoutEffect(() => {
    if (!scrollAreaRef.current) return;
    if (skipNextScrollRestore.current) {
      skipNextScrollRestore.current = false;
      return;
    }
    scrollAreaRef.current.scrollTop = scrollPositions.current[tab] ?? 0;
  }, [tab]);

  const exitDemo = useCallback(() => {
    demoAbortRef.current?.abort();
    setDemo(null);
    setPinnedRunId(null);
    setError('');
  }, []);

  const outcome = useMemo(
    () => (activeRun?.result ? summarizeOutcome(activeRun) : null),
    [activeRun],
  );
  const commentIndex = useMemo(
    () => indexComments(activeRun?.result?.comments ?? []),
    [activeRun?.result?.comments],
  );

  // Live Facebook runs ALWAYS use unavailableAnalysis (never mock/simulated labels).
  const analysis: AnalysisResult | null = useMemo(() => {
    if (!activeRun?.result || activeRun.result.status === 'failed') return null;
    if (isDemo) return demo?.analysis ?? null;
    return unavailableAnalysis({
      schemaVersion: 1,
      batch: activeRun.result,
      scope: { includeRepliesInAnalysis: false },
    });
  }, [activeRun?.result, isDemo, demo?.analysis]);

  const classifications = useMemo(
    () => buildClassificationMap(analysis),
    [analysis],
  );

  const activeTopic = useMemo(() => {
    if (!topicFilterId || !analysis || analysis.topics.status !== 'available') return null;
    return analysis.topics.items.find(t => t.topicId === topicFilterId) ?? null;
  }, [topicFilterId, analysis]);

  const switchTab = useCallback((next: ExplorerTab, skipRestore = false) => {
    if (scrollAreaRef.current) {
      scrollPositions.current[tab] = scrollAreaRef.current.scrollTop;
    }
    if (skipRestore) skipNextScrollRestore.current = true;
    setTab(next);
  }, [tab]);

  const openFullView = useCallback(async () => {
    if (!activeRun) return;
    const handoff: ViewHandoff = {
      runId: activeRun.id,
      tab,
      kind,
      labelFilter,
      topicFilterId,
      focusedTopicId,
      query,
      isDemo,
      ...(isDemo && demo
        ? { demoFixtureId: demo.fixtureId, demoIncludeReplies: demo.includeRepliesInAnalysis }
        : {}),
    };
    await chrome.storage.session.set({ handoff });
    await chrome.tabs.create({ url: chrome.runtime.getURL('index.html?view=full') });
  }, [activeRun, tab, kind, labelFilter, topicFilterId, focusedTopicId, query, isDemo, demo]);

  const handleToggleExpand = useCallback((ref: string) => {
    setExpandedRefs(prev => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  }, []);

  const handleJumpToComment = useCallback((targetRef: string) => {
    setQuery('');
    setKind('all');
    setLabelFilter('all');
    setTopicFilterId(null);
    setPendingJumpRef(targetRef);
    switchTab('comments', true);
  }, [switchTab]);

  const handleJumpToParent = useCallback((parentRef: string) => {
    setQuery('');
    setKind('all');
    setLabelFilter('all');
    setTopicFilterId(null);
    setPendingJumpRef(parentRef);
  }, []);

  const handleFinishJump = useCallback((ref: string) => {
    setHighlightedRef(ref);
    setPendingJumpRef(null);
  }, []);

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
    const ok = await chrome.runtime.sendMessage({ type, id: liveRun?.id }).catch(() => false);
    if (ok && type === 'clear') setPinnedRunId(null);
    if (!ok) setError('The run changed. Reopen the panel to see its current state.');
  }

  const analyzingDemo = isDemo && demo?.stage === 'analyzing';
  const hasResult = Boolean(activeRun?.result && outcome && !analyzingDemo);
  const showExplorerTabs = Boolean(hasResult && activeRun!.result!.status !== 'failed' && analysis);

  return (
    <div className={`${styles.shell} ${isFullView ? styles.shellFull : ''}`}>
      <header className={styles.appHeader}>
        <div className={styles.brand}>
          <ScanText size={19} aria-hidden="true" />
          <b>CivicLens</b>
        </div>
        <small className={styles.headerMeta}>
          {isDemo
            ? 'Synthetic Demo'
            : isFullView
              ? 'Full Analysis View'
              : showExplorerTabs
                ? 'Comment Explorer'
                : 'Collector'}
        </small>
      </header>

      {isDemo && demo && (
        <DemoBanner
          title={demo.title}
          hasCollectedReplies={(demo.run.result?.coverage.replies.collected ?? 0) > 0}
          includeRepliesInAnalysis={demo.includeRepliesInAnalysis}
          onToggleRepliesInAnalysis={next => {
            setTopicFilterId(null);
            setLabelFilter('all');
            runSyntheticAnalysis(demo.fixtureId, next);
          }}
          onExitDemo={exitDemo}
        />
      )}

      {hasResult && activeRun && outcome && (
        <SourceBar
          run={activeRun}
          outcome={outcome}
          isDemo={isDemo}
          isFullView={isFullView}
          onOpenFullView={showExplorerTabs ? () => void openFullView() : undefined}
          onClear={() => (isDemo ? exitDemo() : void command('clear'))}
        />
      )}

      {showExplorerTabs && activeRun?.result && analysis && (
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
                    <span className={styles.tabCount}>{activeRun.result!.coverage.collected}</span>
                  )}
                  {item.id === 'topics' && analysis.topics.status === 'available' && (
                    <span className={styles.tabCount}>{analysis.topics.items.length}</span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      )}

      <main ref={scrollAreaRef} className={styles.scrollArea}>
        {fullViewSessionStale ? (
          <SessionUnavailableView
            hasReplacement={Boolean(liveRun)}
            onLoadReplacement={liveRun ? () => setPinnedRunId(liveRun.id) : undefined}
            onStartNew={() => {
              setPinnedRunId(null);
              if (liveRun?.result) void command('clear');
            }}
          />
        ) : !activeRun && handoffLoaded ? (
          <AnalyzeForm
            onError={setError}
            onStartDemo={(fixtureId, includeReplies) => runSyntheticAnalysis(fixtureId, includeReplies)}
          />
        ) : null}

        {!fullViewSessionStale && !isDemo && liveRun && !liveRun.result && (
          <RunningView run={liveRun} onCancel={() => void command('cancel')} />
        )}

        {analyzingDemo && demo && (
          <AnalyzingView
            collectedCount={demo.run.collected}
            isDemo={true}
            title={demo.title}
            onCancel={exitDemo}
          />
        )}

        {hasResult && activeRun?.result && outcome && activeRun.result.status === 'failed' && (
          <FailedView outcome={outcome} onClear={() => void command('clear')} />
        )}

        {showExplorerTabs && activeRun?.result && outcome && analysis && (
          <div
            id={`panel-${tab}`}
            role="tabpanel"
            aria-labelledby={`tab-${tab}`}
            className={styles.tabPanel}
          >
            {tab === 'overview' && (
              <OverviewTab
                run={activeRun}
                outcome={outcome}
                analysis={analysis}
                unlinkedReplies={commentIndex.unlinkedReplies}
                isFullView={isFullView}
                onOpenComments={() => {
                  setLabelFilter('all');
                  setTopicFilterId(null);
                  switchTab('comments');
                }}
                onOpenActionableComments={() => {
                  setLabelFilter('actionable');
                  setTopicFilterId(null);
                  switchTab('comments', true);
                }}
                onOpenTopics={() => switchTab('topics')}
                onSelectTopic={topicId => {
                  setFocusedTopicId(topicId);
                  switchTab('topics', true);
                }}
                onRetryAnalysis={isDemo && demo
                  ? () => runSyntheticAnalysis(demo.fixtureId, demo.includeRepliesInAnalysis)
                  : undefined}
                onAnalyzeAnother={() => (isDemo ? exitDemo() : void command('clear'))}
              />
            )}
            {tab === 'comments' && (
              <CommentsTab
                index={commentIndex}
                includeReplies={activeRun.options.includeReplies}
                topLevelCount={activeRun.result.coverage.topLevel.collected}
                repliesCount={activeRun.result.coverage.replies.collected}
                analysis={analysis}
                classifications={classifications}
                query={query}
                kind={kind}
                labelFilter={labelFilter}
                activeTopic={activeTopic}
                expandedRefs={expandedRefs}
                visibleCount={visibleCount}
                highlightedRef={highlightedRef}
                pendingJumpRef={pendingJumpRef}
                scrollRootRef={scrollAreaRef}
                isFullView={isFullView}
                onQueryChange={setQuery}
                onKindChange={setKind}
                onLabelFilterChange={setLabelFilter}
                onClearTopicFilter={() => setTopicFilterId(null)}
                onToggleExpand={handleToggleExpand}
                onVisibleCountChange={setVisibleCount}
                onJumpToParent={handleJumpToParent}
                onFinishJump={handleFinishJump}
              />
            )}
            {tab === 'topics' && (
              <TopicsTab
                collectedCount={activeRun.result.coverage.collected}
                analysis={analysis}
                commentIndex={commentIndex}
                focusedTopicId={focusedTopicId}
                isFullView={isFullView}
                onOpenComments={() => {
                  setLabelFilter('all');
                  setTopicFilterId(null);
                  switchTab('comments');
                }}
                onOpenActionableComments={() => {
                  setLabelFilter('actionable');
                  setTopicFilterId(null);
                  switchTab('comments', true);
                }}
                onFilterByTopic={topicId => {
                  setLabelFilter('actionable');
                  setTopicFilterId(topicId);
                  switchTab('comments', true);
                }}
                onJumpToComment={handleJumpToComment}
                onRetryAnalysis={isDemo && demo
                  ? () => runSyntheticAnalysis(demo.fixtureId, demo.includeRepliesInAnalysis)
                  : undefined}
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
        <ShieldCheck size={14} aria-hidden="true" />
        <span>
          {isDemo
            ? 'Synthetic demo · Simulated NLP results (never applied to live Facebook comments)'
            : 'Local session only · Background tab closes when finished'}
        </span>
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
