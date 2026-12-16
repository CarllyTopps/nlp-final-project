# Testing guidelines

**Status:** Preserve the standalone and harness suites. For native collection test the built MV3 package against intercepted synthetic pages, including automatic opening, incremental loading, permissions, same-document changes, navigation denial, cancellation, recovery and counts. Record time to first observation and terminal result, including failures. Keep synthetic timing separate from authorized live comparisons. See [ADR 0005](decisions/0005-native-collection.md).

| Level | What to verify |
| --- | --- |
| Collector component | Extract and validate synthetic comments, preserve valid distinctions between partial, empty, and failed collection |
| NLP engine component | Apply identical transforms in training and prediction, preserve label meaning, and handle topic availability for small or empty inputs |
| Extension component | Show success, zero flagged results, incomplete collection, and unavailable analysis distinctly. Check compact viewports and the optional same-run handoff using the [interface review checks](interface.md#proposed-review-checks). |
| Shared contracts | Validate producer output against consumer expectations, including identifiers, counts, and error semantics |
| End to end | Run a synthetic post through analysis and display. Run a separate authorized live smoke test once the permitted target is agreed. |
| Research | Check split integrity and label provenance. Use macro-F1 and actionable precision and recall as proposed metrics alongside a confusion matrix. Explain uncertainty for small slices. |

Use deterministic synthetic fixtures by default. Live tests are opt-in and stay separate from routine checks.

## Continuous integration

The [CI workflow](../.github/workflows/ci.yml) runs on branch pushes and pull requests targeting `main`. A fresh Windows runner installs both npm lockfiles and their shared Playwright Chromium version. It runs both TypeScript checks, then the standalone collector regressions, native app build and tests, and legacy harness build and tests. The native suite includes analysis contracts, synthetic demos, Comment Explorer, and full-page workspace checks.

Browser checks use disposable profiles and intercepted fixtures. They leave authenticated Facebook behavior and installed Chrome permission prompts to separate authorized checks. The separate NLP job runs synthetic engine and cross-component contract tests. CI verifies build isolation and uses the model-free `dist-test-app`. Independently verify the private `dist-app` package with its real model before release.
