# Facebook comment collector

Owns obtaining comments for a supported post, interpreting source responses, preparing text for handoff, and validating the collected batch.

- **Input:** a post reference and agreed collection scope.
- **Output:** comment references, usable text, and collection coverage or status, as described in the [contracts](../../contracts/README.md).

Test extraction and validation with synthetic source responses before any approved live integration. Model-specific text transformations belong to the NLP engine. The official API has been tested on the team-managed Page. Access to other Pages and the production collection method remain open. See [security guidelines](../../docs/security.md).

The standalone offline proof of concept uses two synthetic adapters for regular and photo post shapes. Recognized video and Reel URLs return an unsupported-surface error until corresponding adapters are implemented and verified. Read the [technical specification and reference review](specification.md) and the [proof-of-concept plan and acceptance matrix](proof-of-concept-plan.md).

## Run the offline proof

From this component directory, using Node.js 24 or later:

```powershell
npm ci
npx playwright install chromium --only-shell
npm run typecheck
npm test
npm run --silent collect -- "https://www.facebook.com/testpage/posts/101" --fixture "tests/fixtures/regular.html" --include-replies
```

Use only synthetic local HTML for `--fixture`. The supplied URL is validated and fulfilled inside an offline Chromium context. It is never fetched from Facebook. The CLI writes one JSON result. A complete or partial result exits with code 0, and a failed result exits with code 1.

Replies are excluded by default. Set `--include-replies` to collect them, with parent references where available. Use `--observation-ms`, `--max-actions`, and `--max-records` to change the offline defaults of 15000, 5, and 100. Set `--max-actions 0` to inspect only the initially rendered content. The fixture runner reports unknown reported totals as null.

Live Facebook layouts and allowed interactions still need separate authorization and smoke tests. Passing the fixtures demonstrates the collector's behavior with controlled markup.
