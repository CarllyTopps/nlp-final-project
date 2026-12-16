# Architecture

## Confirmed component boundaries

| Component | Owns | Interfaces with |
| --- | --- | --- |
| [NLP engine](../components/nlp-engine/README.md) | Training, evaluation, linguistic features, classification, and topic modeling | Labeled dataset for research and comment batches for analysis |
| [Facebook comment collector](../components/facebook-collector/README.md) | Facebook retrieval, extraction, source preprocessing, and validation | Collection requests and validated comment batches |
| [Chrome extension](../components/chrome-extension/README.md) | Coordinating collection and presenting predictions, coverage and statistics | Analysis requests and results |

## Extension release

```mermaid
flowchart LR
    Dataset["Labeled dataset"] --> Training["Training and evaluation"]
    Training --> Model["Verified EXP-10 browser export"]
    Model --> NLP["In-browser classifier"]
    Extension["Chrome extension"] --> Run["Analysis coordinator"]
    Run --> Collector["Facebook comment collector"]
    Collector -->|Comment batch| Run
    Run -->|Comment batch| NLP
    NLP -->|Analysis result| Run
    Run -->|Result or error| Extension
```

For the approved [native collection phase](decisions/0005-native-collection.md), the extension worker coordinates one run and a content script hosts the collector. The side panel receives progress and the validated final batch. The user starts classification separately with **Run analysis**. The [browser provider](decisions/0002-runtime-placement.md) runs frozen EXP-10 at threshold 0.335. Reply analysis defaults to off.

The collector owns source cleanup and validation. The engine owns linguistic normalization and features used by the model, consistently across training and prediction. The production build verifies and packages the external model export. The extension checks its digest again at load time. The extension reads coverage from `CollectionResult` and classifications and analysis counts from `AnalysisResult`.

The side panel and implemented optional full-page view share one session result. See the [interface decision](decisions/0006-extension-interface.md).

## Supporting components

| Concern | Proposed starting point or trigger |
| --- | --- |
| Shared contracts | See [contracts](../contracts/README.md) for batch semantics and the [analysis validator](../components/chrome-extension/app/analysis-contract.ts) for runtime checks. |
| Backend | An optional loopback FastAPI service supports developer verification. The browser does not switch to it if the model fails to load. |
| Database | Evaluate if saved analyses, audit records, or shared history become requirements. |
| Authentication | Decide who can run analyses and who can access a deployed service. Keep service access distinct from Facebook authorization. |
| Research | Keep reproducible protocols in [experiments](../experiments/README.md). Keep reusable modeling behavior in the engine. |
| Infrastructure | Add configuration once the deployment target, pipeline needs, and operators are known. |

See the [CivicLens specification](requirements.md) for the side panel, single-post pilot scope, and product behavior. See [decision records](decisions/README.md) for runtime alternatives and status.
