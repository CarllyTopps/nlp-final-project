# Stage 3A — Pre-Lock Human-Reference Validation (`dev-55` & `train-OOF-205`)

> **Diagnostic / Non-Authoritative Status (`authoritative: false`, `test_split_accessed: false`):** This report records Stage 3A pre-lock human-reference **model diagnostics** on `dev-55` (`n = 55`, `47` post clusters; **selection-exposed**) and `train-OOF-205` (`n = 205`, `117` post clusters; **strictly nested 5-fold out-of-fold**, zero in-sample scoring). **`training/test.csv` was never opened or read, and zero model predictions or dataset-label comparisons were computed on `test.csv` or `test-40`.** The `locked-test-40` row in Section 2.2 reports **human-versus-human inter-annotator agreement (`Carl vs Krenz`) only**, computed exclusively from the private human rating files (`thread_CARL_v2.csv`, `thread_KRENZ_v2.csv`) and set-complement ID mapping (`review_id_map_v2.csv` minus `train_natural`/`dev` IDs) — strictly distinct from test-set access or model evaluation. No models were retrained, no hyperparameters or thresholds were tuned, and no checkpoints were modified. All private per-row annotation records, rationales, and binary checkpoints remain strictly outside Git. Machine-readable aggregate results are recorded in [stage-3a-human-reference-summary.json](stage-3a-human-reference-summary.json).

---

## 1. Provenance, Frozen Checkpoints & Safeguards

- **Authoritative dataset archive:** `training.zip` (`SHA-256: 2ee54eb2df7ca8089ffc5587da871d8e3b2b92ab2e32edf8ed2470c5639116fc`; only `train_natural.csv` and `dev.csv` were opened; `test.csv` was **not** opened).
- **Upstream ID mapping:** `edisonmalasan/nlp-data@033d5ce` (`data/processed/v2/review_id_map_v2.csv`, `SHA-256: f0f8a3e569bdef9e5fc1b8fd32674b18d8c8814cc2780172692a5b66eec1f582`).
- **Supplementary private human-reference files (kept outside Git):**
  - `thread_CARL_v2.csv` (`SHA-256: 4922e472b5008ba092d0b04374fe5e5c7ff289faf8da41722006af065ebeee86`, `300` rows)
  - `thread_KRENZ_v2.csv` (`SHA-256: acb43fc3f46732e31bacd75c2c98b42a097249bc06cc488dd8a989b711e6e866`, `300` rows)
- **Frozen candidate checkpoints (SHA-256 verified before scoring `dev-55`; strictly nested in-memory 5-fold OOF parity verified on full `train_natural.csv` `n = 8,452`):**

| Candidate | Classifier & Features | Frozen Threshold | Calibration | Checkpoint SHA-256 (first 16) | Full-Train OOF Parity (`AP` / `F1`) |
|---|---|---:|---|---|---|
| **`EXP-03`** *(Baseline)* | L2 LogReg (`C=1.0`, `class_weight="balanced"`), word `(1,2)` | `0.500` (`fixed`) | None | `ad3f8acbde325128` | `0.6251` / `0.6010` |
| **`EXP-08`** *(Calibration comparator)* | L2 LogReg (`C=1.0`, `class_weight=None`), word `(1,2)` + `char_wb (3,5)` | `0.315` (`oof_f1`) | Nested sigmoid | `b1332508e057de4b` | `0.6659` / `0.6349` (exact match, `|Δ| < 1e-6`) |
| **`EXP-10`** *(Recommended candidate)* | `LinearSVC` (`C=0.25`, `class_weight=None`), word `(1,2)` + `char_wb (3,5)` | `0.335` (`oof_f1`) | Nested sigmoid | `3832f5c2409e3ab8` | `0.6627` / `0.6377` (exact match, `|Δ| < 1e-6`) |

---

## 2. Annotation Integrity & Verified Inter-Annotator Agreement

### 2.1 File & Join Verification
- **Row counts & uniqueness:** `thread_CARL_v2.csv` (`300` rows, `300` unique `review_id`s), `thread_KRENZ_v2.csv` (`300` rows, `300` unique `review_id`s), `review_id_map_v2.csv` (`300` rows, `300` unique `review_id`s).
- **Join integrity:** **`300 / 300`** exact 1-to-1 match across Carl, Krenz, and `review_id_map_v2.csv` (`0` missing IDs, `0` extra IDs, `0` duplicate IDs, `0` invalid labels). All rows carry `task = "actionability"` and `reviewer_role = "human"`.
- **Positive label counts (`ALL-300`):** Carl = `137` actionable / `163` other (`45.67%`); Krenz = `126` actionable / `174` other (`42.00%`).
- **Partition breakdown:** `train_natural.csv` = **`205`**, `dev.csv` = **`55`**, locked `test.csv` = **`40`** (identified by exclusion from `train_natural` and `dev` without opening `test.csv`).

### 2.2 Verified Inter-Annotator Agreement (`Carl vs Krenz`)

| Partition | `n` | Exact Agreement | Cohen's κ | Gwet's AC1 | PABAK | McNemar Exact `p` | 2×2 (`C0K0 / C0K1 / C1K0 / C1K1`) |
|---|---:|---:|---:|---:|---:|---:|---|
| **`ALL-300`** | `300` | **`281 / 300` (`93.67%`)** | **`0.8716`** | `0.8752` | `0.8733` | `0.0192` | `159 / 4 / 15 / 122` |
| **`train-205`** *(raw)* | `205` | `193 / 205` (`94.15%`) | `0.8820` | `0.8841` | `0.8829` | `0.0063` | `107 / 1 / 11 / 86` |
| **`train-205`** *(IPW)* | `205` | `97.61%` | `0.8997` | `0.9687` | `0.9522` | — | *(natural-prior weighted)* |
| **`dev-55`** *(raw)* | `55` | `50 / 55` (`90.91%`) | `0.8014` | `0.8324` | `0.8182` | `1.0000` | `33 / 2 / 3 / 17` |
| **`dev-55`** *(IPW)* | `55` | `92.92%` | `0.7375` | `0.9030` | `0.8583` | — | *(natural-prior weighted)* |
| **`locked-test-40`** *(human-vs-human only; `test.csv` unopened)* | `40` | `38 / 40` (`95.00%`) | `0.9000` | `0.9000` | `0.9000` | `1.0000` | `19 / 1 / 1 / 19` |

- **Clarification on `locked-test-40` IAA row:** This row measures **human-versus-human annotation agreement (`Carl vs Krenz`) only**, using solely the two private rating CSVs and ID exclusion from `train_natural.csv` and `dev.csv` via `review_id_map_v2.csv`. `training/test.csv` was never opened, neither its comment text nor its dataset labels were read, and no model predictions were generated or evaluated on those 40 rows.
- **Confirmation:** Reproduces the documented `281 / 300` (`93.67%`) agreement and Cohen's κ = `0.8716` (`≈ 0.872`) exactly. McNemar's exact test (`p = 0.0192` overall; `p = 0.0063` on `train-205`) reflects a modest directional asymmetry where Carl labels actionable slightly more often than Krenz (`15` vs `4` off-diagonal cases overall).

### 2.3 Human vs Original Dataset Label Agreement (`dev-55` & `train-205` Only)

| Comparison (Raw) | `dev-55` (`n = 55`, consensus `n = 50`) | `train-205` (`n = 205`, consensus `n = 193`) |
|---|---|---|
| **Carl vs Dataset** | `53 / 55` (`96.36%`), κ = `0.9214`, McNemar `p = 1.0000` | `191 / 205` (`93.17%`), κ = `0.8637`, McNemar `p = 0.0129` |
| **Krenz vs Dataset** | `52 / 55` (`94.55%`), κ = `0.8809`, McNemar `p = 1.0000` | `183 / 205` (`89.27%`), κ = `0.7868`, McNemar `p = 1.1e-5` |
| **Human Consensus (`Carl == Krenz`) vs Dataset** | **`50 / 50` (`100.00%`), κ = `1.0000`** | **`181 / 193` (`93.78%`), κ = `0.8756`**, McNemar `p = 0.0063` |

> **Important methodological note:** The 300-comment sample establishes inter-annotator agreement on the designated stratified sample (`150` dataset-positive / `150` dataset-negative), **not** that all `12,073` corpus records are human-verified. Because the sample oversamples dataset positives by `2.5×–3.5×` relative to the natural prevalence (`14.74%` in `dev.csv`, `14.77%` in `train_natural.csv`), **design-based Inverse Probability Weighting (IPW)** (`dev-55`: `w_1 = 0.4054`, `w_0 = 1.3398`; `train-205`: `w_1 = 0.2829`, `w_0 = 1.7830`) is reported alongside unweighted raw metrics to reflect true natural-prevalence precision, F1, κ, PR-AUC, and Brier error.

---

## 3. Primary Diagnostic: `dev-55` (`n = 55`, `47` Post Clusters — Selection-Exposed)

> `dev-55` is a subset of `dev.csv` (`n = 1,811`) used during DEV-T006 model nomination; it was never trained on, but is **selection-exposed** and low-power (`47` post clusters; `42` clusters on consensus `n = 50`).

### 3.1 Human Consensus Arm (`Carl == Krenz`, `n = 50`, `42` Post Clusters; `17` Pos / `33` Neg)

| Candidate | Weighting | Agree % | Cohen's κ *(95% CI)* | AC1 / PABAK | P / R | Actionable F1 *(95% CI)* | Macro-F1 *(95% CI)* | PR-AUC *(95% CI)* | ROC-AUC | Brier | CM (`TN/FP/FN/TP`) |
|---|---|---:|---|---|---|---|---|---|---:|---:|---|
| **`EXP-03`** | Raw | `88.00%` | `0.7326` `[0.5277, 0.9081]` | `0.7823 / 0.7600` | `0.8235 / 0.8235` | `0.8235` `[0.6667, 0.9412]` | `0.8663` `[0.7619, 0.9540]` | `0.9393` `[0.8555, 0.9935]` | `0.9643` | `0.0974` | `30 / 3 / 3 / 14` |
| **`EXP-08`** | Raw | `88.00%` | `0.7164` `[0.4989, 0.9041]` | `0.7931 / 0.7600` | `0.9231 / 0.7059` | `0.8000` `[0.6207, 0.9334]` | `0.8571` `[0.7383, 0.9520]` | **`0.9557`** `[0.8900, 1.0000]` | **`0.9750`** | `0.1057` | `32 / 1 / 5 / 12` |
| **`EXP-10`** | Raw | `88.00%` | `0.7164` `[0.4989, 0.9041]` | `0.7931 / 0.7600` | `0.9231 / 0.7059` | `0.8000` `[0.6207, 0.9334]` | `0.8571` `[0.7383, 0.9520]` | `0.9536` `[0.8859, 1.0000]` | **`0.9750`** | `0.1093` | `32 / 1 / 5 / 12` |
| **`EXP-03`** | **IPW** | `89.76%` | `0.6253` `[0.3948, 0.8849]` | `0.8593 / 0.7951` | `0.5854 / 0.8235` | `0.6844` `[0.4801, 0.9032]` | `0.8116` `[0.6897, 0.9423]` | `0.8614` `[0.7194, 0.9817]` | `0.9643` | `0.0924` | *(weighted)* |
| **`EXP-08`** | **IPW** | **`93.41%`** | **`0.7053`** `[0.4774, 0.9143]` | **`0.9152 / 0.8682`** | **`0.7841`** / `0.7059` | **`0.7429`** `[0.5418, 0.9231]` | **`0.8526`** `[0.7385, 0.9571]` | **`0.8935`** `[0.7723, 1.0000]` | **`0.9750`** | **`0.0478`** | *(weighted)* |
| **`EXP-10`** | **IPW** | **`93.41%`** | **`0.7053`** `[0.4774, 0.9143]` | **`0.9152 / 0.8682`** | **`0.7841`** / `0.7059` | **`0.7429`** `[0.5418, 0.9231]` | **`0.8526`** `[0.7385, 0.9571]` | `0.8849` `[0.7583, 1.0000]` | **`0.9750`** | `0.0496` | *(weighted)* |

### 3.2 All Reference Arms on `dev-55` (IPW Natural-Prevalence & Raw Summary)

| Reference Arm | Candidate | Raw Agree / κ / F1 / AP | IPW Agree / κ / F1 / MF1 / AP / Brier |
|---|---|---|---|
| **Carl** (`n = 55`) | `EXP-03` | `80.00%` / `0.5632` / `0.7179` / `0.8757` | `83.40%` / `0.4539` / `0.5542` / `0.7261` / `0.7408` / `0.1122` |
| **Carl** (`n = 55`) | `EXP-08` | `81.82%` / `0.5802` / `0.7059` / `0.9035` | **`87.53%`** / **`0.5139`** / **`0.5866`** / **`0.7566`** / **`0.8087`** / **`0.0750`** |
| **Carl** (`n = 55`) | `EXP-10` | `81.82%` / `0.5802` / `0.7059` / **`0.9069`** | **`87.53%`** / **`0.5139`** / **`0.5866`** / **`0.7566`** / `0.7950` / `0.0771` |
| **Krenz** (`n = 55`) | `EXP-03` | `89.09%` / `0.7588` / `0.8421` / `0.9406` | `90.48%` / `0.6824` / `0.7392` / `0.8405` / `0.8657` / `0.0969` |
| **Krenz** (`n = 55`) | `EXP-08` | `87.27%` / `0.6999` / `0.7879` / **`0.9487`** | **`93.14%`** / **`0.7269`** / **`0.7669`** / **`0.8633`** / **`0.8799`** / **`0.0594`** |
| **Krenz** (`n = 55`) | `EXP-10` | `87.27%` / `0.6999` / `0.7879` / `0.9391` | **`93.14%`** / **`0.7269`** / **`0.7669`** / **`0.8633`** / `0.8682` / `0.0606` |
| **Dataset** (`n = 55`) | `EXP-03` | `83.64%` / `0.6426` / `0.7692` / `0.9034` | `86.57%` / `0.5434` / `0.6222` / `0.7703` / `0.7976` / `0.1054` |
| **Dataset** (`n = 55`) | `EXP-08` | `81.82%` / `0.5802` / `0.7059` / `0.9088` | **`89.23%`** / **`0.5589`** / `0.6216` / **`0.7794`** / **`0.8062`** / **`0.0654`** |
| **Dataset** (`n = 55`) | `EXP-10` | `81.82%` / `0.5802` / `0.7059` / **`0.9114`** | **`89.23%`** / **`0.5589`** / `0.6216` / **`0.7794`** / `0.8004` / `0.0657` |

- **Key `dev-55` observations:** `EXP-10` and `EXP-08` produce **identical binary predictions on all `55/55` rows**. Under natural-prevalence IPW weighting, both outperform `EXP-03` on Human Consensus (`+5.86pp` F1, `+4.10pp` Macro-F1, `+0.0800` κ, and nearly half the Brier error: `0.0496` / `0.0478` vs `0.0924`), Carl (`+3.24pp` F1), and Krenz (`+2.77pp` F1). On the `5` `Carl ≠ Krenz` disagreement rows, `EXP-08` and `EXP-10` predict `1` actionable / `4` other (agreeing with Krenz on `4/5`, Carl on `1/5`, mean probability `0.21–0.22`), while `EXP-03` predicts `2` actionable / `3` other (agreeing with Krenz on `5/5`).

---

## 4. Supplementary Zero-Leakage Diagnostic: `train-OOF-205` (`n = 205`, `117` Post Clusters)

> Strictly nested 5-fold post-grouped out-of-fold predictions on `train_natural.csv` (each outer fold's model and inner calibrator never see the held-out post cluster; evaluated at each candidate's frozen threshold). Never in-sample.

### 4.1 Human Consensus Arm (`Carl == Krenz`, `n = 193`, `113` Post Clusters; `86` Pos / `107` Neg)

| Candidate | Weighting | Agree % | Cohen's κ *(95% CI)* | AC1 / PABAK | P / R | Actionable F1 *(95% CI)* | Macro-F1 *(95% CI)* | PR-AUC *(95% CI)* | ROC-AUC | Brier | CM (`TN/FP/FN/TP`) |
|---|---|---:|---|---|---|---|---|---|---:|---:|---|
| **`EXP-03`** | Raw | `79.27%` | `0.5853` `[0.4584, 0.7043]` | `0.5868 / 0.5855` | `0.7396 / 0.8256` | `0.7802` `[0.7111, 0.8435]` | `0.7921` `[0.7283, 0.8517]` | `0.8129` `[0.7222, 0.8888]` | `0.8618` | `0.1543` | `82 / 25 / 15 / 71` |
| **`EXP-08`** | Raw | `79.79%` | `0.5887` `[0.4573, 0.7130]` | `0.6031 / 0.5959` | `0.7901 / 0.7442` | `0.7665` `[0.6821, 0.8375]` | `0.7942` `[0.7281, 0.8558]` | `0.8238` `[0.7366, 0.8994]` | `0.8687` | `0.1670` | `90 / 17 / 22 / 64` |
| **`EXP-10`** | Raw | `79.27%` | `0.5747` `[0.4516, 0.6867]` | `0.5973 / 0.5855` | `0.8108 / 0.6977` | `0.7500` `[0.6627, 0.8222]` | `0.7865` `[0.7226, 0.8428]` | **`0.8336`** `[0.7486, 0.9057]` | **`0.8720`** | `0.1661` | `93 / 14 / 26 / 60` |
| **`EXP-03`** | **IPW** | `80.85%` | `0.4291` `[0.3059, 0.5720]` | `0.7166 / 0.6170` | `0.3878 / 0.8357` | `0.5298` `[0.4201, 0.6479]` | `0.7048` `[0.6317, 0.7831]` | `0.5326` `[0.4216, 0.6987]` | `0.8783` | `0.1472` | *(weighted)* |
| **`EXP-08`** | **IPW** | `84.74%` | `0.4565` `[0.3145, 0.6099]` | `0.7887 / 0.6948` | `0.4425 / 0.7010` | `0.5425` `[0.4250, 0.6721]` | `0.7255` `[0.6502, 0.8043]` | `0.5530` `[0.4487, 0.7184]` | `0.8803` | `0.0880` | *(weighted)* |
| **`EXP-10`** | **IPW** | **`86.10%`** | **`0.4700`** `[0.3392, 0.6188]` | **`0.8119 / 0.7220`** | **`0.4723`** / `0.6572` | **`0.5496`** `[0.4350, 0.6706]` | **`0.7337`** `[0.6639, 0.8092]` | **`0.5895`** `[0.4806, 0.7467]` | **`0.8886`** | **`0.0842`** | *(weighted)* |

### 4.2 All Reference Arms on `train-OOF-205` (IPW Natural-Prevalence Summary)

| Reference Arm | Candidate | IPW Agree % | IPW κ | IPW P / R | IPW Actionable F1 | IPW Macro-F1 | IPW PR-AUC | IPW Brier |
|---|---|---:|---:|---|---:|---:|---:|---:|
| **Carl** (`n = 205`) | `EXP-03` | `80.03%` | `0.4262` | `0.4097 / 0.7834` | `0.5381` | `0.7053` | `0.5435` | `0.1497` |
| **Carl** (`n = 205`) | `EXP-08` | `83.68%` | `0.4498` | `0.4652 / 0.6598` | `0.5457` | `0.7231` | `0.5540` | `0.0991` |
| **Carl** (`n = 205`) | **`EXP-10`** | **`85.01%`** | **`0.4636`** | **`0.4962`** / `0.6226` | **`0.5523`** | **`0.7311`** | **`0.5859`** | **`0.0955`** |
| **Krenz** (`n = 205`) | `EXP-03` | `80.20%` | `0.4160` | `0.3757 / 0.8375` | `0.5187` | `0.6971` | `0.4872` | `0.1520` |
| **Krenz** (`n = 205`) | `EXP-08` | `84.14%` | `0.4422` | `0.4259 / 0.7042` | `0.5308` | `0.7177` | `0.5166` | `0.0915` |
| **Krenz** (`n = 205`) | **`EXP-10`** | **`85.47%`** | **`0.4541`** | **`0.4518`** / `0.6609` | **`0.5367`** | **`0.7252`** | **`0.5440`** | **`0.0877`** |
| **Dataset** (`n = 205`) | `EXP-03` | `80.58%` | `0.4414` | `0.4180 / 0.8037` | `0.5500` | `0.7131` | `0.5860` | `0.1445` |
| **Dataset** (`n = 205`) | `EXP-08` | `85.42%` | `0.5077` | `0.5045 / 0.7196` | `0.5931` | `0.7522` | `0.6023` | `0.0902` |
| **Dataset** (`n = 205`) | **`EXP-10`** | **`86.47%`** | **`0.5151`** | **`0.5332`** / `0.6729` | **`0.5950`** | **`0.7569`** | **`0.6266`** | **`0.0881`** |

- **Key `train-OOF-205` observation:** Under natural-prevalence IPW weighting, **`EXP-10` ranks #1 across every single reference arm (`Human Consensus`, `Carl`, `Krenz`, and `Dataset`) and every primary metric (Agree %, κ, Precision, Actionable F1, Macro-F1, PR-AUC, ROC-AUC, and Brier score)**. On the `12` `Carl ≠ Krenz` disagreement rows, `EXP-10` and `EXP-08` predict `8` actionable / `4` other (agreeing with Carl `7/12`, Krenz `5/12`, Dataset `9/12`; mean probability `0.48`), while `EXP-03` predicts `9` actionable / `3` other.

---

## 5. Paired Post-Cluster Bootstrap Comparisons (`Human Consensus`, 2,000 Resamples)

| Subset & Weighting | Comparison (`A - B`) | Δ Actionable F1 *(95% CI)* | Δ Macro-F1 *(95% CI)* | Δ Cohen's κ *(95% CI)* | Δ PR-AUC *(95% CI)* |
|---|---|---|---|---|---|
| `dev-55` IPW (`42` clusters) | `EXP-10 - EXP-03` | `+0.0586` `[-0.1274, +0.2660]` | `+0.0410` `[-0.0719, +0.1677]` | `+0.0800` `[-0.1415, +0.3264]` | `+0.0235` `[-0.0741, +0.1449]` |
| `dev-55` IPW (`42` clusters) | `EXP-10 - EXP-08` | `0.0000` `[0.0000, 0.0000]` | `0.0000` `[0.0000, 0.0000]` | `0.0000` `[0.0000, 0.0000]` | `-0.0086` `[-0.0590, +0.0397]` |
| `train-OOF-205` IPW (`113` clusters) | `EXP-10 - EXP-03` | `+0.0198` `[-0.0803, +0.1137]` | `+0.0289` `[-0.0358, +0.0891]` | `+0.0409` `[-0.0784, +0.1534]` | `+0.0569` `[-0.0003, +0.1283]` |
| `train-OOF-205` IPW (`113` clusters) | `EXP-10 - EXP-08` | `+0.0071` `[-0.0384, +0.0566]` | `+0.0082` `[-0.0207, +0.0415]` | `+0.0135` `[-0.0419, +0.0754]` | **`+0.0365` `[+0.0069, +0.0626]`** |
| `train-OOF-205` IPW (`113` clusters) | `EXP-08 - EXP-03` | `+0.0127` `[-0.0852, +0.1059]` | `+0.0207` `[-0.0438, +0.0806]` | `+0.0274` `[-0.0929, +0.1384]` | `+0.0204` `[-0.0345, +0.0904]` |

- **Statistical honesty:** Due to modest cluster counts (`42` on `dev-55` consensus, `113` on `train-OOF-205` consensus), binary-decision F1 / Macro-F1 / κ intervals include zero, though point estimates consistently favor `EXP-10` under natural-prevalence IPW. On `train-OOF-205` Human Consensus, `EXP-10`'s IPW PR-AUC advantage over `EXP-08` (`+0.0365`, 95% CI `[+0.0069, +0.0626]`) is strictly positive, and its IPW PR-AUC advantage over `EXP-03` (`+0.0569`, 95% CI `[-0.0003, +0.1283]`) is borderline positive.

---

## 6. Language & Comment-Length Slices (`Human Consensus`, Raw)

| Subset | Slice (`n`) | `EXP-03` F1 / AP | `EXP-08` F1 / AP | `EXP-10` F1 / AP |
|---|---|---:|---:|---:|
| `dev-55` | `eng` (`16`) | `0.8889 / 0.9429` | `0.7500 / 1.0000` | `0.7500 / 1.0000` |
| `dev-55` | `fil` (`19`) | `0.8000 / 1.0000` | `0.8000 / 1.0000` | `0.8000 / 1.0000` |
| `dev-55` | `mixed` (`15`) | `0.8000 / 0.9762` | **`0.8333`** / `0.9333` | **`0.8333`** / `0.9333` |
| `dev-55` | `tok <= 5` (`14`) | `1.0000 / 1.0000` | `1.0000 / 1.0000` | `1.0000 / 1.0000` |
| `dev-55` | `tok > 5` (`36`) | `0.8000 / 0.9337` | `0.7692 / 0.9436` | `0.7692 / 0.9406` |
| `train-OOF-205` | `eng` (`35`) | `0.8462 / 0.9532` | **`0.8800`** / `0.9565` | `0.8333` / **`0.9588`** |
| `train-OOF-205` | `fil` (`69`) | `0.7500 / 0.7580` | `0.7200 / 0.7471` | `0.6939 / 0.7439` |
| `train-OOF-205` | `mixed` (`89`) | `0.7800 / 0.8420` | `0.7609 / 0.8539` | `0.7586` / **`0.8665`** |
| `train-OOF-205` | `tok <= 5` (`32`) | `0.8571 / 0.9500` | `0.8571` / **`1.0000`** | `0.8571` / **`1.0000`** |
| `train-OOF-205` | `tok > 5` (`161`) | `0.7771 / 0.8055` | `0.7625 / 0.8167` | `0.7451` / **`0.8270`** |

---

## 7. Limitations, Leakage Assessment & Stage 4 Recommendation

### Limitations & Leakage Assessment
1. **Selection exposure (`dev-55`):** `dev-55` is a subset of `dev.csv` (`1,811` rows), which was inspected during DEV-T006 model nomination. It is therefore a **diagnostic**, not an independent holdout.
2. **Stratified prevalence distortion:** Unweighted raw F1/precision on a 50/50 stratified sample masks false positives on the majority `other` class, making recall-heavy `EXP-03` appear artificially stronger in raw F1 while IPW reweighting to natural prevalence (`14.74%–14.77%`) consistently restores `EXP-10`'s advantage.
3. **Human ceiling gap:** Inter-human agreement (`Carl vs Krenz`) is κ = `0.8014` (`dev-55`) / `0.8820` (`train-205`) / `0.8716` (`ALL-300`), whereas classical linear models reach IPW κ = `0.7053` (`dev-55`) and `0.4700` (`train-OOF-205`) against Human Consensus.
4. **Scope boundary:** The 300-comment sample validates inter-annotator agreement on the stratified sample only — not all `12,073` corpus labels.
5. **Holdout preservation:** Zero `test.csv` or `test-40` rows were opened or scored (`test_split_accessed: false`).

### Recommendation for Stage 4 — Final Model Selection
- **Recommend freezing `EXP-10`** (`LinearSVC`, `C=0.25`, `class_weight=None`, Word `(1,2)` + `char_wb (3,5)`, nested sigmoid calibration, frozen threshold `0.335`) as the **primary candidate for Stage 4 Final Model Selection**.
  - **Evidence:** Leads full `dev.csv` (`n=1,811`: Actionable F1 `0.6509`, Macro-F1 `0.7942`, paired `+0.0622 [+0.0225, +0.1044]` over `EXP-03`), ties `EXP-08` atop `dev-55` IPW Human Consensus (`F1 0.7429`, `κ 0.7053`), and ranks **#1 across all four reference arms and all primary IPW metrics** on zero-leakage `train-OOF-205` (including a statistically significant `+0.0365 [+0.0069, +0.0626]` IPW PR-AUC gain over `EXP-08`).
- **Secondary comparators retained for reference only:** `EXP-08` (calibration runner-up, slightly lower `dev-55` IPW Brier `0.0478` vs `0.0496`) and `EXP-03` (higher-recall uncalibrated baseline comparator).
- **Stage 4 remains gated:** Do not unlock or score `test.csv` / `test-40` until the project owner explicitly approves freezing the final model and authorizes the one-shot Stage 4 holdout evaluation.
