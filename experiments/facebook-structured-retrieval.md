# Can CivicLens skip Facebook's comment controls?

**Feasibility study, 13 December 2026.** The tested collector is [aaa9f89](https://github.com/CarllyTopps/nlp-final-project/tree/aaa9f893306be757728ec09b937279d56928903d/components/facebook-collector). This study changes no runtime behavior. The source labels below follow the [earlier compatibility study](../components/facebook-collector/retrieval-evaluation.md#accuracy-and-larger-batches).

## Finding

No available source demonstrated fresh, complete comment retrieval from an arbitrary pasted Facebook URL without UI loading. There are two practical opportunities. Show a provisional batch while collection continues. For participating agencies, connect a Page once and maintain a permitted, refreshable index. The second option needs an access and retention decision before implementation.

## Measurements

The live tests used previously approved posts and the same dedicated Chromium profile, sequentially. Node 24.11.1 and Playwright 1.66.0. No private web operations, session exports or uploads to vendors. No comment bodies or identifiers were retained in this report.

| Source | Zero interactions | First nonempty observation | Last count increase | Collector returned | Result with actions |
| --- | --- | --- | --- | --- | --- |
| Watch with saved reference | 2 top-level, no replies | 8.08 s, 2 | 12.03 s | 21.25 s | 8 top-level, 1 linked reply. Display 8 of 14 |
| Pictured Reel | 0 observed | 8.66 s, 3 | 12.35 s | 21.23 s | 5 top-level, 0 replies. Three media exclusions. Display 8 of 9 |
| Earlier first regular permalink share | 0 observed | None | None | 48.20 s | Failed with unrecognized layout and zero actions |
| Additional post share | Probe stopped | — | — | — | No paired run. Combined access, navigation and thread guard stopped the probe. Exact cause unavailable |

The first two batches were partial. Both used five actions, stopped after progress stalled and reported a displayed count gap. Neither displayed denominator measures eligible text. The last increase does not prove exhaustion, and the interval after it includes verification, idle observation and browser shutdown. The first nonempty observation is internal progress. The current CLI emits the JSON only at termination.

**Protocol**

1. For the zero-interaction pass, open the validated permalink under the same profile with main-document navigation guards and access checks. Poll the existing panel reader approximately every 350 ms for nine seconds after navigation, with replies enabled. Inspect the document for standard JSON-LD, comment microdata, comment RDFa and advertised Atom/RSS feeds. None appeared on the three completed probes. This does not exclude other formats or visibility under different permissions. The no-action reader counts are DOM observations.
2. For active collection, invoke [collectLive](../components/facebook-collector/src/runner.ts) with the authorized URL, persistent profile, linked panel, replies enabled, 15 actions, 100 records and 45 seconds of observation. Use a monotonic clock from just before invocation through return, including browser startup. For the regular post, separately resolve the approved share first and time its canonical destination. Record only counts, relative timing, action categories and termination. These are single trials without a latency distribution or seeded live answer key.
3. For each successful batch, serialize the entire v1 result once into a process-local map keyed by URL and options. Time key generation, lookup and JSON decoding after one warm-up, then check deep equality outside the timer. Discard the map. No disk cache or database.

| Same-batch in-memory replay | Median | 95th percentile | Exact comparisons |
| --- | ---: | ---: | ---: |
| Watch | 0.025 ms | 0.050 ms | 100/100 |
| Reel | 0.020 ms | 0.022 ms | 100/100 |

This microbenchmark preserves text, exclusions, coverage and parent references already in the batch. It measures neither fresh retrieval nor independent accuracy. It omits networking, authentication, storage, rendering and NLP. A stale partial result can be reproduced perfectly. No authorized external structured service was connected for these same posts. There is **no measured API speedup**.

## Source assessment

| Candidate | Evidence and limits | Implications for the extension |
| --- | --- | --- |
| Agency Page sync | [Page webhooks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-pages/) send change notifications after installation and subscription. Use permitted [comments reads](https://developers.facebook.com/docs/graph-api/reference/object/comments/) for backfill and reconciliation. Verify [parent fields](https://developers.facebook.com/docs/graph-api/reference/comment/) and original language on an actual grant. | One administrator connects the Page. Staff paste URLs. Requires a callback service, URL-to-object mapping, protected credentials and scoped storage. Existing unsynced posts still need a first fetch. |
| Public Pages | [Meta's review guidance](https://developers.facebook.com/docs/resp-plat-initiatives/appreview/tutorial/rejection-guide) describes access to public Page content after approval. [Comment IDs can be withheld](https://developers.facebook.com/docs/graph-api/reference/object/comments/) with Page Public Content Access alone. | Conditional lead for eligible Pages. Prove identity before deduplication or joining replies. No universal authorization for groups or media links. |
| Agency social inbox | [Sprout Social](https://api.sproutsocial.com/docs) documents an inbox messages endpoint, text and Facebook comment types. Its Listening parent field cannot be assumed to exist in the inbox. [Meltwater](https://community.meltwater.com/p/social_connections) distinguishes owned and monitored coverage, excluding replies on monitored Facebook Pages and listing Groups and Reels as gaps for monitoring. | Ask an agency already using a service for a permitted sample. Check URL mapping, export rights, original text, IDs, reply edges and deletion handling before integration. No subscription or vendor transfer was used. |
| Research and embeds | [Meta Content Library](https://developers.facebook.com/documentation/meta-content-library/content-library-api/guides/fb-comments) supports research comment queries within a [secure environment](https://developers.facebook.com/documentation/meta-content-library/content-library-api/getting-started). [oEmbed](https://developers.facebook.com/docs/graph-api/reference/oembed-post/) returns display HTML. | Neither demonstrates a deployable, general-purpose comment feed for the extension. |

**Open-source checks.** Meta's Python SDK provides [post reads](https://github.com/meta/facebook-python-business-sdk/blob/896b2218b4df906f52c768e2282617e7ec571c10/facebook_business/adobjects/pagepost.py#L267-L295), [comment fields and replies](https://github.com/meta/facebook-python-business-sdk/blob/896b2218b4df906f52c768e2282617e7ec571c10/facebook_business/adobjects/comment.py#L38-L50) and [pagination](https://github.com/meta/facebook-python-business-sdk/blob/896b2218b4df906f52c768e2282617e7ec571c10/facebook_business/api.py#L827). The Ruby [feed event parser](https://github.com/jgorset/facebook-messenger/blob/b9e2877d2fb13a3f94b9b0d4ceef1fc903ea06fc/lib/facebook/messenger/incoming/feed.rb#L7-L33) reads post, comment and parent identifiers when supplied. These clients consume existing permissions. The [earlier private GraphQL client review](../components/facebook-collector/retrieval-evaluation.md#xd-mhloo-source-review) found a dependency on internal operations. That transport was excluded.

## Decision before integration

For a first visit without Page onboarding, keep the authorized collector and evaluate progressive display. For repeat visits, any saved batch needs explicit authorization, user or agency isolation, canonical post and scope checks, timestamp, refresh, deletion and revocation rules. A Chrome [extension worker can stop when idle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle/). Put any continuous webhook receiver on an approved service. Browser access to that service requires [appropriate host permissions](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests).

For a fair independent benchmark, use a managed test Page and a grant covering the same seeded post for both methods. Include equal-text distinct comments, multiline Taglish, emoji, translated and media-only examples and known replies. Alternate cold runs with identical reply and record budgets. Measure first batch, end-to-end time, eligible recall, exact original-text matches, false merges and correct parent links against the seed list. Test warm reads separately after an edit and a deletion. Do not infer success from a higher count alone.
