# ADR 0001: Component-first repository layout

**Status:** Adopted for the documentation foundation.

**Context:** Three components need distinct ownership and independent tests. Their interfaces and the research workflow need a common place to be reviewed.

**Decision:** Use one repository with a directory per primary component, top-level contracts, and separate research, cross-component testing, and documentation directories.

**Alternatives:** Separate repositories would increase coordination around contract changes. A single code directory organized by technical layer would make it harder to find everything one component owns.

**Consequences:** Contributors can work within a component while reviewing shared interfaces together. The layout does not settle runtime placement or imply separate deployable services.
