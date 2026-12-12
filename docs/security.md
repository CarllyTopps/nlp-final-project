# Security and data handling

## Current repository rules

- Keep secrets, credentials, session data, and restricted datasets out of Git.
- Keep external access and any live collection within approved scope. Public visibility and authorized automated access are separate considerations. See [Meta's automated collection policy](https://about.fb.com/news/2021/04/how-we-combat-scraping/).
- Prefer synthetic comments for tests, examples, and demo fixtures. Review staged changes for accidental data or credential disclosure.

## Proposed implementation controls

- Validate supported Facebook post references against explicit source rules. If a service fetches submitted URLs, reject unsupported hosts and prevent redirects from expanding its fetch scope.
- Keep privileged credentials in an approved runtime secret store. Scope Chrome permissions to the approved workflow and render collected text as text.
- Pass only data needed for analysis and review. Define retention and deletion before persisting comments. Avoid logging comment text, credentials, or raw source responses by default.
- Define authorization and deployment boundaries before making a service available beyond the development machine.

Open questions include who owns access and approval, what comment fields may be retained, where data and artifacts may be stored, and what evidence the final deployment requires.
