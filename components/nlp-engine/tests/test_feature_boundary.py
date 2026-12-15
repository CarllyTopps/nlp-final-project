"""Synthetic tests enforcing the strict feature boundary and anti-leakage guards."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.features import GuardedTextVectorizer
from civiclens_nlp.loader import load_training_bundle
from civiclens_nlp.schema import (
    ALLOWED_TEXT_COL,
    CONTRACT_COLUMNS,
    FORBIDDEN_FEATURE_COLS,
    FeatureLeakageError,
    extract_modeling_inputs,
    validate_feature_columns,
)
from civiclens_nlp.train import predict_with_threshold, train_and_evaluate_dev


def test_all_33_forbidden_columns_are_explicitly_blocked(synthetic_zip: Path) -> None:
    assert len(CONTRACT_COLUMNS) == 34
    assert len(FORBIDDEN_FEATURE_COLS) == 33
    assert ALLOWED_TEXT_COL not in FORBIDDEN_FEATURE_COLS

    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    for col in sorted(FORBIDDEN_FEATURE_COLS):
        with pytest.raises(FeatureLeakageError):
            validate_feature_columns((col,))
        with pytest.raises(FeatureLeakageError):
            extract_modeling_inputs(bundle.train_natural, feature_cols=(ALLOWED_TEXT_COL, col))
        with pytest.raises(FeatureLeakageError):
            GuardedTextVectorizer(min_df=1, max_df=1.0).fit_dataframe(
                bundle.train_natural, feature_cols=(col,)
            )

    # Arbitrary unknown column is also rejected fail-closed.
    with pytest.raises(FeatureLeakageError):
        validate_feature_columns(("synthetic_cue_score",))


def test_mutating_all_non_modeling_columns_leaves_features_and_predictions_identical(
    synthetic_zip: Path,
) -> None:
    """Mutation invariance: changing metadata/annotation columns must have ZERO effect."""
    bundle_a = load_training_bundle(synthetic_zip, allow_test=False)
    bundle_b = load_training_bundle(synthetic_zip, allow_test=False)

    # Aggressively mutate metadata & annotation-provenance columns in bundle_b
    # (keeping only comment_text_norm, label, and consistent label_str unchanged).
    for df in (bundle_b.train_natural, bundle_b.train_balanced, bundle_b.dev):
        df["annotation_rule"] = "mutated_perfect_leak_" + df["label"]
        df["annotation_evidence"] = "mutated_evidence_" + df["label"]
        df["annotation_confidence"] = "0.123"
        df["adjudicated_by"] = "mutated_adjudicator"
        df["adjudication_note"] = "mutated_note_" + df["label"]
        df["verification"] = "mutated_verified"
        df["label_2"] = df["label"]
        df["agreement"] = "true"
        df["source_page"] = "mutated_agency_" + df["label"]
        df["agency"] = "Mutated Agency " + df["label"]
        df["agency_abbr"] = "MUT" + df["label"]
        df["post_text"] = "Mutated caption signal " + df["label"]
        df["context_text_norm"] = "[POST] Mutated context " + df["label"]
        df["comment_text"] = "COMPLETELY DIFFERENT RAW TEXT " + df["label"]
        df["dedup_key"] = "mutated_dedup_" + df["comment_id"]
        df["language"] = "mutated_lang"
        df["stratum"] = "mutated_stratum"
        df["pii_redacted"] = "true"
        df["n_tokens"] = "999"

    vec_a = GuardedTextVectorizer(min_df=1, max_df=1.0)
    vec_b = GuardedTextVectorizer(min_df=1, max_df=1.0)
    xa = vec_a.fit_dataframe(bundle_a.train_natural)
    xb = vec_b.fit_dataframe(bundle_b.train_natural)
    assert vec_a.vocabulary() == vec_b.vocabulary()
    assert np.array_equal(xa.toarray(), xb.toarray())

    cfg = ExperimentConfig(
        experiment_id="MUTATION-CHECK",
        train_view="train_natural",
        random_seed=42,
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(model_type="logreg", c_value=1.0),
    )
    run_a = train_and_evaluate_dev(bundle_a, cfg)
    run_b = train_and_evaluate_dev(bundle_b, cfg)

    dev_texts = bundle_a.dev[ALLOWED_TEXT_COL].tolist()
    pred_a, prob_a = predict_with_threshold(run_a.pipeline, dev_texts, threshold=0.5)
    pred_b, prob_b = predict_with_threshold(run_b.pipeline, dev_texts, threshold=0.5)
    assert np.array_equal(pred_a, pred_b)
    assert np.array_equal(prob_a, prob_b)
    assert run_a.dev_report["overall"] == run_b.dev_report["overall"]


def test_evaluation_only_tokens_never_enter_training_vocabulary(synthetic_zip: Path) -> None:
    bundle = load_training_bundle(synthetic_zip, allow_test=False)
    sentinel = "zxqevalonlysentinel9988"
    bundle.dev.loc[0, ALLOWED_TEXT_COL] = f"{bundle.dev.loc[0, ALLOWED_TEXT_COL]} {sentinel}"

    cfg = ExperimentConfig(
        experiment_id="OOV-CHECK",
        train_view="train_natural",
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
    )
    run = train_and_evaluate_dev(bundle, cfg)
    vocab = set(run.pipeline.named_steps["tfidf"].get_feature_names_out())
    assert sentinel not in vocab
    assert all(sentinel not in tok for tok in vocab)
