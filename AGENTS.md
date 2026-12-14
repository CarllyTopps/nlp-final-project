# Repository instructions

These instructions govern the repository. Start with the [documentation index](docs/README.md). Requirements, interfaces, and runtime design choices are subject to the status recorded in their respective documents.

- Preserve the existing project workspace.
- Do not invent project requirements, architectural decisions, or model behavior.
- Do not begin implementing the application until the project specifications are approved.
- Treat approved project documentation as the source of truth.
- Keep code, tests, and documentation consistent.
- Verify changes before committing.
- Automatically commit and push completed, authorized tasks.
- Never commit secrets, credentials, or restricted datasets.
- Never force push.
- Report completed changes, verification results, commit hashes, and push status.

## Development conventions

- Place changes under the component that owns the behavior. Use its README to identify responsibilities and read the shared contract before changing inputs or outputs.
- Integrate through shared contracts. Keep platform retrieval out of the NLP engine, model execution out of the collector, and display logic in the extension.
- Keep component tests with their component. Use the root [tests directory](tests/README.md) for cross-component checks and shared synthetic fixtures.
- Update affected contracts, component docs, and tests together when a boundary changes. Record durable architectural choices in the [decision log](docs/decisions/README.md).
- Treat draft designs as proposals. Escalate conflicts with approved specs and record unresolved decisions before implementing behavior that depends on them.
- Follow the [security and data handling guidelines](docs/security.md). Review the staged diff before committing and confirm the push result afterward.

## CI and testing

- Maintain relevant [CI workflows](.github/workflows/) when changing a component or its tests, dependencies, or build process.
- Verify CI results for the pushed commit. Investigate and resolve failed required checks before declaring a task complete or merge-ready.
- Never bypass, disable, or weaken tests merely to obtain passing results. Never merge changes with failed required checks.
- Report local verification and CI verification separately.

## Commit messages

All coding agents must use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for every future commit in this repository. Use `<type>(<scope>): <description>` for the summary.

- Supported types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, and `revert`.
- Recommended scopes are `collector`, `extension`, `ui`, `nlp`, `dataset`, `classifier`, `topics`, `contracts`, `security`, and `repo`.
- Write concise, descriptive, imperative summaries. Use lowercase after the prefix where appropriate.
- Prefer atomic commits that each represent one logical change. Separate unrelated features, fixes, tests, and documentation into distinct commits when practical.
- Include a commit body when additional technical context is necessary. Separate it from the summary with a blank line.
- For backward-incompatible changes, add a `BREAKING CHANGE: <description>` footer after a blank line and explain what breaks.
- Continue to follow the existing branch naming, testing, commit, and push requirements.
- Never rewrite existing commit history, amend previously pushed commits, or force-push branches.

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
