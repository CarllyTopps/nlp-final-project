# ADR 0008 — Final NLP Model Selection (`EXP-10`, Stage 4 Freeze)

- **Status:** Adopted (frozen prior to one-shot Stage 4 holdout evaluation; Stage 5 integration pending explicit owner authorization).
- **Date:** 2026-12-16
- **Owner / Approver:** Project Owner (Stage 4 authorization).
- **Related records:** [DEV-T005C baselines](../../experiments/dev-t005c-exploratory-baselines.md), [DEV-T006 optimization](../../experiments/dev-t006-model-optimization.md), [Stage 3A human-reference validation](../../experiments/stage-3a-human-reference-validation.md), [Stage 4 one-shot holdout evaluation](../../experiments/stage-4-final-holdout-evaluation.md).

## Context

CivicLens requires a deterministic, auditable, low-latency binary actionability classifier (`1 = actionable`, `0 = other`) operating strictly on normalized comment text (`comment_text_norm`) for Filipino, English, and Filipino-English code-switched public comments, aligned with the v1 NLP integration contract (`components/nlp-engine/`).

Across DEV-T005 (`EXP-00`–`EXP-03`), DEV-T006 (`EXP-04`–`EXP-13` on natural-prevalence `dev.csv`, `n = 1,811`), and Stage 3A pre-lock human-reference validation (`dev-55` + strictly nested zero-leakage `train-OOF-205` against Carl, Krenz, and Human Consensus), three candidates were carried into Stage 4:

1. **`EXP-10`** — `LinearSVC` (`C = 0.25`, `class_weight = None`), placeholder-safe Word `(1, 2)` + `char_wb (3, 5)` TF-IDF, nested post-grouped OOF Platt sigmoid calibration, frozen threshold `0.335`.
2. **`EXP-08`** — L2 Logistic Regression (`C = 2.0`, `class_weight = None`), same Word + `char_wb` features, nested sigmoid calibration, frozen threshold `0.315` (calibration comparator).
3. **`EXP-03`** — L2 Logistic Regression (`C = 1.0`, `class_weight = "balanced"`), Word `(1, 2)` only, uncalibrated, fixed threshold `0.500` (baseline comparator).

## Decision

Freeze **`EXP-10`** (`model.joblib` SHA-256 `3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378`, frozen decision threshold `0.335`, nested sigmoid calibration, `confidenceCalibrated = true`) as the **final v1 classical NLP model** for CivicLens.

## Rationale & Holdout Verification

1. **Pre-unlock evidence:** `EXP-10` led full `dev.csv` (`F1 = 0.6509`, `Macro-F1 = 0.7942`, paired `+0.0622 [+0.0225, +0.1044]` over `EXP-03`), tied `EXP-08` atop `dev-55` IPW Human Consensus (`F1 = 0.7429`, `κ = 0.7053`), and ranked #1 across every human reference arm and primary IPW metric on zero-leakage `train-OOF-205` (including a statistically significant `+0.0365 [+0.0069, +0.0626]` IPW PR-AUC gain over `EXP-08`).
2. **One-shot holdout confirmation (`test.csv`, `n = 1,810`):**
   - `EXP-10` achieved **`0.6784` Actionable F1** (`[0.6278, 0.7234]`), **`0.8092` Macro-F1** (`[0.7812, 0.8353]`), **`0.7015` PR-AUC**, **`0.9301` ROC-AUC**, **`0.0674` Brier**, and **`0.0200` 10-bin ECE** — ranking #1 on Actionable F1, Macro-F1, Precision (`0.6391`), and ECE, with statistically significant paired gains over baseline `EXP-03` (`Δ F1 = +0.0471 [+0.0145, +0.0780]`, `Δ Macro-F1 = +0.0390 [+0.0189, +0.0581]`, `Δ PR-AUC = +0.0349 [+0.0058, +0.0612]`).
   - **Clean-holdout sensitivity (`n = 1,560`, `285` clusters, excluding `250` legacy v1 / shared-URL / near-duplicate rows):** Virtually invariant (`F1 = 0.6763`, `Macro-F1 = 0.8084`, `Brier = 0.0670`).
   - **`test-40` human-annotated subgroup (`n = 40`, `30` clusters):** `86.84%` agreement (`κ = 0.7368`, `F1 = 0.8718`, `PR-AUC = 0.9567` raw; `F1 = 0.6517`, `PR-AUC = 0.8328`, `Brier = 0.0667` IPW) against Human Consensus (`n = 38`).

## Consequences

- `EXP-10`'s frozen checkpoint, normalization parity (`normalize.py`), calibrated probabilities, and threshold `0.335` become the target artifact for **Stage 5 — Inference/API Integration** once authorized.
- `test.csv` and `test-40` are now spent as a one-shot holdout; any future model family (e.g., transformer fine-tuning) must be validated on a **newly collected independent holdout**, never re-selected on `test.csv`.
- Binary model artifacts remain stored outside public Git and are verified by SHA-256 on load.
