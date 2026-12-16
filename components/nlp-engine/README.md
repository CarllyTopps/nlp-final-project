# NLP engine

Owns actionable suggestion classification, deterministic Filipino-English text normalization, reproducible model training and evaluation, leak-free OOF calibration and thresholding, statistical model comparison, checkpoint verification, and optional local topic discovery. Source retrieval and browser UI remain in their respective components.

- **Training input:** an external versioned labeled release (`training.zip` or external directory kept outside Git) with verified SHA-256 digests and split integrity.
- **Analysis input:** a validated v1 comment batch (`AnalysisRequest`).
- **Analysis output:** comment classifications and separate topic results conforming to the [shared contracts](../../contracts/README.md) and [analysis-contract.ts](../chrome-extension/app/analysis-contract.ts).

## Package structure (`DEV-T005A` + `DEV-T006A` + `DEV-T008B`)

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
    api.py                       # Loopback-only FastAPI/Uvicorn local inference service (/health, /metadata, /v1/analyze, /v1/topics)
    topics.py                    # Local topic discovery over actionable comments
    cli.py / __main__.py         # `verify-data`, `train-dev`, `compare-runs`, and `serve` CLIs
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

### 4. Local loopback-only FastAPI/Uvicorn inference service (Stage 5, ADR 0002)

Per [ADR 0002](../../docs/decisions/0002-runtime-placement.md) and [ADR 0008](../../docs/decisions/0008-final-nlp-model-selection.md), the local inference service serves a verified external checkpoint (e.g., frozen `EXP-10`) on `127.0.0.1` only. Use the [extension setup](../chrome-extension/README.md#local-classification) to obtain the unpacked extension ID. Generate a unique random URL-safe token in a password manager (at least 16 characters, preferably 32 or more). Use it for this browser session and service process only. Enter it at the hidden prompt so the token stays out of command history. Run from the repository root with the environment installed as above.

```powershell
$secret = Read-Host "Local CivicLens token" -AsSecureString
$env:CIVICLENS_API_TOKEN = [System.Net.NetworkCredential]::new("", $secret).Password
$secret.Dispose()
try {
components/nlp-engine/.venv/Scripts/python.exe -m civiclens_nlp serve `
  --checkpoint-dir "C:\path\to\external\checkpoints\exp-10" `
  --expected-sha256 3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378 `
  --host 127.0.0.1 `
  --port 8765 `
  --allowed-origin "chrome-extension://<your-extension-id>"
} finally {
  Remove-Item Env:CIVICLENS_API_TOKEN -ErrorAction SilentlyContinue
}
```

Keep the terminal open while classifying. Stop the process with Ctrl+C. The cleanup removes the token from this shell. Forget the token in the extension too. Restart with a new secret after exposure or when starting a new session. The extension never starts or installs Python. Only run a trusted local service on the configured port. A metadata check cannot authenticate the process listening there.

**Endpoints:**
- `GET /health` — unauthenticated readiness probe (`status`, `ready`, `modelLoaded`, `schemaVersion`; zero local paths).
- `GET /metadata` — unauthenticated non-sensitive frozen model metadata (`modelId`, `providerVersion`, `normalizationVersion`, `modelSha256`, `decisionThreshold`, `thresholdPolicy`, `calibrationMethod`, `capabilities`, `defaults`, `limits`; zero local paths).
- `POST /v1/analyze` — authenticated via constant-time verified `X-CivicLens-Token: <token>` or `Authorization: Bearer <token>` header (`401` if missing/invalid). Accepts a v1 `AnalysisRequest`, normalizes raw comment text via `normalize_for_inference(..., already_normalized=False)`, classifies with the verified checkpoint, and returns a v1 `AnalysisResult` (`topics.status = "unavailable"`).

**Security & operational limits:**
- **Loopback only:** The service rejects every bind host except `127.0.0.1`, including `localhost` and IPv6 aliases.
- **Strict CORS allowlist:** Explicit `chrome-extension://<id>` origins only (per ADR 0002); wildcard `*` and web origins are rejected and `allow_credentials` is always `false`.
- **Fail-closed integrity:** Every startup verifies `model.joblib` SHA-256 against `metadata.json` and, when set, `--expected-sha256`.
- **Bounded payloads:** Defaults to `max_body_bytes = 1_048_576` (1 MiB, enforced on both `Content-Length` and streamed bytes → `413`), `max_comments = 1_000` (`413`), and `max_comment_chars = 10_000` (`422`). Invalid JSON returns `400`; contract violations return `422`.
- **Zero PII / retention:** Uvicorn access logging is disabled (`access_log=False`, `log_level="warning"`), responses set `Cache-Control: no-store`, and no comment text, token, or local filesystem path is echoed in logs or HTTP error bodies.

#### Optional local topic discovery

Topics are off by default. The base lockfile excludes the optional `topics` dependencies in [pyproject.toml](pyproject.toml). From the repository root, install them in a compatible environment with `python -m pip install -e "components/nlp-engine[topics]"`. Supply a trusted local Sentence Transformers model separately. Append `--enable-topics --embedding-model-dir "<local-model-directory>"` to the authenticated `serve` example above. To pin the embedding directory, add `--embedding-expected-sha256 <trusted-manifest-digest>` using the [directory digest format](src/civiclens_nlp/topics.py).

`GET /metadata` reports `topics.enabled` and `topics.providerVersion`. The flag indicates configuration only. The service loads the embedding model on demand from local files. Send only already-classified actionable comments to `POST /v1/topics` with the same authentication and limits as `/v1/analyze`. Use opaque references, which are returned to the caller.

```json
{"schemaVersion":1,"postRef":"p1","actionableComments":[{"commentRef":"c1","text":"Please clear the drainage canal."}]}
```

With Topics enabled, this example returns `insufficient_input`. Discovery requires at least ten distinct usable suggestions and may still find no supported groups. A disabled or missing provider returns `unavailable` for a sufficient batch. Processing failures can return `failed`. Only `available` contains groups. The separate request leaves `/v1/analyze` unchanged. Topic quality remains unvalidated and the extension UI stays hidden.

## Governance & evaluation boundaries

- **Exploratory vs formal evaluation:** The `v2` derived training package (`authoritative: false`) is suitable for exploratory `dev.csv` development only; it is not a final research release and does not embed row-level human-verification decisions for the 300-comment sample.
- **Holdout protection.** Both `train-dev` and `compare-runs` set `allow_test=False`. The loader hashes archive members for provenance and leaves `test.csv` undecoded, unparsed and unscored. OOF calibration (`sigmoid`/`isotonic`) and OOF threshold selection (`oof_f1`/`oof_precision_floor`) fit exclusively on train-only post-grouped folds and never inspect `dev.csv`.
- **Honest calibration signaling:** `confidenceCalibrated` is set to `true` ONLY when leak-free OOF calibration is fitted on natural-prevalence `train_natural.csv`. Uncalibrated models and models fitted on undersampled `train_balanced.csv` remain `confidenceCalibrated: false`.
- **Data & artifact hygiene:** Never extract restricted CSVs or write `model.joblib` binaries inside the Git worktree (`save_checkpoint()` refuses targets inside the active project or non-home Git worktrees by default). Shareable aggregate summaries belong under [experiments](../../experiments/README.md).
- **Open Phase 6 items:** Topic quality validation, cue-feature circularity ablations, reply analysis policy (`includeRepliesInAnalysis` defaults to `false`), and comprehensive end-to-end browser QA remain outside this integration.
