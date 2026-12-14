# Research and Development coordination

The [root instructions](../AGENTS.md) govern both teams. This guide assigns responsibilities and explains how to coordinate work. The leads keep live task boards, contact details and sensitive evidence in approved private records. A role identifies responsibility. Only a recorded assignment grants write access.

## Responsibilities

| Research role | Responsibility |
| --- | --- |
| RES-00 · Research lead | Maintain the research task board, coordinate sources and reviewers, resolve edit conflicts and escalate decisions to the owner. |
| RES-01 · Literature researcher | Discover and screen academic sources and record selection evidence. |
| RES-02 · Research analyst | Synthesize findings, surface contradictions and trace claims to evidence. |
| RES-03 · Methodologist | Assess study design, annotation provenance, validity, evaluation and reproducibility. |
| RES-04 · Manuscript writer | Prepare supported revisions within the owner's approved manuscript scope. |
| RES-05 · Citation verifier | Independently check bibliographic identity, quotations and whether sources support the claims. |
| RES-06 · Research auditor | Independently challenge evidence and methods, record unresolved concerns and verify corrections. |

| Development role | Responsibility |
| --- | --- |
| DEV-00 · Development lead | Maintain the development task register, coordinate technical decisions and releases, and verify completed work. |
| DEV-01 · Chrome extension developer | Own the [extension](../components/chrome-extension/README.md), browser permissions, session lifecycle, views, extension-side provider interface and component tests. |
| DEV-02 · Facebook scraper specialist | Own the [collector](../components/facebook-collector/README.md), authorized retrieval, extraction, batch validation and component tests. |
| DEV-03 · NLP/ML engineer | Own the [engine](../components/nlp-engine/README.md), preprocessing, features, training, evaluation, inference, topics, component tests and approved [experiment records](../experiments/README.md). |
| DEV-04 · Backend/API engineer | Own service interfaces, implementation and service tests if a backend is approved. See the [runtime decision](decisions/0002-runtime-placement.md). |
| DEV-05 · System integration engineer | Coordinate cross-component changes, [shared contracts](../contracts/README.md) and integration verification with component owners. |
| DEV-06 · QA/testing engineer | Independently verify regressions, [cross-component tests](../tests/README.md), shared synthetic fixtures and [CI](../.github/workflows/ci.yml). |

## Working in separate checkouts

1. At assignment start and before acceptance, check the worktree list, branch, commit and pending changes. Confirm the intended checkout even when an agent starts elsewhere. Use the designated research checkout for research records and the designated development checkout for implementation. Treat the other team's checkout as read-only.
2. Identify the authoritative source for each claim. Compare the cited revision with the relevant remote and working branch. Record the revision, file or section, retrieval date and any local differences. For authorized uncommitted evidence, record a content hash privately and confirm its status with the owner of the work.
3. If revisions diverge, identify affected tasks and notify both leads. Pause dependent claims until reviewed. Mark freshness unverified when offline. Never reset, stash, switch branches, remove worktrees or overwrite another contributor's work to synchronize evidence.

## Single-writer assignments

1. Only RES-00 updates the research task board and only DEV-00 updates the development task register. Record the objective, unique task ID, dependencies, allowed sources, writer, paths, operations, reviewer, expected deliverable and acceptance criteria. Check overlapping directory and file assignments across both teams.
2. For a shared path such as the root instructions or documentation index, record the same task and sole writer with both leads. Identify the checkout to use. Reviewers send findings to the writer. They do not edit the reserved path.
3. Re-read the target and check its diff before editing. If unexpected changes appear, stop on that path and notify the assigning lead. The outgoing writer reports changed paths, verification and pending work, then stops. The lead closes the grant before assigning a successor.
4. Verify the deliverable against the recorded criteria. Record review, decisions, outstanding issues and closure separately from dispatch and acknowledgment. Keep independent dissent visible for owner review.

## Evidence and handoffs

Use the permanent role assigned to the task. Verify the recipient and available tools before delegating. If an assigned model is unavailable, report the limitation and obtain owner approval before substituting. Preserve earlier conversations and transfer relevant context explicitly. Keep private routing and provider details out of the repository.

Research sends methodology constraints, evidence gaps and approved changes to Development. Development sends verified implementation details, dataset revisions, split and run identifiers, measured results and limitations to Research. Use only permitted summaries. An agreement claim must identify which judgments and sample support it. A demonstration cannot establish model performance.

Use this template in the approved communication channel or private coordination record. Include source versions and mark unknown or pending fields explicitly. If messaging fails, retain the handoff and leave receipt pending until the recipient responds.

```text
TASK ID:
FROM:
TO:
STATUS:
OBJECTIVE:
WORK COMPLETED:
VERIFIED FINDINGS:
SUPPORTING SOURCES:
FILES CREATED OR MODIFIED:
DECISIONS:
LIMITATIONS:
UNRESOLVED ISSUES:
RECOMMENDED NEXT ACTION:
EXPECTED DELIVERABLE:
```
