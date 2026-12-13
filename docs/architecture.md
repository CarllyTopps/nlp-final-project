# Architecture

## Confirmed component boundaries

| Component | Owns | Interfaces with |
| --- | --- | --- |
| [NLP engine](../components/nlp-engine/README.md) | Training, evaluation, linguistic features, classification, and topic modeling | Labeled dataset for research and comment batches for analysis |
| [Facebook comment collector](../components/facebook-collector/README.md) | Facebook retrieval, extraction, source preprocessing, and validation | Collection requests and validated comment batches |
| [Chrome extension](../components/chrome-extension/README.md) | Initiating analysis and presenting predictions, topics, and statistics | Analysis requests and results |

## Proposed integration

```mermaid
flowchart LR
    Dataset["Labeled dataset"] --> Training["Training and evaluation"]
    Training --> Model["Versioned model artifact"]
    Model --> NLP["NLP engine"]
    Extension["Chrome extension"] --> Run["Analysis coordinator"]
    Run --> Collector["Facebook comment collector"]
    Collector -->|Comment batch| Run
    Run -->|Comment batch| NLP
    NLP -->|Analysis result| Run
    Run -->|Result or error| Extension
```

For the approved [native collection phase](decisions/0005-native-collection.md), the extension worker coordinates one run and a content script hosts the collector. The side panel receives progress and the validated final batch. A future analysis provider will accept a separately selected analysis scope. Inference placement and any backend remain open.

The collector owns source cleanup and validation. The engine owns linguistic normalization and features used by the model, consistently across training and prediction. Model artifacts would carry versions for reproducibility, with storage and packaging still open. The extension reads the analysis result contract, including collection coverage, without needing provider internals or model training code.

The approved side panel and optional future full-page view share one session result. See the [interface decision](decisions/0006-extension-interface.md).

## Supporting components

| Concern | Proposed starting point or trigger |
| --- | --- |
| Shared contracts | Document semantics in [contracts](../contracts/README.md). Add executable schemas once the interfaces and validation tooling are approved. |
| Backend | Evaluate a small coordinator when choosing runtime placement. Add a directory once the team approves a deployable service boundary. |
| Database | Evaluate if saved analyses, audit records, or shared history become requirements. |
| Authentication | Decide who can run analyses and who can access a deployed service. Keep service access distinct from Facebook authorization. |
| Research | Keep reproducible protocols in [experiments](../experiments/README.md). Keep reusable modeling behavior in the engine. |
| Infrastructure | Add configuration once the deployment target, pipeline needs, and operators are known. |

See the [CivicLens specification](requirements.md) for the proposed side panel, single-post pilot scope, and product behavior. See [decision records](decisions/README.md) for runtime alternatives and status.
