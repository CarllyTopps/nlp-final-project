# Research experiments

Use this directory for reproducible study protocols, experiment notes, and summaries that are approved to share. Reusable training and evaluation code belongs in the [NLP engine](../components/nlp-engine/README.md).

Record the dataset release, split assignment, label provenance, preprocessing, model configuration, random seeds, metrics, and limitations. The [dataset repository](https://github.com/edisonmalasan/nlp-data) remains the source of the existing corpus. Keep restricted data and generated research artifacts in approved storage.

The proposed first comparison uses the same Facebook split for the baseline and the cue-augmented model. Tune with training and development data, and reserve test for final scoring. An independent label audit would help distinguish genuine improvements from agreement with the original cue-based annotation process. See the [testing guidelines](../docs/testing.md).
