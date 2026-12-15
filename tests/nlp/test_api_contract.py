"""Offline Stage 5 checks from a synthetic release to the v1 HTTP result."""

import asyncio
import json
from dataclasses import replace
from unittest.mock import Mock

import httpx
import pytest
from fastapi.testclient import TestClient

from civiclens_nlp import api, artifacts, cli
from civiclens_nlp.config import ExperimentConfig, ModelConfig, VectorizerConfig
from civiclens_nlp.loader import ChecksumMismatchError, load_training_bundle
from civiclens_nlp.predict import analyze_batch_with_checkpoint
from civiclens_nlp.train import train_and_evaluate_dev

from .synthetic_fixtures import make_collection_batch, write_qa_release_zip
from .test_analysis_contract_alignment import validate_v1_analysis_result

TOKEN = "synthetic-qa-header-only"
AUTH = {"X-CivicLens-Token": TOKEN}
ORIGIN = "chrome-extension://" + "a" * 32
ROUTE = "/v1/analyze"
PRIVATE = "synthetic-canary@example.invalid"


@pytest.fixture(scope="module")
def saved(tmp_path_factory):
    root = tmp_path_factory.mktemp("qa_api")
    release = write_qa_release_zip(root / "qa.zip")
    bundle = load_training_bundle(
        release.zip_path, allow_test=False, expected_archive_sha256=release.archive_sha256
    )
    config = ExperimentConfig(
        experiment_id="QA-API",
        train_view="train_natural",
        threshold=0.335,
        oof_folds=4,
        bootstrap_resamples=0,
        vectorizer=VectorizerConfig(feature_mode="word_and_char", min_df=1),
        model=ModelConfig(model_type="linear_svm", c_value=0.25),
    )
    return artifacts.save_checkpoint(train_and_evaluate_dev(bundle, config), root / "synthetic")


@pytest.fixture
def config(saved):
    return api.ServiceConfig(
        api_token=TOKEN, checkpoint_dir=saved.directory, expected_sha256=saved.model_sha256
    )


@pytest.fixture
def payload():
    comments = [
        {"commentRef": "a", "parentRef": None, "kind": "top_level",
         "text": f"Pakiayos ang gate. Write to {PRIVATE}"},
        {"commentRef": "b", "parentRef": "a", "kind": "reply", "text": "Salamat!"},
    ]
    return {
        "schemaVersion": 1,
        "batch": make_collection_batch(comments=comments, status="partial"),
        "scope": {"includeRepliesInAnalysis": False},
    }


def assert_private(response, saved):
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    rendered = str(response.json()) + str(response.headers)
    for marker in (PRIVATE, TOKEN, str(saved.directory), "Pakiayos ang gate", "Salamat!"):
        assert marker not in rendered


@pytest.mark.parametrize("replies", [False, True])
def test_v1_http_matches_verified_python_inference(config, saved, payload, replies):
    payload["scope"]["includeRepliesInAnalysis"] = replies
    checkpoint = artifacts.load_checkpoint(saved.directory)
    expected = analyze_batch_with_checkpoint(payload, checkpoint)
    with TestClient(api.create_app(config)) as client:
        health = client.get("/health")
        metadata = client.get("/metadata")
        assert health.json()["ready"] is True
        assert metadata.json()["modelSha256"] == saved.model_sha256
        assert metadata.json()["decisionThreshold"] == 0.335
        assert metadata.json()["defaults"]["includeRepliesInAnalysis"] is False
        for response in (health, metadata):
            assert_private(response, saved)
        for headers in (AUTH, {"Authorization": f"Bearer {TOKEN}"}):
            response = client.post(ROUTE, headers=headers, json=payload)
            assert response.status_code == 200
            assert_private(response, saved)
            result = response.json()
            assert result == expected
            assert validate_v1_analysis_result(result, payload) is None
            assert result["counts"]["excludedByScope"] == int(not replies)
            assert result["capabilities"] == metadata.json()["capabilities"]
            assert result["capabilities"]["confidenceCalibrated"] is True


def test_cli_rejects_external_binds_and_non_environment_credentials(monkeypatch, capsys):
    start = Mock()
    monkeypatch.setattr(cli, "run_server", start)
    args = ["serve", "--checkpoint-dir", "synthetic"]
    monkeypatch.delenv(api.API_TOKEN_ENV_VAR, raising=False)
    assert cli.main(args) == 2
    for short in ("", "x" * 15, " " * 16):
        monkeypatch.setenv(api.API_TOKEN_ENV_VAR, short)
        assert cli.main(args) == 2
    monkeypatch.setenv(api.API_TOKEN_ENV_VAR, TOKEN)
    for host in ("", "0.0.0.0", "::", "192.0.2.1", "external.example.invalid"):
        assert cli.main([*args, "--host", host]) == 2
    assert TOKEN not in capsys.readouterr().err
    for flag in ("--token", "--api-token"):
        with pytest.raises(SystemExit) as error:
            cli.main([*args, flag, "placeholder"])
        assert error.value.code == 2
    start.assert_not_called()
    assert cli.main(args) == 0
    assert start.call_args.args[0].host == "127.0.0.1"


def test_header_comparisons_use_constant_time_primitive(monkeypatch):
    compare = Mock(wraps=api.hmac.compare_digest)
    monkeypatch.setattr(api.hmac, "compare_digest", compare)
    for name, prefix in (("x-civiclens-token", ""), ("authorization", "Bearer ")):
        for candidate in (TOKEN, "x" * len(TOKEN)):
            compare.reset_mock()
            assert api.verify_api_token({name: prefix + candidate}, TOKEN) is (candidate == TOKEN)
            compare.assert_called_once_with(candidate.encode(), TOKEN.encode())


def test_auth_precedes_parsing_and_limits(config, saved):
    with TestClient(api.create_app(replace(config, max_body_bytes=1))) as client:
        for headers in ({}, {"X-CivicLens-Token": "short"}, {"Authorization": "Bearer invalid"},
                        {**AUTH, "Authorization": "Bearer conflicting"}):
            response = client.post(ROUTE, headers=headers, content=PRIVATE)
            assert response.status_code == 401
            assert response.headers["www-authenticate"] == "Bearer"
            assert_private(response, saved)


def test_extension_preflight_is_opt_in_and_exact(config):
    headers = {"Access-Control-Request-Method": "POST",
               "Access-Control-Request-Headers": "content-type, x-civiclens-token"}
    for allowed in ((), (ORIGIN,)):
        with TestClient(api.create_app(replace(config, allowed_origins=allowed))) as client:
            for origin in (ORIGIN, "chrome-extension://" + "b" * 32, "null"):
                response = client.options(ROUTE, headers={**headers, "Origin": origin})
                assert response.status_code == (200 if origin in allowed else 400)
                assert response.headers.get("access-control-allow-origin") == (
                    origin if origin in allowed else None
                )
                assert "access-control-allow-credentials" not in response.headers


@pytest.mark.parametrize("origin", ["*", "chrome-extension://*", "http://localhost:5173"])
def test_adr_0002_restricts_origins_to_explicit_extensions(config, origin):
    with pytest.raises(ValueError):
        replace(config, allowed_origins=(origin,))


def test_body_limit_counts_utf8_bytes_across_stream_chunks(config, payload, saved):
    # ASGITransport preserves individual chunks, including the exact limit boundary.
    payload["batch"]["comments"][1]["text"] += " ✓"
    body = json.dumps(payload, ensure_ascii=False).encode()
    app = api.create_app(replace(config, max_body_bytes=len(body)))

    async def check():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            for extra in (b"", b" "):
                async def chunks():
                    yield body[:17]
                    yield body[17:]
                    if extra:
                        yield extra
                        pytest.fail("Body read continued after crossing the byte limit")

                response = await client.post(ROUTE, content=chunks(), headers=AUTH)
                assert "content-length" not in response.request.headers
                assert response.status_code == (413 if extra else 200)
                assert_private(response, saved)
            response = await client.post(ROUTE, content=body + b" ", headers=AUTH)
            assert response.status_code == 413
            assert_private(response, saved)

    asyncio.run(check())


def test_batch_limits_include_excluded_replies(config, payload, saved):
    size = len(payload["batch"]["comments"][0]["text"])
    limits = replace(config, max_comments=2, max_comment_chars=size)
    with TestClient(api.create_app(limits)) as client:
        assert client.post(ROUTE, json=payload, headers=AUTH).status_code == 200
        payload["batch"]["comments"][1]["text"] = "x" * (size + 1)
        response = client.post(ROUTE, json=payload, headers=AUTH)
        assert response.status_code == 422
        assert response.json()["code"] == "comment_too_long"
        assert_private(response, saved)
    with TestClient(api.create_app(replace(config, max_comments=1))) as client:
        response = client.post(ROUTE, json=payload, headers=AUTH)
        assert response.status_code == 413
        assert response.json()["code"] == "batch_too_large"
        assert_private(response, saved)


def test_http_failures_do_not_echo_input_or_exception(config, saved, payload, monkeypatch, caplog):
    with TestClient(api.create_app(config)) as client:
        bad_json = client.post(ROUTE, content=PRIVATE, headers=AUTH)
        assert bad_json.status_code == 400
        invalid = client.post(ROUTE, json={**payload, "scope": None}, headers=AUTH)
        assert invalid.status_code == 422
        error = RuntimeError(f"{saved.directory} {TOKEN} {PRIVATE}")
        monkeypatch.setattr(api, "analyze_batch_with_checkpoint", Mock(side_effect=error))
        failed = client.post(ROUTE, json=payload, headers=AUTH)
        assert failed.status_code == 500
        for response in (bad_json, invalid, failed):
            assert_private(response, saved)
            assert set(response.json()) == {"code", "message"}
    assert all(value not in caplog.text for value in (TOKEN, PRIVATE, str(saved.directory)))


def test_invalid_post_reference_cannot_reflect_a_nested_payload(config, payload, saved):
    payload["batch"]["postRef"] = {"text": PRIVATE}
    with TestClient(api.create_app(config)) as client:
        response = client.post(ROUTE, json=payload, headers=AUTH)
        assert PRIVATE not in response.text, "A non-string postRef reached the HTTP response"
        assert response.status_code == 422
        assert_private(response, saved)


def test_metadata_rejects_or_sanitizes_private_model_identifier(config, saved):
    # The sidecar is separate from the pinned model bytes. Exercise it in memory only.
    checkpoint = artifacts.load_checkpoint(saved.directory)
    checkpoint.metadata["config"]["experiment_id"] = "/synthetic-storage/private-run"
    try:
        app = api.create_app(config, checkpoint=checkpoint)
    except ValueError:
        return  # Rejecting the malformed identifier at startup also protects the endpoint.
    with TestClient(app) as client:
        response = client.get("/metadata")
        assert response.status_code == 200
        assert "synthetic-storage" not in response.text
        assert_private(response, saved)


@pytest.mark.parametrize("fault", ["changed_bytes", "wrong_pin"])
def test_integrity_checks_precede_deserialization(config, saved, fault, tmp_path, monkeypatch):
    if fault == "changed_bytes":
        (tmp_path / "metadata.json").write_bytes(saved.metadata_path.read_bytes())
        (tmp_path / "model.joblib").write_bytes(saved.model_path.read_bytes() + b"changed")
        config = replace(config, checkpoint_dir=tmp_path)
    else:
        config = replace(config, expected_sha256="0" * 64)
    load = Mock(wraps=artifacts.joblib.load)
    monkeypatch.setattr(artifacts.joblib, "load", load)
    with pytest.raises(ChecksumMismatchError):
        api.create_app(config)
    assert load.call_count == 0, "Verify the pinned digest before loading model bytes"
