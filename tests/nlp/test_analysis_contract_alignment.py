"""Cross-component contract alignment tests between civiclens_nlp.predict and analysis-contract.ts v1."""

from __future__ import annotations

import copy
import hashlib
import math
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from civiclens_nlp.artifacts import load_checkpoint, save_checkpoint
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.loader import load_training_bundle
from civiclens_nlp.normalize import normalize_and_scrub
from civiclens_nlp.predict import (
    ContractValidationError,
    analyze_batch_with_checkpoint,
)
from civiclens_nlp.topics import TopicConfig, discover_topics
from civiclens_nlp.train import train_and_evaluate_dev

from .synthetic_fixtures import SyntheticReleaseArtifact, make_collection_batch

REPO_ROOT = Path(__file__).resolve().parents[2]
TS_CONTRACT_PATH = REPO_ROOT / "components" / "chrome-extension" / "app" / "analysis-contract.ts"


def validate_v1_analysis_result(result: dict[str, Any], request: dict[str, Any]) -> str | None:
    """Strict Python mirror of `validateAnalysisResult` in `analysis-contract.ts` v1."""
    if not isinstance(result, dict) or result.get("schemaVersion") != 1:
        return "Unsupported analysis result version."
    pv = result.get("providerVersion")
    if not isinstance(pv, str) or not pv.strip():
        return "Missing analysis provider version."
    if result.get("source") not in {"model", "synthetic_demo", "none"}:
        return "Unsupported analysis source."
    if result.get("status") not in {"complete", "failed", "unavailable"}:
        return "Unsupported analysis status."
    if result.get("postRef") != request["batch"].get("postRef"):
        return "Analysis post reference does not match the batch."
    scope = result.get("scope")
    if not isinstance(scope, dict) or scope.get("includeRepliesInAnalysis") is not request["scope"]["includeRepliesInAnalysis"]:
        return "Analysis reply scope does not match the request."
    if result["source"] == "synthetic_demo" and not request.get("fixtureId"):
        return "Synthetic demonstration results cannot be applied to live Facebook collections."
    if result["source"] == "none" and result["status"] == "complete":
        return "Complete analysis must come from a provider."

    caps = result.get("capabilities")
    if (
        not isinstance(caps, dict)
        or not isinstance(caps.get("supportsConfidence"), bool)
        or not isinstance(caps.get("confidenceCalibrated"), bool)
    ):
        return "Malformed analysis capability flags."
    if caps["confidenceCalibrated"] and not caps["supportsConfidence"]:
        return "Calibrated confidence cannot be enabled when confidence scores are unsupported."

    classifications = result.get("classifications")
    if not isinstance(classifications, list):
        return "Malformed classifications list."

    topics = result.get("topics")
    if (
        not isinstance(topics, dict)
        or topics.get("status") not in ("available", "insufficient_input", "failed", "unavailable")
        or not isinstance(topics.get("overlappingAssignments"), bool)
        or not isinstance(topics.get("items"), list)
        or not isinstance(topics.get("unassignedCommentRefs"), list)
    ):
        return "Malformed topic analysis payload."

    counts = result.get("counts")
    if not isinstance(counts, dict):
        return "Invalid analysis count fields."
    for key in ("collected", "analyzed", "actionable", "other", "excludedByScope", "unprocessed"):
        val = counts.get(key)
        if isinstance(val, bool) or not isinstance(val, int) or val < 0:
            return f"Invalid non-negative integer count: {key}"

    if counts["collected"] != request["batch"]["coverage"]["collected"]:
        return "Collected count does not match the input batch."
    if counts["actionable"] + counts["other"] != counts["analyzed"]:
        return "Actionable plus other must equal analyzed."
    if counts["analyzed"] + counts["excludedByScope"] + counts["unprocessed"] != counts["collected"]:
        return "Analyzed, excluded, and unprocessed counts must sum to collected."

    expected_rate = (counts["actionable"] / counts["analyzed"]) if counts["analyzed"] > 0 else None
    actual_rate = counts.get("actionableRate")
    if expected_rate is None:
        if actual_rate is not None:
            return "Actionable rate must be null when analyzed is zero."
    elif (
        isinstance(actual_rate, bool)
        or not isinstance(actual_rate, (int, float))
        or not math.isfinite(actual_rate)
        or abs(actual_rate - expected_rate) > 1e-6
    ):
        return "Actionable rate must equal actionable / analyzed."

    if result["status"] != "complete":
        if (
            counts["analyzed"] != 0
            or len(classifications) != 0
            or len(topics["items"]) != 0
            or len(topics["unassignedCommentRefs"]) != 0
            or topics["status"] == "available"
        ):
            return "Failed or unavailable analysis must not expose classification counts or topics."
        issue = result.get("issue")
        if (
            not isinstance(issue, dict)
            or not isinstance(issue.get("code"), str)
            or not issue["code"].strip()
            or not isinstance(issue.get("message"), str)
            or not issue["message"].strip()
        ):
            return "Failed or unavailable analysis must include a user-safe issue."
        return None

    batch_comments = request["batch"]["comments"]
    batch_by_ref = {c["commentRef"]: c for c in batch_comments}
    expected_excluded = (
        0
        if request["scope"]["includeRepliesInAnalysis"]
        else sum(1 for c in batch_comments if c["kind"] == "reply")
    )
    if counts["excludedByScope"] != expected_excluded:
        return "Excluded-by-scope count does not match reply analysis scope."

    seen_refs: set[str] = set()
    actionable_refs: set[str] = set()
    actionable_count = 0
    other_count = 0
    for item in classifications:
        if not isinstance(item, dict) or not isinstance(item.get("commentRef"), str):
            return "Malformed classification entry."
        ref = item["commentRef"]
        src = batch_by_ref.get(ref)
        if src is None:
            return f"Unknown commentRef {ref}"
        if ref in seen_refs:
            return f"Duplicate classification {ref}"
        if not request["scope"]["includeRepliesInAnalysis"] and src["kind"] == "reply":
            return f"Excluded reply {ref} classified"
        label = item.get("label")
        if label not in ("actionable", "other"):
            return f"Invalid label {label}"
        if "confidence" in item and item["confidence"] is not None:
            conf = item["confidence"]
            if (
                not caps["supportsConfidence"]
                or isinstance(conf, bool)
                or not isinstance(conf, (int, float))
                or not math.isfinite(conf)
                or conf < 0.0
                or conf > 1.0
            ):
                return f"Invalid confidence {conf}"
        seen_refs.add(ref)
        if label == "actionable":
            actionable_count += 1
            actionable_refs.add(ref)
        else:
            other_count += 1

    if len(seen_refs) != counts["analyzed"] or actionable_count != counts["actionable"] or other_count != counts["other"]:
        return "Classification records do not reconcile with summary counts."

    if topics["status"] != "available":
        if len(topics["items"]) != 0:
            return "Unavailable topic analysis must not include topic groups."
        if not isinstance(topics.get("reason"), str) or not topics["reason"].strip():
            return "Unavailable topic analysis must provide a reason."
        seen_unassigned: set[str] = set()
        for ref in topics["unassignedCommentRefs"]:
            if not isinstance(ref, str) or ref not in actionable_refs or ref in seen_unassigned:
                return f"Invalid unassigned ref {ref}"
            seen_unassigned.add(ref)
        return None

    if "reason" in topics:
        return "Available topic analysis must omit reason."
    if actionable_count == 0 or len(topics["items"]) == 0:
        return "Available topics require at least one actionable suggestion and topic group."

    topic_ids: set[str] = set()
    assigned_refs: set[str] = set()
    for topic in topics["items"]:
        if not isinstance(topic, dict):
            return "Invalid or duplicate topic definition."
        topic_id = topic.get("topicId")
        label = topic.get("label")
        if (
            not isinstance(topic_id, str)
            or not topic_id.strip()
            or topic_id in topic_ids
            or not isinstance(label, str)
            or not label.strip()
        ):
            return "Invalid or duplicate topic definition."
        keywords = topic.get("keywords")
        comment_refs = topic.get("commentRefs")
        if (
            not isinstance(keywords, list)
            or not keywords
            or not all(isinstance(kw, str) and kw.strip() for kw in keywords)
            or not isinstance(comment_refs, list)
            or not comment_refs
        ):
            return f"Topic {topic_id} must include valid keywords and supporting comments."
        topic_ids.add(topic_id)
        local_refs: set[str] = set()
        for ref in comment_refs:
            if not isinstance(ref, str) or ref not in actionable_refs:
                return f"Topic {topic_id} references non-actionable comment {ref}."
            if ref in local_refs:
                return f"Topic {topic_id} repeats comment {ref}."
            if not topics["overlappingAssignments"] and ref in assigned_refs:
                return f"Non-overlapping topics cannot repeat comment {ref}."
            local_refs.add(ref)
            assigned_refs.add(ref)

    unassigned_set: set[str] = set()
    for ref in topics["unassignedCommentRefs"]:
        if (
            not isinstance(ref, str)
            or ref not in actionable_refs
            or ref in assigned_refs
            or ref in unassigned_set
        ):
            return f"Invalid unassigned actionable reference {ref}."
        unassigned_set.add(ref)

    if len(assigned_refs) + len(unassigned_set) != len(actionable_refs):
        return "Assigned plus unassigned topic references must cover all actionable suggestions."
    return None


def test_typescript_analysis_contract_v1_symbols_remain_synced() -> None:
    """Guard against silent drift in `components/chrome-extension/app/analysis-contract.ts`."""
    assert TS_CONTRACT_PATH.is_file(), f"Missing contract file: {TS_CONTRACT_PATH}"
    ts_source = TS_CONTRACT_PATH.read_text(encoding="utf-8")
    required_contract_tokens = (
        "export type ClassificationLabel = 'actionable' | 'other';",
        "export type AnalysisSource = 'model' | 'synthetic_demo' | 'none';",
        "export type AnalysisStatus = 'complete' | 'failed' | 'unavailable';",
        "export type TopicAvailability = 'available' | 'insufficient_input' | 'failed' | 'unavailable';",
        "export interface DiscoveredTopic {",
        "export interface TopicAnalysis {",
        "includeRepliesInAnalysis: boolean;",
        "supportsConfidence: boolean;",
        "confidenceCalibrated: boolean;",
        "excludedByScope: number;",
        "actionableRate: number | null;",
        "unassignedCommentRefs: string[];",
        "export function validateAnalysisResult(",
    )
    for token in required_contract_tokens:
        assert token in ts_source, f"Expected v1 contract token missing from analysis-contract.ts: {token}"


def test_predict_output_satisfies_v1_contract_across_cross_component_scenarios(
    qa_release_zip: SyntheticReleaseArtifact,
    tmp_path: Path,
) -> None:
    bundle = load_training_bundle(qa_release_zip.zip_path, allow_test=False)

    # Logistic regression checkpoint trained on balanced synthetic view.
    logreg_cfg = ExperimentConfig(
        experiment_id="QA-CONTRACT-LR",
        train_view="train_balanced",
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(model_type="logreg", c_value=1.0),
    )
    logreg_run = train_and_evaluate_dev(bundle, logreg_cfg)
    save_checkpoint(logreg_run, tmp_path / "lr_ckpt", allow_inside_repo=False)
    lr_ckpt = load_checkpoint(tmp_path / "lr_ckpt", verify_sha256=True)

    # Majority checkpoint trained on natural synthetic view (guarantees zero actionable).
    maj_cfg = ExperimentConfig(
        experiment_id="QA-CONTRACT-MAJ",
        train_view="train_natural",
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(min_df=1, max_df=1.0),
        model=ModelConfig(model_type="majority"),
    )
    maj_run = train_and_evaluate_dev(bundle, maj_cfg)
    save_checkpoint(maj_run, tmp_path / "maj_ckpt", allow_inside_repo=False)
    maj_ckpt = load_checkpoint(tmp_path / "maj_ckpt", verify_sha256=True)

    # Scenario 1: Partial one-post batch with top-level, reply, and orphan reply.
    partial_batch = make_collection_batch(
        status="partial",
        include_replies_in_collection=True,
        comments=[
            {
                "commentRef": "c1",
                "parentRef": None,
                "kind": "top_level",
                "text": "Please patch the pothole https://qa.example.invalid/202699 Sir Juan 🙏",
            },
            {
                "commentRef": "c2",
                "parentRef": None,
                "kind": "top_level",
                "text": "Salamat po sa malinaw na abiso!",
            },
            {
                "commentRef": "c3",
                "parentRef": "c1",
                "kind": "reply",
                "text": "Please inspect the canal too.",
            },
            {
                "commentRef": "c4",
                "parentRef": None,
                "kind": "reply",
                "text": "Noted po salamat!",
            },
        ],
        issues=[{"code": "collection_stalled", "message": "Synthetic partial stop."}],
    )

    # Default scope: includeRepliesInAnalysis=False excludes both replies (including orphan reply).
    req_top_only = {
        "schemaVersion": 1,
        "batch": partial_batch,
        "scope": {"includeRepliesInAnalysis": False},
    }
    res_top_only = analyze_batch_with_checkpoint(req_top_only, lr_ckpt)
    assert validate_v1_analysis_result(res_top_only, req_top_only) is None
    assert res_top_only["capabilities"] == {"supportsConfidence": True, "confidenceCalibrated": False}
    assert res_top_only["counts"]["excludedByScope"] == 2
    assert res_top_only["counts"]["analyzed"] == 2
    assert [c["commentRef"] for c in res_top_only["classifications"]] == ["c1", "c2"]

    # Opt-in reply scope: all 4 classified.
    req_with_replies = {
        "schemaVersion": 1,
        "batch": partial_batch,
        "scope": {"includeRepliesInAnalysis": True},
    }
    res_with_replies = analyze_batch_with_checkpoint(req_with_replies, lr_ckpt)
    assert validate_v1_analysis_result(res_with_replies, req_with_replies) is None
    assert res_with_replies["counts"]["excludedByScope"] == 0
    assert res_with_replies["counts"]["analyzed"] == 4

    # Scenario 2: Successful analysis with zero actionable comments.
    req_zero_act = {
        "schemaVersion": 1,
        "batch": partial_batch,
        "scope": {"includeRepliesInAnalysis": False},
    }
    res_zero_act = analyze_batch_with_checkpoint(req_zero_act, maj_ckpt)
    assert validate_v1_analysis_result(res_zero_act, req_zero_act) is None
    assert res_zero_act["counts"]["actionable"] == 0
    assert res_zero_act["counts"]["actionableRate"] == 0.0
    assert res_zero_act["topics"]["status"] == "unavailable"
    assert res_zero_act["topics"]["items"] == []
    assert res_zero_act["topics"]["unassignedCommentRefs"] == []

    # Scenario 3: All comments excluded by reply scope -> analyzed=0, actionableRate=None.
    replies_only_batch = make_collection_batch(
        status="complete",
        include_replies_in_collection=True,
        comments=[
            {"commentRef": "r1", "parentRef": None, "kind": "reply", "text": "Salamat po!"},
            {"commentRef": "r2", "parentRef": None, "kind": "reply", "text": "Please check!"},
        ],
    )
    req_zero_analyzed = {
        "schemaVersion": 1,
        "batch": replies_only_batch,
        "scope": {"includeRepliesInAnalysis": False},
    }
    res_zero_analyzed = analyze_batch_with_checkpoint(req_zero_analyzed, lr_ckpt)
    assert validate_v1_analysis_result(res_zero_analyzed, req_zero_analyzed) is None
    assert res_zero_analyzed["counts"]["analyzed"] == 0
    assert res_zero_analyzed["counts"]["excludedByScope"] == 2
    assert res_zero_analyzed["counts"]["actionableRate"] is None

    # Scenario 4: Zero-width-only comment becomes empty after normalization -> unprocessed=1.
    zw_batch = make_collection_batch(
        status="complete",
        include_replies_in_collection=False,
        comments=[
            {"commentRef": "z1", "parentRef": None, "kind": "top_level", "text": "\u200B\uFEFF"},
            {"commentRef": "z2", "parentRef": None, "kind": "top_level", "text": "Please repair road."},
        ],
    )
    req_zw = {"schemaVersion": 1, "batch": zw_batch, "scope": {"includeRepliesInAnalysis": False}}
    res_zw = analyze_batch_with_checkpoint(req_zw, lr_ckpt)
    assert validate_v1_analysis_result(res_zw, req_zw) is None
    assert res_zw["counts"]["collected"] == 2
    assert res_zw["counts"]["analyzed"] == 1
    assert res_zw["counts"]["unprocessed"] == 1

    # Scenario 5: Raw DOM text vs pre-normalized `already_normalized=True` parity.
    raw_text = "Please patch pothole https://qa.example.invalid/case/202699 Sir Juan 🙏"
    raw_batch = make_collection_batch(
        status="complete",
        include_replies_in_collection=False,
        comments=[{"commentRef": "p1", "parentRef": None, "kind": "top_level", "text": raw_text}],
    )
    norm_batch = make_collection_batch(
        status="complete",
        include_replies_in_collection=False,
        comments=[
            {
                "commentRef": "p1",
                "parentRef": None,
                "kind": "top_level",
                "text": normalize_and_scrub(raw_text),
            }
        ],
    )
    res_raw = analyze_batch_with_checkpoint(
        {"schemaVersion": 1, "batch": raw_batch, "scope": {"includeRepliesInAnalysis": False}},
        lr_ckpt,
        already_normalized=False,
    )
    res_norm = analyze_batch_with_checkpoint(
        {"schemaVersion": 1, "batch": norm_batch, "scope": {"includeRepliesInAnalysis": False}},
        lr_ckpt,
        already_normalized=True,
    )
    assert res_raw["classifications"] == res_norm["classifications"]

    # Scenario 6: Denied/failed or malformed collection batches fail closed.
    bad_requests = [
        {
            "schemaVersion": 1,
            "batch": make_collection_batch(status="failed", comments=[]),
            "scope": {"includeRepliesInAnalysis": False},
        },
        {
            "schemaVersion": 2,
            "batch": partial_batch,
            "scope": {"includeRepliesInAnalysis": False},
        },
        {
            "schemaVersion": 1,
            "batch": partial_batch,
            "scope": {"includeRepliesInAnalysis": "false"},
        },
        {
            "schemaVersion": 1,
            "batch": make_collection_batch(
                status="complete",
                comments=[
                    {"commentRef": "dup", "parentRef": None, "kind": "top_level", "text": "One"},
                    {"commentRef": "dup", "parentRef": None, "kind": "top_level", "text": "Two"},
                ],
            ),
            "scope": {"includeRepliesInAnalysis": False},
        },
    ]
    for bad_req in bad_requests:
        with pytest.raises(ContractValidationError):
            analyze_batch_with_checkpoint(bad_req, lr_ckpt)


class _DeterministicCivicTopicEmbedder:
    """Offline deterministic embedder for cross-component topic contract alignment tests."""

    _CUES: tuple[tuple[str, ...], ...] = (
        ("drainage", "kanal", "canal", "baha", "flood", "flooding", "culvert", "gutter"),
        ("streetlight", "ilaw", "poste", "lamp", "madilim", "pundido", "bulb", "dark"),
    )

    def __init__(self, dim: int = 64) -> None:
        self.dim = dim

    @staticmethod
    def _unit_jitter(seed_text: str, dim: int) -> np.ndarray:
        digest = hashlib.sha256(seed_text.encode("utf-8")).digest()
        rng = np.random.default_rng(int.from_bytes(digest[:8], "little"))
        vec = rng.normal(0.0, 1.0, size=dim)
        return vec / np.linalg.norm(vec)

    def embed(self, texts: Sequence[str]) -> np.ndarray:
        rows: list[np.ndarray] = []
        for text in texts:
            lowered = text.lower()
            matched = [
                idx
                for idx, cues in enumerate(self._CUES)
                if any(cue in lowered for cue in cues)
            ]
            if matched:
                base = np.zeros(self.dim, dtype=np.float64)
                for idx in matched:
                    base[idx] += 1.0
                jitter = self._unit_jitter(f"align-jitter::{text}", self.dim)
                jitter[: len(self._CUES)] = 0.0
                vec = base + 0.20 * jitter
            else:
                vec = self._unit_jitter(f"align-outlier::{text}", self.dim)
                vec[: len(self._CUES)] = 0.0
            rows.append(vec / np.linalg.norm(vec))
        return np.vstack(rows)


def test_discover_topics_available_output_aligns_with_v1_analysis_contract() -> None:
    """Use fixed synthetic classifications so contract checks require no classifier training."""
    # Strictly invented bilingual civic comments across two themes + outliers + other + excluded replies.
    comments = [
        {"commentRef": "d1", "parentRef": None, "kind": "top_level", "text": "Please patch and unclog the drainage canal along Zone 1 before heavy flooding."},
        {"commentRef": "d2", "parentRef": None, "kind": "top_level", "text": "Pakiayos po ang baradong kanal at sirang drainage culvert sa Barangay Uno."},
        {"commentRef": "d3", "parentRef": None, "kind": "top_level", "text": "Kindly dredge the blocked drainage gutter near the public market to stop flooding."},
        {"commentRef": "d4", "parentRef": None, "kind": "top_level", "text": "Please inspect the clogged storm drainage canal beside North Diversion Avenue."},
        {"commentRef": "d5", "parentRef": None, "kind": "top_level", "text": "Paki-check po ang baradong kanal at baha sa tapat ng school entrance."},
        {"commentRef": "d6", "parentRef": None, "kind": "top_level", "text": "Please repair the damaged drainage grate and flooded canal along Mabini road."},
        {"commentRef": "s1", "parentRef": None, "kind": "top_level", "text": "Please repair the busted streetlight bulb along the main market crosswalk."},
        {"commentRef": "s2", "parentRef": None, "kind": "top_level", "text": "Pakiayos po ang pundido na streetlight ilaw sa poste malapit sa library."},
        {"commentRef": "s3", "parentRef": None, "kind": "top_level", "text": "Kindly install a working streetlight lamp beside the dark pedestrian footbridge."},
        {"commentRef": "s4", "parentRef": None, "kind": "top_level", "text": "Please replace the broken streetlight fixture along Zone 2 where it is dark."},
        {"commentRef": "s5", "parentRef": None, "kind": "top_level", "text": "Paki-check po ang madilim na poste at sirang streetlight sa kanto ng klinika."},
        {"commentRef": "s6", "parentRef": None, "kind": "top_level", "text": "Kindly restore the busted streetlight lamp post near the barangay clinic."},
        {"commentRef": "o1", "parentRef": None, "kind": "top_level", "text": "Please repaint the faded chess tables inside the heritage museum courtyard."},
        {"commentRef": "o2", "parentRef": None, "kind": "top_level", "text": "Kindly calibrate the public weighing scale inside the wet market entrance."},
        {"commentRef": "n1", "parentRef": None, "kind": "top_level", "text": "Salamat po sa malinaw na abiso sa mga motorista."},
        {"commentRef": "n2", "parentRef": None, "kind": "top_level", "text": "Thank you for sharing the bulletin update today."},
        {"commentRef": "r1", "parentRef": "d1", "kind": "reply", "text": "Please inspect the drainage canal near the bridge too."},
        {"commentRef": "r2", "parentRef": "n1", "kind": "reply", "text": "Noted po salamat!"},
    ]
    for records, expected in ((comments, "available"), (comments[:4], "insufficient_input")):
        batch = make_collection_batch(
            status="complete", include_replies_in_collection=True, comments=records,
        )
        scope = {"includeRepliesInAnalysis": False}
        req = {"schemaVersion": 1, "batch": batch, "scope": scope}
        classifications = [
            {"commentRef": c["commentRef"], "label": "other" if c["commentRef"] in {"n1", "n2"} else "actionable"}
            for c in records if c["kind"] == "top_level"
        ]
        texts = {c["commentRef"]: c["text"] for c in records}
        pairs = [
            (c["commentRef"], texts[c["commentRef"]])
            for c in classifications if c["label"] == "actionable"
        ]
        discovered = discover_topics(
            pairs, config=TopicConfig(min_actionable=10), embedder=_DeterministicCivicTopicEmbedder(),
        )
        assert discovered["status"] == expected
        if expected == "available":
            assert "reason" not in discovered
            assert discovered["overlappingAssignments"] is False
            assert len(discovered["items"]) == 2
        analyzed = len(classifications)
        result = {
            "schemaVersion": 1, "postRef": batch["postRef"], "scope": scope,
            "source": "model", "providerVersion": "synthetic-contract-test", "status": "complete",
            "capabilities": {"supportsConfidence": False, "confidenceCalibrated": False},
            "counts": {
                "collected": len(records), "analyzed": analyzed, "actionable": len(pairs),
                "other": analyzed - len(pairs), "excludedByScope": len(records) - analyzed,
                "unprocessed": 0, "actionableRate": len(pairs) / analyzed,
            },
            "classifications": classifications, "topics": discovered,
        }
        assert validate_v1_analysis_result(result, req) is None


def test_v1_validator_rejects_invalid_available_topic_payloads() -> None:
    """Verify `validate_v1_analysis_result` mirrors full `analysis-contract.ts` topic invariants."""
    comments = [
        {"commentRef": "a1", "parentRef": None, "kind": "top_level", "text": "Please clear the clogged drainage canal."},
        {"commentRef": "a2", "parentRef": None, "kind": "top_level", "text": "Kindly fix the flooded culvert drain."},
        {"commentRef": "a3", "parentRef": None, "kind": "top_level", "text": "Please repair the busted streetlight bulb."},
        {"commentRef": "a4", "parentRef": None, "kind": "top_level", "text": "Kindly repaint the library reading tables."},
        {"commentRef": "o1", "parentRef": None, "kind": "top_level", "text": "Salamat po sa maagang abiso!"},
        {"commentRef": "r1", "parentRef": "a1", "kind": "reply", "text": "Please check the side gutter too."},
    ]
    batch = make_collection_batch(
        status="complete",
        include_replies_in_collection=True,
        comments=comments,
    )
    request = {
        "schemaVersion": 1,
        "batch": batch,
        "scope": {"includeRepliesInAnalysis": False},
    }
    valid_result: dict[str, Any] = {
        "schemaVersion": 1,
        "postRef": batch["postRef"],
        "source": "model",
        "providerVersion": "civiclens-nlp-synthetic-test",
        "scope": {"includeRepliesInAnalysis": False},
        "capabilities": {"supportsConfidence": True, "confidenceCalibrated": True},
        "status": "complete",
        "counts": {
            "collected": 6,
            "analyzed": 5,
            "actionable": 4,
            "other": 1,
            "excludedByScope": 1,
            "unprocessed": 0,
            "actionableRate": 4 / 5,
        },
        "classifications": [
            {"commentRef": "a1", "label": "actionable", "confidence": 0.91},
            {"commentRef": "a2", "label": "actionable", "confidence": 0.88},
            {"commentRef": "a3", "label": "actionable", "confidence": 0.85},
            {"commentRef": "a4", "label": "actionable", "confidence": 0.72},
            {"commentRef": "o1", "label": "other", "confidence": 0.11},
        ],
        "topics": {
            "status": "available",
            "overlappingAssignments": False,
            "items": [
                {
                    "topicId": "topic-1",
                    "label": "drainage canal · culvert",
                    "keywords": ["drainage canal", "culvert"],
                    "commentRefs": ["a1", "a2"],
                },
                {
                    "topicId": "topic-2",
                    "label": "busted streetlight · bulb",
                    "keywords": ["busted streetlight", "bulb"],
                    "commentRefs": ["a3"],
                },
            ],
            "unassignedCommentRefs": ["a4"],
        },
    }

    assert validate_v1_analysis_result(valid_result, request) is None

    # Valid overlapping assignment case: ref shared across two topics while covering all actionable refs.
    valid_overlapping = copy.deepcopy(valid_result)
    valid_overlapping["topics"]["overlappingAssignments"] = True
    valid_overlapping["topics"]["items"][1]["commentRefs"] = ["a2", "a3"]
    assert validate_v1_analysis_result(valid_overlapping, request) is None

    def mutated(fn: Any) -> dict[str, Any]:
        clone = copy.deepcopy(valid_result)
        fn(clone)
        return clone

    invalid_cases: list[tuple[str, dict[str, Any]]] = [
        ("malformed status", mutated(lambda r: r["topics"].update(status=[]))),
        # Non-actionable references (other, excluded reply, unknown).
        (
            "non-actionable other ref in topic",
            mutated(lambda r: r["topics"]["items"][0]["commentRefs"].append("o1")),
        ),
        (
            "excluded reply ref in topic",
            mutated(lambda r: r["topics"]["items"][0]["commentRefs"].append("r1")),
        ),
        (
            "unknown ref in topic",
            mutated(lambda r: r["topics"]["items"][0]["commentRefs"].append("unknown-ref")),
        ),
        (
            "non-actionable ref in unassigned",
            mutated(lambda r: r["topics"]["unassignedCommentRefs"].append("o1")),
        ),
        # Missing actionable references (incomplete partition).
        (
            "missing actionable ref from unassigned",
            mutated(lambda r: r["topics"].__setitem__("unassignedCommentRefs", [])),
        ),
        (
            "missing actionable ref from items",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("commentRefs", ["a1"])),
        ),
        # Duplicate references (intra-topic, cross-topic non-overlapping, assigned+unassigned, duplicate unassigned).
        (
            "duplicate ref within same topic",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("commentRefs", ["a1", "a1", "a2"])),
        ),
        (
            "duplicate ref across non-overlapping topics",
            mutated(lambda r: r["topics"]["items"][1].__setitem__("commentRefs", ["a2", "a3"])),
        ),
        (
            "ref both assigned and unassigned",
            mutated(lambda r: r["topics"].__setitem__("unassignedCommentRefs", ["a1", "a4"])),
        ),
        (
            "duplicate ref in unassignedCommentRefs",
            mutated(lambda r: r["topics"].__setitem__("unassignedCommentRefs", ["a4", "a4"])),
        ),
        # Empty / blank / malformed keywords.
        (
            "empty keywords list",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("keywords", [])),
        ),
        (
            "blank keyword string",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("keywords", ["drainage", "   "])),
        ),
        (
            "non-string keyword",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("keywords", ["drainage", 42])),
        ),
        # Reason must be omitted when status == "available".
        (
            "reason present on available topics",
            mutated(lambda r: r["topics"].__setitem__("reason", "Topics discovered.")),
        ),
        (
            "None reason key present on available topics",
            mutated(lambda r: r["topics"].__setitem__("reason", None)),
        ),
        # Structural invariants: empty items, duplicate/blank topicId, blank label, empty commentRefs.
        (
            "empty items on available topics",
            mutated(
                lambda r: r["topics"].update(
                    {"items": [], "unassignedCommentRefs": ["a1", "a2", "a3", "a4"]}
                )
            ),
        ),
        (
            "duplicate topicId",
            mutated(lambda r: r["topics"]["items"][1].__setitem__("topicId", "topic-1")),
        ),
        (
            "blank topicId",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("topicId", "   ")),
        ),
        (
            "blank label",
            mutated(lambda r: r["topics"]["items"][0].__setitem__("label", "")),
        ),
        (
            "empty commentRefs",
            mutated(lambda r: r["topics"]["items"][1].__setitem__("commentRefs", [])),
        ),
        # Non-complete analysis status cannot expose available topics.
        (
            "failed analysis with available topics",
            mutated(
                lambda r: r.update(
                    {
                        "status": "failed",
                        "issue": {"code": "err", "message": "Failed"},
                    }
                )
            ),
        ),
    ]

    for case_name, bad_payload in invalid_cases:
        err = validate_v1_analysis_result(bad_payload, request)
        assert isinstance(err, str) and err.strip(), f"Expected validation error for: {case_name}"

    # Zero actionable comments with topics.status == "available" must be rejected.
    zero_actionable = copy.deepcopy(valid_result)
    zero_actionable["counts"].update({"actionable": 0, "other": 5, "actionableRate": 0.0})
    zero_actionable["classifications"] = [
        {**c, "label": "other", "confidence": 0.1} for c in zero_actionable["classifications"]
    ]
    assert validate_v1_analysis_result(zero_actionable, request) is not None
