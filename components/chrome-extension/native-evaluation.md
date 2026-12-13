# Native collector evaluation

Phases 1 and 2 use the application under [app](app/manifest.json), separate from the snapshot harness. No NLP model or simulated predictions were used. Times are individual observations in milliseconds, with no estimate of variance.

## Offline comparison

Use [application tests](README.md#offline-application-checks) with Chromium 160.0.8195.19. The tests open the extension UI as a tab and serve the [closed Reel](../facebook-collector/tests/fixtures/reel-on-demand.html) and [numbered loader](../facebook-collector/tests/fixtures/numbered-reel.html) on local intercepted URLs. The test does not open or load comments itself.

| Synthetic fixture | Host | First nonempty count | Finish | Records |
| --- | --- | ---: | ---: | ---: |
| Closed Reel | Standalone | 710 | 2867 | 2 |
| Closed Reel | Native foreground | 559 | 3137 | 2 |
| Closed Reel | Native inactive | 443 | 3044 | 2 |
| Numbered loader | Standalone | 530 | 2642 | 6 |
| Numbered loader | Native inactive | 237 | 2335 | 6 |

Use the standalone [collectFixture function](../facebook-collector/src/runner.ts) with rendered-actions, linked panel enabled, replies off, 6,000 ms, 100 records and two actions for the closed Reel or one for the numbered loader. Time from invocation through return, including browser startup and shutdown. Record the first positive collected count in the progress callback. Both hosts returned partial results at the action budget. Each suppressed one duplicate on the closed Reel and excluded three media records on the numbered case. The native worker times the run inside an already open browser. Polling and settle intervals differ between offline standalone and native operation.

Separate native regressions cover default inactive-tab automatic mode, scoped `/share/p/`, `/share/r/`, and `/share/v/` redirect verification and listener cleanup, album photo sidebar timestamp verification (including delayed hydration above 3 seconds, owner/post mismatches, and replaced panels), reply links, a gate after initial records, rate limiting, background collection while another browsing tab remains active, mid-run tab closure, worker reconcile after a missed deadline, preserving user-taken tabs navigated elsewhere, cancellation after reloading the panel, redirect rejection, clearing results, and contract errors. These checks do not establish Facebook layout support or production permission behavior.

## Authorized native trials

The [earlier study](../../experiments/facebook-structured-retrieval.md) identifies previously approved targets by descriptive labels; the album photo below is a separate operator-approved album photo URL. Trials ran sequentially in the existing dedicated Chromium test profile. Playwright launched headed Chromium and operated the bundled input form in a tab. A temporary test manifest declared the same www.facebook.com host (and `webRequest` for Phase 2 share checks) at install time. The extension created the target tab and performed all comment interactions through its worker and isolated reader. The driver read aggregate progress only, then cleared each session result. This does not test the actual toolbar, optional permission dialog or an ordinary personal Chrome installation.

### Phase 1 direct permalink baseline

Use 45 seconds of observation, 15 actions, 100 records and replies enabled in both hosts. The historical standalone timer includes Chromium startup and teardown. Native times start at worker acceptance in a running browser and end before tab cleanup. The runs were not simultaneous or randomized. These comparisons establish observed behavior on specific URLs, with no claim of a general speedup.

| Source | Host | First count (ms) | Finish (ms) | Top-level | Replies | Actions |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Pictured Reel | Standalone baseline | 8660 | 21230 | 5 | 0 | 5 |
| Pictured Reel | Native foreground | 6344 | 16172 | 5 | 0 | 5 |
| Pictured Reel | Native inactive | 6161 | 16019 | 5 | 0 | 5 |
| Watch with saved reference | Standalone baseline | 8080 | 21250 | 8 | 1 | 5 |
| Watch with saved reference | Native foreground | 9495 | 21020 | 8 | 1 | 6 |
| Watch with saved reference | Native inactive | 5269 | 16740 | 8 | 1 | 6 |

All four final Phase 1 native trials stalled with a displayed count gap and **partial** coverage. The Reel reader automatically opened comments, requested original text, scrolled and loaded more. It excluded three media candidates in each run. Watch expanded a reply and retained its parent reference in each run. Matching counts do not establish identical text, original-language fidelity or complete recall. No seeded answer key was available.

During Phase 1 development the initial Reel run stopped at 3,190 ms with zero actions. A zero-action navigation diagnostic showed another loading notification on the Reel. The worker now rechecks the original document rather than treating loading alone as proof of replacement. A regression also exposed an unload that could retain a cancelled batch. A real unload now invalidates the batch while a verified same-document update can continue.

### Phase 2 compatibility, share resolution, and background default

All Phase 2 trials ran in **inactive background tabs** (`foreground: false`). The active UI tab kept focus throughout every run (`focus: true`), and every temporary collection tab closed automatically at termination (`closed: true`). Every nonempty run returned **partial** coverage with unknown eligible totals.

| Source | Budget and scope | Share resolve (ms) | First count (ms) | Finish (ms) | Top-level | Replies (linked) | Skipped | Actions | Stop reason |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Text share (`/share/p/` → regular post) | 25s, 15 actions, 100 records, replies on | 297 | 5964 | 13117 | 7 | 0 (0) | 0 | 1 | `collection_stalled` |
| Group video share (`/share/v/` → group post) | 25s, 15 actions, 100 records, replies on | 187 | 5184 | 17235 | 11 | 2 (2) | 1 | 6 | `collection_stalled` |
| Album photo (`set=a.…`), replies enabled | 45s, 20 actions, 200 records, replies on | — | 3490 | 23017 | 5 | 27 (27) | 2 | 20 | `action_limit` |
| Album photo (`set=a.…`), larger top-level batch | 120s, 120 actions, 150 records, replies off | — | 3511 | 85220 | 150 | 0 (excluded) | 6 | 69 | `record_limit` |

- **Share resolution:** Both `/share/p/` and `/share/v/` resolved via a single credential-free `onBeforeRedirect` observation in under 300 ms before opening the canonical permalink under exact-target DNR rules.
- **Album photo verification:** The same approved album photo previously failed with `post_mismatch` because Facebook linked its sidebar comments to an underlying `/owner/posts/pfbid…` permalink while the page URL carried `fbid` and `set=a.…`. The reader now verifies a single photo viewer and matching sidebar heading owner, performs one non-navigating focus/hover pass (`verify_photo`) on the sidebar timestamp to reveal its post permalink, and accepts sidebar comments only when both permalinks match that exact same owner and post ID. Conflicting owners, conflicting post IDs, replaced panels, or unverified timestamps still fail closed with `post_mismatch` and zero retained comments.
- **Inactive-tab findings fixed during Phase 2:** Two issues surfaced during live album testing. First, timing the 3-second album-proof deadline from initial document load instead of first `post_mismatch` risked premature failure on slow renders; the timer now starts when proof is first needed (`proofSince`). Second, in an inactive tab inside an unfocused browser window, Chromium can defer native `focus` events on `element.focus()`, causing one live album run to fail with `post_mismatch` at 6,025 ms. Dispatching non-navigating `focusin`, `pointerover`, and `mouseover` events alongside `focus({ preventScroll: true })` resolved the failure and enabled an additional uncapped automatic-mode probe on the same album photo to climb past 210 top-level comments in 94 actions over 120 seconds without stalling.

### Independent normal-Chrome verification (Phase 2 sign-off)

The operator independently loaded the unpacked `dist-app` build in an ordinary Chrome profile (using the real toolbar icon, side panel, and interactive site permission flow) and ran default background collection against two posts:

| Source | Mode | Elapsed (s) | Top-level | Actions | Coverage & outcome |
| --- | --- | ---: | ---: | ---: | --- |
| Photo post | Background default | 303.68 | 405 | 171 / 500 | Partial — reached the 300-second observation deadline; some translated and collapsed comments remained unresolved |
| Regular text post | Background default | 14.46 | 7 | 1 / 500 | Partial — stopped after `collection_stalled` |

**Recorded performance limitation (deferred):** DOM-based background collection remains slow on high-volume threads with hundreds or thousands of comments (e.g., ~5 minutes for 405 top-level comments on a large photo post, where each pagination batch, scroll, original-text switch, and text expansion requires bounded DOM settling). This behavior is accepted as sufficient for the initial CivicLens prototype; further major collector throughput optimization is explicitly deferred until after the core application interface and NLP integration are built.

## Remaining checks

- Run authorized live trials for `/share/r/` Reel share links, direct standalone video permalinks, and non-English Facebook locales.
- Verify real OS/Chrome tab discard and live service-worker termination recovery beyond the synthetic `reconcile` and `tab_closed` regressions.
- Complete the [controlled seeded live accuracy check](../facebook-collector/proof-of-concept-plan.md#acceptance-matrix) to measure recall and exact text fidelity against a known answer key.
