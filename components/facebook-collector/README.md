# Facebook comment collector

Owns obtaining comments for a supported post, interpreting source responses, preparing text for handoff, and validating the collected batch.

- **Input:** a post reference and agreed collection scope.
- **Output:** comment references, usable text, and collection coverage or status, as described in the [contracts](../../contracts/README.md).

Test extraction and validation with synthetic source responses before any approved live integration. Model-specific text transformations belong to the NLP engine. The official API has been tested on the team-managed Page. Access to other Pages and the production collection method remain open. See [security guidelines](../../docs/security.md).

The standalone collector has offline fixtures and opt-in live modes. The experimental [linked panel mode](#test-share-links-and-group-threads) returned partial results on six approved URLs. See the [live comparison and source review](retrieval-evaluation.md), [technical specification](specification.md) and [acceptance matrix](proof-of-concept-plan.md).

The [native browser provider](src/browser-provider.ts) reuses this component's coordinator, access checks, DOM reader and panel operations in an existing document. Its host grants each interaction and manages the tab. See the [Chrome application](../chrome-extension/README.md#native-collector-app) for its distinct build, authorization and testing steps. The following commands use the standalone runner.

## Run the offline proof

From this component directory, using Node.js 24 or later:

```powershell
npm ci
npx playwright install chromium --only-shell
npm run typecheck
npm test
npm run --silent collect -- "https://www.facebook.com/testpage/posts/101" --fixture "tests/fixtures/regular.html" --include-replies
```

Use only synthetic local HTML for `--fixture`. The supplied URL is validated and fulfilled inside an offline Chromium context. It is never fetched from Facebook. The CLI writes one JSON result. A complete or partial result exits with code 0, and a failed result exits with code 1.

To exercise automatic opening and loading from the URL of a closed synthetic Reel:

```powershell
node src/cli.ts "https://www.facebook.com/reel/404" --fixture tests/fixtures/reel-on-demand.html --rendered-fixture --observation-ms 2500 --progress
```

The fixture starts with a count-labeled opener and creates the dialog on demand. The run should log `open_comments` and `load_comments`, collect two distinct comments across two observations, and report partial coverage. This verifies the local CLI workflow. See the [separate live Reel observations](retrieval-evaluation.md#accuracy-and-larger-batches) for results with linked panel mode.

Replies are excluded by default. Set `--include-replies` to collect them, with parent references where available. Use `--observation-ms`, `--max-actions`, and `--max-records` to change the offline defaults of 15000, 5, and 100. Set `--max-actions 0` to inspect only the initially rendered content. The fixture runner reports unknown reported totals as null.

## Run on an authorized post

From `components/facebook-collector`, install headed Chromium and open the collector's dedicated login window:

```powershell
npm ci
npx playwright install chromium
npm run --silent collect -- --login
```

Sign in through Facebook in the window, complete any normal verification, and close the window after sign-in finishes. The login command opens the browser for you and performs no collection. The browser keeps its profile under `$env:USERPROFILE\.civiclens\facebook-collector\chromium` on Windows, outside the checkout. Keep this directory local and out of Git, backups shared with others, and test artifacts. The collector neither exports browser state nor reads credentials. [Playwright persistent context](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context)

After confirming permission for automated collection and the comment-opening and loading actions on the exact post, run from this directory:

```powershell
$post = Read-Host 'Enter the authorized Facebook post URL'
node src/cli.ts "$post" --live --authorized-post "$post" --persistent-profile --observation-ms 45000 --progress
```

`--persistent-profile` reopens the dedicated profile. Omitting it starts a fresh session. `--authorized-post` records operator opt-in for the matching permalink. Stop on a login prompt, access check, rate limit, or off-target navigation. If the result is `login_required`, close any collector window, rerun `npm run --silent collect -- --login`, sign in normally, and retry the authorized post. Only one browser instance can use the profile at a time. [Playwright persistent context](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context)

The original mode above requires a direct permalink. It rejects group and share links and drops photo context parameters such as `set` and `idorvanity`. It accepts `permalink.php` and `story.php` with one numeric owner ID and a numeric or `pfbid` post ID. Use the mode below for group photos.

The collector tries to open a closed comment panel and load comments using visible English controls scoped to a matching post permalink. It never guesses when opener or load controls are ambiguous. Set `--include-replies` to collect and expand supported replies when they are in scope. Defaults are 15 seconds, five control clicks, and 100 output records. Change them with `--observation-ms`, `--max-actions`, and `--max-records`. Use `--max-actions 0` to inspect content without automatic clicks.

`--progress` writes sanitized collected counts and action names to stderr. To cancel, run `node src/cli.ts` directly as above and press **Ctrl+C** once. The collector stops scheduling actions and writes a `cancelled` result after any in-flight browser operation settles. A verified batch is returned as partial when available. In debug mode, close the inspection window to receive the JSON. Restriction or off-target evidence takes precedence and discards the batch.

The current reader relies on English desktop comment labels, visible same-post comment permalinks, and an identifiable rendered text body. It omits ambiguous or collapsed bodies. Successful observations produce partial results with unknown eligible totals. If the reader cannot identify a thread, including an apparent empty thread, it reports a failure. Keep the JSON local and handle it under the [data handling guidelines](../../docs/security.md).

### Test share links and group threads

Use this experimental mode only when the approved scope covers the URL, its underlying post and automatic comment loading. For a share, this means permission to follow its Facebook-assigned destination. If approval covers only a known permalink, supply that permalink directly. Sign in once as above if needed. From this component directory in PowerShell run

```powershell
$post = Read-Host 'Paste the approved Facebook URL'
node src/cli.ts "$post" --live --authorized-post "$post" --persistent-profile --linked-panel --progress --max-actions 5 --max-records 40 --observation-ms 18000
```

Leave the browser alone. Append `--include-replies` to expand eligible replies. They share the record and action budgets with top-level comments. Progress reports the resolved route type, actions and cumulative counts. Standard output includes actual comment text. Keep it private. Add `--debug` for manual inspection after collection, or remove `--linked-panel` to compare a supported direct permalink with the original mode. Manual control inspection is a separate mode.

Use clean `https://www.facebook.com/share/p/…/`, `/share/r/…/`, or `/share/v/…/` inputs without tracking parameters. A single credential-free HTTP redirect must lead to a supported Facebook post. `unresolved_share` indicates failed resolution, an unsupported destination or a redirect chain. Group routes accept `/groups/{owner}/permalink/{postId}/` and `/groups/{owner}/posts/{postId}/`. Group photos require both `set=gm.{postId}` and numeric `idorvanity` when supplying that context. See the [evidence and limitations](retrieval-evaluation.md) before relying on a result.

Numeric album photo URLs with `set=a.{albumId}` retain their context. They can still fail thread verification if Facebook links the comments to an unrelated or unverified post ID. Watch inputs may use Reel comment permalinks with the exact same video ID.

### Verify extraction and diagnose a stall

Run the controlled cases offline from this directory. The fixture command uses local content even though the test URL is Facebook-shaped.

```powershell
node --test tests/accuracy.test.ts
node src/cli.ts "https://www.facebook.com/reel/404" --fixture tests/fixtures/numbered-reel.html --rendered-fixture --linked-panel --progress --observation-ms 3000
```

Expect six text records, three excluded media items and partial status. For an authorized live comparison use the same dedicated profile as above. This example displays only diagnostics and a summary, keeping comment text off the console.

```powershell
$post = Read-Host 'Paste the approved Facebook post URL'
$batch = node src/cli.ts "$post" --live --authorized-post "$post" --linked-panel --persistent-profile --progress --include-replies --observation-ms 45000 --max-actions 15 --max-records 100 | ConvertFrom-Json
$batch | Select-Object status, coverage, issues | ConvertTo-Json -Depth 5
```

For the larger top-level test omit `--include-replies` and use `--max-actions 45 --max-records 150 --observation-ms 65000`. Keep the window untouched. Expansion, scrolling, showing originals and loading replies all spend actions. For live observations and their limits see the [accuracy evaluation](retrieval-evaluation.md#accuracy-and-larger-batches).

- `extraction` reports the current recognized snapshot. The counts for `translated`, `truncated`, `ambiguous`, `sticker` (including avatars), `gif` and `image` can change as content loads. The final JSON counts unresolved skipped identities once.
- `panel_scan` reports candidate count, eligible action, numbered loaders, blocked and repeated controls, loading state and remaining scroll pixels. `displayed` and `displayedTotal` describe a recognized UI counter. A value of -1 means unavailable. Do not use either as an eligible total.
- `collection_stalled` means a recognized panel was idle with no eligible action for six seconds in live mode. A visible loading indicator suspends this early stop. A shorter observation deadline still wins. `more_comments_visible` and `displayed_count_gap` flag remaining evidence at a stall. Neither establishes how many additional records are retrievable.
- `unsupported_media`, `translated_text`, `truncated_text` and `ambiguous_record` describe unresolved exclusions. `unlinkedReplies` in termination diagnostics counts replies that have no verified parent in the batch.

### Diagnose a live run

Use the same authorized permalink with `--debug`.

```powershell
npm run --silent collect -- "$post" --live --authorized-post "$post" --persistent-profile --debug
```

The terminal shows preflight, launch, navigation, observation, and termination on stderr. Diagnostics include the post surface, main document HTTP status when available, classified signals, and counts. They omit URLs, identifiers, credentials, page text, and raw browser errors. Collection stops normally. If the Chromium window is still open, the CLI waits for you to close it before writing the JSON result to stdout and exiting. Preflight or launch failures may have no window to inspect.

| Termination reason | Interpretation |
| --- | --- |
| `login_required` | A login route, HTTP 401, or recognized credential prompt was detected. |
| `profile_unavailable` | Close the login or collection window already using the dedicated profile. If it is closed, check that headed Chromium is installed and the profile directory is writable. |
| `access_denied` | A checkpoint, HTTP 403, or a recognized access notice was detected. |
| `rate_limited` | HTTP 429 or a recognized rate-limit notice was detected. |
| `unrecognized_layout` | The reader could not verify a supported thread within the observation window. |
| `action_limit` or `load_action_failed` | The click budget ran out or a verified control could not be activated. Verified records remain partial. |
| `cancelled` | The operator ended the run. Verified records may be available. |
| `possible_false_positive` | A password field looked potentially blocking without enough evidence to determine why. Collection stops for inspection. |

A password form in an explicitly non-modal page banner can appear alongside a visible photo thread. The debug log identifies this signal separately. The reader still requires matching post and comment evidence and stops on confirmed or ambiguous gates. Debug mode uses the same authorization check and collection limits as a regular run.

The automatic opening and incremental loading regression uses local Reel-shaped HTML. It verifies the action path, deduplication, reply scope, cancellation, and access stops. Missing or unscoped controls are skipped. A stalled thread cannot establish complete coverage or an eligible total. The remaining diagnostic notes describe the original mode.

If progress stays at `actions: 0`, look for `phase: "control_scan"` lines in `--progress` or `--debug` output. `openLabels: 0` means the opener label did not match the current rules. If a label matched, `missingPostScope`, `missingPanelEvidence`, `blockedOrDisabled`, and `ambiguous` show which checks prevented actions. The same scan reports `loadLabels` for the controls inside an open comments panel. Share the `control_scan` lines instead of the final JSON when troubleshooting, since the final JSON can contain comment text and the post reference.

For an already-open Reel panel, a recognized load control can also use same-Reel comment permalinks inside that panel as scope evidence. The `verifiedReelPanel` counter identifies this path. The collector rejects mixed-Reel evidence and respects conflicting outer post links. This fallback applies to loading comments after the panel opens. It does not identify an opener for a closed panel.

For closed Reel panels, the collector also checks icon button names supplied through `aria-labelledby` or a fallback title. A scoped button named **Comment** or **Comments** can open an on-demand panel when it explicitly declares a dialog and the collector finds no open comments panel in the same scope. This case has synthetic regression coverage. Verify the opener on an authorized live Reel before relying on it.

On a direct Reel permalink, the collector also recognizes the **Comment, [count] comments** button when a single visible player and an on-screen button share the main Reel view, with no conflicting visible post links. A live test confirmed automatic opening for this shape. The opened thread displayed comments with group-post permalinks and lacked an independent link tying that group post to the Reel. It therefore returned no records for that test. Incremental actions wait for a verified thread. The `awaitingThread` counter identifies controls skipped during that wait.

If an authorized Reel still shows `actions: 0`, use the opt-in manual control inspector:

```powershell
node src/cli.ts "$post" --live --authorized-post "$post" --persistent-profile --observation-ms 45000 --inspect-controls > $null
```

After `control_probe_ready` appears, click **Comments**, then **Load more** once if available. Share only the two `operator_control` lines on stderr. Inspection mode disables automatic actions and classifies the clicked control's tag, label structure, and nearby panel evidence. It omits literal labels, IDs, comment text, URLs, and HTML. The PowerShell redirection discards the regular collection JSON while leaving the diagnostic lines visible.

### Session management decision

The dedicated profile uses `launchPersistentContext` with Playwright's bundled Chromium. Both login and live collection open that same local profile. This keeps browser ownership and shutdown in the collector without opening a browser attachment endpoint. Playwright's `connectOverCDP` can attach to Chromium configured for debugging, with lower automation fidelity. Chrome 136 and later ignore the remote-debugging switches for its default data directory. Playwright's `connect` is for a compatible Playwright browser server. Neither attachment mode is needed for this workflow. [Playwright BrowserType](https://playwright.dev/docs/api/class-browsertype) · [Chrome remote-debugging changes](https://developer.chrome.com/blog/remote-debugging-port)
