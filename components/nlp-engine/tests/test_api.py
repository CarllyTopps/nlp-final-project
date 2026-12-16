"""Unit tests for the local loopback-only FastAPI/Uvicorn NLP inference service.

Uses strictly synthetic datasets and synthetic checkpoints (zero real/live data).
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi.testclient import TestClient

import civiclens_nlp
from civiclens_nlp import TopicConfig, api as api_module, discover_topics
from civiclens_nlp.api import (
    API_TOKEN_ENV_VAR,
    TOPICS_PROVIDER_VERSION,
    ServiceConfig,
    create_app,
    run_server,
)
from civiclens_nlp.artifacts import SavedArtifact, load_checkpoint, save_checkpoint
from civiclens_nlp.cli import main as cli_main
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.loader import ChecksumMismatchError, load_training_bundle
from civiclens_nlp.normalize import normalize_and_scrub
from civiclens_nlp.predict import analyze_batch_with_checkpoint
from civiclens_nlp.topics import EmbeddingProvider, TopicModelUnavailableError
from civiclens_nlp.train import train_and_evaluate_dev

TEST_TOKEN = "civiclens-synthetic-test-token-0123456789"
ALLOWED_EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


def _make_batch(
    comments: list[dict[str, Any]],
    *,
    status: str = "complete",
    include_replies_in_collection: bool = True,
    post_ref: str = "https://www.facebook.com/example/posts/1234567890",
) -> dict[str, Any]:
    top_level = sum(1 for c in comments if c.get("kind") == "top_level")
    replies = sum(1 for c in comments if c.get("kind") == "reply")
    return {
        "schemaVersion": 1,
        "postRef": post_ref,
        "surface": "desktop",
        "status": status,
        "scope": {"includeReplies": include_replies_in_collection},
        "coverage": {
            "collected": len(comments),
            "topLevel": top_level,
            "replies": replies,
            "platformTotal": None,
            "platformTotalScope": "unknown",
        },
        "comments": comments,
        "issues": [],
    }


def _make_request(
    comments: list[dict[str, Any]],
    *,
    include_replies_in_analysis: bool = False,
    status: str = "complete",
) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "batch": _make_batch(comments, status=status),
        "scope": {"includeRepliesInAnalysis": include_replies_in_analysis},
    }


@pytest.fixture(scope="module")
def synthetic_calibrated_checkpoint(tmp_path_factory: pytest.TempPathFactory) -> SavedArtifact:
    """Train and save a strictly synthetic EXP-10-style calibrated checkpoint outside Git."""
    from conftest import write_synthetic_zip

    root = tmp_path_factory.mktemp("civiclens_api_ckpt")
    zip_path = write_synthetic_zip(root / "synthetic_training.zip")
    bundle = load_training_bundle(zip_path, allow_test=False)

    cfg = ExperimentConfig(
        experiment_id="SYN-EXP-10",
        train_view="train_natural",
        random_seed=42,
        threshold=0.5,
        threshold_policy="oof_f1",
        oof_folds=2,
        cv_folds=0,
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(
            feature_mode="word_and_char",
            ngram_range=(1, 2),
            min_df=1,
            max_df=1.0,
            char_ngram_range=(3, 5),
            char_min_df=1,
            char_max_df=1.0,
        ),
        model=ModelConfig(
            model_type="linear_svm",
            c_value=0.25,
            class_weight=None,
            calibration_method="sigmoid",
        ),
        exploratory_only=True,
    )
    run = train_and_evaluate_dev(bundle, cfg)
    return save_checkpoint(run, root / "ckpt_exp10", allow_inside_repo=False)


def _make_client(
    saved: SavedArtifact,
    *,
    allowed_origins: tuple[str, ...] = (ALLOWED_EXT_ORIGIN,),
    expected_sha256: str | None = None,
    max_body_bytes: int = 1_048_576,
    max_comments: int = 1_000,
    max_comment_chars: int = 10_000,
) -> TestClient:
    config = ServiceConfig(
        host="127.0.0.1",
        port=8765,
        checkpoint_dir=saved.directory,
        expected_sha256=expected_sha256,
        api_token=TEST_TOKEN,
        allowed_origins=allowed_origins,
        max_body_bytes=max_body_bytes,
        max_comments=max_comments,
        max_comment_chars=max_comment_chars,
    )
    app = create_app(config)
    return TestClient(app)


def test_health_and_metadata_fields_and_zero_local_paths(
    synthetic_calibrated_checkpoint: SavedArtifact,
) -> None:
    client = _make_client(
        synthetic_calibrated_checkpoint,
        expected_sha256=synthetic_calibrated_checkpoint.model_sha256,
    )

    health_resp = client.get("/health")
    assert health_resp.status_code == 200
    assert health_resp.headers.get("cache-control") == "no-store"
    assert health_resp.headers.get("x-content-type-options") == "nosniff"
    assert health_resp.json() == {
        "status": "ok",
        "ready": True,
        "modelLoaded": True,
        "schemaVersion": 1,
    }

    meta_resp = client.get("/metadata")
    assert meta_resp.status_code == 200
    meta = meta_resp.json()
    assert meta["schemaVersion"] == 1
    assert meta["modelId"] == "SYN-EXP-10"
    assert meta["providerVersion"].endswith("-SYN-EXP-10")
    assert meta["normalizationVersion"] == "civiclens-v2-parity-1"
    assert meta["modelSha256"] == synthetic_calibrated_checkpoint.model_sha256
    assert isinstance(meta["decisionThreshold"], float)
    assert 0.0 < meta["decisionThreshold"] < 1.0
    assert meta["thresholdPolicy"] == "oof_f1"
    assert meta["calibrationMethod"] == "sigmoid"
    assert meta["capabilities"] == {
        "supportsConfidence": True,
        "confidenceCalibrated": True,
    }
    assert meta["defaults"] == {"includeRepliesInAnalysis": False}
    assert meta["limits"] == {
        "maxBodyBytes": 1_048_576,
        "maxComments": 1_000,
        "maxCommentChars": 10_000,
    }
    assert meta["topics"] == {
        "enabled": False,
        "providerVersion": None,
    }

    # Verify zero local filesystem paths or secret tokens leak in /health or /metadata.
    ckpt_dir_str = str(synthetic_calibrated_checkpoint.directory)
    for body_text in (health_resp.text, meta_resp.text):
        assert ckpt_dir_str not in body_text
        assert str(synthetic_calibrated_checkpoint.model_path) not in body_text
        assert TEST_TOKEN not in body_text
        assert ":\\" not in body_text


def test_analyze_happy_path_scope_determinism_and_normalization_parity(
    synthetic_calibrated_checkpoint: SavedArtifact,
) -> None:
    client = _make_client(synthetic_calibrated_checkpoint)
    loaded = load_checkpoint(synthetic_calibrated_checkpoint.directory, verify_sha256=True)

    raw_with_pii = (
        "Pakiayos po ang traffic light malapit sa kanto Sir Juan https://example.invalid/post/202699"
    )
    comments = [
        {"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": raw_with_pii},
        {"commentRef": "c2", "parentRef": None, "kind": "top_level", "text": "NA"},
        {
            "commentRef": "c3",
            "parentRef": "c1",
            "kind": "reply",
            "text": "Please repair the broken streetlight along Zone 1 road.",
        },
    ]

    # Default scope: includeRepliesInAnalysis = False excludes reply c3.
    req_default = _make_request(comments, include_replies_in_analysis=False)
    r1 = client.post(
        "/v1/analyze",
        json=req_default,
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["schemaVersion"] == 1
    assert body1["source"] == "model"
    assert body1["status"] == "complete"
    assert body1["scope"] == {"includeRepliesInAnalysis": False}
    assert body1["capabilities"] == {
        "supportsConfidence": True,
        "confidenceCalibrated": True,
    }
    counts1 = body1["counts"]
    assert counts1["collected"] == 3
    assert counts1["analyzed"] == 2
    assert counts1["excludedByScope"] == 1
    assert counts1["unprocessed"] == 0
    assert counts1["actionable"] + counts1["other"] == counts1["analyzed"]
    assert counts1["analyzed"] + counts1["excludedByScope"] + counts1["unprocessed"] == counts1["collected"]
    assert counts1["actionableRate"] == pytest.approx(counts1["actionable"] / counts1["analyzed"])
    assert [c["commentRef"] for c in body1["classifications"]] == ["c1", "c2"]
    assert body1["topics"]["status"] == "unavailable"
    assert body1["topics"]["items"] == []

    # Repeat call must be strictly deterministic.
    r2 = client.post(
        "/v1/analyze",
        json=req_default,
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )
    assert r2.status_code == 200
    assert r2.json() == body1

    # Raw-text normalization parity: API (raw text) must match direct predict on pre-normalized
    # text (verifying <URL>, <NAME>, and standalone Tagalog "NA" are preserved identically).
    normalized_text = normalize_and_scrub(raw_with_pii)
    assert "<URL>" in normalized_text
    assert "<NAME>" in normalized_text
    assert normalize_and_scrub("NA") == "NA"
    req_prenorm = _make_request(
        [
            {"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": normalized_text},
            {"commentRef": "c2", "parentRef": None, "kind": "top_level", "text": "NA"},
            {
                "commentRef": "c3",
                "parentRef": "c1",
                "kind": "reply",
                "text": normalize_and_scrub("Please repair the broken streetlight along Zone 1 road."),
            },
        ],
        include_replies_in_analysis=False,
    )
    direct_norm = analyze_batch_with_checkpoint(req_prenorm, loaded, already_normalized=True)
    assert body1 == direct_norm

    # Opt-in reply scope: includeRepliesInAnalysis = True analyzes all 3 comments.
    req_replies = _make_request(comments, include_replies_in_analysis=True)
    r3 = client.post(
        "/v1/analyze",
        json=req_replies,
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert r3.status_code == 200
    body3 = r3.json()
    assert body3["scope"] == {"includeRepliesInAnalysis": True}
    assert body3["counts"]["collected"] == 3
    assert body3["counts"]["analyzed"] == 3
    assert body3["counts"]["excludedByScope"] == 0
    assert body3["counts"]["actionable"] + body3["counts"]["other"] == 3
    assert [c["commentRef"] for c in body3["classifications"]] == ["c1", "c2", "c3"]


def test_auth_enforcement_on_analyze(
    synthetic_calibrated_checkpoint: SavedArtifact,
) -> None:
    client = _make_client(synthetic_calibrated_checkpoint)
    req = _make_request(
        [{"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": "Salamat po."}]
    )

    # Missing token -> 401
    r_missing = client.post("/v1/analyze", json=req)
    assert r_missing.status_code == 401
    assert r_missing.json()["code"] == "unauthorized"

    # Wrong X-CivicLens-Token -> 401
    r_wrong_x = client.post(
        "/v1/analyze",
        json=req,
        headers={"X-CivicLens-Token": "wrong-token-value-1234567890"},
    )
    assert r_wrong_x.status_code == 401
    assert r_wrong_x.json()["code"] == "unauthorized"

    # Wrong Authorization scheme or Bearer token -> 401
    r_wrong_bearer = client.post(
        "/v1/analyze",
        json=req,
        headers={"Authorization": "Bearer wrong-token-value-1234567890"},
    )
    assert r_wrong_bearer.status_code == 401

    r_basic = client.post(
        "/v1/analyze",
        json=req,
        headers={"Authorization": f"Basic {TEST_TOKEN}"},
    )
    assert r_basic.status_code == 401

    # Conflicting headers (one valid, one invalid) -> 401
    r_conflict = client.post(
        "/v1/analyze",
        json=req,
        headers={
            "X-CivicLens-Token": TEST_TOKEN,
            "Authorization": "Bearer invalid-other-token",
        },
    )
    assert r_conflict.status_code == 401

    # Valid X-CivicLens-Token -> 200
    r_ok_x = client.post(
        "/v1/analyze",
        json=req,
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert r_ok_x.status_code == 200

    # Valid Authorization: Bearer -> 200
    r_ok_bearer = client.post(
        "/v1/analyze",
        json=req,
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )
    assert r_ok_bearer.status_code == 200


def test_service_config_security_validation() -> None:
    # Align with the extension's one permitted IPv4 origin.
    for bad_host in ("0.0.0.0", "192.168.1.50", "::", "::1", "localhost", "example.com", ""):
        with pytest.raises(ValueError, match="loopback"):
            ServiceConfig(host=bad_host, api_token=TEST_TOKEN)

    cfg = ServiceConfig(host="127.0.0.1", api_token=TEST_TOKEN)
    assert cfg.host == "127.0.0.1"
    assert TEST_TOKEN not in repr(cfg)

    # Empty or short API tokens rejected
    for bad_token in ("", "   ", "too-short-15chr", " " * 20):
        with pytest.raises(ValueError, match="api_token"):
            ServiceConfig(api_token=bad_token)

    # Wildcard and non-allowlisted CORS origins rejected
    for bad_origin in (
        "*",
        "chrome-extension://*",
        "https://evil.example.com",
        "http://0.0.0.0:8765",
        "chrome-extension://abc/path",
        "",
    ):
        with pytest.raises(ValueError, match="CORS origin"):
            ServiceConfig(api_token=TEST_TOKEN, allowed_origins=(bad_origin,))

    # Bare string for allowed_origins rejected
    with pytest.raises(ValueError, match="tuple"):
        ServiceConfig(api_token=TEST_TOKEN, allowed_origins=ALLOWED_EXT_ORIGIN)  # type: ignore[arg-type]

    # Valid explicit chrome-extension origin accepted; loopback web origins rejected per ADR 0002
    valid_cfg = ServiceConfig(
        api_token=TEST_TOKEN,
        allowed_origins=(ALLOWED_EXT_ORIGIN,),
    )
    assert len(valid_cfg.allowed_origins) == 1
    for web_origin in ("http://127.0.0.1:5173", "http://localhost:3000"):
        with pytest.raises(ValueError, match="CORS origin"):
            ServiceConfig(api_token=TEST_TOKEN, allowed_origins=(web_origin,))


def test_cors_headers_allowlisted_vs_disallowed(
    synthetic_calibrated_checkpoint: SavedArtifact,
) -> None:
    client = _make_client(
        synthetic_calibrated_checkpoint,
        allowed_origins=(ALLOWED_EXT_ORIGIN,),
    )

    # Valid chrome-extension origin receives exact CORS header without credentials.
    preflight_ok = client.options(
        "/v1/analyze",
        headers={
            "Origin": ALLOWED_EXT_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type, X-CivicLens-Token",
        },
    )
    assert preflight_ok.status_code == 200
    assert preflight_ok.headers.get("access-control-allow-origin") == ALLOWED_EXT_ORIGIN
    assert preflight_ok.headers.get("access-control-allow-credentials") != "true"

    health_ok = client.get("/health", headers={"Origin": ALLOWED_EXT_ORIGIN})
    assert health_ok.status_code == 200
    assert health_ok.headers.get("access-control-allow-origin") == ALLOWED_EXT_ORIGIN

    # Disallowed origin gets no Access-Control-Allow-Origin header.
    health_bad = client.get("/health", headers={"Origin": "https://untrusted.example"})
    assert health_bad.status_code == 200
    assert "access-control-allow-origin" not in health_bad.headers


def test_request_size_batch_limits_and_error_sanitization(
    synthetic_calibrated_checkpoint: SavedArtifact,
) -> None:
    client = _make_client(
        synthetic_calibrated_checkpoint,
        max_body_bytes=1024,
        max_comments=2,
        max_comment_chars=30,
    )
    headers = {"X-CivicLens-Token": TEST_TOKEN}

    # 1. Oversized body via Content-Length -> 413 payload_too_large
    big_bytes = b"{" + (b" " * 1200) + b"}"
    r_big = client.post(
        "/v1/analyze",
        content=big_bytes,
        headers={**headers, "Content-Type": "application/json"},
    )
    assert r_big.status_code == 413
    assert r_big.json()["code"] == "payload_too_large"

    # 2. Oversized streamed body without Content-Length -> 413 payload_too_large
    def _chunked_body():
        yield b"{"
        for _ in range(15):
            yield b" " * 100
        yield b"}"

    r_stream = client.post(
        "/v1/analyze",
        content=_chunked_body(),
        headers={**headers, "Content-Type": "application/json"},
    )
    assert r_stream.status_code == 413
    assert r_stream.json()["code"] == "payload_too_large"

    # 3. Oversized comment count -> 413 batch_too_large (within 1024 bytes)
    small_comments = [
        {"commentRef": f"c{i}", "parentRef": None, "kind": "top_level", "text": "Hi"}
        for i in range(3)
    ]
    r_too_many = client.post(
        "/v1/analyze",
        json=_make_request(small_comments),
        headers=headers,
    )
    assert r_too_many.status_code == 413
    assert r_too_many.json()["code"] == "batch_too_large"

    # 4. Oversized single comment -> 422 comment_too_long (never echoes text)
    sentinel_text = "SENSITIVE_CANARY_TEXT_LONGER_THAN_30_CHARS"
    r_too_long = client.post(
        "/v1/analyze",
        json=_make_request(
            [{"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": sentinel_text}]
        ),
        headers=headers,
    )
    assert r_too_long.status_code == 422
    assert r_too_long.json()["code"] == "comment_too_long"
    assert sentinel_text not in r_too_long.text

    # 5. Invalid JSON -> 400 invalid_json (never echoes body)
    bad_json = b'{"secret_comment": "DO_NOT_ECHO_JSON_BODY"'
    r_bad_json = client.post(
        "/v1/analyze",
        content=bad_json,
        headers={**headers, "Content-Type": "application/json"},
    )
    assert r_bad_json.status_code == 400
    assert r_bad_json.json()["code"] == "invalid_json"
    assert "DO_NOT_ECHO_JSON_BODY" not in r_bad_json.text

    # 6. Contract validation failure -> 422 invalid_request without echoing comment text
    canary = "PRIVATE_CANARY_NO_ECHO"
    invalid_contract_req = {
        "schemaVersion": 1,
        "batch": _make_batch(
            [{"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": canary}],
            status="failed",
        ),
        "scope": {"includeRepliesInAnalysis": False},
    }
    r_contract = client.post("/v1/analyze", json=invalid_contract_req, headers=headers)
    assert r_contract.status_code == 422
    assert r_contract.json()["code"] == "invalid_request"
    assert canary not in r_contract.text


def test_expected_sha256_mismatch_fails_closed(
    synthetic_calibrated_checkpoint: SavedArtifact,
) -> None:
    wrong_sha = "0" * 64
    config = ServiceConfig(
        checkpoint_dir=synthetic_calibrated_checkpoint.directory,
        expected_sha256=wrong_sha,
        api_token=TEST_TOKEN,
    )
    with pytest.raises(ChecksumMismatchError):
        create_app(config)


def test_unexpected_inference_error_returns_sanitized_500(
    synthetic_calibrated_checkpoint: SavedArtifact,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _make_client(synthetic_calibrated_checkpoint)

    def _boom(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        raise RuntimeError("boom at /secret/local/path with sensitive comment text")

    monkeypatch.setattr(api_module, "analyze_batch_with_checkpoint", _boom)

    canary = "CANARY_COMMENT_ON_500"
    resp = client.post(
        "/v1/analyze",
        json=_make_request(
            [{"commentRef": "c1", "parentRef": None, "kind": "top_level", "text": canary}]
        ),
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert resp.status_code == 500
    assert resp.json() == {
        "code": "inference_error",
        "message": "Internal inference failure.",
    }
    assert canary not in resp.text
    assert "/secret/local/path" not in resp.text


def test_cli_serve_reads_env_token_and_rejects_cli_token_flag(
    synthetic_calibrated_checkpoint: SavedArtifact,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Missing CIVICLENS_API_TOKEN fails closed with exit code 2.
    monkeypatch.delenv(API_TOKEN_ENV_VAR, raising=False)
    rc_missing = cli_main(
        ["serve", "--checkpoint-dir", str(synthetic_calibrated_checkpoint.directory)]
    )
    assert rc_missing == 2

    # Passing --api-token as a CLI flag must be rejected by argparse.
    with pytest.raises(SystemExit) as exc_info:
        cli_main(
            [
                "serve",
                "--checkpoint-dir",
                str(synthetic_calibrated_checkpoint.directory),
                "--api-token",
                TEST_TOKEN,
            ]
        )
    assert exc_info.value.code == 2

    # Valid env token invokes uvicorn.run bound strictly to loopback with access_log=False.
    captured: dict[str, Any] = {}

    def _fake_uvicorn_run(app: Any, **kwargs: Any) -> None:
        captured["app"] = app
        captured["kwargs"] = kwargs

    monkeypatch.setenv(API_TOKEN_ENV_VAR, TEST_TOKEN)
    monkeypatch.setattr(api_module.uvicorn, "run", _fake_uvicorn_run)

    rc_ok = cli_main(
        [
            "serve",
            "--checkpoint-dir",
            str(synthetic_calibrated_checkpoint.directory),
            "--host",
            "127.0.0.1",
            "--port",
            "8765",
            "--expected-sha256",
            synthetic_calibrated_checkpoint.model_sha256,
            "--allowed-origin",
            ALLOWED_EXT_ORIGIN,
        ]
    )
    assert rc_ok == 0
    assert captured["kwargs"] == {
        "host": "127.0.0.1",
        "port": 8765,
        "log_level": "warning",
        "access_log": False,
    }
    # Verify the built app serves /health cleanly.
    check_client = TestClient(captured["app"])
    assert check_client.get("/health").status_code == 200
    assert json.loads(check_client.get("/health").text)["modelLoaded"] is True


# --- Opt-in POST /v1/topics tests ---


def _deterministic_unit_vector(seed_text: str, dim: int) -> np.ndarray:
    digest = hashlib.sha256(seed_text.encode("utf-8")).digest()
    seed = int.from_bytes(digest[:8], "little")
    rng = np.random.default_rng(seed)
    vec = rng.normal(0.0, 1.0, size=dim)
    return vec / np.linalg.norm(vec)


class _SyntheticApiTopicEmbedder:
    """Offline deterministic EmbeddingProvider for API endpoint tests."""

    _CONCEPT_CUES: tuple[tuple[str, ...], ...] = (
        ("drainage", "flood", "flooding", "baha", "bumabaha", "kanal", "canal", "culvert", "barado", "baradong"),
        ("streetlight", "streetlights", "ilaw", "poste", "lamp", "madilim", "dark", "busted", "pundido", "bulb"),
    )

    def __init__(self, dim: int = 64, jitter_scale: float = 0.22) -> None:
        self.dim = dim
        self.jitter_scale = jitter_scale
        self.call_count = 0

    def embed(self, texts: Sequence[str]) -> np.ndarray:
        self.call_count += 1
        rows: list[np.ndarray] = []
        for text in texts:
            lowered = text.lower()
            matched = [
                idx
                for idx, cues in enumerate(self._CONCEPT_CUES)
                if any(cue in lowered for cue in cues)
            ]
            if matched:
                base = np.zeros(self.dim, dtype=np.float64)
                for idx in matched:
                    base[idx] += 1.0
                jitter = _deterministic_unit_vector(f"api-jitter::{text}", self.dim)
                jitter[: len(self._CONCEPT_CUES)] = 0.0
                vec = base + self.jitter_scale * jitter
            else:
                vec = _deterministic_unit_vector(f"api-outlier::{text}", self.dim)
                vec[: len(self._CONCEPT_CUES)] = 0.0
            rows.append(vec / np.linalg.norm(vec))
        return np.vstack(rows)


def _make_topics_request(
    actionable_comments: list[dict[str, Any]],
    *,
    post_ref: Any = "https://www.facebook.com/example/posts/1234567890",
    schema_version: Any = 1,
) -> dict[str, Any]:
    return {
        "schemaVersion": schema_version,
        "postRef": post_ref,
        "actionableComments": actionable_comments,
    }


def _synthetic_bilingual_actionable_comments() -> list[dict[str, str]]:
    return [
        {
            "commentRef": "dr_1",
            "text": "Mayor Sir please paki-clear po ang baradong kanal sa Zone 1 bumabaha tuwing ulan https://example.invalid/d1!",
        },
        {
            "commentRef": "dr_2",
            "text": "Sana ma-repair ang drainage canal near public market because flooding blocks commuters every storm.",
        },
        {
            "commentRef": "dr_3",
            "text": "Please unclog the culvert drainage along Mabini highway, grabe ang baha kapag ulan 09171234567.",
        },
        {
            "commentRef": "dr_4",
            "text": "Paki-inspect po ang baradong kanal at drainage pipe sa kanto, bumabaha po sa sidewalk canary@example.invalid.",
        },
        {
            "commentRef": "dr_5",
            "text": "Kindly dredge the flooded drainage canal beside the elementary gate Mayor Juan Santos.",
        },
        {
            "commentRef": "sl_1",
            "text": "Please paki-repair po ang busted streetlight sa kanto, sobrang madilim sa gabi!",
        },
        {
            "commentRef": "sl_2",
            "text": "Sana mag-install ng bagong streetlight lamp sa footbridge dahil dark and unsafe for pedestrians.",
        },
        {
            "commentRef": "sl_3",
            "text": "Kindly replace the broken streetlight bulb along Bonifacio road, pundido ang ilaw.",
        },
        {
            "commentRef": "sl_4",
            "text": "Paki-replace po ang pundido na ilaw sa poste malapit sa terminal, sobrang madilim po.",
        },
        {
            "commentRef": "sl_5",
            "text": "Please restore the broken streetlight along zone two alley, completely dark after sunset.",
        },
        {
            "commentRef": "out_1",
            "text": "Please repaint the faded chess tables inside the heritage museum courtyard.",
        },
        {
            "commentRef": "out_2",
            "text": "Kindly extend free wifi bandwidth hours at the municipal library reading hall.",
        },
    ]


def test_package_exports_topic_config_and_discover_topics() -> None:
    assert "TopicConfig" in civiclens_nlp.__all__
    assert "discover_topics" in civiclens_nlp.__all__
    assert civiclens_nlp.TopicConfig is TopicConfig
    assert civiclens_nlp.discover_topics is discover_topics


def test_service_config_topic_field_validation() -> None:
    valid_sha = "A" * 64
    cfg = ServiceConfig(
        api_token=TEST_TOKEN,
        enable_topics=True,
        embedding_model_dir="synthetic-embedder-dir",  # type: ignore[arg-type]
        embedding_expected_sha256=valid_sha,
    )
    assert cfg.enable_topics is True
    assert cfg.embedding_model_dir == Path("synthetic-embedder-dir")
    assert cfg.embedding_expected_sha256 == "a" * 64

    with pytest.raises(ValueError, match="enable_topics"):
        ServiceConfig(api_token=TEST_TOKEN, enable_topics="yes")  # type: ignore[arg-type]

    with pytest.raises(ValueError, match="embedding_model_dir"):
        ServiceConfig(api_token=TEST_TOKEN, embedding_model_dir="   ")  # type: ignore[arg-type]

    for bad_sha in ("", "not-a-sha", "0" * 63, "g" * 64):
        with pytest.raises(ValueError, match="embedding_expected_sha256"):
            ServiceConfig(api_token=TEST_TOKEN, embedding_expected_sha256=bad_sha)


def _topic_client(*, topic_embedder: EmbeddingProvider | None = None, **options: Any) -> TestClient:
    # Topic discovery should never need to run the classifier.
    checkpoint = api_module.LoadedCheckpoint(
        pipeline=None, threshold=0.5, provider_version="synthetic",
        normalization_version="synthetic", metadata={},
    )
    config = ServiceConfig(api_token=TEST_TOKEN, **options)
    return TestClient(create_app(config, checkpoint=checkpoint, topic_embedder=topic_embedder))


@pytest.mark.parametrize(
    ("error", "status"),
    [(TopicModelUnavailableError, "unavailable"), (RuntimeError, "failed")],
)
def test_topics_provider_errors_are_private(error: type[Exception], status: str) -> None:
    class BrokenProvider:
        def embed(self, texts: Sequence[str]) -> np.ndarray:
            raise error(f"private-path {TEST_TOKEN} {texts[0]}")

    client = _topic_client(enable_topics=True, topic_embedder=BrokenProvider())
    comments = _synthetic_bilingual_actionable_comments()
    response = client.post(
        "/v1/topics", headers={"X-CivicLens-Token": TEST_TOKEN},
        json=_make_topics_request(comments),
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == status and body["reason"]
    assert body["items"] == []
    assert body["unassignedCommentRefs"] == [c["commentRef"] for c in comments]
    assert "private-path" not in response.text and TEST_TOKEN not in response.text


def test_topics_disabled_by_default_returns_honest_unavailable() -> None:
    embedder = _SyntheticApiTopicEmbedder()
    # Even if an embedder is passed, enable_topics=False keeps topic discovery strictly off.
    client = _topic_client(
        enable_topics=False,
        topic_embedder=embedder,
    )

    meta = client.get("/metadata").json()
    assert meta["topics"] == {"enabled": False, "providerVersion": None}

    comments = _synthetic_bilingual_actionable_comments()
    expected_refs = [c["commentRef"] for c in comments]

    resp = client.post(
        "/v1/topics",
        json=_make_topics_request(comments),
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert resp.status_code == 200
    assert resp.headers.get("cache-control") == "no-store"
    assert resp.headers.get("x-content-type-options") == "nosniff"
    assert resp.json() == {
        "status": "unavailable",
        "reason": "Topic modeling is not enabled on this service.",
        "overlappingAssignments": False,
        "items": [],
        "unassignedCommentRefs": expected_refs,
    }
    assert embedder.call_count == 0

    # Empty actionableComments list also returns honest unavailable with empty unassignedCommentRefs.
    resp_empty = client.post(
        "/v1/topics",
        json=_make_topics_request([]),
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )
    assert resp_empty.status_code == 200
    assert resp_empty.json() == {
        "status": "unavailable",
        "reason": "Topic modeling is not enabled on this service.",
        "overlappingAssignments": False,
        "items": [],
        "unassignedCommentRefs": [],
    }


def test_topics_auth_rejection_and_cors() -> None:
    client = _topic_client(
        enable_topics=True,
        topic_embedder=_SyntheticApiTopicEmbedder(),
        allowed_origins=(ALLOWED_EXT_ORIGIN,),
    )
    req = _make_topics_request([{"commentRef": "c1", "text": "Please fix the broken streetlight."}])

    for headers in (
        {},
        {"X-CivicLens-Token": "wrong-token-value-1234567890"},
        {"Authorization": "Bearer wrong-token-value-1234567890"},
        {"Authorization": f"Basic {TEST_TOKEN}"},
        {"X-CivicLens-Token": TEST_TOKEN, "Authorization": "Bearer wrong-other-token"},
    ):
        resp = client.post("/v1/topics", json=req, headers=headers)
        assert resp.status_code == 401
        assert resp.json()["code"] == "unauthorized"
        assert resp.headers.get("www-authenticate") == "Bearer"

    preflight_ok = client.options(
        "/v1/topics",
        headers={
            "Origin": ALLOWED_EXT_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type, X-CivicLens-Token",
        },
    )
    assert preflight_ok.status_code == 200
    assert preflight_ok.headers.get("access-control-allow-origin") == ALLOWED_EXT_ORIGIN
    assert preflight_ok.headers.get("access-control-allow-credentials") != "true"

    preflight_bad = client.options(
        "/v1/topics",
        headers={
            "Origin": "https://untrusted.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Content-Type, X-CivicLens-Token",
        },
    )
    assert preflight_bad.status_code == 400
    assert "access-control-allow-origin" not in preflight_bad.headers


def test_topics_enabled_with_injected_embedder_available_and_insufficient_input() -> None:
    embedder = _SyntheticApiTopicEmbedder()
    client = _topic_client(
        enable_topics=True,
        topic_embedder=embedder,
    )

    meta = client.get("/metadata").json()
    assert meta["topics"] == {
        "enabled": True,
        "providerVersion": TOPICS_PROVIDER_VERSION,
    }
    assert TOPICS_PROVIDER_VERSION == "civiclens-topics-0.1.0"

    # 1. Insufficient input (< 10 actionable comments) -> HTTP 200 insufficient_input.
    few_comments = _synthetic_bilingual_actionable_comments()[:4]
    resp_few = client.post(
        "/v1/topics",
        json=_make_topics_request(few_comments),
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert resp_few.status_code == 200
    few_body = resp_few.json()
    assert few_body["status"] == "insufficient_input"
    assert few_body["overlappingAssignments"] is False
    assert few_body["items"] == []
    assert few_body["unassignedCommentRefs"] == [c["commentRef"] for c in few_comments]
    assert isinstance(few_body.get("reason"), str) and few_body["reason"].strip()
    assert embedder.call_count == 0

    # 2. Available clusters (>= 10 distinct bilingual actionable comments) -> HTTP 200 available.
    full_comments = _synthetic_bilingual_actionable_comments()
    r1 = client.post(
        "/v1/topics",
        json=_make_topics_request(full_comments),
        headers={"X-CivicLens-Token": TEST_TOKEN},
    )
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["status"] == "available"
    assert "reason" not in body1
    assert body1["overlappingAssignments"] is False
    assert len(body1["items"]) == 2
    assert embedder.call_count == 1

    # Exact 1-to-1 partition across assigned + unassigned refs.
    assigned_refs = [ref for item in body1["items"] for ref in item["commentRefs"]]
    unassigned_refs = body1["unassignedCommentRefs"]
    all_input_refs = {c["commentRef"] for c in full_comments}
    assert len(assigned_refs) == len(set(assigned_refs))
    assert set(assigned_refs).isdisjoint(set(unassigned_refs))
    assert set(assigned_refs) | set(unassigned_refs) == all_input_refs
    assert {"out_1", "out_2"}.issubset(set(unassigned_refs))

    # Zero PII leakage from raw comments (email, phone, URL, person name) in response.
    for pii_marker in ("canary@example.invalid", "09171234567", "https://example.invalid", "Juan Santos"):
        assert pii_marker not in r1.text

    # Strict determinism across repeated requests and Bearer auth.
    r2 = client.post(
        "/v1/topics",
        json=_make_topics_request(full_comments),
        headers={"Authorization": f"Bearer {TEST_TOKEN}"},
    )
    assert r2.status_code == 200
    assert r2.json() == body1

    # Matches direct discover_topics() output identically.
    direct = discover_topics(
        [(c["commentRef"], c["text"]) for c in full_comments],
        embedder=_SyntheticApiTopicEmbedder(),
    )
    assert body1 == direct


def test_topics_validation_limits_and_zero_path_or_pii_leakage(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    missing_model_dir = tmp_path / "private_secret_embedder_path"
    client = _topic_client(
        enable_topics=True,
        embedding_model_dir=missing_model_dir,
        max_body_bytes=4096,
        max_comments=15,
        max_comment_chars=160,
    )
    headers = {"X-CivicLens-Token": TEST_TOKEN}

    # /metadata must not leak embedding_model_dir.
    meta_resp = client.get("/metadata")
    assert meta_resp.status_code == 200
    assert str(missing_model_dir) not in meta_resp.text
    assert "private_secret_embedder_path" not in meta_resp.text

    # Missing offline embedding model fails closed to honest unavailable without path leak.
    full_comments = _synthetic_bilingual_actionable_comments()
    resp_unavail = client.post("/v1/topics", json=_make_topics_request(full_comments), headers=headers)
    assert resp_unavail.status_code == 200
    unavail_body = resp_unavail.json()
    assert unavail_body["status"] == "unavailable"
    assert unavail_body["items"] == []
    assert unavail_body["unassignedCommentRefs"] == [c["commentRef"] for c in full_comments]
    assert str(missing_model_dir) not in resp_unavail.text
    assert "private_secret_embedder_path" not in resp_unavail.text
    assert ":\\" not in resp_unavail.text

    # Malformed / non-v1 / duplicate / blank commentRef / non-string postRef -> 422 without reflection.
    canary = "SENSITIVE_TOPICS_CANARY_NO_ECHO"
    malformed_payloads: list[Any] = [
        _make_topics_request([], schema_version=2),
        _make_topics_request([], schema_version="1"),
        _make_topics_request([], schema_version=True),
        _make_topics_request([], post_ref=""),
        _make_topics_request([], post_ref="   "),
        _make_topics_request([], post_ref={"secret": canary}),
        {"schemaVersion": 1, "postRef": "p1", "actionableComments": "not-a-list"},
        _make_topics_request([{"commentRef": "", "text": canary}]),
        _make_topics_request([{"commentRef": "   ", "text": canary}]),
        _make_topics_request([{"commentRef": 123, "text": canary}]),
        _make_topics_request(
            [
                {"commentRef": f"dup-{canary}", "text": "Fix canal."},
                {"commentRef": f"dup-{canary}", "text": "Fix road."},
            ]
        ),
        _make_topics_request([{"commentRef": "c1", "text": None}]),  # type: ignore[list-item]
        _make_topics_request(["not-a-dict"]),  # type: ignore[list-item]
        ["not-a-dict-root"],
    ]
    for bad in malformed_payloads:
        resp_bad = client.post("/v1/topics", json=bad, headers=headers)
        assert resp_bad.status_code == 422
        assert resp_bad.json()["code"] == "invalid_request"
        assert canary not in resp_bad.text

    # Depth limits vary by decoder. A nested array is never a valid topic request.
    deep = b"[" * 1500 + b"]" * 1500
    assert client.post("/v1/topics", headers=headers, content=deep).status_code in (400, 422)
    invalid_ref = _make_topics_request([{"commentRef": "\ud800", "text": "x"}])
    response = client.post("/v1/topics", headers=headers, content=json.dumps(invalid_ref))
    assert response.status_code == 400
    assert response.json()["code"] == "invalid_json"

    # Invalid JSON -> 400 invalid_json without echoing body.
    resp_json = client.post(
        "/v1/topics",
        content=f'{{"secret": "{canary}"'.encode("utf-8"),
        headers={**headers, "Content-Type": "application/json"},
    )
    assert resp_json.status_code == 400
    assert resp_json.json()["code"] == "invalid_json"
    assert canary not in resp_json.text

    # Oversized body -> 413 payload_too_large.
    resp_big = client.post(
        "/v1/topics",
        content=b"{" + (b" " * 5000) + b"}",
        headers={**headers, "Content-Type": "application/json"},
    )
    assert resp_big.status_code == 413
    assert resp_big.json()["code"] == "payload_too_large"

    # Too many comments (> max_comments) -> 413 batch_too_large.
    too_many = [{"commentRef": f"c{i}", "text": "Fix road."} for i in range(16)]
    resp_many = client.post("/v1/topics", json=_make_topics_request(too_many), headers=headers)
    assert resp_many.status_code == 413
    assert resp_many.json()["code"] == "batch_too_large"

    # Comment text too long (> max_comment_chars) -> 422 comment_too_long without echoing text.
    long_text = f"{canary}_" + ("x" * 200)
    resp_long = client.post(
        "/v1/topics",
        json=_make_topics_request([{"commentRef": "c1", "text": long_text}]),
        headers=headers,
    )
    assert resp_long.status_code == 422
    assert resp_long.json()["code"] == "comment_too_long"
    assert canary not in resp_long.text

    # Unexpected runtime exception inside discover_topics -> sanitized 500 with zero leak.
    def _boom(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        raise RuntimeError(f"boom {missing_model_dir} {TEST_TOKEN} {canary}")

    monkeypatch.setattr(api_module, "discover_topics", _boom)
    resp_500 = client.post(
        "/v1/topics",
        json=_make_topics_request([{"commentRef": "c1", "text": canary}]),
        headers=headers,
    )
    assert resp_500.status_code == 500
    assert resp_500.json() == {
        "code": "inference_error",
        "message": "Internal inference failure.",
    }
    assert canary not in resp_500.text
    assert TEST_TOKEN not in resp_500.text
    assert str(missing_model_dir) not in resp_500.text


def test_cli_serve_supports_optional_topic_flags(
    synthetic_calibrated_checkpoint: SavedArtifact,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def _fake_uvicorn_run(app: Any, **kwargs: Any) -> None:
        captured["app"] = app
        captured["kwargs"] = kwargs

    monkeypatch.setenv(API_TOKEN_ENV_VAR, TEST_TOKEN)
    monkeypatch.setattr(api_module.uvicorn, "run", _fake_uvicorn_run)

    fake_embed_dir = tmp_path / "offline_embedder_model"
    fake_sha = "b" * 64

    # Invalid embedding SHA-256 fails closed with exit code 2.
    rc_bad_sha = cli_main(
        [
            "serve",
            "--checkpoint-dir",
            str(synthetic_calibrated_checkpoint.directory),
            "--enable-topics",
            "--embedding-model-dir",
            str(fake_embed_dir),
            "--embedding-expected-sha256",
            "not-a-valid-sha",
        ]
    )
    assert rc_bad_sha == 2

    # Valid topic flags wire through to ServiceConfig and /metadata without leaking paths.
    rc_ok = cli_main(
        [
            "serve",
            "--checkpoint-dir",
            str(synthetic_calibrated_checkpoint.directory),
            "--enable-topics",
            "--embedding-model-dir",
            str(fake_embed_dir),
            "--embedding-expected-sha256",
            fake_sha,
        ]
    )
    assert rc_ok == 0
    check_client = TestClient(captured["app"])
    meta_resp = check_client.get("/metadata")
    assert meta_resp.status_code == 200
    assert meta_resp.json()["topics"] == {
        "enabled": True,
        "providerVersion": TOPICS_PROVIDER_VERSION,
    }
    assert str(fake_embed_dir) not in meta_resp.text
    assert fake_sha not in meta_resp.text
