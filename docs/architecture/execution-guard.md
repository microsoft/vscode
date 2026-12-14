# Execution guard

Module: `common/contextEngine/executionGuard.ts`. Status: built and unit tested, not wired.

`evaluateGuard(steps, usedTokens, limits)` looks at the recent steps of an agent run (command, file or error, each with a key) and returns `{ action: 'continue' | 'warn' | 'stop', reason }`. It stops when the token budget is used up or the same step repeats `stopRepeats` times in a row, and warns on `warnRepeats` repeats, on a single step whose output exceeds `maxStepOutputTokens`, or when usage passes `warnRatio` of the budget.
