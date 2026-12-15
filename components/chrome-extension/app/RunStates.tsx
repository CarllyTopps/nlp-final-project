import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  ExternalLink,
  Info,
  Loader2,
  Maximize2,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { defaultCollectionOptions, host, shareGrant, type Run } from './protocol.ts';
import {
  actionLabels,
  formatSeconds,
  shortPostLabel,
  type OutcomeSummary,
} from './view-model.ts';
import styles from './panel.module.css';

export function AnalyzeForm({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const url = String(data.get('url')).trim();
    const share = cleanShare(url);
    if (!share && !parseLinkedTarget(url)) {
      onError('Please paste a valid Facebook post link.');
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
        ...defaultCollectionOptions,
        includeReplies: data.has('replies'),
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

  return (
    <div className={styles.stack}>
      <form className={styles.form} onSubmit={submit}>
        <h1>Analyze a Facebook post</h1>
        <p className={styles.subtitle}>
          Paste a Facebook post link to collect comments and find actionable suggestions.
        </p>
        <label className={styles.field}>
          Facebook post URL
          <input type="url" name="url" required placeholder="https://www.facebook.com/…" />
        </label>
        <label className={styles.checkbox}>
          <input type="checkbox" name="replies" />
          <span>Include replies when available</span>
        </label>
        <p className={styles.consent}>
          Comments are read using your current Chrome session and analyzed locally in your browser.
        </p>
        <button className={styles.primaryBtn} disabled={busy}>
          {busy ? 'Starting…' : 'Analyze'} <ArrowRight size={17} aria-hidden="true" />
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
    ? 'Opening post…'
    : run.stage === 'cancelling'
      ? 'Stopping…'
      : 'Collecting comments…';
  const stepText = run.stage === 'opening'
    ? 'Loading the Facebook post in the background'
    : (run.action && actionLabels[run.action])
      ?? 'Reading comments from the post';

  return (
    <section className={styles.card} aria-live="polite">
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
        You can keep working in other tabs while comments are being collected.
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
    <section className={styles.card} aria-live="polite">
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
            <ExternalLink size={11} aria-hidden="true" />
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
              <Maximize2 size={12} aria-hidden="true" />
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
            <Trash2 size={12} aria-hidden="true" />
            Clear results
          </button>
        </div>
      </div>

      {confirmChange && (
        <div className={styles.confirmBanner} role="region" aria-label="Replace current session">
          <p>Analyzing another post will clear the current results.</p>
          <div className={styles.confirmActions}>
            <button type="button" className={styles.primaryBtnSm} onClick={onClear}>
              <RotateCcw size={13} aria-hidden="true" />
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
    <section className={styles.card} role="status">
      <div className={styles.bannerHeader}>
        <Info size={18} aria-hidden="true" />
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
          <RotateCcw size={13} aria-hidden="true" />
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
    <section className={styles.stack}>
      <div className={`${styles.banner} ${styles['banner_' + outcome.tone]}`} role="status">
        <div className={styles.bannerHeader}>
          {outcome.tone === 'failed'
            ? <XCircle size={18} aria-hidden="true" />
            : <Info size={18} aria-hidden="true" />}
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
