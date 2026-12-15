# NLP engine

Owns actionable suggestion classification, deterministic Filipino-English text normalization, reproducible model training and evaluation, checkpoint verification, and (in a later approved phase) topic modeling. Source retrieval and browser UI remain in their respective components.

- **Training input:** an external versioned labeled release (`training.zip` or external directory kept outside Git) with verified SHA-256 digests and split integrity.
- **Analysis input:** a validated v1 comment batch (`AnalysisRequest`).
- **Analysis output:** comment classifications (and future topics) conforming to the [shared contracts](../../contracts/README.md) and [analysis-contract.ts](../chrome-extension/app/analysis-contract.ts).

## Package structure (`DEV-T005A` foundation)

```text
components/nlp-engine/
  pyproject.toml                 # Package metadata & console script `civiclens-nlp`
  requirements-lock.txt          # Pinned Python 3.14.2 binary wheel lockfile
  src/civiclens_nlp/
    schema.py                    # 34-column contract, pos_label=1, 33-col FORBIDDEN_FEATURE_COLS blocklist
    loader.py                    # In-memory ZIP/dir loader (keep_default_na=False), SHA-256 checks, allow_test=False lock
    integrity.py                 # Sanitized aggregate integrity, leakage, seed-42 & trigram near-dup audit
    normalize.py                 # Deterministic normalize_text + scrub_text parity with dataset_v2 & anti-double-norm guard
    features.py                  # Placeholder-safe TF-IDF vectorizer (<URL>/<USER>/<EMAIL>/<PHONE>/<NUM>/<NAME> atomic)
    config.py                    # Frozen deterministic ExperimentConfig dataclasses & JSON serialization
    train.py                     # Majority & L2 Logistic Regression trainers + post-grouped StratifiedGroupKFold CV
    evaluate.py                  # Natural-prevalence metrics, PR-AUC, Brier/calibration shift, slices, post-clustered CIs
    artifacts.py                 # External-only checkpoint serializer (model.joblib + metadata.json) with reload parity check
    predict.py                   # Pure batch inference mapper aligned with analysis-contract.ts (confidenceCalibrated=false)
    cli.py / __main__.py         # `verify-data` and `train-dev` CLIs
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

Run the full synthetic component test suite (no restricted data or network access required):

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m pytest -v
```

## CLI usage

### 1. Read-only dataset integrity audit (in memory, zero scoring)

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp verify-data `
  --source "C:\path\to\external\training.zip"
```

Emits sanitized aggregate JSON only (zero raw comment text, private IDs, or URLs), verifying schemas, manifest counts, cryptographic digests (including stale upstream `source_sha256` flagging), seed-42 `train_balanced` reproduction, cross-split `post_url` straddling, placeholder-stripped duplicates, word-trigram near-duplicates (`>=8` tokens, Jaccard `>=0.85`), and normalization parity.

### 2. Exploratory `dev.csv`-only baseline training (`test.csv` hard-locked)

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp train-dev `
  --source "C:\path\to\external\training.zip" `
  --out-dir "C:\path\to\external\checkpoints\exp-01" `
  --train-view train_balanced `
  --model-type logreg `
  --seed 42
```

## Governance & evaluation boundaries

- **Exploratory vs formal evaluation:** The `v2` derived training package (`authoritative: false`) is suitable for exploratory `dev.csv` baselines only; it is not a final research release and does not embed row-level human-verification decisions for the 300-comment sample.
- **Hard `test.csv` lock:** `load_training_bundle()` defaults to `allow_test=False` and `train-dev` never parses or accesses `test.csv`. Single-shot final test evaluation requires separate explicit owner and research approval.
- **Data & artifact hygiene:** Never extract restricted CSVs or write `model.joblib` binaries inside the Git worktree (`save_checkpoint()` refuses targets inside a Git repository by default). Shareable aggregate experiment summaries belong under [experiments](../../experiments/README.md).
- **Open Phase 6 items:** Topic modeling, cue-feature circularity ablations, probability calibration (`confidenceCalibrated` remains `false`), reply analysis policy (`includeRepliesInAnalysis` defaults to `false`), and inference runtime placement remain open pending approval.
