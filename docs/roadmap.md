# Development roadmap

## Accepted Chrome extension release

The extension reuses a matching active post when safe or opens a temporary inactive tab. Collection can interact with the page and restrict navigation. Coverage can be partial. See [collection behavior](decisions/0005-native-collection.md).

**Run analysis** uses the [verified EXP-10 export](decisions/0002-runtime-placement.md) in the browser. Overview and Comments share one session with the full-page view. The production interface hides Topics and synthetic demos. Earlier milestones below describe their own builds.

## Original phased plan

1. **Native integration.** Preserve CLI and harness. Prove pasted direct link → guarded Chrome tab → automatic opening and loading → validated v1 batch. Measure latency and coverage from the first fixture. Verify on an authorized closed thread before claiming live compatibility.
2. **Compatibility.** Compare foreground and inactive tabs, test worker recovery, validate each layout and implement verified share resolution. Shares are a final MVP gate. Compare matching authorized cases with the [standalone measurements](../experiments/facebook-structured-retrieval.md).
3. **Comment explorer.** Build compact coverage, filter, search and reply views on genuine collection results.
4. **Synthetic analysis.** Exercise classifications, statistics, topics, insufficient input and errors on labeled demo fixtures only.
5. **Refine the UI.** Validate accessibility and large lists. Consider an optional full-page view.
6. **Integrate NLP after research approval.** Select inference placement, validate reply policy and evaluate model quality on the approved dataset. No training during native integration.

Use the [open requirements](requirements.md#open-decisions-for-approval) and [decision log](decisions/README.md) to track blockers before assigning implementation.

**Phase 1 and Phase 2 milestone (concluded).** The [native provider and application](../components/chrome-extension/README.md#native-collector-app) defaults to inactive-tab collection with automatic safety ceilings, resolves verified `/share/p/`, `/share/r/`, and `/share/v/` links, verifies numeric album photo threads via non-navigating sidebar timestamp checks, and reconciles active runs across panel reloads and worker alarms. Authorized native trials and an independent normal-Chrome verification (405 top-level comments on a photo post in 303.68 s and 7 top-level comments on a regular text post in 14.46 s, both in background mode) confirmed prototype viability. High-volume collection latency is documented in [measured results](../components/chrome-extension/native-evaluation.md); further major collector optimization is deferred until after the core application is built. Live `/share/r/` and standalone video trials, other locales, OS-level tab discard/worker termination, the [seeded accuracy comparison](../components/facebook-collector/proof-of-concept-plan.md#acceptance-matrix), and the [separate snapshot harness check](decisions/0003-authorized-collector-harness.md#acceptance-and-follow-up) remain open.

**Phase 3 progress (Comment Explorer).** Implemented the side-panel **Overview**, **Comments**, and **Topics** navigation, searchable and filterable comment explorer (top-level and replies with parent jump links), chunked rendering for large comment batches, expandable long comments, simplified collection diagnostics, distinct loading/empty/partial/cancelled/failed states, and responsive 360 × 600 and 320 × 420 layouts.

**Phase 4 progress (Mock NLP Integration).** Implemented the reusable `AnalysisProvider` interface, v1 request/result contract validator, deterministic `MockAnalysisProvider` keyed strictly to six synthetic Filipino/English/Taglish fixtures, full **Overview** analysis statistics and stacked/topic visualizations, **Comments** classification filtering and explicitly labeled optional scores, **Topics** explorer with keywords, supporting-comment jump links, and unassigned suggestions, plus all required application states (analyzing, complete, partial, zero actionable, insufficient topics, topic failure, classification failure, and NLP unavailable). Also resolved Phase 3 comment expansion persistence, scroll-position restoration, and memoized large-batch rendering.

**Phase 5 progress (UI/UX Refinement & Optional Full-Page View).** Established the CivicLens CSS token design system (refined brand teal and high-contrast civic neutral palette, tabular numerals, compact header/source chrome, emphasized Actionable Suggestions hero summary, and simplified user-facing coverage diagnostics). Implemented the optional packaged full-page view (`index.html?view=full`) sharing `chrome.storage.session` without recollecting or putting payloads in URLs, with wide split-pane layouts and explicit session-replaced / session-unavailable guards. Hardened `validateAnalysisResult` against malformed payloads, non-finite `actionableRate` values, and inconsistent confidence capability flags. That build showed NLP as unavailable for live collections. The current release uses the browser provider described above.
