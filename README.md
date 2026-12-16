# CivicLens

CivicLens is a Chrome extension built for reviewing Filipino, English, and code-switched Facebook comments on Philippine government posts. It collects comments from one authorized post and uses a frozen text classifier to surface actionable suggestions for human review.

[![CI](https://github.com/CarllyTopps/nlp-final-project/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/CarllyTopps/nlp-final-project/actions/workflows/ci.yml)

**Project status.** The course prototype is complete and available as an unpacked extension when built with the verified model export. Chrome Web Store publication is pending.

[Install](#install) · [Use CivicLens](#use-civiclens) · [Research and evaluation](#research-and-evaluation) · [Run tests](#run-tests)

## Why actionability?

A comment such as “Please repair the lights near the market” contains a specific request regardless of its tone. A positive or negative sentiment label alone cannot tell a reviewer whether a comment proposes a concrete action. CivicLens studies this distinction and gives reviewers a way to find, read, and check predicted suggestions in context.

- Collect eligible comments within explicit time, record, and interaction limits, with coverage and stop reasons.
- Classify eligible text locally as **Actionable** or **Other**, with a calibrated actionability score and an explicit **Not analyzed** state.
- Review counts in **Overview**, search and filter individual records in **Comments**, or open the same session in a full-page view.

## Prototype screenshots

These screenshots show the packaged CivicLens extension running frozen EXP-10 on invented civic comments. The side panel moves from post entry to results. The full-page view opens the same results with search and filters.

<table>
<tr>
<th scope="col">Post entry</th>
<th scope="col">Analysis overview</th>
</tr>
<tr>
<td><img src="docs/assets/readme/landing.png" width="325" alt="CivicLens side panel with a post URL, Advanced options, and Analyze"></td>
<td><img src="docs/assets/readme/overview.png" width="325" alt="Side-panel overview with five actionable suggestions out of eight analyzed comments"></td>
</tr>
</table>

![Full-page Comments view with search, filters, and calibrated scores for invented comments](docs/assets/readme/full-view.png)

## Install

**Requirements.** Use Chrome 120+, Git, and Node.js 24+ with npm. Python 3.14.2 is the documented environment for checkpoint export, engine tests, and the optional inference service. A prebuilt browser model export removes the Python requirement for extension setup.

### Obtain the model

Obtain the approved EXP-10 browser JSON export through the project maintainers and keep it outside the checkout. The public repository provides the code and instructions for exporting from an authorized checkpoint. Production builds require the exact pinned JSON bytes and check their SHA-256 before packaging. Chrome verifies the asset again when analysis loads it. [Model export instructions](components/chrome-extension/README.md#build-and-bundle-the-in-browser-model-developers) · [Artifact handling](docs/security.md)

### Build and load the extension

Run in PowerShell and replace the model path with the approved export location.

```powershell
git clone https://github.com/CarllyTopps/nlp-final-project.git
Set-Location nlp-final-project/components/chrome-extension
npm ci
$env:CIVICLENS_BROWSER_MODEL_PATH = "C:/path/to/exp-10-browser.json"
npm run build:app
```

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Choose **Load unpacked** and select `components/chrome-extension/dist-app` from the clone.
3. Open CivicLens from the Chrome toolbar. After rebuilding, reload the unpacked extension in Chrome. Reloading can clear the current session.

Use `dist-app` for the prototype. The test build in `dist-test-app` uses synthetic fixtures, and `dist` is the legacy snapshot harness. [Extension build and installation guide](components/chrome-extension/README.md#native-collector-app)

## Use CivicLens

1. Paste a supported Facebook permalink or a supported share link whose destination you are authorized to access. If prompted, approve Chrome's Facebook site access. Sign in directly through Facebook when the source requires it.
2. Choose **Analyze** to collect comments. **Advanced options** sets collection limits and can include replies when authorized. Use **Cancel** to stop the run.
3. Check the collected count, coverage, and stop reason. Click **Run analysis**. Reply collection and reply analysis are separate choices, both off by default.
4. Review the actionable share in **Overview**. It uses the number of analyzed records as its denominator. Use **Comments** to inspect labels, confidence, and excluded records. **Open in full view** opens a regular extension tab with the same results.
5. If the model cannot load, the collected comments remain readable. Restore the verified production package as needed, then retry analysis. **Clear results** ends the current run's review session.

[Usage and troubleshooting](components/chrome-extension/README.md#install-and-use-in-chrome-zero-terminal-required-for-end-users)

## How it works

```mermaid
flowchart LR
    A["Chrome side panel"] -->|"Authorized post URL"| B["MV3 service worker"]
    B -->|"Verified tab and document"| C["Facebook DOM collector"]
    C -->|"CollectionResult v1"| B
    B -->|"Validated session batch"| A
    A -->|"AnalysisRequest v1"| D["In-browser EXP-10"]
    M["Bundled, verified model export"] --> D
    D -->|"AnalysisResult v1"| A
    A --> E["Overview, Comments and full-page view"]
```

| Component | Responsibility |
| --- | --- |
| [Chrome extension](components/chrome-extension/README.md) | Coordinates one run, handles permissions, loads the model, and presents the results. |
| [Facebook comment collector](components/facebook-collector/README.md) | Reads a rendered thread, verifies the target, and returns batch-scoped comment references, reply relationships, and coverage. |
| [NLP engine](components/nlp-engine/README.md) | Owns normalization, training, evaluation, model export, and optional local services. |

**Collection.** The worker reuses an eligible active tab showing the matching post. Otherwise it opens a temporary inactive tab and cleans it up after the run, subject to safeguards for user navigation. The active-tab path can expand comment controls and temporarily restrict navigation. The inactive tab is visible in Chrome's tab strip. Comment batches stay in trusted extension session storage and are cleared on request, replacement, revocation, or session end. [Shared contracts](contracts/README.md) · [Collection decision](docs/decisions/0005-native-collection.md) · [Navigation safeguards](docs/decisions/0007-extension-navigation.md)

**Inference.** The extension runs EXP-10 in Chrome using the packaged JSON model. The optional authenticated FastAPI/Uvicorn service binds to `127.0.0.1` and implements the same v1 analysis contract for developer use. The production extension uses its browser provider and reports unavailable analysis when the model fails verification. [Runtime decision](docs/decisions/0002-runtime-placement.md)

## Research and evaluation

### Dataset and human agreement

The version 2 corpus contains **12,073 comments** with binary labels (`1` Actionable, `0` Other). The training pipeline uses normalized comment text and post-grouped splits. The balanced training view is a subset of natural training.

| Partition | Records | Role |
| --- | ---: | --- |
| Natural training | 8,452 | Training and grouped cross-validation |
| Balanced training view | 2,496 | Controlled comparison within natural training |
| Development | 1,811 | Candidate comparison |
| Test | 1,810 | One-shot evaluation after the model freeze |

The corpus labels have an LLM-assisted provenance. Two human annotators independently rated a stratified **300-comment sample**, drawn with 150 examples from each dataset label. They agreed on **281 of 300 comments (93.67%)**, with **Cohen's κ = 0.8716**. The sample includes 205 training, 55 development, and 40 test comments. Agreement describes the reviewers' judgments on that sample. The 40 test comments were evaluated separately as a subgroup of the full test set. [Dataset and annotation provenance](https://github.com/edisonmalasan/nlp-data/blob/033d5ce337c15d03dc10a547b6842944f119c79b/docs/ANNOTATION_PROVENANCE.md) · [Human-reference analysis](experiments/stage-3a-human-reference-validation.md)

### Frozen EXP-10

EXP-10 combines word TF-IDF (1–2 grams) and word-boundary character TF-IDF (3–5 grams) with a linear support vector classifier. Platt sigmoid calibration and threshold selection used nested, post-grouped, out-of-fold predictions. The chosen threshold is **0.335**. The browser ports the training-time normalization and scores the exported parameters locally. [Baselines](experiments/dev-t005c-exploratory-baselines.md) · [Optimization](experiments/dev-t006-model-optimization.md) · [Model freeze](docs/decisions/0008-final-nlp-model-selection.md)

### One-shot holdout

The full test set has 267 Actionable and 1,543 Other comments by dataset label. EXP-10 was selected before the test run.

| Model | Actionable precision | Actionable recall | Actionable F1 | Macro-F1 | Average precision |
| --- | ---: | ---: | ---: | ---: | ---: |
| **EXP-10** (selected) | 0.6391 | 0.7228 | 0.6784 | 0.8092 | 0.7015 |
| EXP-08 (comparator) | 0.6060 | 0.7603 | 0.6744 | 0.8047 | 0.7054 |
| EXP-03 (baseline) | 0.5033 | 0.8464 | 0.6313 | 0.7702 | 0.6666 |

Compared with EXP-03, EXP-10 reduced false positives from 223 to 109 while increasing false negatives from 41 to 74. Its Actionable F1 gain was 0.0471 (paired post-cluster bootstrap 95% CI 0.0145–0.0780). The EXP-10 versus EXP-08 interval included zero. The full report includes subgroup results, holdout sensitivity checks, and uncertainty. [Stage 4 report](experiments/stage-4-final-holdout-evaluation.md) · [Aggregate results](experiments/stage-4-final-holdout-summary.json)

## Technology and repository layout

| Stack | Location | Purpose |
| --- | --- | --- |
| TypeScript, React, Vite, esbuild, Chrome MV3 | [components/chrome-extension](components/chrome-extension/README.md) | Worker, side panel, full-page view, and in-browser scoring |
| TypeScript, Playwright | [components/facebook-collector](components/facebook-collector/README.md) | Shared extraction and independent collector host |
| Python, scikit-learn, FastAPI, Uvicorn | [components/nlp-engine](components/nlp-engine/README.md) | Training, evaluation, export, and optional loopback service |
| Node test runner, Playwright Chromium, pytest, GitHub Actions | [tests](tests/README.md) · [CI workflow](.github/workflows/ci.yml) | Synthetic component, contract, packaging, and integration tests |
| Markdown and JSON | [docs](docs/README.md) · [experiments](experiments/README.md) | Architecture, decisions, and research evidence |

## Run tests

From the repository root, install each component's locked dependencies before its checks. The extension test build uses a separate output directory and runs with synthetic fixtures. The verified production model is only needed for the production build.

```powershell
Push-Location components/facebook-collector
npm ci
npm run typecheck
npm test
Pop-Location

Push-Location components/chrome-extension
npm ci
npx playwright install chromium
npm run typecheck
npm run test:build
npm run test:app
npm test
Pop-Location
```

For engine and cross-component checks, create the documented Python environment first, then run from the repository root. [Python setup](components/nlp-engine/README.md#isolated-python-3142-setup)

```powershell
components/nlp-engine/.venv/Scripts/python.exe -m pytest components/nlp-engine/tests tests/nlp -v
```

CI verifies synthetic workflows on Windows. Separate offline QA loaded the packaged model in installed Chrome and verified real-model scores on invented comments plus missing or invalid asset recovery. Historical live collection trials measured partial coverage under specific authorized conditions. [Testing guide](docs/testing.md) · [Release CI](https://github.com/CarllyTopps/nlp-final-project/actions/runs/49698583225) · [Native collection evidence](components/chrome-extension/native-evaluation.md)

## Deployment and limitations

The project can be installed locally in Developer Mode. Public distribution through the Chrome Web Store is pending publisher registration, a verified release ZIP, listing and privacy disclosures, and Google's review. The build's verified model export and permitted distribution are part of release preparation. [Chrome Web Store publishing guide](https://developer.chrome.com/docs/webstore/publish)

- **Collection scope.** The prototype handles one supported post at a time. Facebook layouts, sign-in, permissions, throttling, collapsed or translated text, and collection limits can reduce coverage. Public visibility alone does not authorize automated collection. [Security and data handling](docs/security.md)
- **Model scope.** The classifier sees comment text. It can miss suggestions that depend on thread context, irony, or local knowledge. Test results concern the available dataset labels and sources. The human-reference test subgroup is small.
- **Topics.** The optional local topic endpoint exists for experimentation. The production extension hides Topics pending quality validation. [NLP engine](components/nlp-engine/README.md#optional-local-topic-discovery)
- **Future work.** Evaluate topic usefulness on authorized examples and expand evidence across sources and language slices. A separate approved Meta API integration could enable independent background collection for eligible Pages.

## Research references and acknowledgments

CivicLens was developed as a Saint Louis University NLP course project. Thanks to the research and development team, including Carl and Krenz for the independent annotation of the designated sample.

- [Dataset repository and provenance](https://github.com/edisonmalasan/nlp-data)
- [Experiment index and reproducibility records](experiments/README.md)
- [Architecture decisions](docs/decisions/README.md)
- [Chrome extension documentation](https://developer.chrome.com/docs/extensions/)
