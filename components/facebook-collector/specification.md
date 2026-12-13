# Browser-based Facebook collector

**Status:** The standalone fixture and browser paths are implemented. Each live validation run requires authorized scope. Production deployment and changes to the NLP engine or Chrome interface require separate approval.

## Scope

Accept one Facebook post URL and produce a versioned JSON result from rendered comments. Eventual scope includes regular, photo, video, and Reel posts, optional replies, and larger batches. Each layout needs independent evidence before it is declared supported. The first live case remains a specifically approved test post with seeded comments. [Meta's automated collection policy](https://about.fb.com/news/2021/04/how-we-combat-scraping/)

The offline proof uses synthetic regular and photo layouts with explicit identity and completion markers. A separate DOM reader shared by the browser path and rendered regression fixtures recognizes candidate shapes for regular, photo, video, and Reel comments. The opt-in linked panel mode adds scoped group threads and share resolution. See [retrieval evaluation](retrieval-evaluation.md) for observed layouts and remaining gaps. Feed-wide collection, mobile layouts, media-only text inference, and cross-post deduplication remain out of scope.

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

The [approved Manifest V3 test harness](../chrome-extension/README.md#collector-test-harness) uses the same DOM reader and batch contract in the active tab. [ADR 0003](../../docs/decisions/0003-authorized-collector-harness.md) records the comparison with authenticated Playwright and the separate synthetic and live acceptance checks.

## Extraction, recovery, and maintenance rules

1. **Validate the target before navigation.** Allow only approved HTTPS Facebook permalink hosts and shapes, without credentials or arbitrary embedded URLs. Confirm the final origin, post identity, and supported surface before extraction. A fixture uses a separate local test path. Do not treat a feed behind an overlay as the target post.
2. **Recognize the thread using multiple signals.** Scope to the confirmed post. Start with meaningful roles, thread relationships, and a bounded comment-body region. Keep locale-sensitive labels and optional permalink evidence in the Facebook adapter. Use a second strategy only when it independently identifies the thread, comment boundaries, body, and depth. Classes and wrapper depth are weak clues. If evidence conflicts, skip the affected candidate or report an unrecognized layout. Broad text guesses can quietly introduce captions and replies.
3. **Handle visible updates within bounds.** Fixture runs exercise delayed rendering and incremental batches. Live interaction may use ordinary, visible comment controls only within the approved test scope. Observation time, action count, and batch size are per-run budgets, not product ceilings. Stop on explicit end-of-scope evidence, a budget, an error, or lack of a recognized loading action. Report the reason. A stable visible batch is insufficient evidence of complete coverage. Replies may require extra interactions. An unexhausted reply branch makes a reply-inclusive run partial even if top-level collection is complete.
4. **Preserve comment text.** Read the rendered original-language body when identifiable. Keep casing, punctuation, emoji, and meaningful line breaks. Keep model normalization downstream. Exclude interface labels, author controls, translated duplicates, and media alt descriptions. If the body is visibly truncated or ambiguous, omit it and report a limitation. Do not silently shorten valid text to meet a payload budget.
5. **Deduplicate observations of the same record.** Prefer a reliable comment identifier scoped to the post and keep it internal to the run. Preserve first-seen order and retain identical text from distinct identities. The offline adapters require explicit synthetic record identities. A future adapter without source identifiers needs a reliable identity strategy before it can emit those records. Conflicting observations are reported as partial. Discard the batch if access is denied or there is evidence that the browser left the target post.
6. **Expose drift.** Record adapter version, recognized strategy, and reason counts without logging comment text, profile information, or HTML. When a supported layout changes, reproduce it with an approved synthetic variation, adjust the smallest affected adapter rule, and rerun existing tests. Maintainability comes from isolating changes and detecting bad output early. There is no promise of compatibility with future Facebook markup.

## JSON handoff proposal

The shape below refines the collection request and batch in the [shared contracts](../../contracts/README.md). Field names, version policy, and budgets are proposed pending review.

| Field | Semantics |
| --- | --- |
| `schemaVersion` | Proposed initial value `1`. Consumers reject unsupported versions explicitly. |
| `postRef` | Sanitized post reference. Null for invalid or unconfirmed targets. |
| `surface`, `scope.includeReplies` | Requested post surface, or null if unknown, and requested reply mode. Recognizing a URL shape does not imply an extractor exists. |
| `status` | `complete` for verified end of eligible scope or verified empty, `partial` for usable results with coverage limits or unresolved completeness, `failed` when usable extraction could not be established. |
| `comments[]` | Objects with a batch-unique `commentRef`, exact `text`, `kind` of `top_level` or `reply`, and nullable `parentRef`. Parent references resolve within the batch when the parent is present. Null does not turn a reply into a top-level comment. |
| `coverage` | `collected` equals top-level plus reply counts and the array length. Track top-level and reply scope separately, including replies excluded by request. Report an eligible total only when demonstrably comparable. Offline diagnostics count duplicate renders and the highest observed number of skipped candidates per scope. Repeated polling does not inflate those counts. |
| `issues[]` | Stable `code` and user-safe `message`, with optional observed count. Propose codes for invalid/unsupported target, access denied, unrecognized layout, timeout, collection cap, unknown coverage, ambiguous record, truncated text, or browser failure. |

A failed result has an empty comment array and at least one issue. A verified empty result is complete with zero comments. A partial result may contain zero comments when the supported thread is recognized but its usable contents could not be established within the budget. An unrecognized thread is a failure. Unknown totals remain null. Keep credentials, raw DOM, private provider messages, and personal metadata outside the payload. See [security](../../docs/security.md).

## Implications for NLP and larger runs

The default analysis scope remains top-level comments. Reply collection is a separate option. It does not automatically add replies or parent text to the classifier input. NLP integration must decide which records to classify and how to interpret missing parent context. Keep collection and analysis denominators distinct.

Offline defaults are 15 seconds of observation, five load actions, and 100 output comments, all configurable independently. The standalone proof keeps one bounded batch in memory. Measure time, memory, and payload size on larger approved runs before choosing production budgets or adding paging. Browser navigation has a separate bound.

## Current browser behavior

- The original CLI mode requires a canonical permalink match. The [linked panel mode](README.md#test-share-links-and-group-threads) requires literal input approval before resolution. It reports the normalized destination as `postRef` and uses `regular` for group post routes. Surface denotes the URL family, independent of attached media. Both use version 1 JSON. Reopen a dedicated profile after signing in with the [login command](README.md#run-on-an-authorized-post). The runner checks the active post before reading and returning records. Detected access restrictions and off-target navigation discard the batch. Renew expired sessions separately.
- The DOM reader matches a visible English comment or reply label with a visible comment permalink for the same post. It accepts one unambiguous text body and resolves a reply to its observed parent when the available evidence agrees. The output remains the shared version 1 batch.
- The standalone runner polls for rendered changes and activates scoped controls within observation, action and record budgets. Playwright drives the initial opener. The optional [panel session](src/facebook/panel.ts) uses browser APIs for subsequent comment and reply expansion and pane scrolling. It verifies thread evidence again before acting. Unsupported controls are ignored. The original provider behavior remains available without the flag.
- The collection coordinator consumes incrementally normalized observations from the [provider interface](src/provider.ts). It owns deduplication, limits, progress, cancellation, and result finalization. The Playwright provider owns page validation, DOM reads, and scoped UI actions. The coordinator rejects a batch whose canonical thread reference differs from the requested target. An access failure discards the batch. A structured source would need separate approval and a provider that validates its own response shape and coverage evidence.
- The standalone runner can report sanitized progress and accept cancellation. It returns verified partial data when appropriate, and discards the batch on access or target violations. These changes do not establish Chrome extension permissions or require Playwright in the intended extension runtime.
- The current DOM reader cannot verify eligible totals, full coverage, or a genuinely empty thread from live page markup. Recognized results report partial coverage. If no thread can be verified, the run fails with a diagnostic. Locale, account access, post layouts, and deeper reply chains still need live evidence.
- The [live CLI debug mode](README.md#diagnose-a-live-run) logs sanitized stages and stop reasons separately from the JSON result, then leaves the window open for operator inspection. Login, rate limits, confirmed restrictions, and ambiguous password prompts have distinct codes. Confirmed and ambiguous gates stop collection and discard observations in both modes.

## Open live decisions

Confirm the first live Page, permitted permalink, locale, operator interaction, and what evidence may be retained. Decide the extension's pasted-URL permission and navigation flow separately. The offline runner only serves synthetic HTML locally and never makes a Facebook request.
