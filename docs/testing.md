# Testing guidelines

**Status: Proposed strategy.** Select test runners and enforcement after approving the implementation stack.

| Level | What to verify |
| --- | --- |
| Collector component | Extract and validate synthetic comments, preserve valid distinctions between partial, empty, and failed collection |
| NLP engine component | Apply identical transforms in training and prediction, preserve label meaning, and handle topic availability for small or empty inputs |
| Extension component | Show success, zero flagged results, incomplete collection, and unavailable analysis distinctly. Check compact viewports and the optional same-run handoff using the [interface review checks](interface.md#proposed-review-checks). |
| Shared contracts | Validate producer output against consumer expectations, including identifiers, counts, and error semantics |
| End to end | Run a synthetic post through analysis and display. Run a separate authorized live smoke test once the permitted target is agreed. |
| Research | Check split integrity and label provenance. Use macro-F1 and actionable precision and recall as proposed metrics alongside a confusion matrix. Explain uncertainty for small slices. |

Use deterministic synthetic fixtures by default. Live tests should be opt-in and kept separate from routine checks. For this documentation phase, verify paths, links, status labels, and preservation of tracked files.
