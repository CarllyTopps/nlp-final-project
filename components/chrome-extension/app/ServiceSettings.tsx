import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  KeyRound,
  Loader2,
  Server,
  Trash2,
  XCircle,
} from 'lucide-react';
import { checkService } from './http-analysis.ts';
import {
  DEFAULT_SERVICE_PORT,
  LOOPBACK_HOST,
  MAX_SERVICE_PORT,
  MIN_SERVICE_PORT,
  forgetServiceSettings,
  parseServicePort,
  runHealthCheckWithGuard,
  saveServiceSettings,
  settingsConfigRevision,
  type LocalServiceSettings,
} from './service-settings.ts';
import styles from './panel.module.css';

interface StatusNotice {
  tone: 'ok' | 'err' | 'info';
  text: string;
}

export function ServiceSettings({
  settings,
  defaultOpen = false,
  onSettingsChange,
}: {
  settings: LocalServiceSettings | null;
  defaultOpen?: boolean;
  onSettingsChange: (next: LocalServiceSettings | null) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [portInput, setPortInput] = useState(() =>
    String(settings?.port ?? DEFAULT_SERVICE_PORT),
  );
  const [tokenInput, setTokenInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<StatusNotice | null>(null);

  const healthSeqRef = useRef(0);
  const healthAbortRef = useRef<AbortController | null>(null);
  const configRevision = settingsConfigRevision(settings);
  const prevRevisionRef = useRef(configRevision);

  useEffect(() => {
    return () => {
      healthSeqRef.current += 1;
      healthAbortRef.current?.abort();
    };
  }, []);

  // Sync port and cancel stale health probes when session settings change from another view.
  useEffect(() => {
    if (prevRevisionRef.current === configRevision) return;
    prevRevisionRef.current = configRevision;
    healthSeqRef.current += 1;
    healthAbortRef.current?.abort();
    setChecking(false);
    setPortInput(String(settings?.port ?? DEFAULT_SERVICE_PORT));
    setTokenInput('');
  }, [configRevision, settings]);

  function cancelHealthCheck() {
    healthSeqRef.current += 1;
    healthAbortRef.current?.abort();
    healthAbortRef.current = null;
    setChecking(false);
  }

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    cancelHealthCheck();
    setSaving(true);
    try {
      const outcome = await saveServiceSettings(
        { port: portInput, token: tokenInput },
        settings,
      );
      if ('error' in outcome) {
        setNotice({ tone: 'err', text: outcome.error });
        return;
      }
      prevRevisionRef.current = settingsConfigRevision(outcome.settings);
      setPortInput(String(outcome.settings.port));
      setTokenInput('');
      onSettingsChange(outcome.settings);
      setNotice({
        tone: 'ok',
        text: `Saved for ${LOOPBACK_HOST}:${outcome.settings.port} (session memory only).`,
      });
    } catch {
      setNotice({
        tone: 'err',
        text: 'Could not save session settings to trusted extension storage.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleCheckHealth() {
    cancelHealthCheck();
    const seq = ++healthSeqRef.current;
    const controller = new AbortController();
    healthAbortRef.current = controller;
    setChecking(true);
    setNotice(null);

    const outcome = await runHealthCheckWithGuard({
      rawPort: portInput,
      seq,
      signal: controller.signal,
      getCurrentSeq: () => healthSeqRef.current,
      checkService,
    });

    if (outcome.kind === 'stale') return;
    setChecking(false);
    if (outcome.kind === 'ok') {
      setNotice({ tone: 'ok', text: outcome.message });
    } else {
      setNotice({ tone: 'err', text: outcome.message });
    }
  }

  async function handleForget() {
    cancelHealthCheck();
    setSaving(true);
    try {
      await forgetServiceSettings();
      prevRevisionRef.current = 'unconfigured';
      setPortInput(String(DEFAULT_SERVICE_PORT));
      setTokenInput('');
      onSettingsChange(null);
      setNotice({ tone: 'info', text: 'Local NLP session settings forgotten.' });
    } catch {
      setNotice({ tone: 'err', text: 'Could not clear session settings.' });
    } finally {
      setSaving(false);
    }
  }

  const parsedPort = parseServicePort(portInput);
  const canForget = Boolean(
    settings || tokenInput.length > 0 || portInput !== String(DEFAULT_SERVICE_PORT),
  );

  return (
    <section className={styles.serviceSection} aria-label="Local NLP service settings">
      <button
        type="button"
        className={styles.serviceToggleBtn}
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className={styles.demoToggleLeft}>
          <Server size={15} aria-hidden="true" />
          <span>Local NLP service</span>
        </span>
        <span className={styles.serviceToggleRight}>
          <span className={settings ? styles.chip : styles.neutralPill}>
            {settings ? `Session :${settings.port}` : 'Not configured'}
          </span>
          <ChevronDown
            size={15}
            className={open ? styles.rotated : undefined}
            aria-hidden="true"
          />
        </span>
      </button>

      {open && (
        <form
          className={styles.servicePanel}
          aria-label="Local NLP service configuration"
          onSubmit={handleSave}
        >
          <p className={styles.muted}>
            Connect to the local loopback service at{' '}
            <code>
              http://{LOOPBACK_HOST}:{parsedPort ?? DEFAULT_SERVICE_PORT}
            </code>
            . Settings stay in trusted browser session memory only and are never uploaded.
          </p>

          <div className={styles.serviceFieldGrid}>
            <label className={styles.field}>
              Loopback port
              <input
                name="servicePort"
                type="number"
                min={MIN_SERVICE_PORT}
                max={MAX_SERVICE_PORT}
                step={1}
                inputMode="numeric"
                required
                value={portInput}
                onChange={e => {
                  setPortInput(e.target.value);
                  if (checking) cancelHealthCheck();
                }}
              />
            </label>

            <label className={styles.field}>
              <span className={styles.inlineLabel}>
                <KeyRound size={12} aria-hidden="true" />
                Session token
              </span>
              <input
                name="serviceToken"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={tokenInput}
                onChange={e => setTokenInput(e.target.value)}
                placeholder={
                  settings && (parsedPort === null || parsedPort === settings.port)
                    ? 'Saved in session (enter to replace)'
                    : 'Paste 16+ char ASCII CIVICLENS_API_TOKEN'
                }
              />
            </label>
          </div>

          <p className={styles.muted}>
            {settings
              ? parsedPort !== null && parsedPort !== settings.port
                ? 'Changing the loopback port requires re-entering the session token (16+ ASCII characters) so credentials are never forwarded to another process.'
                : 'Token saved in trusted session memory (16+ ASCII characters). Changing the port requires re-entering the token. Health checks do not require a token.'
              : 'Health checks work without a token. An ASCII session token (16+ characters) is required before sending comments for classification.'}
          </p>

          <div className={styles.serviceActions}>
            <button
              type="submit"
              className={styles.primaryBtnSm}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save settings'}
            </button>
            <button
              type="button"
              className={styles.ghostBtnSm}
              disabled={checking || saving}
              onClick={() => void handleCheckHealth()}
            >
              {checking
                ? <Loader2 size={13} className={styles.spin} aria-hidden="true" />
                : <Activity size={13} aria-hidden="true" />}
              {checking ? 'Checking…' : 'Check health'}
            </button>
            <button
              type="button"
              className={styles.clearBtn}
              disabled={!canForget || saving}
              onClick={() => void handleForget()}
            >
              <Trash2 size={12} aria-hidden="true" />
              Forget
            </button>
          </div>

          {notice && (
            <p
              role={notice.tone === 'err' ? 'alert' : 'status'}
              className={
                notice.tone === 'ok'
                  ? styles.serviceStatusOk
                  : notice.tone === 'err'
                    ? styles.serviceStatusErr
                    : styles.serviceStatusInfo
              }
            >
              {notice.tone === 'ok' && <CheckCircle2 size={13} aria-hidden="true" />}
              {notice.tone === 'err' && <XCircle size={13} aria-hidden="true" />}
              <span>{notice.text}</span>
            </p>
          )}
        </form>
      )}
    </section>
  );
}
