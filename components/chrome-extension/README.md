# Chrome extension

Owns the browser experience for starting post analysis and reviewing actionable suggestion classifications and summary statistics. Show collection coverage and analysis availability alongside results.

- **Input:** a supported post reference from a user action and an analysis response.
- **Output:** the analysis request and an understandable results or error view.

Use synthetic fixtures from the [shared contracts](../../contracts/README.md) to develop and test independently of live collection and model training. Model artifacts are kept outside public Git and bundled into the gitignored extension output at build time. The extension must keep service credentials out of its package.

Review the [interface specification](../../docs/interface.md) and [approved phase plan](../../docs/roadmap.md). The [product specification](../../docs/requirements.md#approved-extension-scope-and-proposed-research-behavior) defines MVP scope.

## Native collector app

The standalone popup harness below stays available. End users need **zero terminal commands, Python installation, or local servers** once the built `dist-app` package is loaded in Chrome: classification runs entirely inside the browser via the bundled `EXP-10` model ([ADR 0002](../../docs/decisions/0002-runtime-placement.md), [ADR 0008](../../docs/decisions/0008-final-nlp-model-selection.md)).

### Build and bundle the in-browser model (developers)

Build the application from `components/chrome-extension` with Node 24+.

1. *(Optional, if not already exported)* From the repository root, export the verified external frozen `EXP-10` checkpoint to an external JSON file outside public Git:

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp export-browser `
  --checkpoint-dir "C:\path\to\external\checkpoints\exp-10" `
  --output "C:\path\to\external\exp-10-browser.json" `
  --expected-sha256 3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378
```

2. From `components/chrome-extension`, point `CIVICLENS_BROWSER_MODEL_PATH` to the exported JSON artifact and build `dist-app`:

```powershell
$env:CIVICLENS_BROWSER_MODEL_PATH = "C:\path\to\external\exp-10-browser.json"
npm ci
npm run typecheck
npm run build:app
```

`npm run build:app` requires a readable file outside the checkout. The build verifies the SHA-256 of the exported JSON bytes against the digest pinned in [build-app.mjs](build-app.mjs). Reformatting the JSON changes that digest. If verification fails, check the export and the configured path before rebuilding.

The build assembles the extension and the verified bytes in a temporary directory before replacing `dist-app`. Missing inputs, a digest mismatch or a bundling error leave the existing package in place. Only the production package includes `exp10-model.json`. Keep that package and the external export out of Git.

### Install and use in Chrome (zero terminal required for end users)

1. In Chrome 120+ open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select **dist-app**. The separate **dist** directory is the snapshot harness. After rebuilding, use **Reload** on the correct card.
2. Open CivicLens from the toolbar in the Chrome profile where you normally access the authorized source. Paste an HTTPS Facebook post permalink or a standard `www.facebook.com/share/p/`, `/share/r/`, or `/share/v/` link. The app also accepts the bare `facebook.com` host and strips a single `mibextid` decoration. Approve a share only when authorization includes the Facebook-assigned underlying post.
3. *(Optional)* Expand **Advanced options** (collapsed by default with sensible **Defaults**) to customize collection limits in plain English: **Include replies to comments** (off by default — enable only when authorized), **Maximum wait time** (10–300 seconds, default 90), **Maximum comments to read** (1–2,000, default 1,000), and **Comment loading depth** (0–500, default 200), with inline validation and **Reset to defaults**. The app seeks an initial thread for up to 20 seconds after startup or opening and stops on completion, stall, cancellation, failure, or budget ceiling.
4. Click **Analyze** to start collection and grant Chrome Facebook site access if prompted. CivicLens uses the current browser session. It reuses a matching active post when Chrome can restrict navigation to the exact URL. Otherwise it opens a temporary inactive tab visible in Chrome’s tab strip. Cancel before navigating away, since Chrome may block navigation during collection. If Facebook requires authentication, sign in through Facebook separately before retrying.
5. Watch collected counts and elapsed time, cancel if needed, or reopen the side panel for the same run. Once collection finishes, review the **Overview** tab and click **Run analysis** (optionally toggling **Include replies in analysis** when replies were collected; unchecked by default).
6. Review the **Overview** summary card (actionable suggestions count and percentage, analyzed vs. other counts, proportional breakdown bar, and quick jump to actionable suggestions), or switch to **Comments** to search text or references (e.g., `c12`), filter by classification label (**All labels**, **Actionable**, **Other**, **Unanalyzed**) or comment type (**All**, **Top-level**, **Replies**), inspect confidence percentages, expand long comments, and follow reply-to-parent links across large batches. Use **Change post** (with session-clear confirmation) or **Clear results** to analyze another post. Results stay in trusted extension session storage until cleared, revoked, or the browser session ends, and no comment data leaves the device.

In **Comments**, use **Show next** to reveal the next group of records in a large batch.

### Local classification

Built-in **pure in-browser inference** (`app/browser-analysis.ts`, `BrowserAnalysisProvider`) is the default v1 runtime for frozen `EXP-10` ([ADR 0002](../../docs/decisions/0002-runtime-placement.md), [ADR 0008](../../docs/decisions/0008-final-nlp-model-selection.md)):

- Loads the bundled `dist-app/exp10-model.json` artifact lazily via `chrome.runtime.getURL('exp10-model.json')` and runs Stage 1/2 normalization, placeholder-safe Word `(1, 2)` and `char_wb (3, 5)` TF-IDF scoring, Platt sigmoid calibration, and threshold `t = 0.335` (`confidenceCalibrated: true`) with exact numerical parity to Python `EXP-10`.
- Validates every request and result against the shared v1 `AnalysisProvider` / `AnalysisRequest` / `AnalysisResult` contract (`app/analysis-contract.ts`). If `exp10-model.json` is missing or unreadable, analysis fails closed as `unavailable` and never fabricates predictions.
- `includeRepliesInAnalysis` defaults to `false`, and topic modeling remains explicitly `unavailable`. To keep the experience approachable for non-technical users, **Synthetic demonstration mode**, **Local analysis service settings**, internal developer toggles, and the **Topics** tab are not shown in the default UI, while plain-English **Advanced options** stays collapsed by default.

**Optional modular FastAPI/Uvicorn backend:** The Stage 5 loopback-only (`127.0.0.1`) Python FastAPI service ([NLP engine service instructions](../nlp-engine/README.md#4-local-loopback-only-fastapiuvicorn-inference-service-stage-5-adr-0002)) and `HttpAnalysisProvider` (`app/http-analysis.ts`) remain preserved in the codebase behind the same v1 `AnalysisProvider` contract for optional local Python execution, parity auditing, or future hosted deployments. If running that optional service locally with `--allowed-origin "chrome-extension://<extension-id>"`, copy the unpacked **CivicLens** extension ID from the `dist-app` card in `chrome://extensions`.

### Optional full-page analysis view

From any completed result in the side panel, click **Open in full view** to open `index.html?view=full` in a regular Chrome tab.

- Shares the exact active session via trusted `chrome.storage.session` (never placing comment text or post payloads in the URL) and never repeats Facebook collection.
- Carries forward the active tab (**Overview** or **Comments**), search query, and filters into a wider workspace (wide **Overview** layout and sticky filter rail in **Comments**).
- Pins the opened run ID so clearing or replacing the session shows an explicit **Session unavailable** or **A newer session is active** notice rather than silently swapping posts.

### Diagnostics and safety

- Shares alone request optional `webRequest` permission. The worker checks one credential-free redirect without following it, then starts a separate guarded navigation to the verified permalink. If verification fails, supply the direct permalink. Resolution is bounded to ten seconds and included in elapsed time.
- The worker temporarily restricts main-frame navigation on the collection tab to the approved permalink and, for a reused tab, its verified starting URL. It never closes a reused tab. Redirects, including benign alternate routes, can fail closed. The reader checks the navigation response, DOM access signals and thread identity. For numeric album photo links (`set=a.…`), the reader can perform a single non-navigating focus/hover check on the sidebar timestamp to verify a matching same-owner post permalink before accepting comments. A changed target, access gate or unverifiable batch invalidates records.
- The `alarms` permission provides a deadline if Chrome freezes a tab or suspends the worker, and reopening the side panel reconciles active runs against the tab and document state. Navigation allows 15 seconds and the content run has a separate observation budget with a five-second handoff allowance. An interrupted document cannot resume; retry the run after a timeout. Never retry through a restriction.
- A recognized thread returns partial coverage. A stall or an action cap cannot establish a complete or empty thread. The payload guard rejects results above two million serialized UTF-16 code units rather than clipping comment bodies.
- First observation is the time from worker start of the run to receipt of the first positive count. Elapsed time ends at finalization. Permissions, manual input and cleanup are outside that interval. See the [native evaluation](native-evaluation.md) for evidence and limitations.

### Offline application checks

From `components/chrome-extension` with dependencies installed, use the following commands. These checks require no external model.

```powershell
npm run test:build
npx playwright install chromium
npm run test:app
npm test
```

- `npm run test:build` checks packaging in disposable projects with synthetic inputs, including failure recovery and separation of the two output directories.
- `npm run test:app` runs `npm run build:test-app` and then the native tests. The test build ignores `CIVICLENS_BROWSER_MODEL_PATH`, writes only to `dist-test-app` after staging, and enables synthetic model routing. The browser tests copy this model-free package into disposable Chromium profiles. Run `npm run build:test-app` first when launching an individual browser test directly. Never install or distribute the test package.
- `npm test` independently builds and tests the legacy harness. Exercise toolbar behavior and the optional permission prompt separately in installed Chrome.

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
