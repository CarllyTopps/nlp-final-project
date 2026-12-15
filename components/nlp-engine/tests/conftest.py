"""Purely synthetic fixtures for CivicLens NLP engine unit tests.

ZERO live or restricted comments are included anywhere in this test suite.
All texts, IDs, agencies, and URLs are synthetic test inventions.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import random
import zipfile
from pathlib import Path
from typing import Any

import pytest

from civiclens_nlp.normalize import dedup_key, normalize_and_scrub, whitespace_token_count
from civiclens_nlp.schema import CONTRACT_COLUMNS, LABEL_TO_STR


def make_synthetic_row(
    *,
    comment_id: str,
    post_id: str,
    source_page: str,
    raw_text: str,
    label: int,
    split: str,
    language: str = "mixed",
    adjudicated_by: str = "llm_adjudicator",
    verification: str = "auto",
    stratum: str = "recent",
    post_url: str | None = None,
    post_text: str = "Synthetic public advisory about municipal road scheduling.",
    comment_text_norm: str | None = None,
) -> dict[str, str]:
    """Create one strictly synthetic 34-column contract row."""
    norm = comment_text_norm if comment_text_norm is not None else normalize_and_scrub(raw_text)
    url = post_url if post_url is not None else f"https://example.invalid/{source_page}/posts/{post_id}"
    rule = "adjudicated" if adjudicated_by == "llm_adjudicator" else "request_marker + action_verb"
    conf = "1.0" if adjudicated_by == "llm_adjudicator" else "0.9"
    note = "synthetic adjudication note" if adjudicated_by == "llm_adjudicator" else ""
    row = {
        "comment_id": comment_id,
        "platform": "facebook",
        "source_page": source_page,
        "source_page_name": f"Synthetic Agency {source_page.upper()}",
        "agency_id": source_page,
        "agency": f"Synthetic Department {source_page.upper()}",
        "agency_abbr": source_page.upper(),
        "post_id": post_id,
        "post_url": url,
        "post_date": "2026-11-01",
        "post_text": post_text,
        "comment_text": raw_text,
        "comment_text_norm": norm,
        "context_text_norm": f"[POST] {normalize_and_scrub(post_text)}" if post_text else "",
        "dedup_key": dedup_key(norm),
        "n_tokens": str(whitespace_token_count(norm)),
        "language": language,
        "label": str(label),
        "label_str": LABEL_TO_STR[label],
        "annotator_id": "A1",
        "label_2": "",
        "agreement": "",
        "adjudicated_by": adjudicated_by,
        "adjudication_note": note,
        "guideline_version": "v1.0",
        "source_snapshot": "synthetic_snap_001",
        "collected_at": "2026-11-02T00:00:00Z",
        "pii_redacted": "true" if norm != raw_text else "false",
        "split": split,
        "verification": verification,
        "annotation_rule": rule,
        "annotation_evidence": "synthetic_cue",
        "annotation_confidence": conf,
        "stratum": stratum,
    }
    assert tuple(row.keys()) == CONTRACT_COLUMNS
    return row


def build_synthetic_split_rows() -> dict[str, list[dict[str, str]]]:
    """Generate deterministic, well-separated synthetic train/dev/test splits."""
    train_specs = [
        # Actionable (label=1): 8 synthetic rows across 4 posts
        ("syn_tr_01", "post_tr_1", "syn_dpwh", "Please repair the broken streetlight along Zone 1 road.", 1, "eng", "llm_adjudicator"),
        ("syn_tr_02", "post_tr_1", "syn_dpwh", "Pakiayos po ang kanal sa kanto dahil bumabaha tuwing ulan.", 1, "fil", "llm_adjudicator"),
        ("syn_tr_03", "post_tr_2", "syn_deped", "Sana dagdagan ang electric fan sa mga silid aralan po.", 1, "mixed", "llm_adjudicator"),
        ("syn_tr_04", "post_tr_2", "syn_deped", "Please deploy additional crossing guards near the elementary gate.", 1, "eng", "auto_annotator"),
        ("syn_tr_05", "post_tr_3", "syn_doh", "Paki-check po ang supply ng bakuna sa barangay health center.", 1, "mixed", "llm_adjudicator"),
        ("syn_tr_06", "post_tr_3", "syn_doh", "Kindly extend clinic hours on Saturdays for working residents.", 1, "eng", "llm_adjudicator"),
        ("syn_tr_07", "post_tr_4", "syn_dti", "Dapat maglagay ng price monitoring desk sa palengke araw-araw.", 1, "mixed", "auto_annotator"),
        ("syn_tr_08", "post_tr_4", "syn_dti", "Paki-inspect po ang timbangan ng mga tindahan sa norte <URL>.", 1, "mixed", "llm_adjudicator"),
        # Other (label=0): 16 synthetic rows across 6 posts (includes standalone Tagalog 'NA')
        ("syn_tr_09", "post_tr_1", "syn_dpwh", "Salamat po sa regular na update tungkol sa proyekto.", 0, "fil", "llm_adjudicator"),
        ("syn_tr_10", "post_tr_1", "syn_dpwh", "Good job team keep up the transparent announcements.", 0, "eng", "auto_annotator"),
        ("syn_tr_11", "post_tr_2", "syn_deped", "NA", 0, "fil", "llm_adjudicator"),
        ("syn_tr_12", "post_tr_2", "syn_deped", "Maraming salamat po sa malinaw na schedule ng klase.", 0, "fil", "llm_adjudicator"),
        ("syn_tr_13", "post_tr_3", "syn_doh", "Anong oras po magbubukas ang registration portal bukas?", 0, "mixed", "llm_adjudicator"),
        ("syn_tr_14", "post_tr_3", "syn_doh", "Thanks for sharing the bulletin with our community today.", 0, "eng", "auto_annotator"),
        ("syn_tr_15", "post_tr_4", "syn_dti", "Magkano po ang bagong suggested retail price ng bigas?", 0, "mixed", "llm_adjudicator"),
        ("syn_tr_16", "post_tr_4", "syn_dti", "Kudos sa mga staff na nag-asikaso kanina sa opisina.", 0, "mixed", "llm_adjudicator"),
        ("syn_tr_17", "post_tr_5", "syn_dpwh", "Ang tagal na ng traffic sa highway grabe talaga.", 0, "mixed", "llm_adjudicator"),
        ("syn_tr_18", "post_tr_5", "syn_dpwh", "Congrats po sa matagumpay na pagbubukas ng tulay.", 0, "fil", "llm_adjudicator"),
        ("syn_tr_19", "post_tr_5", "syn_dpwh", "Saan po banda ang bagong terminal ng mga bus?", 0, "fil", "llm_adjudicator"),
        ("syn_tr_20", "post_tr_6", "syn_deped", "Noted po ang memorandum para sa susunod na linggo.", 0, "mixed", "llm_adjudicator"),
        ("syn_tr_21", "post_tr_6", "syn_deped", "Wonderful news for all students and teachers in the district.", 0, "eng", "llm_adjudicator"),
        ("syn_tr_22", "post_tr_6", "syn_deped", "Kailan po ipapaskil ang listahan ng scholars?", 0, "fil", "llm_adjudicator"),
        ("syn_tr_23", "post_tr_7", "syn_doh", "Great initiative appreciate the clear infographic.", 0, "eng", "llm_adjudicator"),
        ("syn_tr_24", "post_tr_8", "syn_dti", "Mabuhay ang buong departamento sa magandang balita.", 0, "fil", "llm_adjudicator"),
    ]

    dev_specs = [
        # 4 actionable + 8 other across 4 distinct dev posts (includes unseen page syn_dotr)
        ("syn_dv_01", "post_dv_1", "syn_dpwh", "Please repair the sidewalk ramp and drainage near market.", 1, "eng", "llm_adjudicator"),
        ("syn_dv_02", "post_dv_2", "syn_deped", "Pakiayos po ang bubong ng silid aralan bago magtag-ulan.", 1, "fil", "llm_adjudicator"),
        ("syn_dv_03", "post_dv_3", "syn_doh", "Kindly add evening vaccination slots at the health center.", 1, "eng", "auto_annotator"),
        ("syn_dv_04", "post_dv_4", "syn_dotr", "Paki-inspect po ang traffic light sa terminal kanto.", 1, "mixed", "llm_adjudicator"),
        ("syn_dv_05", "post_dv_1", "syn_dpwh", "Salamat po sa mabilis na abiso para sa mga motorista.", 0, "fil", "llm_adjudicator"),
        ("syn_dv_06", "post_dv_1", "syn_dpwh", "Thank you for the timely advisory on detour routes.", 0, "eng", "auto_annotator"),
        ("syn_dv_07", "post_dv_2", "syn_deped", "Kailan po ang simula ng enrollment sa senior high?", 0, "mixed", "llm_adjudicator"),
        ("syn_dv_08", "post_dv_2", "syn_deped", "Congrats po sa mga bagong graduates ng paaralan.", 0, "mixed", "llm_adjudicator"),
        ("syn_dv_09", "post_dv_3", "syn_doh", "Anong oras po sarado ang tanggapan tuwing Biyernes?", 0, "fil", "llm_adjudicator"),
        ("syn_dv_10", "post_dv_3", "syn_doh", "Good update thanks for informing everyone.", 0, "eng", "llm_adjudicator"),
        ("syn_dv_11", "post_dv_4", "syn_dotr", "Saan po ang sakayan papuntang bayan ngayon?", 0, "fil", "llm_adjudicator"),
        ("syn_dv_12", "post_dv_4", "syn_dotr", "Noted po salamat sa impormasyon na ito.", 0, "fil", "llm_adjudicator"),
    ]

    test_specs = [
        ("syn_te_01", "post_te_1", "syn_dpwh", "Please clear the clogged culvert beside the footbridge.", 1, "eng", "llm_adjudicator"),
        ("syn_te_02", "post_te_2", "syn_doh", "Paki-provide po ng libreng gamot sa rural health clinic.", 1, "mixed", "llm_adjudicator"),
        ("syn_te_03", "post_te_3", "syn_dti", "Kindly verify supermarket price tags this weekend.", 1, "eng", "llm_adjudicator"),
        ("syn_te_04", "post_te_1", "syn_dpwh", "Salamat po sa anunsyo tungkol sa pagkukumpuni.", 0, "fil", "llm_adjudicator"),
        ("syn_te_05", "post_te_1", "syn_dpwh", "Nice work appreciating the clear timeline.", 0, "eng", "llm_adjudicator"),
        ("syn_te_06", "post_te_2", "syn_doh", "Magkano po ang medical certificate fee sa munisipyo?", 0, "mixed", "llm_adjudicator"),
        ("syn_te_07", "post_te_2", "syn_doh", "Thank you for keeping residents updated regularly.", 0, "eng", "llm_adjudicator"),
        ("syn_te_08", "post_te_3", "syn_dti", "Kailan po ang susunod na job fair sa lungsod?", 0, "mixed", "llm_adjudicator"),
        ("syn_te_09", "post_te_3", "syn_dti", "Congratulations to the local business awardees.", 0, "eng", "llm_adjudicator"),
    ]

    train_natural = [
        make_synthetic_row(
            comment_id=cid,
            post_id=pid,
            source_page=pg,
            raw_text=txt,
            label=lab,
            split="train",
            language=lang,
            adjudicated_by=adj,
        )
        for cid, pid, pg, txt, lab, lang, adj in train_specs
    ]
    dev = [
        make_synthetic_row(
            comment_id=cid,
            post_id=pid,
            source_page=pg,
            raw_text=txt,
            label=lab,
            split="dev",
            language=lang,
            adjudicated_by=adj,
        )
        for cid, pid, pg, txt, lab, lang, adj in dev_specs
    ]
    test = [
        make_synthetic_row(
            comment_id=cid,
            post_id=pid,
            source_page=pg,
            raw_text=txt,
            label=lab,
            split="test",
            language=lang,
            adjudicated_by=adj,
        )
        for cid, pid, pg, txt, lab, lang, adj in test_specs
    ]

    # Deterministic seed=42 balanced view matching upstream build_training_view.py.
    pos_sorted = sorted((r for r in train_natural if r["label"] == "1"), key=lambda r: r["comment_id"])
    neg_sorted = sorted((r for r in train_natural if r["label"] == "0"), key=lambda r: r["comment_id"])
    rng = random.Random(42)
    keep_neg = rng.sample(neg_sorted, min(len(pos_sorted), len(neg_sorted)))
    train_balanced = sorted(pos_sorted + keep_neg, key=lambda r: (r["post_id"], r["comment_id"]))

    return {
        "train_natural": train_natural,
        "train_balanced": train_balanced,
        "dev": dev,
        "test": test,
    }


def _rows_to_csv_bytes(rows: list[dict[str, str]]) -> bytes:
    buf = io.StringIO(newline="")
    writer = csv.DictWriter(buf, fieldnames=list(CONTRACT_COLUMNS), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return buf.getvalue().encode("utf-8")


def build_manifest(splits: dict[str, list[dict[str, str]]], *, seed: int = 42) -> dict[str, Any]:
    nat = splits["train_natural"]
    bal = splits["train_balanced"]
    dev = splits["dev"]
    test = splits["test"]
    nat_pos = sum(1 for r in nat if r["label"] == "1")
    nat_neg = len(nat) - nat_pos
    bal_pos = sum(1 for r in bal if r["label"] == "1")
    bal_neg = len(bal) - bal_pos
    combined = _rows_to_csv_bytes(nat + dev + test)
    return {
        "seed": seed,
        "source": "synthetic/dataset_v2.csv",
        "source_sha256": hashlib.sha256(combined).hexdigest(),
        "authoritative": False,
        "purpose": "synthetic unit-test training bundle",
        "label_encoding": {"1": "actionable", "0": "other", "pos_label": 1},
        "modeling_text_field": "comment_text_norm",
        "train_natural": {
            "rows": len(nat),
            "actionable": nat_pos,
            "other": nat_neg,
            "actionable_rate": round(nat_pos / len(nat), 4) if nat else 0.0,
        },
        "train_balanced": {
            "rows": len(bal),
            "actionable": bal_pos,
            "other": bal_neg,
            "negatives_dropped": nat_neg - bal_neg,
            "posts_kept": len({r["post_id"] for r in bal}),
            "posts_in_natural_train": len({r["post_id"] for r in nat}),
        },
        "dev_rows": len(dev),
        "test_rows": len(test),
        "dev_test_policy": "unchanged natural prior",
        "caveat": "Synthetic fixture only.",
    }


def write_synthetic_zip(
    zip_path: Path,
    splits: dict[str, list[dict[str, str]]] | None = None,
    *,
    manifest_override: dict[str, Any] | None = None,
    prefix: str = "training/",
) -> Path:
    data = splits if splits is not None else build_synthetic_split_rows()
    manifest = manifest_override if manifest_override is not None else build_manifest(data)
    with zipfile.ZipFile(zip_path, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        if prefix:
            zf.writestr(prefix, b"")
        zf.writestr(f"{prefix}train_natural.csv", _rows_to_csv_bytes(data["train_natural"]))
        zf.writestr(f"{prefix}train_balanced.csv", _rows_to_csv_bytes(data["train_balanced"]))
        zf.writestr(f"{prefix}dev.csv", _rows_to_csv_bytes(data["dev"]))
        zf.writestr(f"{prefix}test.csv", _rows_to_csv_bytes(data["test"]))
        zf.writestr(f"{prefix}manifest.json", json.dumps(manifest, indent=2).encode("utf-8"))
        zf.writestr(f"{prefix}README.md", b"# Synthetic bundle\n")
        zf.writestr(f"{prefix}load_example.py", b"# Synthetic example\n")
    return zip_path


def write_synthetic_dir(
    dir_path: Path,
    splits: dict[str, list[dict[str, str]]] | None = None,
    *,
    manifest_override: dict[str, Any] | None = None,
) -> Path:
    data = splits if splits is not None else build_synthetic_split_rows()
    manifest = manifest_override if manifest_override is not None else build_manifest(data)
    dir_path.mkdir(parents=True, exist_ok=True)
    (dir_path / "train_natural.csv").write_bytes(_rows_to_csv_bytes(data["train_natural"]))
    (dir_path / "train_balanced.csv").write_bytes(_rows_to_csv_bytes(data["train_balanced"]))
    (dir_path / "dev.csv").write_bytes(_rows_to_csv_bytes(data["dev"]))
    (dir_path / "test.csv").write_bytes(_rows_to_csv_bytes(data["test"]))
    (dir_path / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return dir_path


@pytest.fixture()
def synthetic_zip(tmp_path: Path) -> Path:
    return write_synthetic_zip(tmp_path / "synthetic_training.zip")


@pytest.fixture()
def synthetic_dir(tmp_path: Path) -> Path:
    return write_synthetic_dir(tmp_path / "synthetic_training_dir")
