# ADR 0004 — Collection provider boundary

**Status** Approved and implemented in the standalone collector. [URL-only trials](../../components/facebook-collector/retrieval-evaluation.md) produced partial results on selected authorized layouts. Exact live recall and text fidelity still require a seeded comparison.

The collector needs to open and load comments by URL. Analysis should depend on the normalized result contract even if an approved structured source becomes available. The reference project's iterator informed the separation of retrieval, normalized observations, and result handling. [Reference iterator](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/structures.py#L352)

The [provider](../../components/facebook-collector/src/provider.ts) supplies normalized observations, verifies the requested thread, and can offer bounded progress actions. The [Playwright runner](../../components/facebook-collector/src/runner.ts) supplies those operations using the existing DOM reader and comment controls. The shared coordinator owns deduplication, action and record budgets, progress, cancellation, and result status. The version 1 JSON contract and Manifest V3 harness are unchanged.

An unrecognized DOM layout or exhausted budget alone provides no evidence of complete coverage. Verified end-of-thread evidence remains a provider responsibility. Additional structured providers, transport-specific cursors, and persistent checkpoints need an approved source and an actual resumption requirement. For this increment, validate the CLI against local fixtures and verify a specifically authorized live post without manual comment actions before declaring that layout supported.
