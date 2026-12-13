import type { CollectionOptions, CommentObservation, Issue, PostTarget } from './contracts.ts';
import type { DebugLog } from './debug.ts';
import { CommentBatch, failure } from './result.ts';

export type ProviderObservation =
  | { state: 'recognized'; postRef: string; batch: CommentObservation }
  | { state: 'unrecognized_layout' }
  | { state: 'failed'; issue: Issue };

interface ProviderAction {
  kind: string;
  perform(timeoutMs: number): Promise<void>;
}

type ProviderStep = { action?: ProviderAction; stop?: Issue; settled?: true };

export interface CollectionProvider {
  checkTarget(): Issue | undefined;
  observe(): Promise<ProviderObservation>;
  plan?(collected: number, actions: number): Promise<ProviderStep>;
}

export const cancelled: Issue = { code: 'cancelled', message: 'Collection was cancelled by the operator.' };
export const actionLimit: Issue = { code: 'action_limit', message: 'The action budget was reached before completeness was verified.' };
const observationLimit: Issue = { code: 'observation_timeout', message: 'The observation deadline elapsed before completeness was verified.' };
const mismatch: Issue = { code: 'post_mismatch', message: 'The observation did not match the requested thread.' };

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export async function collectFromProvider(provider: CollectionProvider, target: PostTarget, options: CollectionOptions,
  timing: { pollMs: number; actionSettleMs: number }, signal?: AbortSignal, progress?: DebugLog, debug?: DebugLog) {
  const { includeReplies, observationMs, maxRecords, maxActions } = options;
  const abortRun = (issue: Issue) => failure(null, includeReplies, issue.code, issue.message);
  if (signal?.aborted) return abortRun(cancelled);
  const batch = new CommentBatch(maxRecords, includeReplies);
  const deadline = performance.now() + observationMs;
  let actions = 0;
  let recognized = false;
  let stop: Issue | undefined;
  let previousProgress = '';
  let nextActionAt = 0;
  debug?.('observation', { phase: 'started', observationMs, maxRecords, includeReplies });

  while (true) {
    const invalid = provider.checkTarget();
    if (invalid) return abortRun(invalid);
    const observation = await provider.observe();
    if (observation.state === 'failed') return abortRun(observation.issue);
    if (observation.state === 'recognized') {
      if (observation.postRef !== target.url) return abortRun(mismatch);
      recognized = true;
      batch.observe(observation.batch);
    }
    const update = { state: observation.state, collected: batch.collected, actions, maxActions };
    const signature = JSON.stringify(update);
    if (signature !== previousProgress) progress?.('observation', update);
    previousProgress = signature;

    if (signal?.aborted) {
      stop = cancelled;
      break;
    }
    // Inspect the page once more after a failed action, so any access gate wins.
    if (stop) break;
    if (observation.state === 'recognized') {
      const { top, replies } = observation.batch;
      if (!batch.hasOverflow && top === 'complete' && (replies === 'complete' || replies === 'excluded')) break;
      if (batch.atCapacity) {
        stop = { code: 'record_limit', message: 'The record budget was reached before completeness was verified.' };
        break;
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      stop = maxActions > 0 && actions >= maxActions ? actionLimit : observationLimit;
      break;
    }
    if (provider.plan && performance.now() >= nextActionAt) {
      const step = await provider.plan(batch.collected, actions);
      const moved = provider.checkTarget();
      if (moved) return abortRun(moved);
      if (step.stop || step.settled) {
        stop = step.stop;
        break;
      }
      const timeLeft = deadline - performance.now();
      if (step.action && !signal?.aborted && timeLeft > 0) {
        if (actions >= maxActions) {
          stop = actionLimit;
          break;
        }
        const action = { phase: 'action', action: step.action.kind, actions: actions + 1, maxActions };
        debug?.('observation', action);
        if (progress !== debug) progress?.('observation', action);
        if (signal?.aborted) continue;
        actions++;
        try {
          await step.action.perform(Math.ceil(timeLeft));
        } catch {
          stop = { code: 'load_action_failed', message: 'The scoped comment control could not be activated safely.' };
          continue;
        }
        nextActionAt = performance.now() + (actions === maxActions && timing.actionSettleMs ? 2_000 : timing.actionSettleMs);
      }
    }
    await pause(Math.min(timing.pollMs, Math.max(0, deadline - performance.now())), signal);
  }

  const invalid = provider.checkTarget();
  if (invalid) return abortRun(invalid);
  if (!recognized) {
    return abortRun(stop && stop.code !== 'observation_timeout' ? stop
      : { code: 'unrecognized_layout', message: 'No supported comment thread with verifiable post identity was recognized.' });
  }
  return batch.finish(target, stop);
}
