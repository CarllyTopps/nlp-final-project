# Development roadmap

**Status: Approved extension sequence.** Use independently verified increments. Later stages depend on their acceptance checks.

1. **Native integration.** Preserve CLI and harness. Prove pasted direct link → guarded Chrome tab → automatic opening and loading → validated v1 batch. Measure latency and coverage from the first fixture. Verify on an authorized closed thread before claiming live compatibility.
2. **Compatibility.** Compare foreground and inactive tabs, test worker recovery, validate each layout and implement verified share resolution. Shares are a final MVP gate. Compare matching authorized cases with the [standalone measurements](../experiments/facebook-structured-retrieval.md).
3. **Comment explorer.** Build compact coverage, filter, search and reply views on genuine collection results.
4. **Synthetic analysis.** Exercise classifications, statistics, topics, insufficient input and errors on labeled demo fixtures only.
5. **Refine the UI.** Validate accessibility and large lists. Consider an optional full-page view.
6. **Integrate NLP after research approval.** Select inference placement, validate reply policy and evaluate model quality on the approved dataset. No training during native integration.

Use the [open requirements](requirements.md#open-decisions-for-approval) and [decision log](decisions/README.md) to track blockers before assigning implementation.

The [standalone evaluation](../components/facebook-collector/retrieval-evaluation.md) records URL-only collection on selected authorized posts. All nonempty live batches were partial. The [seeded live comparison (POC-07)](../components/facebook-collector/proof-of-concept-plan.md#acceptance-matrix) and the [extension harness live check](decisions/0003-authorized-collector-harness.md#acceptance-and-follow-up) remain separate, pending checks.
