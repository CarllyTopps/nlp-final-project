"""Local loopback-only FastAPI/Uvicorn inference service for CivicLens NLP.

Serves a verified frozen checkpoint (e.g. EXP-10) over `127.0.0.1` implementing the
existing v1 `AnalysisRequest` / `AnalysisResult` contract (`analysis-contract.ts`)
with zero PII logging, constant-time token authentication, strict CORS allowlisting,
and bounded request/batch limits.
"""

from __future__ import annotations

import hmac
import json
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .artifacts import LoadedCheckpoint, load_checkpoint
from .loader import ChecksumMismatchError
from .predict import ContractValidationError, analyze_batch_with_checkpoint
from .topics import (
    EmbeddingProvider,
    SentenceTransformerEmbedder,
    TopicInputError,
    discover_topics,
)

API_SCHEMA_VERSION: int = 1
API_TOKEN_ENV_VAR: str = "CIVICLENS_API_TOKEN"
MIN_API_TOKEN_LENGTH: int = 16
LOOPBACK_HOST = "127.0.0.1"
TOPICS_PROVIDER_VERSION: str = "civiclens-topics-0.1.0"

_CHROME_EXTENSION_ORIGIN_RE = re.compile(r"^chrome-extension://[A-Za-z0-9_-]+$")
_SAFE_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


def _is_positive_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _validate_origin(origin: Any) -> str:
    if not isinstance(origin, str) or not origin or "*" in origin or any(ch.isspace() for ch in origin):
        raise ValueError(
            "Invalid CORS origin: wildcard and blank origins are forbidden."
        )
    if _CHROME_EXTENSION_ORIGIN_RE.fullmatch(origin):
        return origin
    raise ValueError(
        "Invalid CORS origin: only explicit chrome-extension://<id> origins are allowed."
    )


def _reject_json_constant(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant not allowed: {token}")


class _ApiError(Exception):
    """Structured HTTP error carrying only sanitized, user-safe fields."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class _SecurityHeadersMiddleware:
    """Attach privacy/security headers to all HTTP responses without touching bodies."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def _send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {k.lower() for k, _ in headers}
                if b"cache-control" not in existing:
                    headers.append((b"cache-control", b"no-store"))
                if b"x-content-type-options" not in existing:
                    headers.append((b"x-content-type-options", b"nosniff"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, _send_with_headers)


@dataclass(frozen=True)
class ServiceConfig:
    """Validated configuration for the local CivicLens NLP inference service."""

    host: str = LOOPBACK_HOST
    port: int = 8765
    checkpoint_dir: Path | None = None
    expected_sha256: str | None = None
    api_token: str = field(default="", repr=False)
    allowed_origins: tuple[str, ...] = ()
    max_body_bytes: int = 1_048_576
    max_comments: int = 1_000
    max_comment_chars: int = 10_000
    enable_topics: bool = False
    embedding_model_dir: Path | None = None
    embedding_expected_sha256: str | None = None

    def __post_init__(self) -> None:
        if self.host != LOOPBACK_HOST:
            raise ValueError("Service requires the IPv4 loopback address 127.0.0.1.")
        if not _is_positive_int(self.port) or self.port > 65535:
            raise ValueError("Service port must be an integer between 1 and 65535.")

        if isinstance(self.checkpoint_dir, str):
            object.__setattr__(self, "checkpoint_dir", Path(self.checkpoint_dir))
        elif self.checkpoint_dir is not None and not isinstance(self.checkpoint_dir, Path):
            raise ValueError("checkpoint_dir must be a Path or None.")

        if self.expected_sha256 is not None:
            if not isinstance(self.expected_sha256, str) or not self.expected_sha256.strip():
                raise ValueError("expected_sha256 must be a non-empty string when provided.")

        if (
            not isinstance(self.api_token, str)
            or len(self.api_token) < MIN_API_TOKEN_LENGTH
            or len(self.api_token.strip()) < MIN_API_TOKEN_LENGTH
        ):
            raise ValueError(
                f"api_token is required and must be at least {MIN_API_TOKEN_LENGTH} characters."
            )

        if isinstance(self.allowed_origins, (str, bytes)):
            raise ValueError("allowed_origins must be a tuple of origin strings, not a bare string.")
        validated_origins = tuple(_validate_origin(origin) for origin in self.allowed_origins)
        object.__setattr__(self, "allowed_origins", validated_origins)

        if not _is_positive_int(self.max_body_bytes):
            raise ValueError("max_body_bytes must be a positive integer.")
        if not _is_positive_int(self.max_comments):
            raise ValueError("max_comments must be a positive integer.")
        if not _is_positive_int(self.max_comment_chars):
            raise ValueError("max_comment_chars must be a positive integer.")

        if not isinstance(self.enable_topics, bool):
            raise ValueError("enable_topics must be a bool.")

        if isinstance(self.embedding_model_dir, str):
            if not self.embedding_model_dir.strip():
                raise ValueError("embedding_model_dir must be a non-empty Path or None.")
            object.__setattr__(self, "embedding_model_dir", Path(self.embedding_model_dir))
        elif self.embedding_model_dir is not None and not isinstance(
            self.embedding_model_dir, Path
        ):
            raise ValueError("embedding_model_dir must be a Path or None.")

        if self.embedding_expected_sha256 is not None:
            if not isinstance(
                self.embedding_expected_sha256, str
            ) or not _SHA256_HEX_RE.fullmatch(self.embedding_expected_sha256.strip().lower()):
                raise ValueError(
                    "embedding_expected_sha256 must be a 64-character hexadecimal SHA-256 string when provided."
                )
            object.__setattr__(
                self,
                "embedding_expected_sha256",
                self.embedding_expected_sha256.strip().lower(),
            )


def verify_api_token(headers: Mapping[str, str], expected_token: str) -> bool:
    """Constant-time verification for `X-CivicLens-Token` or `Authorization: Bearer`."""
    expected_bytes = expected_token.encode("utf-8")
    x_token = headers.get("x-civiclens-token")
    auth_header = headers.get("authorization")

    if x_token is None and auth_header is None:
        return False

    if x_token is not None:
        if not x_token or not hmac.compare_digest(x_token.encode("utf-8"), expected_bytes):
            return False

    if auth_header is not None:
        parts = auth_header.split(None, 1)
        if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1]:
            return False
        if not hmac.compare_digest(parts[1].encode("utf-8"), expected_bytes):
            return False

    return True


def _verify_expected_sha256(loaded: LoadedCheckpoint, expected_sha256: str | None) -> None:
    if expected_sha256 is None:
        return
    actual_sha = loaded.metadata.get("artifact", {}).get("sha256")
    if not isinstance(actual_sha, str) or not actual_sha.strip():
        raise ChecksumMismatchError(
            "Loaded checkpoint metadata is missing a verified artifact SHA-256 digest."
        )
    if not hmac.compare_digest(actual_sha.strip().lower(), expected_sha256.strip().lower()):
        raise ChecksumMismatchError(
            "Loaded checkpoint SHA-256 digest does not match configured expected_sha256."
        )


async def _read_bounded_body(request: Request, max_body_bytes: int) -> bytes:
    """Read request body while strictly bounding both Content-Length and streamed bytes."""
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared = int(content_length.strip())
        except ValueError as exc:
            raise _ApiError(400, "invalid_request", "Invalid Content-Length header.") from exc
        if declared < 0:
            raise _ApiError(400, "invalid_request", "Invalid Content-Length header.")
        if declared > max_body_bytes:
            raise _ApiError(
                413,
                "payload_too_large",
                f"Request body exceeds maximum allowed size of {max_body_bytes} bytes.",
            )

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        if not chunk:
            continue
        total += len(chunk)
        if total > max_body_bytes:
            raise _ApiError(
                413,
                "payload_too_large",
                f"Request body exceeds maximum allowed size of {max_body_bytes} bytes.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _extract_model_id(metadata: Mapping[str, Any]) -> str:
    config = metadata.get("config")
    if isinstance(config, Mapping):
        exp_id = config.get("experiment_id")
        if isinstance(exp_id, str) and _SAFE_MODEL_ID_RE.fullmatch(exp_id.strip()):
            return exp_id.strip()
    return "unknown"


def _extract_model_sha256(metadata: Mapping[str, Any]) -> str | None:
    artifact = metadata.get("artifact")
    if isinstance(artifact, Mapping):
        sha = artifact.get("sha256")
        if isinstance(sha, str) and sha.strip():
            return sha
    return None


def _validate_topics_request(payload: Any) -> list[tuple[str, str]]:
    """Validate the v1 POST /v1/topics request payload without echoing untrusted values."""
    if not isinstance(payload, dict):
        raise _ApiError(422, "invalid_request", "Invalid topics request payload.")

    schema_version = payload.get("schemaVersion")
    if isinstance(schema_version, bool) or schema_version != API_SCHEMA_VERSION:
        raise _ApiError(
            422,
            "invalid_request",
            "Unsupported topics request version (expected 1).",
        )

    post_ref = payload.get("postRef")
    if not isinstance(post_ref, str) or not post_ref.strip():
        raise _ApiError(422, "invalid_request", "Invalid post reference.")

    actionable_comments = payload.get("actionableComments")
    if not isinstance(actionable_comments, list):
        raise _ApiError(422, "invalid_request", "Malformed actionableComments list.")

    pairs: list[tuple[str, str]] = []
    seen_refs: set[str] = set()
    for item in actionable_comments:
        if not isinstance(item, dict):
            raise _ApiError(
                422,
                "invalid_request",
                "Malformed comment record in actionableComments.",
            )
        ref = item.get("commentRef")
        text = item.get("text")
        # Escaped lone surrogates survive json.loads but cannot be sent as UTF-8.
        try:
            for value in (ref, text):
                if isinstance(value, str):
                    value.encode("utf-8")
        except UnicodeEncodeError:
            raise _ApiError(400, "invalid_json", "Request body must be valid JSON.") from None
        if not isinstance(ref, str) or not ref.strip() or ref in seen_refs:
            raise _ApiError(
                422,
                "invalid_request",
                "Invalid or duplicate commentRef in actionableComments.",
            )
        if not isinstance(text, str):
            raise _ApiError(
                422,
                "invalid_request",
                "Comment text in actionableComments must be a string.",
            )
        seen_refs.add(ref)
        pairs.append((ref, text))

    return pairs


def create_app(
    config: ServiceConfig,
    *,
    checkpoint: LoadedCheckpoint | None = None,
    topic_embedder: EmbeddingProvider | None = None,
) -> FastAPI:
    """Build the local FastAPI inference application backed by a verified checkpoint."""
    if not isinstance(config, ServiceConfig):
        raise TypeError("config must be a ServiceConfig instance.")

    if checkpoint is None:
        if config.checkpoint_dir is None:
            raise ValueError(
                "checkpoint_dir must be configured when no preloaded checkpoint is injected."
            )
        loaded = load_checkpoint(
            config.checkpoint_dir,
            verify_sha256=True,
            expected_sha256=config.expected_sha256,
        )
    else:
        loaded = checkpoint

    _verify_expected_sha256(loaded, config.expected_sha256)

    threshold = float(loaded.decision_threshold)
    if not math.isfinite(threshold):
        raise ValueError("Loaded checkpoint decision_threshold must be finite.")

    resolved_topic_embedder: EmbeddingProvider | None = None
    if topic_embedder is not None:
        if not isinstance(topic_embedder, EmbeddingProvider):
            raise TypeError("topic_embedder must implement EmbeddingProvider.")
        resolved_topic_embedder = topic_embedder
    elif config.enable_topics and config.embedding_model_dir is not None:
        resolved_topic_embedder = SentenceTransformerEmbedder(
            model_dir=config.embedding_model_dir,
            expected_sha256=config.embedding_expected_sha256,
            local_files_only=True,
        )

    app = FastAPI(
        title="CivicLens Local NLP Inference Service",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    # Inner middleware adds privacy headers; outer CORSMiddleware ensures CORS headers
    # are present even on structured 4xx/5xx responses for allowlisted origins.
    app.add_middleware(_SecurityHeadersMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(config.allowed_origins),
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-CivicLens-Token"],
    )

    @app.exception_handler(_ApiError)
    async def _handle_api_error(_request: Request, exc: _ApiError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": exc.code, "message": exc.message},
        )

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        _request: Request, _exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={"code": "invalid_request", "message": "Invalid request payload."},
        )

    @app.exception_handler(StarletteHTTPException)
    async def _handle_http_exception(
        _request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        code = "not_found" if exc.status_code == 404 else "http_error"
        message = "Endpoint not found." if exc.status_code == 404 else "Request could not be processed."
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": code, "message": message},
        )

    @app.exception_handler(Exception)
    async def _handle_unexpected_error(_request: Request, _exc: Exception) -> JSONResponse:
        return JSONResponse(
            status_code=500,
            content={"code": "inference_error", "message": "Internal inference failure."},
        )

    model_id = _extract_model_id(loaded.metadata)
    model_sha256 = _extract_model_sha256(loaded.metadata)

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "ready": True,
            "modelLoaded": True,
            "schemaVersion": API_SCHEMA_VERSION,
        }

    @app.get("/metadata")
    async def metadata() -> dict[str, Any]:
        return {
            "schemaVersion": API_SCHEMA_VERSION,
            "modelId": model_id,
            "providerVersion": loaded.provider_version,
            "normalizationVersion": loaded.normalization_version,
            "modelSha256": model_sha256,
            "decisionThreshold": threshold,
            "thresholdPolicy": loaded.threshold_policy,
            "calibrationMethod": loaded.calibration_method,
            "capabilities": {
                "supportsConfidence": True,
                "confidenceCalibrated": bool(loaded.confidence_calibrated),
            },
            "defaults": {
                "includeRepliesInAnalysis": False,
            },
            "limits": {
                "maxBodyBytes": config.max_body_bytes,
                "maxComments": config.max_comments,
                "maxCommentChars": config.max_comment_chars,
            },
            "topics": {
                "enabled": bool(config.enable_topics),
                "providerVersion": TOPICS_PROVIDER_VERSION if config.enable_topics else None,
            },
        }

    @app.post("/v1/analyze")
    async def analyze(request: Request) -> JSONResponse:
        if not verify_api_token(request.headers, config.api_token):
            return JSONResponse(
                status_code=401,
                content={
                    "code": "unauthorized",
                    "message": "Missing or invalid authentication token.",
                },
                headers={"WWW-Authenticate": "Bearer"},
            )

        raw_body = await _read_bounded_body(request, config.max_body_bytes)
        try:
            payload = json.loads(
                raw_body.decode("utf-8"),
                parse_constant=_reject_json_constant,
            )
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            return JSONResponse(
                status_code=400,
                content={
                    "code": "invalid_json",
                    "message": "Request body must be valid JSON.",
                },
            )

        if isinstance(payload, dict):
            batch = payload.get("batch")
            if isinstance(batch, dict):
                comments = batch.get("comments")
                if isinstance(comments, list):
                    if len(comments) > config.max_comments:
                        return JSONResponse(
                            status_code=413,
                            content={
                                "code": "batch_too_large",
                                "message": (
                                    f"Batch exceeds maximum allowed comment count of "
                                    f"{config.max_comments}."
                                ),
                            },
                        )
                    for comment in comments:
                        if isinstance(comment, dict):
                            text = comment.get("text")
                            if isinstance(text, str) and len(text) > config.max_comment_chars:
                                return JSONResponse(
                                    status_code=422,
                                    content={
                                        "code": "comment_too_long",
                                        "message": (
                                            f"Comment text exceeds maximum allowed length of "
                                            f"{config.max_comment_chars} characters."
                                        ),
                                    },
                                )

        try:
            result = analyze_batch_with_checkpoint(
                payload,
                loaded,
                already_normalized=False,
            )
        except ContractValidationError as exc:
            return JSONResponse(
                status_code=422,
                content={"code": "invalid_request", "message": str(exc)},
            )
        except Exception:
            return JSONResponse(
                status_code=500,
                content={
                    "code": "inference_error",
                    "message": "Internal inference failure.",
                },
            )

        return JSONResponse(status_code=200, content=result)

    @app.post("/v1/topics")
    async def topics(request: Request) -> JSONResponse:
        if not verify_api_token(request.headers, config.api_token):
            return JSONResponse(
                status_code=401,
                content={
                    "code": "unauthorized",
                    "message": "Missing or invalid authentication token.",
                },
                headers={"WWW-Authenticate": "Bearer"},
            )

        raw_body = await _read_bounded_body(request, config.max_body_bytes)
        try:
            payload = json.loads(
                raw_body.decode("utf-8"),
                parse_constant=_reject_json_constant,
            )
        except (ValueError, RecursionError):
            return JSONResponse(
                status_code=400,
                content={
                    "code": "invalid_json",
                    "message": "Request body must be valid JSON.",
                },
            )

        if isinstance(payload, dict):
            raw_comments = payload.get("actionableComments")
            if isinstance(raw_comments, list):
                if len(raw_comments) > config.max_comments:
                    return JSONResponse(
                        status_code=413,
                        content={
                            "code": "batch_too_large",
                            "message": (
                                f"Batch exceeds maximum allowed comment count of "
                                f"{config.max_comments}."
                            ),
                        },
                    )
                for comment in raw_comments:
                    if isinstance(comment, dict):
                        text = comment.get("text")
                        if isinstance(text, str) and len(text) > config.max_comment_chars:
                            return JSONResponse(
                                status_code=422,
                                content={
                                    "code": "comment_too_long",
                                    "message": (
                                        f"Comment text exceeds maximum allowed length of "
                                        f"{config.max_comment_chars} characters."
                                    ),
                                },
                            )

        pairs = _validate_topics_request(payload)

        if not config.enable_topics:
            return JSONResponse(
                status_code=200,
                content={
                    "status": "unavailable",
                    "reason": "Topic modeling is not enabled on this service.",
                    "overlappingAssignments": False,
                    "items": [],
                    "unassignedCommentRefs": [ref for ref, _ in pairs],
                },
            )

        try:
            topic_result = discover_topics(
                pairs,
                embedder=resolved_topic_embedder,
            )
        except TopicInputError:
            return JSONResponse(
                status_code=422,
                content={
                    "code": "invalid_request",
                    "message": "Invalid topics request payload.",
                },
            )
        except Exception:
            return JSONResponse(
                status_code=500,
                content={
                    "code": "inference_error",
                    "message": "Internal inference failure.",
                },
            )

        # An unavailable provider can include exception text in its reason.
        if topic_result["status"] == "unavailable":
            topic_result["reason"] = "The local topic embedding model is unavailable."
        return JSONResponse(status_code=200, content=topic_result)

    return app


def run_server(config: ServiceConfig) -> None:
    """Start the local loopback-only Uvicorn inference server."""
    if not isinstance(config, ServiceConfig):
        raise TypeError("config must be a ServiceConfig instance.")
    if config.host != LOOPBACK_HOST:
        raise ValueError("Service requires the IPv4 loopback address 127.0.0.1.")
    app = create_app(config)
    uvicorn.run(
        app,
        host=config.host,
        port=config.port,
        log_level="warning",
        access_log=False,
    )
