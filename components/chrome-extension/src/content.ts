import { offlineDefaults, parsePostUrl } from '../../facebook-collector/src/contracts.ts';
import type { AccessSignal, CollectionResult } from '../../facebook-collector/src/contracts.ts';
import { accessIssue, routeAccessSignal } from '../../facebook-collector/src/facebook/access.ts';
import { readFacebookThread } from '../../facebook-collector/src/facebook/rendered.ts';
import { CommentBatch, failure } from '../../facebook-collector/src/result.ts';

export interface Capture {
  result: CollectionResult;
  signal?: AccessSignal | 'nonmodal_banner_password_field';
}

function capture(approvedUrl: string, includeReplies: boolean): Capture {
  const target = parsePostUrl(location.href);
  const routeSignal = routeAccessSignal(location.href);
  if (routeSignal) {
    const issue = accessIssue(routeSignal);
    return { result: failure(null, includeReplies, issue.code, issue.message), signal: routeSignal };
  }
  if (!target || target.url !== approvedUrl) {
    return { result: failure(null, includeReplies, 'post_mismatch', 'The tab left the confirmed post.') };
  }
  const snapshot = readFacebookThread({ target, includeReplies });
  if (snapshot.accessSignal) {
    const issue = accessIssue(snapshot.accessSignal);
    return { result: failure(null, includeReplies, issue.code, issue.message), signal: snapshot.accessSignal };
  }
  if (snapshot.state !== 'recognized') {
    return {
      result: failure(null, includeReplies, 'unrecognized_layout', 'No supported comments could be verified on this post.'),
      signal: snapshot.nonmodalPasswordBanner ? 'nonmodal_banner_password_field' : undefined,
    };
  }
  const batch = new CommentBatch(offlineDefaults.maxRecords, includeReplies);
  batch.observe(snapshot);
  return {
    result: batch.finish(target, batch.hasOverflow
      ? { code: 'record_limit', message: 'The snapshot exceeded the record budget.' }
      : { code: 'coverage_unknown', message: 'Only the current rendered snapshot was inspected.' }),
    signal: snapshot.nonmodalPasswordBanner ? 'nonmodal_banner_password_field' : undefined,
  };
}

// Installing the function does not inspect the page. Invocation is pinned to
// the same Chrome document and checks the confirmed permalink before reading.
export type CollectorWorld = typeof globalThis & { civicLensCapture?: typeof capture };
(globalThis as CollectorWorld).civicLensCapture = capture;
