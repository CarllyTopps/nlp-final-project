# Chrome extension

Owns the browser experience for starting post analysis and reviewing classifications, discovered topics, and statistics. Show collection coverage and analysis availability alongside results.

- **Input:** a supported post reference from a user action and an analysis response.
- **Output:** the analysis request and an understandable results or error view.

Use synthetic responses from the [shared contracts](../../contracts/README.md) to work independently of collection and model training. The combination of browser permissions, transport, and deployment depends on the approved runtime design. The extension must keep service credentials out of its package.

Review the [interface specification](../../docs/interface.md) and [approved phase plan](../../docs/roadmap.md). The [product specification](../../docs/requirements.md#approved-extension-scope-and-proposed-research-behavior) defines MVP scope.

## Native collector app

The standalone popup harness below stays available. Build the new application from this directory with Node 24+.

```powershell
npm ci
npm run typecheck
npm run build:app
```

1. In Chrome 120+ open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select **dist-app**. The separate **dist** directory is the snapshot harness. After rebuilding use Reload on the correct card.
2. Open CivicLens from the toolbar in the Chrome profile where you normally access the authorized source. Paste an HTTPS Facebook post permalink or a standard www.facebook.com/share/p/, /share/r/, or /share/v/ link. The app also accepts the bare facebook.com host and strips a single mibextid decoration. Approve a share only when authorization includes the Facebook-assigned underlying post.
3. Choose **Include replies** only when authorized. Leave **Advanced settings** closed for automatic background collection. The app seeks an initial thread for up to 20 seconds after startup or opening. Once recognized it follows verified controls until a stall, cancellation, failure or safety ceiling (300 seconds, 500 actions or 2,000 records). These are development ceilings, independent of any displayed total. Select custom limits to override these budgets downward or use zero actions for observation only.
4. Click **Analyze** to confirm permission to collect from this URL and its destination, including automatic loading. Grant Chrome access if prompted. The new tab uses this profile's existing browser session and stays inactive by default. Only select foreground troubleshooting explicitly. If Facebook requires authentication, sign in through Facebook separately before retrying.
5. Watch counts and elapsed time, cancel if needed, or reopen the panel for the same run. Once finished, review the **Overview** dashboard (status, coverage caveats, collection counts, local NLP analysis status and model metadata, and collapsible **Collection details**), switch to **Comments** to search text or references, filter by top-level or replies or classification label, expand long comments, and follow reply-to-parent links across large batches, or open **Topics** for topic-modeling availability status. Use **Change post** (with session-clear confirmation) or **Clear results** to analyze another post. Results stay in trusted extension session storage until cleared, revoked or the session ends. Live Facebook runs never receive simulated demo labels or topics; when no local service is configured or reachable, analysis remains honestly unavailable or failed.

In **Comments**, use **Show next** to reveal the next group of records in a large batch.

### Local classification

Connect collected batches to the frozen `EXP-10` model ([ADR 0002](../../docs/decisions/0002-runtime-placement.md), [ADR 0008](../../docs/decisions/0008-final-nlp-model-selection.md)) through the local `127.0.0.1` FastAPI service without modifying the v1 `AnalysisProvider` contract:

1. In `chrome://extensions`, copy the unpacked **CivicLens** extension ID from the `dist-app` card.
2. Start the local inference service from the repository root with `--allowed-origin "chrome-extension://<extension-id>"` and a fresh random session token (`CIVICLENS_API_TOKEN`, 16+ ASCII characters) following the [NLP engine service instructions](../nlp-engine/README.md#4-local-loopback-only-fastapiuvicorn-inference-service-stage-5-adr-0002). Stop the service with `Ctrl+C` when finished.
3. In the extension panel, open **Local analysis service** (`127.0.0.1` only), enter the port (default `8765`) and session token, and click **Save**. Grant the optional `http://127.0.0.1/*` host permission when prompted. Changing the port requires re-entering the token; **Forget** clears the token from trusted `chrome.storage.session`.
4. Use **Check service** to verify `/health` and `/metadata` readiness (no token sent), then run live classification on a completed/partial batch. Large batches (up to the collector's 2,000-comment ceiling) are automatically chunked within the service's `maxComments` and `maxBodyBytes` bounds, validated against `validateAnalysisResult()` and frozen `EXP-10` metadata (`t = 0.335`, `confidenceCalibrated: true`), and displayed with `P(actionable)` confidence badges. `includeRepliesInAnalysis` defaults to `false`, and topic modeling remains explicitly `unavailable`.

### Synthetic demonstration mode (Phase 4)

From the idle side panel, expand **Synthetic demonstration mode** to preview the full analysis interface (**Overview** statistics and proportional charts, **Comments** classification badges and filters, and **Topics** groups with keywords, supporting comments, and unassigned suggestions) using predetermined synthetic Filipino, English, and Taglish fixtures.

- Six synthetic scenarios exercise full analysis (with partial collection and an optional reply-analysis scope toggle), zero actionable suggestions, insufficient suggestions for topic modeling, topic modeling failure (preserving classifications), classification failure (with retry and zero fabricated counts), and NLP unavailable.
- A persistent **Synthetic demo** banner remains visible across all tabs. The mock provider only labels the in-memory batch registered for the selected fixture. Demo sessions stay in memory and do not overwrite live `chrome.storage.session` runs.

### Optional full-page analysis view (Phase 5)

From any completed result in the side panel (live collection or synthetic demo), click **Open in full view** to open `index.html?view=full` in a regular Chrome tab.

- Shares the exact active session via trusted `chrome.storage.session` (never placing comment text or post payloads in the URL) and never repeats Facebook collection.
- Carries forward the active tab, search query, and filters into a wide split-pane workspace (two-column **Overview**, sticky filter rail in **Comments**, and split topic list + supporting comments in **Topics**).
- Pins the opened run ID so clearing or replacing the session shows an explicit **Session unavailable** or **A newer session is active** notice rather than silently swapping posts.

### Diagnostics and safety

- Shares alone request optional `webRequest` permission. The worker checks one credential-free redirect without following it, then starts a separate guarded navigation to the verified permalink. If verification fails, supply the direct permalink. Resolution is bounded to ten seconds and included in elapsed time.
- The approved tab opens at a canonical www.facebook.com permalink. The worker uses a temporary pair of declarative network rules for that tab's main document. Redirects, including benign alternate routes, can fail closed. The reader checks the navigation response, DOM access signals and thread identity. For numeric album photo links (`set=a.…`), the reader can perform a single non-navigating focus/hover check on the sidebar timestamp to verify a matching same-owner post permalink before accepting comments. A changed target, access gate or unverifiable batch invalidates records.
- The `alarms` permission provides a deadline if Chrome freezes a tab or suspends the worker, and reopening the side panel reconciles active runs against the tab and document state. Navigation allows 15 seconds and the content run has a separate observation budget with a five-second handoff allowance. An interrupted document cannot resume. Retry in foreground after a timeout. Never retry through a restriction.
- A recognized thread returns partial coverage. A stall or an action cap cannot establish a complete or empty thread. The payload guard rejects results above two million serialized UTF-16 code units rather than clipping comment bodies. Reduce the record limit on storage errors.
- First observation is the time from worker start of the run to receipt of the first positive count. Elapsed time ends at finalization. Permissions, manual input and cleanup are outside that interval. See the [native evaluation](native-evaluation.md) for evidence and limitations.

### Offline application checks

```powershell
npx playwright install chromium
npm run test:app
npm test
```

The native test drives the bundled panel page as an extension tab in disposable Chromium, declares the intercepted origin on the temporary test copy, and serves local fixtures offline. It never clicks controls in the target. The final command independently builds and tests the legacy harness. Exercise toolbar behavior and the optional permission prompt separately in installed Chrome.

## Collector test harness

The unpacked Manifest V3 harness implements the approved [ADR 0003](../../docs/decisions/0003-authorized-collector-harness.md). It runs one snapshot of the operator's active Facebook post using the reusable TypeScript collector. The toolbar popup displays counts, coverage, and sanitized issue codes. The local batch uses the collector's version 1 contract and stays in memory. The popup does not display comment text or post identifiers.

### Build and install

Use Node.js 24 or later and Chrome 120 or later. The shared DOM reader uses `URL.canParse()`. [Browser compatibility data](https://chromium.googlesource.com/external/github.com/mdn/browser-compat-data/+/refs/tags/v5.6.9/api/URL.json)

From `components/chrome-extension`:

```powershell
npm ci
npm run build
```

In Chrome, open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked**. Choose the generated `components/chrome-extension/dist` folder. Pin **CivicLens Collector Harness** from the Extensions menu if the icon is hidden. After rebuilding, use **Reload** on the extension card. [Load an unpacked extension](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

### Test with synthetic content

```powershell
npx playwright install chromium
npm run typecheck
npm test
```

The test builds the harness and loads a temporary copy into Playwright's bundled Chromium with a disposable profile. It fulfills fixture URLs locally and blocks external requests. The temporary manifest supplies fixture access because the test drives the popup without Chrome's toolbar gesture. The installable `dist` build requests only `activeTab` and `scripting`. [Playwright extension testing](https://playwright.dev/docs/chrome-extensions) · [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)

### Test an authorized Facebook post

1. Confirm automated collection permission for the test post, allowed actions, and test evidence. Use a dedicated Chrome test profile and sign into Facebook normally. Start with a desktop photo post containing seeded test comments. [Repository security guidance](../../docs/security.md)
2. Open the approved post's direct permalink in the active tab. Manually reveal the comments and, if approved, any replies you want to include.
3. Click the toolbar icon, confirm collection approval, and choose **Collect visible comments**. Select **Include visible replies** before collecting if they are in scope.
4. Compare the total and top-level and reply counts with the visible seeded comments. Expand **Diagnostics** for the contract version, skipped and duplicate counts, access signal, and issue codes. Record only approved test metadata and counts.

This is one snapshot, with up to 100 output records. Unknown eligible totals and partial coverage are expected. The DOM check can report recognized visible access notices. It has no main-document HTTP status, unlike the standalone runner. The signed-in live smoke and the installed Chrome toolbar grant still need to be verified on an approved post.

### Troubleshooting

| Result | What to check |
| --- | --- |
| `tab_access_unavailable` | Open the popup from the toolbar while the Facebook tab is active. Check whether Chrome or your administrator restricts extension access. |
| `invalid_target` or `post_mismatch` | Open a direct supported permalink and reopen the popup after navigation or a tab change. |
| `login_required`, `access_denied`, or `rate_limited` | Collection stopped at the detected gate. Check sign-in through Facebook's ordinary interface and verify access and authorization before another run. |
| `possible_false_positive` | Collection stopped on an ambiguous credential prompt. Inspect the page manually. |
| `unrecognized_layout` | The loaded page offered insufficient evidence of a supported thread. Check whether approved comments are rendered and note the layout and locale for a synthetic fixture. |

The [standalone collector](../facebook-collector/README.md) remains available for fixture regression testing and headed debug runs.
