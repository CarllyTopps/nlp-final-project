# Shared data contracts and integration

**Status:** Collection v1, the native extension handoff (Phases 1–3), and the Phase 4 analysis provider contract for synthetic demonstration are implemented. Live NLP model integration and training details remain subject to research review.

| Interface | Producer → consumer | Draft minimum |
| --- | --- | --- |
| Collection request | Coordinator → collector | Post reference, reply inclusion (default off), and configurable time, interaction, and batch budgets |
| Comment batch | Collector → coordinator and NLP engine | Source post reference, surface, collection status, coverage by scope, and batch-scoped comment references with text, thread position, and optional parent reference |
| Analysis result | NLP engine → coordinator | Comment references and classification labels, topics from classified actionable suggestions with availability and reason, representative keywords and comment references, and statistics with defined denominators |
| Display result | Coordinator → Chrome extension | Coverage and collection status, available analysis results, and a user-safe error or partial-result explanation when applicable |
| Training data | Dataset release → NLP engine | Versioned release, normalized comment text, label and stable split assignment joined using the dataset's comment identifier |

## Draft invariants

- Keep raw source records outside shared payloads. Provide the text that the model is permitted to process and a reference sufficient to match the result to the displayed comment.
- Each classification corresponds to a comment in the input batch. The label is at comment level. Match the label mapping to the approved research protocol.
- Distinguish successful collection with no comments, a partial batch, and a collection failure. Missing or unknown counts must remain distinguishable from zero.
- Reply inclusion affects collection and coverage, not the approved NLP input automatically. A reply with no parent in the batch remains a reply. Preserve the parent link when available without concatenating its text to the reply.
- Report distinct collected and analyzed counts. Actionable plus other equals analyzed. The actionable percentage uses analyzed as its denominator and is unavailable when analyzed is zero. Distinguish topic unavailability due to insufficient input from a topic analysis failure.
- Collection failures and prediction failures should be distinguishable at the extension. Error diagnostics must keep credentials and raw responses out of user-facing messages.

## Extension handoff

- Analyze confirms the submitted URL and its authorized scope. The worker checks the exact submitted URL against the confirmation. Default to an inactive tab with automatic budgets. A foreground troubleshooting run and custom budgets are explicit per-run options. Zero actions means observation only. Bound navigation separately. Share inputs require verified resolution before collection.
- Associate progress, cancel and finish with a unique run, tab and top-level document. Progress carries provisional counts and action names. Clear and cancellation are distinct. A safe cancellation can retain partial records. Discard on access or target violations. Record elapsed milliseconds to the first nonempty observation (null if absent) and termination, action count and foreground or background mode. Share runs include resolutionMs in the extension envelope and use the canonical destination as postRef. Failure before navigation returns a safe issue without creating a tab.
- Validate the [v1 result](../components/facebook-collector/src/contracts.ts) before exposing text. Match canonical target, version, scope, unique references, parent links, status and coverage counts. The run envelope carries lifecycle state separately from the v1 result.
- The [analysis provider contract](../components/chrome-extension/app/analysis-contract.ts) defines `AnalysisRequest`, `AnalysisResult`, `AnalysisProvider`, and `validateAnalysisResult`. Analysis requests select `includeRepliesInAnalysis` independently of collection (default off pending research approval). Only permitted records are classified, retaining batch references without relabeling excluded replies as top-level. Counts strictly reconcile (`actionable + other = analyzed`, `analyzed + excludedByScope + unprocessed = collected`, finite `actionableRate = actionable / analyzed` or `null` when `analyzed === 0`). Malformed payloads, non-finite rates, and inconsistent confidence capability flags (`confidenceCalibrated` without `supportsConfidence`) fail validation cleanly. Topics derive exclusively from actionable suggestions and list unassigned actionable references separately. Demo responses from [mock-analysis.ts](../components/chrome-extension/app/mock-analysis.ts) are keyed strictly to registered synthetic fixtures and rejected if attached to live Facebook records. Optional full-page view handoff stores only UI filter/tab state (`ViewHandoff`) in `chrome.storage.session` without placing comment text or post payloads in URLs.

Model providers can use the v1 request/result boundary with a validated collection batch and omit `fixtureId`. Demo requests must use the in-memory batch registered for their fixture. The validator checks comment shape and unique references before reconciling a response, and a complete result requires a provider source. The model, inference transport and research policy remain open.

See the [collector JSON semantics](../components/facebook-collector/specification.md#json-handoff-proposal) for scope, exclusions and coverage.
