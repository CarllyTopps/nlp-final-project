"""Synthetic tests for safe ZIP/dir loading, test lock, and integrity verification."""

from __future__ import annotations

import json
import stat
import zipfile
from pathlib import Path

import pytest

from civiclens_nlp.integrity import verify_bundle_integrity, verify_source_integrity
from civiclens_nlp.loader import (
    ChecksumMismatchError,
    LoaderError,
    ManifestError,
    TestSplitLockedError,
    UnsafeArchiveError,
    load_training_bundle,
    sha256_bytes,
)
from civiclens_nlp.schema import SchemaError
from conftest import build_manifest, build_synthetic_split_rows, make_synthetic_row, write_synthetic_zip


def test_zip_and_directory_loading_match_and_preserve_tagalog_na(
    synthetic_zip: Path,
    synthetic_dir: Path,
) -> None:
    zip_bundle = load_training_bundle(synthetic_zip, allow_test=False)
    dir_bundle = load_training_bundle(synthetic_dir, allow_test=False)

    assert zip_bundle.provenance.source_kind == "zip"
    assert dir_bundle.provenance.source_kind == "directory"
    assert zip_bundle.provenance.archive_sha256 == sha256_bytes(synthetic_zip.read_bytes())

    assert zip_bundle.train_natural.equals(dir_bundle.train_natural)
    assert zip_bundle.train_balanced.equals(dir_bundle.train_balanced)
    assert zip_bundle.dev.equals(dir_bundle.dev)

    # Tagalog standalone "NA" must stay a literal string, never coerced to NaN.
    na_rows = zip_bundle.train_natural.loc[
        zip_bundle.train_natural["comment_id"] == "syn_tr_11", "comment_text_norm"
    ].tolist()
    assert na_rows == ["NA"]


def test_hard_test_split_lock_enforced_by_default(synthetic_zip: Path) -> None:
    bundle = load_training_bundle(synthetic_zip)
    assert bundle.allow_test is False
    with pytest.raises(TestSplitLockedError):
        _ = bundle.test

    # Explicit unlock (used only by structural integrity audit) allows test access.
    audit_bundle = load_training_bundle(synthetic_zip, allow_test=True)
    assert audit_bundle.allow_test is True
    assert len(audit_bundle.test) == 9


def test_bad_archive_or_member_sha256_rejected(synthetic_zip: Path) -> None:
    with pytest.raises(ChecksumMismatchError):
        load_training_bundle(synthetic_zip, expected_archive_sha256="0" * 64)

    with pytest.raises(ChecksumMismatchError):
        load_training_bundle(synthetic_zip, expected_member_sha256={"dev.csv": "f" * 64})


def test_corrupted_manifest_and_count_mismatch_rejected(tmp_path: Path) -> None:
    bad_json_zip = tmp_path / "bad_manifest_json.zip"
    write_synthetic_zip(bad_json_zip)
    with zipfile.ZipFile(bad_json_zip, mode="a") as zf:
        # Rebuild cleanly with malformed JSON.
        pass
    corrupt_zip = tmp_path / "corrupt.zip"
    with zipfile.ZipFile(bad_json_zip, "r") as zin, zipfile.ZipFile(corrupt_zip, "w") as zout:
        for item in zin.infolist():
            if item.filename.endswith("manifest.json"):
                zout.writestr(item.filename, b"{not valid json")
            else:
                zout.writestr(item.filename, zin.read(item.filename))
    with pytest.raises(ManifestError):
        load_training_bundle(corrupt_zip)

    # Manifest numeric claim mismatch rejected in strict mode.
    splits = build_synthetic_split_rows()
    bad_manifest = build_manifest(splits)
    bad_manifest["dev_rows"] = 999
    bad_count_zip = write_synthetic_zip(tmp_path / "bad_counts.zip", splits, manifest_override=bad_manifest)
    with pytest.raises(ManifestError):
        load_training_bundle(bad_count_zip, strict_manifest=True)

    # Inverted label_encoding rejected.
    inv_manifest = build_manifest(splits)
    inv_manifest["label_encoding"] = {"1": "other", "0": "actionable", "pos_label": 0}
    inv_zip = write_synthetic_zip(tmp_path / "inv_label.zip", splits, manifest_override=inv_manifest)
    with pytest.raises(ManifestError):
        load_training_bundle(inv_zip)


def test_schema_invalid_labels_and_duplicate_ids_rejected(tmp_path: Path) -> None:
    # Missing column in dev.csv
    splits = build_synthetic_split_rows()
    base_zip = write_synthetic_zip(tmp_path / "base.zip", splits)
    missing_col_zip = tmp_path / "missing_col.zip"
    with zipfile.ZipFile(base_zip, "r") as zin, zipfile.ZipFile(missing_col_zip, "w") as zout:
        for item in zin.infolist():
            if item.filename.endswith("dev.csv"):
                lines = zin.read(item.filename).decode("utf-8").splitlines()
                trimmed = "\n".join(line.rsplit(",", 1)[0] for line in lines) + "\n"
                zout.writestr(item.filename, trimmed.encode("utf-8"))
            else:
                zout.writestr(item.filename, zin.read(item.filename))
    with pytest.raises(SchemaError):
        load_training_bundle(missing_col_zip)

    # Invalid label value
    bad_label_splits = build_synthetic_split_rows()
    bad_label_splits["dev"][0]["label"] = "2"
    bad_label_zip = write_synthetic_zip(tmp_path / "bad_label.zip", bad_label_splits)
    with pytest.raises(SchemaError):
        load_training_bundle(bad_label_zip)

    # Label inversion mismatch (label=1 with label_str='other')
    inv_str_splits = build_synthetic_split_rows()
    inv_str_splits["dev"][0]["label_str"] = "other"
    inv_str_zip = write_synthetic_zip(tmp_path / "inv_str.zip", inv_str_splits)
    with pytest.raises(SchemaError):
        load_training_bundle(inv_str_zip)

    # Duplicate comment_id
    dup_splits = build_synthetic_split_rows()
    dup_splits["dev"][1]["comment_id"] = dup_splits["dev"][0]["comment_id"]
    dup_zip = write_synthetic_zip(tmp_path / "dup_id.zip", dup_splits)
    with pytest.raises(ManifestError):
        load_training_bundle(dup_zip, strict_manifest=True)


def test_unsafe_zip_archives_rejected(tmp_path: Path, synthetic_zip: Path) -> None:
    # 1. Path traversal entry
    trav_zip = tmp_path / "traversal.zip"
    with zipfile.ZipFile(synthetic_zip, "r") as zin, zipfile.ZipFile(trav_zip, "w") as zout:
        for item in zin.infolist():
            zout.writestr(item.filename, zin.read(item.filename))
        zout.writestr("../escape.csv", b"a,b\n1,2\n")
    with pytest.raises(UnsafeArchiveError):
        load_training_bundle(trav_zip)

    # 2. Ambiguous duplicate basename across directories
    amb_zip = tmp_path / "ambiguous.zip"
    with zipfile.ZipFile(synthetic_zip, "r") as zin, zipfile.ZipFile(amb_zip, "w") as zout:
        for item in zin.infolist():
            zout.writestr(item.filename, zin.read(item.filename))
        zout.writestr("other/dev.csv", zin.read("training/dev.csv"))
    with pytest.raises(UnsafeArchiveError):
        load_training_bundle(amb_zip)

    # 3. Symlink entry
    sym_zip = tmp_path / "symlink.zip"
    with zipfile.ZipFile(synthetic_zip, "r") as zin, zipfile.ZipFile(sym_zip, "w") as zout:
        for item in zin.infolist():
            zout.writestr(item.filename, zin.read(item.filename))
        zi = zipfile.ZipInfo("training/link.txt")
        zi.external_attr = (stat.S_IFLNK | 0o777) << 16
        zout.writestr(zi, b"manifest.json")
    with pytest.raises(UnsafeArchiveError):
        load_training_bundle(sym_zip)

    # 4. Missing required file
    missing_zip = tmp_path / "missing_file.zip"
    with zipfile.ZipFile(synthetic_zip, "r") as zin, zipfile.ZipFile(missing_zip, "w") as zout:
        for item in zin.infolist():
            if not item.filename.endswith("test.csv"):
                zout.writestr(item.filename, zin.read(item.filename))
    with pytest.raises(LoaderError):
        load_training_bundle(missing_zip)


def test_clean_integrity_and_zero_raw_text_leakage(synthetic_zip: Path) -> None:
    report = verify_source_integrity(str(synthetic_zip), include_test=True)
    assert report.passed is True
    assert report.hard_errors == ()
    assert report.balanced_reproducibility["seed_id_set_exact_match"] is True
    assert report.balanced_reproducibility["seed_row_order_exact_match"] is True
    assert report.normalization_parity["parity_rate"] == 1.0
    assert report.post_url_straddling["straddling_url_count"] == 0
    assert report.word_trigram_near_duplicates["cross_split_pair_total"] == 0

    # Privacy check: serialized report must NEVER contain raw synthetic comment text or IDs.
    rendered = json.dumps(report.to_dict())
    splits = build_synthetic_split_rows()
    for rows in splits.values():
        for row in rows:
            if len(row["comment_text"]) >= 8:
                assert row["comment_text"] not in rendered
            assert row["comment_id"] not in rendered
            assert row["post_url"] not in rendered


def test_integrity_detects_url_straddling_trigrams_and_cross_split_leaks(tmp_path: Path) -> None:
    splits = build_synthetic_split_rows()
    # Inject a dev<->test post_url collision (distinct post_ids sharing one post_url).
    shared_url = "https://example.invalid/syn_dpwh/posts/shared_permalink_999"
    splits["dev"][0]["post_url"] = shared_url
    splits["test"][0]["post_url"] = shared_url

    # Inject a train<->test word-trigram near-duplicate (>=8 tokens, Jaccard >= 0.85).
    # 16 tokens -> 14 trigrams; swapping only the final token gives 13/15 = 0.8667 >= 0.85.
    base_sentence = (
        "Please repair the broken municipal drainage canal beside the central public "
        "covered court and east market"
    )
    near_sentence = (
        "Please repair the broken municipal drainage canal beside the central public "
        "covered court and east plaza"
    )
    splits["train_natural"].append(
        make_synthetic_row(
            comment_id="syn_tr_near",
            post_id="post_tr_99",
            source_page="syn_dpwh",
            raw_text=base_sentence,
            label=1,
            split="train",
        )
    )
    splits["test"].append(
        make_synthetic_row(
            comment_id="syn_te_near",
            post_id="post_te_99",
            source_page="syn_dpwh",
            raw_text=near_sentence,
            label=1,
            split="test",
        )
    )
    # Rebuild train_balanced cleanly so balanced check still passes.
    import random

    pos_s = sorted((r for r in splits["train_natural"] if r["label"] == "1"), key=lambda r: r["comment_id"])
    neg_s = sorted((r for r in splits["train_natural"] if r["label"] == "0"), key=lambda r: r["comment_id"])
    splits["train_balanced"] = sorted(
        pos_s + random.Random(42).sample(neg_s, len(pos_s)),
        key=lambda r: (r["post_id"], r["comment_id"]),
    )
    zpath = write_synthetic_zip(tmp_path / "warnings.zip", splits)
    report = verify_source_integrity(str(zpath), include_test=True)
    assert report.passed is True
    assert report.post_url_straddling["straddling_url_count"] == 1
    assert report.post_url_straddling["by_split_pair"] == {"dev<->test": 1}
    assert report.word_trigram_near_duplicates["cross_split_pair_total"] >= 1
    assert "test<->train" in report.word_trigram_near_duplicates["cross_split_jaccard_scores"]

    # Hard error on exact cross-split post_id leak.
    bad_splits = build_synthetic_split_rows()
    bad_splits["dev"][0]["post_id"] = bad_splits["train_natural"][0]["post_id"]
    bad_zip = write_synthetic_zip(tmp_path / "post_leak.zip", bad_splits)
    bad_bundle = load_training_bundle(bad_zip, allow_test=True, strict_manifest=False)
    bad_report = verify_bundle_integrity(bad_bundle)
    assert bad_report.passed is False
    assert any("post_id" in err for err in bad_report.hard_errors)
