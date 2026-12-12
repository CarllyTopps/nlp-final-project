# Shared data contracts and integration

**Status: Proposed.** The names below describe meanings for review. Field spelling, wire format, routes, schema tooling, and version compatibility rules require approval.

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

Before implementation, agree on identifiers, ordering, duplicates, scope, timeouts, limits, partial success, model and contract versioning, and fields that can be logged. Each producing component should supply a synthetic example and each consuming component should validate it. See the [product behavior](../docs/requirements.md#proposed-analysis-behavior), [testing](../docs/testing.md), and [security](../docs/security.md).

The [collector JSON proposal](../components/facebook-collector/specification.md#json-handoff-proposal) details the draft comment batch and coverage fields. It still requires approval.
