"""Natural-prevalence evaluation metrics, calibration diagnostics, CIs, and slices.

All outputs are strictly aggregate metrics and denominators; raw comment text
and private identifiers are never stored or returned.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import numpy as np
import pandas as pd
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    confusion_matrix,
    precision_recall_fscore_support,
    roc_auc_score,
)

from .schema import NEG_LABEL, POS_LABEL

SMALL_SLICE_MIN_ROWS: int = 50
SMALL_SLICE_MIN_POS: int = 15


def canonical_post_groups(meta_df: pd.DataFrame) -> np.ndarray:
    """Return canonical post group key per row (`post_url` when non-empty else `post_id`)."""
    urls = (
        meta_df["post_url"].tolist()
        if "post_url" in meta_df.columns
        else [""] * len(meta_df)
    )
    pids = (
        meta_df["post_id"].tolist()
        if "post_id" in meta_df.columns
        else [f"row_{i}" for i in range(len(meta_df))]
    )
    groups = [
        u.strip() if isinstance(u, str) and u.strip() else str(p).strip()
        for u, p in zip(urls, pids)
    ]
    return np.asarray(groups, dtype=object)


def _safe_float(value: float | np.floating[Any]) -> float:
    return round(float(value), 6)


def compute_core_metrics(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_prob: np.ndarray,
) -> dict[str, Any]:
    """Compute per-class, macro, PR-AUC, ROC-AUC, Brier, and 2x2 confusion metrics."""
    y_t = np.asarray(y_true, dtype=np.int64)
    y_p = np.asarray(y_pred, dtype=np.int64)
    y_s = np.asarray(y_prob, dtype=np.float64)

    n = int(len(y_t))
    pos = int((y_t == POS_LABEL).sum())
    neg = int((y_t == NEG_LABEL).sum())
    pred_pos = int((y_p == POS_LABEL).sum())

    prec, rec, f1, sup = precision_recall_fscore_support(
        y_t,
        y_p,
        labels=[NEG_LABEL, POS_LABEL],
        average=None,
        zero_division=0,
    )
    cm = confusion_matrix(y_t, y_p, labels=[NEG_LABEL, POS_LABEL])
    tn, fp, fn, tp = (int(cm[0, 0]), int(cm[0, 1]), int(cm[1, 0]), int(cm[1, 1]))

    macro_f1 = float((f1[0] + f1[1]) / 2.0)
    weighted_f1 = float((f1[0] * sup[0] + f1[1] * sup[1]) / n) if n else 0.0
    acc = float(accuracy_score(y_t, y_p)) if n else 0.0

    has_both_classes = pos > 0 and neg > 0
    pr_auc: float | None = (
        _safe_float(average_precision_score(y_t, y_s)) if pos > 0 else None
    )
    roc_auc: float | None = (
        _safe_float(roc_auc_score(y_t, y_s)) if has_both_classes else None
    )
    brier: float | None = (
        _safe_float(brier_score_loss(y_t, y_s)) if n > 0 else None
    )

    true_rate = pos / n if n else 0.0
    pred_rate = pred_pos / n if n else 0.0

    return {
        "support": {"total": n, "actionable": pos, "other": neg},
        "true_actionable_rate": _safe_float(true_rate),
        "predicted_actionable_rate": _safe_float(pred_rate),
        "predicted_minus_true_rate": _safe_float(pred_rate - true_rate),
        "accuracy": _safe_float(acc),
        "macro_f1": _safe_float(macro_f1),
        "weighted_f1": _safe_float(weighted_f1),
        "pr_auc": pr_auc,
        "pr_auc_metric": "sklearn.metrics.average_precision_score",
        "roc_auc": roc_auc,
        "brier_score": brier,
        "per_class": {
            "actionable": {
                "label": POS_LABEL,
                "precision": _safe_float(prec[1]),
                "recall": _safe_float(rec[1]),
                "f1": _safe_float(f1[1]),
                "support": int(sup[1]),
            },
            "other": {
                "label": NEG_LABEL,
                "precision": _safe_float(prec[0]),
                "recall": _safe_float(rec[0]),
                "f1": _safe_float(f1[0]),
                "support": int(sup[0]),
            },
        },
        "confusion_matrix": {"tn": tn, "fp": fp, "fn": fn, "tp": tp},
    }


def post_clustered_bootstrap_ci(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_prob: np.ndarray,
    groups: Sequence[str] | np.ndarray,
    *,
    n_resamples: int = 500,
    seed: int = 42,
    alpha: float = 0.05,
) -> dict[str, Any]:
    """Deterministic cluster bootstrap resampling whole posts with replacement."""
    if n_resamples <= 0 or len(y_true) == 0:
        return {
            "enabled": False,
            "n_resamples": 0,
            "n_clusters": 0,
            "confidence_level": round(1.0 - alpha, 4),
            "intervals": {},
        }

    y_t = np.asarray(y_true, dtype=np.int64)
    y_p = np.asarray(y_pred, dtype=np.int64)
    y_s = np.asarray(y_prob, dtype=np.float64)
    grp_arr = np.asarray(groups, dtype=object)

    # Build deterministic sorted cluster index arrays.
    unique_clusters = sorted({str(g) for g in grp_arr.tolist()})
    cluster_indices: list[np.ndarray] = [
        np.flatnonzero(grp_arr == cluster) for cluster in unique_clusters
    ]
    n_clusters = len(cluster_indices)
    rng = np.random.default_rng(seed)

    samples: dict[str, list[float]] = {
        "actionable_precision": [],
        "actionable_recall": [],
        "actionable_f1": [],
        "macro_f1": [],
        "pr_auc": [],
    }

    for _ in range(n_resamples):
        drawn = rng.integers(0, n_clusters, size=n_clusters)
        idx = np.concatenate([cluster_indices[int(c)] for c in drawn])
        yt = y_t[idx]
        yp = y_p[idx]
        ys = y_s[idx]

        prec, rec, f1, _ = precision_recall_fscore_support(
            yt,
            yp,
            labels=[NEG_LABEL, POS_LABEL],
            average=None,
            zero_division=0,
        )
        samples["actionable_precision"].append(float(prec[1]))
        samples["actionable_recall"].append(float(rec[1]))
        samples["actionable_f1"].append(float(f1[1]))
        samples["macro_f1"].append(float((f1[0] + f1[1]) / 2.0))
        if int((yt == POS_LABEL).sum()) > 0:
            samples["pr_auc"].append(float(average_precision_score(yt, ys)))

    lo_q = 100.0 * (alpha / 2.0)
    hi_q = 100.0 * (1.0 - alpha / 2.0)
    intervals: dict[str, dict[str, Any]] = {}
    for metric_name, vals in samples.items():
        if not vals:
            intervals[metric_name] = {"lower": None, "upper": None, "valid_resamples": 0}
        else:
            arr = np.asarray(vals, dtype=np.float64)
            intervals[metric_name] = {
                "lower": _safe_float(float(np.percentile(arr, lo_q))),
                "upper": _safe_float(float(np.percentile(arr, hi_q))),
                "valid_resamples": int(len(vals)),
            }

    return {
        "enabled": True,
        "method": "post_clustered_percentile_bootstrap",
        "seed": seed,
        "n_resamples": n_resamples,
        "n_clusters": n_clusters,
        "confidence_level": round(1.0 - alpha, 4),
        "intervals": intervals,
    }


def _slice_table(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_prob: np.ndarray,
    bucket_values: Sequence[str],
) -> dict[str, dict[str, Any]]:
    buckets: dict[str, list[int]] = {}
    for idx, val in enumerate(bucket_values):
        key = str(val).strip() or "<empty>"
        buckets.setdefault(key, []).append(idx)

    out: dict[str, dict[str, Any]] = {}
    for key in sorted(buckets):
        idxs = np.asarray(buckets[key], dtype=np.int64)
        metrics = compute_core_metrics(y_true[idxs], y_pred[idxs], y_prob[idxs])
        n = metrics["support"]["total"]
        pos = metrics["support"]["actionable"]
        metrics["small_slice_warning"] = bool(
            n < SMALL_SLICE_MIN_ROWS or pos < SMALL_SLICE_MIN_POS
        )
        out[key] = metrics
    return out


def evaluate_predictions(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_prob: np.ndarray,
    *,
    slice_meta: pd.DataFrame,
    train_view: str,
    threshold: float,
    train_source_pages: set[str] | None = None,
    bootstrap_resamples: int = 500,
    seed: int = 42,
    split_name: str = "dev",
) -> dict[str, Any]:
    """Run full natural-prevalence evaluation with calibration flags, CIs, and slices."""
    y_t = np.asarray(y_true, dtype=np.int64)
    y_p = np.asarray(y_pred, dtype=np.int64)
    y_s = np.asarray(y_prob, dtype=np.float64)

    overall = compute_core_metrics(y_t, y_p, y_s)
    groups = canonical_post_groups(slice_meta)
    bootstrap_ci = post_clustered_bootstrap_ci(
        y_t,
        y_p,
        y_s,
        groups,
        n_resamples=bootstrap_resamples,
        seed=seed,
    )

    calibration_shift_flagged = train_view == "train_balanced"
    calibration_note = (
        "Model fitted on 50/50 undersampled train_balanced.csv; raw predicted "
        "probabilities are shifted toward 0.50 relative to natural prevalence "
        "and are NOT calibrated (confidenceCalibrated=false)."
        if calibration_shift_flagged
        else "Raw logistic/classifier scores are uncalibrated unless verified by "
        "dedicated post-hoc calibration (confidenceCalibrated=false)."
    )

    slices: dict[str, dict[str, dict[str, Any]]] = {}
    for col in ("language", "adjudicated_by", "stratum", "verification"):
        if col in slice_meta.columns:
            slices[col] = _slice_table(y_t, y_p, y_s, slice_meta[col].tolist())

    if "n_tokens_computed" in slice_meta.columns:
        len_buckets = [
            "le_5" if int(tok) <= 5 else "gt_5"
            for tok in slice_meta["n_tokens_computed"].tolist()
        ]
        slices["token_length"] = _slice_table(y_t, y_p, y_s, len_buckets)

    if train_source_pages is not None and "source_page" in slice_meta.columns:
        seen_buckets = [
            "seen_in_train" if str(p) in train_source_pages else "unseen_in_train"
            for p in slice_meta["source_page"].tolist()
        ]
        slices["source_page_novelty"] = _slice_table(y_t, y_p, y_s, seen_buckets)

    return {
        "split": split_name,
        "train_view": train_view,
        "pos_label": POS_LABEL,
        "threshold": threshold,
        "calibration": {
            "confidence_calibrated": False,
            "prior_shift_flagged": calibration_shift_flagged,
            "brier_score": overall["brier_score"],
            "note": calibration_note,
        },
        "overall": overall,
        "post_clustered_bootstrap_ci": bootstrap_ci,
        "slices": slices,
    }
