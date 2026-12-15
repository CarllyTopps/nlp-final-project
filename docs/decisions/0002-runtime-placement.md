# ADR 0002: Analysis runtime placement

**Status:** Adopted for v1 initial deployment — [Native Chrome collection](0005-native-collection.md) approved; **local Python FastAPI/Uvicorn inference service on `127.0.0.1`** approved for Stage 5 initial implementation and demonstration.

**Context:** The Chrome extension initiates comment collection and analysis against the shared v1 `AnalysisRequest` / `AnalysisResult` / `AnalysisProvider` contract (`components/chrome-extension/app/analysis-contract.ts`). With [ADR 0008](0008-final-nlp-model-selection.md) freezing `EXP-10` (`LinearSVC` + Word/char_wb TF-IDF + nested sigmoid calibration, `t = 0.335`) in the Python `scikit-learn` runtime (`components/nlp-engine/`), CivicLens needs a concrete initial inference placement that preserves strict component boundaries, preprocessing parity, and future deployment flexibility.

**Decision:**

1. **Initial runtime placement:** Serve frozen `EXP-10` from a local Python **FastAPI + Uvicorn** HTTP inference service inside `components/nlp-engine/` (`civiclens_nlp.api`), bound **exclusively to loopback (`127.0.0.1`)**.
2. **Modular contract boundary:** Expose `/health`, `/metadata`, and `/v1/analyze` implementing the existing v1 `AnalysisRequest` / `AnalysisResult` contract without introducing a competing schema. Model loading, SHA-256 verification, raw-text normalization (`normalize.py`), and batch classification (`predict.py`) remain owned by `components/nlp-engine/`.
3. **Security & privacy invariants:**
   - Refuse non-loopback bind hosts (`0.0.0.0` or external interfaces).
   - Require constant-time verified token authentication (`X-CivicLens-Token` or `Authorization: Bearer`) on `/v1/analyze`.
   - Restrict CORS to explicit allowlisted `chrome-extension://<id>` origins (never wildcard `*` with credentials).
   - Enforce bounded request size (`max_body_bytes`, `max_comments`, `max_comment_chars`) and graceful structured HTTP errors (`401`, `413`, `422`, `500`, `503`).
   - Never log raw Facebook comments, PII, request payloads, or local host paths in HTTP responses or logs.
   - Keep binary checkpoints (`model.joblib`) strictly outside Git and verify SHA-256 on every startup load.
4. **Migration path:** Because the Chrome extension communicates strictly through the v1 `AnalysisProvider` interface and `/v1/analyze` HTTP contract, a future hosted backend deployment can reuse `civiclens_nlp` (or move the HTTP layer into a dedicated service) without rewriting the NLP engine or extension UI.

**Consequences:**

- Stage 5 implements and verifies the local inference service and contract compatibility using synthetic fixtures and frozen `EXP-10`.
- Stage 6 connects the extension through the existing v1 provider interface. The manifest grants `http://127.0.0.1/*` because Chrome match patterns cannot restrict ports. The provider restricts requests to the selected port and fixed service paths. Only analysis requests carry the session token. The operator starts and stops the Python process separately. Future packaging can manage that lifecycle without changing the analysis contract.
- The extension and service both use the literal IPv4 loopback address. Comprehensive end-to-end QA remains a separate Stage 7 decision.
- Persistence, multi-user authentication, and hosted TLS deployment remain out of scope for the local v1 demonstration and will be specified before any hosted rollout.
