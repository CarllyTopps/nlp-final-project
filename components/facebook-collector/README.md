# Facebook comment collector

Owns obtaining comments for a supported post, interpreting source responses, preparing text for handoff, and validating the collected batch.

- **Input:** a post reference and agreed collection scope.
- **Output:** comment references, usable text, and collection coverage or status, as described in the [contracts](../../contracts/README.md).

Test extraction and validation with synthetic source responses before any approved live integration. Model-specific text transformations belong to the NLP engine. The official API has been tested on the team-managed Page. Access to other Pages and the production collection method remain open. See [security guidelines](../../docs/security.md).

The standalone collector has an offline fixture mode and an opt-in headed Chromium mode. Offline mode uses two synthetic adapters for regular and photo posts. The live DOM reader has candidate rules for regular, photo, video, and Reel permalinks. These rules have synthetic regression coverage. Compatibility with Facebook is pending an authorized live smoke test. See the [technical specification and reference review](specification.md) and the [acceptance matrix](proof-of-concept-plan.md).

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

Replies are excluded by default. Set `--include-replies` to collect them, with parent references where available. Use `--observation-ms`, `--max-actions`, and `--max-records` to change the offline defaults of 15000, 5, and 100. Set `--max-actions 0` to inspect only the initially rendered content. The fixture runner reports unknown reported totals as null.

## Run on an authorized post

After confirming authorization for automated observation of a specific post and the permitted interactions, install headed Chromium and set `$post` to that permalink:

```powershell
npm ci
npx playwright install chromium
npm run --silent collect -- "$post" --live --authorized-post "$post" --observation-ms 45000
```

`--authorized-post` records the operator's opt-in for the matching permalink. Authorization must already be in place. The runner starts a fresh Chromium session and stops if it detects an access check, rate limit, or off-target navigation. While the window is open, use permitted visible controls to load or expand comments. Set `--include-replies` if replies are within scope. The live action budget is zero and automation of comment controls is unavailable in this increment. The default observation budget is 15 seconds and the record budget is 100. Use `--observation-ms` and `--max-records` to change them.

The current reader relies on English desktop comment labels, visible same-post comment permalinks, and an identifiable rendered text body. It omits ambiguous or collapsed bodies. Successful observations produce partial results with unknown eligible totals. If the reader cannot identify a thread, including an apparent empty thread, it reports a failure. Keep the JSON local and handle it under the [data handling guidelines](../../docs/security.md).

### Diagnose a live run

Use the same authorized permalink with `--debug`.

```powershell
npm run --silent collect -- "$post" --live --authorized-post "$post" --debug
```

The terminal shows preflight, launch, navigation, observation, and termination on stderr. Diagnostics include the post surface, main document HTTP status when available, classified signals, and counts. They omit URLs, identifiers, credentials, page text, and raw browser errors. Collection stops normally. If the Chromium window is still open, the CLI waits for you to close it before writing the JSON result to stdout and exiting. Preflight or launch failures may have no window to inspect.

| Termination reason | Interpretation |
| --- | --- |
| `login_required` | A login route, HTTP 401, or recognized credential prompt was detected. |
| `access_denied` | A checkpoint, HTTP 403, or a recognized access notice was detected. |
| `rate_limited` | HTTP 429 or a recognized rate-limit notice was detected. |
| `unrecognized_layout` | The reader could not verify a supported thread within the observation window. |
| `possible_false_positive` | A password field looked potentially blocking without enough evidence to determine why. Collection stops for inspection. |

A password form in an explicitly non-modal page banner can appear alongside a visible photo thread. The debug log identifies this signal separately. The reader still requires matching post and comment evidence and stops on confirmed or ambiguous gates. Debug mode uses the same authorization check and collection limits as a regular run.
