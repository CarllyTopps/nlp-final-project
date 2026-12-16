# ADR 0005 — Native Manifest V3 collection

**Approved. Phases 1, 2, and Rank 1 hybrid collection implemented for direct links, supported share links, album photo verification, in-place active-tab reuse, and quiet inactive-tab collection.** See [observed behavior](../../components/chrome-extension/native-evaluation.md). This selects browser-side collection under [ADR 0002](0002-runtime-placement.md). The extension defaults to in-browser EXP-10 inference.

## Decision

A Chrome 120+ global side panel initiates one bounded run. The worker manages the tab, permissions and session. A packaged top-frame isolated content script runs the [provider coordinator](../../components/facebook-collector/src/provider.ts) in the authorized document. Keep extraction, identity checks and DOM control selection in the collector. Playwright remains a standalone host and test tool. The [snapshot harness](0003-authorized-collector-harness.md) retains its own build.

**Rank 1 hybrid collection amendment.** Replace minimized-window spawning (`chrome.windows.create({ state: 'minimized' })`, which created an OS taskbar window and focus flicker) with a two-mode hybrid flow under the same [ADR 0007](0007-extension-navigation.md) tab-scoped `declarativeNetRequest` guards and zero-credential/zero-standing-host-permission boundaries:

- **Mode A — In-place active-tab collection:** After normalizing the input URL (or resolving a `/share/` link), inspect the active tab in the last-focused normal browser window (`chrome.tabs.query({ active: true, lastFocusedWindow: true })`). If that tab is already loaded (`status === 'complete'`, not discarded, not mid-navigation) on the approved canonical Facebook post, reuse it in place only if the fragment-free URL can be matched literally by the navigation guard (`inPlace: true`) with zero new tabs, zero new windows, and no navigation. Inject `content.js` directly into the active tab's top frame, fail closed with `document_changed` if the user navigates away mid-run, and **never** close or remove the user's in-place tab on any exit path (clear DNR rules and alarms only).
- **Mode B — Quiet inactive auto-closing tab:** When the active tab is ineligible, including when its URL contains filter operators such as `*`, `^` or `|` before the fragment, create an inactive temporary tab in the current window (`chrome.tabs.create({ url: 'about:blank', active: false })`) without requesting a new window or focus change. Navigate it to the canonical target under tab-scoped DNR guards, never bring it to the front automatically, and close it cleanly on every exit path unless the user explicitly activates it and navigates elsewhere.

Respect cancellation, permissions, target changes and deadlines across panel closure and worker restarts. Revalidate the original document before accepting updates. No automatic restart of interrupted runs.

## Chrome MV3 technical limits on invisible DOM rendering

Chrome Manifest V3 does not support invisible, session-authenticated DOM rendering of third-party web applications:

- MV3 service workers have no DOM and cannot execute Facebook's client-side SPA hydration or comment-expansion controls.
- `chrome.offscreen` documents cannot navigate to third-party origins or drive a live, authenticated Facebook page layout.
- Minimized browser windows still surface in the OS window/taskbar switcher and can cause focus flicker.

Consequently, reusing the already-open active tab when present (Mode A) and otherwise opening a quiet inactive tab in the existing window (Mode B) is the least intrusive compliant MV3 design. An inactive tab remains visible in Chrome's tab strip while running and remains subject to browser background throttling, freezing, or discard.

## Consequences

Native clicks, in-place reuse, and inactive rendering need independent authorized trials in a real Chrome browser; synthetic Playwright Chromium runs establish automated regression evidence only. Match inputs, reply scope and budgets with the [standalone baseline](../../experiments/facebook-structured-retrieval.md). Record mode, first nonempty observation, elapsed time, counts, actions, coverage, and termination. Measure partial results and failures too. A foreground or in-place run may be needed where inactive rendering stalls.

[Chrome service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle) · [Chrome page lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)
