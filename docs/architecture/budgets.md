# Budgets

Module: `common/contextEngine/budgets.ts`. Status: built and unit tested, not wired.

`budgetStatus` compares an aggregated `IAgentUsage` (from `aggregateUsage`) with a token and/or cost limit. Tokens are input plus output; cache tokens are not counted, matching the headline number. The state is `warn` from `warnRatio` of the limit and `stop` at the limit. `checkBudgets` checks a task and a day budget together and returns the stricter state. Cost is only known when the provider reports it.
