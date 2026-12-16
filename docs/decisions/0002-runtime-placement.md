# ADR 0002: Analysis runtime placement

**Status:** Adopted for v1 — [Native Chrome collection](0005-native-collection.md) approved; **Option 2 (Pure In-Browser Inference)** adopted as the **default zero-setup v1 runtime** for frozen `EXP-10`, superseding the Stage 5 loopback-service-as-default placement while retaining the local Python FastAPI/Uvicorn service as a modular optional/future hosted backend.

**Context:** The Chrome extension initiates comment collection and analysis against the shared v1 `AnalysisRequest` / `AnalysisResult` / `AnalysisProvider` contract (`components/chrome-extension/app/analysis-contract.ts`). With [ADR 0008](0008-final-nlp-model-selection.md) freezing `EXP-10` (`LinearSVC` + placeholder-safe Word `(1, 2)` and `char_wb (3, 5)` TF-IDF + nested Platt sigmoid calibration, `t = 0.335`, `confidenceCalibrated = true`), Stage 5 initially verified a local loopback-only (`127.0.0.1`) Python FastAPI/Uvicorn service (`civiclens_nlp.api`). However, requiring everyday, non-technical Chrome extension users to install Python, manage a local server terminal, copy an extension ID, and configure ports and session tokens creates unnecessary operational friction when `EXP-10` is a compact linear model that can execute deterministically inside the browser.

**Options Considered:**

1. **Option 1 — Local Python FastAPI/Uvicorn service on `127.0.0.1` as default:** Preserves Python `scikit-learn` runtime directly and supports heavier future models, but requires end users to launch a local terminal process and manage session tokens for every run.
2. **Option 2 — Pure In-Browser Inference as default, retaining FastAPI/Uvicorn as a modular optional/future backend (Selected):** Exports frozen `EXP-10`'s learned TF-IDF vocabulary, IDF weights, linear coefficients, intercept, and Platt sigmoid parameters to a compact JSON artifact bundled into the extension build (`dist-app/exp10-model.json`) at build time, while keeping `civiclens_nlp.api` and `HttpAnalysisProvider` intact behind the v1 `AnalysisProvider` boundary.
3. **Option 3 — Hosted remote inference API for v1:** Eliminates local setup, but introduces server hosting, TLS, multi-user authentication, and transmission of public comments off the user's device, which are out of scope for v1.

**Decision:**

1. **Default zero-setup runtime (Pure In-Browser Inference):** Run frozen `EXP-10` directly inside the Chrome extension via `BrowserAnalysisProvider` (`components/chrome-extension/app/browser-analysis.ts`), implementing the shared v1 `AnalysisProvider` interface with **exact numerical parity** to Python `EXP-10` (`civiclens_nlp/normalize.py`, `features.py`, and `predict.py` — including Stage 1/2 normalization, placeholder-safe lowercasing, sublinear L2-normalized Word `(1, 2)` and `char_wb (3, 5)` TF-IDF scoring, Platt sigmoid calibration, and frozen threshold `t = 0.335`).
2. **External model governance and build-time bundling:**
   - Export the frozen checkpoint offline via `civiclens_nlp.export_browser` (`python -m civiclens_nlp export-browser`), which verifies `model.joblib` SHA-256 against `metadata.json` (and optional `--expected-sha256`, failing closed on mismatch) and writes only learned vocabulary terms, IDF values, linear coefficients, intercept, Platt sigmoid parameters, and frozen metadata — zero training rows, raw comments, or private annotations.
   - Keep both binary checkpoints (`model.joblib`) and exported browser model JSON files strictly outside public Git.
   - At extension build time, `components/chrome-extension/build-app.mjs` copies the external JSON artifact (configured via `CIVICLENS_BROWSER_MODEL_PATH`) into the gitignored build output `components/chrome-extension/dist-app/exp10-model.json`.
   - At runtime, verify the exported JSON bytes against the pinned SHA-256 before parsing and validating the frozen model metadata. If the file is missing, unreadable or invalid, return `unavailable`, preserve the collected batch and allow another attempt. Never substitute an HTTP provider or simulated predictions.
3. **Preserved modular optional / future hosted backend:** Retain the Stage 5 Python **FastAPI + Uvicorn** inference service (`components/nlp-engine/src/civiclens_nlp/api.py`, exposing `/health`, `/metadata`, and `/v1/analyze`) and `HttpAnalysisProvider` (`components/chrome-extension/app/http-analysis.ts`) behind the same v1 `AnalysisProvider` / `AnalysisRequest` / `AnalysisResult` contract. Preserve all Stage 5 security invariants on the HTTP service:
   - Bind exclusively to loopback (`127.0.0.1`) for local use; refuse non-loopback bind hosts (`0.0.0.0` or external interfaces) unless separately specified for a future hosted deployment.
   - Require constant-time verified token authentication (`X-CivicLens-Token` or `Authorization: Bearer`) on `/v1/analyze`.
   - Restrict CORS to explicit allowlisted `chrome-extension://<id>` origins (never wildcard `*` with credentials).
   - Enforce bounded request size (`max_body_bytes`, `max_comments`, `max_comment_chars`) and graceful structured HTTP errors (`400`, `401`, `413`, `422`, `500`, `503`).
   - Never log raw Facebook comments, PII, request payloads, tokens, or local host paths in HTTP responses or logs.
   - Verify `model.joblib` SHA-256 on every startup load.
4. **Simplified end-user contract and privacy invariants:** Everyday Chrome extension users require zero terminal commands, Python installation, ports, or API tokens. Comment text stays inside the browser and trusted `chrome.storage.session` until cleared, revoked, or the browser session ends. `includeRepliesInAnalysis` defaults to `false`, and topic modeling remains explicitly `unavailable`.

**Rationale:**

- Eliminates setup friction for non-technical users while preserving 100% local privacy (no comment data leaves the browser).
- `EXP-10`'s linear TF-IDF + Platt sigmoid architecture translates cleanly to deterministic TypeScript/JavaScript with exact numerical parity and sub-second batch latency.
- Retaining the verified `civiclens_nlp.api` and `HttpAnalysisProvider` modules behind `AnalysisProvider` preserves a clean migration path if a future release adopts heavier models (such as transformers or topic modeling) or an authorized hosted API.

**Consequences:**

- Everyday extension builds bundled with `exp10-model.json` work out of the box after loading unpacked `dist-app/` in Chrome, with no local service process or loopback permission prompt required.
- Production packaging requires the verified external export. A failed input check must leave the existing package intact. CI and local application tests use a separate model-free `dist-test-app/` with synthetic fixtures. Never install that test build for normal use. See the [extension build instructions](../../components/chrome-extension/README.md).
- Extension UI complexity is reduced for non-IT users by removing local-service configuration UI, synthetic demo controls and the unused Topics tab while retaining the v1 analysis contract.
- The local FastAPI/Uvicorn service remains tested and available for developer verification, Python/JS parity checks, and future hosted deployment adaptation. Persistence, multi-user authentication, and hosted TLS deployment remain out of scope for v1 and require separate specification before any hosted rollout.
