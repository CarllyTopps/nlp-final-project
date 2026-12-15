"""Deterministic model training, leak-free OOF calibration/thresholding, and dev-only evaluation."""

from __future__ import annotations

import inspect
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from sklearn.dummy import DummyClassifier
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression, SGDClassifier
from sklearn.metrics import precision_recall_fscore_support
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.naive_bayes import ComplementNB
from sklearn.pipeline import Pipeline
from sklearn.svm import LinearSVC

from .config import CalibrationMethod, ExperimentConfig, ModelConfig, ThresholdPolicy
from .evaluate import (
    canonical_post_groups,
    compute_core_metrics,
    evaluate_predictions,
    extract_top_features,
)
from .features import build_tfidf_vectorizer
from .loader import DatasetBundle
from .schema import (
    ALLOWED_TEXT_COL,
    NEG_LABEL,
    POS_LABEL,
    extract_modeling_inputs,
    extract_slice_metadata,
)

OOF_THRESHOLD_GRID: np.ndarray = np.round(np.arange(0.05, 0.9501, 0.005), 4)


def _logreg_kwargs(
    *,
    c_value: float,
    class_weight: str | dict[int, float] | None,
    solver: str,
    max_iter: int,
    random_seed: int,
) -> dict[str, Any]:
    lr_params = inspect.signature(LogisticRegression.__init__).parameters
    reg_kwargs: dict[str, Any] = (
        {"alpha": 1.0 / float(c_value)} if "alpha" in lr_params else {"C": float(c_value)}
    )
    return {
        "class_weight": class_weight,
        "solver": solver,
        "max_iter": max_iter,
        "random_state": random_seed,
        **reg_kwargs,
    }


def _build_base_classifier(
    model_cfg: ModelConfig,
    *,
    random_seed: int,
    override_model_type: str | None = None,
) -> Any:
    mtype = override_model_type or model_cfg.model_type
    cw = model_cfg.effective_class_weight()

    if mtype == "majority":
        return DummyClassifier(strategy="most_frequent", random_state=random_seed)
    if mtype == "logreg":
        return LogisticRegression(
            **_logreg_kwargs(
                c_value=model_cfg.c_value,
                class_weight=cw,
                solver=model_cfg.solver,
                max_iter=model_cfg.max_iter,
                random_seed=random_seed,
            )
        )
    if mtype == "linear_svm":
        return LinearSVC(
            C=model_cfg.c_value,
            class_weight=cw,
            max_iter=model_cfg.max_iter,
            random_state=random_seed,
            dual="auto",
        )
    if mtype == "sgd_log":
        return SGDClassifier(
            loss="log_loss",
            penalty=model_cfg.penalty,
            alpha=model_cfg.alpha,
            l1_ratio=model_cfg.l1_ratio,
            class_weight=cw,
            max_iter=model_cfg.max_iter,
            random_state=random_seed,
        )
    if mtype == "sgd_huber":
        return SGDClassifier(
            loss="modified_huber",
            penalty="l2",
            alpha=model_cfg.alpha,
            class_weight=cw,
            max_iter=model_cfg.max_iter,
            random_state=random_seed,
        )
    if mtype == "complement_nb":
        return ComplementNB(alpha=model_cfg.nb_alpha)

    raise ValueError(f"Unsupported base classifier model_type: {mtype!r}")


def build_classifier_pipeline(
    config: ExperimentConfig,
    *,
    override_model_type: str | None = None,
) -> Pipeline:
    """Build a deterministic uncalibrated scikit-learn Pipeline from `ExperimentConfig`."""
    vc = config.vectorizer
    vectorizer = build_tfidf_vectorizer(
        feature_mode=vc.feature_mode,
        ngram_range=vc.ngram_range,
        min_df=vc.min_df,
        max_df=vc.max_df,
        max_features=vc.max_features,
        sublinear_tf=vc.sublinear_tf,
        preserve_placeholders=vc.preserve_placeholders,
        char_ngram_range=vc.char_ngram_range,
        char_min_df=vc.char_min_df,
        char_max_df=vc.char_max_df,
        char_max_features=vc.char_max_features,
        word_weight=vc.word_weight,
        char_weight=vc.char_weight,
    )
    clf = _build_base_classifier(
        config.model,
        random_seed=config.random_seed,
        override_model_type=override_model_type,
    )
    return Pipeline([("tfidf", vectorizer), ("clf", clf)])


def _raw_positive_scores(pipeline: Pipeline, texts: Sequence[str]) -> np.ndarray:
    """Extract unconstrained real scores aligned with `POS_LABEL == 1` for 1D calibration."""
    clf = pipeline.named_steps["clf"]
    classes = np.asarray(clf.classes_, dtype=np.int64)
    if hasattr(pipeline, "decision_function"):
        raw = np.asarray(pipeline.decision_function(list(texts)), dtype=np.float64)
        if raw.ndim == 2:
            matches = np.flatnonzero(classes == POS_LABEL)
            raw = raw[:, int(matches[0])] if len(matches) else np.zeros(len(texts), dtype=np.float64)
        elif len(classes) == 2 and classes[0] == POS_LABEL:
            raw = -raw
        return raw

    probs = positive_class_probabilities(pipeline, texts)
    clipped = np.clip(probs, 1e-6, 1.0 - 1e-6)
    return np.log(clipped / (1.0 - clipped))


class _ScalarCalibrator:
    """Picklable 1D Platt sigmoid or isotonic calibrator fitted strictly on OOF scores."""

    def __init__(self, method: CalibrationMethod, *, random_seed: int = 42) -> None:
        self.method = method
        self.random_seed = random_seed
        self._estimator: Any = None
        self._constant_prob: float | None = None

    def fit(self, raw_scores: np.ndarray, y: np.ndarray) -> _ScalarCalibrator:
        scores = np.asarray(raw_scores, dtype=np.float64)
        y_arr = np.asarray(y, dtype=np.int64)
        unique_classes = np.unique(y_arr)
        if len(unique_classes) < 2:
            self._constant_prob = float((y_arr == POS_LABEL).mean()) if len(y_arr) else 0.0
            return self

        if self.method == "sigmoid":
            # Weak regularization (C=1e6 / alpha=1e-6) fits unconstrained 1D Platt scaling.
            cal = LogisticRegression(
                **_logreg_kwargs(
                    c_value=1e6,
                    class_weight=None,
                    solver="lbfgs",
                    max_iter=1000,
                    random_seed=self.random_seed,
                )
            )
            cal.fit(scores.reshape(-1, 1), y_arr)
            self._estimator = cal
        elif self.method == "isotonic":
            iso = IsotonicRegression(y_min=0.0, y_max=1.0, increasing=True, out_of_bounds="clip")
            iso.fit(scores, (y_arr == POS_LABEL).astype(np.float64))
            self._estimator = iso
        else:
            raise ValueError(f"Unsupported calibration method: {self.method!r}")
        return self

    def predict_positive_proba(self, raw_scores: np.ndarray) -> np.ndarray:
        scores = np.asarray(raw_scores, dtype=np.float64)
        if self._constant_prob is not None:
            return np.full(len(scores), self._constant_prob, dtype=np.float64)
        if self.method == "sigmoid":
            probs = np.asarray(self._estimator.predict_proba(scores.reshape(-1, 1)), dtype=np.float64)
            classes = np.asarray(self._estimator.classes_, dtype=np.int64)
            pos_idx = int(np.flatnonzero(classes == POS_LABEL)[0])
            return np.clip(probs[:, pos_idx], 0.0, 1.0)
        return np.clip(np.asarray(self._estimator.predict(scores), dtype=np.float64), 0.0, 1.0)


class OOFCalibratedPipeline:
    """Picklable pipeline pairing a full-train base pipeline with a leak-free OOF 1D calibrator."""

    def __init__(
        self,
        *,
        base_pipeline: Pipeline,
        calibrator: _ScalarCalibrator,
        calibration_method: CalibrationMethod,
    ) -> None:
        self.base_pipeline = base_pipeline
        self.calibrator = calibrator
        self.calibration_method = calibration_method
        self.classes_ = np.asarray([NEG_LABEL, POS_LABEL], dtype=np.int64)

    @property
    def named_steps(self) -> dict[str, Any]:
        return self.base_pipeline.named_steps

    def predict_proba(self, texts: Sequence[str]) -> np.ndarray:
        raw = _raw_positive_scores(self.base_pipeline, texts)
        pos = self.calibrator.predict_positive_proba(raw)
        return np.column_stack([1.0 - pos, pos])

    def predict(self, texts: Sequence[str]) -> np.ndarray:
        return (self.predict_proba(texts)[:, 1] >= 0.5).astype(np.int64)


class PostGroupedCalibratedEnsemble:
    """Picklable soft-voting ensemble of individually OOF-calibrated linear/NB estimators."""

    def __init__(
        self,
        *,
        members: list[tuple[str, OOFCalibratedPipeline]],
        weights: Sequence[float] | None = None,
        calibration_method: CalibrationMethod = "sigmoid",
    ) -> None:
        if len(members) < 2:
            raise ValueError("PostGroupedCalibratedEnsemble requires at least 2 members.")
        self.members = list(members)
        if weights is None:
            w = np.full(len(self.members), 1.0 / len(self.members), dtype=np.float64)
        else:
            w = np.asarray(weights, dtype=np.float64)
            w = w / float(w.sum())
        self.weights = w
        self.calibration_method = calibration_method
        self.classes_ = np.asarray([NEG_LABEL, POS_LABEL], dtype=np.int64)

    @property
    def named_steps(self) -> dict[str, Any]:
        return self.members[0][1].named_steps

    def predict_proba(self, texts: Sequence[str]) -> np.ndarray:
        blended = np.zeros(len(texts), dtype=np.float64)
        for (_, member), weight in zip(self.members, self.weights.tolist()):
            blended += weight * member.predict_proba(texts)[:, 1]
        blended = np.clip(blended, 0.0, 1.0)
        return np.column_stack([1.0 - blended, blended])

    def predict(self, texts: Sequence[str]) -> np.ndarray:
        return (self.predict_proba(texts)[:, 1] >= 0.5).astype(np.int64)


@dataclass
class ExperimentRun:
    """In-memory result of a deterministic dev-only training run."""

    config: ExperimentConfig
    pipeline: Any
    train_summary: dict[str, Any]
    dev_report: dict[str, Any]
    cv_report: dict[str, Any] | None
    dataset_provenance: dict[str, Any]
    vocabulary_size: int
    decision_threshold: float = 0.5
    calibration_method: CalibrationMethod | None = None
    confidence_calibrated: bool = False
    oof_report: dict[str, Any] | None = None
    top_features: dict[str, Any] | None = None


def positive_class_probabilities(
    pipeline: Any,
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
    pipeline: Any,
    texts: Sequence[str],
    *,
    threshold: float = 0.5,
) -> tuple[np.ndarray, np.ndarray]:
    """Return `(y_pred, y_prob)` for `texts` using `pos_label=1` and `threshold`."""
    y_prob = positive_class_probabilities(pipeline, texts)
    y_pred = (y_prob >= threshold).astype(np.int64)
    return y_pred, y_prob


def _pipeline_vocabulary_size(pipeline: Any) -> int:
    tfidf = pipeline.named_steps["tfidf"]
    return int(len(tfidf.get_feature_names_out()))


def _post_grouped_folds(
    X_arr: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    *,
    n_splits: int,
) -> list[tuple[np.ndarray, np.ndarray]]:
    n_unique_groups = len(set(groups.tolist()))
    if n_unique_groups < n_splits:
        raise ValueError(
            f"Cannot run {n_splits}-fold post-grouped split with only {n_unique_groups} post groups."
        )
    splitter = StratifiedGroupKFold(n_splits=n_splits)
    folds: list[tuple[np.ndarray, np.ndarray]] = []
    for fold_idx, (tr_idx, va_idx) in enumerate(splitter.split(X_arr, y, groups), start=1):
        tr_groups = set(groups[tr_idx].tolist())
        va_groups = set(groups[va_idx].tolist())
        if tr_groups & va_groups:
            raise RuntimeError(f"Fold {fold_idx}: post group leaked across split.")
        folds.append((tr_idx, va_idx))
    return folds


def select_oof_threshold(
    y_true: np.ndarray,
    oof_probs: np.ndarray,
    *,
    policy: ThresholdPolicy,
    fixed_threshold: float = 0.5,
    precision_floor: float | None = None,
    grid: Sequence[float] = OOF_THRESHOLD_GRID,
) -> tuple[float, dict[str, Any]]:
    """Select a frozen decision threshold strictly on train-only OOF probabilities."""
    if policy == "fixed":
        return float(fixed_threshold), {
            "policy": "fixed",
            "selected_threshold": round(float(fixed_threshold), 6),
            "precision_floor": precision_floor,
            "precision_floor_met": None,
            "grid_size": 0,
        }

    y_t = np.asarray(y_true, dtype=np.int64)
    probs = np.asarray(oof_probs, dtype=np.float64)
    candidates = [float(t) for t in grid]

    scored: list[tuple[float, float, float, float, float, int]] = []
    for thr in candidates:
        y_p = (probs >= thr).astype(np.int64)
        pred_pos = int((y_p == POS_LABEL).sum())
        prec, rec, f1, _ = precision_recall_fscore_support(
            y_t,
            y_p,
            labels=[NEG_LABEL, POS_LABEL],
            average=None,
            zero_division=0,
        )
        act_p = float(prec[1])
        act_r = float(rec[1])
        act_f1 = float(f1[1])
        macro_f1 = float((f1[0] + f1[1]) / 2.0)
        scored.append((thr, act_p, act_r, act_f1, macro_f1, pred_pos))

    if policy == "oof_f1":
        best = max(scored, key=lambda row: (row[3], row[4], -abs(row[0] - 0.5)))
        return float(best[0]), {
            "policy": "oof_f1",
            "selected_threshold": round(float(best[0]), 6),
            "precision_floor": None,
            "precision_floor_met": None,
            "grid_size": len(candidates),
            "oof_at_selected": {
                "precision": round(best[1], 6),
                "recall": round(best[2], 6),
                "actionable_f1": round(best[3], 6),
                "macro_f1": round(best[4], 6),
            },
        }

    if policy == "oof_precision_floor":
        assert precision_floor is not None
        feasible = [row for row in scored if row[5] > 0 and row[1] >= precision_floor]
        if feasible:
            # Maximize OOF recall subject to precision >= floor (tie-break F1, closeness to 0.5).
            best = max(feasible, key=lambda row: (row[2], row[3], -abs(row[0] - 0.5)))
            floor_met = True
        else:
            # Fallback if no grid point satisfies the precision floor (e.g., tiny synthetic set).
            non_empty = [row for row in scored if row[5] > 0] or scored
            best = max(non_empty, key=lambda row: (row[1], row[3], -abs(row[0] - 0.5)))
            floor_met = False
        return float(best[0]), {
            "policy": "oof_precision_floor",
            "selected_threshold": round(float(best[0]), 6),
            "precision_floor": round(float(precision_floor), 6),
            "precision_floor_met": floor_met,
            "grid_size": len(candidates),
            "oof_at_selected": {
                "precision": round(best[1], 6),
                "recall": round(best[2], 6),
                "actionable_f1": round(best[3], 6),
                "macro_f1": round(best[4], 6),
            },
        }

    raise ValueError(f"Unsupported threshold_policy: {policy!r}")


def _fit_single_member_with_oof(
    X_arr: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray,
    folds: list[tuple[np.ndarray, np.ndarray]],
    config: ExperimentConfig,
    *,
    calibration_method: CalibrationMethod | None,
    override_model_type: str | None = None,
) -> tuple[Any, np.ndarray]:
    """Fit one model family with strictly nested leak-free fold OOF probabilities.

    When `calibration_method` is set, each outer fold `k`'s held-out calibrated
    probabilities `oof_cal_prob[va_idx]` are produced exclusively from
    `(X_arr[tr_idx], y[tr_idx], groups[tr_idx])` via an inner post-grouped
    `StratifiedGroupKFold` calibrator — ensuring zero direct or indirect
    dependence on `y[va_idx]`.
    """
    n = len(y)
    outer_oof_raw = np.zeros(n, dtype=np.float64)
    oof_uncal_prob = np.zeros(n, dtype=np.float64)
    oof_cal_prob = np.zeros(n, dtype=np.float64)

    for tr_idx, va_idx in folds:
        X_tr = X_arr[tr_idx]
        y_tr = y[tr_idx]
        g_tr = groups[tr_idx]
        X_va_list = X_arr[va_idx].tolist()

        fold_pipe = build_classifier_pipeline(config, override_model_type=override_model_type)
        fold_pipe.fit(X_tr.tolist(), y_tr)

        if calibration_method is None:
            oof_uncal_prob[va_idx] = positive_class_probabilities(fold_pipe, X_va_list)
            continue

        val_raw = _raw_positive_scores(fold_pipe, X_va_list)
        outer_oof_raw[va_idx] = val_raw

        # Fit this outer fold's 1D calibrator STRICTLY on inner post-grouped OOF scores
        # computed solely inside `(X_tr, y_tr, g_tr)` (never touching `va_idx`).
        n_tr_groups = len(set(g_tr.tolist()))
        inner_n_splits = min(config.oof_folds, n_tr_groups)
        fold_cal = _ScalarCalibrator(calibration_method, random_seed=config.random_seed)
        if inner_n_splits >= 2 and len(np.unique(y_tr)) >= 2:
            inner_folds = _post_grouped_folds(X_tr, y_tr, g_tr, n_splits=inner_n_splits)
            inner_raw = np.zeros(len(y_tr), dtype=np.float64)
            for in_tr, in_va in inner_folds:
                inner_pipe = build_classifier_pipeline(
                    config, override_model_type=override_model_type
                )
                inner_pipe.fit(X_tr[in_tr].tolist(), y_tr[in_tr])
                inner_raw[in_va] = _raw_positive_scores(inner_pipe, X_tr[in_va].tolist())
            fold_cal.fit(inner_raw, y_tr)
        else:
            fold_cal.fit(_raw_positive_scores(fold_pipe, X_tr.tolist()), y_tr)

        oof_cal_prob[va_idx] = fold_cal.predict_positive_proba(val_raw)

    full_base = build_classifier_pipeline(config, override_model_type=override_model_type)
    full_base.fit(X_arr.tolist(), y)

    if calibration_method is None:
        return full_base, oof_uncal_prob

    # Fit the final deployment 1D calibrator on ALL outer OOF raw scores (used only for dev/inference).
    final_cal = _ScalarCalibrator(calibration_method, random_seed=config.random_seed)
    final_cal.fit(outer_oof_raw, y)
    calibrated_pipe = OOFCalibratedPipeline(
        base_pipeline=full_base,
        calibrator=final_cal,
        calibration_method=calibration_method,
    )
    return calibrated_pipe, oof_cal_prob


def _summarize_oof_folds(
    y: np.ndarray,
    oof_probs: np.ndarray,
    groups: np.ndarray,
    folds: list[tuple[np.ndarray, np.ndarray]],
    *,
    threshold: float,
) -> dict[str, Any]:
    fold_results: list[dict[str, Any]] = []
    for fold_idx, (tr_idx, va_idx) in enumerate(folds, start=1):
        tr_groups = set(groups[tr_idx].tolist())
        va_groups = set(groups[va_idx].tolist())
        va_prob = oof_probs[va_idx]
        va_pred = (va_prob >= threshold).astype(np.int64)
        metrics = compute_core_metrics(y[va_idx], va_pred, va_prob)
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
                "brier_score": metrics["brier_score"],
            }
        )

    summary: dict[str, dict[str, float | None]] = {}
    for key in (
        "actionable_precision",
        "actionable_recall",
        "actionable_f1",
        "macro_f1",
        "pr_auc",
        "brier_score",
    ):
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
        "n_splits": len(folds),
        "threshold": round(float(threshold), 6),
        "summary": summary,
        "folds": fold_results,
    }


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
    text_arr = np.asarray(texts, dtype=object)
    folds = _post_grouped_folds(text_arr, y, groups, n_splits=config.cv_folds)

    eff_cal = config.model.effective_calibration_method()
    if config.model.model_type == "calibrated_ensemble":
        assert eff_cal is not None
        member_names = config.model.ensemble_members
        raw_w = config.model.ensemble_weights
        w = (
            np.full(len(member_names), 1.0 / len(member_names), dtype=np.float64)
            if raw_w is None
            else np.asarray(raw_w, dtype=np.float64) / float(sum(raw_w))
        )
        oof_probs = np.zeros(len(y), dtype=np.float64)
        for mname, mw in zip(member_names, w.tolist()):
            _, m_oof = _fit_single_member_with_oof(
                text_arr, y, groups, folds, config, calibration_method=eff_cal, override_model_type=mname
            )
            oof_probs += mw * m_oof
    else:
        _, oof_probs = _fit_single_member_with_oof(
            text_arr, y, groups, folds, config, calibration_method=eff_cal
        )

    return _summarize_oof_folds(y, oof_probs, groups, folds, threshold=config.threshold)


def train_and_evaluate_dev(
    bundle: DatasetBundle,
    config: ExperimentConfig,
) -> ExperimentRun:
    """Fit strictly on the configured training view and evaluate ONLY on natural-prior `dev.csv`.

    - `bundle.test` is never accessed or loaded.
    - `dev.csv` is NEVER touched during vectorizer fit, model fit, OOF calibration,
      or OOF threshold selection.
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

    train_meta = extract_slice_metadata(train_df)
    dev_meta = extract_slice_metadata(dev_df)
    train_groups = canonical_post_groups(train_meta)
    X_train_arr = np.asarray(X_train, dtype=object)

    eff_cal = config.model.effective_calibration_method()
    needs_oof = (
        eff_cal is not None
        or config.threshold_policy != "fixed"
        or config.model.model_type == "calibrated_ensemble"
    )

    oof_report: dict[str, Any] | None = None
    cv_report: dict[str, Any] | None = None
    decision_threshold = float(config.threshold)

    if needs_oof:
        # Use oof_folds (or cv_folds if explicitly set to align fold partitions).
        n_oof = config.oof_folds
        folds = _post_grouped_folds(X_train_arr, y_train, train_groups, n_splits=n_oof)

        if config.model.model_type == "calibrated_ensemble":
            assert eff_cal is not None
            member_names = config.model.ensemble_members
            raw_w = config.model.ensemble_weights
            w = (
                np.full(len(member_names), 1.0 / len(member_names), dtype=np.float64)
                if raw_w is None
                else np.asarray(raw_w, dtype=np.float64) / float(sum(raw_w))
            )
            fitted_members: list[tuple[str, OOFCalibratedPipeline]] = []
            oof_probs = np.zeros(len(y_train), dtype=np.float64)
            for mname, mw in zip(member_names, w.tolist()):
                member_est, member_oof = _fit_single_member_with_oof(
                    X_train_arr,
                    y_train,
                    train_groups,
                    folds,
                    config,
                    calibration_method=eff_cal,
                    override_model_type=mname,
                )
                fitted_members.append((mname, member_est))
                oof_probs += mw * member_oof
            pipeline: Any = PostGroupedCalibratedEnsemble(
                members=fitted_members,
                weights=w.tolist(),
                calibration_method=eff_cal,
            )
        else:
            pipeline, oof_probs = _fit_single_member_with_oof(
                X_train_arr,
                y_train,
                train_groups,
                folds,
                config,
                calibration_method=eff_cal,
            )

        decision_threshold, thresh_info = select_oof_threshold(
            y_train,
            oof_probs,
            policy=config.threshold_policy,
            fixed_threshold=config.threshold,
            precision_floor=config.precision_floor,
        )

        oof_pred_05 = (oof_probs >= 0.5).astype(np.int64)
        oof_pred_sel = (oof_probs >= decision_threshold).astype(np.int64)
        oof_report = {
            "oof_folds": n_oof,
            "group_key": "canonical_post_url_or_post_id",
            "calibration_method": eff_cal,
            "threshold_selection": thresh_info,
            "metrics_at_0_50": compute_core_metrics(y_train, oof_pred_05, oof_probs),
            "metrics_at_selected_threshold": compute_core_metrics(
                y_train, oof_pred_sel, oof_probs
            ),
            "per_fold_at_0_50": _summarize_oof_folds(
                y_train, oof_probs, train_groups, folds, threshold=0.5
            ),
            "per_fold_at_selected_threshold": _summarize_oof_folds(
                y_train, oof_probs, train_groups, folds, threshold=decision_threshold
            ),
        }

        if config.cv_folds >= 2:
            if config.cv_folds == n_oof:
                cv_report = oof_report["per_fold_at_selected_threshold"]
            else:
                cv_report = run_post_grouped_cv(train_df, config)
    else:
        # Exact EXP-00..EXP-03 uncalibrated, fixed-threshold path (100% backward compatible).
        pipeline = build_classifier_pipeline(config)
        pipeline.fit(X_train, y_train)
        if config.cv_folds >= 2:
            cv_report = run_post_grouped_cv(train_df, config)

    # Confidence is calibrated ONLY when leak-free OOF calibration ran on natural prevalence.
    confidence_calibrated = bool(
        eff_cal is not None and config.train_view == "train_natural"
    )
    class_weight_prior_shift = bool(
        eff_cal is None
        and (config.model.class_weight == "balanced" or config.model.pos_weight is not None)
    )

    y_dev_pred, y_dev_prob = predict_with_threshold(
        pipeline,
        X_dev,
        threshold=decision_threshold,
    )

    train_pages = (
        set(train_meta["source_page"].tolist())
        if "source_page" in train_meta.columns
        else None
    )

    dev_report = evaluate_predictions(
        y_dev,
        y_dev_pred,
        y_dev_prob,
        slice_meta=dev_meta,
        train_view=config.train_view,
        threshold=decision_threshold,
        train_source_pages=train_pages,
        bootstrap_resamples=config.bootstrap_resamples,
        seed=config.random_seed,
        split_name="dev",
        calibration_method=eff_cal,
        confidence_calibrated=confidence_calibrated,
        class_weight_prior_shift=class_weight_prior_shift,
        threshold_policy=config.threshold_policy,
        texts=X_dev,
    )

    train_pos = int((y_train == POS_LABEL).sum())
    train_neg = int(len(y_train) - train_pos)
    vocab_size = _pipeline_vocabulary_size(pipeline)
    train_summary = {
        "train_view": config.train_view,
        "rows": int(len(y_train)),
        "actionable": train_pos,
        "other": train_neg,
        "actionable_rate": round(train_pos / len(y_train), 6) if len(y_train) else 0.0,
        "distinct_posts": int(train_df["post_id"].nunique()),
        "distinct_source_pages": int(train_df["source_page"].nunique()),
        "vocabulary_size": vocab_size,
    }

    top_feats = extract_top_features(pipeline, top_k=20)

    return ExperimentRun(
        config=config,
        pipeline=pipeline,
        train_summary=train_summary,
        dev_report=dev_report,
        cv_report=cv_report,
        dataset_provenance=bundle.provenance.to_dict(),
        vocabulary_size=vocab_size,
        decision_threshold=decision_threshold,
        calibration_method=eff_cal,
        confidence_calibrated=confidence_calibrated,
        oof_report=oof_report,
        top_features=top_feats,
    )
