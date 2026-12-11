# Agent host system-prompt customization

This directory customizes the system prompt for Copilot CLI **agent host** (ahp+cli) sessions. Read this before changing how the system message is built or adding per-model / per-tool guidance. It mirrors the Copilot extension's `extensions/copilot/.../prompts/node/agent/` (agentPrompts), but the agent host runs in its own process and cannot use prompt-tsx, so contributors return plain data the SDK accepts directly.

## Files

- `promptRegistry.ts` — `AgentHostPromptRegistry`: resolves the final `SystemMessageConfig` for a session's model. Defines the `IAgentHostPrompt` contributor interface and the `IAgentHostPromptContext` read-time context.
- `systemMessage.ts` — the default message (`COPILOT_AGENT_HOST_SYSTEM_MESSAGE`), shared identity text, the `fullSystemPrompt` / `sectionOverrides` builders, and `describeSystemMessageConfig` (the one-line log summary).
- `toolInstructions.ts` — the model-agnostic `tool_instructions` layer: gated or unconditional nudges (`TOOL_INSTRUCTION_LINES`) composed into the SDK's `tool_instructions` section, including the default-model guidance for subagents.
- `anthropicPrompt.ts` — example per-model contributor (Claude Opus 4.8).
- `openaiPrompt.ts` — OpenAI targeted post-edit inspection guidance, appended to `code_change_rules` without replacing the SDK foundation prompt.
- `progressUpdatesInstructions.ts` — the shared GPT model matcher and the experiment-gated progress-update guidance for GPT and Auto launches.
- `allPrompts.ts` — side-effect import hub; importing it registers every contributor into the shared `agentHostPromptRegistry`.

## How the system message is built

Unless the matching `chat.agentHost.copilot.modelCapabilityOverrides` entry provides a YAML `promptOverrideString` or `promptOverrideFile` containing `systemPrompt`, `resolveSystemMessageConfig(model, context)` layers, in order:

1. **Base** — **`_resolveModelConfig`** picks the per-model (or default) config. Falls back to `COPILOT_AGENT_HOST_SYSTEM_MESSAGE` when there's no model, no matching contributor, or the contributor opts out for this `context`. A contributor's `customize` config gets the default sections composed **underneath** it (`withDefaultSections`), so a contributor only overrides the sections it names — the default `identity` survives unless explicitly overridden.
2. **`_withUniversalSections`** — layers the model-agnostic tool instructions on top, **composing** with — never clobbering — any per-model override for that section. For a `replace` base the lines are appended after the replacement content instead.
3. **Workspaceless scratch, progress updates + file-link contract** — appended as trailing `content` for every mode, including `replace`, so a full replacement owns the prompt body but not the host's response-format plumbing. The progress-update guidance (`progressUpdatesInstructions.ts`) applies only to GPT and Auto launches while the experiment-controlled `chat.agentHost.copilot.progressUpdatesPrompt.enabled` setting is on; it asks for one user-visible sentence in the same response as the first tool call, and short updates between phases, so these turns show text before their first tool call as Copilot Chat's GPT prompts do. The launcher decides eligibility at launch from the family-aliased model and any `systemPrompt` override, in both arms, and the session reports the experiment trigger at root turn start only for eligible launches whose setting is still controlled by its default.

The per-model prompt override supports the same fields and precedence as the Copilot Chat debug prompt override: inline YAML takes precedence over a YAML file, `systemPrompt` bypasses this registry and is sent directly as the Copilot SDK's `systemMessage` in `replace` mode, and `toolDescriptions` replaces descriptions on tools registered by Agent Host. This internal debugging setting assumes those values use the documented string shape.

> **Launch-time freeze.** The SDK accepts a system message only at session create/resume; there is no mid-session update. The launcher resolves tools together with their initialization data (`systemMessage`, `toolSearch`, `excludedTools`, and `customAgents`) and passes that exact data to the SDK. At queued configuration boundaries, the session generically compares the applied initialization data with the same resolver's desired data: a mismatch requires a relaunch; otherwise it uses `session.setTools`. All tool-only changes, including removals and renames, can apply during active turns or subagents without waiting for idle. The host does not alter the SDK's handling of in-flight tool calls; already-running tool handlers finish on their original handlers. Plugin changes also relaunch. Parsed custom agents and prompt-description overrides are retained from launch and reprojected for the current client tools without rereading their files; the system prompt remains frozen until relaunch.

> **Prompt-cache layout.** The runtime, not this folder, decides how the rendered prompt is cut into cache blocks. It splits after `</environment_limitations>`, so everything after that line (tool instructions, the host `content`, the session folder) is in one block that differs in every session. Fixed guidance placed before that line is the only part new sessions can share from the cache.

There are two ways to customize, and a model can use both at once.

## Lever 1 — universal, all models (`toolInstructions.ts`)

Guidance that should apply to **every** model. A line can be unconditional for host-wide behavior such as reading offloaded tool output, gated on a client tool as the browser line is, or gated on a host setting as the subagent model-guidance line is.

1. Write a `ToolInstructionLine` — a function `(context) => string | undefined` that returns one sentence (no surrounding newlines), or `undefined` when its gate does not apply. The `IToolInstructionContext` exposes `hasTool(name)` and `getSetting(key)` (a `CopilotCliConfigKey`).
2. Add it to `TOOL_INSTRUCTION_LINES`.

```ts
const exampleToolInstructions: ToolInstructionLine = ({ hasTool }) =>
	hasTool('someClientToolReferenceName')
		? 'One sentence of guidance, shown only when that tool is present.'
		: undefined;

const TOOL_INSTRUCTION_LINES: readonly ToolInstructionLine[] = [largeOutputToolInstructions, browserToolInstructions, exampleToolInstructions];
```

**Caveat — `hasTool` sees CLIENT tools only.** It is `context.hasClientTool`, which knows only the forwarded workbench tools, addressed by their **camelCase `toolReferenceName`** (e.g. `openBrowserPage`, `runTask`, `getTaskOutput`) — NOT the extension's snake_case ids, and NOT shell / server-SDK / MCP tools (MCP is discovered dynamically and isn't in the launch snapshot). A line gated on a name that is never a client tool silently never renders. The default client-tool allowlist is `chat.agentHost.clientTools` (see `chat.shared.contribution.ts`). Broadening this context is a known follow-up.

These lines compose with a per-model `tool_instructions` override (see `composeToolInstructions`), so Lever 1 and Lever 2 stack.

## Tool search (deferred tool loading)

When the client forwards its `toolSearch` tool (users turn it off with the Search Tools toggle in Chat Customizations), the launcher sets `toolSearch: { enabled: true, deferThreshold: TOOL_SEARCH_DEFER_THRESHOLD }` (1) and the session defers MCP tools, non-core client tools, and server tools that do not set `deferLoading: false` behind the runtime's `tool_search_tool`. The launcher does not gate this on the session's model: the runtime decides per request whether the serving model uses native, generic, or no tool search, while `enabled: false` would disable it for every model, including subagents that inherit the session's tool set on a smaller-context model. When no client tools are provided at launch (for example, detached/background resumes, automations, or non-VS Code clients), the launcher omits `tools.search` so the runtime keeps its default tool search for MCP and runtime tools rather than sending every tool eagerly; when the client forwards tools without `toolSearch` (Search Tools turned off or excluded by a tool filter), the launcher sets `tools.search: { enabled: false }` and every tool is loaded eagerly:

- **The override** (`copilotAgentSession._createClientSdkTools`): the client's forwarded `toolSearch` tool is registered as `tool_search_tool` with `overridesBuiltInTool: true` and `defer: 'never'`, so the runtime routes the model's search to the client's semantic search. The SDK supplies the runtime's live deferred-tool metadata to the override handler; Agent Host carries that corpus as transient tool-call metadata and injects it only into the local `toolSearch` invocation, so embeddings rank the runtime/MCP tools rather than the extension's registry. The corpus is never added to model-facing tool input. Every other client tool gets `defer: 'never'` if it is in `NON_DEFERRED_CLIENT_TOOL_NAMES` (currently empty), else `defer: 'auto'`. Built-in runtime tools are never deferred. The renderer (`agentHostSessionHandler._setupClientToolCall`) maps `tool_search_tool` back to `toolSearch` to execute the real VS Code tool.
- **The prompt** (this folder): `toolSearchInstructionLines(toolSearchActive)` adds a `tool_instructions` line (`toolSearchToolInstructions`) telling the model to load deferred tools via `tool_search_tool` first — gated on `context.toolSearchActive`, which a tool filter can turn off even when the client forwards `toolSearch`. The runtime already emits its own deferred-tools reminder (`build_deferred_tools_user_message`) with the accurate deferred set, so this layer intentionally does NOT re-list the deferred tools.
- **The host fallback** (`copilotAgentSession._searchToolsOnHost`): the tool-search decision is fixed when the SDK session launches, so a session can outlive the client that runs its search — e.g. an autonomous Agent Merge turn after the window closes. Deferred server and MCP tools need no client to *run*, so when no client can take a search call the override answers it on the host (`searchToolsWithoutClient`) instead of failing the call: it loads the host-runnable deferred tools the query names exactly, leaves out client tools, and tells the model why. When nothing matches, the result lists the loadable names so the model can search again by name. An error result would carry no tool references, so every deferred tool would stay unreachable until the next turn relaunches the session with tool search off. A search already routed to a client that then leaves keeps the failure Agent Host publishes for it, so chat state and the model agree; the next search has no client and takes the fallback.

- **The BYOK bridge** (`byokResponsesTranslation.ts`): the runtime picks native search from the model ID, so a BYOK model it calls through `ByokLmProxyService` with an ID such as GPT-5.4 or later gets client-executed search (`{ type: 'tool_search', execution: 'client' }`), whatever provider serves it. The language model API only carries function and custom tools, so the proxy offers the search to the model as the `tool_search_tool` function, sends the `tool_search_call` and `tool_search_output` items the runtime replays as that function's call and output, and adds the tools those outputs loaded. The runtime runs a call to the function as a search, through the override, and replays it as native items. A model the runtime calls directly (a model source) on the Responses API sends the native search to its endpoint.

The two identity/count levers are independent: `deferThreshold` is a total tool-count gate (1 ⇒ always active), while each tool's `defer` flag decides whether *that* tool is deferred.

**Deferred is the default.** A server tool without `deferLoading` becomes `defer: 'auto'` (only an explicit `false` is eager), but on models without tool search every tool is eager, so each eager tool is a per-request token cost for every session. The reviewed eager sets are pinned by `test/node/serverToolGroups.test.ts`, `test/node/toolSearchDeferral.test.ts` and the prompt snapshot suite; the rules for earning an eager slot, for SDK bumps, and for where prompt text and reminders may live are in [`../../../AGENTS.md`](../../../AGENTS.md) §9. Do not add a `tool_instructions` line to advertise a tool: the runtime's deferred-tools reminder already lists it, and a line is paid for by every session that has the tool.

This B-inject bridge is intentionally interim. A follow-up moves tool-search registration and ranking into VS Code core so Agent Host no longer depends on the Copilot extension's tool implementation or embeddings plumbing.

## Lever 2 — per-model contributor (`promptRegistry.ts` + `allPrompts.ts`)

Guidance scoped to a model or family. Implement `IAgentHostPrompt` and register it. Use `anthropicPrompt.ts` as the template.

A contributor provides EITHER:

- `resolveSectionOverrides` → `{ mode: 'customize' }` — overrides named sections, keeps the SDK foundation prompt and its guardrails. **Prefer this.** The default sections are composed underneath, so there's no need to re-state the identity.
- `resolveFullSystemPrompt` → `{ mode: 'replace' }` — owns the entire prompt body and **drops all SDK guardrails (including safety)**. Only for callers that truly own the whole prompt. The registry still appends the universal layers (tool instructions, workspaceless guidance, file-link contract) after the replacement content.

```ts
class MyModelPrompt implements IAgentHostPrompt {
	static readonly familyPrefixes = ['my-model'];        // or implement static matchesModel(model)
	resolveSectionOverrides(model: ModelSelection, context: IAgentHostPromptContext) {
		// Gate on host settings; return undefined to fall back to the default message.
		return context.getSetting(CopilotCliConfigKey.SomeFlag) === true
			? { tool_instructions: { action: 'append', content: '\nFor this model, batch independent tool calls.' } }
			: undefined;
	}
}
agentHostPromptRegistry.registerPrompt(MyModelPrompt);   // then add `import './myModelPrompt.js'` to allPrompts.ts
```

Matching: a contributor matches a model by `static matchesModel(model)` (takes precedence) or by `familyPrefixes` (model-id `startsWith`). The registry resolves **exactly one** contributor per model (first match wins) — base + version layering is a known follow-up.

This branch's OpenAI contributor is unconditional for GPT families, legacy `o1`/`o3`/`o4` families, and the `openai` family alias; it has no setting. GPT and `openai` matching follows Copilot Chat's `isOpenAIModel` family conventions, case-insensitively. Agent Host has a model ID rather than endpoint-provider metadata; a custom model ID can use the existing `family` override to route through a known OpenAI family. The experiment is isolated to the branch and tracked in [microsoft/vscode-internalbacklog#9579](https://github.com/microsoft/vscode-internalbacklog/issues/9579). It discourages automatic post-edit rereads and full-diff reviews, but preserves targeted reads for failed checks, ambiguous tool output, or correctness uncertainty, required validation, and explicitly requested broader reviews. It does not change delegation or non-OpenAI models. Guidance is resolved on session create/resume; existing in-flight sessions keep their launch-time prompt.

## Related — per-model experimentation knobs (`copilotCliConfig.ts`)

`chat.agentHost.copilot.modelCapabilityOverrides` entries (keyed by model id; `'*'` matches every model, a specific entry wins field-by-field) carry the experimentation knobs the launcher applies: `family` (prompt and tool-profile alias, so a preview model resolves through another family's contributor), `reasoningEffort` (wins over the model picker's effort level; set it on the `'*'` entry to pin every model, re-applied on session resume and mid-session model change), `availableTools`/`excludedTools` (SDK tool filters; applied on launch and resume, but not on a mid-session model change — and enforced against every SDK-registered tool, including the host's shell and server tools, not just the forwarded client tools), `modelCapabilities` (per-property overrides passed through to the SDK's `modelCapabilities` field — e.g. vision support, token limits — applied on every launch and resume), and `promptOverrideString`/`promptOverrideFile` (YAML system-prompt and tool-description overrides, applied on launch and resume).

`family` is host-side only: it selects the prompt contributor and the tool-search capability gate, and the model id sent to the runtime is unchanged, so the session still runs on the selected model. That is the point — a preview model can be evaluated against a known family's prompt and tool profile while still hitting its own endpoint.

The runtime keeps its *own* per-model config (system-prompt parts, capabilities, reasoning-effort profile) keyed off the model id it receives, so an aliased session gets the real model's runtime config with the family's host overrides layered on top. Aliasing the runtime's half too would need `COPILOT_MODEL_FAMILY`, which is process-scoped and would leak across every session in the window.

> **Security note.** The setting is application-scoped (not workspace-configurable) and forwarded to the agent host. `promptOverrideString` and `promptOverrideFile` deliberately carry prompt content and a host-local file path for debugging and evaluation; do not add other prompt or filesystem inputs to this setting without an explicit security review. Code-managed prompt experiments should still use a contributor (Lever 2) gated on its own opt-in setting.

## Reference

- **Modes** (`SystemMessageConfig.mode`): `append` (foundation + text, default), `customize` (override named sections), `replace` (own the whole prompt, no guardrails).
- **Sections** (`SystemMessageSection`): `preamble`, `identity`, `tone`, `tool_efficiency`, `environment_context`, `code_change_rules`, `guidelines`, `safety`, `tool_instructions`, `custom_instructions`, `runtime_instructions`, `last_instructions`.
- **Override actions** (`SectionOverride.action`): `replace`, `append`, `prepend`, `remove`, or a `(content: string) => string` transform.

## Gotchas

- **Empty overrides = no override.** `resolveSectionOverrides` returning `{}` (or `undefined`) falls back to the default message — equivalent to composing nothing over the defaults, kept explicit to avoid pointless object churn.
- **Don't mutate the shared default.** `COPILOT_AGENT_HOST_SYSTEM_MESSAGE` is a shared constant; layering spreads into a fresh object, preserving any other customize-mode fields (e.g. `content`). Keep it that way.
- **Spacing is relative to the foundation.** `composeToolInstructions` pads by action (`append` leads with `\n`, `prepend` trails with `\n`, `replace` owns the section). When writing a section's `content` by hand, a leading `\n` keeps appended text off the foundation's last line.
- **Observability.** The launcher logs `describeSystemMessageConfig(...)` at `info` (mode + overridden sections) and the full config at `trace`. Keep new config shapes summarizable there.
- **Tests.** `../../../test/node/agentHostPromptRegistry.test.ts` covers the registry/wiring; `../../../test/node/toolInstructions.test.ts` covers the composition/gating. Add cases there, not new harnesses.
