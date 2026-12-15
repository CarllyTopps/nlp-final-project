"""Placeholder-safe TF-IDF feature extraction with strict training-only fitting."""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Literal

import numpy as np
import pandas as pd
from scipy.sparse import spmatrix
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion

from .normalize import PLACEHOLDER_RE
from .schema import ALLOWED_TEXT_COL, extract_modeling_inputs, validate_feature_columns

FeatureMode = Literal["word", "char_wb", "word_and_char"]

# Preserves <URL>, <USER>, <EMAIL>, <PHONE>, <NUM>, <NAME> as atomic tokens
# alongside standard Unicode word tokens (>=2 chars, preserving Filipino 'na', 'po', 'ng', 'sa').
PLACEHOLDER_TOKEN_PATTERN: str = r"(?u)<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>|\b\w\w+\b"
_SPLIT_PLACEHOLDER_RE = re.compile(r"(<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>)")


def placeholder_safe_preprocessor(text: str) -> str:
    """Lowercase non-placeholder text while keeping redaction placeholders uppercase/atomic.

    This ensures `<NAME>` never collides with literal `"name"`, `<URL>` never
    collides with literal `"url"`, and `<NUM>` never collides with `"num"`.
    In `char_wb` mode, keeping placeholders uppercase likewise separates
    placeholder char n-grams (`<UR`, `URL`, `RL>`) from lowercase plain-word
    char n-grams (` ur`, `url`, `rl `).
    """
    if not text:
        return ""
    parts = _SPLIT_PLACEHOLDER_RE.split(text)
    out: list[str] = []
    for part in parts:
        if not part:
            continue
        if PLACEHOLDER_RE.fullmatch(part):
            out.append(part)
        else:
            out.append(part.lower())
    return "".join(out)


def _resolve_feature_mode(
    feature_mode: FeatureMode | None,
    char_ngram_range: tuple[int, int] | None,
) -> tuple[FeatureMode, tuple[int, int] | None]:
    if feature_mode is None:
        return ("word_and_char", char_ngram_range) if char_ngram_range is not None else ("word", None)
    if feature_mode == "word":
        # Backward compatibility: passing `char_ngram_range=(3, 4)` without setting
        # `feature_mode` still constructs the combined `word_and_char` union.
        if char_ngram_range is not None:
            return ("word_and_char", char_ngram_range)
        return ("word", None)
    if feature_mode == "char_wb":
        return ("char_wb", char_ngram_range if char_ngram_range is not None else (3, 5))
    if feature_mode == "word_and_char":
        return ("word_and_char", char_ngram_range if char_ngram_range is not None else (3, 5))
    raise ValueError(f"Unsupported feature_mode: {feature_mode!r}")


def build_tfidf_vectorizer(
    *,
    feature_mode: FeatureMode = "word",
    ngram_range: tuple[int, int] = (1, 2),
    min_df: int | float = 2,
    max_df: int | float = 0.95,
    max_features: int | None = None,
    sublinear_tf: bool = True,
    preserve_placeholders: bool = True,
    char_ngram_range: tuple[int, int] | None = None,
    char_min_df: int | float | None = None,
    char_max_df: int | float | None = None,
    char_max_features: int | None = None,
    word_weight: float = 1.0,
    char_weight: float = 1.0,
) -> TfidfVectorizer | FeatureUnion:
    """Build a picklable, placeholder-safe TF-IDF extractor (`word`, `char_wb`, or `word_and_char`)."""
    resolved_mode, resolved_char_range = _resolve_feature_mode(feature_mode, char_ngram_range)

    def _make_word_vec() -> TfidfVectorizer:
        if preserve_placeholders:
            return TfidfVectorizer(
                analyzer="word",
                ngram_range=ngram_range,
                min_df=min_df,
                max_df=max_df,
                max_features=max_features,
                sublinear_tf=sublinear_tf,
                lowercase=False,
                preprocessor=placeholder_safe_preprocessor,
                token_pattern=PLACEHOLDER_TOKEN_PATTERN,
                dtype=np.float64,
            )
        return TfidfVectorizer(
            analyzer="word",
            ngram_range=ngram_range,
            min_df=min_df,
            max_df=max_df,
            max_features=max_features,
            sublinear_tf=sublinear_tf,
            lowercase=True,
            dtype=np.float64,
        )

    def _make_char_vec() -> TfidfVectorizer:
        assert resolved_char_range is not None
        return TfidfVectorizer(
            analyzer="char_wb",
            ngram_range=resolved_char_range,
            min_df=min_df if char_min_df is None else char_min_df,
            max_df=max_df if char_max_df is None else char_max_df,
            max_features=max_features if char_max_features is None else char_max_features,
            sublinear_tf=sublinear_tf,
            lowercase=not preserve_placeholders,
            preprocessor=placeholder_safe_preprocessor if preserve_placeholders else None,
            dtype=np.float64,
        )

    if resolved_mode == "word":
        return _make_word_vec()
    if resolved_mode == "char_wb":
        return _make_char_vec()

    return FeatureUnion(
        [("word_tfidf", _make_word_vec()), ("char_tfidf", _make_char_vec())],
        transformer_weights={"word_tfidf": float(word_weight), "char_tfidf": float(char_weight)},
    )


class GuardedTextVectorizer:
    """Thin wrapper enforcing feature-column allowlist when transforming DataFrames."""

    def __init__(
        self,
        *,
        feature_mode: FeatureMode = "word",
        ngram_range: tuple[int, int] = (1, 2),
        min_df: int | float = 2,
        max_df: int | float = 0.95,
        max_features: int | None = None,
        sublinear_tf: bool = True,
        preserve_placeholders: bool = True,
        char_ngram_range: tuple[int, int] | None = None,
        char_min_df: int | float | None = None,
        char_max_df: int | float | None = None,
        char_max_features: int | None = None,
        word_weight: float = 1.0,
        char_weight: float = 1.0,
    ) -> None:
        self.vectorizer = build_tfidf_vectorizer(
            feature_mode=feature_mode,
            ngram_range=ngram_range,
            min_df=min_df,
            max_df=max_df,
            max_features=max_features,
            sublinear_tf=sublinear_tf,
            preserve_placeholders=preserve_placeholders,
            char_ngram_range=char_ngram_range,
            char_min_df=char_min_df,
            char_max_df=char_max_df,
            char_max_features=char_max_features,
            word_weight=word_weight,
            char_weight=char_weight,
        )

    def fit_dataframe(
        self,
        df: pd.DataFrame,
        *,
        feature_cols: Sequence[str] = (ALLOWED_TEXT_COL,),
    ) -> spmatrix:
        """Fit strictly on `comment_text_norm` after rejecting any forbidden columns."""
        validate_feature_columns(feature_cols)
        texts, _ = extract_modeling_inputs(df, feature_cols=feature_cols, dataset_name="train")
        return self.vectorizer.fit_transform(texts)

    def transform_dataframe(
        self,
        df: pd.DataFrame,
        *,
        feature_cols: Sequence[str] = (ALLOWED_TEXT_COL,),
    ) -> spmatrix:
        """Transform `comment_text_norm` only, using the frozen training vocabulary/IDF."""
        validate_feature_columns(feature_cols)
        texts, _ = extract_modeling_inputs(df, feature_cols=feature_cols, dataset_name="eval")
        return self.vectorizer.transform(texts)

    def vocabulary(self) -> dict[str, int]:
        if isinstance(self.vectorizer, TfidfVectorizer):
            return dict(self.vectorizer.vocabulary_)
        names = list(self.vectorizer.get_feature_names_out())
        return {name: idx for idx, name in enumerate(names)}
