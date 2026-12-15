"""Cross-component contract alignment tests between civiclens_nlp.predict and analysis-contract.ts v1."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import pytest

from civiclens_nlp.artifacts import load_checkpoint, save_checkpoint
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.loader import load_training_bundle
from civiclens_nlp.normalize import normalize_and_scrub
from civiclens_nlp.predict import (
    ContractValidationError,
    analyze_batch_with_checkpoint,
)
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
        or topics.get("status") not in {"available", "insufficient_input", "failed", "unavailable"}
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


def test_typescript_analysis_contract_v1_symbols_remain_synced() -> None:
    """Guard against silent drift in `components/chrome-extension/app/analysis-contract.ts`."""
    assert TS_CONTRACT_PATH.is_file(), f"Missing contract file: {TS_CONTRACT_PATH}"
    ts_source = TS_CONTRACT_PATH.read_text(encoding="utf-8")
    required_contract_tokens = (
        "export type ClassificationLabel = 'actionable' | 'other';",
        "export type AnalysisSource = 'model' | 'synthetic_demo' | 'none';",
        "export type AnalysisStatus = 'complete' | 'failed' | 'unavailable';",
        "export type TopicAvailability = 'available' | 'insufficient_input' | 'failed' | 'unavailable';",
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
