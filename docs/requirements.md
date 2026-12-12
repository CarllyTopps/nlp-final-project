# Product requirements and initial specification

## Confirmed

| ID | Requirement |
| --- | --- |
| R1 | The NLP engine covers actionable suggestion detection, linguistic features, model training, evaluation, and topic modeling. |
| R2 | The Facebook collector independently covers collection, extraction, preprocessing, and validation. |
| R3 | The Chrome extension initiates post analysis and presents classifications, discovered topics, and relevant statistics. |
| R4 | The three components must be independently developable, testable, and maintainable. |
| R5 | This repository phase establishes folders and documentation. Application implementation starts after specification approval. |

## Proposed first user flow

1. The user opens a supported Facebook post and initiates analysis in the extension.
2. The prototype collects eligible comments and passes them to the NLP engine.
3. The extension shows results beside their coverage. It distinguishes an empty collection, a denied or failed collection, and a completed analysis with zero flagged suggestions.

The prior research discussion uses an identifiable action requested of or proposed to a government office as the starting definition. Exact annotation boundaries and the baseline comparison belong in the approved research protocol. See the [draft interfaces](../contracts/README.md).

## Open decisions for approval

- Which Facebook Pages and post formats must the demo support, and what access is available? Is a managed Test Page enough?
- Should collection include replies, and how should partial coverage, comment ordering, and collection limits be handled?
- Which languages and annotation boundary cases count, including implied requests? What independent label verification is needed?
- Which metrics and acceptance criteria apply to the classifier and topic modeling? Are topics based on all collected comments or only flagged comments, and what happens with very small batches?
- Which statistics should be displayed and what is their denominator? Are any scores or topic assignments user visible?
- What runs in Chrome, what needs a service, who can use it, and what data can be retained?
