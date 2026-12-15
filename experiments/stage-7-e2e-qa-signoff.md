# Stage 7 — End-to-End QA Sign-Off & Release Readiness Report

> **Verdict:** **PASS — Merge-Ready (pending explicit owner approval to merge `feat/nlp-engine` into `main`).** All 7 stages of the NLP Engine Development Roadmap (DEV-T005 through Stage 7) are complete and verified across the Facebook Collector, Chrome Extension (`dist-app`), and Local Loopback FastAPI NLP Service serving frozen `EXP-10`.

---

## 1. Automated Cross-Component End-to-End Verification Matrix (Stage 7A)

| Component / Suite | Command | Result | Coverage Highlights |
|---|---|---:|---|
| **Chrome Extension (`typecheck` + `test:app`)** | `npm run typecheck && npm run test:app` | **`83 / 83` PASS** | `native.test.ts`, `native-http.test.ts`, `native-settings.test.ts`, `native-api-qa.test.ts`, `native-loopback-ui.test.ts`, and new `native-e2e-stage7.test.ts` (offline recovery, `401` token correction recovery, full-page view `index.html?view=full`, `Model EXP-10` / `0.335` / `Calibrated P(actionable)` badges, `Topics unavailable`, zero URL/console/local-storage leakage) |
| **Facebook Collector** | `npm test` | **`58 / 58` PASS** | Multi-surface DOM extraction, share resolution, access/login/throttle guards, budget enforcement, deduplication, reply-scope isolation |
| **NLP Engine & API Security/Contract QA** | `pytest components/nlp-engine/tests tests/nlp -q` | **`91 / 91` PASS** | Training/OOF/calibration/thresholding invariants, leakage probes, reload parity, loopback-only `127.0.0.1` binding, constant-time token auth, pre-deserialization SHA-256 pin verification, `chrome-extension://`-only CORS, chunked UTF-8 byte & batch caps, sanitized error handlers |
| **Real Local Loopback Smoke (`EXP-10`)** | `tests/nlp/loopback_smoke.py <exp-10>` | **PASS** | Bit-identical parity vs direct frozen `EXP-10` (`t = 0.335`, SHA-256 `3832f5c2...`) across `5`-comment (`includeRepliesInAnalysis`: `false` & `true`), `2,000`-comment chunked (`1,600` analyzed / `400` excluded), and `400`-comment oversized Unicode batches, plus Chromium panel UI check |
| **Python Dependency Integrity** | `pip check` | **PASS** | `No broken requirements found.` (`requirements-lock.txt` pinned binary wheels for Python 3.14.2) |

**Total automated tests verified locally:** **`232 / 232` tests + live loopback `EXP-10` smoke = 100% PASS.**

---

## 2. Security, Packaging, Documentation & Branch-History Audit (Stage 7B)

| Audit Gate | Verified Result |
|---|---|
| **Manifest V3 least-privilege permissions** (`components/chrome-extension/app/manifest.json`) | **PASS** — `permissions`: `sidePanel`, `scripting`, `storage`, `declarativeNetRequest`, `alarms`; `optional_host_permissions`: `https://www.facebook.com/*`, `http://127.0.0.1/*` (strictly opt-in; zero `<all_urls>`, zero `0.0.0.0`); `optional_permissions`: `webRequest`. |
| **Production bundle hygiene (`dist-app`)** | **PASS** — Clean Vite/esbuild bundle (`dist-app/assets/index-*.js`); `0` local machine paths, `0` tokens/secrets, `0` private data strings. |
| **Frozen model & credential isolation** | **PASS** — `0` `.joblib`, `.zip`, `.pkl`, or private human annotation CSVs (`thread_CARL_v2.csv`, `thread_KRENZ_v2.csv`, `training.zip`) tracked in Git; `EXP-10` SHA-256 verified pre-deserialization; session token stored in `chrome.storage.session` only and cleared on **Forget**. |
| **Full branch privacy scan (`origin/main..HEAD`)** | **PASS** — `0` hits across all changed tracked files on `feat/nlp-engine` for local paths, internal thread IDs, private review IDs, or credentials; private `docs/development/` remains untracked. |
| **Documentation & ADR alignment** | **PASS** — [ADR 0002](../docs/decisions/0002-runtime-placement.md), [ADR 0008](../docs/decisions/0008-final-nlp-model-selection.md), [NLP engine README](../components/nlp-engine/README.md), and [Chrome extension README](../components/chrome-extension/README.md#local-classification) document exact startup/shutdown (`Ctrl+C`), hidden-prompt token entry, extension ID CORS setup, and frozen `EXP-10` invariants. |

---

## 3. Optional Manual Smoke Checklist (Installed Chrome on an Authorized Post)

Automated Stage 7 QA uses synthetic offline fixtures only (zero live Facebook pages). When demonstrating in installed Chrome on an explicitly authorized public post:

1. Rebuild `components/chrome-extension/dist-app` (`npm run build:app`), load unpacked in `chrome://extensions`, and copy the extension ID.
2. Start the local service from the repo root with `--expected-sha256 3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378`, `--host 127.0.0.1`, `--allowed-origin "chrome-extension://<id>"`, and a fresh random `CIVICLENS_API_TOKEN` entered at the hidden prompt.
3. Open the CivicLens side panel, save port `8765` + session token in **Local NLP service**, approve `http://127.0.0.1/*` when prompted, and click **Check health** (`reachable and verified`).
4. Collect an authorized post, run **Run local NLP analysis**, verify `Model EXP-10` / `Threshold 0.335` / `Calibrated P(actionable)` badges, **Comments** filtering, **Open in full view** (`index.html?view=full`), and **Topics unavailable**.
5. Click **Forget** in **Local NLP service** and stop the Python terminal with `Ctrl+C`.

---

## 4. Known Boundaries & Non-Scope Items (Explicitly Preserved)

- **Topic modeling:** Intentionally `unavailable` in v1 (`topics.status = "unavailable"`, all actionable refs preserved in `unassignedCommentRefs`).
- **Reply analysis default:** `includeRepliesInAnalysis` defaults to `false` across API and UI pending future research policy change.
- **Holdout status:** `test.csv` and `test-40` were evaluated once in Stage 4 ([stage-4-final-holdout-evaluation.md](stage-4-final-holdout-evaluation.md)) and are spent; any future model family requires a newly collected independent holdout.
- **Branch merge:** `feat/nlp-engine` remains isolated from `main` pending explicit project owner approval to merge.
