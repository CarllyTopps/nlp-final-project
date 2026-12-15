# Cross-component tests

This directory is for cross-component contract tests, integration scenarios, and shared synthetic fixtures that multiple components reuse. Keep component-specific unit tests inside the corresponding component (`components/*/tests/`).

## Layout

- [nlp/](nlp/) — Shared synthetic dataset release fixtures and cross-component QA tests for the NLP engine (`civiclens_nlp`):
  - [synthetic_fixtures.py](nlp/synthetic_fixtures.py) — Strictly invented miniature 34-column synthetic release archives, deterministic seed-42 balanced view derivation, and v1 `CollectionResult` batch builders (zero restricted or live corpus data).
  - [test_dataset_integrity_gates.py](nlp/test_dataset_integrity_gates.py) — SHA-256 verification, archive safety, schema/manifest fault rejection, split disjointness, word-trigram Jaccard threshold boundaries (`<0.85`, `==0.85`, `>0.85`, `<8` tokens), hard `test.csv` lock verification, and privacy redaction checks.
  - [test_pipeline_qa_gates.py](nlp/test_pipeline_qa_gates.py) — Tagalog `"NA"` preservation, 33-column forbidden feature blocklist + metadata-mutation invariance, evaluation-only OOV isolation, multilingual normalization parity, deterministic repeatability, checkpoint SHA-256 reload parity, and Git-worktree write refusal.
  - [test_optimization_qa.py](nlp/test_optimization_qa.py) checks whether changing development rows affects training decisions, verifies calibration flags through checkpoint reload and the v1 result, and checks paired post resampling, calibration bins and aggregate error reports. Development-data invariance alone cannot establish isolation between training folds.
  - [test_analysis_contract_alignment.py](nlp/test_analysis_contract_alignment.py) — Cross-component v1 contract validation between `civiclens_nlp.predict` and [analysis-contract.ts](../components/chrome-extension/app/analysis-contract.ts) across complete, partial, reply-scope, zero-actionable, zero-analyzed, empty-after-normalization, and failed/malformed batches.

## Running the NLP QA suites

Using the isolated NLP engine environment (no restricted data or network access required):

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m pytest components/nlp-engine/tests tests/nlp -v
```

See the [testing guidelines](../docs/testing.md) for overall scope and acceptance criteria.
