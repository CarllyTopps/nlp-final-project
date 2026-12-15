"""Shared QA tests for feature isolation, normalization parity, and deterministic reproducibility."""

from __future__ import annotations

import unicodedata
from pathlib import Path

import numpy as np
import pytest

from civiclens_nlp.artifacts import (
    ArtifactLocationError,
    load_checkpoint,
    save_checkpoint,
)
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.features import GuardedTextVectorizer, build_tfidf_vectorizer
from civiclens_nlp.loader import ChecksumMismatchError, load_training_bundle
from civiclens_nlp.normalize import (
    NormalizationError,
    normalize_and_scrub,
    normalize_for_inference,
    normalize_text,
)
from civiclens_nlp.schema import (
    ALLOWED_TEXT_COL,
    CONTRACT_COLUMNS,
    FORBIDDEN_FEATURE_COLS,
    FeatureLeakageError,
    extract_modeling_inputs,
    validate_feature_columns,
)
from civiclens_nlp.train import predict_with_threshold, train_and_evaluate_dev

from .synthetic_fixtures import SyntheticReleaseArtifact


def test_tagalog_na_preserved_in_zip_and_nested_directory_without_dropna_loss(
    qa_release_zip: SyntheticReleaseArtifact,
    qa_release_dir: Path,
) -> None:
    zip_bundle = load_training_bundle(qa_release_zip.zip_path, allow_test=False)
    dir_bundle = load_training_bundle(qa_release_dir, allow_test=False)

    assert zip_bundle.train_natural.equals(dir_bundle.train_natural)
    assert zip_bundle.train_balanced.equals(dir_bundle.train_balanced)
    assert zip_bundle.dev.equals(dir_bundle.dev)

    # Tagalog standalone "NA" must remain literal string "NA", never NaN.
    na_vals = zip_bundle.train_natural.loc[
        zip_bundle.train_natural["comment_id"] == "qa_tr_11", ALLOWED_TEXT_COL
    ].tolist()
    assert na_vals == ["NA"]
    assert all(isinstance(v, str) for v in zip_bundle.train_natural[ALLOWED_TEXT_COL].tolist())

    # Rows with blank optional metadata (`post_text`, `agency`) remain intact.
    assert len(zip_bundle.train_natural) == 24
    assert (zip_bundle.train_natural["post_text"] == "").sum() >= 2
    assert (zip_bundle.train_natural["agency"] == "").sum() >= 2


def test_forbidden_33_columns_and_target_leak_metadata_mutation_invariance(
    qa_release_zip: SyntheticReleaseArtifact,
) -> None:
    assert len(CONTRACT_COLUMNS) == 34
    assert len(FORBIDDEN_FEATURE_COLS) == 33
    assert ALLOWED_TEXT_COL not in FORBIDDEN_FEATURE_COLS

    bundle_clean = load_training_bundle(qa_release_zip.zip_path, allow_test=False)
    bundle_mutated = load_training_bundle(qa_release_zip.zip_path, allow_test=False)

    # Every forbidden column is rejected fail-closed.
    for col in sorted(FORBIDDEN_FEATURE_COLS):
        with pytest.raises(FeatureLeakageError):
            validate_feature_columns((col,))
        with pytest.raises(FeatureLeakageError):
            extract_modeling_inputs(bundle_clean.train_natural, feature_cols=(ALLOWED_TEXT_COL, col))

    # Inject deliberate target-leaking signals into all non-modeling metadata columns.
    for df in (bundle_mutated.train_natural, bundle_mutated.train_balanced, bundle_mutated.dev):
        for col in FORBIDDEN_FEATURE_COLS:
            if col in ("label", "label_str", "split", "comment_id", "post_id", "post_url"):
                continue
            df[col] = "PERFECT_LEAK_CLASS_" + df["label"]

    vec_clean = GuardedTextVectorizer(min_df=1, max_df=1.0)
    vec_mut = GuardedTextVectorizer(min_df=1, max_df=1.0)
    x_clean = vec_clean.fit_dataframe(bundle_clean.train_natural)
    x_mut = vec_mut.fit_dataframe(bundle_mutated.train_natural)
    assert vec_clean.vocabulary() == vec_mut.vocabulary()
    assert np.array_equal(x_clean.toarray(), x_mut.toarray())

    cfg = ExperimentConfig(
        experiment_id="QA-MUTATION-INV",
        train_view="train_natural",
        random_seed=42,
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(model_type="logreg", c_value=1.0),
    )
    run_clean = train_and_evaluate_dev(bundle_clean, cfg)
    run_mut = train_and_evaluate_dev(bundle_mutated, cfg)

    dev_texts = bundle_clean.dev[ALLOWED_TEXT_COL].tolist()
    pred_c, prob_c = predict_with_threshold(run_clean.pipeline, dev_texts, threshold=0.5)
    pred_m, prob_m = predict_with_threshold(run_mut.pipeline, dev_texts, threshold=0.5)
    assert np.array_equal(pred_c, pred_m)
    assert np.array_equal(prob_c, prob_m)
    assert run_clean.dev_report["overall"] == run_mut.dev_report["overall"]


def test_evaluation_only_oov_tokens_never_enter_vocabulary(
    qa_release_zip: SyntheticReleaseArtifact,
) -> None:
    bundle = load_training_bundle(qa_release_zip.zip_path, allow_test=False)
    oov_token = "qaevalonlyunseentoken77412"
    bundle.dev.loc[0, ALLOWED_TEXT_COL] = f"{bundle.dev.loc[0, ALLOWED_TEXT_COL]} {oov_token}"

    cfg = ExperimentConfig(
        experiment_id="QA-OOV-ISOLATION",
        train_view="train_balanced",
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0, char_ngram_range=(3, 4)),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    features = list(run.pipeline.named_steps["tfidf"].get_feature_names_out())
    assert oov_token not in features
    assert all("77412" not in feat for feat in features)


def test_multilingual_normalization_anti_double_norm_and_placeholder_tokenization() -> None:
    nfd_pinoy = unicodedata.normalize("NFD", "Paran\u0303aque")
    raw = (
        f"  Paki-check\u200B po sa {nfd_pinoy}!!\uFEFF "
        "Email desk.qa@lgu.gov.ph / https://qa.example.invalid/case/202688 "
        "@barangay_admin +63918-555-0199 ref 202688 "
        "Mayor Juan Santos at kay Rosa 45 Mabini Street plate XYZ 456A 🙏  "
    )
    norm = normalize_and_scrub(raw)
    assert unicodedata.normalize("NFC", norm) == norm
    assert "\u200B" not in norm and "\uFEFF" not in norm
    assert "!!" in norm and "🙏" in norm
    assert norm.startswith("Paki-check po")
    for ph in ("<EMAIL>", "<URL>", "<USER>", "<PHONE>", "<NUM>", "<NAME>"):
        assert ph in norm
    for pii in ("desk.qa@lgu.gov.ph", "qa.example.invalid", "@barangay_admin", "918-555-0199", "Juan Santos", "XYZ 456A"):
        assert pii not in norm

    # Idempotency and anti-double-normalization guard
    assert normalize_and_scrub(norm) == norm
    assert normalize_for_inference(norm, already_normalized=True) == norm
    with pytest.raises(NormalizationError):
        normalize_for_inference(norm, already_normalized=False, reject_placeholders_if_raw=True)

    # Casing preserved in normalize_text, while TF-IDF keeps placeholders atomic and separate from words.
    assert normalize_text("Please NA po") == "Please NA po"
    vec = build_tfidf_vectorizer(ngram_range=(1, 1), min_df=1, max_df=1.0, preserve_placeholders=True)
    vec.fit(
        [
            "Pakiayos po <URL> <USER> <EMAIL> url user email na sa ng",
            "Please ask <NAME> <PHONE> <NUM> name phone num po",
        ]
    )
    vocab = set(vec.get_feature_names_out())
    for ph in ("<URL>", "<USER>", "<EMAIL>", "<PHONE>", "<NUM>", "<NAME>"):
        assert ph in vocab
    for literal in ("url", "user", "email", "name", "phone", "num", "po", "na", "sa", "ng"):
        assert literal in vocab


def test_deterministic_repeatability_checkpoint_sha_reload_and_git_repo_refusal(
    qa_release_zip: SyntheticReleaseArtifact,
    tmp_path: Path,
) -> None:
    bundle = load_training_bundle(qa_release_zip.zip_path, allow_test=False)
    cfg = ExperimentConfig(
        experiment_id="QA-REPRO-01",
        train_view="train_balanced",
        random_seed=42,
        threshold=0.5,
        bootstrap_resamples=30,
        cv_folds=3,
        vectorizer=VectorizerConfig(ngram_range=(1, 2), min_df=1, max_df=1.0),
        model=ModelConfig(model_type="logreg", c_value=1.0),
    )

    run_1 = train_and_evaluate_dev(bundle, cfg)
    run_2 = train_and_evaluate_dev(bundle, cfg)
    assert run_1.dev_report == run_2.dev_report
    assert run_1.cv_report == run_2.cv_report
    assert run_1.dev_report["calibration"]["confidence_calibrated"] is False
    assert run_1.dev_report["calibration"]["prior_shift_flagged"] is True

    # Git-worktree write refusal protects the repository from binary checkpoints.
    in_repo_target = Path(__file__).resolve().parent / "_forbidden_qa_ckpt"
    with pytest.raises(ArtifactLocationError):
        save_checkpoint(run_1, in_repo_target, allow_inside_repo=False)
    assert not in_repo_target.exists()

    # External checkpoint passes SHA-256 verification and exact reload parity.
    ckpt_dir = tmp_path / "qa_external_ckpt"
    saved = save_checkpoint(run_1, ckpt_dir, allow_inside_repo=False)
    loaded = load_checkpoint(ckpt_dir, verify_sha256=True)

    dev_texts = bundle.dev[ALLOWED_TEXT_COL].tolist()
    p1, s1 = predict_with_threshold(run_1.pipeline, dev_texts, threshold=cfg.threshold)
    p_rel, s_rel = predict_with_threshold(loaded.pipeline, dev_texts, threshold=loaded.threshold)
    assert np.array_equal(p1, p_rel)
    assert np.allclose(s1, s_rel, rtol=0.0, atol=1e-12)

    # Corrupted model binary fails cryptographic verification on reload.
    saved.model_path.write_bytes(saved.model_path.read_bytes() + b"tamper")
    with pytest.raises(ChecksumMismatchError):
        load_checkpoint(ckpt_dir, verify_sha256=True)
