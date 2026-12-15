"""Frozen deterministic configuration objects for reproducible NLP experiments."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

from .features import FeatureMode
from .schema import ALLOWED_TEXT_COL, POS_LABEL

TrainView = Literal["train_balanced", "train_natural"]
ModelType = Literal[
    "majority",
    "logreg",
    "linear_svm",
    "sgd_log",
    "sgd_huber",
    "complement_nb",
    "calibrated_ensemble",
]
CalibrationMethod = Literal["sigmoid", "isotonic"]
ThresholdPolicy = Literal["fixed", "oof_f1", "oof_precision_floor"]

VALID_MODEL_TYPES: frozenset[str] = frozenset(
    {
        "majority",
        "logreg",
        "linear_svm",
        "sgd_log",
        "sgd_huber",
        "complement_nb",
        "calibrated_ensemble",
    }
)
VALID_ENSEMBLE_MEMBERS: frozenset[str] = frozenset(
    {"logreg", "linear_svm", "sgd_log", "sgd_huber", "complement_nb"}
)
VALID_FEATURE_MODES: frozenset[str] = frozenset({"word", "char_wb", "word_and_char"})
VALID_CALIBRATION_METHODS: frozenset[str] = frozenset({"sigmoid", "isotonic"})
VALID_THRESHOLD_POLICIES: frozenset[str] = frozenset({"fixed", "oof_f1", "oof_precision_floor"})


@dataclass(frozen=True)
class VectorizerConfig:
    """Configuration for placeholder-safe TF-IDF feature extraction."""

    feature_mode: FeatureMode = "word"
    ngram_range: tuple[int, int] = (1, 2)
    min_df: int | float = 2
    max_df: int | float = 0.95
    max_features: int | None = None
    sublinear_tf: bool = True
    preserve_placeholders: bool = True
    char_ngram_range: tuple[int, int] | None = None
    char_min_df: int | float | None = None
    char_max_df: int | float | None = None
    char_max_features: int | None = None
    word_weight: float = 1.0
    char_weight: float = 1.0

    def __post_init__(self) -> None:
        if self.feature_mode not in VALID_FEATURE_MODES:
            raise ValueError(f"Unsupported feature_mode: {self.feature_mode!r}")
        if (
            len(self.ngram_range) != 2
            or self.ngram_range[0] < 1
            or self.ngram_range[1] < self.ngram_range[0]
        ):
            raise ValueError(f"Invalid ngram_range: {self.ngram_range}")
        if self.char_ngram_range is not None:
            if (
                len(self.char_ngram_range) != 2
                or self.char_ngram_range[0] < 1
                or self.char_ngram_range[1] < self.char_ngram_range[0]
            ):
                raise ValueError(f"Invalid char_ngram_range: {self.char_ngram_range}")
        if self.max_features is not None and self.max_features < 1:
            raise ValueError(f"max_features must be >= 1 or None, got {self.max_features}")
        if self.char_max_features is not None and self.char_max_features < 1:
            raise ValueError(
                f"char_max_features must be >= 1 or None, got {self.char_max_features}"
            )
        if self.word_weight <= 0 or self.char_weight <= 0:
            raise ValueError(
                f"word_weight and char_weight must be > 0, got ({self.word_weight}, {self.char_weight})"
            )


@dataclass(frozen=True)
class ModelConfig:
    """Configuration for classical baseline and optimized estimators."""

    model_type: ModelType = "logreg"
    c_value: float = 1.0
    class_weight: str | None = None
    pos_weight: float | None = None
    solver: str = "lbfgs"
    max_iter: int = 1000
    penalty: Literal["l2", "elasticnet"] = "l2"
    alpha: float = 1e-4
    l1_ratio: float = 0.15
    nb_alpha: float = 0.5
    calibration_method: CalibrationMethod | None = None
    ensemble_members: tuple[str, ...] = ("logreg", "linear_svm", "complement_nb")
    ensemble_weights: tuple[float, ...] | None = None

    def __post_init__(self) -> None:
        if self.model_type not in VALID_MODEL_TYPES:
            raise ValueError(f"Unsupported model_type: {self.model_type!r}")
        if self.c_value <= 0:
            raise ValueError(f"c_value must be > 0, got {self.c_value}")
        if self.class_weight not in (None, "balanced"):
            raise ValueError(f"class_weight must be None or 'balanced', got {self.class_weight!r}")
        if self.pos_weight is not None:
            if self.pos_weight <= 0:
                raise ValueError(f"pos_weight must be > 0, got {self.pos_weight}")
            if self.class_weight is not None:
                raise ValueError(
                    "Specify either class_weight='balanced' OR pos_weight, not both."
                )
        if self.max_iter < 1:
            raise ValueError(f"max_iter must be >= 1, got {self.max_iter}")
        if self.penalty not in ("l2", "elasticnet"):
            raise ValueError(f"penalty must be 'l2' or 'elasticnet', got {self.penalty!r}")
        if self.alpha <= 0:
            raise ValueError(f"alpha must be > 0, got {self.alpha}")
        if not (0.0 <= self.l1_ratio <= 1.0):
            raise ValueError(f"l1_ratio must lie in [0, 1], got {self.l1_ratio}")
        if self.nb_alpha <= 0:
            raise ValueError(f"nb_alpha must be > 0, got {self.nb_alpha}")
        if self.calibration_method is not None and self.calibration_method not in VALID_CALIBRATION_METHODS:
            raise ValueError(
                f"calibration_method must be None, 'sigmoid', or 'isotonic', got {self.calibration_method!r}"
            )
        if self.model_type == "calibrated_ensemble":
            if len(self.ensemble_members) < 2:
                raise ValueError("calibrated_ensemble requires at least 2 ensemble_members.")
            bad = [m for m in self.ensemble_members if m not in VALID_ENSEMBLE_MEMBERS]
            if bad:
                raise ValueError(f"Unsupported ensemble_members: {bad}")
            if self.ensemble_weights is not None:
                if len(self.ensemble_weights) != len(self.ensemble_members):
                    raise ValueError("ensemble_weights length must match ensemble_members.")
                if any(w <= 0 for w in self.ensemble_weights):
                    raise ValueError("All ensemble_weights must be > 0.")

    def effective_class_weight(self) -> str | dict[int, float] | None:
        if self.pos_weight is not None:
            return {0: 1.0, 1: float(self.pos_weight)}
        return self.class_weight

    def effective_calibration_method(self) -> CalibrationMethod | None:
        """Return active OOF calibration method (`linear_svm` and `calibrated_ensemble` default to sigmoid)."""
        if self.calibration_method is not None:
            return self.calibration_method
        if self.model_type in ("linear_svm", "calibrated_ensemble"):
            return "sigmoid"
        return None


@dataclass(frozen=True)
class ExperimentConfig:
    """Complete deterministic experiment specification (dev-only by default)."""

    experiment_id: str = "EXP-01"
    train_view: TrainView = "train_balanced"
    text_column: str = ALLOWED_TEXT_COL
    pos_label: int = POS_LABEL
    random_seed: int = 42
    threshold: float = 0.5
    threshold_policy: ThresholdPolicy = "fixed"
    precision_floor: float | None = None
    oof_folds: int = 5
    bootstrap_resamples: int = 500
    cv_folds: int = 0
    vectorizer: VectorizerConfig = field(default_factory=VectorizerConfig)
    model: ModelConfig = field(default_factory=ModelConfig)
    expected_archive_sha256: str | None = None
    exploratory_only: bool = True

    def __post_init__(self) -> None:
        if self.train_view not in ("train_balanced", "train_natural"):
            raise ValueError(f"Unsupported train_view: {self.train_view!r}")
        if self.text_column != ALLOWED_TEXT_COL:
            raise ValueError(
                f"text_column must be {ALLOWED_TEXT_COL!r}, got {self.text_column!r}"
            )
        if self.pos_label != POS_LABEL:
            raise ValueError(f"pos_label must be {POS_LABEL}, got {self.pos_label}")
        if not (0.0 < self.threshold < 1.0):
            raise ValueError(f"threshold must lie in (0, 1), got {self.threshold}")
        if self.threshold_policy not in VALID_THRESHOLD_POLICIES:
            raise ValueError(f"Unsupported threshold_policy: {self.threshold_policy!r}")
        if self.threshold_policy == "oof_precision_floor":
            if self.precision_floor is None or not (0.0 < self.precision_floor < 1.0):
                raise ValueError(
                    "precision_floor in (0, 1) is required when threshold_policy='oof_precision_floor'."
                )
        elif self.precision_floor is not None and not (0.0 < self.precision_floor < 1.0):
            raise ValueError(f"precision_floor must lie in (0, 1), got {self.precision_floor}")
        if self.oof_folds < 2:
            raise ValueError(f"oof_folds must be >= 2, got {self.oof_folds}")
        if self.bootstrap_resamples < 0:
            raise ValueError(f"bootstrap_resamples must be >= 0, got {self.bootstrap_resamples}")
        if self.cv_folds < 0 or self.cv_folds == 1:
            raise ValueError(f"cv_folds must be 0 (disabled) or >= 2, got {self.cv_folds}")

    def to_dict(self) -> dict[str, Any]:
        raw = asdict(self)
        raw["vectorizer"]["ngram_range"] = list(self.vectorizer.ngram_range)
        if self.vectorizer.char_ngram_range is not None:
            raw["vectorizer"]["char_ngram_range"] = list(self.vectorizer.char_ngram_range)
        raw["model"]["ensemble_members"] = list(self.model.ensemble_members)
        if self.model.ensemble_weights is not None:
            raw["model"]["ensemble_weights"] = list(self.model.ensemble_weights)
        return raw

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), indent=2, sort_keys=True)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> ExperimentConfig:
        vec_raw = dict(data.get("vectorizer", {}))
        if "ngram_range" in vec_raw:
            vec_raw["ngram_range"] = tuple(vec_raw["ngram_range"])
        if vec_raw.get("char_ngram_range") is not None:
            vec_raw["char_ngram_range"] = tuple(vec_raw["char_ngram_range"])
        model_raw = dict(data.get("model", {}))
        if model_raw.get("calibration_method") == "none":
            model_raw["calibration_method"] = None
        if "ensemble_members" in model_raw and model_raw["ensemble_members"] is not None:
            model_raw["ensemble_members"] = tuple(model_raw["ensemble_members"])
        if "ensemble_weights" in model_raw and model_raw["ensemble_weights"] is not None:
            model_raw["ensemble_weights"] = tuple(float(w) for w in model_raw["ensemble_weights"])
        return cls(
            experiment_id=str(data.get("experiment_id", "EXP-01")),
            train_view=data.get("train_view", "train_balanced"),
            text_column=str(data.get("text_column", ALLOWED_TEXT_COL)),
            pos_label=int(data.get("pos_label", POS_LABEL)),
            random_seed=int(data.get("random_seed", 42)),
            threshold=float(data.get("threshold", 0.5)),
            threshold_policy=data.get("threshold_policy", "fixed"),
            precision_floor=(
                float(data["precision_floor"]) if data.get("precision_floor") is not None else None
            ),
            oof_folds=int(data.get("oof_folds", 5)),
            bootstrap_resamples=int(data.get("bootstrap_resamples", 500)),
            cv_folds=int(data.get("cv_folds", 0)),
            vectorizer=VectorizerConfig(**vec_raw),
            model=ModelConfig(**model_raw),
            expected_archive_sha256=data.get("expected_archive_sha256"),
            exploratory_only=bool(data.get("exploratory_only", True)),
        )

    @classmethod
    def from_json_file(cls, path: str | Path) -> ExperimentConfig:
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))
