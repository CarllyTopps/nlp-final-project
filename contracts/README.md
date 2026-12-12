# Shared data contracts and integration

**Status: Proposed.** The names below describe meanings for review. Field spelling, wire format, routes, schema tooling, and version compatibility rules require approval.

| Interface | Producer → consumer | Draft minimum |
| --- | --- | --- |
| Collection request | Coordinator → collector | Post reference and supported collection scope |
| Comment batch | Collector → coordinator and NLP engine | Source post reference, batch-scoped comment references, comment text, collection status, and coverage information |
| Analysis result | NLP engine → coordinator | Comment references and classification labels, discovered topics with an explicit availability status, and statistics with defined denominators |
| Display result | Coordinator → Chrome extension | Coverage and collection status, available analysis results, and a user-safe error or partial-result explanation when applicable |
| Training data | Dataset release → NLP engine | Versioned release, normalized comment text, label and stable split assignment joined using the dataset's comment identifier |

## Draft invariants

- Keep raw source records outside shared payloads. Provide the text that the model is permitted to process and a reference sufficient to match the result to the displayed comment.
- Each classification corresponds to a comment in the input batch. The label is at comment level. Match the label mapping to the approved research protocol.
- Distinguish successful collection with no comments, a partial batch, and a collection failure. Missing or unknown counts must remain distinguishable from zero.
- Report classified and flagged counts relative to comments actually analyzed. Publish topics only when available and describe the input population used to derive them.
- Collection failures and prediction failures should be distinguishable at the extension. Error diagnostics must keep credentials and raw responses out of user-facing messages.

Before implementation, agree on identifiers, ordering, duplicates, scope, timeouts, limits, partial success, model and contract versioning, and fields that can be logged. Each producing component should supply a synthetic example and each consuming component should validate it. See [testing](../docs/testing.md) and [security](../docs/security.md).
