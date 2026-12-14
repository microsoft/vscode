# Model router

Module: `common/contextEngine/router.ts`. Status: built and unit tested, not wired.

`classifyComplexity` turns simple signals (files touched, apps touched, description size, previous failures) into `low`, `medium` or `high`. `routeTask` picks the cheapest available provider and model whose tier covers that complexity; when none covers it, the strongest available one. The cost estimate is the expected token count times the candidate's configured price per million tokens, an estimate only.
