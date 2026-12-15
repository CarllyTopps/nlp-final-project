import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FlaskConical,
  Info,
  Loader2,
  Maximize2,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { host, limits, shareGrant, type Run } from './protocol.ts';
import type { LocalServiceSettings } from './service-settings.ts';
import { ServiceSettings } from './ServiceSettings.tsx';
import { syntheticFixtures } from './synthetic-fixtures.ts';
import {
  actionLabels,
  formatSeconds,
  formatSurface,
  shortPostLabel,
  type OutcomeSummary,
} from './view-model.ts';
import styles from './panel.module.css';

export function AnalyzeForm({
  serviceSettings,
  onServiceSettingsChange,
  onError,
  onStartDemo,
}: {
  serviceSettings: LocalServiceSettings | null;
  onServiceSettingsChange: (next: LocalServiceSettings | null) => void;
  onError: (message: string) => void;
  onStartDemo: (fixtureId: string, includeRepliesInAnalysis: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [showDemo, setShowDemo] = useState(false);
  const [demoIncludeReplies, setDemoIncludeReplies] = useState(false);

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
    <div className={styles.stack}>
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

      <ServiceSettings
        settings={serviceSettings}
        onSettingsChange={onServiceSettingsChange}
      />

      <section className={styles.demoSection} aria-label="Synthetic demonstration mode">
        <button
          type="button"
          className={styles.demoToggleBtn}
          aria-expanded={showDemo}
          onClick={() => setShowDemo(prev => !prev)}
        >
          <span className={styles.demoToggleLeft}>
            <FlaskConical size={16} aria-hidden="true" />
            <span>Synthetic demonstration mode</span>
          </span>
          <ChevronDown
            size={16}
            className={showDemo ? styles.rotated : undefined}
            aria-hidden="true"
          />
        </button>
        {showDemo && (
          <div className={styles.demoPanel}>
            <p className={styles.muted}>
              Preview classification, statistics, and topic views using predetermined synthetic
              Filipino, English, and Taglish comments. Never applied to live Facebook data.
            </p>
            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={demoIncludeReplies}
                onChange={e => setDemoIncludeReplies(e.target.checked)}
              />
              <span>Include replies in synthetic NLP analysis (default off)</span>
            </label>
            <div className={styles.fixtureList}>
              {syntheticFixtures.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className={styles.fixtureBtn}
                  onClick={() => onStartDemo(item.id, demoIncludeReplies)}
                >
                  <div className={styles.rowBetween}>
                    <strong className={styles.fixtureTitle}>{item.title}</strong>
                    <span className={styles.demoTag}>{item.stateTag}</span>
                  </div>
                  <span className={styles.muted}>{item.subtitle}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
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

export function AnalyzingView({
  collectedCount,
  isDemo,
  title,
  onCancel,
}: {
  collectedCount: number;
  isDemo: boolean;
  title: string;
  onCancel: () => void;
}) {
  return (
    <section className={styles.card} aria-live="polite">
      <div className={styles.rowBetween}>
        <span className={isDemo ? styles.demoTag : styles.chip}>
          {isDemo ? 'Synthetic demo' : 'NLP analysis'}
        </span>
        <Loader2 size={16} className={styles.spin} aria-hidden="true" />
      </div>
      <h1 className={styles.statusTitle}>Analyzing comments…</h1>
      <p role="status" className={styles.subtitle}>
        {isDemo
          ? `Running predetermined mock analysis for "${title}" (${collectedCount} synthetic comments).`
          : `Running local NLP classification on ${collectedCount} collected comments via ${title}.`}
      </p>
      <button type="button" className={styles.secondaryBtn} onClick={onCancel}>
        Cancel analysis
      </button>
    </section>
  );
}

export function DemoBanner({
  title,
  hasCollectedReplies,
  includeRepliesInAnalysis,
  onToggleRepliesInAnalysis,
  onExitDemo,
}: {
  title: string;
  hasCollectedReplies: boolean;
  includeRepliesInAnalysis: boolean;
  onToggleRepliesInAnalysis: (next: boolean) => void;
  onExitDemo: () => void;
}) {
  return (
    <div className={styles.demoBanner} role="region" aria-label="Synthetic demonstration notice">
      <div className={styles.demoBannerTop}>
        <div className={styles.demoBannerTitle}>
          <FlaskConical size={14} aria-hidden="true" />
          <strong>Synthetic demo</strong>
          <span>· Simulated NLP ({title})</span>
        </div>
        <button type="button" className={styles.demoExitBtn} onClick={onExitDemo}>
          Exit demo
        </button>
      </div>
      {hasCollectedReplies && (
        <label className={styles.demoScopeToggle}>
          <input
            type="checkbox"
            checked={includeRepliesInAnalysis}
            onChange={e => onToggleRepliesInAnalysis(e.target.checked)}
          />
          <span>Include collected replies in demo NLP analysis</span>
        </label>
      )}
    </div>
  );
}

export function SourceBar({
  run,
  outcome,
  isDemo,
  isFullView,
  onOpenFullView,
  onClear,
}: {
  run: Run;
  outcome: OutcomeSummary;
  isDemo: boolean;
  isFullView: boolean;
  onOpenFullView?: () => void;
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
            <ToneIcon size={12} aria-hidden="true" />
            {outcome.badge}
          </span>
          <span className={styles.surfaceTag}>{formatSurface(run.target.surface)}</span>
          {isDemo ? (
            <span className={styles.demoSourceRef} title={run.target.url}>
              {shortPostLabel(run.target.url)}
            </span>
          ) : (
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
          )}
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
          {!isFullView && onOpenFullView && (
            <button
              type="button"
              className={styles.iconTextBtn}
              onClick={onOpenFullView}
              title="Open this same session in a full browser tab without recollecting"
            >
              <Maximize2 size={12} aria-hidden="true" />
              Open in full view
            </button>
          )}
          {!isDemo && (
            <>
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
                <Trash2 size={12} aria-hidden="true" />
                Clear results
              </button>
            </>
          )}
        </div>
      </div>

      {showDetails && (
        <div className={styles.sourceDetails}>
          <p className={styles.detailUrl}>{run.target.url}</p>
          <p className={styles.muted}>
            {isDemo ? 'Synthetic fixture' : run.foreground ? 'Foreground' : 'Background tab'} ·{' '}
            {run.options.includeReplies ? 'Replies collected' : 'Top-level collected'} ·{' '}
            {run.automatic ? 'Automatic limits' : 'Custom limits'}
          </p>
        </div>
      )}

      {confirmChange && !isDemo && (
        <div className={styles.confirmBanner} role="region" aria-label="Replace current session">
          <p>Analyzing another post will clear this session’s collected comments.</p>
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
          ? 'Another post replaced the session you opened in this full-page tab. CivicLens did not substitute it automatically.'
          : 'This analysis session was cleared or expired when the browser session ended.'}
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
