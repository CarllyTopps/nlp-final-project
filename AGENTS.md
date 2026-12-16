# CivicLens project instructions

These rules govern both Research (RES) and Development (DEV) across all branches and worktrees. The project covers the NLP system, its evaluation, documentation and academic paper. Start with the [documentation index](docs/README.md) and [team responsibilities and handoffs](docs/governance.md).

## Authority and scope

- The project owner has final authority over significant research and technical decisions, scope changes and revisions to authoritative materials. Follow current owner instructions and approved project documentation. Respect the recorded status of requirements, interfaces and runtime choices.
- Work within the assigned role and scope. Do not invent requirements, architectural decisions or model behavior. Obtain approval of the relevant specifications before implementing application behavior. Routine Git authorization does not authorize new research, manuscript edits, training, evaluation or deployment.
- Preserve the workspace, existing branches, experiments and earlier conversations. Do not delete, archive, rename or repurpose conversations without owner authorization. Consult relevant authorized history, specifications, repositories, datasets and run records before repeating work.

## Team coordination and write access

- RES-00 coordinates literature discovery and synthesis, methodology, manuscript work, citation verification and independent research audits. DEV-00 coordinates technical planning, authorized collection, software, NLP, integration, testing and deployment. Exchange findings in both directions when evidence or decisions affect the other team.
- **Orchestrator-first & parallel delegation (DEV-00 default):** DEV-00 acts as the project orchestrator, not the default implementer of component work. Decompose multi-component work into disjoint, single-writer grants across DEV-01 through DEV-06 and execute independent workstreams in parallel waves whenever dependencies allow. DEV-00 edits files directly only for governance, task-register, decision-record, release coordination, or trivial (≤5-line) QA review fixes unless explicitly directed otherwise by the project owner.
- Verify the assigned worktree, branch, HEAD and pending changes before acting. Use the other team's worktree only for authorized read access. Never change its files, index, branch or worktree state. Preserve all other writers' staged and unstaged work.
- Each lead maintains its team's task register. Record a unique task ID, dependencies, scope, permitted paths and operations, writer, reviewer and acceptance criteria. Assign exactly one writer per path across both teams. Without an active grant, review only. For shared files, both leads agree on one editor and checkout before edits.
- Prefer verified native T3 communication and delegation. Every delegation brief must explicitly propagate governing rules (`AGENTS.md`, `docs/governance.md`, `docs/security.md`), branch/checkout identity, permitted write paths, frozen-model/privacy limits, acceptance criteria, and commit/push boundaries so freshly spawned agents inherit full governance consistently. Use approved persistent records when messaging is unavailable. Record findings, decisions, unresolved issues and handoffs. Confirm receipt separately from completion and review the deliverable before acceptance.

## Research integrity and data protection

- Distinguish verified facts, assumptions, proposals, interpretations and unresolved questions. Cite source versions, disclose conflicting evidence and limitations, and bound conclusions by the evidence. Prioritize accuracy, scientific validity, transparency and reproducibility.
- Never fabricate references, authors, publication details, DOIs, quotations, human participation, annotations, procedures, validation, implementation or results. Distinguish human annotation, AI-assisted labeling and model-assisted verification. Keep plans, synthetic demonstrations and completed experiments distinct. Reconcile manuscript claims with actual code and recorded runs.
- Preserve original datasets and annotations. Never silently remove, relabel or reassign records. Document authorized derivatives separately. Record the exact dataset version, split assignments, provenance, preprocessing, configuration, seeds, metrics and limitations for each experiment. Keep exploratory results provisional. Obtain explicit owner approval before full-scale training or final test evaluation.
- Follow the [security and data handling guidelines](docs/security.md). Never commit credentials, secrets, session data, restricted datasets or private annotation records. Keep unpublished drafts, identifying information, restricted publications, sensitive handoffs, confidential discussions, private T3 identifiers and machine-specific paths out of public history. Use approved private storage. Obtain authorization before sending sensitive material to an external provider.

## Git publication for both teams

- The owner grants standing authorization to automatically commit and push completed, authorized, verified work suitable for public release to the appropriate working branch. Do not request separate permission for routine commits or pushes. Honor any narrower task-specific limits, including read-only assignments.
- Verify changes before committing. Stage only reviewed paths and hunks for this task. Inspect the staged diff and file list for unrelated edits and sensitive material. If the index contains someone else's work, isolate the task without disturbing their index or pending changes.
- Never push routine work directly to `main`. Merging into `main` or publishing sensitive material requires separate explicit owner approval. Never publish prohibited data, force push, rewrite history or amend a pushed commit.
- Confirm the remote branch, commit and files after pushing. Report changes, verification results, commit hashes, push status and any remaining limitations.

## Development conventions

- Place changes under the component that owns the behavior. Use its README to identify responsibilities and read the shared contract before changing inputs or outputs.
- Integrate through shared contracts. Keep platform retrieval out of the NLP engine, model execution out of the collector, and display logic in the extension.
- Keep component tests with their component. Use the root [tests directory](tests/README.md) for cross-component checks and shared synthetic fixtures.
- Update affected contracts, component docs, and tests together when a boundary changes. Record durable architectural choices in the [decision log](docs/decisions/README.md).
- Treat draft designs as proposals. Escalate conflicts with approved specs and record unresolved decisions before implementing behavior that depends on them.
- Keep code, tests and documentation consistent. Protect the approved boundaries for data collection, inference and display.
- **UI feature gating and live browser honesty:** Never expose unimplemented, placeholder, or unvalidated features (such as Topics before validation) in the production extension UI. Never claim background collection or live browser behavior works until verified in an actual browser environment.

## CI and testing

- Maintain relevant [CI workflows](.github/workflows/) when changing a component or its tests, dependencies, or build process.
- Verify CI results for the pushed commit. Investigate and resolve failed required checks before declaring a task complete or merge-ready.
- Never bypass, disable, or weaken tests merely to obtain passing results. Never merge changes with failed required checks.
- Report local verification and CI verification separately.

## Commit messages

Both teams must use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for every commit in this repository. Use `<type>(<scope>): <description>` for the summary.

- Supported types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, and `revert`.
- Recommended scopes include `collector`, `extension`, `ui`, `nlp`, `dataset`, `classifier`, `topics`, `contracts`, `security`, `repo`, `governance`, `research`, `methodology`, `literature`, `citations` and `evaluation`.
- Write concise, descriptive, imperative summaries. Use lowercase after the prefix where appropriate.
- Prefer atomic commits that each represent one logical change. Separate unrelated features, fixes, tests, and documentation into distinct commits when practical.
- Include a commit body when additional technical context is necessary. Separate it from the summary with a blank line.
- For backward-incompatible changes, add a `BREAKING CHANGE: <description>` footer after a blank line and explain what breaks.

## Branch names

Use a descriptive lowercase kebab-case name after the prefix, such as `feat/fb-comments-scraper`. Use the branch for its existing scope when appropriate. Create a new branch for a distinct change and avoid agent-specific prefixes such as `codex/`.

| Prefix | Purpose |
| --- | --- |
| `feat/` | New functionality |
| `fix/` | Bug fixes |
| `refactor/` | Code restructuring |
| `docs/` | Documentation changes |
| `test/` | Testing improvements |
| `chore/` | Maintenance and configuration |
| `perf/` | Performance improvements |
| `ci/` | CI/CD changes |
| `experiment/` | Research experiments |
