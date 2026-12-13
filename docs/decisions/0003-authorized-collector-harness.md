# ADR 0003 — Authorized collector test harness

**Status** Approved and implemented for collector validation. Synthetic extension verification is complete. An authorized live smoke remains pending. [ADR 0002](0002-runtime-placement.md) still governs the open model and analysis runtime decisions.

## Evidence

In the operator's photo-post test, Facebook returned HTTP 200, then presented a login modal in the fresh Chromium context. The collector detected `login_prompt`, terminated with `login_required`, and returned zero records. This confirms that page delivery and access to the comment thread are separate. The run ended before extraction could be validated. Compatibility with the photo layout and permission to collect from that post remain unverified.

## Options

| Consideration | Minimal Manifest V3 harness | Dedicated authenticated Playwright environment |
| --- | --- | --- |
| Product fit | Exercises the actual Chrome toolbar gesture, temporary tab access, content-script execution, and result handoff. | Good for diagnosing rendering and checking a controlled post. A standalone Playwright run leaves Chrome extension permissions and the handoff untested. |
| TypeScript reuse | Bundle the browser-side DOM reader, post validation, and result accumulation. Keep platform access in the adapter and extension APIs in a thin bridge. | Continue running the same reader through Playwright. The current standalone runner and offline fixtures already exercise it. |
| Session management | The operator signs into Facebook normally in a dedicated Chrome test profile. The extension observes the rendered tab using the access the browser already has. | An operator can sign into an isolated, dedicated Playwright profile manually for a separately approved smoke test. This adds test-profile maintenance, session expiry, and potential account challenges. |
| Privacy and reliability | Use a user-invoked run on the approved tab. Chrome may retain ordinary sign-in state in the test profile. Keep collection results in memory and report only sanitized diagnostics. Layout variations still require fixtures and independent live evidence. | Synthetic tests are repeatable. Live automation inherits layout drift and adds a browser/profile dependency. Keep live sign-in state and traces out of CI, shared artifacts, and Git. Playwright warns that exported authentication state may contain impersonation material. |

References for browser behavior are [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab), [Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting), and [Playwright authentication](https://playwright.dev/docs/auth).

## Decision

Use the small unpacked MV3 harness under the [Chrome extension component](../../components/chrome-extension/README.md#collector-test-harness). Keep the existing Playwright CLI and regression suite. Defer a dedicated authenticated Playwright environment until a repeatable, separately authorized live check warrants the extra profile management.

1. Start from an operator-opened, specifically approved desktop photo post with seeded test comments. Use a toolbar action with `activeTab` and `scripting` and limit injection to the top frame in the isolated world. Keep broad host, cookie, and storage permissions out of the harness. Leave pasted-URL navigation, a side panel, and analysis outside this test. [Chrome content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)
2. Reuse the collector's TypeScript reader, target checks, access classification, accumulation, and version 1 result. Wrap only the browser-specific entry point. Revalidate the document and post identity before reading and accepting the result, including same-origin post changes. Use one short bounded run of comments already rendered by ordinary operator interaction. Stop and discard on a login prompt, restriction, rate limit, ambiguous gate, or target change. A DOM-only bridge can report visible notices and cannot infer main document HTTP status.
3. Inspect the validated batch locally in memory. Report status, counts, coverage, and reason codes without logging comment text or page identifiers. Keep credentials and session material with Chrome. Include no sign-in code, credential or session access, export, telemetry, or server transfer. Browser sign-in and the toolbar grant govern what the extension can technically read. Confirm automated-collection permission and the test scope before accessing a real post. [Repository security guidance](../security.md) · [Meta's automated collection policy](https://about.fb.com/news/2021/04/how-we-combat-scraping/)

## Acceptance and follow-up

- Keep the standalone Playwright fixtures as the regression suite. Add a separate extension integration check in Playwright's bundled Chromium with a disposable test profile and synthetic content only. Cover one-click invocation, permission or target failures, a login prompt, and the validated version 1 handoff. Verify toolbar invocation and permission behavior manually in Chrome if the automated check cannot exercise the actual toolbar grant. [Playwright extension testing](https://playwright.dev/docs/chrome-extensions)
- After the test scope is approved, compare one seeded photo thread in signed-in Chrome against the local batch. Verify visible top-level comments, deduplication, honest coverage, and no export. Separately verify that a signed-out or blocked fixture fails with zero records. Retain only sanitized test metadata and counts. A passing photo smoke test applies to that target, browser, and locale.
- Confirm the approved test permalink, operator and profile, allowed actions, retention of test evidence, and who owns authorization before a live smoke test. Decide the production permissions, pasted-URL workflow, and handling of long-running collection only after the harness provides evidence.
