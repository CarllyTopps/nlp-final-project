"""Strictly invented shared synthetic fixtures for CivicLens NLP QA tests.

Zero live, restricted, or upstream corpus comments, IDs, URLs, or reviewer
records appear anywhere in this module. All texts, agencies, identifiers, and
domains (`*.example.invalid`) are fabricated solely for deterministic QA checks.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import random
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from civiclens_nlp.normalize import dedup_key, normalize_and_scrub, whitespace_token_count
from civiclens_nlp.schema import CONTRACT_COLUMNS, LABEL_TO_STR


@dataclass(frozen=True)
class SyntheticReleaseArtifact:
    """Paths and verified SHA-256 digests for a generated synthetic release ZIP."""

    zip_path: Path
    archive_sha256: str
    member_sha256: dict[str, str]
    splits: dict[str, list[dict[str, str]]]
    manifest: dict[str, Any]


def make_qa_row(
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
    post_text: str = "Synthetic civic notice regarding barangay infrastructure updates.",
    comment_text_norm: str | None = None,
    omit_optional_agency: bool = False,
    omit_post_text: bool = False,
) -> dict[str, str]:
    """Build one strictly invented 34-column contract row."""
    norm = comment_text_norm if comment_text_norm is not None else normalize_and_scrub(raw_text)
    url = post_url if post_url is not None else f"https://qa.example.invalid/{source_page}/posts/{post_id}"
    caption = "" if omit_post_text else post_text
    rule = "adjudicated" if adjudicated_by == "llm_adjudicator" else "request_marker + action_verb"
    conf = "1.0" if adjudicated_by == "llm_adjudicator" else "0.9"
    note = "synthetic qa rationale" if adjudicated_by == "llm_adjudicator" else ""

    row = {
        "comment_id": comment_id,
        "platform": "facebook",
        "source_page": source_page,
        "source_page_name": "" if omit_optional_agency else f"QA Agency {source_page.upper()}",
        "agency_id": source_page,
        "agency": "" if omit_optional_agency else f"QA Department {source_page.upper()}",
        "agency_abbr": "" if omit_optional_agency else source_page.upper(),
        "post_id": post_id,
        "post_url": url,
        "post_date": "2026-10-15",
        "post_text": caption,
        "comment_text": raw_text,
        "comment_text_norm": norm,
        "context_text_norm": f"[POST] {normalize_and_scrub(caption)}" if caption else "",
        "dedup_key": dedup_key(norm),
        "n_tokens": str(whitespace_token_count(norm)),
        "language": language,
        "label": str(label),
        "label_str": LABEL_TO_STR[label],
        "annotator_id": "QA_SYN_1",
        "label_2": "",
        "agreement": "",
        "adjudicated_by": adjudicated_by,
        "adjudication_note": note,
        "guideline_version": "v1.0",
        "source_snapshot": "qa_synthetic_snapshot_01",
        "collected_at": "2026-10-16T08:00:00Z",
        "pii_redacted": "true" if norm != raw_text else "false",
        "split": split,
        "verification": verification,
        "annotation_rule": rule,
        "annotation_evidence": "synthetic_qa_marker",
        "annotation_confidence": conf,
        "stratum": stratum,
    }
    assert tuple(row.keys()) == CONTRACT_COLUMNS
    return row


def build_qa_splits(*, seed: int = 42) -> dict[str, list[dict[str, str]]]:
    """Construct a clean, disjoint miniature synthetic corpus with realistic edge cases.

    Includes:
    - Filipino, English, and mixed Taglish comments.
    - Standalone Tagalog `"NA"` in `train_natural` (must not become NaN).
    - Optional blank metadata columns (`post_text`, `agency`, `adjudication_note`).
    - Unseen `source_page` in `dev` (`qa_dotr`) and `test` (`qa_dswd`).
    - Deterministic seed-42 `train_balanced` derived identically to upstream.
    """
    train_specs: list[tuple[str, str, str, str, int, str, str, bool, bool]] = [
        # (cid, pid, page, text, label, lang, adj, omit_agency, omit_post_text)
        # Actionable (label=1): 8 rows across 4 posts
        ("qa_tr_01", "qa_p_tr1", "qa_dpwh", "Please patch the deep pothole along North Diversion Avenue before rains.", 1, "eng", "llm_adjudicator", False, False),
        ("qa_tr_02", "qa_p_tr1", "qa_dpwh", "Pakiayos po ang sirang tulay at kanal sa Barangay Uno.", 1, "fil", "llm_adjudicator", True, False),
        ("qa_tr_03", "qa_p_tr2", "qa_deped", "Sana po magdagdag ng reading tables sa public library ng paaralan.", 1, "mixed", "llm_adjudicator", False, True),
        ("qa_tr_04", "qa_p_tr2", "qa_deped", "Please assign crossing marshals near the campus crosswalk at dismissal.", 1, "eng", "auto_annotator", False, False),
        ("qa_tr_05", "qa_p_tr3", "qa_doh", "Paki-check po ang stock ng maintenance medicine sa health station.", 1, "mixed", "llm_adjudicator", False, False),
        ("qa_tr_06", "qa_p_tr3", "qa_doh", "Kindly open Saturday immunization hours for shift workers.", 1, "eng", "llm_adjudicator", True, True),
        ("qa_tr_07", "qa_p_tr4", "qa_dti", "Dapat maglagay ng public weighing scale sa wet market entrance.", 1, "mixed", "auto_annotator", False, False),
        ("qa_tr_08", "qa_p_tr4", "qa_dti", "Paki-inspect po ang price tags sa tindahan https://qa.example.invalid/ref/90012.", 1, "mixed", "llm_adjudicator", False, False),
        # Other (label=0): 16 rows across 8 posts (includes standalone Tagalog "NA")
        ("qa_tr_09", "qa_p_tr1", "qa_dpwh", "Salamat po sa malinaw na abiso sa mga motorista.", 0, "fil", "llm_adjudicator", False, False),
        ("qa_tr_10", "qa_p_tr1", "qa_dpwh", "Great progress team appreciate the transparent schedule.", 0, "eng", "auto_annotator", False, False),
        ("qa_tr_11", "qa_p_tr2", "qa_deped", "NA", 0, "fil", "llm_adjudicator", False, False),
        ("qa_tr_12", "qa_p_tr2", "qa_deped", "Maraming salamat po sa maagang anunsyo ng enrollment.", 0, "fil", "llm_adjudicator", True, False),
        ("qa_tr_13", "qa_p_tr3", "qa_doh", "Anong oras po magsisimula ang checkup bukas ng umaga?", 0, "mixed", "llm_adjudicator", False, True),
        ("qa_tr_14", "qa_p_tr3", "qa_doh", "Thank you for sharing the health bulletin today.", 0, "eng", "auto_annotator", False, False),
        ("qa_tr_15", "qa_p_tr4", "qa_dti", "Magkano po ang bagong presyo ng asukal ngayong buwan?", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_tr_16", "qa_p_tr4", "qa_dti", "Kudos sa mababait na personnel na tumulong sa amin.", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_tr_17", "qa_p_tr5", "qa_dpwh", "Grabe talaga ang bagal ng usad ng sasakyan kanina.", 0, "fil", "llm_adjudicator", False, False),
        ("qa_tr_18", "qa_p_tr5", "qa_dpwh", "Congrats po sa pagbubukas ng bagong overpass.", 0, "fil", "llm_adjudicator", False, False),
        ("qa_tr_19", "qa_p_tr5", "qa_dpwh", "Saan po banda ang detour papuntang lumang palengke?", 0, "fil", "llm_adjudicator", False, False),
        ("qa_tr_20", "qa_p_tr6", "qa_deped", "Noted po ang circular para sa susunod na semestre.", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_tr_21", "qa_p_tr6", "qa_deped", "Wonderful milestone for students and teachers alike.", 0, "eng", "llm_adjudicator", False, False),
        ("qa_tr_22", "qa_p_tr6", "qa_deped", "Kailan po lalabas ang resulta ng scholarship exam?", 0, "fil", "llm_adjudicator", False, False),
        ("qa_tr_23", "qa_p_tr7", "qa_doh", "Very informative infographic thank you for posting.", 0, "eng", "llm_adjudicator", False, False),
        ("qa_tr_24", "qa_p_tr8", "qa_dti", "Mabuhay po ang buong tanggapan sa maayos na serbisyo.", 0, "fil", "llm_adjudicator", False, False),
    ]

    dev_specs = [
        ("qa_dv_01", "qa_p_dv1", "qa_dpwh", "Please clear the blocked gutter and repair the curb near east plaza.", 1, "eng", "llm_adjudicator", False, False),
        ("qa_dv_02", "qa_p_dv2", "qa_deped", "Pakiayos po ang tumutulong bubong sa building dalawa.", 1, "fil", "llm_adjudicator", False, True),
        ("qa_dv_03", "qa_p_dv3", "qa_doh", "Kindly add afternoon pediatric slots at the district clinic.", 1, "eng", "auto_annotator", True, False),
        ("qa_dv_04", "qa_p_dv4", "qa_dotr", "Paki-install po ng malinaw na pedestrian signage sa bus bay.", 1, "mixed", "llm_adjudicator", False, False),
        ("qa_dv_05", "qa_p_dv1", "qa_dpwh", "Salamat po sa agarang abiso sa publiko.", 0, "fil", "llm_adjudicator", False, False),
        ("qa_dv_06", "qa_p_dv1", "qa_dpwh", "Appreciate the clear construction advisory.", 0, "eng", "auto_annotator", False, False),
        ("qa_dv_07", "qa_p_dv2", "qa_deped", "Kailan po ang orientation ng grade eleven?", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_dv_08", "qa_p_dv2", "qa_deped", "Congratulations po sa honor students ng distrito.", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_dv_09", "qa_p_dv3", "qa_doh", "Anong oras po sarado ang opisina tuwing Sabado?", 0, "fil", "llm_adjudicator", False, False),
        ("qa_dv_10", "qa_p_dv3", "qa_doh", "Good announcement thanks for the reminder.", 0, "eng", "llm_adjudicator", False, False),
        ("qa_dv_11", "qa_p_dv4", "qa_dotr", "Saan po ang sakayan ng modern jeepney rito?", 0, "fil", "llm_adjudicator", False, False),
        ("qa_dv_12", "qa_p_dv4", "qa_dotr", "Noted po salamat sa detalyadong paalala.", 0, "fil", "llm_adjudicator", False, False),
    ]

    test_specs = [
        ("qa_te_01", "qa_p_te1", "qa_dpwh", "Please repaint the faded lane markers beside the municipal overpass.", 1, "eng", "llm_adjudicator", False, False),
        ("qa_te_02", "qa_p_te2", "qa_doh", "Paki-supply po ng nebulizer kits sa barangay clinic.", 1, "mixed", "llm_adjudicator", False, False),
        ("qa_te_03", "qa_p_te3", "qa_dswd", "Kindly post clear payout schedules per barangay cluster.", 1, "eng", "llm_adjudicator", False, False),
        ("qa_te_04", "qa_p_te1", "qa_dpwh", "Salamat po sa patuloy na ulat sa proyekto.", 0, "fil", "llm_adjudicator", False, False),
        ("qa_te_05", "qa_p_te1", "qa_dpwh", "Nice update clear timeline for commuters.", 0, "eng", "llm_adjudicator", False, False),
        ("qa_te_06", "qa_p_te2", "qa_doh", "Magkano po ang sanitary permit renewal ngayong taon?", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_te_07", "qa_p_te2", "qa_doh", "Thanks for keeping families informed.", 0, "eng", "llm_adjudicator", False, False),
        ("qa_te_08", "qa_p_te3", "qa_dswd", "Kailan po ang susunod na registration caravan?", 0, "mixed", "llm_adjudicator", False, False),
        ("qa_te_09", "qa_p_te3", "qa_dswd", "Congratulations to the volunteer awardees.", 0, "eng", "llm_adjudicator", False, False),
    ]

    def _materialize(specs: list[tuple[str, str, str, str, int, str, str, bool, bool]], split: str) -> list[dict[str, str]]:
        return [
            make_qa_row(
                comment_id=cid,
                post_id=pid,
                source_page=pg,
                raw_text=txt,
                label=lab,
                split=split,
                language=lang,
                adjudicated_by=adj,
                omit_optional_agency=omit_ag,
                omit_post_text=omit_pt,
            )
            for cid, pid, pg, txt, lab, lang, adj, omit_ag, omit_pt in specs
        ]

    train_natural = _materialize(train_specs, "train")
    dev = _materialize(dev_specs, "dev")
    test = _materialize(test_specs, "test")
    train_balanced = derive_balanced_train(train_natural, seed=seed)

    return {
        "train_natural": train_natural,
        "train_balanced": train_balanced,
        "dev": dev,
        "test": test,
    }


def derive_balanced_train(
    train_natural: list[dict[str, str]],
    *,
    seed: int = 42,
) -> list[dict[str, str]]:
    """Reproduce deterministic 1:1 undersampling (`seed=42`, sorted by `(post_id, comment_id)`)."""
    pos_sorted = sorted((r for r in train_natural if r["label"] == "1"), key=lambda r: r["comment_id"])
    neg_sorted = sorted((r for r in train_natural if r["label"] == "0"), key=lambda r: r["comment_id"])
    rng = random.Random(seed)
    sampled_neg = rng.sample(neg_sorted, min(len(pos_sorted), len(neg_sorted)))
    return sorted(pos_sorted + sampled_neg, key=lambda r: (r["post_id"], r["comment_id"]))


def rows_to_csv_bytes(rows: list[dict[str, str]], *, lineterminator: str = "\n") -> bytes:
    """Serialize 34-column rows to deterministic UTF-8 CSV bytes."""
    buf = io.StringIO(newline="")
    writer = csv.DictWriter(buf, fieldnames=list(CONTRACT_COLUMNS), lineterminator=lineterminator)
    writer.writeheader()
    writer.writerows(rows)
    return buf.getvalue().encode("utf-8")


def build_qa_manifest(
    splits: dict[str, list[dict[str, str]]],
    *,
    seed: int = 42,
) -> dict[str, Any]:
    """Build a contract-compliant `manifest.json` matching `splits`."""
    nat = splits["train_natural"]
    bal = splits["train_balanced"]
    dev = splits["dev"]
    test = splits["test"]
    nat_pos = sum(1 for r in nat if r["label"] == "1")
    nat_neg = len(nat) - nat_pos
    bal_pos = sum(1 for r in bal if r["label"] == "1")
    bal_neg = len(bal) - bal_pos
    combined_bytes = rows_to_csv_bytes(nat + dev + test)

    return {
        "seed": seed,
        "source": "synthetic/qa_dataset_v2.csv",
        "source_sha256": hashlib.sha256(combined_bytes).hexdigest(),
        "authoritative": False,
        "purpose": "shared cross-component QA synthetic release",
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
        "caveat": "Strictly synthetic QA fixture; zero restricted corpus data.",
    }


def write_qa_release_zip(
    zip_path: Path,
    splits: dict[str, list[dict[str, str]]] | None = None,
    *,
    manifest_override: dict[str, Any] | None = None,
    prefix: str = "training/",
    raw_member_overrides: dict[str, bytes] | None = None,
) -> SyntheticReleaseArtifact:
    """Write a deterministic synthetic release ZIP and return verified SHA-256 digests."""
    data = splits if splits is not None else build_qa_splits()
    manifest = manifest_override if manifest_override is not None else build_qa_manifest(data)

    members: dict[str, bytes] = {
        "train_natural.csv": rows_to_csv_bytes(data["train_natural"]),
        "train_balanced.csv": rows_to_csv_bytes(data["train_balanced"]),
        "dev.csv": rows_to_csv_bytes(data["dev"]),
        "test.csv": rows_to_csv_bytes(data["test"]),
        "manifest.json": json.dumps(manifest, indent=2, sort_keys=True).encode("utf-8"),
        "README.md": b"# Synthetic QA Release\n\nStrictly invented fixture for CI.\n",
        "load_example.py": b"# Synthetic QA placeholder example.\n",
    }
    if raw_member_overrides:
        members.update(raw_member_overrides)

    with zipfile.ZipFile(zip_path, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        if prefix:
            zf.writestr(prefix, b"")
        for fname, blob in sorted(members.items()):
            zf.writestr(f"{prefix}{fname}", blob)

    archive_bytes = zip_path.read_bytes()
    return SyntheticReleaseArtifact(
        zip_path=zip_path,
        archive_sha256=hashlib.sha256(archive_bytes).hexdigest(),
        member_sha256={k: hashlib.sha256(v).hexdigest() for k, v in members.items()},
        splits=data,
        manifest=manifest,
    )


def write_qa_release_dir(
    dir_path: Path,
    splits: dict[str, list[dict[str, str]]] | None = None,
    *,
    manifest_override: dict[str, Any] | None = None,
    nested_training_dir: bool = False,
) -> Path:
    """Write a synthetic release to a temporary directory (flat or `training/` subfolder)."""
    data = splits if splits is not None else build_qa_splits()
    manifest = manifest_override if manifest_override is not None else build_qa_manifest(data)
    target = dir_path / "training" if nested_training_dir else dir_path
    target.mkdir(parents=True, exist_ok=True)
    (target / "train_natural.csv").write_bytes(rows_to_csv_bytes(data["train_natural"]))
    (target / "train_balanced.csv").write_bytes(rows_to_csv_bytes(data["train_balanced"]))
    (target / "dev.csv").write_bytes(rows_to_csv_bytes(data["dev"]))
    (target / "test.csv").write_bytes(rows_to_csv_bytes(data["test"]))
    (target / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
    return dir_path


def make_collection_batch(
    *,
    post_ref: str | None = "https://www.facebook.com/qa.synthetic.lgu/posts/5001",
    surface: str = "regular",
    status: str = "complete",
    comments: list[dict[str, Any]],
    include_replies_in_collection: bool = True,
    issues: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """Construct a v1 CollectionResult matching `components/facebook-collector/src/contracts.ts`."""
    reply_count = sum(1 for c in comments if c.get("kind") == "reply")
    top_count = len(comments) - reply_count
    return {
        "schemaVersion": 1,
        "postRef": post_ref,
        "surface": surface,
        "scope": {"includeReplies": include_replies_in_collection},
        "status": status,
        "comments": comments,
        "coverage": {
            "collected": len(comments),
            "reportedEligibleTotal": None,
            "duplicatesSuppressed": 0,
            "skippedCandidates": 0,
            "topLevel": {
                "state": "complete" if status == "complete" else "incomplete",
                "collected": top_count,
            },
            "replies": {
                "state": (
                    ("complete" if status == "complete" else "unknown")
                    if include_replies_in_collection
                    else "excluded"
                ),
                "collected": reply_count,
            },
        },
        "issues": issues or [],
    }
