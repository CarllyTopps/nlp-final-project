# Security and data handling

## Current repository rules

- Keep secrets, credentials, session data, and restricted datasets out of Git.
- Keep external access and any live collection within approved scope. Public visibility and authorized automated access are separate considerations. See [Meta's automated collection policy](https://about.fb.com/news/2021/04/how-we-combat-scraping/).
- Prefer synthetic comments for tests, examples, and demo fixtures. Review staged changes for accidental data or credential disclosure.

## Approved extension handling

Use [scoped navigation](decisions/0007-extension-navigation.md) and validate the sender, tab, document, run and message type. Keep at most one bounded run in trusted in-memory session storage. Clear on user request, replacement, revocation or session end. Discard data on an access or identity violation. No browser sync, persistent history, external analysis, telemetry or credential access. Treat text as untrusted. Never log live bodies or include them in fixtures.

## Other proposed controls

- Validate supported Facebook post references against explicit source rules. If a service fetches submitted URLs, reject unsupported hosts and prevent redirects from expanding its fetch scope.
- Keep privileged credentials in an approved runtime secret store. Scope Chrome permissions to the approved workflow and render collected text as text.
- Pass only data needed for analysis and review. Define retention and deletion before persisting comments. Avoid logging comment text, credentials, or raw source responses by default.
- Define authorization and deployment boundaries before making a service available beyond the development machine.

Open questions include who owns access and approval, what comment fields may be retained, where data and artifacts may be stored, and what evidence the final deployment requires.
