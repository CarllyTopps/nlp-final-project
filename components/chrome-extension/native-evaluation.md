# Native collector evaluation

Phase 1 uses the application under [app](app/manifest.json), separate from the snapshot harness. No NLP model or simulated predictions were used. Times are individual observations in milliseconds, with no estimate of variance.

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

Separate native regressions cover reply links, a gate after initial records, rate limiting, tab identity, cancellation after reloading the panel, redirect rejection, clearing results and contract errors. These checks do not establish Facebook layout support or production permission behavior.

## Authorized native trials

The [earlier study](../../experiments/facebook-structured-retrieval.md) identifies the same approved targets by descriptive labels. Trials ran sequentially in the existing dedicated Chromium test profile. Playwright launched headed Chromium and operated the bundled input form in a tab. A temporary test manifest declared the same www.facebook.com host at install time. The extension created the target tab and performed all comment interactions through its worker and isolated reader. The driver read aggregate progress only, then cleared each session result. This does not test the actual toolbar, optional permission dialog or an ordinary personal Chrome installation.

Use 45 seconds of observation, 15 actions, 100 records and replies enabled in both hosts. The historical standalone timer includes Chromium startup and teardown. Native times start at worker acceptance in a running browser and end before tab cleanup. The runs were not simultaneous or randomized. These comparisons establish observed behavior on specific URLs, with no claim of a general speedup.

| Source | Host | First count (ms) | Finish (ms) | Top-level | Replies | Actions |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Pictured Reel | Standalone baseline | 8660 | 21230 | 5 | 0 | 5 |
| Pictured Reel | Native foreground | 6344 | 16172 | 5 | 0 | 5 |
| Pictured Reel | Native inactive | 6161 | 16019 | 5 | 0 | 5 |
| Watch with saved reference | Standalone baseline | 8080 | 21250 | 8 | 1 | 5 |
| Watch with saved reference | Native foreground | 9495 | 21020 | 8 | 1 | 6 |
| Watch with saved reference | Native inactive | 5269 | 16740 | 8 | 1 | 6 |

All four final native trials stalled with a displayed count gap and **partial** coverage. The Reel reader automatically opened comments, requested original text, scrolled and loaded more. It excluded three media candidates in each run. Watch expanded a reply and retained its parent reference in each run. Matching counts do not establish identical text, original-language fidelity or complete recall. No seeded answer key was available.

During development the initial Reel run stopped at 3,190 ms with zero actions. A zero-action navigation diagnostic showed another loading notification on the Reel. The worker now rechecks the original document rather than treating loading alone as proof of replacement. A regression also exposed an unload that could retain a cancelled batch. A real unload now invalidates the batch while a verified same-document update can continue.

## Remaining checks

Test the installable package with its normal toolbar and optional host grant. Confirm worker suspension and tab discard recovery, larger runs, other locales and direct regular, photo and group posts. Implement and test scoped share resolution before signing off the final MVP. The [controlled live check](../facebook-collector/proof-of-concept-plan.md#acceptance-matrix) remains open. Keep foreground as the initial default until inactive operation has broader evidence.
