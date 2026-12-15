# Stage 4 — Final Model Freeze & One-Shot Holdout Evaluation (`test.csv` & `test-40` Subgroup)

> **One-Shot Holdout Record (`selection_frozen_prior_to_test_unlock: true`, `one_shot_evaluation: true`):** This report records the owner-authorized, single, non-iterative holdout evaluation of the frozen final model **`EXP-10`** (`t = 0.335`) alongside pre-registered comparators **`EXP-08`** (`t = 0.315`) and **`EXP-03`** (`t = 0.500`) on full `test.csv` (`n = 1,810`) and its human-annotated **`test-40`** subgroup (`n = 40`, `30` post clusters). Zero retraining, zero hyperparameter or feature changes, zero threshold or calibration adjustments, and zero checkpoint modifications were performed. **`EXP-10` remained the selected final model regardless of comparative holdout ranking.** All private annotation CSVs, raw comment texts, and binary checkpoints remain strictly outside Git. Machine-readable aggregate results are recorded in [stage-4-final-holdout-summary.json](stage-4-final-holdout-summary.json), and the formal decision is recorded in [ADR 0008](../docs/decisions/0008-final-nlp-model-selection.md).

---

## 1. Frozen Model & Provenance Verification

- **Authoritative dataset archive:** `training.zip` (`SHA-256: 2ee54eb2df7ca8089ffc5587da871d8e3b2b92ab2e32edf8ed2470c5639116fc`).
- **Upstream ID mapping:** `edisonmalasan/nlp-data@033d5ce` (`review_id_map_v2.csv`, `SHA-256: f0f8a3e569bdef9e5fc1b8fd32674b18d8c8814cc2780172692a5b66eec1f582`).
- **Private human-reference CSVs (kept outside Git):** `thread_CARL_v2.csv` (`SHA-256: 4922e472...`) and `thread_KRENZ_v2.csv` (`SHA-256: acb43fc3...`).

| Candidate | Pre-Registered Role | Classifier & Features | Frozen Threshold | Calibration | Checkpoint SHA-256 (verified) |
|---|---|---|---:|---|---|
| **`EXP-10`** | **Selected Final Model (Frozen)** | `LinearSVC` (`C=0.25`, `class_weight=None`), Word `(1,2)` + `char_wb (3,5)` | `0.335` (`oof_f1`) | Nested sigmoid | `3832f5c2409e3ab8...` ✅ |
| **`EXP-08`** | Calibration Comparator | L2 LogReg (`C=2.0`, `class_weight=None`), Word `(1,2)` + `char_wb (3,5)` | `0.315` (`oof_f1`) | Nested sigmoid | `b1332508e057de4b...` ✅ |
| **`EXP-03`** | Baseline Comparator | L2 LogReg (`C=1.0`, `class_weight="balanced"`), Word `(1,2)` | `0.500` (`fixed`) | None | `ad3f8acbde325128...` ✅ |

---

## 2. Full `test.csv` Holdout Results (`n = 1,810`, `267` Actionable / `1,543` Other, `14.75%` Positive)

### 2.1 Overall Natural-Prevalence Performance (Dataset Labels)

| Candidate | Actionable P | Actionable R | Actionable F1 *(95% CI)* | Macro-F1 *(95% CI)* | PR-AUC *(95% CI)* | ROC-AUC | Brier | 10-bin ECE | CM (`TN / FP / FN / TP`) |
|---|---:|---:|---|---|---|---:|---:|---:|---|
| **`EXP-10`** *(Selected)* | **`0.6391`** | `0.7228` | **`0.6784`** `[0.6278, 0.7234]` | **`0.8092`** `[0.7812, 0.8353]` | `0.7015` `[0.6369, 0.7675]` | `0.9301` | `0.0674` | **`0.0200`** | `1434 / 109 / 74 / 193` |
| **`EXP-08`** *(Comparator)* | `0.6060` | `0.7603` | `0.6744` `[0.6252, 0.7233]` | `0.8047` `[0.7765, 0.8328]` | **`0.7054`** `[0.6393, 0.7710]` | **`0.9314`** | **`0.0673`** | `0.0235` | `1411 / 132 / 64 / 203` |
| **`EXP-03`** *(Baseline)* | `0.5033` | **`0.8464`** | `0.6313` `[0.5847, 0.6729]` | `0.7702` `[0.7441, 0.7943]` | `0.6666` `[0.6005, 0.7346]` | `0.9248` | `0.1187` | `0.1997` | `1320 / 223 / 41 / 226` |

### 2.2 Paired Post-Cluster Bootstrap Comparisons (`2,000` Resamples)

| Comparison (`A - B`) | Δ Actionable F1 *(95% CI)* | Δ Macro-F1 *(95% CI)* | Δ PR-AUC *(95% CI)* |
|---|---|---|---|
| **`EXP-10 - EXP-03`** | **`+0.0471` `[+0.0145, +0.0780]`** | **`+0.0390` `[+0.0189, +0.0581]`** | **`+0.0349` `[+0.0058, +0.0612]`** |
| **`EXP-10 - EXP-08`** | `+0.0040` `[-0.0179, +0.0262]` | `+0.0045` `[-0.0085, +0.0178]` | `-0.0039` `[-0.0132, +0.0059]` |
| **`EXP-08 - EXP-03`** | **`+0.0431` `[+0.0153, +0.0716]`** | **`+0.0345` `[+0.0174, +0.0522]`** | **`+0.0388` `[+0.0097, +0.0643]`** |

- **Key holdout findings:**
  1. **`EXP-10` generalized strongly from `dev.csv` to `test.csv`:** Actionable F1 rose from `0.6509` (`dev`) to **`0.6784`** (`test`), Macro-F1 from `0.7942` to **`0.8092`**, PR-AUC from `0.6812` to **`0.7015`**, ROC-AUC from `0.9105` to **`0.9301`**, Brier from `0.0735` to **`0.0674`**, and 10-bin ECE to **`0.0200`** (best among all 3 models).
  2. **Statistically significant gain over baseline `EXP-03`:** `EXP-10` cuts false positives by **51.1%** (`223 → 109`) while trading `33` fewer true positives (`226 → 193`), achieving statistically significant gains on Actionable F1 (`+4.71pp`), Macro-F1 (`+3.90pp`), and PR-AUC (`+3.49pp`), and reducing Brier error by `43.2%` (`0.1187 → 0.0674`) and ECE by `90.0%` (`0.1997 → 0.0200`).
  3. **`EXP-10` vs `EXP-08`:** Virtually indistinguishable within sampling error (`Δ F1 = +0.0040`), with `EXP-10` leading on Precision (`+3.31pp`), Actionable F1, Macro-F1, and ECE.

### 2.3 Full `test.csv` Slice Breakdown (Raw Denominators)

| Slice | `n` (`pos`) | `EXP-10` P / R / F1 / AP | `EXP-08` F1 / AP | `EXP-03` F1 / AP |
|---|---:|---|---|---|
| **English (`eng`)** | `503` (`53`) | `0.5741 / 0.5849 /` **`0.5794`** `/ 0.6029` | `0.5636 / 0.6139` | `0.5263 / 0.5966` |
| **Filipino (`fil`)** | `672` (`74`) | `0.5889 / 0.7162 / 0.6463 / 0.5914` | **`0.6514`** `/ 0.5968` | `0.5953 / 0.5349` |
| **Mixed (`mixed`)** | `635` (`140`) | `0.6899 / 0.7786 /` **`0.7315`** `/` **`0.8259`** | `0.7256 / 0.8223` | `0.6902 / 0.8099` |
| **Short (`<= 5` tokens)** | `524` (`15`) | `0.5217 / 0.8000 /` **`0.6316`** `/` **`0.4613`** | `0.5789 / 0.4494` | `0.4151 / 0.3478` |
| **Longer (`> 5` tokens)** | `1,286` (`252`) | `0.6487 / 0.7183 /` **`0.6817`** `/ 0.7433` | `0.6809 / 0.7452` | `0.6486 / 0.7396` |
| **`adjudicated_by = llm_adjudicator`** | `1,722` (`249`) | `0.6277 / 0.7108 /` **`0.6667`** `/ 0.6802` | `0.6619 / 0.6838` | `0.6218 / 0.6473` |
| **`adjudicated_by = auto_annotator`** | `88` (`18`) | `0.8000 / 0.8889 / 0.8421 / 0.9286` | `0.8500 / 0.9366` | `0.7660 / 0.9336` |
| **Unseen `source_page`** | `16` (`1`) | `0.5000 / 1.0000 /` **`0.6667`** `/ 1.0000` | `0.6667 / 1.0000` | `0.5000 / 1.0000` |
| **Seen `source_page`** | `1,794` (`266`) | `0.6400 / 0.7218 /` **`0.6784`** `/ 0.7005` | `0.6745 / 0.7043` | `0.6320 / 0.6663` |

- **Aggregate error profile (`EXP-10`, sanitized counts only):** `TN = 1,434` (mean prob `0.0569`, median `8.0` tokens), `FP = 109` (mean prob `0.5688`, median `16.0` tokens; `49` mixed / `37` fil / `23` eng), `FN = 74` (mean prob `0.1762`, median `13.5` tokens; `31` mixed / `22` eng / `21` fil), `TP = 193` (mean prob `0.7375`, median `19.0` tokens).

---

## 3. Pre-Registered Clean-Holdout Sensitivity Analysis

Exclusion criteria were fixed strictly prior to test scoring (zero post-hoc modifications):

- **Cohort E1 (Shared `dev↔test` canonical `post_url`):** **`7` rows** across `4` distinct canonical `post_url`s.
- **Cohort E2 (Legacy v1 `facebook_` snapshot rows):** **`248` rows** (vs `1,562` v2 `browse_` rows).
- **Cohort E3 (Train↔test word-trigram near-duplicates, `>= 8` tokens, Jaccard `>= 0.85`):** **`2` rows**.
- **Overlaps:** `E1 ∩ E2 = 7` (all `7` shared-URL rows sit inside legacy v1), `E1 ∩ E3 = 0`, `E2 ∩ E3 = 0`, `E1 ∩ E2 ∩ E3 = 0`.
- **Union excluded:** **`250` rows** → **Clean-holdout sensitivity subset: `n = 1,560` rows across `285` post clusters** (`224` actionable / `1,336` other, `14.36%` positive).

| Candidate | Subset | Actionable P | Actionable R | Actionable F1 | Macro-F1 | PR-AUC | ROC-AUC | Brier | 10-bin ECE |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **`EXP-10`** | Clean (`n = 1,560`) | **`0.6284`** | `0.7321` | **`0.6763`** | **`0.8084`** | `0.6927` | `0.9267` | **`0.0670`** | `0.0240` |
| **`EXP-08`** | Clean (`n = 1,560`) | `0.5938` | `0.7634` | `0.6680` | `0.8014` | **`0.6947`** | **`0.9281`** | `0.0671` | **`0.0232`** |
| **`EXP-03`** | Clean (`n = 1,560`) | `0.4935` | **`0.8482`** | `0.6240` | `0.7664` | `0.6624` | `0.9234` | `0.1199` | `0.2042` |

- **Conclusion:** Removing all `250` legacy/overlap/near-duplicate rows shifts `EXP-10` by only `-0.0021` F1 (`0.6784 → 0.6763`) and `-0.0008` Macro-F1 (`0.8092 → 0.8084`), providing evidence of limited sensitivity to the three specified exclusion cohorts (while not ruling out other unmeasured sources of dataset shift).

---

## 4. Human-Annotated `test-40` Subgroup (`n = 40`, `30` Post Clusters)

> **Subgroup framing:** `test-40` is a 40-row (`30`-post-cluster) human-annotated **subgroup of `test.csv`** (`0` overlap with the `250` clean-holdout exclusions), **not** a separate independent holdout. Because it was drawn by 50/50 dataset-label stratification (`23` dataset-positive / `17` dataset-negative, `57.5%` positive vs `14.75%` natural prevalence), both **Raw** and **design-based IPW** (`w_1 = 0.2565`, `w_0 = 2.0059`) metrics are reported with post-cluster bootstrap 95% CIs.

### 4.1 Human Inter-Annotator Agreement & Human vs Dataset Labels (`test-40`)

| Reference Comparison | `n` | Exact Agreement | Cohen's κ | Gwet's AC1 | PABAK |
|---|---:|---:|---:|---:|---:|
| **Human IAA: Carl vs Krenz (Raw)** | `40` | **`38 / 40` (`95.00%`)** | **`0.9000`** | `0.9000` | `0.9000` |
| **Human IAA: Carl vs Krenz (IPW)** | `40` | `98.72%` | `0.9550` | `0.9821` | `0.9743` |
| **Carl vs Dataset (Raw)** | `40` | `35 / 40` (`87.50%`) | `0.7500` | `0.7514` | `0.7500` |
| **Krenz vs Dataset (Raw)** | `40` | `35 / 40` (`87.50%`) | `0.7500` | `0.7514` | `0.7500` |
| **Human Consensus (`Carl == Krenz`) vs Dataset (Raw)** | `38` | **`34 / 38` (`89.47%`)** | **`0.7895`** | `0.7901` | `0.7895` |

### 4.2 Model Performance Across All Four `test-40` Reference Arms

| Reference Arm | Candidate | Raw Agree / κ / P / R / F1 / AP / Brier *(CM)* | IPW Agree / κ / F1 / MF1 / AP / Brier |
|---|---|---|---|
| **Human Consensus** (`n = 38`, `29` clusters) | **`EXP-10`** | `86.84%` / `0.7368` / `0.8500 / 0.8947` / `0.8718` / `0.9567` / `0.1119` *(`16/3/2/17`)* | `83.46%` / `0.5552` / `0.6517` / `0.7716` / `0.8328` / `0.0667` |
| **Human Consensus** (`n = 38`) | `EXP-08` | `89.47%` / `0.7895` / `0.8947 / 0.8947` / `0.8947` / `0.9581` / `0.1119` *(`17/2/2/17`)* | `88.54%` / `0.6611` / `0.7298` / `0.8285` / `0.9092` / `0.0610` |
| **Human Consensus** (`n = 38`) | `EXP-03` | `86.84%` / `0.7368` / `0.8182 / 0.9474` / `0.8780` / `0.9057` / `0.1309` *(`15/4/1/18`)* | `83.46%` / `0.5653` / `0.6610` / `0.7758` / `0.7145` / `0.1272` |
| **Carl** (`n = 40`) | **`EXP-10`** | `85.00%` / `0.7000` / `0.8182 / 0.9000` / `0.8571` / `0.9447` / `0.1204` *(`16/4/2/18`)* | `83.03%` / `0.5527` / `0.6523` / `0.7700` / `0.8275` / `0.0695` |
| **Carl** (`n = 40`) | `EXP-08` | `87.50%` / `0.7500` / `0.8571 / 0.9000` / `0.8780` / `0.9435` / `0.1244` *(`17/3/2/18`)* | `88.05%` / `0.6549` / `0.7270` / `0.8253` / `0.8955` / `0.0648` |
| **Carl** (`n = 40`) | `EXP-03` | `85.00%` / `0.7000` / `0.7917 / 0.9500` / `0.8636` / `0.8894` / `0.1400` *(`15/5/1/19`)* | `83.03%` / `0.5624` / `0.6612` / `0.7740` / `0.7043` / `0.1296` |
| **Krenz** (`n = 40`) | **`EXP-10`** | `85.00%` / `0.7000` / `0.8182 / 0.9000` / `0.8571` / `0.9500` / `0.1173` *(`16/4/2/18`)* | `83.03%` / `0.5527` / `0.6523` / `0.7700` / `0.8293` / `0.0687` |
| **Krenz** (`n = 40`) | `EXP-08` | `87.50%` / `0.7500` / `0.8571 / 0.9000` / `0.8780` / `0.9557` / `0.1144` *(`17/3/2/18`)* | `88.05%` / `0.6549` / `0.7270` / `0.8253` / `0.9039` / `0.0623` |
| **Krenz** (`n = 40`) | `EXP-03` | `85.00%` / `0.7000` / `0.7917 / 0.9500` / `0.8636` / `0.9035` / `0.1349` *(`15/5/1/19`)* | `83.03%` / `0.5624` / `0.6612` / `0.7740` / `0.7107` / `0.1283` |
| **Dataset** (`n = 40`) | **`EXP-10`** | `77.50%` / `0.5431` / `0.8182 / 0.7826` / `0.8000` / `0.9318` / `0.1662` *(`13/4/5/18`)* | `76.73%` / `0.3717` / `0.4981` / `0.6733` / `0.7452` / `0.0852` |
| **Dataset** (`n = 40`) | `EXP-08` | `80.00%` / `0.5970` / `0.8571 / 0.7826` / `0.8182` / `0.9139` / `0.1785` *(`14/3/5/18`)* | `81.75%` / `0.4551` / `0.5585` / `0.7217` / `0.6657` / `0.0953` |
| **Dataset** (`n = 40`) | `EXP-03` | `82.50%` / `0.6392` / `0.8333 / 0.8696` / `0.8511` / `0.8934` / `0.1370` *(`13/4/3/20`)* | `78.02%` / `0.4205` / `0.5385` / `0.6971` / `0.6034` / `0.1492` |

- **Uncertainty & interpretation on `test-40`:**
  - `EXP-10` Human Consensus 95% CIs (`29` clusters): Raw F1 `[0.7500, 0.9630]`, Raw κ `[0.5210, 0.9086]`, Raw PR-AUC `[0.8841, 0.9965]`; IPW F1 `[0.3745, 0.9506]`, IPW κ `[0.2533, 0.9367]`, IPW PR-AUC `[0.6756, 0.9944]`.
  - Notably, `EXP-10` agrees **more closely with Human Consensus (`86.84%`, κ = `0.7368`, F1 = `0.8718`, PR-AUC = `0.9567`) than with the original dataset labels on `test-40` (`77.50%`, κ = `0.5431`)**.
  - On the `2` `Carl ≠ Krenz` disagreement rows, all three models predicted actionable (`2/2`, agreeing `1/2` with Carl, `1/2` with Krenz, `2/2` with Dataset).
  - `EXP-08` differed from `EXP-10` on **exactly 1 negative row** (`FP = 2` vs `FP = 3`), which under heavy negative IPW weight (`w_0 = 2.0059`) produces a wider point gap (`0.7298` vs `0.6517`) with wide overlapping intervals (`Δ IPW F1 = -0.0781 [-0.2659, 0.0000]`). Per the pre-registered freeze rule, **`EXP-10` remains the selected final model**.

---

## 5. Limitations & Scientific Boundaries

1. **Small-sample variance on `test-40`:** `30` post clusters (`29` on consensus) yield wide IPW CIs; single-row binary flips shift IPW F1 by `~7–8pp`.
2. **Agency coverage in `test-40`:** All `40` `test-40` rows come from `source_page`s seen in `train_natural.csv`; unseen-agency generalization is bounded by the `16`-row `unseen_source_page` slice in full `test.csv`.
3. **Human vs model gap:** Inter-human agreement on `test-40` (`95.00%`, κ = `0.9000`) exceeds model-vs-human agreement (`86.84%`, κ = `0.7368` raw / `0.5552` IPW), documenting meaningful headroom for future transformer/LLM iterations on a fresh future holdout.
4. **Corpus label scope:** The 300-comment human study validates inter-annotator reliability on the stratified sample only — not human verification of all `12,073` corpus records.
5. **Holdout now spent:** `test.csv` and `test-40` have been evaluated once; any future model optimization must use a **newly collected independent holdout**, never re-selecting on `test.csv`.
