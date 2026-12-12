# NLP Final Project

Course project for natural language processing.

The project studies actionable suggestions and requests in Filipino-English government social media comments. The product goal is a Chrome extension that lets users initiate analysis of a Facebook post and review classifications, topics, and statistics.

## Repository map

| Location | Purpose |
| --- | --- |
| [components/nlp-engine](components/nlp-engine/README.md) | Classification, linguistic features, training, evaluation, and topic modeling |
| [components/facebook-collector](components/facebook-collector/README.md) | Comment collection, extraction, preprocessing, and validation |
| [components/chrome-extension](components/chrome-extension/README.md) | Initiate analysis and present results |
| [contracts](contracts/README.md) | Draft data and integration interfaces shared across components |
| [experiments](experiments/README.md) | Research protocols and reproducibility notes |
| [tests](tests/README.md) | Cross-component checks and synthetic fixtures |
| [docs](docs/README.md) | Requirements, architecture, decisions, and roadmap |

The repository is in the foundation phase. Read the [contributor instructions](AGENTS.md), [requirements](docs/requirements.md), and [architecture](docs/architecture.md) before starting a component. The existing [dataset repository](https://github.com/edisonmalasan/nlp-data) provides the labeled research data and its provenance.
