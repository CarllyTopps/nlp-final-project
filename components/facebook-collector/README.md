# Facebook comment collector

Owns obtaining comments for a supported post, interpreting source responses, preparing text for handoff, and validating the collected batch.

- **Input:** a post reference and agreed collection scope.
- **Output:** comment references, usable text, and collection coverage or status, as described in the [contracts](../../contracts/README.md).

Test extraction and validation with synthetic source responses before any approved live integration. Model-specific text transformations belong to the NLP engine. The official API has been tested on the team-managed Page. Access to other Pages and the production collection method remain open. See [security guidelines](../../docs/security.md).

The proposed next step is a standalone browser collector. Read the [technical specification and reference review](specification.md) and the [proof-of-concept plan and acceptance matrix](proof-of-concept-plan.md). Both are pending approval.
