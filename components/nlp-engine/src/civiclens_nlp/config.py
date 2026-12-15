"""Frozen deterministic configuration objects for reproducible NLP experiments."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

from .schema import ALLOWED_TEXT_COL, POS_LABEL

TrainView = Literal["train_balanced", "train_natural"]
ModelType = Literal["majority", "logreg"]


@dataclass(frozen=True)
class VectorizerConfig:
    """Configuration for placeholder-safe TF-IDF feature extraction."""

    ngram_range: tuple[int, int] = (1, 2)
    min_df: int | float = 2
    max_df: int | float = 0.95
    max_features: int | None = None
    sublinear_tf: bool = True
    preserve_placeholders: bool = True
    char_ngram_range: tuple[int, int] | None = None

    def __post_init__(self) -> None:
        if len(self.ngram_range) != 2 or self.ngram_range[0] < 1 or self.ngram_range[1] < self.ngram_range[0]:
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


@dataclass(frozen=True)
class ModelConfig:
    """Configuration for baseline classifiers."""

    model_type: ModelType = "logreg"
    c_value: float = 1.0
    class_weight: str | None = None
    solver: str = "lbfgs"
    max_iter: int = 1000

    def __post_init__(self) -> None:
        if self.model_type not in ("majority", "logreg"):
            raise ValueError(f"Unsupported model_type: {self.model_type!r}")
        if self.c_value <= 0:
            raise ValueError(f"c_value must be > 0, got {self.c_value}")
        if self.class_weight not in (None, "balanced"):
            raise ValueError(f"class_weight must be None or 'balanced', got {self.class_weight!r}")
        if self.max_iter < 1:
            raise ValueError(f"max_iter must be >= 1, got {self.max_iter}")


@dataclass(frozen=True)
class ExperimentConfig:
    """Complete deterministic experiment specification (dev-only by default)."""

    experiment_id: str = "EXP-01"
    train_view: TrainView = "train_balanced"
    text_column: str = ALLOWED_TEXT_COL
    pos_label: int = POS_LABEL
    random_seed: int = 42
    threshold: float = 0.5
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
        if self.bootstrap_resamples < 0:
            raise ValueError(f"bootstrap_resamples must be >= 0, got {self.bootstrap_resamples}")
        if self.cv_folds < 0 or self.cv_folds == 1:
            raise ValueError(f"cv_folds must be 0 (disabled) or >= 2, got {self.cv_folds}")

    def to_dict(self) -> dict[str, Any]:
        raw = asdict(self)
        raw["vectorizer"]["ngram_range"] = list(self.vectorizer.ngram_range)
        if self.vectorizer.char_ngram_range is not None:
            raw["vectorizer"]["char_ngram_range"] = list(self.vectorizer.char_ngram_range)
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
        return cls(
            experiment_id=str(data.get("experiment_id", "EXP-01")),
            train_view=data.get("train_view", "train_balanced"),
            text_column=str(data.get("text_column", ALLOWED_TEXT_COL)),
            pos_label=int(data.get("pos_label", POS_LABEL)),
            random_seed=int(data.get("random_seed", 42)),
            threshold=float(data.get("threshold", 0.5)),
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
