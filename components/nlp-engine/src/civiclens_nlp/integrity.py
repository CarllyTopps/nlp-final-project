"""Sanitized aggregate pre-fit integrity, leakage, and parity verification.

NEVER emits raw comment text, private IDs, or source URLs. All outputs are
aggregate counts, ratios, digests, and anonymized similarity scores.
"""

from __future__ import annotations

import random
from collections import Counter, defaultdict
from dataclasses import dataclass
from typing import Any

import pandas as pd

from .loader import DatasetBundle, load_training_bundle
from .normalize import (
    PLACEHOLDER_RE,
    alnum_without_placeholders,
    casefold_whitespace,
    normalize_and_scrub,
    whitespace_token_count,
)
from .schema import (
    ALLOWED_TEXT_COL,
    CONTRACT_COLUMNS,
    FORBIDDEN_FEATURE_COLS,
    ID_COL,
    LABEL_COL,
    LABEL_STR_COL,
    LABEL_TO_STR,
    RAW_TEXT_COL,
    SPLIT_COL,
    parse_binary_labels,
)

TRIGRAM_MIN_TOKENS: int = 8
TRIGRAM_JACCARD_THRESHOLD: float = 0.85


@dataclass(frozen=True)
class IntegrityReport:
    """Sanitized aggregate dataset integrity report (zero raw text or IDs)."""

    passed: bool
    hard_errors: tuple[str, ...]
    warnings: tuple[str, ...]
    provenance: dict[str, Any]
    partitions: dict[str, dict[str, Any]]
    balanced_reproducibility: dict[str, Any]
    exact_disjointness: dict[str, Any]
    post_url_straddling: dict[str, Any]
    recurring_captions: dict[str, Any]
    placeholder_stripped_duplicates: dict[str, Any]
    word_trigram_near_duplicates: dict[str, Any]
    normalization_parity: dict[str, Any]
    feature_boundary: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed,
            "hard_errors": list(self.hard_errors),
            "warnings": list(self.warnings),
            "provenance": self.provenance,
            "partitions": self.partitions,
            "balanced_reproducibility": self.balanced_reproducibility,
            "exact_disjointness": self.exact_disjointness,
            "post_url_straddling": self.post_url_straddling,
            "recurring_captions": self.recurring_captions,
            "placeholder_stripped_duplicates": self.placeholder_stripped_duplicates,
            "word_trigram_near_duplicates": self.word_trigram_near_duplicates,
            "normalization_parity": self.normalization_parity,
            "feature_boundary": self.feature_boundary,
        }


def _partition_summary(
    df: pd.DataFrame,
    *,
    expected_split: str,
    train_pages: set[str] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    errors: list[str] = []
    n = len(df)
    y = parse_binary_labels(df, dataset_name=expected_split, check_label_str=True)
    pos = int((y == 1).sum())
    neg = int((y == 0).sum())

    # Exact duplicate full rows
    dup_full_rows = int(df.duplicated().sum())
    if dup_full_rows > 0:
        errors.append(f"{expected_split}: {dup_full_rows} exact duplicate rows")

    # Unique comment_id
    dup_cids = n - int(df[ID_COL].nunique())
    if dup_cids > 0:
        errors.append(f"{expected_split}: {dup_cids} duplicate comment_id values")

    # Critical blanks
    critical_cols = (ID_COL, "post_id", RAW_TEXT_COL, ALLOWED_TEXT_COL, LABEL_COL, LABEL_STR_COL, SPLIT_COL)
    blank_critical: dict[str, int] = {}
    for col in critical_cols:
        cnt = sum(1 for v in df[col].tolist() if not isinstance(v, str) or not v.strip())
        if cnt:
            blank_critical[col] = cnt
            errors.append(f"{expected_split}: {cnt} blank values in critical column '{col}'")

    # Split value consistency
    bad_split = sum(1 for v in df[SPLIT_COL].tolist() if v.strip() != expected_split)
    if bad_split:
        errors.append(f"{expected_split}: {bad_split} rows have mismatched split value")

    # label_str consistency
    bad_lstr = sum(
        1
        for lab, lstr in zip(y.tolist(), df[LABEL_STR_COL].tolist())
        if lstr.strip() != LABEL_TO_STR[int(lab)]
    )
    if bad_lstr:
        errors.append(f"{expected_split}: {bad_lstr} label/label_str mismatches")

    # n_tokens consistency
    bad_ntok = sum(
        1
        for txt, ntok in zip(df[ALLOWED_TEXT_COL].tolist(), df["n_tokens"].tolist())
        if str(whitespace_token_count(txt)) != ntok.strip()
    )
    if bad_ntok:
        errors.append(f"{expected_split}: {bad_ntok} n_tokens mismatches")

    optional_blanks = {
        col: cnt
        for col in CONTRACT_COLUMNS
        if col not in critical_cols
        and (cnt := sum(1 for v in df[col].tolist() if not isinstance(v, str) or not v.strip())) > 0
    }

    post_counts = Counter(df["post_id"].tolist())
    top10_share = (
        round(sum(c for _, c in post_counts.most_common(10)) / n, 4) if n else 0.0
    )
    unseen_page_info: dict[str, Any] | None = None
    if train_pages is not None:
        pages_here = set(df["source_page"].tolist())
        unseen_pages = pages_here - train_pages
        unseen_rows = sum(1 for p in df["source_page"].tolist() if p in unseen_pages)
        unseen_page_info = {
            "unseen_source_pages": len(unseen_pages),
            "unseen_rows": unseen_rows,
            "unseen_row_share": round(unseen_rows / n, 4) if n else 0.0,
        }

    summary: dict[str, Any] = {
        "rows": n,
        "actionable": pos,
        "other": neg,
        "actionable_rate": round(pos / n, 6) if n else 0.0,
        "duplicate_full_rows": dup_full_rows,
        "duplicate_comment_ids": dup_cids,
        "distinct_posts": len(post_counts),
        "max_rows_per_post": post_counts.most_common(1)[0][1] if post_counts else 0,
        "top10_post_share": top10_share,
        "distinct_source_pages": int(df["source_page"].nunique()),
        "language_counts": dict(Counter(df["language"].tolist())),
        "adjudicated_by_counts": dict(Counter(df["adjudicated_by"].tolist())),
        "verification_counts": dict(Counter(df["verification"].tolist())),
        "stratum_counts": dict(Counter(df["stratum"].tolist())),
        "blank_critical_fields": blank_critical,
        "blank_optional_fields": optional_blanks,
    }
    if unseen_page_info is not None:
        summary["unseen_vs_train_natural"] = unseen_page_info

    return summary, errors


def _verify_balanced_reproducibility(
    train_natural: pd.DataFrame,
    train_balanced: pd.DataFrame,
    *,
    seed: int,
) -> tuple[dict[str, Any], list[str]]:
    errors: list[str] = []
    nat_records = train_natural.to_dict(orient="records")
    bal_records = train_balanced.to_dict(orient="records")

    nat_by_id = {r[ID_COL]: r for r in nat_records}
    bal_ids = [r[ID_COL] for r in bal_records]
    is_subset = set(bal_ids) <= set(nat_by_id)
    cell_mismatches = 0
    if is_subset:
        for rec in bal_records:
            src = nat_by_id[rec[ID_COL]]
            for col in CONTRACT_COLUMNS:
                if rec[col] != src[col]:
                    cell_mismatches += 1
    else:
        errors.append("train_balanced.csv contains comment_id values absent from train_natural.csv")

    if cell_mismatches > 0:
        errors.append(f"train_balanced.csv has {cell_mismatches} cell mismatches vs train_natural.csv")

    pos_sorted = sorted((r for r in nat_records if r[LABEL_COL] == "1"), key=lambda r: r[ID_COL])
    neg_sorted = sorted((r for r in nat_records if r[LABEL_COL] == "0"), key=lambda r: r[ID_COL])
    rng = random.Random(seed)
    sampled_neg = rng.sample(neg_sorted, min(len(pos_sorted), len(neg_sorted)))
    expected_bal = sorted(pos_sorted + sampled_neg, key=lambda r: (r["post_id"], r[ID_COL]))
    expected_ids = [r[ID_COL] for r in expected_bal]

    id_set_match = set(bal_ids) == set(expected_ids)
    row_order_match = bal_ids == expected_ids
    if not id_set_match:
        errors.append(f"train_balanced.csv ID set does not reproduce seed={seed} sampling")

    result = {
        "seed": seed,
        "is_subset_of_train_natural": is_subset,
        "cell_mismatches_vs_train_natural": cell_mismatches,
        "seed_id_set_exact_match": id_set_match,
        "seed_row_order_exact_match": row_order_match,
        "negatives_dropped": len(neg_sorted) - len(sampled_neg),
        "posts_kept": int(train_balanced["post_id"].nunique()),
        "posts_in_natural_train": int(train_natural["post_id"].nunique()),
    }
    return result, errors


def _word_trigram_near_duplicates(
    natural_splits: dict[str, pd.DataFrame],
    *,
    min_tokens: int = TRIGRAM_MIN_TOKENS,
    threshold: float = TRIGRAM_JACCARD_THRESHOLD,
) -> dict[str, Any]:
    """Word-trigram Jaccard screen (case-fold, whitespace split, >=8 tokens, J>=0.85)."""
    eligible: list[tuple[str, frozenset[tuple[str, str, str]]]] = []
    inv_index: dict[tuple[str, str, str], list[int]] = defaultdict(list)

    for split_name, df in natural_splits.items():
        for txt in df[ALLOWED_TEXT_COL].tolist():
            tokens = txt.casefold().split()
            if len(tokens) < min_tokens:
                continue
            trigrams = frozenset(
                (tokens[i], tokens[i + 1], tokens[i + 2]) for i in range(len(tokens) - 2)
            )
            if not trigrams:
                continue
            idx = len(eligible)
            eligible.append((split_name, trigrams))
            for tri in trigrams:
                inv_index[tri].append(idx)

    pair_counts: Counter[str] = Counter()
    cross_split_scores: dict[str, list[float]] = defaultdict(list)
    seen_pairs: set[tuple[int, int]] = set()

    for idx_a, (split_a, set_a) in enumerate(eligible):
        len_a = len(set_a)
        candidate_overlaps: Counter[int] = Counter()
        for tri in set_a:
            for idx_b in inv_index[tri]:
                if idx_b > idx_a:
                    candidate_overlaps[idx_b] += 1
        for idx_b, inter in candidate_overlaps.items():
            if (idx_a, idx_b) in seen_pairs:
                continue
            split_b, set_b = eligible[idx_b]
            union = len_a + len(set_b) - inter
            if union == 0:
                continue
            jaccard = inter / union
            if jaccard >= threshold:
                seen_pairs.add((idx_a, idx_b))
                key = "<->".join(sorted((split_a, split_b)))
                pair_counts[key] += 1
                if split_a != split_b:
                    cross_split_scores[key].append(round(jaccard, 4))

    for key in cross_split_scores:
        cross_split_scores[key].sort()

    return {
        "min_tokens": min_tokens,
        "jaccard_threshold": threshold,
        "eligible_rows": len(eligible),
        "pair_counts_by_split": dict(sorted(pair_counts.items())),
        "cross_split_pair_total": sum(len(v) for v in cross_split_scores.values()),
        "cross_split_jaccard_scores": dict(sorted(cross_split_scores.items())),
    }


def _check_normalization_parity(natural_splits: dict[str, pd.DataFrame]) -> dict[str, Any]:
    total = 0
    exact_matches = 0
    mismatches_by_split: Counter[str] = Counter()
    rows_with_placeholders = 0
    placeholder_counts: Counter[str] = Counter()
    pii_false_with_placeholder = 0

    for split_name, df in natural_splits.items():
        for raw_t, norm_t, pii_flag in zip(
            df[RAW_TEXT_COL].tolist(),
            df[ALLOWED_TEXT_COL].tolist(),
            df["pii_redacted"].tolist(),
        ):
            total += 1
            if normalize_and_scrub(raw_t) == norm_t:
                exact_matches += 1
            else:
                mismatches_by_split[split_name] += 1
            phs = PLACEHOLDER_RE.findall(norm_t)
            if phs:
                rows_with_placeholders += 1
                for ph in set(phs):
                    placeholder_counts[ph] += 1
                if pii_flag.strip().lower() == "false":
                    pii_false_with_placeholder += 1

    return {
        "total_rows_checked": total,
        "exact_matches": exact_matches,
        "parity_rate": round(exact_matches / total, 6) if total else 1.0,
        "mismatches_by_split": dict(mismatches_by_split),
        "rows_with_placeholders": rows_with_placeholders,
        "placeholder_row_counts": dict(sorted(placeholder_counts.items())),
        "pii_redacted_false_despite_placeholder": pii_false_with_placeholder,
    }


def verify_bundle_integrity(bundle: DatasetBundle) -> IntegrityReport:
    """Run full sanitized pre-fit integrity, leakage, and parity checks on a bundle."""
    hard_errors: list[str] = []
    warnings: list[str] = []

    natural_splits: dict[str, pd.DataFrame] = {
        "train": bundle.train_natural,
        "dev": bundle.dev,
    }
    if bundle.allow_test:
        natural_splits["test"] = bundle.test

    train_pages = set(bundle.train_natural["source_page"].tolist())
    partitions: dict[str, dict[str, Any]] = {}
    for key, frame, expected_split, ref_pages in (
        ("train_natural", bundle.train_natural, "train", None),
        ("train_balanced", bundle.train_balanced, "train", None),
        ("dev", bundle.dev, "dev", train_pages),
        *(
            (("test", bundle.test, "test", train_pages),)
            if bundle.allow_test
            else ()
        ),
    ):
        summary, errs = _partition_summary(
            frame, expected_split=expected_split, train_pages=ref_pages
        )
        partitions[key] = summary
        hard_errors.extend(errs)

    # Seed-42 train_balanced reproducibility
    seed = int(bundle.provenance.manifest.get("seed", 42))
    bal_repro, bal_errs = _verify_balanced_reproducibility(
        bundle.train_natural, bundle.train_balanced, seed=seed
    )
    hard_errors.extend(bal_errs)

    # Exact cross-split disjointness & within-split text uniqueness
    split_names = list(natural_splits.keys())
    split_pairs = [
        (split_names[i], split_names[j])
        for i in range(len(split_names))
        for j in range(i + 1, len(split_names))
    ]

    exact_checks: dict[str, Any] = {}
    key_extractors = {
        "comment_id": lambda df: df[ID_COL].tolist(),
        "post_id": lambda df: df["post_id"].tolist(),
        "dedup_key": lambda df: df["dedup_key"].tolist(),
        "comment_text": lambda df: df[RAW_TEXT_COL].tolist(),
        "comment_text_norm": lambda df: df[ALLOWED_TEXT_COL].tolist(),
        "casefold_whitespace_norm": lambda df: [
            casefold_whitespace(t) for t in df[ALLOWED_TEXT_COL].tolist()
        ],
    }
    for check_name, fn in key_extractors.items():
        per_split_sets = {s: {k for k in fn(df) if k} for s, df in natural_splits.items()}
        overlaps = {
            f"{a}&{b}": len(per_split_sets[a] & per_split_sets[b]) for a, b in split_pairs
        }
        exact_checks[check_name] = overlaps
        for pair_key, count in overlaps.items():
            if count > 0:
                hard_errors.append(
                    f"Exact cross-split overlap on '{check_name}' ({pair_key}): {count}"
                )

    # post_url straddling (warning — known open holdout risk)
    url_to_splits: dict[str, Counter[str]] = defaultdict(Counter)
    for sp, df in natural_splits.items():
        for url in df["post_url"].tolist():
            clean = url.strip()
            if clean:
                url_to_splits[clean][sp] += 1

    straddling_by_pair: Counter[str] = Counter()
    affected_rows_by_pair: dict[str, Counter[str]] = defaultdict(Counter)
    for counts in url_to_splits.values():
        if len(counts) > 1:
            pair_key = "<->".join(sorted(counts.keys()))
            straddling_by_pair[pair_key] += 1
            for sp, cnt in counts.items():
                affected_rows_by_pair[pair_key][sp] += cnt

    total_straddling_urls = sum(straddling_by_pair.values())
    post_url_straddling = {
        "straddling_url_count": total_straddling_urls,
        "by_split_pair": dict(sorted(straddling_by_pair.items())),
        "affected_rows_by_split_pair": {
            k: dict(sorted(v.items())) for k, v in sorted(affected_rows_by_pair.items())
        },
    }
    if total_straddling_urls > 0:
        warnings.append(
            f"{total_straddling_urls} non-empty post_url values straddle splits: "
            f"{dict(sorted(straddling_by_pair.items()))}"
        )

    # Recurring non-empty captions across splits (safe only because captions are excluded)
    caption_overlaps: dict[str, dict[str, int]] = {}
    for col in ("post_text", "context_text_norm"):
        sets = {
            s: {v.strip() for v in df[col].tolist() if isinstance(v, str) and v.strip()}
            for s, df in natural_splits.items()
        }
        caption_overlaps[col] = {f"{a}&{b}": len(sets[a] & sets[b]) for a, b in split_pairs}

    # Placeholder-stripped exact duplicates
    ph_key_counts: Counter[str] = Counter()
    ph_key_splits: dict[str, set[str]] = defaultdict(set)
    for sp, df in natural_splits.items():
        for txt in df[ALLOWED_TEXT_COL].tolist():
            key = alnum_without_placeholders(txt)
            if key:
                ph_key_counts[key] += 1
                ph_key_splits[key].add(sp)
    ph_dup_keys = [k for k, c in ph_key_counts.items() if c > 1]
    ph_cross = [k for k in ph_dup_keys if len(ph_key_splits[k]) > 1]
    ph_pair_counts = {
        f"{a}&{b}": sum(1 for k in ph_cross if {a, b} <= ph_key_splits[k])
        for a, b in split_pairs
    }
    placeholder_dups = {
        "duplicate_keys": len(ph_dup_keys),
        "extra_rows": sum(ph_key_counts[k] - 1 for k in ph_dup_keys),
        "cross_split_keys": len(ph_cross),
        "cross_split_by_pair": ph_pair_counts,
    }
    if ph_cross:
        warnings.append(
            f"{len(ph_cross)} placeholder-stripped text keys cross split boundaries: {ph_pair_counts}"
        )

    # Word-trigram near-duplicate screen
    trigram_report = _word_trigram_near_duplicates(natural_splits)
    if trigram_report["cross_split_pair_total"] > 0:
        warnings.append(
            f"{trigram_report['cross_split_pair_total']} cross-split word-trigram near-duplicate "
            f"candidate pairs (min_tokens={TRIGRAM_MIN_TOKENS}, J>={TRIGRAM_JACCARD_THRESHOLD}): "
            f"{trigram_report['cross_split_jaccard_scores']}"
        )

    # Normalization parity check
    norm_parity = _check_normalization_parity(natural_splits)
    if norm_parity["exact_matches"] != norm_parity["total_rows_checked"]:
        warnings.append(
            f"Normalization parity mismatch on "
            f"{norm_parity['total_rows_checked'] - norm_parity['exact_matches']} rows."
        )

    # Provenance warnings
    if bundle.provenance.stale_manifest_source_sha256:
        warnings.append(
            bundle.provenance.stale_manifest_reason
            or "manifest.source_sha256 does not match the current pinned dataset_v2.csv digest."
        )
    if bundle.provenance.manifest_mismatches:
        hard_errors.extend(bundle.provenance.manifest_mismatches)

    feature_boundary = {
        "allowed_feature_column": ALLOWED_TEXT_COL,
        "forbidden_feature_column_count": len(FORBIDDEN_FEATURE_COLS),
        "forbidden_feature_columns": sorted(FORBIDDEN_FEATURE_COLS),
    }

    return IntegrityReport(
        passed=len(hard_errors) == 0,
        hard_errors=tuple(hard_errors),
        warnings=tuple(warnings),
        provenance=bundle.provenance.to_dict(),
        partitions=partitions,
        balanced_reproducibility=bal_repro,
        exact_disjointness=exact_checks,
        post_url_straddling=post_url_straddling,
        recurring_captions=caption_overlaps,
        placeholder_stripped_duplicates=placeholder_dups,
        word_trigram_near_duplicates=trigram_report,
        normalization_parity=norm_parity,
        feature_boundary=feature_boundary,
    )


def verify_source_integrity(
    source_path: str,
    *,
    expected_archive_sha256: str | None = None,
    include_test: bool = True,
) -> IntegrityReport:
    """Load a bundle strictly for read-only structural integrity auditing (zero scoring)."""
    bundle = load_training_bundle(
        source_path,
        allow_test=include_test,
        expected_archive_sha256=expected_archive_sha256,
        strict_manifest=False,
    )
    return verify_bundle_integrity(bundle)
