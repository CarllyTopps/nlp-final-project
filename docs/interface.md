# CivicLens interface specification

**Current extension behavior.** Paste an authorized post link and choose **Analyze** to collect comments. Authorization must cover the resolved post and selected interactions. [Hybrid collection](decisions/0005-native-collection.md) reuses a matching active tab or opens a temporary inactive tab. Expand **Advanced options** to include replies or adjust the wait, comment and loading limits. Counts are provisional during collection. Review coverage and run in-browser EXP-10 from **Overview** after validation. **Open in full view** shares the same session without recollecting. The UI exposes Overview and Comments. Topics remains hidden pending validation. Synthetic demos and foreground troubleshooting are outside the production controls. See [ADR 0006](decisions/0006-extension-interface.md).

## Direction from the brief (design targets, including future features)

Keep Overview, Comments, and Topics easy to reach. After a successful analysis, give headline results priority in the first viewport and collapse the URL field and detailed post information. Use progressive disclosure for supporting material. The supplied mockup provides a useful example of the content to present, with simulated DPWH results. Its tall form, stacked sections, chart, and extra navigation compete for the same vertical space. Dark styling and the workspace header remain exploratory.

## Recommended interface architecture

| View | Primary purpose | Scope and trade-off |
| --- | --- | --- |
| **Chrome side panel** | Start an analysis, understand the outcome, and review comments or topics alongside the source post | Proposed MVP. Keeps the source visible, with limited room for comparing long comments and several topic groups. All three primary views must remain usable here. |
| **Full-page extension tab** | Explore a large comment list, inspect topic evidence, and read comprehensive details | Optional enhancement, subject to pilot feedback or a demo requirement. A bundled extension page can open in a regular Chrome tab without a separately hosted website. It adds a second layout and navigation context to test. |

Prefer a side-panel-first pilot. Add **Open in full view** when deeper review warrants the extra surface. A full-page-only design would give more space but would interrupt the alongside-the-post workflow. The optional tab can use split list and detail panes when space allows, with the same Overview, Comments, and Topics labels. Opening the tab itself neither requires a backend nor settles where collection and inference run. [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) · [Opening a packaged extension page in a tab](https://developer.chrome.com/docs/extensions/reference/api/tabs#open-an-extension-page-in-a-new-tab)

## Side panel states and information hierarchy

| State | Proposed presentation |
| --- | --- |
| **Before analysis** | Show the labeled URL field and **Analyze**. Keep inactive results navigation out of the way. If current-tab input is approved, it fills the same field for confirmation. |
| **Running** | Show the current stage and compact source context. Prevent repeat submission for the same run. On failure, keep the input available or reveal it with the correction or retry action. |
| **Results available** | Collapse the input and post details into a short source row with status and **Change post**. Expose the full URL and metadata through **Post details**. Keep **Overview · Comments · Topics** in a compact navigation row. Show a simulated-results label or collection warning whenever applicable, including when the run returned usable partial results. |

In the completed **Overview**, prioritize in this order:

1. **Run context and navigation.** Show a short source name or post reference, result status, and the tabs. Keep warnings about incomplete or unknown coverage visible.
2. **Headline results.** Lead with actionable count, analyzed count, and actionable rate. Put the other count in the same class breakdown. Use labeled numbers with an optional thin stacked bar. The bar shares those labels and can disappear when space is tight. Put the collected count in the summary if it differs from analyzed or a coverage caveat makes it material. Keep it available under **Coverage details** in all cases.
3. **Primary next action.** **Review actionable suggestions** opens Comments with the actionable filter applied when that class has results. Give users a way to open all comments when none are flagged.
4. **Topic preview.** Show up to three named topics with concise counts and a **View all topics** link. On short panels, this may start below the fold. Show a short explanation when topics are unavailable. Keep supporting excerpts, unassigned counts, and ranking details in Topics. If language distribution is approved later, put it in details with a defined denominator.

Keep full post text, collection methodology and limits, detailed charts, and metadata out of the default results stack. Use disclosures or dedicated views. Starting a replacement analysis or clearing results follows the [product flow](requirements.md#primary-user-flow).

## Comments, Topics, and responsive behavior

- **Comments:** Keep search, actionable/other filters, and the filtered count near the list. Default to short previews with a way to expand long comments. Changing a filter updates the visible count while leaving run-level statistics unchanged.
- **Topics:** Show keywords and assigned counts in a compact list. Expand one topic or follow an evidence link to the relevant comment. Display unassigned suggestions as a separate count and keep those comments accessible from Comments. Give distinct reasons for skipped or failed topic modeling. The full-page view, if approved, can display the topic list and its evidence together on wide layouts.
- **Scroll:** Give each active view one vertical scroll region under the header and navigation when height allows. Comments and Topics scroll independently of the compact shell and can retain position when switching views within a run. Let long entries wrap. Avoid a second scroll region inside an individual card. If the header leaves too little usable height, let it scroll and keep navigation reachable rather than pinning a large block over the content.
- **Reflow:** Respond to the panel's available width and height. Use a two-column statistic layout only when labels fit, then reflow to compact rows. On short windows, keep the outcome and next action ahead of secondary details. Support zoom and long Filipino-English text without horizontal scrolling or shortening essential labels. Preserve keyboard focus when expanding details, switching tabs, or opening a referenced comment. Announce progress and outcomes with text as well as color.

## Proposed shared state between views

- Treat the completed or partial analysis as one result snapshot with a session-scoped run reference. Both views read it through the same extension state interface. Reuse the [display result contract](../contracts/README.md), result selectors, and accessible components for statistics, filters, comment rows, topic evidence, and status. Each view can arrange them differently and keep its own scroll position.
- **Open in full view** should load the same run and carry forward the selected view and relevant filter or topic. It should not recollect comments, rerun prediction, or silently substitute a newer post. A missing, cleared, or expired run gets an explicit message and a route to start again.
- The panel and tab are separate extension documents, so their in-memory UI state is not automatically shared. Evaluate approved session storage for the minimum permitted payload or retrieval by run reference from an approved service. Chrome's session storage is cleared when the browser restarts or the extension reloads and has a quota. Keep payloads out of URLs and browser sync. Clear retained results from both surfaces when the user clears the run or applicable access expires. Opening a full view does not imply persistent history. [Chrome extension storage](https://developer.chrome.com/docs/extensions/reference/api/storage#storage-areas)

## Proposed review checks

- At a proposed **360 × 600 CSS-pixel panel** with default zoom, a completed ordinary run shows the run context, primary navigation, headline results, and actionable-review control without scrolling. Topic preview and disclosures can follow below. Validate the target on the pilot browser before treating it as a commitment.
- Review a narrower and shorter panel, a wider panel, and browser zoom with long labels, a partial-coverage warning, and long comment text. Essential information remains reachable without clipped controls or horizontal scrolling.
- With a long Comments list and a long Topics list, confirm that keyboard navigation, disclosure focus, and reachability of the primary tabs still work. Compare empty, failed, partial, and simulated runs.
- If the full-page tab is approved, verify that opening it shows the same run, counts, evidence, and context without a new collection or model request. Check behavior after clearing and after session expiry.

**Open:** Viewport and zoom acceptance thresholds, final styling, and the timing of the optional full-page view.
