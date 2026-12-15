"""Unit tests for the local loopback-only FastAPI/Uvicorn NLP inference service.

Uses strictly synthetic datasets and synthetic checkpoints (zero real/live data).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from civiclens_nlp import api as api_module
from civiclens_nlp.api import (
    API_TOKEN_ENV_VAR,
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
    # Non-loopback host rejected
    for bad_host in ("0.0.0.0", "192.168.1.50", "::", "example.com", ""):
        with pytest.raises(ValueError, match="loopback"):
            ServiceConfig(host=bad_host, api_token=TEST_TOKEN)

    # Loopback hosts accepted
    for good_host in ("127.0.0.1", "::1", "localhost"):
        cfg = ServiceConfig(host=good_host, api_token=TEST_TOKEN)
        assert cfg.host == good_host
        # Secret token must never appear in repr(config).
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
