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
import { BrowserAnalysisProvider } from './browser-analysis.ts';
import type { Run, ViewHandoff } from './protocol.ts';
import {
  LIVE_ANALYSIS_STORAGE_KEY,
  clearLiveAnalysis,
  enforceTrustedSessionAccess,
  isValidLiveAnalysisSnapshot,
  writeLiveAnalysis,
  type LiveAnalysisSnapshot,
} from './service-settings.ts';
import { CHUNK_SIZE, CommentsTab } from './CommentsTab.tsx';
import { OverviewTab } from './OverviewTab.tsx';
import {
  AnalyzeForm,
  AnalyzingView,
  FailedView,
  RunningView,
  SessionUnavailableView,
  SourceBar,
} from './RunStates.tsx';
import {
  buildClassificationMap,
  indexComments,
  summarizeOutcome,
  type ExplorerTab,
  type KindFilter,
  type LabelFilter,
} from './view-model.ts';
import styles from './panel.module.css';

const BROWSER_CONFIG_REVISION = 'browser-exp10';
const browserProvider = new BrowserAnalysisProvider();

const TABS: readonly { id: Exclude<ExplorerTab, 'topics'>; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'comments', label: 'Comments' },
];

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

function useStoredAnalysis() {
  const [storedLiveAnalysis, setStoredLiveAnalysis] = useState<LiveAnalysisSnapshot | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let analysisChanged = false;

    function update(changes: Record<string, chrome.storage.StorageChange>) {
      if (LIVE_ANALYSIS_STORAGE_KEY in changes) {
        analysisChanged = true;
        const next = changes[LIVE_ANALYSIS_STORAGE_KEY].newValue;
        setStoredLiveAnalysis(isValidLiveAnalysisSnapshot(next) ? next : null);
      }
    }

    chrome.storage.session.onChanged.addListener(update);
    void enforceTrustedSessionAccess().then(() =>
      chrome.storage.session.get([LIVE_ANALYSIS_STORAGE_KEY]),
    ).then(data => {
      if (!analysisChanged) {
        const rawAnalysis = data[LIVE_ANALYSIS_STORAGE_KEY];
        setStoredLiveAnalysis(isValidLiveAnalysisSnapshot(rawAnalysis) ? rawAnalysis : null);
      }
      setLoaded(true);
    });
    return () => chrome.storage.session.onChanged.removeListener(update);
  }, []);

  return {
    storedLiveAnalysis,
    setStoredLiveAnalysis,
    loaded,
  };
}

function reconcileBrowserAnalysis(
  snapshot: LiveAnalysisSnapshot | null | undefined,
  run: Run | undefined,
): AnalysisResult | null {
  if (!snapshot || !run || run.stage !== 'finished' || !run.result || run.result.status === 'failed') {
    return null;
  }
  if (run.result.coverage.collected === 0) return null;
  if (snapshot.runId !== run.id) return null;
  if (snapshot.configRevision !== BROWSER_CONFIG_REVISION) return null;
  if (snapshot.result.source === 'synthetic_demo') return null;

  const request: AnalysisRequest = {
    schemaVersion: 1,
    batch: run.result,
    scope: {
      includeRepliesInAnalysis: Boolean(snapshot.result.scope?.includeRepliesInAnalysis),
    },
  };
  if (validateAnalysisResult(snapshot.result, request) !== null) return null;
  return snapshot.result;
}

function App() {
  const { run: liveRun, loaded: sessionLoaded } = useRun();
  const {
    storedLiveAnalysis,
    setStoredLiveAnalysis,
    loaded: analysisLoaded,
  } = useStoredAnalysis();

  const [liveAnalyzing, setLiveAnalyzing] = useState(false);
  const [liveCancelled, setLiveCancelled] = useState(false);
  const [liveIncludeReplies, setLiveIncludeReplies] = useState(false);
  const liveAbortRef = useRef<AbortController | null>(null);
  const liveRequestSeqRef = useRef(0);
  const liveRunIdRef = useRef<string | null>(null);

  // For full-page tabs: pin the opened run ID so clearing or replacing never silently swaps posts.
  const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
  const [handoffLoaded, setHandoffLoaded] = useState(!isFullView);
  const preserveInitialFilters = useRef(false);

  const [error, setError] = useState('');
  const [tab, setTab] = useState<Exclude<ExplorerTab, 'topics'>>('overview');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<KindFilter>('all');
  const [labelFilter, setLabelFilter] = useState<LabelFilter>('all');

  // Preserved across Overview <-> Comments switches within a run.
  const [expandedRefs, setExpandedRefs] = useState<ReadonlySet<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(CHUNK_SIZE);
  const [highlightedRef, setHighlightedRef] = useState<string | null>(null);
  const [pendingJumpRef, setPendingJumpRef] = useState<string | null>(null);

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const scrollPositions = useRef<Record<Exclude<ExplorerTab, 'topics'>, number>>({
    overview: 0,
    comments: 0,
  });
  const skipNextScrollRestore = useRef(false);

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
        setTab(handoff.tab === 'comments' ? 'comments' : 'overview');
        setKind(handoff.kind);
        setLabelFilter(handoff.labelFilter);
        setQuery(handoff.query);
        setPinnedRunId(handoff.runId);
      } else if (storedRun) {
        setPinnedRunId(storedRun.id);
      }
      setHandoffLoaded(true);
    });
    return () => { active = false; };
  }, []);

  const fullViewSessionStale = isFullView
    && handoffLoaded
    && sessionLoaded
    && pinnedRunId !== null
    && (!liveRun || liveRun.id !== pinnedRunId);

  const activeRun = fullViewSessionStale ? undefined : liveRun;
  const activeRunId = activeRun?.id;
  liveRunIdRef.current = liveRun?.id ?? null;

  useEffect(() => {
    return () => {
      liveRequestSeqRef.current += 1;
      liveAbortRef.current?.abort();
    };
  }, []);

  // Abort any in-flight analysis whenever the run or view staleness changes.
  const liveLifecycleKey = `${liveRun?.id ?? ''}|${liveRun?.stage ?? ''}|${fullViewSessionStale ? '1' : '0'}`;
  useEffect(() => {
    liveRequestSeqRef.current += 1;
    liveAbortRef.current?.abort();
    liveAbortRef.current = null;
    setLiveAnalyzing(false);
    setLiveCancelled(false);
  }, [liveLifecycleKey]);

  // Discard cached analysis when collection changes or clears.
  useEffect(() => {
    if (!sessionLoaded || !analysisLoaded || !storedLiveAnalysis) return;
    if (reconcileBrowserAnalysis(storedLiveAnalysis, liveRun) === null) {
      setStoredLiveAnalysis(null);
      void clearLiveAnalysis().catch(() => {});
    }
  }, [sessionLoaded, analysisLoaded, storedLiveAnalysis, liveRun, setStoredLiveAnalysis]);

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
    setExpandedRefs(new Set());
    setVisibleCount(CHUNK_SIZE);
    setHighlightedRef(null);
    setPendingJumpRef(null);
    setLiveIncludeReplies(false);
    scrollPositions.current = { overview: 0, comments: 0 };
  }, [activeRunId]);

  // Reset chunk window when active filter criteria change.
  useEffect(() => {
    setVisibleCount(CHUNK_SIZE);
  }, [query, kind, labelFilter]);

  // Restore saved scroll position after the target tab renders.
  useLayoutEffect(() => {
    if (!scrollAreaRef.current) return;
    if (skipNextScrollRestore.current) {
      skipNextScrollRestore.current = false;
      return;
    }
    scrollAreaRef.current.scrollTop = scrollPositions.current[tab] ?? 0;
  }, [tab]);

  const outcome = useMemo(
    () => (activeRun?.result ? summarizeOutcome(activeRun) : null),
    [activeRun],
  );
  const commentIndex = useMemo(
    () => indexComments(activeRun?.result?.comments ?? []),
    [activeRun?.result?.comments],
  );

  const liveReconciled = useMemo(
    () => (fullViewSessionStale ? null : reconcileBrowserAnalysis(storedLiveAnalysis, liveRun)),
    [fullViewSessionStale, storedLiveAnalysis, liveRun],
  );

  useEffect(() => {
    if (!liveReconciled || liveReconciled.status !== 'complete') {
      setLabelFilter('all');
    }
  }, [liveReconciled]);

  const analysis: AnalysisResult | null = useMemo(() => {
    if (!activeRun?.result || activeRun.result.status === 'failed') return null;
    if (liveReconciled) return liveReconciled;
    const request: AnalysisRequest = {
      schemaVersion: 1,
      batch: activeRun.result,
      scope: { includeRepliesInAnalysis: false },
    };
    return unavailableAnalysis(
      request,
      liveCancelled
        ? 'Analysis was cancelled.'
        : 'Click Run analysis to classify the collected comments.',
    );
  }, [activeRun, liveReconciled, liveCancelled]);

  const runLiveAnalysis = useCallback(() => {
    if (fullViewSessionStale || !liveRun?.result) return;
    if (liveRun.stage !== 'finished' || liveRun.result.status === 'failed' || liveRun.result.coverage.collected === 0) {
      return;
    }

    liveAbortRef.current?.abort();
    const controller = new AbortController();
    liveAbortRef.current = controller;
    const seq = ++liveRequestSeqRef.current;
    const targetRun = liveRun;
    const targetResult = liveRun.result;
    const includeRepliesInAnalysis = targetResult.coverage.replies.collected > 0
      ? liveIncludeReplies
      : false;

    setError('');
    setLiveCancelled(false);
    setLiveAnalyzing(true);

    const request: AnalysisRequest = {
      schemaVersion: 1,
      batch: targetResult,
      scope: { includeRepliesInAnalysis },
    };

    void browserProvider.analyze(request, controller.signal).then(raw => {
      if (seq !== liveRequestSeqRef.current || controller.signal.aborted || liveRunIdRef.current !== targetRun.id) {
        return;
      }
      liveAbortRef.current = null;
      setLiveAnalyzing(false);
      const validationError = validateAnalysisResult(raw, request);
      const safeResult = validationError
        ? failedAnalysis(request, 'model', 'browser-exp10', 'invalid_analysis', 'Analysis could not complete. Please try again.')
        : raw;
      const snapshot: LiveAnalysisSnapshot = {
        runId: targetRun.id,
        configRevision: BROWSER_CONFIG_REVISION,
        result: safeResult,
      };
      setStoredLiveAnalysis(snapshot);
      void writeLiveAnalysis(snapshot).catch(() => {});
    }).catch(err => {
      if (seq !== liveRequestSeqRef.current || controller.signal.aborted || err?.name === 'AbortError') {
        return;
      }
      liveAbortRef.current = null;
      setLiveAnalyzing(false);
      const snapshot: LiveAnalysisSnapshot = {
        runId: targetRun.id,
        configRevision: BROWSER_CONFIG_REVISION,
        result: failedAnalysis(
          request,
          'model',
          'browser-exp10',
          'analysis_error',
          'Analysis stopped unexpectedly. Please try again.',
        ),
      };
      setStoredLiveAnalysis(snapshot);
      void writeLiveAnalysis(snapshot).catch(() => {});
    });
  }, [fullViewSessionStale, liveRun, liveIncludeReplies, setStoredLiveAnalysis]);

  const cancelLiveAnalysis = useCallback(() => {
    liveRequestSeqRef.current += 1;
    liveAbortRef.current?.abort();
    liveAbortRef.current = null;
    setLiveAnalyzing(false);
    setLiveCancelled(true);
    setStoredLiveAnalysis(null);
    void clearLiveAnalysis().catch(() => {});
  }, [setStoredLiveAnalysis]);

  const classifications = useMemo(
    () => buildClassificationMap(analysis),
    [analysis],
  );

  const switchTab = useCallback((next: Exclude<ExplorerTab, 'topics'>, skipRestore = false) => {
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
      topicFilterId: null,
      focusedTopicId: null,
      query,
      isDemo: false,
    };
    await chrome.storage.session.set({ handoff });
    await chrome.tabs.create({ url: chrome.runtime.getURL('index.html?view=full') });
  }, [activeRun, tab, kind, labelFilter, query]);

  const handleToggleExpand = useCallback((ref: string) => {
    setExpandedRefs(prev => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  }, []);

  const handleJumpToParent = useCallback((parentRef: string) => {
    setQuery('');
    setKind('all');
    setLabelFilter('all');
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
    if (type === 'clear') {
      liveRequestSeqRef.current += 1;
      liveAbortRef.current?.abort();
      liveAbortRef.current = null;
      setLiveAnalyzing(false);
      setLiveCancelled(false);
      setStoredLiveAnalysis(null);
      void clearLiveAnalysis().catch(() => {});
    }
    const ok = await chrome.runtime.sendMessage({ type, id: liveRun?.id }).catch(() => false);
    if (ok && type === 'clear') setPinnedRunId(null);
    if (!ok) setError('The run changed. Please reopen the panel to see its current state.');
  }

  const analyzingLive = !fullViewSessionStale && liveAnalyzing;
  const hasResult = Boolean(activeRun?.result && outcome && !analyzingLive);
  const showExplorerTabs = Boolean(hasResult && activeRun!.result!.status !== 'failed' && analysis);

  return (
    <div className={`${styles.shell} ${isFullView ? styles.shellFull : ''}`}>
      <header className={styles.appHeader}>
        <div className={styles.brand}>
          <ScanText size={18} aria-hidden="true" />
          <b>CivicLens</b>
        </div>
        {isFullView && <small className={styles.headerMeta}>Full View</small>}
      </header>

      {hasResult && activeRun && (
        <SourceBar
          run={activeRun}
          isFullView={isFullView}
          onOpenFullView={showExplorerTabs ? () => void openFullView() : undefined}
          onClear={() => void command('clear')}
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
          <AnalyzeForm onError={setError} />
        ) : null}

        {!fullViewSessionStale && liveRun && !liveRun.result && (
          <RunningView run={liveRun} onCancel={() => void command('cancel')} />
        )}

        {analyzingLive && liveRun?.result && (
          <AnalyzingView
            collectedCount={liveRun.result.coverage.collected}
            onCancel={cancelLiveAnalysis}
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
                liveIncludeReplies={liveIncludeReplies}
                onLiveIncludeRepliesChange={setLiveIncludeReplies}
                onRunLiveAnalysis={runLiveAnalysis}
                onOpenComments={() => {
                  setLabelFilter('all');
                  switchTab('comments');
                }}
                onOpenActionableComments={() => {
                  setLabelFilter('actionable');
                  switchTab('comments', true);
                }}
                onRetryAnalysis={liveReconciled && liveReconciled.status !== 'complete' ? runLiveAnalysis : undefined}
                onAnalyzeAnother={() => void command('clear')}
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
                expandedRefs={expandedRefs}
                visibleCount={visibleCount}
                highlightedRef={highlightedRef}
                pendingJumpRef={pendingJumpRef}
                isFullView={isFullView}
                onQueryChange={setQuery}
                onKindChange={setKind}
                onLabelFilterChange={setLabelFilter}
                onToggleExpand={handleToggleExpand}
                onVisibleCountChange={setVisibleCount}
                onJumpToParent={handleJumpToParent}
                onFinishJump={handleFinishJump}
              />
            )}
          </div>
        )}

        {error && <p className={styles.error} role="alert">{error}</p>}
      </main>

      <footer className={styles.appFooter}>
        <ShieldCheck size={14} aria-hidden="true" />
        <span>Runs locally in your browser · No data leaves your device</span>
      </footer>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
