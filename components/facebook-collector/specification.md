# Browser-based Facebook collector

**Status: Proposed for approval.** This specification covers the standalone collector proof of concept. It does not approve live collection, a production deployment, or changes to the NLP engine or Chrome interface.

## Scope

Accept one Facebook post URL and produce a single versioned JSON result for supported, rendered, top-level text comments. Preserve text, suppress confirmed repeat observations, and report collection limits. Start with one desktop single-post layout. The first live case is a specifically approved test post with seeded comments. A live test on any other Page needs its own applicable authorization. [Meta's automated collection policy](https://about.fb.com/news/2021/04/how-we-combat-scraping/)

Exclude replies, feed-wide collection, group threads, mobile layouts, Reels, media-only text inference, and cross-post deduplication from this proof of concept. The previously tested Graph API path is context for the access constraint. This plan focuses on rendered browser content.

## Reference review

| Evidence | Reuse in CivicLens | Changes needed |
| --- | --- | --- |
| The team's [JavaScript extractor](https://github.com/edisonmalasan/nlp-data/blob/75b55478c46d7bdd3441a2224fd76b0ac340c111/src/collect/extract_facebook.js) uses rendered semantics, identifies comment permalink candidates, and notices duplicate renders around an overlay. | Use DOM semantics and scoped comment identity as evidence. Keep browser driving separate from parsing. | Its English label prefix, longest-text guess, ancestor test for replies, text clipping, media alt fallback, and author-plus-text dedup can misread or merge records. Treat these as regression cases. |
| The team's [Playwright collector](https://github.com/edisonmalasan/nlp-data/blob/75b55478c46d7bdd3441a2224fd76b0ac340c111/src/collect/facebook.py) and [browser runner](https://github.com/edisonmalasan/nlp-data/blob/75b55478c46d7bdd3441a2224fd76b0ac340c111/src/collect/orca_browser.py) bound collection and extract snapshots. | Preserve staged collection, bounded waits, and explicit partial results. | A stable visible count is a stop signal, not proof of completeness. The Python fallback marks extracted records as top-level without an equivalent reply check. Keep the research browser orchestration and raw snapshot capture out of the product proof of concept. |
| The team's [fixture tests](https://github.com/edisonmalasan/nlp-data/blob/75b55478c46d7bdd3441a2224fd76b0ac340c111/tests/test_scraper.py) check exact text and exclude the post caption. The [snapshot validator](https://github.com/edisonmalasan/nlp-data/blob/75b55478c46d7bdd3441a2224fd76b0ac340c111/src/collect/to_interim.py) checks container shape. | Use offline fixtures and validate at the handoff. | Add explicit top-level/reply checks, distinct equal-text records, bounded dynamic updates, error-state fixtures, and stronger JSON invariants. Use new synthetic fixtures. |
| [Ghostify architecture](https://github.com/Hendrizzzz/Ghostify/blob/e2f8c59d1a7cdef2d0f633241a181e2ec22e5928/ARCHITECTURE.md) separates shared runtime, browser entry points, and platform modules. Its [browser packaging](https://github.com/Hendrizzzz/Ghostify/blob/e2f8c59d1a7cdef2d0f633241a181e2ec22e5928/docs/BROWSER_DISTRIBUTION.md) keeps a shared core with browser-specific manifests. | Isolate Facebook layout rules from the result builder and eventual Manifest V3 bridge. Version or identify layout strategies in sanitized diagnostics. | Ghostify is a privacy-control extension. Its network hooks, main-world patches, permissions, and multi-browser packaging solve different problems. |
| [Ghostify QA fixtures](https://github.com/Hendrizzzz/Ghostify/blob/e2f8c59d1a7cdef2d0f633241a181e2ec22e5928/docs/QA_FIXTURES.md) and [CI](https://github.com/Hendrizzzz/Ghostify/blob/e2f8c59d1a7cdef2d0f633241a181e2ec22e5928/.github/workflows/ci.yml) distinguish regression, packaging, and manual verification evidence. | Label synthetic and live evidence separately. Record each supported layout, UI locale, browser build, and latest authorized smoke result. | Start with desktop Chromium and a short manual checklist. Defer a multi-browser matrix and scheduled live checks. |

Ghostify publishes an MIT license. No license file was found in the reviewed nlp-data tree. This proposal reuses design ideas. Confirm source reuse permission and attribution before copying any code.

## Recommended architecture and stack

Use **TypeScript with standard DOM APIs** for the extraction and result modules, **Node.js** for a small local command-line runner, and **Playwright with headed Chromium** for the browser harness and local rendered fixture tests. The browser-side modules should depend on DOM types and data interfaces, with no Playwright, Node, or extension APIs. The runner validates the target, drives an approved browser interaction, and consumes the same extractor the eventual extension can package. This avoids re-implementing a Python extractor in JavaScript at integration time. [Playwright fixtures](https://playwright.dev/docs/test-fixtures) · [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)

| Approach | Assessment |
| --- | --- |
| Extend the team's Python Playwright collector | Quickest reuse for research runs. Would still require carrying a separate runtime or rewriting integration logic for Manifest V3. |
| Share a browser-compatible core with a local runner | Recommended. Test the same rules against synthetic DOM and the approved live post, with a small future browser bridge. |
| Build and test inside the extension first | Useful for testing extension permissions and messaging. Adds packaging and interface dependencies before the collector contract is proven. |

Future Manifest V3 integration can invoke a bundled isolated-world content script after an explicit user action and pass its validated result to the extension coordinator. Evaluate `activeTab` with `scripting` for a user-invoked run on an active post. A pasted URL may require a separate approved navigation and permission flow. The kit and permission details remain open. [Chrome scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting)

## Extraction, recovery, and maintenance rules

1. **Validate the target before navigation.** Allow only approved HTTPS Facebook permalink hosts and shapes, without credentials or arbitrary embedded URLs. Confirm the final origin, post identity, and supported surface before extraction. A fixture uses a separate local test path. Do not treat a feed behind an overlay as the target post.
2. **Recognize the thread using multiple signals.** Scope to the confirmed post. Start with meaningful roles, thread relationships, and a bounded comment-body region. Keep locale-sensitive labels and optional permalink evidence in the Facebook adapter. Use a second strategy only when it independently identifies the thread, comment boundaries, body, and depth. Classes and wrapper depth are weak clues. If evidence conflicts, skip the affected candidate or report an unrecognized layout. Broad text guesses can quietly introduce captions and replies.
3. **Handle visible updates within bounds.** The fixture exercises delayed rendering and incremental batches. Live interaction may use ordinary, visible comment controls only within the approved test scope. Cap the duration, number of interactions, and result size. On an authorization prompt, challenge, or restricted view, stop and report the observed state. No private endpoints, session exports, or interception. A stable batch without end-of-scope evidence remains partial or unknown.
4. **Preserve comment text.** Read the rendered original-language body when identifiable. Keep casing, punctuation, emoji, and meaningful line breaks. Keep model normalization downstream. Exclude interface labels, author controls, translated duplicates, and media alt descriptions. If the body is visibly truncated or ambiguous, omit it and report a limitation. Do not silently shorten valid text to meet a payload budget.
5. **Deduplicate observations, not people's wording.** Prefer a reliable comment identifier scoped to the post. Keep the identity internal to the run. Without a source identifier, suppress only a repeat observation of the same identifiable record, such as the same rendered node. Count unresolved identity ambiguity and retain distinct identical-text records. Preserve first-seen order and return batch-scoped references only. If a source ID unexpectedly points to conflicting records, report the conflict and avoid silently discarding content.
6. **Expose drift.** Record adapter version, recognized strategy, and reason counts without logging comment text, profile information, or HTML. When a supported layout changes, reproduce it with an approved synthetic variation, adjust the smallest affected adapter rule, and rerun existing tests. Maintainability comes from isolating changes and detecting bad output early. There is no promise of compatibility with future Facebook markup.

## JSON handoff proposal

The shape below refines the collection request and batch in the [shared contracts](../../contracts/README.md). Field names, version policy, and budgets are proposed pending review.

| Field | Semantics |
| --- | --- |
| `schemaVersion` | Proposed initial value `1`. Consumers reject unsupported versions explicitly. |
| `postRef` | Sanitized post reference. Null for invalid or unconfirmed targets. |
| `status` | `complete` for verified end of eligible scope or verified empty, `partial` for usable results with coverage limits or unresolved completeness, `failed` when usable extraction could not be established. |
| `comments[]` | Objects with `commentRef` (unique within the batch) and `text`. No author or profile fields. |
| `coverage` | `collected` equals the comment array length. `reportedEligibleTotal` is a nonnegative integer only if scope is demonstrably comparable, otherwise null. `duplicatesSuppressed` and `skippedCandidates` are observed counts, not estimates of missing comments. |
| `issues[]` | Stable `code` and user-safe `message`, with optional observed count. Propose codes for invalid/unsupported target, access denied, unrecognized layout, timeout, collection cap, unknown coverage, ambiguous record, truncated text, or browser failure. |

A failed result has an empty comment array and at least one issue. A verified empty result is complete with zero comments. A partial result may contain zero comments when the supported thread is recognized but its usable contents could not be established within the budget. An unrecognized thread is a failure. Unknown totals remain null. Keep credentials, raw DOM, private provider messages, and personal metadata outside the payload. See [security](../../docs/security.md).

## Open approvals

- Approve the first desktop permalink shape, browser UI locale, and permitted live post.
- Confirm which visible interaction is allowed, including whether the live check may load more comments or should collect only comments the operator has already loaded.
- Approve time, interaction, and payload caps. Suggested starting limits for the local test are 15 seconds of observation after the thread is recognized, up to 5 incremental actions once authorized, and up to 100 exported comments. Navigation needs its own timeout.
- Approve the TypeScript and Playwright stack, JSON semantics, and what evidence may be retained from a live test. Decide the eventual pasted-URL permission and navigation flow separately.
