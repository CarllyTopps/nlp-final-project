"""Synthetic tests for DEV-T006A optimization, OOF calibration/thresholding, bootstrap diff, and diagnostics."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from civiclens_nlp.artifacts import load_checkpoint, save_checkpoint
from civiclens_nlp.cli import main as cli_main
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.evaluate import (
    compute_calibration_diagnostics,
    compute_error_analysis,
    extract_top_features,
    paired_cluster_bootstrap_diff,
)
from civiclens_nlp.features import GuardedTextVectorizer, build_tfidf_vectorizer
from civiclens_nlp.loader import ManifestError, UnsafeArchiveError, load_training_bundle
from civiclens_nlp.predict import analyze_batch_with_checkpoint
from civiclens_nlp.schema import (
    ALLOWED_TEXT_COL,
    FORBIDDEN_FEATURE_COLS,
    FeatureLeakageError,
    extract_slice_metadata,
)
from civiclens_nlp.train import predict_with_threshold, train_and_evaluate_dev
from conftest import build_manifest, build_synthetic_split_rows, write_synthetic_zip


def test_char_wb_and_word_and_char_placeholder_safety_blocklist_and_oov(
    synthetic_zip: Path,
) -> None:
    # 1. Placeholder-safe char_wb separates uppercase <URL> char n-grams from lowercase 'url'.
    corpus = [
        "Please check <URL> and ask <NAME> about url name po",
        "Pakiayos po <URL> sa kanto with url link",
    ]
    char_vec = build_tfidf_vectorizer(
        feature_mode="char_wb",
        char_ngram_range=(3, 5),
        min_df=1,
        max_df=1.0,
        preserve_placeholders=True,
    )
    char_vec.fit(corpus)
    char_vocab = set(char_vec.get_feature_names_out())
    assert "<UR" in char_vocab and "URL" in char_vocab and "RL>" in char_vocab
    assert "url" in char_vocab

    # 2. word_and_char respects transformer_weights and blocks all 33 forbidden columns.
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    for mode in ("char_wb", "word_and_char"):
        guarded = GuardedTextVectorizer(
            feature_mode=mode,
            ngram_range=(1, 2),
            char_ngram_range=(3, 5),
            min_df=1,
            max_df=1.0,
            char_min_df=1,
            word_weight=1.0,
            char_weight=0.7,
        )
        mat = guarded.fit_dataframe(bundle.train_natural)
        assert mat.shape[0] == len(bundle.train_natural)
        assert mat.shape[1] > 0
        for forbidden_col in ("label", "annotation_rule", "adjudicated_by", "source_page"):
            assert forbidden_col in FORBIDDEN_FEATURE_COLS
            with pytest.raises(FeatureLeakageError):
                guarded.fit_dataframe(bundle.train_natural, feature_cols=(forbidden_col,))

    # 3. OOV dev-only token never leaks into char_wb or word_and_char vocabulary.
    sentinel = "q9z8x7devonlycharprobe"
    bundle.dev.loc[0, ALLOWED_TEXT_COL] = f"{bundle.dev.loc[0, ALLOWED_TEXT_COL]} {sentinel}"
    for mode in ("char_wb", "word_and_char"):
        cfg = ExperimentConfig(
            experiment_id=f"OOV-{mode}",
            train_view="train_natural",
            bootstrap_resamples=0,
            vectorizer=VectorizerConfig(
                feature_mode=mode,
                ngram_range=(1, 2),
                char_ngram_range=(3, 5),
                min_df=1,
                max_df=1.0,
                char_min_df=1,
                word_weight=1.0,
                char_weight=0.8,
            ),
        )
        run = train_and_evaluate_dev(bundle, cfg)
        feats = list(run.pipeline.named_steps["tfidf"].get_feature_names_out())
        assert all("q9z8x" not in f for f in feats)


@pytest.mark.parametrize(
    "exp_id,model_cfg",
    [
        ("FAM-LR-POSW", ModelConfig(model_type="logreg", c_value=1.0, pos_weight=3.0)),
        ("FAM-SVM-SIG", ModelConfig(model_type="linear_svm", c_value=1.0, class_weight="balanced", calibration_method="sigmoid")),
        ("FAM-SVM-ISO", ModelConfig(model_type="linear_svm", c_value=1.0, calibration_method="isotonic")),
        ("FAM-SGD-L2", ModelConfig(model_type="sgd_log", penalty="l2", alpha=1e-4, class_weight="balanced")),
        ("FAM-SGD-ENET", ModelConfig(model_type="sgd_log", penalty="elasticnet", alpha=1e-4, l1_ratio=0.2)),
        ("FAM-SGD-HUBER", ModelConfig(model_type="sgd_huber", alpha=1e-4, class_weight="balanced", calibration_method="sigmoid")),
        ("FAM-CNB", ModelConfig(model_type="complement_nb", nb_alpha=0.5, calibration_method="sigmoid")),
        (
            "FAM-ENSEMBLE",
            ModelConfig(
                model_type="calibrated_ensemble",
                c_value=1.0,
                class_weight="balanced",
                nb_alpha=0.5,
                calibration_method="sigmoid",
                ensemble_members=("logreg", "linear_svm", "complement_nb"),
                ensemble_weights=(0.4, 0.4, 0.2),
            ),
        ),
    ],
)
def test_all_classical_families_determinism_probs_and_checkpoint_reload_parity(
    synthetic_zip: Path,
    tmp_path: Path,
    exp_id: str,
    model_cfg: ModelConfig,
) -> None:
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id=exp_id,
        train_view="train_natural",
        random_seed=42,
        oof_folds=3,
        bootstrap_resamples=10,
        vectorizer=VectorizerConfig(
            feature_mode="word_and_char",
            ngram_range=(1, 2),
            char_ngram_range=(3, 4),
            min_df=1,
            max_df=1.0,
            char_min_df=1,
        ),
        model=model_cfg,
    )

    run_1 = train_and_evaluate_dev(bundle, cfg)
    run_2 = train_and_evaluate_dev(bundle, cfg)

    dev_texts = bundle.dev[ALLOWED_TEXT_COL].tolist()
    p1, s1 = predict_with_threshold(run_1.pipeline, dev_texts, threshold=run_1.decision_threshold)
    p2, s2 = predict_with_threshold(run_2.pipeline, dev_texts, threshold=run_2.decision_threshold)

    assert np.all((s1 >= 0.0) & (s1 <= 1.0))
    assert np.array_equal(p1, p2)
    assert np.allclose(s1, s2, rtol=0.0, atol=1e-12)
    assert run_1.dev_report["overall"] == run_2.dev_report["overall"]

    # External checkpoint serialization & exact reload parity.
    ckpt_dir = tmp_path / exp_id
    save_checkpoint(run_1, ckpt_dir, allow_inside_repo=False)
    loaded = load_checkpoint(ckpt_dir, verify_sha256=True)
    p_rel, s_rel = predict_with_threshold(loaded.pipeline, dev_texts, threshold=loaded.decision_threshold)
    assert np.array_equal(p1, p_rel)
    assert np.allclose(s1, s_rel, rtol=0.0, atol=1e-12)

    # Top feature extraction works cleanly on all linear/NB/ensemble models.
    top_feats = extract_top_features(loaded.pipeline, top_k=5)
    assert top_feats is not None


def test_model_config_rejects_conflicting_class_weight_and_pos_weight() -> None:
    with pytest.raises(ValueError, match="not both"):
        ModelConfig(model_type="logreg", class_weight="balanced", pos_weight=2.5)


@pytest.mark.parametrize(
    "cal_method,threshold_policy,precision_floor",
    [
        ("sigmoid", "oof_f1", None),
        ("isotonic", "oof_f1", None),
        ("sigmoid", "oof_precision_floor", 0.6),
    ],
)
def test_oof_calibration_and_threshold_selection_are_strictly_invariant_to_dev_mutations(
    synthetic_zip: Path,
    tmp_path: Path,
    cal_method: str,
    threshold_policy: str,
    precision_floor: float | None,
) -> None:
    """Proves dev.csv NEVER leaks into model weights, OOF calibrator, or chosen threshold t*."""
    bundle_orig = load_training_bundle(synthetic_zip, allow_test=False)
    bundle_mut_dev = load_training_bundle(synthetic_zip, allow_test=False)

    # Aggressively mutate dev.csv labels AND texts in bundle_mut_dev.
    bundle_mut_dev.dev["label"] = bundle_mut_dev.dev["label"].map({"0": "1", "1": "0"})
    bundle_mut_dev.dev["label_str"] = bundle_mut_dev.dev["label"].map(
        {"1": "actionable", "0": "other"}
    )
    bundle_mut_dev.dev[ALLOWED_TEXT_COL] = [
        f"Completely unrelated mutated dev sentence number {i}"
        for i in range(len(bundle_mut_dev.dev))
    ]

    cfg = ExperimentConfig(
        experiment_id=f"ZERO-LEAK-{cal_method}-{threshold_policy}",
        train_view="train_natural",
        random_seed=42,
        threshold_policy=threshold_policy,  # type: ignore[arg-type]
        precision_floor=precision_floor,
        oof_folds=3,
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(
            model_type="logreg",
            c_value=1.0,
            class_weight="balanced",
            calibration_method=cal_method,  # type: ignore[arg-type]
        ),
    )

    run_a = train_and_evaluate_dev(bundle_orig, cfg)
    run_b = train_and_evaluate_dev(bundle_mut_dev, cfg)

    # Chosen threshold, OOF report, and probe probabilities must be 100% identical!
    assert run_a.decision_threshold == run_b.decision_threshold
    assert run_a.oof_report == run_b.oof_report
    assert run_a.confidence_calibrated is True
    assert run_a.calibration_method == cal_method

    probes = [
        "Please repair the flooded canal along Zone 1 road.",
        "Salamat po sa anunsyo ng departamento.",
        "Paki-inspect po ang street light sa kanto.",
    ]
    pa, sa = predict_with_threshold(run_a.pipeline, probes, threshold=run_a.decision_threshold)
    pb, sb = predict_with_threshold(run_b.pipeline, probes, threshold=run_b.decision_threshold)
    assert np.array_equal(pa, pb)
    assert np.allclose(sa, sb, rtol=0.0, atol=1e-12)

    # Natural-prior OOF calibration propagates confidenceCalibrated=True to predict.py contract.
    ckpt_dir = tmp_path / f"cal_{cal_method}_{threshold_policy}"
    save_checkpoint(run_a, ckpt_dir, allow_inside_repo=False)
    loaded = load_checkpoint(ckpt_dir, verify_sha256=True)
    assert loaded.confidence_calibrated is True
    assert loaded.decision_threshold == pytest.approx(run_a.decision_threshold)

    req = {
        "schemaVersion": 1,
        "batch": {
            "schemaVersion": 1,
            "postRef": "https://www.facebook.com/syn/posts/123",
            "surface": "regular",
            "scope": {"includeReplies": False},
            "status": "complete",
            "comments": [
                {"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": probes[0]}
            ],
            "coverage": {
                "collected": 1,
                "reportedEligibleTotal": None,
                "duplicatesSuppressed": 0,
                "skippedCandidates": 0,
                "topLevel": {"state": "complete", "collected": 1},
                "replies": {"state": "excluded", "collected": 0},
            },
            "issues": [],
        },
        "scope": {"includeRepliesInAnalysis": False},
    }
    res = analyze_batch_with_checkpoint(req, loaded)
    assert res["capabilities"] == {"supportsConfidence": True, "confidenceCalibrated": True}


def test_calibrated_train_balanced_still_flags_prior_shift_and_not_calibrated(
    synthetic_zip: Path,
) -> None:
    """Calibrating on 50/50 train_balanced must NOT falsely claim natural-prior calibration."""
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id="BAL-CAL-HONEST",
        train_view="train_balanced",
        oof_folds=3,
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(model_type="linear_svm", calibration_method="sigmoid"),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    assert run.confidence_calibrated is False
    assert run.dev_report["calibration"]["confidence_calibrated"] is False
    assert run.dev_report["calibration"]["prior_shift_flagged"] is True


def test_paired_cluster_bootstrap_diff_self_zero_and_significant_gain() -> None:
    rng = np.random.default_rng(123)
    # Construct 30 clusters x 4 rows = 120 rows where Model B is clearly stronger than Model A.
    groups = np.repeat([f"post_{i:02d}" for i in range(30)], 4)
    y_true = np.tile(np.array([1, 0, 0, 0], dtype=np.int64), 30)

    # Weak Model A: near-random noisy probabilities around 0.5
    prob_a = np.clip(0.45 + 0.1 * rng.standard_normal(len(y_true)), 0.05, 0.95)
    pred_a = (prob_a >= 0.5).astype(np.int64)

    # Strong Model B: high probability on positives, low on negatives
    prob_b = np.where(y_true == 1, 0.88, 0.08)
    pred_b = (prob_b >= 0.5).astype(np.int64)

    # 1. Self-comparison yields exact 0 delta and p_value == 1.0.
    self_diff = paired_cluster_bootstrap_diff(
        y_true, pred_b, prob_b, pred_b, prob_b, groups, n_resamples=200, seed=42
    )
    for m_stats in self_diff["metrics"].values():
        assert m_stats["delta"] == 0.0
        assert m_stats["ci_lower"] == 0.0
        assert m_stats["ci_upper"] == 0.0
        assert m_stats["p_value"] == 1.0
        assert m_stats["ci_excludes_zero"] is False

    # 2. Deterministic repeatability under identical seed.
    diff_1 = paired_cluster_bootstrap_diff(
        y_true, pred_a, prob_a, pred_b, prob_b, groups, n_resamples=300, seed=42
    )
    diff_2 = paired_cluster_bootstrap_diff(
        y_true, pred_a, prob_a, pred_b, prob_b, groups, n_resamples=300, seed=42
    )
    assert diff_1 == diff_2

    # 3. Stronger Model B beats Model A significantly on F1, Macro-F1, PR-AUC, and Brier (lower).
    for m in ("actionable_f1", "macro_f1", "pr_auc"):
        st = diff_1["metrics"][m]
        assert st["delta"] > 0.2
        assert st["ci_excludes_zero"] is True
        assert st["p_value"] < 0.05
    brier_st = diff_1["metrics"]["brier_score"]
    assert brier_st["delta"] < -0.1
    assert brier_st["higher_is_better"] is False
    assert brier_st["ci_excludes_zero"] is True


def test_ece_reliability_bins_and_sanitized_error_analysis_privacy(
    synthetic_zip: Path,
) -> None:
    # Exact manual ECE check:
    # Bin [0.0, 0.1): 2 samples at 0.05, both y=0 -> gap 0.05
    # Bin [0.9, 1.0]: 2 samples at 0.95, both y=1 -> gap 0.05
    # Overall ECE = 0.05 exactly.
    y_t = np.array([0, 0, 1, 1], dtype=np.int64)
    y_p = np.array([0.05, 0.05, 0.95, 0.95], dtype=np.float64)
    cal = compute_calibration_diagnostics(y_t, y_p, n_bins=10)
    assert cal["ece_10_bin"] == pytest.approx(0.05, abs=1e-6)
    assert len(cal["reliability_bins"]) == 10
    assert sum(b["count"] for b in cal["reliability_bins"]) == 4

    # Error analysis bucket sums and strict zero-raw-text privacy guarantee.
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    dev_meta = extract_slice_metadata(bundle.dev)
    dev_texts = bundle.dev[ALLOWED_TEXT_COL].tolist()
    y_dev = bundle.dev["label"].astype(int).to_numpy()
    probs = np.linspace(0.05, 0.95, len(y_dev))
    preds = (probs >= 0.5).astype(np.int64)

    err = compute_error_analysis(
        y_dev,
        preds,
        probs,
        slice_meta=dev_meta,
        texts=dev_texts,
        threshold=0.5,
        train_source_pages=set(bundle.train_natural["source_page"].tolist()),
    )
    assert sum(err["fp_confidence_buckets"].values()) == err["overall"]["fp"]
    assert sum(err["fn_confidence_buckets"].values()) == err["overall"]["fn"]
    assert "has_placeholder" in err["by_slice"]
    assert "language" in err["by_slice"]
    assert "token_length" in err["by_slice"]

    serialized = json.dumps(err)
    for row in build_synthetic_split_rows()["dev"]:
        if len(row["comment_text"]) >= 8:
            assert row["comment_text"] not in serialized
        assert row["comment_id"] not in serialized
        assert row["post_url"] not in serialized


def test_cli_train_dev_new_flags_and_compare_runs_end_to_end(
    synthetic_zip: Path,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    dir_a = tmp_path / "ckpt_a"
    dir_b = tmp_path / "ckpt_b"

    rc_a = cli_main(
        [
            "train-dev",
            "--source",
            str(synthetic_zip),
            "--out-dir",
            str(dir_a),
            "--experiment-id",
            "CLI-A",
            "--train-view",
            "train_natural",
            "--model-type",
            "logreg",
            "--class-weight",
            "balanced",
            "--min-df",
            "1",
            "--max-df",
            "1.0",
            "--bootstrap",
            "10",
        ]
    )
    assert rc_a == 0
    out_a = json.loads(capsys.readouterr().out)
    assert out_a["test_split_accessed"] is False

    rc_b = cli_main(
        [
            "train-dev",
            "--source",
            str(synthetic_zip),
            "--out-dir",
            str(dir_b),
            "--experiment-id",
            "CLI-B",
            "--train-view",
            "train_natural",
            "--feature-mode",
            "word_and_char",
            "--char-ngram-range",
            "3,4",
            "--char-min-df",
            "1",
            "--model-type",
            "linear_svm",
            "--class-weight",
            "balanced",
            "--calibration",
            "sigmoid",
            "--threshold-policy",
            "oof_f1",
            "--oof-folds",
            "3",
            "--min-df",
            "1",
            "--max-df",
            "1.0",
            "--bootstrap",
            "10",
        ]
    )
    assert rc_b == 0
    out_b = json.loads(capsys.readouterr().out)
    assert out_b["confidence_calibrated"] is True
    assert out_b["calibration_method"] == "sigmoid"
    assert out_b["threshold_policy"] == "oof_f1"

    rc_cmp = cli_main(
        [
            "compare-runs",
            "--source",
            str(synthetic_zip),
            "--checkpoint-a",
            str(dir_a),
            "--checkpoint-b",
            str(dir_b),
            "--bootstrap",
            "20",
            "--seed",
            "42",
        ]
    )
    assert rc_cmp == 0
    cmp_out = json.loads(capsys.readouterr().out)
    assert cmp_out["test_split_accessed"] is False
    assert cmp_out["split"] == "dev"
    assert set(cmp_out["paired_bootstrap_diff"]["metrics"].keys()) == {
        "actionable_f1",
        "macro_f1",
        "pr_auc",
        "actionable_precision",
        "actionable_recall",
        "brier_score",
    }


def test_loader_hardening_non_dict_manifest_and_zip_size_cap(tmp_path: Path, synthetic_zip: Path) -> None:
    # Non-dict `train_natural` in manifest raises ManifestError cleanly (not AttributeError).
    splits = build_synthetic_split_rows()
    bad_manifest = build_manifest(splits)
    bad_manifest["train_natural"] = ["not", "a", "dict"]
    bad_zip = write_synthetic_zip(tmp_path / "non_dict_manifest.zip", splits, manifest_override=bad_manifest)
    with pytest.raises(ManifestError):
        load_training_bundle(bad_zip)

    # Uncompressed ZIP safety cap rejects archives exceeding configured budget.
    with pytest.raises(UnsafeArchiveError, match="safety cap"):
        load_training_bundle(synthetic_zip, max_uncompressed_bytes=128)


@pytest.mark.parametrize(
    ("model_type", "calibration", "n_folds"),
    [
        ("logreg", None, 3),
        ("logreg", "sigmoid", 3),
        ("logreg", "isotonic", 3),
        ("linear_svm", "sigmoid", 5),
        ("calibrated_ensemble", "sigmoid", 3),
    ],
)
def test_fixed_fold_label_inversion_probe_zero_leakage(
    model_type: str,
    calibration: str | None,
    n_folds: int,
) -> None:
    """Adversarial fixed-fold label-inversion probe (DEV-T006-R1).

    Holding outer fold splits fixed, inverting ONLY the held-out labels `y[va_idx]`
    of outer fold 0 MUST NOT change a single held-out probability `oof_probs[va_idx]`
    (`max_diff == 0.0`).
    """
    from civiclens_nlp.train import _fit_single_member_with_oof, _post_grouped_folds

    # Construct 15 distinct post groups (4 rows each = 60 rows) with separable cues.
    texts: list[str] = []
    labels: list[int] = []
    groups: list[str] = []
    for g in range(15):
        for r in range(4):
            is_pos = 1 if (g + r) % 3 == 0 else 0
            if is_pos:
                texts.append(f"sana please ayusin ang kalsada group{g} row{r}")
            else:
                texts.append(f"congrats salamat po sa update group{g} row{r}")
            labels.append(is_pos)
            groups.append(f"post_{g:02d}")

    X_arr = np.asarray(texts, dtype=object)
    y_orig = np.asarray(labels, dtype=np.int64)
    g_arr = np.asarray(groups, dtype=object)

    cfg = ExperimentConfig(
        experiment_id="LEAK-PROBE",
        train_view="train_natural",
        vectorizer=VectorizerConfig(
            feature_mode="word_and_char",
            ngram_range=(1, 2),
            min_df=1,
            max_df=1.0,
            char_ngram_range=(3, 4),
            char_min_df=1,
        ),
        model=ModelConfig(
            model_type=model_type,  # type: ignore[arg-type]
            c_value=1.0,
            calibration_method=calibration,  # type: ignore[arg-type]
            ensemble_members=("logreg", "linear_svm"),
        ),
        oof_folds=n_folds,
        cv_folds=n_folds,
        random_seed=42,
    )

    fixed_folds = _post_grouped_folds(X_arr, y_orig, g_arr, n_splits=n_folds)
    target_va_idx = fixed_folds[0][1]

    y_inverted = y_orig.copy()
    y_inverted[target_va_idx] = 1 - y_inverted[target_va_idx]

    def _run_oof(y_vec: np.ndarray) -> np.ndarray:
        eff_cal = cfg.model.effective_calibration_method()
        if model_type == "calibrated_ensemble":
            assert eff_cal is not None
            members = cfg.model.ensemble_members
            acc = np.zeros(len(y_vec), dtype=np.float64)
            for mname in members:
                _, m_oof = _fit_single_member_with_oof(
                    X_arr,
                    y_vec,
                    g_arr,
                    fixed_folds,
                    cfg,
                    calibration_method=eff_cal,
                    override_model_type=mname,
                )
                acc += m_oof / len(members)
            return acc
        _, oof = _fit_single_member_with_oof(
            X_arr,
            y_vec,
            g_arr,
            fixed_folds,
            cfg,
            calibration_method=eff_cal,
        )
        return oof

    oof_orig = _run_oof(y_orig)
    oof_inv = _run_oof(y_inverted)

    max_diff = float(np.max(np.abs(oof_orig[target_va_idx] - oof_inv[target_va_idx])))
    assert max_diff == 0.0, f"Leakage detected for {model_type}/{calibration}: max_diff={max_diff}"


def test_ece_exact_decimal_boundary_and_bootstrap_p_resolution() -> None:
    # Exact p = 0.30 must land in bin 3 ([0.3, 0.4)), NOT bin 2 ([0.2, 0.3)).
    # Exact p = 1.00 must land in bin 9 ([0.9, 1.0]).
    y_t = np.array([1, 0], dtype=np.int64)
    y_p = np.array([0.30, 1.00], dtype=np.float64)
    cal = compute_calibration_diagnostics(y_t, y_p, n_bins=10)
    bins = cal["reliability_bins"]
    assert bins[2]["count"] == 0
    assert bins[3]["count"] == 1
    assert bins[3]["bin_lower"] == 0.3
    assert bins[3]["bin_upper"] == 0.4
    assert bins[9]["count"] == 1
    # Gap for bin 3: |0.30 - 1.0| = 0.70; gap for bin 9: |1.00 - 0.0| = 1.00 -> ECE = 0.85
    assert cal["ece_10_bin"] == pytest.approx(0.85, abs=1e-6)

    # Paired bootstrap exposes p_value_resolution and p_value_display (< 1/B when p == 0).
    rng = np.random.default_rng(7)
    n = 120
    groups = np.array([f"g{i // 4}" for i in range(n)])
    y_true = np.array([1 if i % 4 == 0 else 0 for i in range(n)], dtype=np.int64)
    prob_a = np.where(y_true == 1, 0.45, 0.40) + rng.uniform(-0.02, 0.02, n)
    prob_b = np.where(y_true == 1, 0.92, 0.06) + rng.uniform(-0.01, 0.01, n)
    res = paired_cluster_bootstrap_diff(
        y_true,
        (prob_a >= 0.5).astype(np.int64),
        prob_a,
        (prob_b >= 0.5).astype(np.int64),
        prob_b,
        groups,
        n_resamples=100,
        seed=42,
    )
    f1_entry = res["metrics"]["actionable_f1"]
    assert f1_entry["p_value"] == 0.0
    assert f1_entry["p_value_resolution"] == pytest.approx(0.01, abs=1e-6)
    assert f1_entry["p_value_display"] == "< 0.010"


def test_categorical_slice_allowlist_maps_canary_to_other_unknown(synthetic_zip: Path) -> None:
    from civiclens_nlp.evaluate import UNKNOWN_SLICE_BUCKET, evaluate_predictions

    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    dev_meta = extract_slice_metadata(bundle.dev).copy()
    canary_lang = "CANARY_SECRET_RAW_COMMENT_LANG"
    canary_adj = "CANARY_SECRET_ADJUDICATOR_NAME"
    dev_meta.loc[dev_meta.index[0], "language"] = canary_lang
    dev_meta.loc[dev_meta.index[0], "adjudicated_by"] = canary_adj

    y_dev = bundle.dev["label"].astype(int).to_numpy()
    probs = np.linspace(0.05, 0.95, len(y_dev))
    preds = (probs >= 0.5).astype(np.int64)

    err = compute_error_analysis(
        y_dev,
        preds,
        probs,
        slice_meta=dev_meta,
        texts=bundle.dev[ALLOWED_TEXT_COL].tolist(),
        threshold=0.5,
    )
    assert canary_lang not in json.dumps(err)
    assert canary_adj not in json.dumps(err)
    assert UNKNOWN_SLICE_BUCKET in err["by_slice"]["language"]
    assert UNKNOWN_SLICE_BUCKET in err["by_slice"]["adjudicated_by"]

    report = evaluate_predictions(
        y_dev,
        preds,
        probs,
        slice_meta=dev_meta,
        train_view="train_natural",
        threshold=0.5,
        bootstrap_resamples=10,
        seed=42,
    )
    serialized = json.dumps(report)
    assert canary_lang not in serialized
    assert canary_adj not in serialized
    assert UNKNOWN_SLICE_BUCKET in report["slices"]["language"]
    assert UNKNOWN_SLICE_BUCKET in report["slices"]["adjudicated_by"]
