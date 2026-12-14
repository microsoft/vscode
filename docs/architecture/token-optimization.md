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

## Not built yet

The rest of the planned architecture is not implemented: output optimizer, execution guard, context engine and ranking, project memory, checkpoints, model router, native agent runtime for API providers, budgets and the usage dashboard. Nothing in this document claims a measured saving. Savings need a benchmark on recorded runs before they are reported.
