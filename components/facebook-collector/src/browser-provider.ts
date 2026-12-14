import type { CollectionOptions, Issue, PostTarget } from './contracts.ts';
import type { DebugLog } from './debug.ts';
import { parseLinkedTarget } from './linked-target.ts';
import { actionLimit, collectFromProvider, type CollectionProvider } from './provider.ts';
import { accessIssue, routeAccessSignal } from './facebook/access.ts';
import { findCommentControl } from './facebook/controls.ts';
import { createPanelSession } from './facebook/panel.ts';
import { albumVerification } from './facebook/album.ts';
import { readFacebookThread } from './facebook/rendered.ts';

const mismatch = {
  code: 'post_mismatch',
  message: 'Unable to verify that the comment thread belongs to this post, or the page changed during collection.',
};
const albumMismatch = {
  code: 'post_mismatch',
  message: 'Unable to verify the comment section for this album photo. No comments were collected. Try the original post permalink.',
};

// Only the host grants a run. Keep browser-specific permissions and tab APIs outside the DOM provider.
export async function collectDocument(target: PostTarget, options: CollectionOptions,
  signal: AbortSignal, progress: DebugLog, authorizeAction: () => Promise<boolean>, automatic = false) {
  const { includeReplies } = options;
  const album = albumVerification(target);
  const panel = createPanelSession({ target, includeReplies, album });
  let needsProof = false;
  let proofSince = 0;
  let focusedAt = 0;
  const acted: Node[] = [];
  let recognized = false;
  let seekingSince = performance.now();
  let previous = '';
  let idleSince = 0;
  let loaders = false;
  let gap = false;
  let invalid: Issue | undefined;
  const checkTarget = () => {
    const gate = routeAccessSignal(location.href);
    if (gate) invalid = accessIssue(gate);
    if (parseLinkedTarget(location.href)?.url !== target.url) invalid ??= mismatch;
    return invalid;
  };
  const read = () => {
    const snapshot = readFacebookThread({ target, includeReplies, panel });
    if (snapshot.accessSignal) invalid = accessIssue(snapshot.accessSignal);
    else if (snapshot.state === 'access_denied') invalid = accessIssue('restriction_notice');
    else if (snapshot.state === 'post_mismatch') {
      if (!album || recognized) invalid = mismatch;
      else {
        needsProof = true;
        proofSince ||= performance.now();
        if (!options.maxActions || performance.now() - (focusedAt || proofSince) >= 3000) invalid = albumMismatch;
      }
    } else if (snapshot.state === 'recognized') needsProof = false;
    return snapshot;
  };
  const opener = () => findCommentControl({ target, includeReplies, acted, allowLoading: false });
  const provider: CollectionProvider = {
    checkTarget,
    async observe() {
      const snapshot = read();
      if (invalid) return { state: 'failed', issue: invalid };
      if (snapshot.state !== 'recognized') return { state: 'unrecognized_layout' };
      recognized = true;
      return { state: 'recognized', postRef: target.url, batch: snapshot };
    },
    async plan(collected, actions) {
      if (!options.maxActions) return {};
      // The shared coordinator already waited for the final action and observed its effects.
      if (actions >= options.maxActions) return { stop: needsProof ? albumMismatch : actionLimit };
      const verifyPhoto = needsProof && album?.plan();
      if (needsProof && !verifyPhoto) return {};
      const open = recognized || verifyPhoto ? undefined : opener();
      if (automatic && !recognized && !open?.kind && performance.now() - seekingSince >= 20_000) {
        return { stop: { code: 'unrecognized_layout', message: 'No verifiable thread appeared. Check the post or try foreground troubleshooting.' } };
      }
      const step = recognized ? panel.plan() : undefined;
      const kind = verifyPhoto ? 'verify_photo' : step?.kind ?? open?.kind;
      if (step) {
        const d = step.diagnostics;
        loaders = Number(d.loaders) > 0;
        gap = Number(d.displayed) >= 0 && Number(d.displayedTotal) > Number(d.displayed);
        const signature = JSON.stringify([d, collected, kind]);
        if (signature !== previous) {
          previous = signature;
          idleSince = performance.now();
        }
        if (!kind && !d.busy && performance.now() - idleSince >= 6000) {
          return { stop: { code: 'collection_stalled', message: 'Collection stopped after no new eligible comments or loading controls appeared. Some comments may remain uncollected.' } };
        }
      }
      if (!kind) return {};
      return { action: { kind, async perform(timeoutMs) {
        const until = performance.now() + timeoutMs;
        if (!await authorizeAction()) {
          invalid = { code: 'authorization_lost', message: 'The run could no longer be verified.' };
          return;
        }
        if (signal.aborted || checkTarget() || performance.now() >= until) return;
        // Recheck gates and the exact action after the asynchronous authorization round trip.
        const current = read();
        if (invalid) return;
        if (verifyPhoto && album) {
          if (current.state !== 'post_mismatch' || !album.focus()) invalid = mismatch;
          focusedAt = performance.now();
        } else if (open?.element) {
          const button = open.element;
          const next = opener();
          const rect = button.getBoundingClientRect();
          if (current.state === 'recognized' || next.element !== button || next.kind !== 'open_comments'
              || button.closest('[contenteditable=true], [aria-disabled=true], :disabled')
              || !button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) {
            throw new Error('Opener changed');
          }
          acted.push(button);
          seekingSince = performance.now();
          if (next.diagnostics.verifiedReelOpener) panel.arm(button);
          button.click();
        } else if (current.state !== 'recognized' || !panel.perform()) throw new Error('Panel changed');
      } } };
    },
  };
  const result = await collectFromProvider(provider, target, options, { pollMs: 250, actionSettleMs: 750 }, signal, progress);
  if (result.issues[0]?.code === 'collection_stalled') {
    if (loaders) {
      result.coverage.topLevel.state = 'incomplete';
      result.issues.push({ code: 'more_comments_visible', message: 'A comment loading control remained visible when collection stopped.' });
    }
    if (gap) result.issues.push({ code: 'displayed_count_gap', message: 'Facebook displayed fewer comments than its counter total; some comments may be filtered, non-text, or unloaded.' });
  }
  return result;
}
