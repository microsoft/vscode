# Token accounting and optimization

Status: phase 1 (audit and usage accounting). Later phases are planned, not built.

## Where agents are integrated

All code lives in `src/vs/workbench/contrib/actionPlatform/`.

| Concern | Location |
| --- | --- |
| Provider adapters (CLI subprocess, JSON lines) | `common/agents/claudeCodeAgent.ts`, `codexAgent.ts`, `geminiAgent.ts`, `copilotAgent.ts`, registry in `agentProviders.ts` |
| Neutral event and usage types, policy, aggregation | `common/actionPlatformAgents.ts` (`AgentEvent`, `IAgentUsage`, `normalizeUsage`, `aggregateUsage`) |
| Agent process lifecycle, permissions | `browser/actionPlatformAgentRuntime.ts` |
| Task pipeline (Issue, Worktree, Agent, Tests, Quality, Commit, Push, CI, AutoReview, Review, Deploy) | `common/actionPlatformTaskEngine.ts` |
| Prompt construction | `common/actionPlatformBriefing.ts` (`buildBriefing`), `common/actionPlatformAutomation.ts` (review and deploy prompts) |
| Usage shown in the UI | `common/actionPlatformMissionControl.ts` (`missionCounters`), `browser/actionPlatformMissionControlEditor.ts` |

Every provider is a CLI subprocess whose stream is parsed into the neutral `AgentEvent` union. The agent loop, history, context window and tool results stay inside the external agent. Action Studio controls the initial prompt, the MCP server, the permission policy, the number of launches and the pipeline around the agent.

## Problems found

1. Cache tokens were counted as input. The Claude adapter summed `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` for every assistant event, so a long session reported millions of "input tokens" that were mostly cache reads re-read on every turn. A value such as 7050k tokens for one task was this effect, not new input.
2. The same message could be counted more than once. Claude stream-json emits one `assistant` line per content block of the same API message, each carrying that message's full `usage`. Every line was added.
3. Codex and Gemini report cached tokens inside their input total, and the adapters did not separate them.
4. Copilot reports no usage. It stays unavailable instead of showing a made-up number.
5. Cost (`total_cost_usd`) is reported once per run by Claude and was summed correctly. Codex, Gemini and Copilot report no cost.

## Usage model

`IAgentUsage` is provider neutral:

- `inputTokens`: input that was not served from cache.
- `outputTokens`.
- `cacheReadTokens`, `cacheCreationTokens`: reported separately and never added to `inputTokens`.
- `requests`: distinct model requests when the provider identifies them.
- `messageId`: when present, `aggregateUsage` keeps one entry per message (the largest value per field) instead of summing repeated lines.
- `costEstimate`: only when the provider reports it.

Each adapter converts its native fields with `normalizeUsage`. A provider that includes cache in its input total sets `inputIncludesCache`. A new provider only has to call `normalizeUsage`.

The headline number in the UI is `inputTokens + outputTokens`. The tooltip shows input (not cached), output, cache read, cache write, requests and the estimated cost when known.

## Context engine modules

Pure, provider-agnostic modules now live in `common/contextEngine/`, each with unit tests and a page here: [output optimizer](output-optimizer.md), [execution guard](execution-guard.md), [context engine](context-engine.md), [task memory](memory.md), [checkpoints](checkpoints.md), [model router](router.md), [budgets](budgets.md) and [usage dashboard model](usage-dashboard.md). The sections below say which ones are wired.

## Wired into the task engine

- Output optimizer: the failing test, quality check and CI output that the engine sends back to the agent in a retry prompt goes through `optimizeOutput`, which keeps the head, the tail and every error line of the middle. The agent's own output and the text read by the review and deploy result parsers are not optimized.
- Execution guard: with `actionPlatform.agents.executionGuard` on (default), the agent runtime feeds each run's tool calls (command or file) and errors to the guard. The same step 3 times in a row logs a warning event; 5 times interrupts the run, records the reason in the lane's events and blocks the lane. Guard state lives in the run and ends with it.
- Budgets: `actionPlatform.tasks.tokenBudget` (0 = off) limits the input and output tokens of a task across all its lanes. At 80% the engine logs a warning event; at the limit it starts no new agent run for the task and blocks the lane with the reason.
- Context ranking: `buildBriefing` keeps every selected Context note when the briefing fits `actionPlatform.agents.briefingTokenBudget`. When it does not, `selectContext` ranks the selected notes by keyword overlap with the task title and description and keeps the best ones that fit the room left after the task, app, rules and memory sections. Ties break by note id, so the output is deterministic. Notes left out are marked as not included in the briefing summary.
- Task memory: the engine keeps per-task facts in `tasks/<id>.memory.json` next to the task file, written atomically by the tasks service. After each stage it records the stage result, the commit (sha and subject) after Commit and the pull request url after Push; before a test, quality or CI retry it records the failure message. Facts go through `rememberFact` (dedupe, newest 20) and `pruneMemory`. The briefing gets a "Task memory" section capped at a tenth of the briefing budget; a retry that resumes the agent session gets the same section appended, capped at the budget left after the retry prompt.
- Model router: with `actionPlatform.agents.autoRoute` on (default off), a lane that kept the default provider and has no model is routed before its first agent run: `routeTask` classifies the task (apps touched, description size, previous attempts) and picks the cheapest installed candidate whose tier covers it, from a static table of rough list prices per CLI. The lane's provider and model are updated and a `route` event with the complexity and the cost estimate for the briefing budget is logged. Lanes with an explicit model or a non-default provider are never rerouted.

## Not built yet

Checkpoints and the dashboard are covered by their own pages. Project-wide memory (facts shared across tasks), ranking of files (only Context notes are ranked), router signals from the files an agent touches (always 0 today), price tables read from the providers, a daily budget and the native agent runtime for API providers are not built. Nothing in this document claims a measured saving. Savings are only measured by the included benchmark helper on given input and are not yet validated on real runs.
