# DEV-T006 — Exploratory model optimization on the development split

> **Exploratory results only.** The derived package is provisional. All scores below use dataset labels.
>
> DEV-03 implemented the experiments. DEV-06 independently checked the corrected engine and DEV-00 reconciled the report. The loader hashed archive members for provenance. With `allow_test=False`, it never decoded, parsed or scored `test.csv` during optimization.
>
> See the [preserved baselines](dev-t005c-exploratory-baselines.md) and [machine-readable results](dev-t006-optimization-summary.json).

---

## 1. Data and evaluation protocol

### 1.1 Dataset & Environment Provenance

| Attribute | Verified Value |
| --- | --- |
| Upstream dataset repository | `edisonmalasan/nlp-data` (CSVs pinned `d81a00bff12c14c3b5943aaca733adf3e87b51cd`; [annotation provenance](https://github.com/edisonmalasan/nlp-data/blob/033d5ce337c15d03dc10a547b6842944f119c79b/docs/ANNOTATION_PROVENANCE.md) acknowledged at `033d5ce`, zero CSV byte changes) |
| External archive SHA-256 | `2ee54eb2df7ca8089ffc5587da871d8e3b2b92ab2e32edf8ed2470c5639116fc` (`2,281,362` bytes; stored outside Git) |
| `train_natural.csv` SHA-256 | `5403b9f59b725e094726f95ca8fa1bd2a833a5fe6f7ce9fe389b9ea9c624a7b9` (`8,452` rows; `1,248` actionable / `7,204` other; `14.77%` positive; `470` posts) |
| `train_balanced.csv` SHA-256 | `e1f63c2145ee2228bad37600c44b769d93ff551c5c0fa675b3a829889a102921` (`2,496` rows; `1,248` actionable / `1,248` other; `50.00%` positive; `347` posts) |
| `dev.csv` SHA-256 | `7263a90c62b5d44263140919b172ad760ca73e4ab4d4c910b0756b3e4f5cb41c` (`1,811` rows; `267` actionable / `1,544` other; `14.74%` positive; `345` distinct post IDs, `344` canonical post clusters) |
| `test.csv` SHA-256 (byte digest only) | `55de8e947a1591f6ae6d8cbf1c620ba6b9be3e1fe4cc92f4c20a00a69c31d748` (**LOCKED**, `test_split_accessed: false`; never parsed, decoded, or scored) |
| `manifest.json` `source_sha256` | `addafed05d139bb21d0281972e3fb32645233e44a6e3d0c6aca416adf8083c6b` (flagged stale vs `d81a00b` LF `0e79993b98be8bb4e603b56e16bf426184929843553cc1854eba2ffae2ba4d22`) |
| Run base and environment | `a1d079c8b1b94ba74313bc7a181798d84a05a19c` (`feat/nlp-engine`, uncommitted engine changes at runtime, `git_dirty=true`); Python `3.14.2`, `scikit-learn==1.10.0`, `numpy==2.5.5`, `scipy==1.18.1`, `pandas==3.1.2`, `joblib==1.6.0` |
| Human-annotation provenance | Per `edisonmalasan/nlp-data@033d5ce`, the designated 300-comment independent human-annotated sample spans `205` train (`134` in `train_balanced`) / `55` dev / `40` test, carries `verification='auto'` inside the ZIP, and is **not** treated as an independent holdout. The completed annotation and agreement study concerns reviewer reliability. The corpus includes machine-assisted labels with varying verification histories. |

### 1.2 Training and calibration

1. Only `comment_text_norm` enters TF-IDF. The label is the target. Post identifiers group folds, and metadata supports diagnostic slices. Each training fold fits its own vocabulary and inverse document frequencies.
2. Five deterministic, unshuffled `StratifiedGroupKFold` folds group comments by canonical post URL with a post ID fallback. The estimator and bootstrap seed is 42. The first calibration implementation indirectly reused validation labels via scores from other folds. QA detected this before publication. After the fix, each outer training partition generates scores using five inner grouped folds. The calibrator learns only from those inner scores and labels, then transforms the outer validation scores. All 120 held-out predictions were invariant in five fixed-fold label-inversion checks.
3. The fitted checkpoint uses a full-training classifier and a calibrator learned from cross-fitted training scores. For calibrated runs, threshold selection uses the nested out-of-fold (OOF) probabilities. The threshold grid runs from 0.05 to 0.95 in steps of 0.005. The F1 policy maximizes Actionable F1, then Macro-F1, then proximity to 0.5. The precision-floor policy maximizes recall subject to the requested training precision.
4. Development scores compare frozen configurations. Repeated comparisons on the same development set can bias the leading score upward. The training OOF metrics also reflect tuning on those predictions. Neither set of figures estimates final performance independently.
5. The pipeline flags confidence as calibrated only after fitting a calibrator on the natural training distribution. EXP-09 uses a balanced training view and retains `confidence_calibrated=False` despite sigmoid calibration.

---

## 2. Training-only selection and calibration

The table reports pooled training-fold results at the chosen thresholds. PR-AUC denotes average precision throughout. EXP-07 uses the same uncalibrated scores as the fixed-threshold EXP-06 configuration, with a threshold chosen on training folds. The calibrated rows use the corrected nested procedure.

| Experiment / Family | Search Space Screened (Train-Only 5-Fold Post-Grouped CV) | Configuration and frozen `t*` | OOF PR-AUC | OOF Act F1 @ `t*` | OOF Brier |
| --- | --- | --- | ---: | ---: | ---: |
| `EXP-06` / `EXP-07` LR (`word_and_char`, uncalibrated) | `C ∈ {0.25, 0.5, 1.0, 2.0, 4.0}` × `cw ∈ {None, balanced, pos 2/3/4}` at unit weights, then `char_weight=0.7` for the top three by average precision | **`C=2.0`, `cw=None`, `w=(1.0, 1.0)`** (`EXP-06` fixed `0.500`; `EXP-07` `t*=0.290`; `EXP-07-PREC60` `t*=0.285`) | `0.6658` | `0.6348` (`0.6330` @ `0.285`) | `0.0765` |
| `EXP-08` LR (`word_and_char`, OOF `sigmoid`) | `sigmoid` (Platt) vs `isotonic` under strictly nested 5×5 inner OOF (`C=2.0, cw=None`) | **`sigmoid`** (`t*=0.315`), compared with `isotonic` (`PR-AUC 0.6504`, `F1@0.270 0.6314`, `Brier 0.0759`) | `0.6659` | `0.6349` | `0.0757` |
| `EXP-10` `LinearSVC` (OOF `sigmoid`) | `C ∈ {0.1, 0.25, 0.5, 1.0, 2.0}` × `cw ∈ {None, balanced}` | **`C=0.25`, `cw=None`**, `t*=0.335` | `0.6627` | `0.6377` | `0.0759` |
| `EXP-11A` `sgd_log` (OOF `sigmoid`) | `alpha ∈ {1e-5, 3e-5, 1e-4, 3e-4}` × `penalty ∈ {l2, elasticnet}` × `cw ∈ {None, balanced}` | **`alpha=1e-4`, `l2`, `cw=None`**, `t*=0.320` | `0.6635` | `0.6359` | `0.0756` |
| `EXP-11B` `sgd_huber` (OOF `sigmoid`) | `alpha ∈ {1e-5, 3e-5, 1e-4, 3e-4}` × `cw ∈ {None, balanced}` | **`alpha=3e-4`, `l2`, `cw=None`**, `t*=0.280` | `0.6517` | `0.6239` | `0.0784` |
| `EXP-12` `ComplementNB` (OOF `sigmoid`) | `nb_alpha ∈ {0.10, 0.25, 0.50, 1.00, 2.00}` | **`nb_alpha=0.10`**, `t*=0.250` | `0.5315` | `0.5384` | `0.0935` |
| `EXP-13` Calibrated Ensemble (OOF `sigmoid`) | Top 3 distinct OOF families (`logreg`, `linear_svm`, `sgd_log`), equal weights `(1,1,1)` | `C=0.5`, `alpha=1e-4`, `cw=None`, `t*=0.300` | `0.6659` | `0.6364` | `0.0755` |

The initial SVM, SGD and ComplementNB grids used the superseded calibration routine. The corrected runs refreshed the retained configurations and thresholds. The appendix documents the follow-up training-only comparison. The original screening scores are excluded.

In the corrected EXP-08 calibration comparison, sigmoid gave higher average precision and F1 and a slightly lower Brier score. Isotonic gave lower 10-bin expected calibration error (0.0062 vs 0.0097 for sigmoid). These ECE figures come from the training comparison log. The saved summary contains development ECE separately.

EXP-09 used the balanced training view. Its OOF average precision was 0.8853, F1 was 0.8283 at 0.330 and Brier was 0.1271. Its 50% positive rate precludes a direct comparison with natural training OOF scores.

---

## 3. Complete `dev.csv` Comparison Table (`EXP-00`–`EXP-13`, `n = 1,811`, `267` Actionable / `1,544` Other, `14.74%`)

*(The original EXP-00 through EXP-03 metrics are unchanged. Baseline 10-bin ECE values were checked against preserved checkpoints. For EXP-00 through EXP-02, these additional diagnostics appear only in this table. Accuracy is reported strictly as a secondary reference metric due to the 85.26% majority baseline.)*

| ID | Model & Features (Train View) | `t*` | Act P | Act R | **Act F1 [95% CI]** | Oth F1 | **Macro-F1 [95% CI]** | Wtd F1 | Acc *(sec)* | **PR-AUC [95% CI]** | ROC-AUC | **Brier** | **ECE-10** | Pred % | CM (`TN/FP/FN/TP`) | Cal? |
| --- | --- | ---: | ---: | ---: | --- | ---: | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- | --- |
| `EXP-00` | Majority floor (`train_natural`) | `0.500` | `0.0000` | `0.0000` | `0.0000` `[0.0000, 0.0000]` | `0.9204` | `0.4602` `[0.4534, 0.4669]` | `0.7847` | `0.8526` | `0.1474` `[0.1242, 0.1703]` | `0.5000` | `0.1474` | `0.1474` | `0.00%` | `1544/0/267/0` | `No` |
| `EXP-01` | Word LR `C=1` (`train_balanced`) | `0.500` | `0.3830` | `0.8277` | `0.5237` `[0.4699, 0.5693]` | `0.8553` | `0.6895` `[0.6580, 0.7166]` | `0.8064` | `0.7780` | `0.5764` `[0.4931, 0.6603]` | `0.8829` | `0.1668` | `0.2737` | `31.86%` | `1188/356/46/221` | `No` |
| `EXP-02` | Word LR `C=1`, `cw=None` (`train_natural`) | `0.500` | `0.7865` | `0.2622` | `0.3933` `[0.3082, 0.4699]` | `0.9339` | `0.6636` `[0.6200, 0.7037]` | `0.8542` | `0.8807` | `0.6277` `[0.5469, 0.7045]` | `0.9002` | `0.0844` | `0.0546` | `4.91%` | `1525/19/197/70` | `No` |
| **`EXP-03`** | **Ref baseline: Word LR `C=1`, `cw=bal` (`train_natural`)** | `0.500` | `0.4718` | `0.7828` | **`0.5887`** `[0.5374, 0.6345]` | `0.8997` | **`0.7442`** `[0.7161, 0.7708]` | `0.8539` | `0.8388` | **`0.6347`** `[0.5556, 0.7095]` | `0.9048` | `0.1194` | `0.1864` | `24.46%` | `1310/234/58/209` | `No` |
| `EXP-04` | `char_wb(3,5)` LR `C=1`, `cw=bal` (`train_natural`) | `0.500` | `0.5150` | `0.7715` | `0.6177` `[0.5662, 0.6667]` | `0.9137` | `0.7657` `[0.7367, 0.7921]` | `0.8701` | `0.8592` | `0.6309` `[0.5467, 0.7163]` | `0.9072` | `0.1100` | `0.1641` | `22.09%` | `1350/194/61/206` | `No` |
| `EXP-05` | Word+`char_wb` LR `C=1`, `cw=bal` (`train_natural`) | `0.500` | `0.5300` | `0.7603` | `0.6246` `[0.5723, 0.6710]` | `0.9179` | `0.7713` `[0.7421, 0.7977]` | `0.8747` | `0.8653` | `0.6663` `[0.5874, 0.7417]` | **`0.9157`** | `0.0989` | `0.1364` | `21.15%` | `1364/180/64/203` | `No` |
| `EXP-06` | Word+`char_wb` LR `C=2`, `cw=None`, fixed (`train_natural`) | `0.500` | `0.7815` | `0.4419` | `0.5646` `[0.4884, 0.6309]` | `0.9432` | `0.7539` `[0.7131, 0.7890]` | `0.8874` | `0.8995` | `0.6814` `[0.6115, 0.7486]` | `0.9135` | `0.0745` | `0.0218` | `8.34%` | `1511/33/149/118` | `No` |
| `EXP-07` | `EXP-06` + OOF `oof_f1` threshold (`train_natural`) | `0.290` | `0.5865` | `0.6854` | `0.6321` `[0.5778, 0.6804]` | `0.9300` | `0.7811` `[0.7510, 0.8077]` | `0.8861` | `0.8824` | `0.6814` `[0.6115, 0.7486]` | `0.9135` | `0.0745` | `0.0218` | `17.23%` | `1415/129/84/183` | `No` |
| `EXP-07-PREC60` | `EXP-06` + OOF `precision_floor=0.60` (`train_natural`) | `0.285` | `0.5868` | `0.6966` | `0.6370` `[0.5843, 0.6836]` | `0.9302` | `0.7836` `[0.7553, 0.8092]` | `0.8870` | `0.8829` | `0.6814` `[0.6115, 0.7486]` | `0.9135` | `0.0745` | `0.0218` | `17.50%` | `1413/131/81/186` | `No` |
| **`EXP-08`** | **`EXP-06` + OOF `sigmoid` + `oof_f1` (`train_natural`)** | `0.315` | `0.5890` | `0.6816` | `0.6319` `[0.5778, 0.6811]` | `0.9304` | `0.7812` `[0.7513, 0.8083]` | `0.8864` | `0.8829` | `0.6814` `[0.6115, 0.7486]` | `0.9135` | `0.0737` | **`0.0087`** | `17.06%` | `1417/127/85/182` | **`Yes`** |
| `EXP-09` | Word+`char_wb` LR `C=2` + OOF `sig` + `oof_f1` (`train_balanced`) | `0.330` | `0.3679` | `0.9026` | `0.5228` `[0.4717, 0.5686]` | `0.8370` | `0.6799` `[0.6487, 0.7078]` | `0.7907` | `0.7570` | `0.6208` `[0.5412, 0.7022]` | `0.9009` | `0.1269` | `0.1693` | `36.17%` | `1130/414/26/241` | `No` |
| **`EXP-10`** | **Word+`char_wb` `LinearSVC` `C=0.25` + OOF `sig` + `oof_f1` (`train_natural`)** | `0.335` | `0.6325` | `0.6704` | **`0.6509`** `[0.5988, 0.6982]` | `0.9375` | **`0.7942`** `[0.7655, 0.8193]` | **`0.8952`** | `0.8940` | `0.6812` `[0.6097, 0.7481]` | `0.9105` | **`0.0735`** | `0.0186` | `15.63%` | `1440/104/88/179` | **`Yes`** |
| `EXP-11A` | Word+`char_wb` `sgd_log` `a=1e-4` + OOF `sig` + `oof_f1` (`train_natural`) | `0.320` | `0.6026` | `0.6929` | `0.6446` `[0.5895, 0.6924]` | `0.9331` | `0.7888` `[0.7587, 0.8144]` | `0.8905` | `0.8874` | `0.6728` `[0.5998, 0.7443]` | `0.9131` | `0.0744` | `0.0120` | `16.95%` | `1422/122/82/185` | **`Yes`** |
| `EXP-11B` | Word+`char_wb` `sgd_huber` `a=3e-4` + OOF `sig` + `oof_f1` (`train_natural`) | `0.280` | `0.5723` | `0.7266` | `0.6403` `[0.5899, 0.6862]` | `0.9277` | `0.7840` `[0.7565, 0.8090]` | `0.8853` | `0.8796` | **`0.6828`** `[0.6162, 0.7467]` | `0.9078` | `0.0745` | `0.0175` | `18.72%` | `1399/145/73/194` | **`Yes`** |
| `EXP-12` | Word+`char_wb` `ComplementNB` `a=0.1` + OOF `sig` + `oof_f1` (`train_natural`) | `0.250` | `0.4680` | `0.6292` | `0.5367` `[0.4826, 0.5918]` | `0.9032` | `0.7200` `[0.6913, 0.7500]` | `0.8492` | `0.8399` | `0.5649` `[0.4893, 0.6346]` | `0.8386` | `0.0911` | `0.0165` | `19.82%` | `1353/191/99/168` | **`Yes`** |
| `EXP-13` | Calibrated Soft-Voting Ensemble (`logreg+svm+sgd_log`) + `oof_f1` (`train_natural`) | `0.300` | `0.5886` | `0.6966` | `0.6381` `[0.5818, 0.6858]` | `0.9306` | `0.7843` `[0.7544, 0.8108]` | `0.8874` | `0.8835` | `0.6794` `[0.6080, 0.7493]` | `0.9133` | `0.0738` | `0.0136` | `17.45%` | `1414/130/81/186` | **`Yes`** |

---

## 4. Paired Post-Cluster Bootstrap Comparisons (`344` `dev.csv` Clusters, `1,000` Resamples, Seed `42`)

Each draw resamples the same 344 development post clusters for both models. The intervals describe variation across posts for fixed predictions. They exclude model training and selection uncertainty. The p column reports twice the smaller empirical tail fraction, capped at one. A zero observed tail is displayed as <0.001 at the 1/1,000 resampling resolution. These exploratory comparisons have no multiplicity adjustment.

| Comparison (`Model B − Model A`) | Actionable F1 `Δ` `[95% CI]` (`p`) | Macro-F1 `Δ` `[95% CI]` (`p`) | PR-AUC `Δ` `[95% CI]` (`p`) | Brier `Δ` `[95% CI]` (`p`, lower better) |
| --- | --- | --- | --- | --- |
| `EXP-03 − EXP-01` *(DEV-T005C erratum)* | **`+0.0650`** `[+0.0392, +0.0902]` (`< 0.001`) | **`+0.0547`** `[+0.0377, +0.0721]` (`< 0.001`) | **`+0.0583`** `[+0.0295, +0.0894]` (`< 0.001`) | **`-0.0475`** `[-0.0513, -0.0439]` (`< 0.001`) |
| `EXP-04 − EXP-03` (`char_wb` only) | `+0.0290` `[-0.0015, +0.0611]` (`0.060`) | **`+0.0215`** `[+0.0021, +0.0418]` (`0.032`) | `-0.0038` `[-0.0461, +0.0438]` (`0.912`) | **`-0.0094`** `[-0.0139, -0.0050]` (`< 0.001`) |
| **`EXP-05 − EXP-03`** (`word+char_wb`) | **`+0.0359`** `[+0.0083, +0.0608]` (`0.010`) | **`+0.0270`** `[+0.0097, +0.0432]` (`0.002`) | **`+0.0316`** `[+0.0056, +0.0581]` (`0.018`) | **`-0.0205`** `[-0.0234, -0.0176]` (`< 0.001`) |
| **`EXP-08 − EXP-03`** (Calibrated LR) | **`+0.0432`** `[+0.0103, +0.0778]` (`0.018`) | **`+0.0369`** `[+0.0163, +0.0583]` (`0.002`) | **`+0.0466`** `[+0.0191, +0.0734]` (`0.002`) | **`-0.0457`** `[-0.0529, -0.0388]` (`< 0.001`) |
| **`EXP-10 − EXP-03`** (Calibrated `LinearSVC`) | **`+0.0622`** `[+0.0225, +0.1044]` (`< 0.001`) | **`+0.0500`** `[+0.0263, +0.0756]` (`< 0.001`) | **`+0.0464`** `[+0.0153, +0.0764]` (`0.004`) | **`-0.0459`** `[-0.0534, -0.0386]` (`< 0.001`) |
| **`EXP-11A − EXP-03`** (Calibrated `sgd_log`) | **`+0.0559`** `[+0.0218, +0.0895]` (`0.002`) | **`+0.0446`** `[+0.0235, +0.0652]` (`< 0.001`) | **`+0.0381`** `[+0.0084, +0.0647]` (`0.006`) | **`-0.0450`** `[-0.0521, -0.0381]` (`< 0.001`) |
| **`EXP-11B − EXP-03`** (Calibrated `sgd_huber`) | **`+0.0515`** `[+0.0209, +0.0811]` (`0.002`) | **`+0.0398`** `[+0.0211, +0.0589]` (`< 0.001`) | **`+0.0481`** `[+0.0128, +0.0813]` (`0.012`) | **`-0.0449`** `[-0.0526, -0.0370]` (`< 0.001`) |
| `EXP-12 − EXP-03` (`ComplementNB`) | **`-0.0520`** `[-0.0945, -0.0026]` (`0.040`) | `-0.0243` `[-0.0511, +0.0065]` (`0.130`) | **`-0.0698`** `[-0.1283, -0.0107]` (`0.010`) | **`-0.0283`** `[-0.0387, -0.0182]` (`< 0.001`) |
| **`EXP-13 − EXP-03`** (Calibrated Ensemble) | **`+0.0493`** `[+0.0153, +0.0842]` (`0.006`) | **`+0.0401`** `[+0.0193, +0.0620]` (`< 0.001`) | **`+0.0447`** `[+0.0174, +0.0702]` (`< 0.001`) | **`-0.0456`** `[-0.0526, -0.0386]` (`< 0.001`) |
| `EXP-10 − EXP-11A` *(Best vs Runner-Up)* | `+0.0063` `[-0.0171, +0.0307]` (`0.560`) | `+0.0054` `[-0.0083, +0.0197]` (`0.414`) | `+0.0084` `[-0.0061, +0.0218]` (`0.258`) | `-0.0009` `[-0.0027, +0.0008]` (`0.270`) |
| `EXP-10 − EXP-08` *(LinearSVC vs Cal LR)* | `+0.0190` `[-0.0027, +0.0410]` (`0.080`) | **`+0.0130`** `[+0.0003, +0.0260]` (`0.046`) | `-0.0002` `[-0.0101, +0.0094]` (`0.990`) | `-0.0002` `[-0.0015, +0.0011]` (`0.730`) |
| `EXP-10 − EXP-13` *(LinearSVC vs Ensemble)* | `+0.0128` `[-0.0099, +0.0370]` (`0.256`) | `+0.0099` `[-0.0033, +0.0243]` (`0.150`) | `+0.0017` `[-0.0087, +0.0118]` (`0.730`) | `-0.0004` `[-0.0017, +0.0010]` (`0.578`) |

EXP-10 improved Actionable F1 over EXP-03 by 0.0622 (95% paired interval 0.0225 to 0.1044). Its advantage over runner-up EXP-11A was 0.0063 (−0.0171 to 0.0307). The latter interval allows either ordering. The narrow positive Macro-F1 interval against EXP-08 also warrants caution given the number of comparisons.

---

## 5. Calibration Diagnostics & Reliability Table (`dev.csv`)

EXP-10 had the lowest development Brier score (0.0735, compared with 0.1194 for EXP-03). EXP-08 had the lowest 10-bin expected calibration error (0.0087, compared with 0.1864 for EXP-03). These comparisons combine changes in feature representation, weighting and calibration. The matched EXP-07 and EXP-08 runs isolate the sigmoid transformation for probability metrics, with Brier moving from 0.0745 to 0.0737 and ECE from 0.0218 to 0.0087.

| Prob Bin | `EXP-03` (`n`, Mean `p`, Emp, Gap) | `EXP-08` (`n`, Mean `p`, Emp, Gap) | `EXP-10` (`n`, Mean `p`, Emp, Gap) | `EXP-13` (`n`, Mean `p`, Emp, Gap) |
| --- | --- | --- | --- | --- |
| `[0.0, 0.1)` | `217` / `0.0668` / `0.0000` / `0.0668` | `1211` / `0.0268` / `0.0248` / **`0.0020`** | `1214` / `0.0296` / `0.0198` / `0.0098` | `1196` / `0.0293` / `0.0226` / `0.0067` |
| `[0.1, 0.2)` | `528` / `0.1425` / `0.0114` / `0.1311` | `185` / `0.1454` / `0.1459` / **`0.0005`** | `196` / `0.1458` / `0.1837` / `0.0379` | `199` / `0.1450` / `0.1558` / `0.0108` |
| `[0.2, 0.3)` | `269` / `0.2445` / `0.0297` / `0.2148` | `96` / `0.2453` / `0.2500` / **`0.0047`** | `95` / `0.2430` / `0.2316` / `0.0115` | `100` / `0.2439` / `0.2300` / `0.0138` |
| `[0.3, 0.4)` | `222` / `0.3478` / `0.0856` / `0.2622` | `73` / `0.3519` / `0.3151` / `0.0368` | `61` / `0.3481` / `0.3607` / `0.0125` | `69` / `0.3492` / `0.3188` / `0.0303` |
| `[0.4, 0.5)` | `132` / `0.4515` / `0.1894` / `0.2621` | `56` / `0.4497` / `0.4821` / `0.0324` | `57` / `0.4473` / `0.4386` / **`0.0087`** | `56` / `0.4432` / `0.4464` / **`0.0032`** |
| `[0.5, 0.6)` | `125` / `0.5474` / `0.2400` / `0.3074` | `49` / `0.5478` / `0.4898` / `0.0580` | `44` / `0.5466` / `0.5682` / `0.0216` | `54` / `0.5431` / `0.5926` / `0.0495` |
| `[0.6, 0.7)` | `99` / `0.6433` / `0.3434` / `0.2999` | `36` / `0.6526` / `0.6944` / `0.0419` | `32` / `0.6555` / `0.6875` / `0.0320` | `37` / `0.6479` / `0.7297` / `0.0819` |
| `[0.7, 0.8)` | `103` / `0.7529` / `0.5243` / `0.2287` | `39` / `0.7558` / `0.7692` / `0.0134` | `38` / `0.7468` / `0.8158` / `0.0690` | `39` / `0.7549` / `0.7436` / `0.0113` |
| `[0.8, 0.9)` | `70` / `0.8474` / `0.7857` / `0.0617` | `25` / `0.8540` / `0.8400` / `0.0140` | `31` / `0.8484` / `0.7419` / `0.1064` | `23` / `0.8504` / `0.7826` / `0.0678` |
| `[0.9, 1.0]` | `46` / `0.9409` / `0.7826` / `0.1583` | `41` / `0.9540` / `0.8780` / `0.0760` | `43` / `0.9582` / `0.8605` / `0.0977` | `38` / `0.9510` / `0.8684` / `0.0826` |
| **Summary** | `Brier 0.1194`, `ECE 0.1864` | `Brier 0.0737`, **`ECE 0.0087`** | **`Brier 0.0735`**, `ECE 0.0186` | `Brier 0.0738`, `ECE 0.0136` |

---

## 6. Precision–Recall & Threshold Trade-Off Analysis (Diagnostic Only)

The thresholds marked `t*` were frozen on training folds. The other development operating points illustrate the precision–recall trade-off.

| Threshold | `EXP-10` P | `EXP-10` R | `EXP-10` F1 | `EXP-10` Pred% (`FP/FN`) | `EXP-08` P | `EXP-08` R | `EXP-08` F1 | `EXP-08` Pred% (`FP/FN`) |
| ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- |
| `0.150` | `0.4682` | `0.8539` | `0.6048` | `26.89%` (`259/39`) | `0.4608` | `0.8577` | `0.5995` | `27.44%` (`268/38`) |
| `0.200` | `0.5162` | `0.7753` | `0.6198` | `22.14%` (`194/60`) | `0.5060` | `0.7865` | `0.6158` | `22.92%` (`205/57`) |
| `0.250` | `0.5627` | `0.7228` | `0.6328` | `18.94%` (`150/74`) | `0.5467` | `0.7228` | `0.6226` | `19.49%` (`160/74`) |
| `0.300` | `0.6046` | `0.6929` | `0.6457` | `16.90%` (`121/82`) | `0.5831` | `0.6966` | `0.6348` | `17.61%` (`133/81`) |
| **`0.315` (`EXP-08 t*`)** | — | — | — | — | **`0.5890`** | **`0.6816`** | **`0.6319`** | **`17.06%` (`127/85`)** |
| **`0.335` (`EXP-10 t*`)** | **`0.6325`** | **`0.6704`** | **`0.6509`** | **`15.63%` (`104/88`)** | — | — | — | — |
| `0.350` | `0.6364` | `0.6554` | `0.6458` | `15.19%` (`100/92`) | `0.6219` | `0.6592` | `0.6400` | `15.63%` (`107/91`) |
| `0.400` | `0.6653` | `0.6105` | `0.6367` | `13.53%` (`82/104`) | `0.6626` | `0.6105` | `0.6355` | `13.58%` (`83/104`) |
| `0.500` *(default)* | `0.7340` | `0.5169` | `0.6066` | `10.38%` (`50/129`) | `0.7158` | `0.5094` | `0.5952` | `10.49%` (`54/131`) |
| `0.600` *(high-prec)* | `0.7847` | `0.4232` | `0.5499` | `7.95%` (`31/154`) | `0.7943` | `0.4195` | `0.5490` | `7.79%` (`29/155`) |
| `0.700` *(strict-prec)* | `0.8125` | `0.3408` | `0.4802` | `6.18%` (`21/176`) | `0.8286` | `0.3258` | `0.4677` | `5.80%` (`18/180`) |

The EXP-07-PREC60 training precision floor of 0.60 yielded 0.5868 precision and 0.6966 recall on development data. For EXP-10, raising the threshold from 0.335 to 0.500 would avoid 54 false positives and miss 41 more positives. The recorded threshold stays at 0.335.

---

## 7. Language-Specific & Slice Performance (`dev.csv`, Raw Denominators Included)

| Slice | Raw Support (`n`, `pos`) | `EXP-03` (`F1 / PR / FP`) | `EXP-05` (`F1 / PR / FP`) | `EXP-08` (`F1 / PR / FP`) | **`EXP-10`** (`F1 / PR / FP`) | `EXP-11A` (`F1 / PR / FP`) | `EXP-13` (`F1 / PR / FP`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `language=eng` | `537` (`53` pos) | `0.6269 / 0.7011 / 39` | `0.6504 / 0.7047 / 30` | `0.6786 / 0.7163 / 21` | `0.6731 / 0.7110 / 16` | `0.6847 / 0.7099 / 20` | `0.6726 / 0.7184 / 22` |
| **`language=fil`** | `653` (`70` pos) | `0.5567 / 0.5979 / 70` | `0.6127 / 0.6181 / 50` | `0.6234 / 0.6422 / 36` | **`0.6486 / 0.6438 / 30`** | `0.6275 / 0.6305 / 35` | `0.6194 / 0.6377 / 37` |
| **`language=mixed`** | `621` (`144` pos) | `0.5916 / 0.6575 / 125` | `0.6215 / 0.6931 / 100` | `0.6194 / 0.6946 / 70` | **`0.6443 / 0.6948 / 58`** | `0.6387 / 0.6897 / 67` | `0.6349 / 0.6933 / 71` |
| **`token_length<=5`** | `569` (`30` pos) | `0.5238 / 0.5217 / 32` | `0.5714 / 0.5345 / 25` | `0.6176 / 0.5852 / 17` | **`0.6197 / 0.6079 / 19`** | `0.6087 / 0.5592 / 18` | `0.6286 / 0.5764 / 18` |
| `token_length>5` | `1242` (`237` pos) | `0.5974 / 0.6788 / 202` | `0.6318 / 0.7120 / 155` | `0.6339 / 0.7153 / 110` | **`0.6555 / 0.7127 / 85`** | `0.6495 / 0.7104 / 104` | `0.6394 / 0.7141 / 112` |
| `adjudicated_by=llm_adjudicator` | `1716` (`255` pos) | `0.5820 / 0.6242 / 225` | `0.6194 / 0.6543 / 173` | `0.6241 / 0.6694 / 122` | **`0.6438 / 0.6690 / 101`** | `0.6362 / 0.6609 / 118` | `0.6306 / 0.6678 / 125` |
| `adjudicated_by=auto_annotator` | `95` (`12` pos) | `0.7273 / 0.9177 / 9` | `0.7333 / 0.9395 / 7` | `0.7857 / 0.9345 / 5` | `0.8000 / 0.9269 / 3` | `0.8148 / 0.9400 / 4` | `0.7857 / 0.9412 / 5` |
| `source_page=seen_in_train` | `1765` (`267` pos) | `0.5921 / 0.6371 / 230` | `0.6256 / 0.6674 / 179` | `0.6319 / 0.6824 / 127` | **`0.6509 / 0.6823 / 104`** | `0.6446 / 0.6740 / 122` | `0.6392 / 0.6805 / 129` |
| **`source_page=unseen_in_train`** | `46` (`0` pos) | `n/a / n/a / 4` (`8.7%` FPR) | `n/a / n/a / 1` (`2.2%`) | **`n/a / n/a / 0` (`0.0%`)** | **`n/a / n/a / 0` (`0.0%`)** | **`n/a / n/a / 0` (`0.0%`)** | `n/a / n/a / 1` (`2.2%`) |

- Compared with EXP-03, EXP-10 gained 9.19 percentage points in Filipino Actionable F1 and 9.59 points for comments of five tokens or fewer. Only 30 short comments were positive. The matched EXP-05 vs EXP-03 feature comparison shows smaller gains of 5.60 and 4.76 points respectively.
- On unseen pages, EXP-10 had zero false positives in 46 observations, compared with four for EXP-03. No positives were available to measure recall.
- EXP-10 average precision was 0.9269 on the 95 auto-annotator rows and 0.6690 on the 1,716 LLM-adjudicator rows. Different class distributions and case mix limit interpretation. Neither slice measures independent human agreement.

---

## 8. Sanitized Aggregate Error Analysis (`EXP-10` vs `EXP-03`, Zero Raw Comments)

| Error Dimension | `EXP-03` (`FP / FPR`, `FN / FNR`) | `EXP-10` (`FP / FPR`, `FN / FNR`) | Shift (`EXP-10 − EXP-03`) |
| --- | --- | --- | --- |
| **Overall (`1,811` rows)** | `234` (`15.16%`) / `58` (`21.72%`) | **`104` (`6.74%`)** / `88` (`32.96%`) | **`-130` FPs (`-55.6%`)**, `+30` FNs |
| `language=eng` (`484` neg / `53` pos) | `39` (`8.06%`) / `11` (`20.75%`) | `16` (`3.31%`) / `18` (`33.96%`) | `-23` FPs, `+7` FNs |
| `language=fil` (`583` neg / `70` pos) | `70` (`12.01%`) / `16` (`22.86%`) | `30` (`5.15%`) / `22` (`31.43%`) | `-40` FPs, `+6` FNs |
| `language=mixed` (`477` neg / `144` pos) | `125` (`26.21%`) / `31` (`21.53%`) | `58` (`12.16%`) / `48` (`33.33%`) | `-67` FPs, `+17` FNs |
| `token_length<=5` (`539` neg / `30` pos) | `32` (`5.94%`) / `8` (`26.67%`) | `19` (`3.53%`) / `8` (`26.67%`) | `-13` FPs, **`0` extra FNs** |
| `token_length>5` (`1,005` neg / `237` pos) | `202` (`20.10%`) / `50` (`21.10%`) | `85` (`8.46%`) / `80` (`33.76%`) | `-117` FPs, `+30` FNs |
| `has_placeholder=true` (`96` neg / `24` pos) | `15` (`15.63%`) / `4` (`16.67%`) | `3` (`3.13%`) / `9` (`37.50%`) | `-12` FPs (`-80%`), `+5` FNs |
| `source_page=unseen` (`46` neg / `0` pos) | `4` (`8.70%`) / `n/a` | **`0` (`0.00%`)** / `n/a` | `-4` FPs (`-100%`) |
| **FP Confidence Buckets** | `ge 0.80`: `25`; `0.65–0.80`: `73`; `0.50–0.65`: `136`; `<0.50`: `0` | `ge 0.80`: `14`; `0.65–0.80`: `14`; `0.50–0.65`: `22`; `0.335–0.50`: `54` | High-conf FPs (`>=0.80`) cut `25 → 14` |
| **FN Confidence Buckets** | `<0.20`: `6`; `0.20–0.35`: `17`; `0.35–0.50`: `35` | `<0.20`: `60`; `0.20–0.335`: `28`; `>=0.335`: `0` | 60 of 88 missed positives scored below 0.20 |

**Top Aggregate Linear Feature Weights (Sanitized N-Grams Only, Zero Raw Comments):**
- **`EXP-10` Top Positive (Actionable):** `word__sana (+1.78)`, `word__dapat (+1.60)`, `word__please (+1.13)`, `word__paki (+0.98)`, `word__ban (+0.87)`, `word__din (+0.84)`, `word__ng (+0.77)`, `word__nyo (+0.75)`, `word__naman po (+0.74)`, `word__should (+0.73)`.
- **`EXP-10` Top Negative (Other / Disambiguators):** `word__ako (-0.55)`, `word__kailan (-0.55)`, `word__sana ako (-0.52)`, `word__ano (-0.51)`, `word__ba (-0.49)`, `word__sana all (-0.48)`, `word__si (-0.46)`, `char__ano (-0.45)`, `word__paano (-0.44)`, `word__ganito (-0.44)`.
- These coefficients describe associations within EXP-10. Their scale depends on the estimator and features. Aggregate scores cannot establish the intent behind a missed comment or explain which change reduced false positives.

---

## 9. Stage 3 Candidate Recommendation & External Checkpoint Inventory

> The next proposed step is a human-reference diagnostic. Of 300 annotated comments, 205 overlap training, 55 overlap development and 40 remain locked in test. The 55 development cases have already contributed to candidate comparison. Any such diagnostic must account for sampling and selection exposure. Final selection and test evaluation remain outside this milestone.

**Candidates for a future human-reference diagnostic**
1. **EXP-10 is the primary recommendation.** Unweighted LinearSVC with C=0.25, word unigrams and bigrams plus character boundary n-grams of length 3–5, sigmoid calibration and threshold 0.335 yielded the highest Actionable F1 and Macro-F1 and lowest Brier score. It also led on Filipino and mixed-language F1. Compared with EXP-03 it missed 30 additional positives, including 17 mixed-language comments.
2. **EXP-08 is the calibration comparator.** The logistic model with C=2 and threshold 0.315 had the lowest ECE. Its average precision was 0.6814 versus 0.6812 for EXP-10. EXP-11B led on average precision at 0.6828.
3. **EXP-13 is an optional ensemble comparator.** Its threshold of 0.300 yielded Actionable F1 of 0.6381 and average precision of 0.6794.

Balanced EXP-09 achieved higher recall (0.9026) but lower precision (0.3679) than its natural-training counterpart EXP-08. Its Actionable F1 was 10.91 points lower and average precision was 6.06 points lower. EXP-12 trailed EXP-03 by 5.20 points in F1 and 6.98 points in average precision.

### External Checkpoint SHA-256 Inventory (Stored Outside Git; All Reload Parity `PASS`, `atol=1e-12`, `test_split_accessed: false`)

| Experiment | Checkpoint `model.joblib` SHA-256 | Reload Parity | `test_split_accessed` |
| --- | --- | --- | --- |
| `EXP-04` | `bb4723096a94f6b5d5123deef9e7aadbfb2817ab0a0427a7ef4105328fb9269e` | `PASS (max_diff=0.0)` | `false` |
| `EXP-05` | `e266285bec2e1fd8cc03048602e4a9269ef488cfed0def2857492157397bdee6` | `PASS (max_diff=0.0)` | `false` |
| `EXP-06` | `9ebc646a9472ff13ee0e75698d3aa83024c02a28cfb792c58ec78fca692ec753` | `PASS (max_diff=0.0)` | `false` |
| `EXP-07` | `fbb9137fd69c986fc148d10ce818533cc844bc67c6d7da6f8d5c3e246f932d93` | `PASS (max_diff=0.0)` | `false` |
| `EXP-07-PREC60` | `00a363ed8ae3cd51e5ed78fc85c925e8577736ad60cd8d2ee10abc4bd146f72b` | `PASS (max_diff=0.0)` | `false` |
| `EXP-08` | `b1332508e057de4bc6bf9aa74930f92053adad4bc7d71d8351702abae041d5ae` | `PASS (max_diff=0.0)` | `false` |
| `EXP-09` | `1ad90624b856dc8a8114bfcf33b28e16e8ac06ec5425893058aefdd0eb16c7f2` | `PASS (max_diff=0.0)` | `false` |
| `EXP-10` | `3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378` | `PASS (max_diff=0.0)` | `false` |
| `EXP-11A` | `77fb80650443ad09b09fc96d11d48036baeb00834c9487d3e757fdebaf28e418` | `PASS (max_diff=0.0)` | `false` |
| `EXP-11B` | `aad7b391de9a2dbb768fb958861fd0baca2cc76965fb5edc7b7e704dd72d93b3` | `PASS (max_diff=0.0)` | `false` |
| `EXP-12` | `0eb185978f30f41cc4e1d4815a4dee320e35710bb1c691c12cb7564ca78ba217` | `PASS (max_diff=0.0)` | `false` |
| `EXP-13` | `a44f3b2a72e7bd34aed4e9458bc860b99d16dfa79586354d6a0453319e9431c6` | `PASS (max_diff=0.0)` | `false` |

## 10. Corrected training-only grid comparison

The four retained settings led their respective grids by pooled training average precision under the corrected calibration procedure. This is a retrospective check of the original choices. For LinearSVC, C=0.1 gave higher training F1 (0.6412 vs 0.6377) and lower Brier (0.0751 vs 0.0759) than C=0.25, with slightly lower average precision (0.6620 vs 0.6627). No additional setting was evaluated on development data.

The 35 additional rows below use the corresponding family's recorded configuration from the [summary](dev-t006-optimization-summary.json), varying only the indicated parameters. The four retained rows reuse the corrected OOF records. Each additional row has a unique screening ID. These are training diagnostics without standalone checkpoints.

To reproduce the comparison, use the [engine revision](https://github.com/CarllyTopps/nlp-final-project/commit/5e79a364cc1b586d52afe26bf4da05a33a392d4d) and the pinned natural training view. Follow section 1.2 using the same five outer partitions for all settings. Within each partition, fit TF-IDF separately for each inner split and for the outer training set. Reuse each sparse matrix only among configurations sharing that fold and vectorizer. Fit each classifier on the corresponding training matrix. Use decision scores or clipped log odds for ComplementNB. Fit each sigmoid on the inner OOF scores, transform the outer scores, then pool outer predictions and apply `oof_f1`. Rank settings within each family by average precision. The follow-up used one BLAS and OpenMP thread and wrote no models.

| Run | Parameter | Penalty | Class weight | Threshold | Average precision | Actionable F1 | Macro-F1 | Brier |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| **EXP-10** | C=0.25 | l2 | none | 0.335 | 0.662743 | 0.637716 | 0.787610 | 0.075860 |
| EXP-10-CV01 | C=0.1 | l2 | none | 0.350 | 0.661995 | 0.641191 | 0.789662 | 0.075070 |
| EXP-10-CV02 | C=0.1 | l2 | balanced | 0.290 | 0.656126 | 0.636364 | 0.783864 | 0.075527 |
| EXP-10-CV03 | C=0.25 | l2 | balanced | 0.270 | 0.655323 | 0.631043 | 0.779664 | 0.076384 |
| EXP-10-CV04 | C=0.5 | l2 | none | 0.320 | 0.653190 | 0.629586 | 0.782118 | 0.077631 |
| EXP-10-CV05 | C=0.5 | l2 | balanced | 0.345 | 0.647848 | 0.626010 | 0.780914 | 0.077944 |
| EXP-10-CV06 | C=1 | l2 | none | 0.300 | 0.639651 | 0.617568 | 0.773917 | 0.079627 |
| EXP-10-CV07 | C=1 | l2 | balanced | 0.300 | 0.637158 | 0.619029 | 0.774623 | 0.079753 |
| EXP-10-CV08 | C=2 | l2 | none | 0.315 | 0.626834 | 0.607704 | 0.769103 | 0.081339 |
| EXP-10-CV09 | C=2 | l2 | balanced | 0.320 | 0.625842 | 0.609862 | 0.770517 | 0.081395 |
| **EXP-11A** | alpha=0.0001 | l2 | none | 0.320 | 0.663483 | 0.635870 | 0.785202 | 0.075613 |
| EXP-11A-CV01 | alpha=0.0001 | l2 | balanced | 0.265 | 0.660665 | 0.636101 | 0.782392 | 0.075490 |
| EXP-11A-CV02 | alpha=3e-05 | l2 | none | 0.315 | 0.659592 | 0.626854 | 0.780098 | 0.076827 |
| EXP-11A-CV03 | alpha=3e-05 | elasticnet | none | 0.260 | 0.658390 | 0.631729 | 0.779231 | 0.076571 |
| EXP-11A-CV04 | alpha=0.0001 | elasticnet | none | 0.305 | 0.656987 | 0.639816 | 0.787069 | 0.075823 |
| EXP-11A-CV05 | alpha=3e-05 | elasticnet | balanced | 0.280 | 0.656045 | 0.631465 | 0.779697 | 0.076700 |
| EXP-11A-CV06 | alpha=3e-05 | l2 | balanced | 0.345 | 0.655963 | 0.628503 | 0.782043 | 0.077118 |
| EXP-11A-CV07 | alpha=0.0001 | elasticnet | balanced | 0.305 | 0.655485 | 0.637813 | 0.785480 | 0.075519 |
| EXP-11A-CV08 | alpha=0.0003 | l2 | none | 0.305 | 0.648199 | 0.634600 | 0.784423 | 0.076641 |
| EXP-11A-CV09 | alpha=1e-05 | elasticnet | none | 0.305 | 0.648071 | 0.623672 | 0.777073 | 0.078600 |
| EXP-11A-CV10 | alpha=1e-05 | l2 | none | 0.325 | 0.647668 | 0.624363 | 0.778769 | 0.078783 |
| EXP-11A-CV11 | alpha=0.0003 | l2 | balanced | 0.310 | 0.646814 | 0.634034 | 0.783530 | 0.076226 |
| EXP-11A-CV12 | alpha=1e-05 | l2 | balanced | 0.300 | 0.643026 | 0.614989 | 0.770546 | 0.079585 |
| EXP-11A-CV13 | alpha=1e-05 | elasticnet | balanced | 0.300 | 0.641622 | 0.618519 | 0.773002 | 0.079669 |
| EXP-11A-CV14 | alpha=0.0003 | elasticnet | balanced | 0.295 | 0.628607 | 0.635812 | 0.784264 | 0.077795 |
| EXP-11A-CV15 | alpha=0.0003 | elasticnet | none | 0.280 | 0.616647 | 0.625337 | 0.778664 | 0.080097 |
| **EXP-11B** | alpha=0.0003 | l2 | none | 0.280 | 0.651684 | 0.623894 | 0.776011 | 0.078387 |
| EXP-11B-CV01 | alpha=0.0003 | l2 | balanced | 0.340 | 0.644747 | 0.621927 | 0.777179 | 0.078970 |
| EXP-11B-CV02 | alpha=0.0001 | l2 | none | 0.320 | 0.627899 | 0.605784 | 0.766607 | 0.081825 |
| EXP-11B-CV03 | alpha=0.0001 | l2 | balanced | 0.295 | 0.626915 | 0.603584 | 0.762611 | 0.082148 |
| EXP-11B-CV04 | alpha=1e-05 | l2 | balanced | 0.305 | 0.608879 | 0.593448 | 0.758322 | 0.084466 |
| EXP-11B-CV05 | alpha=3e-05 | l2 | none | 0.290 | 0.607214 | 0.584737 | 0.751307 | 0.084538 |
| EXP-11B-CV06 | alpha=3e-05 | l2 | balanced | 0.325 | 0.605174 | 0.587789 | 0.755800 | 0.084960 |
| EXP-11B-CV07 | alpha=1e-05 | l2 | none | 0.305 | 0.604024 | 0.589697 | 0.755214 | 0.084931 |
| **EXP-12** | alpha=0.1 | — | none | 0.250 | 0.531541 | 0.538352 | 0.723038 | 0.093494 |
| EXP-12-CV01 | alpha=0.25 | — | none | 0.265 | 0.508243 | 0.519374 | 0.714328 | 0.096634 |
| EXP-12-CV02 | alpha=0.5 | — | none | 0.245 | 0.435806 | 0.448921 | 0.670227 | 0.105378 |
| EXP-12-CV03 | alpha=1 | — | none | 0.185 | 0.303785 | 0.338479 | 0.578851 | 0.117604 |
| EXP-12-CV04 | alpha=2 | — | none | 0.135 | 0.202736 | 0.280661 | 0.439851 | 0.124054 |
