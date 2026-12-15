"""Pure batch inference mapper aligned with CivicLens analysis-contract.ts v1."""

from __future__ import annotations

from typing import Any

from .artifacts import LoadedCheckpoint
from .normalize import normalize_for_inference
from .schema import LABEL_TO_STR
from .train import predict_with_threshold


class ContractValidationError(ValueError):
    """Raised when an incoming v1 AnalysisRequest payload violates contract invariants."""


def _validate_analysis_request(request: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    if not isinstance(request, dict) or request.get("schemaVersion") != 1:
        raise ContractValidationError("Unsupported analysis request version (expected 1).")

    batch = request.get("batch")
    if not isinstance(batch, dict) or batch.get("schemaVersion") != 1:
        raise ContractValidationError("Invalid collection batch version (expected 1).")
    if batch.get("status") not in ("complete", "partial"):
        raise ContractValidationError("Analysis requires a complete or partial collection batch.")

    post_ref = batch.get("postRef")
    if post_ref is not None and (not isinstance(post_ref, str) or not post_ref.strip()):
        raise ContractValidationError("Invalid post reference.")

    comments = batch.get("comments")
    coverage = batch.get("coverage")
    if not isinstance(comments, list) or not isinstance(coverage, dict):
        raise ContractValidationError("Malformed collection batch payload.")
    if len(comments) != coverage.get("collected"):
        raise ContractValidationError("Collection batch count mismatch.")

    scope = request.get("scope")
    if not isinstance(scope, dict) or not isinstance(scope.get("includeRepliesInAnalysis"), bool):
        raise ContractValidationError("Invalid reply analysis scope.")
    include_replies = bool(scope["includeRepliesInAnalysis"])

    seen_refs: set[str] = set()
    for comment in comments:
        if not isinstance(comment, dict):
            raise ContractValidationError("Malformed comment record in batch.")
        ref = comment.get("commentRef")
        text = comment.get("text")
        kind = comment.get("kind")
        if (
            not isinstance(ref, str)
            or not ref.strip()
            or ref in seen_refs
            or not isinstance(text, str)
            or not text.strip()
            or kind not in ("top_level", "reply")
        ):
            raise ContractValidationError("Invalid or duplicate analysis input comment.")
        seen_refs.add(ref)

    return batch, include_replies


def analyze_batch(
    request: dict[str, Any],
    *,
    pipeline: Any,
    provider_version: str,
    threshold: float = 0.5,
    already_normalized: bool = False,
    confidence_calibrated: bool = False,
) -> dict[str, Any]:
    """Classify a validated v1 comment batch and return a contract-compliant AnalysisResult.

    - Respects `scope.includeRepliesInAnalysis` (default `False`; never relabels
      excluded replies as top-level).
    - Applies `normalize_for_inference()` to raw collector DOM text so inference
      matches training normalization identically.
    - Propagates `capabilities.confidenceCalibrated` honestly (default `False`;
      `True` ONLY when leak-free natural-prevalence OOF calibration was fitted).
    - Leaves topic modeling `unavailable` with all actionable refs in `unassignedCommentRefs`.
    """
    batch, include_replies = _validate_analysis_request(request)
    comments: list[dict[str, Any]] = batch["comments"]
    collected = int(batch["coverage"]["collected"])

    eligible: list[dict[str, Any]] = []
    excluded_by_scope = 0
    for comment in comments:
        if not include_replies and comment["kind"] == "reply":
            excluded_by_scope += 1
        else:
            eligible.append(comment)

    classifications: list[dict[str, Any]] = []
    actionable_refs: list[str] = []
    unprocessed = 0

    if eligible:
        normalized_texts: list[str] = []
        processable: list[dict[str, Any]] = []
        for comment in eligible:
            norm = normalize_for_inference(
                comment["text"],
                already_normalized=already_normalized,
            )
            if not norm.strip():
                unprocessed += 1
            else:
                normalized_texts.append(norm)
                processable.append(comment)

        if processable:
            preds, probs = predict_with_threshold(
                pipeline,
                normalized_texts,
                threshold=threshold,
            )
            for comment, pred, prob in zip(processable, preds.tolist(), probs.tolist()):
                label_name = LABEL_TO_STR[int(pred)]
                ref = comment["commentRef"]
                classifications.append(
                    {
                        "commentRef": ref,
                        "label": label_name,
                        "confidence": round(float(prob), 6),
                    }
                )
                if label_name == "actionable":
                    actionable_refs.append(ref)

    analyzed = len(classifications)
    actionable = len(actionable_refs)
    other = analyzed - actionable
    actionable_rate = (actionable / analyzed) if analyzed > 0 else None

    return {
        "schemaVersion": 1,
        "postRef": batch.get("postRef"),
        "source": "model",
        "providerVersion": provider_version,
        "scope": {"includeRepliesInAnalysis": include_replies},
        "capabilities": {
            "supportsConfidence": True,
            "confidenceCalibrated": bool(confidence_calibrated),
        },
        "status": "complete",
        "counts": {
            "collected": collected,
            "analyzed": analyzed,
            "actionable": actionable,
            "other": other,
            "excludedByScope": excluded_by_scope,
            "unprocessed": unprocessed,
            "actionableRate": actionable_rate,
        },
        "classifications": classifications,
        "topics": {
            "status": "unavailable",
            "reason": (
                "Topic modeling is not yet enabled in the classification foundation."
            ),
            "overlappingAssignments": False,
            "items": [],
            "unassignedCommentRefs": actionable_refs,
        },
    }


def analyze_batch_with_checkpoint(
    request: dict[str, Any],
    checkpoint: LoadedCheckpoint,
    *,
    already_normalized: bool = False,
) -> dict[str, Any]:
    """Convenience wrapper running `analyze_batch` from a verified `LoadedCheckpoint`."""
    return analyze_batch(
        request,
        pipeline=checkpoint.pipeline,
        provider_version=checkpoint.provider_version,
        threshold=checkpoint.decision_threshold,
        already_normalized=already_normalized,
        confidence_calibrated=checkpoint.confidence_calibrated,
    )
