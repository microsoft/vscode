# Output optimizer

Module: `src/vs/workbench/contrib/actionPlatform/common/contextEngine/outputOptimizer.ts`. Status: built and unit tested, not wired into the task engine.

`optimizeOutput(text, options)` shrinks tool or command output before it reaches a model. It redacts secret lines with the existing `redactSecrets` helper, keeps at most `maxRepeat` copies of consecutive identical lines, and when the output is longer than `headLines + tailLines` keeps the head, the tail and every error-looking line in between. It returns `{ text, originalTokens, optimizedTokens }` using the existing `estimateTokens` heuristic (characters / 4).

Savings are only measured by the included benchmark helper (`benchmarkOutputOptimizer`), which compares estimated token counts of given input before and after optimization. They are not yet validated on real runs, and nothing here claims a measured saving.

The engine's last agent output is not optimized, because the review and deploy stages parse a verdict from it and trimming could remove that verdict.
