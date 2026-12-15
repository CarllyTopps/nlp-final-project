# DEV-T005C: Exploratory `dev.csv`-Only Baseline Experiments

> [!IMPORTANT]
> **Exploratory / non-authoritative run (`authoritative: false`).** All results below evaluate baseline models strictly on natural-prevalence `dev.csv` (`1,811` comments) using provisional derived training views. **`test.csv` remained hard-locked (`allow_test=False`, `test_split_accessed: false`)** throughout every run and was never loaded, tuned against, or scored. The designated 300-comment human-annotated sample is distinct from the remaining corpus, is not flagged at row level inside `training.zip`, and is **not** used as an independent holdout here. Do not cite these numbers as formal research benchmarks or production performance claims.

Machine-readable companion summary: [dev-t005c-baseline-summary.json](dev-t005c-baseline-summary.json).

---

## 1. Provenance & Reproducibility

### Code & Runtime Environment

| Property | Recorded Value |
| --- | --- |
| CivicLens branch & commit | `feat/nlp-engine` · `d3915afbf92d885fa8c5645b3bfd80ca0246f6ad` *(no tracked files modified during runs)* |
| Package | `civiclens-nlp==0.1.0` ([components/nlp-engine](../components/nlp-engine/README.md)) |
| Normalization contract | `civiclens-v2-parity-1` (`comment_text_norm`-only feature boundary; 33 non-modeling columns blocked) |
| Python runtime | `3.14.2` (isolated virtual environment, binary wheels locked in [requirements-lock.txt](../components/nlp-engine/requirements-lock.txt)) |
| Locked core packages | `numpy==2.5.5`, `scipy==1.18.1`, `pandas==3.1.2`, `scikit-learn==1.10.0`, `joblib==1.6.0`, `pytest==9.2.0` |
| Random seed | `42` (all trainers, CV splitters, and bootstrap resamplers) |
| Label encoding | `1` = `actionable` (`pos_label=1`), `0` = `other` |
| Decision threshold | `0.50` (untuned fixed default across `EXP-00`–`EXP-03`) |

### Dataset Provenance

| Artifact | Size (bytes) | SHA-256 | Notes |
| --- | ---: | --- | --- |
| External `training.zip` archive | 2,281,362 | `2ee54eb2df7ca8089ffc5587da871d8e3b2b92ab2e32edf8ed2470c5639116fc` | Loaded strictly in memory outside Git |
| `train_natural.csv` (`8,452` rows; `1,248` pos / `7,204` neg) | 18,152,205 | `5403b9f59b725e094726f95ca8fa1bd2a833a5fe6f7ce9fe389b9ea9c624a7b9` | Byte-identical to `edisonmalasan/nlp-data@d81a00b` |
| `train_balanced.csv` (`2,496` rows; `1,248` pos / `1,248` neg) | 5,545,224 | `e1f63c2145ee2228bad37600c44b769d93ff551c5c0fa675b3a829889a102921` | Byte-identical to `d81a00b` (deterministic seed-42 subset) |
| `dev.csv` (`1,811` rows; `267` pos / `1,544` neg) | 3,664,791 | `7263a90c62b5d44263140919b172ad760ca73e4ab4d4c910b0756b3e4f5cb41c` | Byte-identical to `d81a00b` (natural prevalence `14.74%`) |
| `test.csv` (`1,810` rows — **locked, never parsed**) | 3,791,807 | `55de8e947a1591f6ae6d8cbf1c620ba6b9be3e1fe4cc92f4c20a00a69c31d748` | Hashed for provenance only; `test_split_accessed: false` |
| Upstream `dataset_v2.csv` (`d81a00b`, LF reference) | — | `0e79993b98be8bb4e603b56e16bf426184929843553cc1854eba2ffae2ba4d22` | Pinned upstream commit `d81a00bff12c14c3b5943aaca733adf3e87b51cd` |
| Stale `manifest.json` `source_sha256` | — | `addafed05d139bb21d0281972e3fb32645233e44a6e3d0c6aca416adf8083c6b` | Matches CRLF-reserialized `6193b4d` prior to 136 verification flag edits in `81356d64` |

### External Checkpoints (Stored Outside Git)

All model checkpoints (`model.joblib` + `metadata.json`) reside in external storage outside the Git repository and passed both SHA-256 verification and bit-identical reload parity checks (`atol=1e-12` over 5 synthetic probes).

| Run | Model & Training View | Train Rows (Posts) | Vocab Size | `model.joblib` Bytes | `model.joblib` SHA-256 | Reload Parity | `test_split_accessed` |
| --- | --- | ---: | ---: | ---: | --- | --- | --- |
| **EXP-00** | `DummyClassifier(most_frequent)` on `train_natural` | 8,452 (470) | 19,956 *(unused)* | 183,373 | `86d8eb5a69150072c0bed1f20ee7bf15d9d7142c3636c3f5798ba35010e85bb7` | PASS | `false` |
| **EXP-01** | Word TF-IDF `(1, 2)` + L2 LR (`C=1.0`, unweighted) on `train_balanced` | 2,496 (347) | 9,047 | 142,004 | `1d81a5d93a0b8ee75fde078066c60e8a1ea7b96daf4052b0548bdad75f7765e0` | PASS | `false` |
| **EXP-02** | Word TF-IDF `(1, 2)` + L2 LR (`C=1.0`, unweighted) on `train_natural` | 8,452 (470) | 19,956 | 321,426 | `51a3cebb4bc0dd6e53ec6de9df1ab4c70d1a460fbf8524b0696d61ac1b34ee60` | PASS | `false` |
| **EXP-03** | Word TF-IDF `(1, 2)` + L2 LR (`C=1.0`, `class_weight="balanced"`) on `train_natural` | 8,452 (470) | 19,956 | 321,406 | `ad3f8acbde3251281b985a51c9d68c7d6ae181688bf9e9469525efbfe290fac6` | PASS | `false` |

Common vectorizer settings across `EXP-01`–`EXP-03`: placeholder-safe tokenizer (`<URL>`, `<USER>`, `<EMAIL>`, `<PHONE>`, `<NUM>`, `<NAME>` preserved as atomic tokens distinct from plain words), `ngram_range=(1, 2)`, `min_df=2`, `max_df=0.95`, `sublinear_tf=True`, `solver="lbfgs"`, `max_iter=1000`.

---

## 2. Natural-Prevalence `dev.csv` Results (`n = 1,811`: `267` Actionable / `1,544` Other; `14.74%` Positive)

### Primary Comparison Table

| Metric | EXP-00 (`Majority`) | EXP-01 (`Balanced` 2,496) | EXP-02 (`Natural Unweighted`) | EXP-03 (`Natural Weighted`) |
| --- | ---: | ---: | ---: | ---: |
| **Actionable (`1`) Precision** | `0.0000` | `0.3830` | **`0.7865`** | `0.4718` |
| **Actionable (`1`) Recall** | `0.0000` | **`0.8277`** | `0.2622` | `0.7828` |
| **Actionable (`1`) F1** | `0.0000` | `0.5237` | `0.3933` | **`0.5887`** |
| **Actionable (`1`) Support** | `267` | `267` | `267` | `267` |
| **Other (`0`) Precision** | `0.8526` | **`0.9627`** | `0.8856` | `0.9576` |
| **Other (`0`) Recall** | `1.0000` | `0.7694` | **`0.9877`** | `0.8484` |
| **Other (`0`) F1** | `0.9204` | `0.8553` | **`0.9339`** | `0.8997` |
| **Other (`0`) Support** | `1,544` | `1,544` | `1,544` | `1,544` |
| **Macro-F1** | `0.4602` | `0.6895` | `0.6636` | **`0.7442`** |
| **Weighted-F1** | `0.7847` | `0.8064` | **`0.8542`** | `0.8539` |
| **Accuracy** *(secondary — skewed by 85.3% majority class)* | `0.8526` | `0.7780` | **`0.8807`** | `0.8388` |
| **PR-AUC (`average_precision_score`)** | `0.1474` | `0.5764` | `0.6277` | **`0.6347`** |
| **ROC-AUC** | `0.5000` | `0.8829` | `0.9002` | **`0.9048`** |
| **Brier Score** *(lower is better; uncalibrated)* | `0.1474` | `0.1668` *(prior-shifted)* | **`0.0844`** | `0.1194` *(weight-shifted)* |
| **Predicted Positive Rate** *(true = `14.74%`)* | `0.00%` (`-14.74pp`) | `31.86%` (`+17.12pp`) | `4.91%` (`-9.83pp`) | `24.46%` (`+9.72pp`) |
| **Confusion Matrix (`TN` / `FP` / `FN` / `TP`)** | `1,544 / 0 / 267 / 0` | `1,188 / 356 / 46 / 221` | `1,525 / 19 / 197 / 70` | `1,310 / 234 / 58 / 209` |

### Post-Clustered Bootstrap 95% Confidence Intervals (`dev.csv`, `344` Canonical Post Clusters, `1,000` Resamples, Seed `42`)

| Run | Actionable F1 95% CI | Actionable Precision 95% CI | Actionable Recall 95% CI | Macro-F1 95% CI | PR-AUC 95% CI |
| --- | --- | --- | --- | --- | --- |
| **EXP-00** | `[0.0000, 0.0000]` | `[0.0000, 0.0000]` | `[0.0000, 0.0000]` | `[0.4534, 0.4669]` | `[0.1242, 0.1703]` |
| **EXP-01** | `[0.4699, 0.5693]` | `[0.3313, 0.4304]` | `[0.7729, 0.8760]` | `[0.6580, 0.7166]` | `[0.4931, 0.6603]` |
| **EXP-02** | `[0.3082, 0.4699]` | `[0.6699, 0.8889]` | `[0.1958, 0.3294]` | `[0.6200, 0.7037]` | `[0.5469, 0.7045]` |
| **EXP-03** | `[0.5374, 0.6345]` | `[0.4201, 0.5239]` | `[0.7298, 0.8328]` | `[0.7161, 0.7708]` | `[0.5556, 0.7095]` |

### Internal Train-Only 5-Fold Post-Grouped CV (`StratifiedGroupKFold`, Grouped by Canonical `post_url`/`post_id`)

| Run | Train View (Prior) | CV Actionable P (mean ± sd) | CV Actionable R (mean ± sd) | CV Actionable F1 (mean ± sd) | CV Macro-F1 (mean ± sd) | CV PR-AUC (mean ± sd) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **EXP-01** | `train_balanced` (`50.0%` artificial prior) | `0.7722 ± 0.0215` | `0.8357 ± 0.0046` | `0.8025 ± 0.0122` | `0.7937 ± 0.0164` | `0.8681 ± 0.0169` |
| **EXP-02** | `train_natural` (`14.8%` natural prior) | `0.7794 ± 0.0428` | `0.2640 ± 0.0227` | `0.3942 ± 0.0298` | `0.6639 ± 0.0157` | `0.6251 ± 0.0270` |
| **EXP-03** | `train_natural` (`14.8%` natural prior) | `0.4982 ± 0.0331` | `0.7595 ± 0.0179` | `0.6013 ± 0.0282` | `0.7548 ± 0.0184` | `0.6295 ± 0.0273` |

---

## 3. `dev.csv` Slice Diagnostics (Raw Denominators Included)

### Language Slices (`eng`: `537` [`53` pos, `9.87%`]; `fil`: `653` [`70` pos, `10.72%`]; `mixed`: `621` [`144` pos, `23.19%`])

| Slice (`n`, `pos`/`neg`) | EXP-01 (P / R / F1 / PR-AUC) | EXP-02 (P / R / F1 / PR-AUC) | EXP-03 (P / R / F1 / PR-AUC) |
| --- | --- | --- | --- |
| `eng` (`537`: `53` / `484`) | `0.4144` / `0.8679` / `0.5610` / `0.6177` | `0.8333` / `0.1887` / `0.3077` / `0.6832` | `0.5185` / `0.7925` / **`0.6269`** / **`0.7011`** |
| `fil` (`653`: `70` / `583`) | `0.3207` / `0.8429` / `0.4646` / `0.5717` | `0.7407` / `0.2857` / `0.4124` / **`0.5993`** | `0.4355` / `0.7714` / **`0.5567`** / `0.5979` |
| `mixed` (`621`: `144` / `477`) | `0.4113` / `0.8056` / `0.5446` / `0.6017` | `0.8000` / `0.2778` / `0.4124` / `0.6482` | `0.4748` / `0.7847` / **`0.5916`** / **`0.6575`** |

### Provenance (`adjudicated_by`), Token Length & Agency Novelty Slices

| Slice (`n`, `pos`/`neg`) | Small Slice? | EXP-01 (P / R / F1 / PR-AUC) | EXP-02 (P / R / F1 / PR-AUC) | EXP-03 (P / R / F1 / PR-AUC) |
| --- | --- | --- | --- | --- |
| `adjudicated_by=llm_adjudicator` (`1,716`: `255` / `1,461`) | No | `0.3814` / `0.8196` / `0.5205` / `0.5689` | `0.7738` / `0.2549` / `0.3835` / `0.6178` | `0.4668` / `0.7725` / **`0.5820`** / **`0.6242`** |
| `adjudicated_by=auto_annotator` (`95`: `12` / `83`) | **Yes** | `0.4138` / `1.0000` / `0.5854` / `0.8842` | `1.0000` / `0.4167` / `0.5882` / **`0.9243`** | `0.5714` / `1.0000` / **`0.7273`** / `0.9177` |
| `token_length > 5` (`1,242`: `237` / `1,005`) | No | `0.3925` / `0.8397` / `0.5349` / `0.6133` | `0.8551` / `0.2489` / `0.3856` / `0.6719` | `0.4807` / `0.7890` / **`0.5974`** / **`0.6788`** |
| `token_length <= 5` (`569`: `30` / `539`) | No | `0.3143` / `0.7333` / `0.4400` / `0.4539` | `0.5500` / `0.3667` / `0.4400` / `0.5036` | `0.4074` / `0.7333` / **`0.5238`** / **`0.5217`** |
| `source_page=seen_in_train` (`1,765` nat / `1,764` bal; `267` pos) | No | `0.3898` / `0.8277` / `0.5300` / `0.5802` | `0.7865` / `0.2622` / `0.3933` / `0.6305` | `0.4761` / `0.7828` / **`0.5921`** / **`0.6371`** |
| `source_page=unseen_in_train` (`46` nat / `47` bal; `0` pos) | **Yes** (`0` pos) | `10 / 47` FP (`21.28%` FPR); PR-AUC N/A | **`0 / 46` FP (`0.00%` FPR)**; PR-AUC N/A | `4 / 46` FP (`8.70%` FPR); PR-AUC N/A |

*(Additional small-slice reference counts in `dev.csv`: `stratum=invites` has `40` rows with `0` actionable [`EXP-01`: 4 FP, `EXP-02`: 0 FP, `EXP-03`: 4 FP]; `verification=human_verified` has `23` legacy v1 rows [`6` actionable, `17` other] — small-slice warning active, and reflects legacy v1 flag relabeling rather than the 300-comment v2 sample.)*

---

## 4. Technical Interpretation & Key Takeaways

1. **Full natural training with class weighting (`EXP-03`) outperforms undersampling (`EXP-01`) across aggregate and language metrics.**
   - Retaining all `7,204` negative examples (`+123` training posts, vocabulary `9,047 → 19,956`) cuts `dev.csv` false positives by **34.3%** (`356 → 234`, `122` fewer false alarms) at a cost of `12` true positives (`221 → 209`).
   - Result: Actionable F1 rises **`+6.50pp`** (`0.5237 → 0.5887`), Actionable Precision rises **`+8.88pp`** (`0.3830 → 0.4718`), Macro-F1 rises **`+5.47pp`** (`0.6895 → 0.7442`), and PR-AUC rises **`+5.83pp`** (`0.5764 → 0.6347`). Marginal post-clustered 95% CIs on `EXP-03` vs `EXP-01` slightly overlap on Actionable F1 (`[0.5374, 0.6345]` vs `[0.4699, 0.5693]`), PR-AUC (`[0.5556, 0.7095]` vs `[0.4931, 0.6603]`), and by `0.0005` on Macro-F1 (`[0.7161, 0.7708]` vs `[0.6580, 0.7166]`).
   - **Erratum (2026-12-15):** The original prose in this bullet inaccurately stated that the marginal Macro-F1 95% CIs were non-overlapping; in fact `[0.6580, 0.7166]` and `[0.7161, 0.7708]` overlap by `0.0005`. Because both models are evaluated on the same `344` canonical `dev.csv` post clusters, we compared them using a paired post-cluster bootstrap (`EXP-03 − EXP-01`, `1,000` cluster resamples, resampling resolution `1/1,000 = 0.001`, seed `42`, `test_split_accessed: false`), with the following exploratory differences in favor of `EXP-03` on most metrics. Actionable F1 `Δ = +0.0650` (95% CI `[+0.0392, +0.0902]`, two-sided `p < 0.001`), Macro-F1 `Δ = +0.0547` (95% CI `[+0.0377, +0.0721]`, `p < 0.001`), PR-AUC `Δ = +0.0583` (95% CI `[+0.0295, +0.0894]`, `p < 0.001`), Actionable Precision `Δ = +0.0888` (95% CI `[+0.0653, +0.1121]`, `p < 0.001`), Brier `Δ = -0.0475` (95% CI `[-0.0513, -0.0439]`, `p < 0.001`), with Actionable Recall `Δ = -0.0449` (95% CI `[-0.0817, -0.0117]`, `p = 0.006`). All `EXP-00`–`EXP-03` numerical results remain unchanged.
   - On unseen agencies (`0` actionable rows in `dev`), `EXP-03` more than halves the false-positive rate relative to `EXP-01` (`21.28% → 8.70%`).

2. **Balanced CV metrics (`EXP-01`) cannot be compared directly to natural-prevalence evaluation.**
   - Inside `train_balanced` 5-fold CV (artificial `50.0%` prior), `EXP-01` reports Actionable F1 `0.8025` and PR-AUC `0.8681`, which drop sharply to `0.5237` and `0.5764` on natural-prevalence `dev.csv`.
   - In contrast, 5-fold post-grouped CV on `train_natural` tracks natural `dev.csv` closely (`EXP-02` CV PR-AUC `0.6251 ± 0.0270` vs `dev` `0.6277`; `EXP-03` CV PR-AUC `0.6295 ± 0.0273` vs `dev` `0.6347`, CV Actionable F1 `0.6013 ± 0.0282` vs `dev` `0.5887`).

3. **Calibration and prior shift require explicit handling before exposing confidence scores (`confidenceCalibrated=false`).**
   - `EXP-02` (unweighted `train_natural`) achieves the lowest Brier score (`0.0844`) and high precision (`0.7865`), but at the fixed `0.50` threshold predicts actionable on only `4.91%` of `dev` (recall `0.2622`).
   - **Both `EXP-01` and `EXP-03` shift raw probabilities upward** relative to the `14.74%` natural prevalence: `EXP-01` (undersampling) shifts predicted rate to `31.86%` (`+17.12pp`) with Brier `0.1668` (worse than the `0.1474` majority-class floor); `EXP-03` (`class_weight="balanced"`) shifts predicted rate to `24.46%` (`+9.72pp`) with Brier `0.1194`.
   - Because `EXP-02` (`PR-AUC 0.6277`, `Brier 0.0844`) and `EXP-03` (`PR-AUC 0.6347`, `Brier 0.1194`) achieve very similar ranking quality, a natural next exploratory step (`EXP-04`, pending approval) is threshold selection on `EXP-02` / post-hoc probability calibration (Platt/isotonic on out-of-fold predictions) plus `char_wb` `(3, 5)` n-grams to target Filipino (`fil`) morphological variants (`PR-AUC 0.5979`, lowest among languages) and short comments (`<=5` tokens, `PR-AUC 0.5217`).

4. **Heuristic-rule circularity signal & remaining dataset limitations.**
   - Every text model scores markedly higher on `adjudicated_by=auto_annotator` (`n=95`, `PR-AUC 0.8842–0.9243`) than on `llm_adjudicator` (`n=1,716`, `PR-AUC 0.5689–0.6242`). Any future cue-feature comparison must isolate non-circular linguistic features and continue reporting `auto_annotator` vs `llm_adjudicator` slices separately.
   - Known open limitations remain unchanged: provisional machine-assisted labels across the bulk of the corpus, unlinked row-level flags for the 300-comment human sample, `4` `dev↔test` `post_url` overlaps, `2` `train↔test` word-trigram near-duplicate candidates, `248` legacy v1 test rows inside `test.csv`, post-size skew (`max 209` in train vs `29` in dev/test), and top-level-only training scope (`includeRepliesInAnalysis=false`).
