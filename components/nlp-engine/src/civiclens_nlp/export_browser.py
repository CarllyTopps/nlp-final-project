"""Export a verified frozen linear/calibrated checkpoint to a browser-ready JSON artifact."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion

from .artifacts import ArtifactLocationError, is_inside_git_repo, load_checkpoint
from .features import PLACEHOLDER_TOKEN_PATTERN, placeholder_safe_preprocessor
from .schema import NEG_LABEL, POS_LABEL

_EXPECTED_CLASSES: list[int] = [NEG_LABEL, POS_LABEL]
_REQUIRED_SECTIONS: frozenset[str] = frozenset({"word_tfidf", "char_tfidf"})


def _validate_binary_classes(estimator: Any, *, label: str) -> None:
    classes_raw = getattr(estimator, "classes_", None)
    if classes_raw is None:
        raise ValueError(f"{label} is missing fitted classes_.")
    classes = np.asarray(classes_raw, dtype=np.int64).tolist()
    if classes != _EXPECTED_CLASSES:
        raise ValueError(
            f"Browser export requires binary classes {_EXPECTED_CLASSES} for {label}; "
            f"got {classes!r}."
        )


def export_checkpoint_for_browser(
    checkpoint_dir: str | Path,
    output_path: str | Path,
    *,
    expected_sha256: str | None = None,
    precision: int = 7,
    allow_inside_repo: bool = False,
) -> dict[str, Any]:
    """Export a verified frozen Word+char_wb LinearSVC/LogReg + sigmoid checkpoint for JS inference.

    Only learned vocabulary terms, IDF values, linear coefficients, intercept,
    Platt sigmoid parameters, and frozen threshold metadata are exported.
    Zero training rows, raw comments, or private annotations are included.
    """
    if isinstance(precision, bool) or not isinstance(precision, int) or precision < 0:
        raise ValueError(f"precision must be a non-negative integer; got {precision!r}.")

    ckpt = load_checkpoint(
        checkpoint_dir,
        verify_sha256=True,
        expected_sha256=expected_sha256,
    )
    out = Path(output_path)
    if not allow_inside_repo and is_inside_git_repo(out):
        raise ArtifactLocationError(
            f"Refusing to write browser model artifact inside a Git repository: {out}. "
            "Export browser artifacts to approved external storage outside Git."
        )

    pipe = ckpt.pipeline
    base_pipe = getattr(pipe, "base_pipeline", pipe)
    calibrator = getattr(pipe, "calibrator", None)
    if calibrator is None or getattr(calibrator, "method", None) != "sigmoid":
        raise ValueError("Browser export requires a Platt sigmoid-calibrated checkpoint.")
    if getattr(calibrator, "_constant_prob", None) is not None:
        raise ValueError("Browser export cannot serialize a constant-probability calibrator.")
    cal_est = getattr(calibrator, "_estimator", None)
    if cal_est is None or not hasattr(cal_est, "coef_") or not hasattr(cal_est, "intercept_"):
        raise ValueError("Browser export requires a fitted Platt sigmoid LogisticRegression calibrator.")
    _validate_binary_classes(cal_est, label="calibrator")

    named_steps = getattr(base_pipe, "named_steps", None)
    if not isinstance(named_steps, dict) or "tfidf" not in named_steps or "clf" not in named_steps:
        raise ValueError("Browser export requires a pipeline with 'tfidf' and 'clf' steps.")

    union = named_steps["tfidf"]
    clf = named_steps["clf"]
    if not isinstance(union, FeatureUnion):
        raise ValueError("Browser export requires a word_tfidf + char_tfidf FeatureUnion.")
    if not hasattr(clf, "coef_") or not hasattr(clf, "intercept_"):
        raise ValueError("Browser export requires a linear classifier exposing coef_ and intercept_.")
    _validate_binary_classes(clf, label="base classifier")

    coef_arr = np.asarray(clf.coef_, dtype=np.float64)
    intercept_arr = np.asarray(clf.intercept_, dtype=np.float64).ravel()
    if coef_arr.ndim != 2 or coef_arr.shape[0] != 1 or intercept_arr.shape != (1,):
        raise ValueError(
            f"Browser export requires binary linear weights; got coef shape {coef_arr.shape}, "
            f"intercept shape {intercept_arr.shape}."
        )
    coef = coef_arr[0]
    intercept = float(intercept_arr[0])

    cal_coef_arr = np.asarray(cal_est.coef_, dtype=np.float64)
    cal_intercept_arr = np.asarray(cal_est.intercept_, dtype=np.float64).ravel()
    if cal_coef_arr.shape != (1, 1) or cal_intercept_arr.shape != (1,):
        raise ValueError(
            f"Browser export requires scalar Platt sigmoid parameters; got coef shape "
            f"{cal_coef_arr.shape}, intercept shape {cal_intercept_arr.shape}."
        )
    cal_a = float(cal_coef_arr[0, 0])
    cal_b = float(cal_intercept_arr[0])

    transformer_names = [name for name, _ in union.transformer_list]
    if len(transformer_names) != len(_REQUIRED_SECTIONS) or set(transformer_names) != _REQUIRED_SECTIONS:
        raise ValueError(
            f"Browser export requires FeatureUnion transformers {sorted(_REQUIRED_SECTIONS)}; "
            f"got {transformer_names!r}."
        )

    sections: dict[str, dict[str, Any]] = {}
    offset = 0
    weights_map = union.transformer_weights or {}
    for name, vec in union.transformer_list:
        if not isinstance(vec, TfidfVectorizer):
            raise ValueError(f"Expected TfidfVectorizer for {name!r}, got {type(vec).__name__}.")
        if vec.norm != "l2" or not vec.use_idf:
            raise ValueError(
                f"Browser export requires L2-normalized IDF vectors for {name!r}; "
                f"got norm={vec.norm!r}, use_idf={vec.use_idf!r}."
            )
        if vec.lowercase or vec.preprocessor is not placeholder_safe_preprocessor:
            raise ValueError(
                f"Browser export requires placeholder-safe preprocessing for {name!r}."
            )
        ngram_min, ngram_max = int(vec.ngram_range[0]), int(vec.ngram_range[1])
        if name == "word_tfidf":
            if vec.analyzer != "word":
                raise ValueError(f"Expected analyzer='word' for word_tfidf, got {vec.analyzer!r}.")
            if (ngram_min, ngram_max) not in ((1, 1), (1, 2)):
                raise ValueError(
                    f"Browser word_tfidf supports ngram_range (1, 1) or (1, 2); "
                    f"got {(ngram_min, ngram_max)!r}."
                )
            if vec.token_pattern != PLACEHOLDER_TOKEN_PATTERN:
                raise ValueError(
                    "Browser word_tfidf requires the placeholder-safe token pattern."
                )
        elif name == "char_tfidf":
            if vec.analyzer != "char_wb":
                raise ValueError(
                    f"Expected analyzer='char_wb' for char_tfidf, got {vec.analyzer!r}."
                )
            if ngram_min < 1 or ngram_min > 3 or ngram_min > ngram_max:
                raise ValueError(
                    f"Browser char_tfidf requires 1 <= min_n <= 3 and min_n <= max_n; "
                    f"got {(ngram_min, ngram_max)!r}."
                )

        vocab = getattr(vec, "vocabulary_", None)
        idf_raw = getattr(vec, "idf_", None)
        if not isinstance(vocab, dict) or idf_raw is None:
            raise ValueError(f"Vectorizer {name!r} is not fitted.")
        n_feats = len(vocab)
        sub_coef = coef[offset : offset + n_feats]
        idf = np.asarray(idf_raw, dtype=np.float64)
        if len(idf) != n_feats or len(sub_coef) != n_feats:
            raise ValueError(
                f"Feature dimension mismatch in {name!r}: vocab={n_feats}, "
                f"idf={len(idf)}, coef_slice={len(sub_coef)}."
            )
        ordered = sorted(vocab.items(), key=lambda kv: kv[1])
        if [idx for _, idx in ordered] != list(range(n_feats)):
            raise ValueError(f"Vectorizer {name!r} has non-contiguous vocabulary indices.")
        terms = [term for term, _ in ordered]
        idf_list = [round(float(idf[i]), precision) for _, i in ordered]
        coef_list = [round(float(sub_coef[i]), precision) for _, i in ordered]
        weight = float(weights_map.get(name, 1.0))
        if not math.isfinite(weight):
            raise ValueError(f"Non-finite transformer weight for {name!r}: {weight!r}.")
        sections[name] = {
            "analyzer": str(vec.analyzer),
            "ngramRange": [ngram_min, ngram_max],
            "sublinearTf": bool(vec.sublinear_tf),
            "weight": weight,
            "terms": terms,
            "idf": idf_list,
            "coef": coef_list,
        }
        offset += n_feats

    if offset != len(coef):
        raise ValueError(
            f"Classifier coefficient count ({len(coef)}) does not match FeatureUnion "
            f"feature count ({offset})."
        )

    model_id = ckpt.metadata.get("config", {}).get("experiment_id")
    if not isinstance(model_id, str) or not model_id.strip():
        raise ValueError("Checkpoint metadata is missing a valid config.experiment_id.")
    model_sha256 = ckpt.metadata.get("artifact", {}).get("sha256")
    if not isinstance(model_sha256, str) or not model_sha256.strip():
        raise ValueError("Checkpoint metadata is missing a verified artifact.sha256.")
    threshold = float(ckpt.decision_threshold)
    if not math.isfinite(threshold) or not (0.0 <= threshold <= 1.0):
        raise ValueError(f"Checkpoint decision_threshold must be within [0, 1]; got {threshold!r}.")

    payload: dict[str, Any] = {
        "schemaVersion": 1,
        "modelId": model_id,
        "providerVersion": ckpt.provider_version,
        "normalizationVersion": ckpt.normalization_version,
        "modelSha256": model_sha256,
        "decisionThreshold": threshold,
        "confidenceCalibrated": bool(ckpt.confidence_calibrated),
        "intercept": round(intercept, precision),
        "calibrator": {
            "method": "sigmoid",
            "a": round(cal_a, precision),
            "b": round(cal_b, precision),
        },
        "word": sections["word_tfidf"],
        "charWb": sections["char_tfidf"],
    }

    rendered = json.dumps(
        payload,
        ensure_ascii=False,
        separators=(",", ":"),
        allow_nan=False,
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(rendered, encoding="utf-8")
    return {
        "output_path": str(out),
        "size_bytes": out.stat().st_size,
        "model_id": payload["modelId"],
        "model_sha256": payload["modelSha256"],
        "word_terms": len(sections["word_tfidf"]["terms"]),
        "char_terms": len(sections["char_tfidf"]["terms"]),
    }
