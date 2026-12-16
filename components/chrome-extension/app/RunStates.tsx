import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ExternalLink,
  Info,
  Loader2,
  Maximize2,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { defaultCollectionOptions, host, limits, shareGrant, type Run } from './protocol.ts';
import {
  actionLabels,
  collectionTab,
  formatSeconds,
  shortPostLabel,
  type OutcomeSummary,
} from './view-model.ts';
import styles from './panel.module.css';

const MIN_WAIT_SECONDS = 10;
const MAX_WAIT_SECONDS = limits.observationMs / 1000;
const DEFAULT_WAIT_SECONDS = defaultCollectionOptions.observationMs / 1000;

const MIN_MAX_COMMENTS = 1;
const MAX_MAX_COMMENTS = limits.maxRecords;
const DEFAULT_MAX_COMMENTS = defaultCollectionOptions.maxRecords;

const MIN_LOADING_DEPTH = 0;
const MAX_LOADING_DEPTH = limits.maxActions;
const DEFAULT_LOADING_DEPTH = defaultCollectionOptions.maxActions;

function parseWholeNumber(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

export function AnalyzeForm({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [includeReplies, setIncludeReplies] = useState(false);
  const [waitSecondsInput, setWaitSecondsInput] = useState(String(DEFAULT_WAIT_SECONDS));
  const [maxCommentsInput, setMaxCommentsInput] = useState(String(DEFAULT_MAX_COMMENTS));
  const [loadingDepthInput, setLoadingDepthInput] = useState(String(DEFAULT_LOADING_DEPTH));

  const parsedWaitSeconds = parseWholeNumber(waitSecondsInput, MIN_WAIT_SECONDS, MAX_WAIT_SECONDS);
  const parsedMaxComments = parseWholeNumber(maxCommentsInput, MIN_MAX_COMMENTS, MAX_MAX_COMMENTS);
  const parsedLoadingDepth = parseWholeNumber(loadingDepthInput, MIN_LOADING_DEPTH, MAX_LOADING_DEPTH);

  const waitSecondsError = parsedWaitSeconds === null
    ? `Enter a whole number between ${MIN_WAIT_SECONDS} and ${MAX_WAIT_SECONDS} seconds.`
    : '';
  const maxCommentsError = parsedMaxComments === null
    ? `Enter a whole number between ${MIN_MAX_COMMENTS} and ${MAX_MAX_COMMENTS.toLocaleString()} comments.`
    : '';
  const loadingDepthError = parsedLoadingDepth === null
    ? `Enter a whole number between ${MIN_LOADING_DEPTH} and ${MAX_LOADING_DEPTH}.`
    : '';

  const isCustomized = includeReplies
    || waitSecondsInput.trim() !== String(DEFAULT_WAIT_SECONDS)
    || maxCommentsInput.trim() !== String(DEFAULT_MAX_COMMENTS)
    || loadingDepthInput.trim() !== String(DEFAULT_LOADING_DEPTH);

  function resetDefaults() {
    setIncludeReplies(false);
    setWaitSecondsInput(String(DEFAULT_WAIT_SECONDS));
    setMaxCommentsInput(String(DEFAULT_MAX_COMMENTS));
    setLoadingDepthInput(String(DEFAULT_LOADING_DEPTH));
    onError('');
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const url = String(data.get('url') ?? '').trim();
    const share = cleanShare(url);
    if (!share && !parseLinkedTarget(url)) {
      onError('Please paste a valid Facebook post link.');
      return;
    }
    if (parsedWaitSeconds === null || parsedMaxComments === null || parsedLoadingDepth === null) {
      setAdvancedOpen(true);
      onError('Please fix the highlighted options before starting.');
      return;
    }
    setBusy(true);
    onError('');
    try {
      if (!await chrome.permissions.request(share ? shareGrant : host)) {
        onError('Please allow Facebook access so CivicLens can read the post comments.');
        return;
      }
      const options = {
        includeReplies,
        observationMs: parsedWaitSeconds * 1000,
        maxRecords: parsedMaxComments,
        maxActions: parsedLoadingDepth,
      };
      const started = await chrome.runtime.sendMessage({
        type: 'start',
        authorizedUrl: url,
        foreground: false,
        automatic: true,
        url,
        options,
      });
      if (started?.issue) onError(started.issue.message);
      else if (!started) onError('Could not start. Please check the link and try again.');
    } catch {
      onError('Could not open the post. Please check extension permissions.');
    } finally {
      setBusy(false);
    }
  }

  const hiddenTabIndex = advancedOpen ? undefined : -1;

  return (
    <div className={styles.stack}>
      <form className={styles.form} onSubmit={submit} noValidate>
        <h1>Analyze a Facebook post</h1>
        <p className={styles.subtitle}>
          Paste a Facebook post link to collect comments and find actionable suggestions.
        </p>

        <label className={styles.field}>
          Facebook post URL
          <input type="url" name="url" required placeholder="https://www.facebook.com/…" />
        </label>

        <section className={styles.advancedSection} aria-label="Advanced options">
          <button
            type="button"
            className={styles.advancedToggle}
            aria-expanded={advancedOpen}
            aria-controls="advanced-options-panel"
            onClick={() => setAdvancedOpen(prev => !prev)}
          >
            <span className={styles.advancedToggleLeft}>
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>Advanced options</span>
            </span>
            <span className={styles.advancedToggleRight}>
              <span className={isCustomized ? styles.chip : styles.neutralPill}>
                {isCustomized ? 'Customized' : 'Defaults'}
              </span>
              <ChevronDown
                size={14}
                className={`${styles.advancedChevron} ${advancedOpen ? styles.rotated : ''}`}
                aria-hidden="true"
              />
            </span>
          </button>

          <div
            id="advanced-options-panel"
            className={styles.advancedCollapse}
            data-open={advancedOpen ? 'true' : 'false'}
            aria-hidden={!advancedOpen}
          >
            <div className={styles.advancedCollapseInner}>
              <div className={styles.advancedBody}>
                <label className={styles.checkbox}>
                  <input
                    type="checkbox"
                    name="replies"
                    checked={includeReplies}
                    tabIndex={hiddenTabIndex}
                    onChange={e => setIncludeReplies(e.target.checked)}
                  />
                  <span className={styles.checkboxCopy}>
                    <span>Include replies to comments</span>
                    <span className={styles.fieldHint}>
                      Also read nested replies under comments. Off by default for faster runs.
                    </span>
                  </span>
                </label>

                <div className={styles.advancedNumberGroup}>
                  <label className={styles.field}>
                    Maximum wait time (seconds)
                    <input
                      type="number"
                      name="maxWaitSeconds"
                      min={MIN_WAIT_SECONDS}
                      max={MAX_WAIT_SECONDS}
                      step={1}
                      inputMode="numeric"
                      value={waitSecondsInput}
                      tabIndex={hiddenTabIndex}
                      aria-invalid={Boolean(waitSecondsError)}
                      aria-describedby={waitSecondsError ? 'wait-seconds-hint wait-seconds-error' : 'wait-seconds-hint'}
                      className={waitSecondsError ? styles.inputInvalid : undefined}
                      onChange={e => setWaitSecondsInput(e.target.value)}
                    />
                    <span id="wait-seconds-hint" className={styles.fieldHint}>
                      How long CivicLens waits for comments to load (10–300 seconds).
                    </span>
                    {waitSecondsError && (
                      <span id="wait-seconds-error" className={styles.fieldError}>
                        {waitSecondsError}
                      </span>
                    )}
                  </label>

                  <label className={styles.field}>
                    Maximum comments to read
                    <input
                      type="number"
                      name="maxComments"
                      min={MIN_MAX_COMMENTS}
                      max={MAX_MAX_COMMENTS}
                      step={1}
                      inputMode="numeric"
                      value={maxCommentsInput}
                      tabIndex={hiddenTabIndex}
                      aria-invalid={Boolean(maxCommentsError)}
                      aria-describedby={maxCommentsError ? 'max-comments-hint max-comments-error' : 'max-comments-hint'}
                      className={maxCommentsError ? styles.inputInvalid : undefined}
                      onChange={e => setMaxCommentsInput(e.target.value)}
                    />
                    <span id="max-comments-hint" className={styles.fieldHint}>
                      Stop after reading this many comments (1–2,000).
                    </span>
                    {maxCommentsError && (
                      <span id="max-comments-error" className={styles.fieldError}>
                        {maxCommentsError}
                      </span>
                    )}
                  </label>

                  <label className={styles.field}>
                    Comment loading depth
                    <input
                      type="number"
                      name="loadingDepth"
                      min={MIN_LOADING_DEPTH}
                      max={MAX_LOADING_DEPTH}
                      step={1}
                      inputMode="numeric"
                      value={loadingDepthInput}
                      tabIndex={hiddenTabIndex}
                      aria-invalid={Boolean(loadingDepthError)}
                      aria-describedby={loadingDepthError ? 'loading-depth-hint loading-depth-error' : 'loading-depth-hint'}
                      className={loadingDepthError ? styles.inputInvalid : undefined}
                      onChange={e => setLoadingDepthInput(e.target.value)}
                    />
                    <span id="loading-depth-hint" className={styles.fieldHint}>
                      How many times to expand and scroll for older comments (0–500).
                    </span>
                    {loadingDepthError && (
                      <span id="loading-depth-error" className={styles.fieldError}>
                        {loadingDepthError}
                      </span>
                    )}
                  </label>
                </div>

                <div className={styles.advancedFooter}>
                  <button
                    type="button"
                    className={styles.resetBtn}
                    disabled={!isCustomized}
                    tabIndex={hiddenTabIndex}
                    onClick={resetDefaults}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    Reset to defaults
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <p className={styles.consent}>
          Comments are read using your current Chrome session and analyzed locally in your browser.
        </p>

        <button className={styles.primaryBtn} disabled={busy}>
          {busy ? 'Starting…' : 'Analyze'} <ArrowRight size={16} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}

export function RunningView({
  run,
  onCancel,
}: {
  run: Run;
  onCancel: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  const title = run.stage === 'opening'
    ? 'Preparing collection…'
    : run.stage === 'cancelling'
      ? 'Stopping…'
      : 'Collecting comments…';
  const stepText = run.stage === 'opening'
    ? collectionTab(run).opening
    : (run.action && actionLabels[run.action])
      ?? 'Reading comments from the post';

  return (
    <section className={`${styles.card} ${styles.stateCard}`} aria-live="polite">
      <div className={styles.rowBetween}>
        <span className={styles.chip}>In progress</span>
        <Loader2 size={16} className={styles.spin} aria-hidden="true" />
      </div>
      <h1 role="status" className={styles.statusTitle}>{title}</h1>
      <p className={styles.subtitle}>{stepText}</p>
      <div className={styles.statsGrid}>
        <div className={styles.statTile}>
          <strong>{run.collected}</strong>
          <span>Comments found</span>
        </div>
        <div className={styles.statTile}>
          <strong>{formatSeconds(Math.max(0, now - run.started))}</strong>
          <span>Elapsed</span>
        </div>
      </div>
      <p className={styles.muted}>
        Chrome may temporarily block navigation in {run.inPlace ? 'your existing post tab' : 'the new post tab'}.{' '}
        {run.stage === 'cancelling' ? 'Wait for collection to stop before navigating away.' : 'Cancel collection before navigating away.'}
      </p>
      <button
        type="button"
        className={styles.secondaryBtn}
        disabled={run.stage === 'cancelling'}
        onClick={onCancel}
      >
        Cancel collection
      </button>
    </section>
  );
}

export function AnalyzingView({
  collectedCount,
  onCancel,
}: {
  collectedCount: number;
  onCancel: () => void;
}) {
  return (
    <section className={`${styles.card} ${styles.stateCard}`} aria-live="polite">
      <div className={styles.rowBetween}>
        <span className={styles.chip}>Analyzing</span>
        <Loader2 size={16} className={styles.spin} aria-hidden="true" />
      </div>
      <h1 className={styles.statusTitle}>Analyzing comments…</h1>
      <p role="status" className={styles.subtitle}>
        Checking {collectedCount} {collectedCount === 1 ? 'comment' : 'comments'} for actionable suggestions.
      </p>
      <button type="button" className={styles.secondaryBtn} onClick={onCancel}>
        Cancel analysis
      </button>
    </section>
  );
}

export function SourceBar({
  run,
  isFullView,
  onOpenFullView,
  onClear,
}: {
  run: Run;
  isFullView: boolean;
  onOpenFullView?: () => void;
  onClear: () => void;
}) {
  const [confirmChange, setConfirmChange] = useState(false);

  return (
    <section className={styles.sourceBar} aria-label="Post context">
      <div className={styles.sourceTop}>
        <div className={styles.sourceMeta}>
          <a
            href={run.target.url}
            target="_blank"
            rel="noreferrer noopener"
            className={styles.sourceLink}
            title={run.target.url}
          >
            {shortPostLabel(run.target.url)}
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        </div>
        <div className={styles.sourceActions}>
          {!isFullView && onOpenFullView && (
            <button
              type="button"
              className={styles.iconTextBtn}
              onClick={onOpenFullView}
              title="Open these results in a full browser tab"
            >
              <Maximize2 size={14} aria-hidden="true" />
              Open in full view
            </button>
          )}
          <button
            type="button"
            className={styles.iconTextBtn}
            aria-expanded={confirmChange}
            onClick={() => setConfirmChange(prev => !prev)}
          >
            Change post
          </button>
          <button
            type="button"
            className={styles.clearBtn}
            onClick={onClear}
            title="Clear current results and analyze another post"
          >
            <Trash2 size={14} aria-hidden="true" />
            Clear results
          </button>
        </div>
      </div>

      {confirmChange && (
        <div className={styles.confirmBanner} role="region" aria-label="Replace current session">
          <p>Analyzing another post will clear the current results.</p>
          <div className={styles.confirmActions}>
            <button type="button" className={styles.primaryBtnSm} onClick={onClear}>
              <RotateCcw size={14} aria-hidden="true" />
              Analyze another post
            </button>
            <button
              type="button"
              className={styles.ghostBtnSm}
              onClick={() => setConfirmChange(false)}
            >
              Keep results
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

export function SessionUnavailableView({
  hasReplacement,
  onLoadReplacement,
  onStartNew,
}: {
  hasReplacement: boolean;
  onLoadReplacement?: () => void;
  onStartNew: () => void;
}) {
  return (
    <section className={`${styles.card} ${styles.stateCard}`} role="status">
      <div className={styles.bannerHeader}>
        <Info size={16} aria-hidden="true" />
        <h1>{hasReplacement ? 'A newer session is active' : 'Session unavailable'}</h1>
      </div>
      <p className={styles.subtitle}>
        {hasReplacement
          ? 'Another post replaced the session you opened in this tab.'
          : 'This analysis session was cleared or ended when the browser closed.'}
      </p>
      <div className={styles.confirmActions}>
        {hasReplacement && onLoadReplacement && (
          <button type="button" className={styles.primaryBtnSm} onClick={onLoadReplacement}>
            View current session
          </button>
        )}
        <button type="button" className={styles.ghostBtnSm} onClick={onStartNew}>
          <RotateCcw size={14} aria-hidden="true" />
          Start a new analysis
        </button>
      </div>
    </section>
  );
}

export function FailedView({
  outcome,
  onClear,
}: {
  outcome: OutcomeSummary;
  onClear: () => void;
}) {
  return (
    <section className={`${styles.stack} ${styles.stateCard}`}>
      <div className={`${styles.banner} ${styles['banner_' + outcome.tone]}`} role="status">
        <div className={styles.bannerHeader}>
          {outcome.tone === 'failed'
            ? <XCircle size={16} aria-hidden="true" />
            : <Info size={16} aria-hidden="true" />}
          <h1>{outcome.headline}</h1>
        </div>
        <p>{outcome.summary}</p>
        {outcome.guidance && <p className={styles.guidance}>{outcome.guidance}</p>}
      </div>

      <button type="button" className={styles.primaryBtn} onClick={onClear}>
        <RotateCcw size={16} aria-hidden="true" />
        Analyze another post
      </button>
    </section>
  );
}
