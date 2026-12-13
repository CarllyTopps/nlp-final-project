/// <reference types="vite/client" />
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ScanText, ChevronDown, ShieldCheck, ArrowRight } from 'lucide-react';
import { cleanShare, parseLinkedTarget } from '../../facebook-collector/src/linked-target.ts';
import { host, limits, shareGrant, type Run } from './protocol.ts';
import styles from './panel.module.css';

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

const seconds = (ms: number) => (ms / 1000).toFixed(2) + ' s';
const actionLabels: Record<string, string> = {
  verify_photo: 'Verifying photo post identity',
  open_comments: 'Opening comment section',
  load_comments: 'Loading more comments',
  load_replies: 'Loading comment replies',
  show_original: 'Switching translated text to original',
  expand_text: 'Expanding truncated comment text',
  scroll_comments: 'Scrolling comment panel',
};
function Progress({ run }: { run: Run }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (run.result) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [run.result]);
  const result = run.result;
  const title = result ? (result.status === 'partial' ? 'Partial collection' : 'Collection stopped')
    : run.stage === 'opening' ? 'Opening post…' : run.stage === 'cancelling' ? 'Stopping…' : 'Collecting comments…';
  return <section>
    <p className={styles.label}>{run.target.surface} · {run.foreground ? 'Foreground' : 'Background'} tab</p>
    <h2 role="status">{title}</h2>
    <div className={styles.stats}>
      <div><strong>{run.collected}</strong>{result ? 'Collected' : 'Observed'}</div>
      <div><strong>{run.actions} / {run.options.maxActions}</strong>Actions</div>
      <div><strong>{seconds(run.elapsedMs ?? Math.max(0, now - run.started))}</strong>Elapsed</div>
    </div>
    {!result && <p>{(run.action && actionLabels[run.action]) ?? run.action?.replaceAll('_', ' ') ?? 'Checking access and thread identity'}</p>}
    {result && <>
      {result.issues.map(issue => <p key={issue.code} className={styles.notice}>{issue.message}</p>)}
      {result.status !== 'failed' && <>
        <p>{result.coverage.topLevel.collected} top-level · {run.options.includeReplies
          ? result.coverage.replies.collected + ' replies' : 'Replies excluded'} · Eligible total unknown</p>
        <p>Analysis unavailable. No NLP model is connected.</p>
      </>}
      <details>
        <summary>Collection details <ChevronDown size={16}/></summary>
        {run.resolutionMs !== undefined && <p>Share resolved · {seconds(run.resolutionMs)}</p>}
        <p>First observation · {run.firstMs === null ? 'None' : seconds(run.firstMs)}</p>
        <p>Skipped · {result.coverage.skippedCandidates} · Duplicates · {result.coverage.duplicatesSuppressed}</p>
        <p>Top-level · {result.coverage.topLevel.state} · Replies · {result.coverage.replies.state}</p>
        <code>{result.issues.map(issue => issue.code).join(' · ')}</code>
      </details>
      {!!result.comments.length && <details>
        <summary>Inspect {result.comments.length} comments <ChevronDown size={16}/></summary>
        {result.comments.map(item => <article key={item.commentRef}>
          <small>{item.commentRef}{item.kind === 'reply' && ' · Reply to ' + (item.parentRef ?? 'unknown parent')}</small>
          <p>{item.text}</p>
        </article>)}
      </details>}
    </>}
  </section>;
}

function App() {
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const url = String(data.get('url')).trim();
    const share = cleanShare(url);
    if (!share && !parseLinkedTarget(url)) {
      setError('Use a direct Facebook post permalink or a /share/p/, /share/r/, or /share/v/ link.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (!await chrome.permissions.request(share ? shareGrant : host)) {
        setError(share ? 'Allow share destination verification or use a direct permalink.' : 'Allow Facebook site access to start collection.');
        return;
      }
      const options = manual ? {
        includeReplies: data.has('replies'), maxActions: Number(data.get('actions')),
        observationMs: Number(data.get('seconds')) * 1000, maxRecords: Number(data.get('records')),
      } : { ...limits, includeReplies: data.has('replies') };
      const started = await chrome.runtime.sendMessage({
        type: 'start', authorizedUrl: url, foreground: data.has('foreground'), automatic: !manual, url, options,
      });
      if (started === true) setManual(false);
      if (started?.issue) setError(started.issue.message);
      else if (!started) setError('Could not start. Check site access, limits and any existing run.');
    } catch {
      setError('Chrome could not open the collection tab. Check extension permissions.');
    } finally { setBusy(false); }
  }
  async function command(type: 'cancel' | 'clear') {
    setError('');
    const ok = await chrome.runtime.sendMessage({ type, id: run?.id }).catch(() => false);
    if (!ok) setError('The run changed. Reopen the panel to see its current state.');
  }
  return <main>
    <header><ScanText size={25}/><b>CivicLens</b><small>Collector</small></header>
    {!run ? <form onSubmit={submit}>
      <h1>Analyze a Facebook post</h1>
      <p>Collect eligible comments in a background tab. This build collects text only.</p>
      <label>Facebook post URL<input type="url" name="url" required placeholder="https://www.facebook.com/…"/></label>
      <label><input type="checkbox" name="replies"/>Include replies</label>
      <details><summary>Advanced settings <ChevronDown size={16}/></summary>
        <label><input type="checkbox" name="foreground"/>Open in foreground for troubleshooting</label>
        <label><input type="checkbox" name="manual" checked={manual} onChange={e => setManual(e.target.checked)}/>Set custom limits</label>
        {manual ? <>
          <label>Seconds<input name="seconds" type="number" min="1" max={limits.observationMs/1000} required defaultValue="45"/></label>
          <label>Actions<input name="actions" type="number" min="0" max={limits.maxActions} required defaultValue="15"/></label>
          <label>Records<input name="records" type="number" min="1" max={limits.maxRecords} required defaultValue="100"/></label>
        </> : <p>Automatic · Stops on stalls or safety limits of {limits.observationMs / 1000} seconds, {limits.maxActions} actions or {limits.maxRecords} records.</p>}
      </details>
      <p>By clicking Analyze, you confirm permission to open this link and its destination and automatically load the selected comments.</p>
      <button disabled={busy}>{busy ? 'Preparing…' : 'Analyze'} <ArrowRight size={17}/></button>
    </form> : <>
      <Progress run={run}/>
      {run.result ? <button onClick={() => command('clear')}>Clear results</button>
        : <button disabled={run.stage === 'cancelling'} onClick={() => command('cancel')}>Cancel collection</button>}
    </>}
    {error && <p role="alert" className={styles.notice}>{error}</p>}
    <footer><ShieldCheck size={17}/>Local session only · Collection tab closes when finished</footer>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App/>);
