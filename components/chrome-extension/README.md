# Chrome extension

Owns the browser experience for starting post analysis and reviewing classifications, discovered topics, and statistics. Show collection coverage and analysis availability alongside results.

- **Input:** a supported post reference from a user action and an analysis response.
- **Output:** the analysis request and an understandable results or error view.

Use synthetic responses from the [shared contracts](../../contracts/README.md) to work independently of collection and model training. The combination of browser permissions, transport, and deployment depends on the approved runtime design. The extension must keep service credentials out of its package.

Review the [interface specification](../../docs/interface.md) and [approved phase plan](../../docs/roadmap.md). The [product specification](../../docs/requirements.md#approved-extension-scope-and-proposed-research-behavior) defines MVP scope.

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
