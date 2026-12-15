"""Synthetic tests for deterministic training, evaluation, checkpoints, prediction, and CLI."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from civiclens_nlp.artifacts import (
    ArtifactLocationError,
    load_checkpoint,
    save_checkpoint,
)
from civiclens_nlp.cli import main as cli_main
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.loader import ChecksumMismatchError, load_training_bundle
from civiclens_nlp.predict import (
    ContractValidationError,
    analyze_batch_with_checkpoint,
)
from civiclens_nlp.schema import ALLOWED_TEXT_COL
from civiclens_nlp.train import predict_with_threshold, train_and_evaluate_dev
from conftest import build_synthetic_split_rows


def test_deterministic_repeat_runs_and_artifact_reload_parity(
    synthetic_zip: Path,
    tmp_path: Path,
) -> None:
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id="EXP-SYN-01",
        train_view="train_balanced",
        random_seed=42,
        threshold=0.5,
        bootstrap_resamples=40,
        cv_folds=3,
        vectorizer=VectorizerConfig(ngram_range=(1, 2), min_df=1, max_df=1.0),
        model=ModelConfig(model_type="logreg", c_value=1.0, class_weight=None),
    )

    run_1 = train_and_evaluate_dev(bundle, cfg)
    run_2 = train_and_evaluate_dev(bundle, cfg)

    dev_texts = bundle.dev[ALLOWED_TEXT_COL].tolist()
    p1, s1 = predict_with_threshold(run_1.pipeline, dev_texts, threshold=cfg.threshold)
    p2, s2 = predict_with_threshold(run_2.pipeline, dev_texts, threshold=cfg.threshold)
    assert np.array_equal(p1, p2)
    assert np.array_equal(s1, s2)
    assert run_1.dev_report == run_2.dev_report
    assert run_1.cv_report == run_2.cv_report
    assert run_1.dev_report["calibration"]["prior_shift_flagged"] is True
    assert run_1.dev_report["calibration"]["confidence_calibrated"] is False
    assert run_1.dev_report["slices"]["source_page_novelty"]["unseen_in_train"]["support"]["total"] == 3
    assert run_1.cv_report is not None and len(run_1.cv_report["folds"]) == 3

    # Saving checkpoint outside Git succeeds and verifies reload parity.
    ckpt_dir = tmp_path / "external_ckpt"
    saved = save_checkpoint(run_1, ckpt_dir, allow_inside_repo=False)
    assert saved.metadata["test_split_accessed"] is False
    assert saved.metadata["artifact"]["reload_parity_verified"] is True

    # Reloaded checkpoint matches predictions and probabilities bit-for-bit.
    loaded = load_checkpoint(ckpt_dir, verify_sha256=True)
    p_rel, s_rel = predict_with_threshold(loaded.pipeline, dev_texts, threshold=loaded.threshold)
    assert np.array_equal(p1, p_rel)
    assert np.allclose(s1, s_rel, rtol=0.0, atol=1e-12)

    # Privacy check: metadata.json must never contain synthetic raw comment text.
    meta_json = saved.metadata_path.read_text(encoding="utf-8")
    for rows in build_synthetic_split_rows().values():
        for row in rows:
            if len(row["comment_text"]) >= 8:
                assert row["comment_text"] not in meta_json

    # Tampering with model.joblib triggers ChecksumMismatchError on reload.
    saved.model_path.write_bytes(saved.model_path.read_bytes() + b"corrupt")
    with pytest.raises(ChecksumMismatchError):
        load_checkpoint(ckpt_dir, verify_sha256=True)


def test_refuses_saving_checkpoint_inside_git_repo(
    synthetic_zip: Path,
    tmp_path: Path,
) -> None:
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id="EXP-GIT-GUARD",
        train_view="train_natural",
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(model_type="majority"),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    assert run.dev_report["calibration"]["prior_shift_flagged"] is False
    assert run.dev_report["overall"]["per_class"]["actionable"]["recall"] == 0.0

    # Repository path inside components/nlp-engine must be rejected by default.
    repo_target = Path(__file__).resolve().parent / "_should_not_be_created"
    with pytest.raises(ArtifactLocationError):
        save_checkpoint(run, repo_target, allow_inside_repo=False)
    assert not repo_target.exists()

    # An arbitrary external Git worktree (e.g. sibling repo) is also rejected by default.
    fake_repo = tmp_path / "other_git_repo"
    (fake_repo / ".git").mkdir(parents=True)
    with pytest.raises(ArtifactLocationError):
        save_checkpoint(run, fake_repo / "ckpt", allow_inside_repo=False)
    assert not (fake_repo / "ckpt").exists()


def test_natural_train_class_weight_and_char_ngram_ablation(synthetic_zip: Path) -> None:
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id="EXP-SYN-WEIGHTED",
        train_view="train_natural",
        bootstrap_resamples=10,
        vectorizer=VectorizerConfig(
            ngram_range=(1, 2),
            min_df=1,
            max_df=1.0,
            char_ngram_range=(3, 4),
        ),
        model=ModelConfig(model_type="logreg", c_value=1.0, class_weight="balanced"),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    cm = run.dev_report["overall"]["confusion_matrix"]
    assert cm["tn"] + cm["fp"] + cm["fn"] + cm["tp"] == len(bundle.dev)
    assert run.dev_report["overall"]["pr_auc"] is not None
    assert "language" in run.dev_report["slices"]
    assert "token_length" in run.dev_report["slices"]


def test_predict_batch_contract_alignment_and_reply_scope(
    synthetic_zip: Path,
    tmp_path: Path,
) -> None:
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id="EXP-SYN-PRED",
        train_view="train_balanced",
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    save_checkpoint(run, tmp_path / "ckpt", allow_inside_repo=False)
    loaded = load_checkpoint(tmp_path / "ckpt", verify_sha256=True)

    batch = {
        "schemaVersion": 1,
        "postRef": "https://www.facebook.com/synagency/posts/123456",
        "surface": "regular",
        "scope": {"includeReplies": True},
        "status": "complete",
        "comments": [
            {
                "commentRef": "c1",
                "parentRef": None,
                "kind": "top_level",
                "text": "Please repair the flooded road https://example.ph/202699 Sir Juan 🙏",
            },
            {
                "commentRef": "c2",
                "parentRef": None,
                "kind": "top_level",
                "text": "Salamat po sa update!",
            },
            {
                "commentRef": "c3",
                "parentRef": "c1",
                "kind": "reply",
                "text": "Please check this reply too",
            },
        ],
        "coverage": {
            "collected": 3,
            "reportedEligibleTotal": None,
            "duplicatesSuppressed": 0,
            "skippedCandidates": 0,
            "topLevel": {"state": "complete", "collected": 2},
            "replies": {"state": "complete", "collected": 1},
        },
        "issues": [],
    }

    # Default reply scope false excludes reply c3 without relabeling it.
    res_top = analyze_batch_with_checkpoint(
        {"schemaVersion": 1, "batch": batch, "scope": {"includeRepliesInAnalysis": False}},
        loaded,
    )
    assert res_top["source"] == "model"
    assert res_top["status"] == "complete"
    assert res_top["capabilities"] == {"supportsConfidence": True, "confidenceCalibrated": False}
    assert res_top["counts"]["collected"] == 3
    assert res_top["counts"]["excludedByScope"] == 1
    assert res_top["counts"]["analyzed"] == 2
    assert res_top["counts"]["unprocessed"] == 0
    assert res_top["counts"]["actionable"] + res_top["counts"]["other"] == 2
    assert [c["commentRef"] for c in res_top["classifications"]] == ["c1", "c2"]
    assert res_top["topics"]["status"] == "unavailable"
    assert set(res_top["topics"]["unassignedCommentRefs"]) == {
        c["commentRef"] for c in res_top["classifications"] if c["label"] == "actionable"
    }

    # Including replies classifies all 3 comments.
    res_all = analyze_batch_with_checkpoint(
        {"schemaVersion": 1, "batch": batch, "scope": {"includeRepliesInAnalysis": True}},
        loaded,
    )
    assert res_all["counts"]["excludedByScope"] == 0
    assert res_all["counts"]["analyzed"] == 3

    # Invalid request fails closed.
    with pytest.raises(ContractValidationError):
        analyze_batch_with_checkpoint(
            {"schemaVersion": 2, "batch": batch, "scope": {"includeRepliesInAnalysis": False}},
            loaded,
        )


def test_cli_verify_data_and_train_dev_end_to_end(
    synthetic_zip: Path,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    rc_v = cli_main(["verify-data", "--source", str(synthetic_zip)])
    assert rc_v == 0
    v_out = json.loads(capsys.readouterr().out)
    assert v_out["passed"] is True

    out_dir = tmp_path / "cli_ckpt"
    rc_t = cli_main(
        [
            "train-dev",
            "--source",
            str(synthetic_zip),
            "--out-dir",
            str(out_dir),
            "--train-view",
            "train_balanced",
            "--min-df",
            "1",
            "--max-df",
            "1.0",
            "--bootstrap",
            "10",
        ]
    )
    assert rc_t == 0
    t_out = json.loads(capsys.readouterr().out)
    assert t_out["test_split_accessed"] is False
    assert (out_dir / "model.joblib").is_file()
    assert (out_dir / "metadata.json").is_file()
