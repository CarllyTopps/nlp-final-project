"""Strict dataset schema, label encoding, and feature-boundary enforcement."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import Any

import numpy as np
import pandas as pd

CONTRACT_COLUMNS: tuple[str, ...] = (
    "comment_id",
    "platform",
    "source_page",
    "source_page_name",
    "agency_id",
    "agency",
    "agency_abbr",
    "post_id",
    "post_url",
    "post_date",
    "post_text",
    "comment_text",
    "comment_text_norm",
    "context_text_norm",
    "dedup_key",
    "n_tokens",
    "language",
    "label",
    "label_str",
    "annotator_id",
    "label_2",
    "agreement",
    "adjudicated_by",
    "adjudication_note",
    "guideline_version",
    "source_snapshot",
    "collected_at",
    "pii_redacted",
    "split",
    "verification",
    "annotation_rule",
    "annotation_evidence",
    "annotation_confidence",
    "stratum",
)

ALLOWED_TEXT_COL: str = "comment_text_norm"
ALLOWED_FEATURE_COLS: frozenset[str] = frozenset({ALLOWED_TEXT_COL})

# Exact 33 non-modeling columns from the 34-column contract that must NEVER
# enter feature extraction.
FORBIDDEN_FEATURE_COLS: frozenset[str] = frozenset(CONTRACT_COLUMNS) - ALLOWED_FEATURE_COLS
assert len(CONTRACT_COLUMNS) == 34
assert len(FORBIDDEN_FEATURE_COLS) == 33

ID_COL: str = "comment_id"
LABEL_COL: str = "label"
LABEL_STR_COL: str = "label_str"
RAW_TEXT_COL: str = "comment_text"
SPLIT_COL: str = "split"
GROUP_COLS: tuple[str, ...] = ("post_id", "post_url")

# Columns permitted ONLY for grouping and post-hoc evaluation slice reporting.
SLICE_META_COLS: tuple[str, ...] = (
    "comment_id",
    "post_id",
    "post_url",
    "source_page",
    "language",
    "adjudicated_by",
    "stratum",
    "verification",
    "split",
)

POS_LABEL: int = 1
NEG_LABEL: int = 0
LABEL_TO_STR: dict[int, str] = {POS_LABEL: "actionable", NEG_LABEL: "other"}
VALID_LABEL_STRINGS: frozenset[str] = frozenset({"0", "1"})
VALID_SPLITS: frozenset[str] = frozenset({"train", "dev", "test"})


class SchemaError(ValueError):
    """Raised when a dataset violates the required CivicLens schema contract."""


class FeatureLeakageError(ValueError):
    """Raised when a forbidden or non-allowlisted column is passed to modeling."""


def validate_contract_columns(
    columns: Sequence[str],
    *,
    require_exact_order: bool = True,
    dataset_name: str = "dataset",
) -> None:
    """Validate that `columns` matches the exact 34-column contract schema."""
    col_list = list(columns)
    if len(col_list) != len(set(col_list)):
        seen: set[str] = set()
        dups = sorted({c for c in col_list if c in seen or seen.add(c)})  # type: ignore[func-returns-value]
        raise SchemaError(f"{dataset_name}: duplicate columns found: {dups}")

    expected_set = set(CONTRACT_COLUMNS)
    actual_set = set(col_list)
    missing = sorted(expected_set - actual_set)
    extra = sorted(actual_set - expected_set)
    if missing or extra:
        raise SchemaError(
            f"{dataset_name}: schema mismatch (missing={missing}, extra={extra})"
        )
    if require_exact_order and tuple(col_list) != CONTRACT_COLUMNS:
        raise SchemaError(
            f"{dataset_name}: column order does not match the 34-column contract"
        )


def validate_feature_columns(columns: Iterable[str]) -> tuple[str, ...]:
    """Fail closed unless every requested feature column is explicitly allowlisted."""
    cols = tuple(columns)
    if not cols:
        raise FeatureLeakageError("At least one allowlisted feature column is required.")
    forbidden = sorted(c for c in cols if c in FORBIDDEN_FEATURE_COLS)
    if forbidden:
        raise FeatureLeakageError(
            f"Forbidden non-modeling columns requested as features: {forbidden}"
        )
    unknown = sorted(c for c in cols if c not in ALLOWED_FEATURE_COLS)
    if unknown:
        raise FeatureLeakageError(
            f"Non-allowlisted columns requested as features: {unknown}"
        )
    return cols


def parse_binary_labels(
    df: pd.DataFrame,
    *,
    dataset_name: str = "dataset",
    check_label_str: bool = True,
) -> np.ndarray:
    """Validate and parse binary labels (`1`=actionable, `0`=other)."""
    if LABEL_COL not in df.columns:
        raise SchemaError(f"{dataset_name}: missing required '{LABEL_COL}' column")

    parsed: list[int] = []
    invalid_count = 0
    for raw in df[LABEL_COL].tolist():
        if isinstance(raw, bool):
            invalid_count += 1
            continue
        if isinstance(raw, (int, np.integer)) and int(raw) in (NEG_LABEL, POS_LABEL):
            parsed.append(int(raw))
            continue
        if isinstance(raw, str) and raw.strip() in VALID_LABEL_STRINGS:
            parsed.append(int(raw.strip()))
            continue
        invalid_count += 1

    if invalid_count > 0:
        raise SchemaError(
            f"{dataset_name}: found {invalid_count} invalid values in '{LABEL_COL}' "
            "(expected strictly 0 or 1)"
        )

    y = np.asarray(parsed, dtype=np.int64)

    if check_label_str and LABEL_STR_COL in df.columns:
        mismatches = 0
        for lab, lstr in zip(parsed, df[LABEL_STR_COL].tolist()):
            expected = LABEL_TO_STR[lab]
            if not isinstance(lstr, str) or lstr.strip() != expected:
                mismatches += 1
        if mismatches > 0:
            raise SchemaError(
                f"{dataset_name}: {mismatches} rows have '{LABEL_STR_COL}' inconsistent "
                f"with '{LABEL_COL}' (expected 1->'actionable', 0->'other')"
            )

    return y


def validate_modeling_texts(
    df: pd.DataFrame,
    *,
    text_col: str = ALLOWED_TEXT_COL,
    dataset_name: str = "dataset",
) -> list[str]:
    """Validate and extract non-empty modeling texts from the allowlisted text field."""
    validate_feature_columns((text_col,))
    if text_col not in df.columns:
        raise SchemaError(f"{dataset_name}: missing required '{text_col}' column")

    texts: list[str] = []
    empty_count = 0
    for val in df[text_col].tolist():
        if not isinstance(val, str) or not val.strip():
            empty_count += 1
        else:
            texts.append(val)

    if empty_count > 0:
        raise SchemaError(
            f"{dataset_name}: found {empty_count} missing or blank values in '{text_col}'"
        )
    return texts


def extract_modeling_inputs(
    df: pd.DataFrame,
    *,
    feature_cols: Sequence[str] = (ALLOWED_TEXT_COL,),
    dataset_name: str = "dataset",
) -> tuple[list[str], np.ndarray]:
    """Extract `(texts, y)` after strictly enforcing the feature allowlist/blocklist.

    All 33 non-modeling columns are discarded before returning so downstream
    feature transformers never see metadata or annotation-provenance columns.
    """
    validated_cols = validate_feature_columns(feature_cols)
    if validated_cols != (ALLOWED_TEXT_COL,):
        raise FeatureLeakageError(
            f"Unsupported feature column set: {validated_cols}; only ({ALLOWED_TEXT_COL!r},) is permitted."
        )
    texts = validate_modeling_texts(df, text_col=ALLOWED_TEXT_COL, dataset_name=dataset_name)
    y = parse_binary_labels(df, dataset_name=dataset_name, check_label_str=True)
    return texts, y


def extract_slice_metadata(df: pd.DataFrame) -> pd.DataFrame:
    """Return a clean copy of grouping and slice-reporting metadata (never for features)."""
    present = [col for col in SLICE_META_COLS if col in df.columns]
    meta = df.loc[:, present].copy()
    if ALLOWED_TEXT_COL in df.columns:
        meta["n_tokens_computed"] = [
            len(str(t).split()) if isinstance(t, str) else 0
            for t in df[ALLOWED_TEXT_COL].tolist()
        ]
    return meta


def forbidden_columns_present(columns: Iterable[str]) -> list[str]:
    """Return sorted forbidden columns present in `columns` (for audits/tests)."""
    return sorted(c for c in columns if c in FORBIDDEN_FEATURE_COLS)


def assert_no_forbidden_keys(mapping: dict[str, Any]) -> None:
    """Reject any feature mapping containing a forbidden column key."""
    bad = forbidden_columns_present(mapping.keys())
    if bad:
        raise FeatureLeakageError(f"Forbidden feature keys supplied: {bad}")
