# Chrome extension

Owns the browser experience for starting post analysis and reviewing classifications, discovered topics, and statistics. Show collection coverage and analysis availability alongside results.

- **Input:** a supported post reference from a user action and an analysis response.
- **Output:** the analysis request and an understandable results or error view.

Use synthetic responses from the [shared contracts](../../contracts/README.md) to work independently of collection and model training. The combination of browser permissions, transport, and deployment depends on the approved runtime design. The extension must keep service credentials out of its package.

Review the [interface specification](../../docs/interface.md) for side panel states, navigation, accessibility, and the proposed full-page handoff. The [product specification](../../docs/requirements.md#proposed-mvp) defines MVP scope.
