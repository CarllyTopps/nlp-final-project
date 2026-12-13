import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Info,
  Loader2,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { host, limits, shareGrant, type Run } from './protocol.ts';
import {
  actionLabels,
  formatSeconds,
  formatSurface,
  shortPostLabel,
  type OutcomeSummary,
} from './view-model.ts';
import styles from './panel.module.css';

export function AnalyzeForm({ onError }: { onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const url = String(data.get('url')).trim();
    const share = cleanShare(url);
    if (!share && !parseLinkedTarget(url)) {
      onError('Use a direct Facebook post permalink or a /share/p/, /share/r/, or /share/v/ link.');
      return;
    }
    setBusy(true);
    onError('');
    try {
      if (!await chrome.permissions.request(share ? shareGrant : host)) {
        onError(share
          ? 'Allow share destination verification or use a direct permalink.'
          : 'Allow Facebook site access to start collection.');
        return;
      }
      const options = manual ? {
        includeReplies: data.has('replies'),
        maxActions: Number(data.get('actions')),
        observationMs: Number(data.get('seconds')) * 1000,
        maxRecords: Number(data.get('records')),
      } : { ...limits, includeReplies: data.has('replies') };
      const started = await chrome.runtime.sendMessage({
        type: 'start',
        authorizedUrl: url,
        foreground: data.has('foreground'),
        automatic: !manual,
        url,
        options,
      });
      if (started === true) setManual(false);
      if (started?.issue) onError(started.issue.message);
      else if (!started) onError('Could not start. Check site access, limits and any existing run.');
    } catch {
      onError('Chrome could not open the collection tab. Check extension permissions.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <h1>Analyze a Facebook post</h1>
      <p className={styles.subtitle}>
        Collect eligible comments in an inactive background tab using your current Chrome session.
      </p>
      <label className={styles.field}>
        Facebook post URL
        <input type="url" name="url" required placeholder="https://www.facebook.com/…" />
      </label>
      <label className={styles.checkbox}>
        <input type="checkbox" name="replies" />
        <span>Include replies when available</span>
      </label>
      <details className={styles.disclosure}>
        <summary>
          Advanced settings <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className={styles.disclosureBody}>
          <label className={styles.checkbox}>
            <input type="checkbox" name="foreground" />
            <span>Open in foreground for troubleshooting</span>
          </label>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              name="manual"
              checked={manual}
              onChange={e => setManual(e.target.checked)}
            />
            <span>Set custom limits</span>
          </label>
          {manual ? (
            <div className={styles.limitGrid}>
              <label className={styles.field}>
                Seconds
                <input
                  name="seconds"
                  type="number"
                  min="1"
                  max={limits.observationMs / 1000}
                  required
                  defaultValue="45"
                />
              </label>
              <label className={styles.field}>
                Actions
                <input
                  name="actions"
                  type="number"
                  min="0"
                  max={limits.maxActions}
                  required
                  defaultValue="15"
                />
              </label>
              <label className={styles.field}>
                Records
                <input
                  name="records"
                  type="number"
                  min="1"
                  max={limits.maxRecords}
                  required
                  defaultValue="100"
                />
              </label>
            </div>
          ) : (
            <p className={styles.muted}>
              Automatic · Stops on stalls or safety limits of {limits.observationMs / 1000} s,{' '}
              {limits.maxActions} actions, or {limits.maxRecords} records.
            </p>
          )}
        </div>
      </details>
      <p className={styles.consent}>
        By clicking Analyze, you confirm permission to open this link and its destination and
        automatically load the selected comments.
      </p>
      <button className={styles.primaryBtn} disabled={busy}>
        {busy ? 'Preparing…' : 'Analyze'} <ArrowRight size={17} aria-hidden="true" />
      </button>
    </form>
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
      ? 'Stopping collection…'
      : 'Collecting comments…';
  const stepText = run.stage === 'opening'
    ? 'Opening guarded background tab'
    : (run.action && actionLabels[run.action])
      ?? run.action?.replaceAll('_', ' ')
      ?? 'Checking access and thread identity';

  return (
    <section className={styles.card} aria-live="polite">
      <div className={styles.rowBetween}>
        <span className={styles.chip}>
          {formatSurface(run.target.surface)} · {run.foreground ? 'Foreground' : 'Background'} tab
        </span>
        <Loader2 size={16} className={styles.spin} aria-hidden="true" />
      </div>
      <h1 role="status" className={styles.statusTitle}>{title}</h1>
      <p className={styles.subtitle}>{stepText}</p>
      <div className={styles.statsGrid}>
        <div className={styles.statTile}>
          <strong>{run.collected}</strong>
          <span>Observed</span>
        </div>
        <div className={styles.statTile}>
          <strong>{run.actions} / {run.options.maxActions}</strong>
          <span>Actions</span>
        </div>
        <div className={styles.statTile}>
          <strong>{formatSeconds(Math.max(0, now - run.started))}</strong>
          <span>Elapsed</span>
        </div>
      </div>
      <p className={styles.muted}>
        Text is withheld until validation completes. You can keep working in other tabs.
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

export function SourceBar({
  run,
  outcome,
  onClear,
}: {
  run: Run;
  outcome: OutcomeSummary;
  onClear: () => void;
}) {
  const [confirmChange, setConfirmChange] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const ToneIcon = outcome.tone === 'complete'
    ? CheckCircle2
    : outcome.tone === 'failed'
      ? XCircle
      : AlertTriangle;

  return (
    <section className={styles.sourceBar} aria-label="Post context">
      <div className={styles.sourceTop}>
        <div className={styles.sourceMeta}>
          <span className={`${styles.badge} ${styles['tone_' + outcome.tone]}`}>
            <ToneIcon size={13} aria-hidden="true" />
            {outcome.badge}
          </span>
          <span className={styles.surfaceTag}>{formatSurface(run.target.surface)}</span>
          <a
            href={run.target.url}
            target="_blank"
            rel="noreferrer noopener"
            className={styles.sourceLink}
            title={run.target.url}
          >
            {shortPostLabel(run.target.url)}
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        </div>
        <div className={styles.sourceActions}>
          <button
            type="button"
            className={styles.iconTextBtn}
            aria-expanded={showDetails}
            onClick={() => setShowDetails(prev => !prev)}
          >
            Post details
          </button>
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
            title="Clear current session results and analyze another post"
          >
            <Trash2 size={13} aria-hidden="true" />
            Clear results
          </button>
        </div>
      </div>

      {showDetails && (
        <div className={styles.sourceDetails}>
          <p className={styles.detailUrl}>{run.target.url}</p>
          <p className={styles.muted}>
            {run.foreground ? 'Foreground troubleshooting' : 'Background tab'} ·{' '}
            {run.options.includeReplies ? 'Replies included' : 'Top-level only'} ·{' '}
            {run.automatic ? 'Automatic limits' : 'Custom limits'}
          </p>
        </div>
      )}

      {confirmChange && (
        <div className={styles.confirmBanner} role="region" aria-label="Replace current session">
          <p>Analyzing another post will clear this session’s collected comments.</p>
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

      <details className={styles.disclosure}>
        <summary>
          Collection details <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <dl className={styles.diagList}>
          {outcome.diagnostics.map(row => (
            <div key={row.label} className={styles.diagRow}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}
