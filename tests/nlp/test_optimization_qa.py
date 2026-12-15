"""Synthetic checks across the release, optimization, reporting and extension boundaries."""

import json

import numpy as np
import pandas as pd
import pytest

from civiclens_nlp.artifacts import load_checkpoint, save_checkpoint
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.evaluate import (
    canonical_post_groups,
    compute_calibration_diagnostics,
    compute_error_analysis,
    paired_cluster_bootstrap_diff,
)
from civiclens_nlp.loader import load_training_bundle
from civiclens_nlp.predict import analyze_batch_with_checkpoint
from civiclens_nlp.train import train_and_evaluate_dev

from .synthetic_fixtures import make_collection_batch, make_qa_row, write_qa_release_zip
from .test_analysis_contract_alignment import validate_v1_analysis_result


@pytest.mark.parametrize(
    "family,view,method,policy,expected",
    [
        ("linear_svm", "train_natural", None, "oof_f1", True),
        ("calibrated_ensemble", "train_natural", "sigmoid", "oof_precision_floor", True),
        ("logreg", "train_balanced", "sigmoid", "oof_f1", False),
        ("logreg", "train_natural", None, "oof_f1", False),
    ],
)
def test_dev_mutation_preserves_oof_decisions_and_v1_capabilities(
    qa_release_zip, tmp_path, family, view, method, policy, expected
):
    config = ExperimentConfig(
        experiment_id="QA-OOF",
        train_view=view,
        model=ModelConfig(model_type=family, calibration_method=method),
        vectorizer=VectorizerConfig(feature_mode="word_and_char", min_df=1),
        oof_folds=4,
        cv_folds=4,
        threshold_policy=policy,
        precision_floor=0.6 if policy == "oof_precision_floor" else None,
        bootstrap_resamples=0,
    )

    def fit(release):
        bundle = load_training_bundle(
            release.zip_path, expected_archive_sha256=release.archive_sha256, allow_test=False
        )
        return train_and_evaluate_dev(bundle, config)

    original = fit(qa_release_zip)
    splits = qa_release_zip.splits.copy()
    probes = [row["comment_text_norm"] for row in splits["dev"]]
    splits["dev"] = [
        make_qa_row(
            comment_id=f"privatecanary-{index}",
            post_id=f"privatecanary-post-{index}",
            post_url=f"https://canary.invalid/{index}",
            source_page="qa_changed",
            raw_text=f"devcanary text {index}",
            label=1 - int(row["label"]),
            split="dev",
        )
        for index, row in enumerate(splits["dev"])
    ]
    changed = fit(write_qa_release_zip(tmp_path / "changed.zip", splits))
    assert original.dev_report["overall"]["support"] != changed.dev_report["overall"]["support"]
    assert original.oof_report == changed.oof_report
    assert original.cv_report == changed.cv_report
    assert original.decision_threshold == changed.decision_threshold
    assert changed.oof_report["threshold_selection"]["policy"] == policy
    np.testing.assert_array_equal(
        original.pipeline.predict_proba(probes), changed.pipeline.predict_proba(probes)
    )

    saved = save_checkpoint(changed, tmp_path / "checkpoint", include_top_features=True)
    metadata = saved.metadata_path.read_text(encoding="utf-8")
    assert all(marker not in metadata for marker in ("devcanary", "privatecanary", "canary.invalid"))
    assert saved.metadata["test_split_accessed"] is False
    assert saved.metadata["dev_report"]["calibration"]["confidence_calibrated"] is expected
    checkpoint = load_checkpoint(saved.directory)
    assert checkpoint.confidence_calibrated is expected
    assert checkpoint.threshold == original.decision_threshold
    request = {
        "schemaVersion": 1,
        "scope": {"includeRepliesInAnalysis": False},
        "batch": make_collection_batch(
            comments=[{"commentRef": "probe", "kind": "top_level", "text": probes[0]}]
        ),
    }
    result = analyze_batch_with_checkpoint(request, checkpoint)
    assert validate_v1_analysis_result(result, request) is None
    assert result["capabilities"] == {"supportsConfidence": True, "confidenceCalibrated": expected}
    score = original.pipeline.predict_proba(probes[:1])[0, 1]
    assert result["classifications"][0]["label"] == (
        "actionable" if score >= original.decision_threshold else "other"
    )


def test_paired_bootstrap_resamples_whole_posts_with_shared_draws():
    # Two post groups with unequal sizes. A is perfect on the first, B on the second.
    meta = pd.DataFrame({"post_url": ["a", " a ", "", "", ""], "post_id": list("xybbb")})
    groups = canonical_post_groups(meta)
    assert groups.tolist() == list("aabbb")
    y = np.array([1, 0, 1, 0, 0])
    a = np.array([1, 0, 0, 1, 1])
    b = 1 - a

    def compare(left, right):
        return paired_cluster_bootstrap_diff(
            y, left, left.astype(float), right, right.astype(float), groups,
            n_resamples=32, seed=42,
        )

    result = compare(a, b)
    assert result == compare(a, b)
    assert (result["n_rows"], result["n_clusters"]) == (5, 2)
    # AA, AB/BA, BB yield Brier differences +1, -1/5, -1 respectively.
    draws = np.random.default_rng(42).integers(2, size=(32, 2)).sum(axis=1)
    brier = result["metrics"]["brier_score"]
    assert brier["delta"] == -0.2
    assert (brier["ci_lower"], brier["ci_upper"]) == (-1.0, 1.0)
    assert brier["p_value"] == 2 * np.mean(draws == 0)
    assert brier["higher_is_better"] is False
    assert result["metrics"]["actionable_f1"]["delta"] == pytest.approx(0.1)
    reverse = compare(b, a)["metrics"]
    for name, entry in result["metrics"].items():
        assert entry["valid_resamples"] == 32
        assert entry["delta"] == -reverse[name]["delta"]
        assert entry["ci_lower"] == -reverse[name]["ci_upper"]
        assert entry["ci_upper"] == -reverse[name]["ci_lower"]
        assert entry["p_value"] == reverse[name]["p_value"]


def test_error_and_calibration_reports_are_aggregate_only():
    y = np.array([0, 1, 0, 1, 0])
    prob = np.array([1.0, 0.0, 0.5, 0.5, 0.25])
    texts = ["privatephrase <URL>"] + ["privatephrase"] * 4
    meta = pd.DataFrame({
        "comment_id": [f"secretref-{i}" for i in range(5)],
        "post_id": "secretpost",
        "post_url": "https://secret.invalid",
        "source_page": "secretpage",
        "language": "mixed",
    })
    errors = compute_error_analysis(
        y, (prob >= 0.5).astype(int), prob, slice_meta=meta, texts=texts, train_source_pages=set()
    )
    assert errors["overall"] == {"fp": 2, "fn": 1, "fpr": 0.666667, "fnr": 0.5}
    assert errors["by_slice"]["has_placeholder"]["true"]["fp"] == 1
    assert sum(errors["fp_confidence_buckets"].values()) == 2
    assert sum(errors["fn_confidence_buckets"].values()) == 1
    diagnostics = compute_calibration_diagnostics(y, prob)
    assert diagnostics["ece_10_bin"] == (1 + 1 + 0.25) / 5
    assert [b["count"] for b in diagnostics["reliability_bins"]] == [1, 0, 1, 0, 0, 2, 0, 0, 0, 1]
    rendered = json.dumps([errors, diagnostics])
    assert "secret" not in rendered and "privatephrase" not in rendered
