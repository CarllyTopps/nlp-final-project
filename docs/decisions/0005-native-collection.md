# ADR 0005 — Native Manifest V3 collection

**Approved. Phases 1 and 2 implemented for direct links, supported share links, album photo verification and default inactive-tab collection.** See [observed behavior](../../components/chrome-extension/native-evaluation.md). This selects browser-side collection under [ADR 0002](0002-runtime-placement.md). Model placement stays open.

## Decision

A Chrome 120+ global side panel initiates one bounded run. The worker manages the tab, permissions and session. A packaged top-frame isolated content script runs the [provider coordinator](../../components/facebook-collector/src/provider.ts) in the authorized document. Keep extraction, identity checks and DOM control selection in the collector. Playwright remains a standalone host and test tool. The [snapshot harness](0003-authorized-collector-harness.md) retains its own build.

**Phase 2 amendment.** Always create an inactive temporary tab by default. Only an explicit troubleshooting choice can open a foreground tab. Never bring an inactive tab to the front automatically. Close the owned tab at termination, preserving unrelated pages the user took over. The tab is visible in Chrome and subject to freezing or discard. Respect cancellation, permissions, target changes and deadlines across panel closure and worker restarts. Revalidate the original document before accepting updates. No automatic restart of interrupted runs.

## Consequences

Native clicks and inactive rendering need independent authorized trials. Match inputs, reply scope and budgets with the [standalone baseline](../../experiments/facebook-structured-retrieval.md). Record mode, first nonempty observation, elapsed time, counts, actions, coverage, and termination. Measure partial results and failures too. Synthetic timing establishes regression evidence only. A foreground run may be needed where inactive rendering stalls.

[Chrome service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle) · [Chrome page lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)
