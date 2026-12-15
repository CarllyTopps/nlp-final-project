"""Shared QA tests for input integrity, archive safety, split isolation, test lock, and privacy."""

from __future__ import annotations

import json
import stat
import warnings
import zipfile
from pathlib import Path

import pytest

from civiclens_nlp.cli import main as cli_main
from civiclens_nlp.integrity import (
    TRIGRAM_JACCARD_THRESHOLD,
    TRIGRAM_MIN_TOKENS,
    verify_bundle_integrity,
    verify_source_integrity,
)
from civiclens_nlp.loader import (
    ChecksumMismatchError,
    LoaderError,
    ManifestError,
    TestSplitLockedError,
    UnsafeArchiveError,
    load_training_bundle,
)
from civiclens_nlp.schema import SchemaError

from .synthetic_fixtures import (
    SyntheticReleaseArtifact,
    build_qa_manifest,
    build_qa_splits,
    derive_balanced_train,
    make_qa_row,
    write_qa_release_zip,
)


def test_verified_miniature_release_passes_hashes_joins_and_seed42_reproduction(
    qa_release_zip: SyntheticReleaseArtifact,
) -> None:
    bundle = load_training_bundle(
        qa_release_zip.zip_path,
        allow_test=True,
        expected_archive_sha256=qa_release_zip.archive_sha256,
        expected_member_sha256=qa_release_zip.member_sha256,
        strict_manifest=True,
    )
    report = verify_bundle_integrity(bundle)

    assert report.passed is True
    assert report.hard_errors == ()
    assert report.warnings == ()
    assert report.provenance["archive_sha256"] == qa_release_zip.archive_sha256
    assert report.provenance["manifest_authoritative"] is False
    assert report.balanced_reproducibility["seed"] == 42
    assert report.balanced_reproducibility["seed_id_set_exact_match"] is True
    assert report.balanced_reproducibility["seed_row_order_exact_match"] is True
    assert report.balanced_reproducibility["cell_mismatches_vs_train_natural"] == 0
    assert report.normalization_parity["parity_rate"] == 1.0
    assert report.partitions["train_natural"]["blank_optional_fields"]["post_text"] >= 1
    assert report.partitions["train_natural"]["blank_optional_fields"]["agency"] >= 1


def test_manifest_and_schema_fault_fixtures_rejected(tmp_path: Path) -> None:
    # 1. Corrupted JSON manifest
    bad_json = write_qa_release_zip(
        tmp_path / "corrupt_manifest.zip",
        raw_member_overrides={"manifest.json": b"{invalid json"},
    )
    with pytest.raises(ManifestError):
        load_training_bundle(bad_json.zip_path)

    # 2. Missing required manifest key
    splits = build_qa_splits()
    missing_key_manifest = build_qa_manifest(splits)
    del missing_key_manifest["modeling_text_field"]
    missing_key_zip = write_qa_release_zip(
        tmp_path / "missing_key.zip", splits, manifest_override=missing_key_manifest
    )
    with pytest.raises(ManifestError):
        load_training_bundle(missing_key_zip.zip_path)

    # 3. Wrong modeling_text_field in manifest
    wrong_text_manifest = build_qa_manifest(splits)
    wrong_text_manifest["modeling_text_field"] = "comment_text"
    wrong_text_zip = write_qa_release_zip(
        tmp_path / "wrong_text_field.zip", splits, manifest_override=wrong_text_manifest
    )
    with pytest.raises(ManifestError):
        load_training_bundle(wrong_text_zip.zip_path)

    # 4. Inverted label_encoding in manifest
    inverted_manifest = build_qa_manifest(splits)
    inverted_manifest["label_encoding"] = {"1": "other", "0": "actionable", "pos_label": 0}
    inv_zip = write_qa_release_zip(
        tmp_path / "inv_encoding.zip", splits, manifest_override=inverted_manifest
    )
    with pytest.raises(ManifestError):
        load_training_bundle(inv_zip.zip_path)

    # 5. Manifest count mismatch rejected in strict mode
    bad_count_manifest = build_qa_manifest(splits)
    bad_count_manifest["train_balanced"]["rows"] = 999
    bad_count_zip = write_qa_release_zip(
        tmp_path / "bad_count.zip", splits, manifest_override=bad_count_manifest
    )
    with pytest.raises(ManifestError):
        load_training_bundle(bad_count_zip.zip_path, strict_manifest=True)

    # 6. Missing column in CSV
    clean = write_qa_release_zip(tmp_path / "clean_base.zip", splits)
    with zipfile.ZipFile(clean.zip_path, "r") as zin:
        dev_lines = zin.read("training/dev.csv").decode("utf-8").splitlines()
    trimmed_dev = "\n".join(line.rsplit(",", 1)[0] for line in dev_lines) + "\n"
    missing_col_zip = write_qa_release_zip(
        tmp_path / "missing_col.zip",
        splits,
        raw_member_overrides={"dev.csv": trimmed_dev.encode("utf-8")},
    )
    with pytest.raises(SchemaError):
        load_training_bundle(missing_col_zip.zip_path)

    # 7. Invalid label value ("2") and label/label_str mismatch
    bad_label_splits = build_qa_splits()
    bad_label_splits["dev"][0]["label"] = "2"
    bad_label_zip = write_qa_release_zip(tmp_path / "bad_label.zip", bad_label_splits)
    with pytest.raises(SchemaError):
        load_training_bundle(bad_label_zip.zip_path)

    mismatch_lstr_splits = build_qa_splits()
    mismatch_lstr_splits["dev"][0]["label_str"] = "other"
    mismatch_lstr_zip = write_qa_release_zip(tmp_path / "mismatch_lstr.zip", mismatch_lstr_splits)
    with pytest.raises(SchemaError):
        load_training_bundle(mismatch_lstr_zip.zip_path)

    # 8. Empty critical comment_text_norm flagged by integrity report
    blank_text_splits = build_qa_splits()
    blank_text_splits["dev"][0]["comment_text_norm"] = "   "
    blank_text_zip = write_qa_release_zip(tmp_path / "blank_text.zip", blank_text_splits)
    blank_report = verify_source_integrity(str(blank_text_zip.zip_path), include_test=True)
    assert blank_report.passed is False
    assert any("comment_text_norm" in err for err in blank_report.hard_errors)

    # 9. Duplicate comment_id rejected
    dup_id_splits = build_qa_splits()
    dup_id_splits["dev"][1]["comment_id"] = dup_id_splits["dev"][0]["comment_id"]
    dup_id_zip = write_qa_release_zip(tmp_path / "dup_id.zip", dup_id_splits)
    with pytest.raises(ManifestError):
        load_training_bundle(dup_id_zip.zip_path, strict_manifest=True)


def test_unsafe_zip_and_checksum_gates(
    tmp_path: Path,
    qa_release_zip: SyntheticReleaseArtifact,
) -> None:
    # Checksum verification rejects altered archive/member hashes.
    with pytest.raises(ChecksumMismatchError):
        load_training_bundle(qa_release_zip.zip_path, expected_archive_sha256="a" * 64)
    with pytest.raises(ChecksumMismatchError):
        load_training_bundle(
            qa_release_zip.zip_path,
            expected_member_sha256={"train_natural.csv": "b" * 64},
        )

    def _clone_with_extra(name: str, extra_name: str, data: bytes, *, is_symlink: bool = False) -> Path:
        out = tmp_path / name
        with zipfile.ZipFile(qa_release_zip.zip_path, "r") as zin, zipfile.ZipFile(out, "w") as zout:
            for item in zin.infolist():
                zout.writestr(item.filename, zin.read(item.filename))
            if is_symlink:
                zi = zipfile.ZipInfo(extra_name)
                zi.external_attr = (stat.S_IFLNK | 0o777) << 16
                zout.writestr(zi, data)
            else:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", UserWarning)
                    zout.writestr(extra_name, data)
        return out

    # Path traversal, absolute path, backslash path, symlink, duplicate path,
    # ambiguous basename across prefixes, and unexpected CSV/JSON member.
    unsafe_cases = [
        _clone_with_extra("traversal.zip", "../outside.csv", b"x\n1\n"),
        _clone_with_extra("absolute.zip", "/etc/evil.csv", b"x\n1\n"),
        _clone_with_extra("backslash.zip", "training\\extra.csv", b"x\n1\n"),
        _clone_with_extra("symlink.zip", "training/sym.txt", b"manifest.json", is_symlink=True),
        _clone_with_extra("dup_entry.zip", "training/dev.csv", b"duplicate"),
        _clone_with_extra("ambiguous_prefix.zip", "other/dev.csv", b"duplicate"),
        _clone_with_extra("unexpected_json.zip", "training/rogue.json", b"{}"),
    ]
    for bad_path in unsafe_cases:
        with pytest.raises(UnsafeArchiveError):
            load_training_bundle(bad_path)

    # Missing required member raises LoaderError.
    missing_zip = tmp_path / "missing_member.zip"
    with zipfile.ZipFile(qa_release_zip.zip_path, "r") as zin, zipfile.ZipFile(missing_zip, "w") as zout:
        for item in zin.infolist():
            if not item.filename.endswith("dev.csv"):
                zout.writestr(item.filename, zin.read(item.filename))
    with pytest.raises(LoaderError):
        load_training_bundle(missing_zip)


def test_exact_cross_split_leakage_hard_errors(tmp_path: Path) -> None:
    # Cross-split comment_id
    s_cid = build_qa_splits()
    s_cid["dev"][0]["comment_id"] = s_cid["train_natural"][0]["comment_id"]
    rep_cid = verify_source_integrity(str(write_qa_release_zip(tmp_path / "cid.zip", s_cid).zip_path))
    assert rep_cid.passed is False
    assert rep_cid.exact_disjointness["comment_id"]["train&dev"] == 1

    # Cross-split post_id
    s_pid = build_qa_splits()
    s_pid["test"][0]["post_id"] = s_pid["train_natural"][0]["post_id"]
    rep_pid = verify_source_integrity(str(write_qa_release_zip(tmp_path / "pid.zip", s_pid).zip_path))
    assert rep_pid.passed is False
    assert rep_pid.exact_disjointness["post_id"]["train&test"] == 1

    # Cross-split casefolded/whitespace-normalized comment text
    s_txt = build_qa_splits()
    base_norm = s_txt["train_natural"][0]["comment_text_norm"]
    s_txt["dev"][0]["comment_text_norm"] = f"  {base_norm.upper().replace(' ', '  ')}  "
    rep_txt = verify_source_integrity(str(write_qa_release_zip(tmp_path / "txt.zip", s_txt).zip_path))
    assert rep_txt.passed is False
    assert rep_txt.exact_disjointness["casefold_whitespace_norm"]["train&dev"] == 1


def test_post_url_straddling_and_placeholder_stripped_warnings(tmp_path: Path) -> None:
    splits = build_qa_splits()
    # Distinct post_ids sharing the same post_url across dev and test
    shared_url = "https://qa.example.invalid/shared/posts/permalink_777"
    splits["dev"][0]["post_url"] = shared_url
    splits["test"][0]["post_url"] = shared_url

    # Placeholder-stripped cross-split duplicate (same wording, different placeholders)
    splits["train_natural"].append(
        make_qa_row(
            comment_id="qa_tr_ph",
            post_id="qa_p_tr_ph",
            source_page="qa_dpwh",
            raw_text="Pakiayos po ito Sir Pedro salamat",
            label=1,
            split="train",
        )
    )
    splits["dev"].append(
        make_qa_row(
            comment_id="qa_dv_ph",
            post_id="qa_p_dv_ph",
            source_page="qa_dpwh",
            raw_text="Pakiayos po ito @civic_handle salamat",
            label=1,
            split="dev",
        )
    )
    splits["train_balanced"] = derive_balanced_train(splits["train_natural"], seed=42)

    artifact = write_qa_release_zip(tmp_path / "warn_leaks.zip", splits)
    report = verify_source_integrity(str(artifact.zip_path), include_test=True)

    assert report.passed is True
    assert report.post_url_straddling["straddling_url_count"] == 1
    assert report.post_url_straddling["by_split_pair"] == {"dev<->test": 1}
    assert report.placeholder_stripped_duplicates["cross_split_keys"] == 1
    assert report.placeholder_stripped_duplicates["cross_split_by_pair"]["train&dev"] == 1


def test_word_trigram_jaccard_threshold_boundaries(tmp_path: Path) -> None:
    """Verify exact word-trigram Jaccard boundary at `<0.85`, `==0.85`, `>0.85`, and `<8` tokens."""
    assert TRIGRAM_MIN_TOKENS == 8
    assert TRIGRAM_JACCARD_THRESHOLD == 0.85

    def _run_pair(text_train: str, text_test: str, name: str) -> dict[str, object]:
        splits = build_qa_splits()
        splits["train_natural"].append(
            make_qa_row(
                comment_id=f"qa_tr_{name}",
                post_id=f"qa_p_tr_{name}",
                source_page="qa_dpwh",
                raw_text=text_train,
                label=1,
                split="train",
            )
        )
        splits["test"].append(
            make_qa_row(
                comment_id=f"qa_te_{name}",
                post_id=f"qa_p_te_{name}",
                source_page="qa_dpwh",
                raw_text=text_test,
                label=1,
                split="test",
            )
        )
        splits["train_balanced"] = derive_balanced_train(splits["train_natural"], seed=42)
        z = write_qa_release_zip(tmp_path / f"tri_{name}.zip", splits)
        rep = verify_source_integrity(str(z.zip_path), include_test=True)
        assert rep.passed is True
        return rep.word_trigram_near_duplicates

    # Baseline eligible row count (rows with >=8 tokens in clean splits).
    base_zip = write_qa_release_zip(tmp_path / "tri_base.zip", build_qa_splits())
    base_eligible = verify_source_integrity(str(base_zip.zip_path), include_test=True).word_trigram_near_duplicates[
        "eligible_rows"
    ]

    # 1. Strictly BELOW 0.85: 18 unique tokens (16 trigrams) vs 21 tokens (19 trigrams) -> 16/19 = 0.8421
    below_base = [f"alpha{i}" for i in range(1, 19)]
    res_below = _run_pair(" ".join(below_base), " ".join(below_base + ["tail1", "tail2", "tail3"]), "below")
    assert res_below["eligible_rows"] == base_eligible + 2
    assert res_below["cross_split_pair_total"] == 0

    # 2. EXACTLY 0.85: 19 unique tokens (17 trigrams) vs 22 tokens (20 trigrams) -> 17/20 = 0.8500
    exact_base = [f"bravo{i}" for i in range(1, 20)]
    res_exact = _run_pair(" ".join(exact_base), " ".join(exact_base + ["end1", "end2", "end3"]), "exact")
    assert res_exact["eligible_rows"] == base_eligible + 2
    assert res_exact["cross_split_pair_total"] == 1
    assert res_exact["cross_split_jaccard_scores"] == {"test<->train": [0.85]}

    # 3. Strictly ABOVE 0.85: 20 unique tokens (18 trigrams) vs 23 tokens (21 trigrams) -> 18/21 = 0.8571
    above_base = [f"charlie{i}" for i in range(1, 21)]
    res_above = _run_pair(" ".join(above_base), " ".join(above_base + ["fin1", "fin2", "fin3"]), "above")
    assert res_above["eligible_rows"] == base_eligible + 2
    assert res_above["cross_split_pair_total"] == 1
    assert res_above["cross_split_jaccard_scores"] == {"test<->train": [0.8571]}

    # 4. Short comments (<8 tokens) are excluded from the screen altogether.
    short_a = "delta1 delta2 delta3 delta4 delta5 delta6 delta7"  # 7 tokens
    short_b = "delta1 delta2 delta3 delta4 delta5 delta6 delta8"  # 7 tokens
    res_short = _run_pair(short_a, short_b, "short7")
    assert res_short["eligible_rows"] == base_eligible
    assert res_short["cross_split_pair_total"] == 0


def test_hard_test_split_lock_never_parses_test_csv_during_train_dev(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Prove `allow_test=False` and `train-dev` never parse `test.csv` (even if corrupt bytes)."""
    corrupt_test_zip = write_qa_release_zip(
        tmp_path / "corrupt_test_split.zip",
        raw_member_overrides={"test.csv": b"\xff\xfeCORRUPT_TEST_SPLIT_NOT_UTF8"},
    )

    # Default load succeeds without parsing test.csv, and `.test` raises TestSplitLockedError.
    bundle = load_training_bundle(corrupt_test_zip.zip_path)
    assert bundle.allow_test is False
    with pytest.raises(TestSplitLockedError):
        _ = bundle.test

    # Explicit unlock attempts to parse test.csv and fails on invalid UTF-8.
    with pytest.raises(SchemaError):
        load_training_bundle(corrupt_test_zip.zip_path, allow_test=True)

    # `train-dev` CLI runs end-to-end without touching test.csv.
    out_dir = tmp_path / "cli_external_ckpt"
    rc = cli_main(
        [
            "train-dev",
            "--source",
            str(corrupt_test_zip.zip_path),
            "--out-dir",
            str(out_dir),
            "--train-view",
            "train_balanced",
            "--min-df",
            "1",
            "--max-df",
            "1.0",
            "--bootstrap",
            "5",
        ]
    )
    assert rc == 0
    stdout_summary = json.loads(capsys.readouterr().out)
    assert stdout_summary["test_split_accessed"] is False
    assert stdout_summary["exploratory_only"] is True
    meta = json.loads((out_dir / "metadata.json").read_text(encoding="utf-8"))
    assert meta["test_split_accessed"] is False


def test_privacy_redaction_across_integrity_reports_metadata_and_exceptions(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Diagnostics, reports, metadata, and error messages must never echo raw comments or IDs."""
    sentinel_text = "UNIQUE_SYNTHETIC_PRIVACY_CANARY_COMMENT_TEXT_948271"
    sentinel_cid = "qa_canary_cid_948271"
    sentinel_url = "https://qa.example.invalid/canary/posts/948271"

    splits = build_qa_splits()
    splits["train_natural"][0] = make_qa_row(
        comment_id=sentinel_cid,
        post_id="qa_p_tr1",
        source_page="qa_dpwh",
        raw_text=sentinel_text,
        label=1,
        split="train",
        post_url=sentinel_url,
    )
    splits["train_balanced"] = derive_balanced_train(splits["train_natural"], seed=42)
    artifact = write_qa_release_zip(tmp_path / "privacy_canary.zip", splits)

    # 1. verify-data output
    rc_v = cli_main(["verify-data", "--source", str(artifact.zip_path)])
    assert rc_v == 0
    verify_out = capsys.readouterr().out
    for canary in (sentinel_text, sentinel_cid, sentinel_url):
        assert canary not in verify_out

    # 2. train-dev stdout & saved metadata.json
    ckpt_dir = tmp_path / "privacy_ckpt"
    rc_t = cli_main(
        [
            "train-dev",
            "--source",
            str(artifact.zip_path),
            "--out-dir",
            str(ckpt_dir),
            "--min-df",
            "1",
            "--max-df",
            "1.0",
            "--bootstrap",
            "5",
        ]
    )
    assert rc_t == 0
    train_out = capsys.readouterr().out
    meta_out = (ckpt_dir / "metadata.json").read_text(encoding="utf-8")
    for payload in (train_out, meta_out):
        for canary in (sentinel_text, sentinel_cid, sentinel_url):
            assert canary not in payload

    # 3. SchemaError on invalid label must not echo raw comment text or comment_id.
    bad_splits = build_qa_splits()
    bad_splits["dev"][0] = make_qa_row(
        comment_id=sentinel_cid,
        post_id="qa_p_dv1",
        source_page="qa_dpwh",
        raw_text=sentinel_text,
        label=1,
        split="dev",
        post_url=sentinel_url,
    )
    bad_splits["dev"][0]["label"] = "INVALID_LABEL"
    bad_zip = write_qa_release_zip(tmp_path / "privacy_err.zip", bad_splits)
    with pytest.raises(SchemaError) as exc_info:
        load_training_bundle(bad_zip.zip_path)
    err_msg = str(exc_info.value)
    for canary in (sentinel_text, sentinel_cid, sentinel_url):
        assert canary not in err_msg
