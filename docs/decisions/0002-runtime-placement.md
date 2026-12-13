# ADR 0002: Analysis runtime placement

**Status:** [Native Chrome collection](0005-native-collection.md) approved. Inference placement remains open.

**Context:** The Chrome extension initiates analysis. The model runtime, authorized collection method, and deployment environment still need approval.

**Options:** An extension with a small backend coordinator could keep privileged credentials outside Chrome and reuse an external model runtime. A browser-centered flow could pass a validated comment batch from the tab to a local or remote prediction service if the collection method needs tab context. An entirely browser-based deployment would require browser-compatible inference and a credential strategy.

**Proposal:** Keep the integration contract independent of runtime placement. Evaluate a single coordinator first if an approved model runtime or authorized collection method requires server execution.

**Consequences and decision criteria:** Choose based on Facebook authorization, model compatibility, installation effort, offline requirements, and data handling. Revisit persistence and authentication when the deployment audience and retention requirements are known.
