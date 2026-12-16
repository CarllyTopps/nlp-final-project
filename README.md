# CivicLens — Citizen Feedback Intelligence

Course project for natural language processing.

The project studies actionable suggestions and requests in Filipino-English government social media comments. CivicLens is a Chrome extension for reviewing authorized Facebook comments. It classifies actionable suggestions in the browser with frozen EXP-10. The production interface includes Overview and Comments. Topic discovery remains experimental and hidden.

## Repository map

| Location | Purpose |
| --- | --- |
| [components/nlp-engine](components/nlp-engine/README.md) | Classification, linguistic features, training, evaluation, and topic modeling |
| [components/facebook-collector](components/facebook-collector/README.md) | Comment collection, extraction, preprocessing, and validation |
| [components/chrome-extension](components/chrome-extension/README.md) | Initiate analysis and present results |
| [contracts](contracts/README.md) | Shared collection and analysis interfaces |
| [experiments](experiments/README.md) | Research protocols and reproducibility notes |
| [tests](tests/README.md) | Cross-component checks and synthetic fixtures |
| [docs](docs/README.md) | Requirements, architecture, decisions, and roadmap |

The [standalone collector](components/facebook-collector/README.md), [native Chrome collector](components/chrome-extension/README.md#native-collector-app) and separate [snapshot harness](components/chrome-extension/README.md#collector-test-harness) are available. See [native evaluation](components/chrome-extension/native-evaluation.md) for partial collection results and remaining verification. Collection can interact with a matching active post or open a temporary inactive tab. The [production build](components/chrome-extension/README.md#build-and-bundle-the-in-browser-model-developers) requires the verified external model export, which is excluded from Git. The packaged extension needs no Python service.

Start with the [documentation index](docs/README.md), [contributor instructions](AGENTS.md) and [product specification](docs/requirements.md). The [dataset repository](https://github.com/edisonmalasan/nlp-data) provides the labeled research data and its provenance.
