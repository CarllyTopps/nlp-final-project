"""Placeholder-safe TF-IDF feature extraction with strict training-only fitting."""

from __future__ import annotations

import re
from collections.abc import Sequence

import numpy as np
import pandas as pd
from scipy.sparse import spmatrix
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion

from .normalize import PLACEHOLDER_RE
from .schema import ALLOWED_TEXT_COL, extract_modeling_inputs, validate_feature_columns

# Preserves <URL>, <USER>, <EMAIL>, <PHONE>, <NUM>, <NAME> as atomic tokens
# alongside standard Unicode word tokens (>=2 chars, preserving Filipino 'na', 'po', 'ng', 'sa').
PLACEHOLDER_TOKEN_PATTERN: str = r"(?u)<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>|\b\w\w+\b"
_SPLIT_PLACEHOLDER_RE = re.compile(r"(<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>)")


def placeholder_safe_preprocessor(text: str) -> str:
    """Lowercase non-placeholder text while keeping redaction placeholders uppercase/atomic.

    This ensures `<NAME>` never collides with literal `"name"`, `<URL>` never
    collides with literal `"url"`, and `<NUM>` never collides with `"num"`.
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


def build_tfidf_vectorizer(
    *,
    ngram_range: tuple[int, int] = (1, 2),
    min_df: int | float = 2,
    max_df: int | float = 0.95,
    max_features: int | None = None,
    sublinear_tf: bool = True,
    preserve_placeholders: bool = True,
    char_ngram_range: tuple[int, int] | None = None,
) -> TfidfVectorizer | FeatureUnion:
    """Build a picklable, placeholder-safe TF-IDF vectorizer (or word+char FeatureUnion)."""
    if preserve_placeholders:
        word_vec = TfidfVectorizer(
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
    else:
        word_vec = TfidfVectorizer(
            analyzer="word",
            ngram_range=ngram_range,
            min_df=min_df,
            max_df=max_df,
            max_features=max_features,
            sublinear_tf=sublinear_tf,
            lowercase=True,
            dtype=np.float64,
        )

    if char_ngram_range is None:
        return word_vec

    char_vec = TfidfVectorizer(
        analyzer="char_wb",
        ngram_range=char_ngram_range,
        min_df=min_df,
        max_df=max_df,
        max_features=max_features,
        sublinear_tf=sublinear_tf,
        lowercase=False if preserve_placeholders else True,
        preprocessor=placeholder_safe_preprocessor if preserve_placeholders else None,
        dtype=np.float64,
    )
    return FeatureUnion([("word_tfidf", word_vec), ("char_tfidf", char_vec)])


class GuardedTextVectorizer:
    """Thin wrapper enforcing feature-column allowlist when transforming DataFrames."""

    def __init__(
        self,
        *,
        ngram_range: tuple[int, int] = (1, 2),
        min_df: int | float = 2,
        max_df: int | float = 0.95,
        max_features: int | None = None,
        sublinear_tf: bool = True,
        preserve_placeholders: bool = True,
        char_ngram_range: tuple[int, int] | None = None,
    ) -> None:
        self.vectorizer = build_tfidf_vectorizer(
            ngram_range=ngram_range,
            min_df=min_df,
            max_df=max_df,
            max_features=max_features,
            sublinear_tf=sublinear_tf,
            preserve_placeholders=preserve_placeholders,
            char_ngram_range=char_ngram_range,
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
