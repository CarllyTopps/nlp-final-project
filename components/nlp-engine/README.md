# NLP engine

Owns actionable suggestion classification, deterministic Filipino-English text normalization, reproducible model training and evaluation, leak-free OOF calibration and thresholding, statistical model comparison, checkpoint verification, and (in a later approved phase) topic modeling. Source retrieval and browser UI remain in their respective components.

- **Training input:** an external versioned labeled release (`training.zip` or external directory kept outside Git) with verified SHA-256 digests and split integrity.
- **Analysis input:** a validated v1 comment batch (`AnalysisRequest`).
- **Analysis output:** comment classifications (and future topics) conforming to the [shared contracts](../../contracts/README.md) and [analysis-contract.ts](../chrome-extension/app/analysis-contract.ts).

## Package structure (`DEV-T005A` + `DEV-T006A`)

```text
components/nlp-engine/
  pyproject.toml                 # Package metadata & console script `civiclens-nlp`
  requirements-lock.txt          # Pinned Python 3.14.2 binary wheel lockfile
  src/civiclens_nlp/
    schema.py                    # 34-column contract, pos_label=1, 33-col FORBIDDEN_FEATURE_COLS blocklist
    loader.py                    # In-memory ZIP/dir loader (keep_default_na=False), size cap, SHA-256, allow_test=False lock
    integrity.py                 # Sanitized aggregate integrity, leakage, seed-42 & trigram near-dup audit
    normalize.py                 # Deterministic normalize_text + scrub_text parity with dataset_v2 & anti-double-norm guard
    features.py                  # Placeholder-safe TF-IDF (`word`, `char_wb`, `word_and_char` FeatureUnion with weights)
    config.py                    # Frozen ExperimentConfig dataclasses (feature modes, model families, OOF calibration/thresholds)
    train.py                     # Majority, LogReg, LinearSVC, SGD (log/huber), ComplementNB, calibrated ensemble + OOF cal/threshold
    evaluate.py                  # Metrics, PR-AUC, ECE/reliability bins, PR sweep, paired cluster bootstrap diff, sanitized errors
    artifacts.py                 # External-only checkpoint serializer (model.joblib + metadata.json) with reload parity check
    predict.py                   # Pure batch inference mapper aligned with analysis-contract.ts (honest confidenceCalibrated)
    cli.py / __main__.py         # `verify-data`, `train-dev`, and `compare-runs` CLIs
  tests/                         # Strictly synthetic unit tests (zero live/restricted comments)
```

## Isolated Python 3.14.2 setup

Create the gitignored virtual environment and install locked binary wheels without source compilation:

```powershell
python -m venv components/nlp-engine/.venv
components/nlp-engine/.venv/Scripts/python.exe -m pip install --only-binary=:all: -r components/nlp-engine/requirements-lock.txt
components/nlp-engine/.venv/Scripts/python.exe -m pip install --no-deps --no-build-isolation -e components/nlp-engine
```

## Synthetic unit tests

Run both the component unit tests and shared cross-component NLP QA tests (no restricted data or network access required):

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m pytest components/nlp-engine/tests tests/nlp -v
```

## CLI usage

### 1. Read-only dataset integrity audit (in memory, zero scoring)

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp verify-data --no-test `
  --source "C:\path\to\external\training.zip"
```

Keep `--no-test` enabled during optimization. Omitting it includes the test split in the integrity audit. The command emits sanitized aggregate JSON only (zero raw comment text, private IDs, or URLs), verifying schemas, manifest counts, cryptographic digests (including stale upstream `source_sha256` flagging), seed-42 `train_balanced` reproduction, cross-split `post_url` straddling, placeholder-stripped duplicates, word-trigram near-duplicates (`>=8` tokens, Jaccard `>=0.85`), and normalization parity.

### 2. Exploratory `dev.csv`-only training, OOF calibration & thresholding (`test.csv` hard-locked)

Supports `word`, `char_wb`, and `word_and_char` placeholder-safe TF-IDF modes; model families (`majority`, `logreg`, `linear_svm`, `sgd_log`, `sgd_huber`, `complement_nb`, `calibrated_ensemble`); class weighting (`none`, `balanced`, or custom `--pos-weight`); leak-free train-only post-grouped OOF calibration (`sigmoid` or `isotonic`); and train-only OOF threshold selection (`fixed`, `oof_f1`, or `oof_precision_floor`):

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp train-dev `
  --source "C:\path\to\external\training.zip" `
  --out-dir "C:\path\to\external\checkpoints\exp-candidate" `
  --train-view train_natural `
  --feature-mode word_and_char `
  --char-ngram-range 3,5 `
  --char-min-df 3 `
  --experiment-id EXP-10 `
  --model-type linear_svm `
  --c-value 0.25 `
  --class-weight none `
  --expected-zip-sha256 2ee54eb2df7ca8089ffc5587da871d8e3b2b92ab2e32edf8ed2470c5639116fc `
  --cv-folds 5 `
  --bootstrap 1000 `
  --calibration sigmoid `
  --threshold-policy oof_f1 `
  --oof-folds 5 `
  --seed 42
```

Use a fresh external output directory for each reproduction. The example above reproduces the EXP-10 configuration. With `--config`, pass a JSON file containing only the chosen run’s `config` object. The saved `decision_threshold` is the result of the training-fold search, while `config.threshold` is the fixed-policy default.

### 3. Paired post-cluster bootstrap comparison (`Model B - Model A` on `dev.csv`)

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp compare-runs `
  --source "C:\path\to\external\training.zip" `
  --checkpoint-a "C:\path\to\external\checkpoints\exp-03" `
  --checkpoint-b "C:\path\to\external\checkpoints\exp-candidate" `
  --bootstrap 1000 `
  --seed 42
```

## Governance & evaluation boundaries

- **Exploratory vs formal evaluation:** The `v2` derived training package (`authoritative: false`) is suitable for exploratory `dev.csv` development only; it is not a final research release and does not embed row-level human-verification decisions for the 300-comment sample.
- **Holdout protection.** Both `train-dev` and `compare-runs` set `allow_test=False`. The loader hashes archive members for provenance and leaves `test.csv` undecoded, unparsed and unscored. OOF calibration (`sigmoid`/`isotonic`) and OOF threshold selection (`oof_f1`/`oof_precision_floor`) fit exclusively on train-only post-grouped folds and never inspect `dev.csv`.
- **Honest calibration signaling:** `confidenceCalibrated` is set to `true` ONLY when leak-free OOF calibration is fitted on natural-prevalence `train_natural.csv`. Uncalibrated models and models fitted on undersampled `train_balanced.csv` remain `confidenceCalibrated: false`.
- **Data & artifact hygiene:** Never extract restricted CSVs or write `model.joblib` binaries inside the Git worktree (`save_checkpoint()` refuses targets inside the active project or non-home Git worktrees by default). Shareable aggregate summaries belong under [experiments](../../experiments/README.md).
- **Open Phase 6 items:** Topic modeling, cue-feature circularity ablations, reply analysis policy (`includeRepliesInAnalysis` defaults to `false`), and inference runtime placement remain open pending approval.
