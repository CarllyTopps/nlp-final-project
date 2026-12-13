# Facebook retrieval evaluation

**2026-12-13 · Experimental standalone mode.** Keep the existing browser host for development. Use [linked panel mode](README.md#test-share-links-and-group-threads) to compare the new resolver and panel logic with the original mode at `cce3378`. No extension change or new dependency. The application still needs a separate decision on production access.

## Accuracy and larger batches

Follow-up on 2026-12-13 using the standalone linked panel and the dedicated profile. These are individual observations on approved posts with no manual panel interaction. Every nonempty live batch remained partial. Counts may change with rendering, ranking, session and time. There was no controlled live post with an independently supplied answer key. No real post IDs, comment bodies or account data are stored here.

| Additional input | Top-level | Replies | Unresolved skips | Outcome |
| --- | ---: | ---: | ---: | --- |
| Pictured Reel | 5 | 0 | 3 | Display advanced from 6 of 9 to 8 of 9. No loader remained. Three sticker or avatar items excluded. |
| Watch with saved reference | 8 | 1 | 0 | Stalled at 8 of 14. One linked reply shows why displayed and collected counts can differ. |
| Watch with plain query | 11 | 9 | 2 | Action limit. One reply had a verified batch parent. One truncated and one ambiguous candidate. |
| Album photo | — | — | — | Navigation succeeded. Sidebar comment links used an opaque post ID with no verified link to the photo. Rejected with `post_mismatch`. |
| Additional post share | 10 | 35 | 2 | Action limit. All 35 replies had batch parents. Two translated candidates remained excluded. |

These runs allowed 15 actions, 100 records and 45 seconds with replies enabled. The original Reel screenshot showed three text records including an English translation. Its initially visible non-text candidates included five emoji rendered as images and two sticker-like images. Earlier code omitted inline image text and did not recognize the numbered loader. A separate intermittent opener failure logged an action timeout at the old 750 ms limit. After the wait adjustment two consecutive runs automatically opened, selected the original, scrolled, activated the numbered loader and scrolled again. Both retained the five-emoji string, included Vietnamese diacritics, and omitted the displayed English translation. Neither established what happened to the ninth item or verified every original character.

| Earlier input, in original order | Top-level | Replies | Observed stop |
| --- | ---: | ---: | --- |
| Group video share | 5 | 1 | Stalled, one image excluded |
| Earlier direct Reel, replies disabled | 5 | 0 | Stalled, one image excluded after expanding a collapsed comment |
| First regular permalink share, replies enabled | 19 | 72 | 30 actions, 150 record cap, 60 seconds allowed. All 72 replies linked. |
| Same share, top-level only | 150 | 0 | Record cap after 33 of 45 actions, 65 seconds allowed |
| Group photo share | 4 | 2 | Stalled |
| Direct group photo | 3 | 2 | Stalled, one truncated candidate |
| Text share | 7 | 0 | Stalled |

These runs used different budgets. The larger top-level count demonstrates capacity, not a measured recall gain. The change in reply scope and budget prevents a direct comparison.

### Reproducible ground truth

Run the [controlled cases](README.md#verify-extraction-and-diagnose-a-stall). The synthetic numbered Reel starts at six candidates and ends at nine, with six exact text bodies and three known media-only records. The synthetic Watch case has 100 parents, 100 replies with the same text, and a duplicate render. Assertions verify 200 retained identities, 100 parent links and one suppressed duplicate. Separate fixtures exercise long multilingual text, translations, hidden and reused controls, ambiguous bodies, video aliases and mismatched threads. These are regression checks. The [seeded live acceptance check](proof-of-concept-plan.md#acceptance-matrix) remains pending.

## Initial live results at 408d339

Six operator-approved inputs, sequential runs using the dedicated Chromium profile, English controls, Node 24.11.1 and Playwright 1.66.0. Each run began with the original URL, with no manual interaction. Limits were 18 seconds of observation after navigation, five actions, 40 records and replies enabled. The rows follow the supplied order. Historical counts refer to the earlier tests, which used separate resolution for shares. All current results were **partial** with unknown eligible totals.

| Input | Resolved route and interaction | Earlier records | Top-level | Replies | Skipped candidates | Stop |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 1. Reel share | Group post dialog already open, two scrolls | Unsupported | 5 | 1 | 1 | Time |
| 2. Direct Reel | Opened the panel, expanded replies, scrolled | 0 | 4 | 1 | 2 | Time |
| 3. First photo share | Regular permalink, three scrolls and two reply expansions | 10 | 10 | 20 | 0 | Actions |
| 4. Second photo share | Group post dialog already open, two scrolls | Unsupported | 4 | 2 | 0 | Time |
| 5. Direct group photo | Photo sidebar, expanded replies, three scrolls | 0 | 2 | 2 | 2 | Time |
| 6. Text share | Regular permalink, already visible | 4 | 4 | 0 | 0 | Time |

The final comparison produced 29 top-level records and 26 replies. All 55 bodies were nonempty, all output references were unique within each batch and all returned replies had a parent reference. No same-observation duplicates were reported. The source rows were not manually annotated, so exact text fidelity, parent correctness and recall remain unmeasured. Skipped counts are per-scope high-water marks. The same underlying content could appear in more than one run.

- On case 3 the final CLI with replies disabled went from 10 to 19 top-level records over five scrolls. One candidate was ambiguous. With replies enabled the final run went from 10 to 20 to 30 records. Reply expansion competes with top-level pagination for the same budget.
- Case 2 went from zero to four to five. Case 5 went from zero to two to four. Cases 1 and 4 did not yield further records after scrolling. The text case had no eligible load action.
- An earlier iteration returned 40 records in case 3 and two in case 5. The final version checks button visibility and hit testing. Dynamic rendering and timing can also change results. These are observations from one profile, not a reliability estimate.
- The share labels describe the user's input. A regular permalink or group route does not prove an attachment type. A standalone video permalink, other locales, deeper reply chains, seeded duplicates and a verified end of thread remain untested live. The [seeded acceptance check](proof-of-concept-plan.md#acceptance-matrix) remains open.

## What changed

1. [Node resolution](src/linked-target.ts) requests only a clean approved Facebook share URL with credentials omitted and redirects disabled. All four returned HTTP 302. It accepts a single same-origin redirect to a supported permalink, removes tracking parameters, and never treats the share token as a post ID. Separate direct Reel and photo HTTP probes yielded no JSON-LD or comment microdata markers. No private page data or internal API was needed. An approved share authorizes its Facebook-assigned target for this test. The resolver cannot independently infer the sender's intended post from the token.
2. [Navigation and provider](src/runner.ts) check the canonical target on navigation, observation and completion. A Chromium document guard checks redirect hops. The existing [coordinator](src/provider.ts) handles budgets, cancellation, deduplication and the [version 1 result](specification.md#json-handoff-proposal). No comment text or session material was added to the repository.
3. [Panel identification](src/facebook/panel.ts) treats a group's permalink and posts paths as equivalent only for the same owner and post ID. A qualified photo retains the group context and requires matching group post IDs from the photo's sidebar for the group fallback. The group slug can differ from the numeric owner hint. This test did not independently map slugs to numeric group IDs.
4. A Reel may render group links. The fallback requires the verified opener to transition to expanded, the same single player to remain visible, and a new single visible complementary panel headed Comments. All accepted links must agree on a single thread, which is pinned for that run. This is UI evidence of association, weaker than an explicit server mapping. A conflicting thread discards the batch.
5. The [reader](src/facebook/rendered.ts) uses only accepted links inside the selected region. The browser session rechecks the proposed action, uses hit-tested buttons and scrolls only a common bounded pane. No site-wide scroll, ranking changes or retries through access gates. [Regression cases](tests/linked-panel.test.ts) cover mixed identity, gate changes, navigation, overlay controls, reply exclusion, duplicate records and synthetic video links.

## Alternatives and source evidence

| Path | Retrieval and coverage | Deployment and constraints |
| --- | --- | --- |
| [Meta Graph API comments](https://developers.facebook.com/docs/graph-api/reference/object/comments/) | Structured eligible object comments, top-level or stream filters, paging and replies. Needs the correct object identifier. | Prefer for an agency with the necessary [Page access](https://developers.facebook.com/docs/graph-api/reference/page/) and app permissions. Existing permissions do not cover arbitrary government Pages. No general share-to-group or Reel entitlement established. Keep privileged tokens outside the extension. |
| [Meta Content Library](https://developers.facebook.com/documentation/meta-content-library/content-library-api/guides/mcl-endpoints) | Research endpoints for eligible Facebook comments and replies. | [Approved secure research environment](https://developers.facebook.com/documentation/meta-content-library/content-library-api/getting-started). Investigate separately for research. No evidence of permission to power an operational extension. |
| XD-MHLOO Python client | Post and media objects, cursor pages, separate reply queries. Source review below. | Private web operations, external Python runtime, authorization and maintenance blockers. No live trial. |
| [kevinzg Python HTML parser](https://github.com/kevinzg/facebook-scraper/blob/567711fbab3e014504a1d4f33f882c2b29d71584/facebook_scraper/extractors.py#L1049-L1280) | HTML comment and reply extraction with linked pagination. No evidence of reliable support for all six shapes. [Developer discussion](https://github.com/kevinzg/facebook-scraper/issues/624) illustrates markup dependence. | [MIT and dependencies](https://github.com/kevinzg/facebook-scraper/blob/567711fbab3e014504a1d4f33f882c2b29d71584/pyproject.toml) include requests-html, dateparser and demjson3. Requires a separate runtime and does not solve browser authentication. |
| [Hosted Apify actor](https://apify.com/automation_craft/facebook-comments-scraper) | Vendor claims public URL resolution and comment retrieval with incomplete anonymous visibility. No independent test of permissions, pagination or group access. | Commercial service and third-party processing. No approved data transfer or paid trial. Do not embed service secrets in an extension. |
| Node fetch with browser-native panel logic | Live evidence above. Browser DOM and English control semantics still matter. Switching to Selenium or Puppeteer alone leaves those identity requirements unchanged. | No new packages. Playwright hosts Chromium and drives the opener. The panel uses standard browser APIs. [MV3 content scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts) need authorized host access. Browser [manual redirects](https://developer.mozilla.org/en-US/docs/Web/API/Response/type) may be opaque, so the Node resolver and Chromium document guard need a separate extension navigation design. |

### XD-MHLOO source review

Reviewed revision [e03613a](https://github.com/XD-MHLOO/facebook-gql-scraper/tree/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d). Its [package manifest](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/pyproject.toml) declares Python 3.10+, requests, Pydantic, mini-racer, iso4217parse and price-parser. The [MIT license](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/LICENSE) requires retaining its copyright and permission notices for copies or substantial portions. No code was copied.

- [PostBase and MediaPost](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/structures.py#L743-L937) couple page requests to a feedback identity. [Replies](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/structures.py#L2446-L2490) have their own pagination. This is evidence of implemented iterators, with no live proof for these URLs. [Resume state](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/structures.py#L450-L472) can retain raw buffered records. CivicLens does not persist this state.
- [The parser](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/unifiedFacebookParser.py#L698-L795) depends on specific nested web response shapes and encoded identifiers. Missing edges can look empty, and malformed IDs can fail decoding. Adapting an authorized Graph API response would require its own schema and cursor checks.
- [The transport](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/facebookGraphql.py) uses private Facebook web operations and request state. Authenticated use expects session material. Its [operation discovery](https://github.com/XD-MHLOO/facebook-gql-scraper/blob/e03613a93f1b3083e6b15c13c2f9dc83b6c91c9d/facebook_gql_scraper/facebookOperationDiscovery.py) adds a dependency on changing site bundles. Neither anonymous access nor an open-source license grants [platform permission](https://about.fb.com/news/2021/04/how-we-combat-scraping/). An authorized structured source should feed the existing provider directly after validation. It would replace the reference client's retrieval and parsing code, leaving little reason to install that client.
