# Research experiments

Use this directory for reproducible study protocols, experiment notes, and summaries that are approved to share. Reusable training and evaluation code belongs in the [NLP engine](../components/nlp-engine/README.md).

Record the dataset release, split assignment, label provenance, preprocessing, model configuration, random seeds, metrics, and limitations. The [dataset repository](https://github.com/edisonmalasan/nlp-data) remains the source of the existing corpus. Keep restricted data and generated research artifacts in approved storage.

The proposed first comparison uses the same Facebook split for the baseline and the cue-augmented model. Tune with training and development data, and reserve test for final scoring. An independent label audit would help distinguish genuine improvements from agreement with the original cue-based annotation process. See the [testing guidelines](../docs/testing.md).

## Recorded studies & exploratory summaries

| Record | Scope | Status |
| --- | --- | --- |
| [Structured retrieval study](facebook-structured-retrieval.md) | Browser collector latency and structured-access feasibility | Feasibility study |
| [DEV-T005C exploratory baselines](dev-t005c-exploratory-baselines.md) ([JSON summary](dev-t005c-baseline-summary.json)) | `EXP-00`–`EXP-03` majority and TF-IDF + Logistic Regression runs on `dev.csv` (`test.csv` locked) | Exploratory / provisional (`authoritative: false`) |
| [DEV-T006B model optimization](dev-t006-model-optimization.md) ([JSON summary](dev-t006-optimization-summary.json)) | `EXP-04`–`EXP-13` Word+`char_wb` features, classical linear/NB/ensemble models, OOF calibration & thresholding, paired bootstrap & error analysis on `dev.csv` (`test.csv` locked) | Exploratory / provisional (`authoritative: false`) |
| [Stage 3A human-reference validation](stage-3a-human-reference-validation.md) ([JSON summary](stage-3a-human-reference-summary.json)) | Pre-lock human-reference diagnostics (`EXP-10`, `EXP-08`, `EXP-03`) on `dev-55` (selection-exposed) and `train-OOF-205` (strictly nested OOF) against Carl, Krenz, Human Consensus & Dataset (`test.csv` / `test-40` locked) | Diagnostic / pre-lock (`authoritative: false`) |
| [Stage 4 final holdout evaluation](stage-4-final-holdout-evaluation.md) ([JSON summary](stage-4-final-holdout-summary.json)) | One-shot holdout evaluation of frozen `EXP-10` (`t = 0.335`) and comparators (`EXP-08`, `EXP-03`) on full `test.csv` (`n = 1,810`), clean-holdout sensitivity (`n = 1,560`), and `test-40` human subgroup (`n = 40`) | Final one-shot holdout (`EXP-10` frozen, [ADR 0008](../docs/decisions/0008-final-nlp-model-selection.md)) |
| [Stage 7 end-to-end QA sign-off](stage-7-e2e-qa-signoff.md) | Cross-component E2E matrix (`232` automated tests + live `EXP-10` loopback smoke), security/packaging/history audit, manual Chrome smoke checklist, and merge-to-`main` readiness | QA PASS — merge-ready (awaiting owner approval) |
