"""Deterministic model training and dev-only evaluation (test split locked)."""

from __future__ import annotations

import inspect
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from sklearn.dummy import DummyClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline

from .config import ExperimentConfig
from .evaluate import canonical_post_groups, compute_core_metrics, evaluate_predictions
from .features import build_tfidf_vectorizer
from .loader import DatasetBundle
from .schema import (
    ALLOWED_TEXT_COL,
    POS_LABEL,
    extract_modeling_inputs,
    extract_slice_metadata,
)


@dataclass
class ExperimentRun:
    """In-memory result of a deterministic dev-only training run."""

    config: ExperimentConfig
    pipeline: Pipeline
    train_summary: dict[str, Any]
    dev_report: dict[str, Any]
    cv_report: dict[str, Any] | None
    dataset_provenance: dict[str, Any]
    vocabulary_size: int


def build_classifier_pipeline(config: ExperimentConfig) -> Pipeline:
    """Build a deterministic scikit-learn pipeline from frozen `ExperimentConfig`."""
    vectorizer = build_tfidf_vectorizer(
        ngram_range=config.vectorizer.ngram_range,
        min_df=config.vectorizer.min_df,
        max_df=config.vectorizer.max_df,
        max_features=config.vectorizer.max_features,
        sublinear_tf=config.vectorizer.sublinear_tf,
        preserve_placeholders=config.vectorizer.preserve_placeholders,
        char_ngram_range=config.vectorizer.char_ngram_range,
    )

    if config.model.model_type == "majority":
        clf: Any = DummyClassifier(strategy="most_frequent", random_state=config.random_seed)
    elif config.model.model_type == "logreg":
        lr_params = inspect.signature(LogisticRegression.__init__).parameters
        reg_kwargs: dict[str, Any] = (
            {"alpha": 1.0 / config.model.c_value}
            if "alpha" in lr_params
            else {"C": config.model.c_value}
        )
        clf = LogisticRegression(
            class_weight=config.model.class_weight,
            solver=config.model.solver,
            max_iter=config.model.max_iter,
            random_state=config.random_seed,
            **reg_kwargs,
        )
    else:
        raise ValueError(f"Unsupported model_type: {config.model.model_type!r}")

    return Pipeline([("tfidf", vectorizer), ("clf", clf)])


def positive_class_probabilities(
    pipeline: Pipeline,
    texts: Sequence[str],
) -> np.ndarray:
    """Return P(label == 1) explicitly aligned with `POS_LABEL = 1`."""
    probs = np.asarray(pipeline.predict_proba(list(texts)), dtype=np.float64)
    classes = np.asarray(pipeline.classes_, dtype=np.int64)
    matches = np.flatnonzero(classes == POS_LABEL)
    if len(matches) == 0:
        return np.zeros(len(texts), dtype=np.float64)
    return probs[:, int(matches[0])].copy()


def predict_with_threshold(
    pipeline: Pipeline,
    texts: Sequence[str],
    *,
    threshold: float = 0.5,
) -> tuple[np.ndarray, np.ndarray]:
    """Return `(y_pred, y_prob)` for `texts` using `pos_label=1` and `threshold`."""
    y_prob = positive_class_probabilities(pipeline, texts)
    y_pred = (y_prob >= threshold).astype(np.int64)
    return y_pred, y_prob


def _pipeline_vocabulary_size(pipeline: Pipeline) -> int:
    tfidf = pipeline.named_steps["tfidf"]
    return int(len(tfidf.get_feature_names_out()))


def run_post_grouped_cv(
    train_df: pd.DataFrame,
    config: ExperimentConfig,
) -> dict[str, Any]:
    """Run `StratifiedGroupKFold` grouped by canonical `post_url`/`post_id` inside `train` ONLY."""
    if config.cv_folds < 2:
        raise ValueError("cv_folds must be >= 2 to run grouped cross-validation.")

    texts, y = extract_modeling_inputs(
        train_df,
        feature_cols=(ALLOWED_TEXT_COL,),
        dataset_name=f"{config.train_view}_cv",
    )
    meta = extract_slice_metadata(train_df)
    groups = canonical_post_groups(meta)
    n_unique_groups = len(set(groups.tolist()))
    if n_unique_groups < config.cv_folds:
        raise ValueError(
            f"Cannot run {config.cv_folds}-fold grouped CV with only {n_unique_groups} post groups."
        )

    splitter = StratifiedGroupKFold(n_splits=config.cv_folds)
    fold_results: list[dict[str, Any]] = []
    text_arr = np.asarray(texts, dtype=object)

    for fold_idx, (tr_idx, va_idx) in enumerate(splitter.split(text_arr, y, groups), start=1):
        # Verify zero post-group overlap in every CV fold.
        tr_groups = set(groups[tr_idx].tolist())
        va_groups = set(groups[va_idx].tolist())
        if tr_groups & va_groups:
            raise RuntimeError(f"Fold {fold_idx}: post group leaked across CV split.")

        pipe = build_classifier_pipeline(config)
        pipe.fit(text_arr[tr_idx].tolist(), y[tr_idx])
        y_pred, y_prob = predict_with_threshold(
            pipe,
            text_arr[va_idx].tolist(),
            threshold=config.threshold,
        )
        metrics = compute_core_metrics(y[va_idx], y_pred, y_prob)
        fold_results.append(
            {
                "fold": fold_idx,
                "train_rows": int(len(tr_idx)),
                "val_rows": int(len(va_idx)),
                "train_post_groups": len(tr_groups),
                "val_post_groups": len(va_groups),
                "actionable_precision": metrics["per_class"]["actionable"]["precision"],
                "actionable_recall": metrics["per_class"]["actionable"]["recall"],
                "actionable_f1": metrics["per_class"]["actionable"]["f1"],
                "macro_f1": metrics["macro_f1"],
                "pr_auc": metrics["pr_auc"],
            }
        )

    summary: dict[str, dict[str, float | None]] = {}
    for key in ("actionable_precision", "actionable_recall", "actionable_f1", "macro_f1", "pr_auc"):
        vals = [f[key] for f in fold_results if f[key] is not None]
        if vals:
            arr = np.asarray(vals, dtype=np.float64)
            summary[key] = {
                "mean": round(float(arr.mean()), 6),
                "std": round(float(arr.std(ddof=0)), 6),
            }
        else:
            summary[key] = {"mean": None, "std": None}

    return {
        "cv_strategy": "StratifiedGroupKFold",
        "group_key": "canonical_post_url_or_post_id",
        "n_splits": config.cv_folds,
        "summary": summary,
        "folds": fold_results,
    }


def train_and_evaluate_dev(
    bundle: DatasetBundle,
    config: ExperimentConfig,
) -> ExperimentRun:
    """Fit strictly on the configured training view and evaluate ONLY on natural-prior `dev.csv`.

    `bundle.test` is never accessed or loaded.
    """
    train_df = bundle.get_train_view(config.train_view)
    dev_df = bundle.dev

    X_train, y_train = extract_modeling_inputs(
        train_df,
        feature_cols=(ALLOWED_TEXT_COL,),
        dataset_name=config.train_view,
    )
    X_dev, y_dev = extract_modeling_inputs(
        dev_df,
        feature_cols=(ALLOWED_TEXT_COL,),
        dataset_name="dev",
    )

    pipeline = build_classifier_pipeline(config)
    pipeline.fit(X_train, y_train)

    y_dev_pred, y_dev_prob = predict_with_threshold(
        pipeline,
        X_dev,
        threshold=config.threshold,
    )

    train_meta = extract_slice_metadata(train_df)
    dev_meta = extract_slice_metadata(dev_df)
    train_pages = set(train_meta["source_page"].tolist()) if "source_page" in train_meta.columns else None

    dev_report = evaluate_predictions(
        y_dev,
        y_dev_pred,
        y_dev_prob,
        slice_meta=dev_meta,
        train_view=config.train_view,
        threshold=config.threshold,
        train_source_pages=train_pages,
        bootstrap_resamples=config.bootstrap_resamples,
        seed=config.random_seed,
        split_name="dev",
    )

    cv_report = run_post_grouped_cv(train_df, config) if config.cv_folds >= 2 else None

    train_pos = int((y_train == POS_LABEL).sum())
    train_neg = int(len(y_train) - train_pos)
    train_summary = {
        "train_view": config.train_view,
        "rows": int(len(y_train)),
        "actionable": train_pos,
        "other": train_neg,
        "actionable_rate": round(train_pos / len(y_train), 6) if len(y_train) else 0.0,
        "distinct_posts": int(train_df["post_id"].nunique()),
        "distinct_source_pages": int(train_df["source_page"].nunique()),
        "vocabulary_size": _pipeline_vocabulary_size(pipeline),
    }

    return ExperimentRun(
        config=config,
        pipeline=pipeline,
        train_summary=train_summary,
        dev_report=dev_report,
        cv_report=cv_report,
        dataset_provenance=bundle.provenance.to_dict(),
        vocabulary_size=train_summary["vocabulary_size"],
    )
