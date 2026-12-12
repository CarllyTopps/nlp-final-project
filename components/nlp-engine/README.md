# NLP engine

Owns actionable suggestion classification, linguistic feature extraction, model training and evaluation, and topic modeling. Keep reusable modeling logic here and record run protocols in [experiments](../../experiments/README.md).

- **Training input:** a versioned labeled release with its authoritative splits.
- **Analysis input:** a validated comment batch.
- **Analysis output:** comment classifications and topics, with availability and version information as agreed in the [contracts](../../contracts/README.md).

Use synthetic comment batches for component checks. Treat the TF-IDF and logistic regression baseline with a cue feature comparison as a research proposal until the protocol is approved. Thresholds, preprocessing, topic method, artifact format, and how to evaluate topics remain open. Source retrieval and browser UI belong to their respective components.
