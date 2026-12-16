# CivicLens — Citizen Feedback Intelligence

**Status:** Extension plan approved for staged development. The roadmap distinguishes Phase 1 from the final MVP. Research definitions, deployment and source-specific permission remain separate decisions.

## Confirmed product direction

CivicLens is a Chrome extension for Philippine government personnel reviewing Filipino-English Facebook comments. It helps staff identify actionable citizen suggestions and requests, group related concerns, and review comments that support those findings. Results support human review and are not a determination of what an agency should do.

| ID | Confirmed requirement |
| --- | --- |
| R1 | The NLP engine detects actionable suggestions, extracts Filipino-English linguistic features, supports training and evaluation, and discovers topics in detected actionable suggestions. Topic results include representative keywords and supporting comments. |
| R2 | The Facebook collector independently retrieves supported, authorized comments, extracts the text, preprocesses source records, and validates the batch. |
| R3 | Users can paste a Facebook post URL, initiate analysis, and review classifications, topics, collection coverage, and relevant statistics in Chrome. Analysis from the current tab is an optional entry point. |
| R4 | The engine, collector, and extension remain independently developable and testable through [shared contracts](../contracts/README.md). |
| R5 | The interface must communicate when there are too few actionable suggestions to produce meaningful topics. |
| R6 | Direct permalinks and supported Facebook share links are required. Retrieve as many eligible records as the authorized scope, available controls and configured budgets allow. Report remaining gaps. |
| R7 | Analyze reuses the loaded active tab when it matches the authorized post and supports exact navigation restrictions. Otherwise it opens a temporary inactive tab. No automatic focus switch or foreground fallback. Preserve the user’s tab and clean up temporary tabs as described in [ADR 0005](decisions/0005-native-collection.md). Keep automatic limits and offer explicit advanced overrides. |

The initial operating scenario is a staff member reviewing feedback on one post, such as a public infrastructure announcement, to find specific requests that merit reading. Citizen-level scoring, automatic replies or assignments, and claims about all constituents are outside the proposed MVP.

## Approved extension scope and proposed research behavior

**One authorized Facebook post per run.** Support optional reply collection and preserve relationships. Analysis defaults to top-level only. Configure reply analysis independently once the research protocol permits it. Direct links may ship first for testing. The final MVP includes verified share resolution. Public visibility and an authenticated session alone do not authorize automation. See the [navigation decision](decisions/0007-extension-navigation.md).

### Primary user flow

1. Open the Chrome side panel, paste a supported Facebook post URL, and select **Analyze**. A later **Use this tab** action could fill in the same field for confirmation.
2. See a post reference and progress through collection, classification, and topic analysis. Display available Page name, date, or post preview only when permitted. Keep the original post link available for verification.
3. Review the overview and collection limits. Open **Comments** to check individual labels and **Topics** to inspect grouped suggestions and supporting comments. Keep classifications available when topic analysis is skipped or fails.
4. Start a new analysis or clear the current session. Make any loss of the previous result clear before replacing it. Persistent history requires a separate decision.

### Navigation and interaction

| Section | Proposed MVP | Future enhancement |
| --- | --- | --- |
| **Overview** | Compact post context, run status, coverage caveats, headline counts, and a short topic preview when available | Trends across posts or reporting periods |
| **Comments** | Search comment text. Filter by actionable or other. Show labels beside their source text and keep the text available when changing views. | Topic and uncertainty filters where supported, review workflow, bookmarks |
| **Topics** | Topic keywords, assigned suggestion count, and representative comment excerpts linked back to the comment result. Explain when topic results are unavailable. | Topic search, analyst annotations, cross-post topic tracking |
| **Saved suggestions** | Introduce the section when bookmarking and retention are approved. | Personal bookmarks, followed by sharing if needed |
| **Analysis history** | Review the current result within the session. | Persistent history with clear retention and deletion |
| **Settings** | Surface any necessary controls in context. | Language preferences, account and workspace configuration |

The compact side panel is the proposed MVP. An optional full-page extension view can support detailed review if the team approves it for the pilot or a later release. See the [interface specification](interface.md) for the prototype review, information hierarchy, collapsed states, responsiveness, and handoff between views.

## Proposed analysis behavior

### Classifications and statistics

- Classify each eligible comment as **actionable** or **other** using the approved annotation definition. An identifiable action directed to an agency is the working basis. Politeness markers and linguistic cues are features, and implied requests, mixed intent, and questions seeking information need approved labeling rules.
- Show **collected** and **analyzed** separately. Collected means distinct comments accepted into the batch under the approved collection rules. Analyzed means comments assigned one of the two labels. Show excluded or unprocessed counts where available.
- Calculate **actionable percentage = actionable / analyzed**. Show an unavailable value when analyzed is zero. Actionable plus other should equal analyzed. Search filters may show a local result count while the overview remains scoped to the run.
- Show coverage as complete within the known collection scope, partial, or unknown. Include a reason when known, such as a collection cap, a time limit, or restricted comments. In the mockup, **500 / 540** is valid as a coverage ratio only if 540 counts the same eligible comments. A platform count may include replies or other records outside the scope. Label its scope when displayed.
- Keep raw classification scores out of the MVP display unless interpretation and reliability have been evaluated. If a later review marker flags uncertainty, define its threshold, explain what it means, and report how it affects counts. An uncalibrated score should not be presented as a probability.

### Topic modeling

- Run topic modeling only on comments classified as actionable. If inputs are insufficient for useful grouping, show how many actionable suggestions are available and explain why topics were skipped. Keep the actionable list accessible.
- Availability should account for the number of usable distinct suggestions and the coherence of the resulting groups. A fixed minimum, grouping method, and quality checks remain open. Avoid forcing every suggestion into a topic. If assignments are allowed to overlap, the interface must explain why topic counts can sum to more than the number of suggestions.
- For each available topic, show representative keywords, the number of assigned suggestions, and examples traceable to the analyzed batch. Use source excerpts or clearly marked redactions. Give generic or ambiguous groups an honest description rather than implying they are established citizen concerns.
- Phrase results as findings from the analyzed sample. Collection limits, repeat participation, or model errors can influence the apparent ranking of concerns. A comment can be evidence for review without being an instruction to take action.

### States and recovery

| State | What the user needs to see |
| --- | --- |
| Invalid or unsupported URL | An explanation and a way to correct the input |
| Facebook access denied | The access failure and which Page or post was attempted, without private provider diagnostics |
| Collection timed out, was limited, or returned unknown coverage | A clear warning and coverage reason where known. Display any permitted partial result with the analyzed count. |
| Successful collection with no eligible comments | Zero collected or no analyzable comments, as applicable. No percentage or topic summary. |
| Analysis completed with zero actionable comments | The analyzed count and zero actionable. Topics are unavailable. |
| Too little usable material for topics, or topic analysis failed | A distinct reason with classification results still available |
| Classification failed or was interrupted | A retry path where appropriate and no classification counts for unprocessed comments |

## Access and privacy

| Access model | Benefit | Cost or constraint |
| --- | --- | --- |
| Public access | Easier discovery and use across audiences | Higher abuse and quota exposure, greater risk of redistribution, and harder support. Facebook permissions remain necessary. |
| Invitation-only government pilot | Bounded access and clearer responsibility for live results | Requires an owner for access and onboarding. A hosted deployment may still need authentication. |
| Hybrid | Public sandbox with synthetic examples plus an authorized live pilot | Two user journeys and stronger separation between demo and live data |

**Recommendation:** Start with an invitation-only or supervised government pilot for live analysis, with a synthetic demo for wider review if useful. Invite access defines who may use CivicLens. Meta approval defines which comments the product may retrieve. Installing the extension and being able to see a post do not grant the latter.

For the pilot, propose transient analysis and exclude commenter names, profile links, and profile images from shared payloads by default. Comment text can itself identify people. Before live use, agree with the relevant data owner and privacy contact on permitted fields, handling of personal details in excerpts, retention, and responsibility for requests or incidents. Do not reuse live comments for training, telemetry, or export without an approved purpose and handling process. See [security and data handling](security.md) and [Philippine National Privacy Commission guidance](https://privacy.gov.ph/Data-Privacy-Act/).

## Future enhancements

Bookmarks, analysis history, and report export are valuable once staff need to revisit or share work. Determine ownership, access, deletion, retention, and what source text a report may include. Start any approved export design with aggregate counts and coverage. Deliberately review whether representative excerpts are needed. Agency workspaces, database persistence, authentication beyond the pilot access needs, collaboration, and a separate management dashboard require their own scope and justification.

## Proposed MVP acceptance checks

- An authorized pilot user can start with a supported post URL and complete the workflow in Chrome. A verified known post run records how many eligible comments were returned. A synthetic test covers the same interface.
- Each displayed prediction and displayed topic example can be traced to a comment in the analysis batch. Counts reconcile, including partial analysis and zero analyzed.
- The side panel works with keyboard input and gives users distinct, understandable outcomes for access denial, partial coverage, zero actionable suggestions, and unavailable topics.
- A user can move from the overview to the actionable comments. A synthetic run is labeled as such, and an unknown or incomparable platform total produces no coverage percentage.
- The team signs off on independent label review and classifier evaluation criteria before reporting model quality. Test topic usefulness on examples with coherent themes and examples where the correct behavior is to skip grouping.
- Before a hosted pilot, approve the authorization boundary, privacy owner, permitted data flow, and operational limits. Verify that the extension exposes no privileged credentials.

## Open decisions for approval

| Decision | What the team needs to settle |
| --- | --- |
| Pilot target and permission | Managed Test Page, cooperating agency, or unrelated Pages with Meta approval. Which post formats and comment types qualify? |
| MVP and UI | Side panel and three primary views approved in stages. Full page, current-tab input, bookmarking and exports are deferred. Confirm languages and accessibility targets. |
| Access and runtime | Chrome owns collection. Decide audience, enrollment, inference placement and deployment ownership. |
| Data handling | Approve fields, redaction, storage location, retention, deletion, export, and whether any live data may be reused for research. |
| Classification quality | Approve labeling boundaries, independent review, acceptance metrics and thresholds, uncertainty policy, and treatment of unsupported languages. |
| Topic quality | Approve eligibility thresholds, grouping method, topic assignment rules, example selection, and quality review criteria. |
| Operational limits | Approve collection cap, latency and timeout targets, browser support, retry rules, and how partial results should be shown. |
