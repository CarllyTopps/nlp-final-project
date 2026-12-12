# CivicLens — Citizen Feedback Intelligence

Course project for natural language processing.

The project studies actionable suggestions and requests in Filipino-English government social media comments. CivicLens is a proposed Chrome extension that helps Philippine government personnel find actionable feedback and explore topics in authorized Facebook comments.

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

The repository is in the product specification phase. Start with the [CivicLens product specification](docs/requirements.md), then review the [contributor instructions](AGENTS.md) and [architecture](docs/architecture.md). Implementation starts after specification approval. The [dataset repository](https://github.com/edisonmalasan/nlp-data) provides the labeled research data and its provenance.
