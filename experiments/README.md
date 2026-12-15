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
