# Development roadmap

**Status: Proposed sequence.** The standalone collector milestone is ready for review. Product and deployment decisions remain open.

1. **Approve the specifications.** Review the [CivicLens MVP and acceptance checks](requirements.md#proposed-mvp-acceptance-checks). Resolve the pilot access path, privacy ownership and data flow, shared contracts, research evaluation, and demo environment before assigning implementation.
2. **Prove the components independently.** Evaluate the classifier and topic approach on approved data. Verify the collector against fixtures and an authorized post. Build the extension against synthetic analysis responses. These tracks can proceed in parallel once their respective specifications are approved.
3. **Integrate one post from start to finish.** Confirm that collection errors and partial results are visible, and that the displayed counts reconcile with the analyzed batch.
4. **Validate deployment and research results.** Reproduce the documented evaluation, check the extension in the demo environment, and approve handling of credentials, comments, and artifacts.

Use the [open requirements](requirements.md#open-decisions-for-approval) and [decision log](decisions/README.md) to track blockers before assigning implementation.

The [standalone evaluation](../components/facebook-collector/retrieval-evaluation.md) records URL-only collection on selected authorized posts. All nonempty live batches were partial. The [seeded live comparison (POC-07)](../components/facebook-collector/proof-of-concept-plan.md#acceptance-matrix) and the [extension harness live check](decisions/0003-authorized-collector-harness.md#acceptance-and-follow-up) remain separate, pending checks.
