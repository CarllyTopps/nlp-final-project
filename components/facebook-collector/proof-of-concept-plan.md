# Facebook collector proof-of-concept implementation plan

**Status: Offline suite and opt-in Chromium runner implemented.** See the [technical specification](specification.md) for data semantics and limits. The [live trials](retrieval-evaluation.md) exercised selected authorized posts. POC-07 remains open because those posts lacked a known list of expected comments and reply relationships.

**Goal:** Use the local runner to exercise collection, maintain deterministic regressions, and verify Facebook compatibility on individually authorized posts.

**Architecture:** Browser-compatible extractor and result builder, plus a Playwright runner. **Stack:** TypeScript, Node.js, and Playwright Chromium.

## Proposed work sequence

| Step | Proposed location under this component | Deliverable and verification |
| --- | --- | --- |
| 1. Freeze initial scope and contract | `src/contracts.ts`, `tests/contract.spec.ts` | Document the supported permalink shape and approved limits. Define the result shape, URL and final-target validation, and result checks. Verify each output status and reject malformed input or result data. |
| 2. Prove scoped extraction | `src/facebook/adapter.ts`, `tests/fixtures/`, `tests/adapter.spec.ts` | Use synthetic HTML with a caption, actual comments, replies, duplicate renders, equal-text distinct records, and UI text. Implement a browser-side entry point taking a rendered document and validated post context. It returns observations and issues without driving a browser or fetching endpoints. |
| 3. Prove accumulation and coverage | `src/result.ts`, `tests/result.spec.ts` | Reconcile successive observations into the JSON result. Verify preserved text, identity-based deduplication, stable references and ordering, coverage counts, and stop reasons. |
| 4. Add a standalone runner | `src/runner.ts`, `tests/runner.spec.ts` | One URL in, one JSON object on stdout, with diagnostics on stderr. Use a fixture-only test entry point and an explicitly authorized live path. Verify delayed rendering and incremental batches, final-target mismatch, stop behavior, and JSON output without Facebook access in routine tests. Propose exit 0 for a complete or partial result and nonzero for failure so callers can inspect both exit status and JSON. |
| 5. Run the acceptance checks | Component README and test evidence notes | Run the offline suite, then the permitted live smoke checklist only after scope approval. Record revision, browser, UI locale, layout, counts, and limitations. Keep a live check marked pending if it cannot be run. |

The suggested module paths are for review. Keep the browser runner and fixture helpers outside the reusable browser core. The future extension bridge is a separate task after the collector is accepted.

## Acceptance matrix

| Check | Passing evidence |
| --- | --- |
| POC-01 Target and scope | Invalid URLs, unsupported shapes, and off-scope navigation return failure with an issue and no comments. A supported fixture emits only top-level comment records from the target. |
| POC-02 Text fidelity | Exact expected Filipino-English text, punctuation, emoji, and multiline content survive JSON serialization. No caption, author control, reply, translated duplicate, or media placeholder enters the result. Truncated or ambiguous body text is visibly accounted for. |
| POC-03 Deduplication | Repeated observations of the same source identity produce one record. Two separate comments with identical text remain two records. Ordering is deterministic for the fixture. |
| POC-04 Dynamic content | A fixture adds comments after the first render and changes wrapper depth or class names. Expected records are still found once. An unrecognized layout yields a failure instead of a convincing empty result. |
| POC-05 Limits and status | Test verified empty, unknown coverage, capped or timed-out collection, an access prompt, and unrecognized layout. Unknown totals remain null. A stall cannot claim complete coverage. Each case stops within its configured budget. |
| POC-06 Handoff | Parse and validate a representative output without loading browser, NLP, or extension modules. Verify unique batch references, count reconciliation, and absence of profile metadata, secrets, and raw page content. |
| POC-07 Permitted live smoke | On a specifically approved desktop post, seed two distinct top-level comments with identical text, a Filipino-English multiline or emoji example, and a reply. Compare the visible thread and returned JSON manually. Check exact available text, distinct identities, reply exclusion, and honest coverage. Record the permission scope and sanitized evidence. |

Keep local fixtures deterministic and use one agreed desktop Chromium configuration first. A fixture pass is not evidence that the current Facebook layout still works. An authorized smoke run verifies the stated layout, locale, and browser at the time of testing. Wider compatibility needs separate evidence.

## Live approval gate

The fixture suite covers both reply modes, independent top-level and reply coverage, off-target navigation, and record budgets above 100. Rendered regression cases exercise candidate permalink rules for regular, photo, video, and Reel posts. Confirm the target and interactions in the [technical specification](specification.md#open-live-decisions) before running POC-07.

Start with an approved regular post and run with replies disabled and enabled. Check dynamically loaded comments using only permitted visible controls. Repeat separately for photo posts, video posts, group posts and Reels when approved targets are available. The [live URL evaluation](retrieval-evaluation.md) verifies bounded automatic actions on selected layouts. POC-07 still requires seeded text and known thread membership for a ground-truth comparison.
