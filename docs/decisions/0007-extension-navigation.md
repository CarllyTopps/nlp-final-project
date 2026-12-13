# ADR 0007 — Pasted URLs, permissions and navigation

**Approved scope.** Direct permalinks first. Supported Facebook share links are required for the final MVP. A user gesture grants Chrome site access where necessary. Separately require authorization for the post, its resolved destination and the proposed interactions. Chrome uses its existing sign-in. Never request session material.

The snapshot harness's temporary active-tab grant cannot cover a newly created tab. Use sidePanel, storage, scripting and optional HTTPS Facebook host access. Normalize direct inputs to www.facebook.com before navigation. Inject into the specific verified document only. Use tab-scoped main-frame navigation restrictions during the run, with no general request logging. Fail closed if the browser cannot enforce the guard or verify the response. Reject gates, conflicting thread evidence and target changes. Check same-document changes independently.

The Phase 1 build uses declarativeNetRequest session rules on the extension-created tab only. Chrome alarms provide an independent deadline for suspended runs. The isolated reader checks the current document's navigation response status and the worker pins each run to a Chrome document ID. The [application guide](../../components/chrome-extension/README.md#diagnostics-and-safety) describes the limits.

A browser manual fetch may hide redirect headers. Do not bundle the Node resolver or trust an arbitrary landing page. Before enabling shares, verify a clean approved /share/p/ or /share/v/ input and one supported same-origin destination within scope, with tests for additional hops, login routes and unrelated targets. If this cannot be established, report the limitation and request a direct permalink. Revisit extra permissions only against a demonstrated need.

[Chrome permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions) · [Session rules](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) · [Redirect handling](https://developer.mozilla.org/en-US/docs/Web/API/Response/type)
