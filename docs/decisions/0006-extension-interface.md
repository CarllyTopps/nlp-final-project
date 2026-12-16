# ADR 0006 — Extension interface and session state

**Approved for staged implementation; Phases 3, 4, and 5 implemented.** Build the application side panel and optional full-page view with strict TypeScript, React, Vite, CSS Modules, CSS custom-property design tokens, and locally bundled assets. Use Lucide where icons help. Keep browser scripts independent of React. Reuse the existing esbuild tooling for standalone injection bundles. Preserve the developer popup harness.

**Current implementation.** The side panel and full-page view share a single run. Overview and Comments use local EXP-10 results. Topic discovery stays outside the UI until quality and integration are independently validated. Advanced options are collapsed by default and include reply collection.

**Original staging plan.** Start with collection controls and diagnostics. Add Overview, Comments and Topics after the collection gate. Use React state and reducers for view preferences. The worker owns the authoritative run in trusted extension session storage. Defer persistent history, external services, large UI frameworks and global state libraries. A future packaged full-page view consumes the same run through the same contracts, without recollecting.

Keep the eventual deterministic mock analysis provider exclusive to explicitly labeled synthetic fixtures. Live runs show analysis unavailable until an approved engine exists. Review [interface behavior](../interface.md) and [data contracts](../../contracts/README.md) before enabling either provider.
