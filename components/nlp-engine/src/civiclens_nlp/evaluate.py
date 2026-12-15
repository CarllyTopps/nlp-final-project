"""Natural-prevalence evaluation metrics, calibration diagnostics, CIs, error analysis, and slices.

All outputs are strictly aggregate metrics, feature n-gram weights, and denominators;
raw comment text and private identifiers are never stored or returned.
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

from .normalize import PLACEHOLDER_RE
from .schema import NEG_LABEL, POS_LABEL

SMALL_SLICE_MIN_ROWS: int = 50
SMALL_SLICE_MIN_POS: int = 15

DEFAULT_SWEEP_THRESHOLDS: tuple[float, ...] = (
    0.15,
    0.20,
    0.25,
    0.30,
    0.35,
    0.40,
    0.45,
    0.50,
    0.55,
    0.60,
    0.65,
    0.70,
    0.75,
    0.80,
    0.85,
)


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


def compute_calibration_diagnostics(
    y_true: np.ndarray,
    y_prob: np.ndarray,
    *,
    n_bins: int = 10,
) -> dict[str, Any]:
    """Compute equal-width Expected Calibration Error (ECE) and reliability table.

    Uses exact decimal-safe integer bin assignment (`floor(round(p, 12) * n_bins)`)
    so exact boundary values such as `p = 0.30` land deterministically in `[0.3, 0.4)`
    and `p = 1.0` lands in the final closed bin `[0.9, 1.0]`.
    """
    y_t = np.asarray(y_true, dtype=np.int64)
    y_s = np.clip(np.asarray(y_prob, dtype=np.float64), 0.0, 1.0)
    n = int(len(y_t))

    bin_indices = np.clip(
        np.floor(np.round(y_s, 12) * n_bins).astype(np.int64),
        0,
        n_bins - 1,
    )
    bins: list[dict[str, Any]] = []
    ece = 0.0

    for i in range(n_bins):
        lo = round(i / n_bins, 4)
        hi = round((i + 1) / n_bins, 4)
        mask = bin_indices == i
        count = int(mask.sum())
        if count == 0:
            bins.append(
                {
                    "bin_lower": lo,
                    "bin_upper": hi,
                    "count": 0,
                    "mean_pred_prob": None,
                    "empirical_pos_rate": None,
                    "abs_gap": None,
                }
            )
            continue
        mean_pred = float(y_s[mask].mean())
        emp_rate = float((y_t[mask] == POS_LABEL).mean())
        gap = abs(mean_pred - emp_rate)
        if n > 0:
            ece += (count / n) * gap
        bins.append(
            {
                "bin_lower": lo,
                "bin_upper": hi,
                "count": count,
                "mean_pred_prob": _safe_float(mean_pred),
                "empirical_pos_rate": _safe_float(emp_rate),
                "abs_gap": _safe_float(gap),
            }
        )

    return {
        "n_bins": n_bins,
        "ece_10_bin": _safe_float(ece) if n > 0 else None,
        "reliability_bins": bins,
    }


def compute_threshold_sweep(
    y_true: np.ndarray,
    y_prob: np.ndarray,
    *,
    thresholds: Sequence[float] = DEFAULT_SWEEP_THRESHOLDS,
    extra_thresholds: Sequence[float] = (),
) -> dict[str, Any]:
    """Compute a diagnostic PR/threshold operating-point curve (never for dev tuning)."""
    y_t = np.asarray(y_true, dtype=np.int64)
    y_s = np.asarray(y_prob, dtype=np.float64)
    n = int(len(y_t))

    merged = sorted({round(float(t), 4) for t in (*thresholds, *extra_thresholds) if 0.0 < float(t) < 1.0})
    points: list[dict[str, Any]] = []
    for thr in merged:
        y_p = (y_s >= thr).astype(np.int64)
        prec, rec, f1, _ = precision_recall_fscore_support(
            y_t,
            y_p,
            labels=[NEG_LABEL, POS_LABEL],
            average=None,
            zero_division=0,
        )
        cm = confusion_matrix(y_t, y_p, labels=[NEG_LABEL, POS_LABEL])
        tn, fp, fn, tp = (int(cm[0, 0]), int(cm[0, 1]), int(cm[1, 0]), int(cm[1, 1]))
        points.append(
            {
                "threshold": thr,
                "precision": _safe_float(prec[1]),
                "recall": _safe_float(rec[1]),
                "actionable_f1": _safe_float(f1[1]),
                "macro_f1": _safe_float((f1[0] + f1[1]) / 2.0),
                "predicted_positive_rate": _safe_float((tp + fp) / n) if n else 0.0,
                "tp": tp,
                "fp": fp,
                "fn": fn,
                "tn": tn,
            }
        )

    return {
        "diagnostic_only": True,
        "note": (
            "Diagnostic precision-recall operating-point trade-off curve only; "
            "frozen decision thresholds must be chosen strictly via train-only OOF policy."
        ),
        "points": points,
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


def _metric_tuple(y_t: np.ndarray, y_p: np.ndarray, y_s: np.ndarray) -> dict[str, float | None]:
    prec, rec, f1, _ = precision_recall_fscore_support(
        y_t,
        y_p,
        labels=[NEG_LABEL, POS_LABEL],
        average=None,
        zero_division=0,
    )
    pr_auc = (
        float(average_precision_score(y_t, y_s))
        if int((y_t == POS_LABEL).sum()) > 0
        else None
    )
    brier = float(brier_score_loss(y_t, y_s)) if len(y_t) > 0 else None
    return {
        "actionable_f1": float(f1[1]),
        "macro_f1": float((f1[0] + f1[1]) / 2.0),
        "pr_auc": pr_auc,
        "actionable_precision": float(prec[1]),
        "actionable_recall": float(rec[1]),
        "brier_score": brier,
    }


def paired_cluster_bootstrap_diff(
    y_true: np.ndarray,
    y_pred_a: np.ndarray,
    y_prob_a: np.ndarray,
    y_pred_b: np.ndarray,
    y_prob_b: np.ndarray,
    groups: Sequence[str] | np.ndarray,
    *,
    n_resamples: int = 1000,
    seed: int = 42,
    alpha: float = 0.05,
) -> dict[str, Any]:
    """Paired post-cluster bootstrap difference test (`Model B - Model A`) on identical splits."""
    y_t = np.asarray(y_true, dtype=np.int64)
    pa = np.asarray(y_pred_a, dtype=np.int64)
    sa = np.asarray(y_prob_a, dtype=np.float64)
    pb = np.asarray(y_pred_b, dtype=np.int64)
    sb = np.asarray(y_prob_b, dtype=np.float64)
    grp_arr = np.asarray(groups, dtype=object)

    n = len(y_t)
    if not (len(pa) == len(sa) == len(pb) == len(sb) == len(grp_arr) == n):
        raise ValueError("All inputs to paired_cluster_bootstrap_diff must have identical length.")
    if n == 0 or n_resamples < 1:
        raise ValueError("Non-empty predictions and n_resamples >= 1 are required.")

    point_a = _metric_tuple(y_t, pa, sa)
    point_b = _metric_tuple(y_t, pb, sb)

    unique_clusters = sorted({str(g) for g in grp_arr.tolist()})
    cluster_indices: list[np.ndarray] = [
        np.flatnonzero(grp_arr == cluster) for cluster in unique_clusters
    ]
    n_clusters = len(cluster_indices)
    rng = np.random.default_rng(seed)

    metric_names = (
        "actionable_f1",
        "macro_f1",
        "pr_auc",
        "actionable_precision",
        "actionable_recall",
        "brier_score",
    )
    deltas: dict[str, list[float]] = {m: [] for m in metric_names}

    for _ in range(n_resamples):
        drawn = rng.integers(0, n_clusters, size=n_clusters)
        idx = np.concatenate([cluster_indices[int(c)] for c in drawn])
        ma = _metric_tuple(y_t[idx], pa[idx], sa[idx])
        mb = _metric_tuple(y_t[idx], pb[idx], sb[idx])
        for m in metric_names:
            va, vb = ma[m], mb[m]
            if va is not None and vb is not None:
                deltas[m].append(float(vb - va))

    lo_q = 100.0 * (alpha / 2.0)
    hi_q = 100.0 * (1.0 - alpha / 2.0)
    metrics_out: dict[str, dict[str, Any]] = {}
    for m in metric_names:
        vals = deltas[m]
        va0, vb0 = point_a[m], point_b[m]
        higher_is_better = m != "brier_score"
        if not vals or va0 is None or vb0 is None:
            metrics_out[m] = {
                "model_a": None,
                "model_b": None,
                "delta": None,
                "ci_lower": None,
                "ci_upper": None,
                "p_value": None,
                "p_value_resolution": None,
                "p_value_display": None,
                "ci_excludes_zero": False,
                "higher_is_better": higher_is_better,
                "valid_resamples": 0,
            }
            continue
        arr = np.asarray(vals, dtype=np.float64)
        ci_lo = float(np.percentile(arr, lo_q))
        ci_hi = float(np.percentile(arr, hi_q))
        if np.all(arr == 0.0):
            p_val = 1.0
        else:
            p_le = float(np.mean(arr <= 0.0))
            p_ge = float(np.mean(arr >= 0.0))
            p_val = float(min(1.0, 2.0 * min(p_le, p_ge)))
        valid_n = int(len(vals))
        p_res = round(1.0 / valid_n, 6)
        p_disp = f"< {1.0 / valid_n:.3f}" if p_val == 0.0 else f"{p_val:.3f}"
        metrics_out[m] = {
            "model_a": _safe_float(va0),
            "model_b": _safe_float(vb0),
            "delta": _safe_float(vb0 - va0),
            "ci_lower": _safe_float(ci_lo),
            "ci_upper": _safe_float(ci_hi),
            "p_value": _safe_float(p_val),
            "p_value_resolution": p_res,
            "p_value_display": p_disp,
            "ci_excludes_zero": bool(ci_lo > 0.0 or ci_hi < 0.0),
            "higher_is_better": higher_is_better,
            "valid_resamples": valid_n,
        }

    return {
        "method": "paired_post_clustered_bootstrap_diff",
        "direction": "model_b_minus_model_a",
        "seed": seed,
        "n_resamples": n_resamples,
        "n_clusters": n_clusters,
        "n_rows": n,
        "confidence_level": round(1.0 - alpha, 4),
        "metrics": metrics_out,
    }


APPROVED_SLICE_VALUES: dict[str, frozenset[str]] = {
    "language": frozenset({"eng", "fil", "mixed"}),
    "adjudicated_by": frozenset({"llm_adjudicator", "auto_annotator"}),
    "stratum": frozenset({"recent", "invites"}),
    "verification": frozenset({"auto", "human_verified"}),
}
UNKNOWN_SLICE_BUCKET = "other_unknown"


def _sanitize_slice_values(col: str, values: Sequence[Any]) -> list[str]:
    """Map categorical slice metadata to approved aggregate keys only."""
    allowed = APPROVED_SLICE_VALUES.get(col)
    if allowed is None:
        return [str(val).strip() or UNKNOWN_SLICE_BUCKET for val in values]
    out: list[str] = []
    for val in values:
        key = str(val).strip()
        out.append(key if key in allowed else UNKNOWN_SLICE_BUCKET)
    return out


def _error_bucket_summary(
    y_t: np.ndarray,
    y_p: np.ndarray,
    bucket_values: Sequence[str],
) -> dict[str, dict[str, Any]]:
    buckets: dict[str, list[int]] = {}
    for idx, val in enumerate(bucket_values):
        key = str(val).strip() or "<empty>"
        buckets.setdefault(key, []).append(idx)

    out: dict[str, dict[str, Any]] = {}
    for key in sorted(buckets):
        idxs = np.asarray(buckets[key], dtype=np.int64)
        yt = y_t[idxs]
        yp = y_p[idxs]
        pos = int((yt == POS_LABEL).sum())
        neg = int((yt == NEG_LABEL).sum())
        fp = int(((yt == NEG_LABEL) & (yp == POS_LABEL)).sum())
        fn = int(((yt == POS_LABEL) & (yp == NEG_LABEL)).sum())
        out[key] = {
            "total": int(len(idxs)),
            "actionable": pos,
            "other": neg,
            "fp": fp,
            "fn": fn,
            "fpr": _safe_float(fp / neg) if neg > 0 else None,
            "fnr": _safe_float(fn / pos) if pos > 0 else None,
        }
    return out


def compute_error_analysis(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    y_prob: np.ndarray,
    *,
    slice_meta: pd.DataFrame,
    texts: Sequence[str] | None = None,
    threshold: float = 0.5,
    train_source_pages: set[str] | None = None,
) -> dict[str, Any]:
    """Sanitized aggregate FP/FN error analysis (ZERO raw comment text, IDs, or URLs)."""
    y_t = np.asarray(y_true, dtype=np.int64)
    y_p = np.asarray(y_pred, dtype=np.int64)
    y_s = np.asarray(y_prob, dtype=np.float64)

    fp_mask = (y_t == NEG_LABEL) & (y_p == POS_LABEL)
    fn_mask = (y_t == POS_LABEL) & (y_p == NEG_LABEL)
    neg_total = int((y_t == NEG_LABEL).sum())
    pos_total = int((y_t == POS_LABEL).sum())
    fp_total = int(fp_mask.sum())
    fn_total = int(fn_mask.sum())

    fp_probs = y_s[fp_mask]
    fn_probs = y_s[fn_mask]

    fp_buckets = {
        "high_confidence_ge_0_80": int((fp_probs >= 0.80).sum()),
        "moderate_0_65_to_0_80": int(((fp_probs >= 0.65) & (fp_probs < 0.80)).sum()),
        "borderline_0_50_to_0_65": int(((fp_probs >= 0.50) & (fp_probs < 0.65)).sum()),
        "below_0_50_low_threshold": int((fp_probs < 0.50).sum()),
    }
    fn_buckets = {
        "confident_lt_0_20": int((fn_probs < 0.20).sum()),
        "moderate_0_20_to_0_35": int(((fn_probs >= 0.20) & (fn_probs < 0.35)).sum()),
        "near_miss_0_35_to_0_50": int(((fn_probs >= 0.35) & (fn_probs < 0.50)).sum()),
        "ge_0_50_high_threshold": int((fn_probs >= 0.50).sum()),
    }

    by_slice: dict[str, dict[str, dict[str, Any]]] = {}
    for col in ("language", "adjudicated_by"):
        if col in slice_meta.columns:
            by_slice[col] = _error_bucket_summary(
                y_t, y_p, _sanitize_slice_values(col, slice_meta[col].tolist())
            )

    if "n_tokens_computed" in slice_meta.columns:
        len_buckets = [
            "le_5" if int(tok) <= 5 else "gt_5"
            for tok in slice_meta["n_tokens_computed"].tolist()
        ]
        by_slice["token_length"] = _error_bucket_summary(y_t, y_p, len_buckets)

    if texts is not None:
        ph_buckets = [
            "true" if PLACEHOLDER_RE.search(t) else "false"
            for t in texts
        ]
        by_slice["has_placeholder"] = _error_bucket_summary(y_t, y_p, ph_buckets)

    if train_source_pages is not None and "source_page" in slice_meta.columns:
        seen_buckets = [
            "seen_in_train" if str(p) in train_source_pages else "unseen_in_train"
            for p in slice_meta["source_page"].tolist()
        ]
        by_slice["source_page_novelty"] = _error_bucket_summary(y_t, y_p, seen_buckets)

    return {
        "threshold": round(float(threshold), 6),
        "overall": {
            "fp": fp_total,
            "fn": fn_total,
            "fpr": _safe_float(fp_total / neg_total) if neg_total > 0 else None,
            "fnr": _safe_float(fn_total / pos_total) if pos_total > 0 else None,
        },
        "fp_confidence_buckets": fp_buckets,
        "fn_confidence_buckets": fn_buckets,
        "by_slice": by_slice,
    }


def _extract_linear_weights_from_pipeline(
    pipeline: Any,
    *,
    top_k: int = 20,
) -> dict[str, Any] | None:
    if not hasattr(pipeline, "named_steps"):
        return None
    steps = pipeline.named_steps
    if "tfidf" not in steps or "clf" not in steps:
        return None
    vec = steps["tfidf"]
    clf = steps["clf"]
    if not hasattr(vec, "get_feature_names_out"):
        return None
    names = list(vec.get_feature_names_out())
    classes = np.asarray(getattr(clf, "classes_", [NEG_LABEL, POS_LABEL]), dtype=np.int64)
    pos_matches = np.flatnonzero(classes == POS_LABEL)
    neg_matches = np.flatnonzero(classes == NEG_LABEL)

    weights: np.ndarray | None = None
    if hasattr(clf, "coef_"):
        coef = np.asarray(clf.coef_, dtype=np.float64)
        if coef.ndim == 2 and coef.shape[0] == 1:
            w = coef[0]
            if len(classes) == 2 and classes[0] == POS_LABEL:
                w = -w
            weights = w
        elif coef.ndim == 1:
            weights = coef
    elif hasattr(clf, "feature_log_prob_"):
        # ComplementNB scores class c by -X @ feature_log_prob_[c].
        flp = np.asarray(clf.feature_log_prob_, dtype=np.float64)
        if flp.ndim == 2 and len(pos_matches) == 1 and len(neg_matches) == 1:
            weights = flp[int(neg_matches[0])] - flp[int(pos_matches[0])]

    if weights is None or len(weights) != len(names):
        return None

    k = min(int(top_k), len(names))
    if k <= 0:
        return None

    pos_idx = np.argsort(weights)[::-1][:k]
    neg_idx = np.argsort(weights)[:k]
    return {
        "top_k": k,
        "positive_actionable": [
            {"feature": str(names[int(i)]), "weight": _safe_float(weights[int(i)])}
            for i in pos_idx
        ],
        "negative_other": [
            {"feature": str(names[int(i)]), "weight": _safe_float(weights[int(i)])}
            for i in neg_idx
        ],
    }


def extract_top_features(model: Any, *, top_k: int = 20) -> dict[str, Any] | None:
    """Extract aggregate top positive/negative feature weights (zero raw comments)."""
    # Unwrap ensemble or OOFCalibratedPipeline cleanly.
    if hasattr(model, "members") and isinstance(getattr(model, "members"), list):
        per_member: dict[str, Any] = {}
        for member_name, member_est in model.members:
            extracted = extract_top_features(member_est, top_k=top_k)
            if extracted is not None:
                per_member[str(member_name)] = extracted
        return {"ensemble_members": per_member} if per_member else None

    if hasattr(model, "base_pipeline"):
        return _extract_linear_weights_from_pipeline(model.base_pipeline, top_k=top_k)

    return _extract_linear_weights_from_pipeline(model, top_k=top_k)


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
    calibration_method: str | None = None,
    confidence_calibrated: bool = False,
    class_weight_prior_shift: bool = False,
    threshold_policy: str = "fixed",
    texts: Sequence[str] | None = None,
) -> dict[str, Any]:
    """Run full natural-prevalence evaluation with calibration diagnostics, CIs, error analysis, and slices."""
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
    cal_diag = compute_calibration_diagnostics(y_t, y_s, n_bins=10)
    threshold_sweep = compute_threshold_sweep(
        y_t,
        y_s,
        extra_thresholds=(0.5, threshold),
    )
    error_analysis = compute_error_analysis(
        y_t,
        y_p,
        y_s,
        slice_meta=slice_meta,
        texts=texts,
        threshold=threshold,
        train_source_pages=train_source_pages,
    )

    prior_shift_flagged = train_view == "train_balanced"
    if confidence_calibrated:
        calibration_note = (
            f"Probabilities calibrated via leak-free train-only post-grouped OOF "
            f"'{calibration_method}' calibration fitted on natural-prevalence training folds "
            "(confidenceCalibrated=true)."
        )
    elif prior_shift_flagged:
        calibration_note = (
            "Model fitted on 50/50 undersampled train_balanced.csv; raw predicted "
            "probabilities are shifted toward 0.50 relative to natural prevalence "
            "and are NOT calibrated (confidenceCalibrated=false)."
        )
    elif class_weight_prior_shift:
        calibration_note = (
            "Model fitted with positive class weighting without natural-prior OOF calibration; "
            "predicted probabilities are shifted upward relative to natural prevalence "
            "(confidenceCalibrated=false)."
        )
    else:
        calibration_note = (
            "Raw logistic/classifier scores are uncalibrated unless verified by "
            "dedicated post-hoc calibration (confidenceCalibrated=false)."
        )

    slices: dict[str, dict[str, dict[str, Any]]] = {}
    for col in ("language", "adjudicated_by", "stratum", "verification"):
        if col in slice_meta.columns:
            slices[col] = _slice_table(
                y_t, y_p, y_s, _sanitize_slice_values(col, slice_meta[col].tolist())
            )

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
        "threshold": round(float(threshold), 6),
        "threshold_policy": threshold_policy,
        "calibration": {
            "calibration_method": calibration_method,
            "confidence_calibrated": bool(confidence_calibrated),
            "prior_shift_flagged": prior_shift_flagged,
            "class_weight_prior_shift": bool(class_weight_prior_shift),
            "brier_score": overall["brier_score"],
            "ece_10_bin": cal_diag["ece_10_bin"],
            "reliability_bins": cal_diag["reliability_bins"],
            "note": calibration_note,
        },
        "overall": overall,
        "post_clustered_bootstrap_ci": bootstrap_ci,
        "threshold_sweep": threshold_sweep,
        "error_analysis": error_analysis,
        "slices": slices,
    }
