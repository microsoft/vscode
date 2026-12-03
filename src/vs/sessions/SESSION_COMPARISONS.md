# Session comparison architecture

> **Specification change gate:** Update this document only when comparison ownership, participant roles, persistence, or lifecycle invariants change.

## Scope

Session comparisons run the same task through multiple harnesses. Workspace-backed comparisons preserve every implementation in an isolated worktree. Folderless comparisons run workspace-less chats side by side, with optional Judge and Synthesizer participants that review and combine responses through exact transcript targets rather than worktree evidence. The workflow is provider-neutral: comparison code uses `ISessionsManagementService`, while providers remain responsible for listing and resolving their own model identifiers, creating worktrees, and moving or deleting sessions.

The new-session composer offers comparison setup in the model picker, behind `sessions.chat.compareAgents.enabled`. The Compare Models toggle sits beside Search at the end of the picker's tab bar. The guided flow selects Attempts with checkboxes, then an optional Judge and an optional Synthesizer through Next. A comparison runs two to ten total attempts, each at one fixed model and configuration; a checked model contributes one attempt by default, or more when it has queued variants (below). Done and Next keep their places in the footer and are enabled only while two to ten attempts are queued; more can be queued, and the footer status then flags the limit until enough are cleared. The Judge and Synthesizer steps offer Back, and the last step offers only Done. Copilot Fusion and its supported tier configurations are allowed; legacy Auto and standalone HydraFusion models remain excluded. Each checkable row keeps its model Details entry point (the same Effort Level and Context Size flyout the single-model picker uses), so an attempt, Judge, or Synthesizer model that supports configurable reasoning effort can be set before Done; opening Details for one row never selects or checks a different one. A checked Attempts row's Details also offers "Compare at another effort": one click per not-yet-queued configuration adds another attempt of that same model at that configuration (e.g. the same model once at High and once at Max), each removable independently; the row then names how many extra attempts it has queued, and the composer pill names each variant beside its model. Done saves the draft configuration, closes the picker, and returns focus to the prompt; the composer's model pill names the chosen attempt models directly (falling back to a count when a label cannot be resolved), while its Run N Attempts action launches it.

## Ownership

| Concern | Owner |
|---|---|
| Comparison records, participant lifecycle, and selection | `ISessionComparisonService` |
| Attempt, Judge, and Synthesizer harness, provider-local model, reasoning-effort, and permission selection | new-session composer |
| Provider-native permission options, mapping, and policy enforcement | Sessions provider |
| Session creation, model resolution, and worktree isolation | Sessions provider through `ISessionsManagementService` |
| Attempt evidence and user actions | Judge chat result and comparison grid |
| Bounded attempt manifest | `readAttemptComparison` tool |
| Targeted transcript follow-up | existing Agent Host `get_session_context` tool |
| Structured recommendation | visible Judge chat and `completeAttemptComparison` tool |

Comparison records are persisted in profile storage. Session and chat resources remain provider-owned identities. Each terminal attempt snapshots the producer-measured first-turn duration from the Agent Host protocol and the provider-reported input-plus-output token total used by the Judge result; cost is not recorded. Comparison telemetry records that duration, while analytical token totals come from provider-native OTel chat spans correlated by the same hashed comparison identifier and attempt index.
New comparisons keep every participant as an independent peer session in a Sessions comparison group, even when the provider supports nesting. No attempt becomes the parent of another. These groups use the standard bulk Mark All as Done action, confirmation, and Undo. Once all participants are archived, the comparison service retires the comparison and removes its automatically created group. Bulk Undo restores the comparison group and membership for restored sessions; manually created groups are not automatically removed.
Previously persisted comparisons with native nesting retain their owning session and exact participant chat resources. Their Judge and synthesis participants continue to join that session. The parent uses ordinary session organization, archive, and restore behavior. Undo restores the comparison when its parent is restored.

## Participant hierarchy

Each new comparison has a comparison group containing independent participant sessions:

- **Attempt:** one uniquely identified run with one provider-local fixed model and, for workspace-backed comparisons, one isolated worktree. Repeated runs have distinct participant IDs even when their configurations are identical, including two attempts of the same model at different configurations (a variant).
- **Judge:** optional model that starts after at least two successfully launched attempts reach a terminal state and at least one of them completed, and submits one structured verdict. An attempt that only dropped out of its provider's catalog holds judging until it returns or its deletion is confirmed. Omitting the Judge means no automatic evaluation or result panel.
- **Synthesis:** optional new participant using the explicitly configured Synthesizer model. It requires a Judge verdict and an explicit user action, and never mutates an original attempt. Omitting the Synthesizer leaves review available without offering synthesis.

The comparison service launches attempts concurrently through the normal session creation path, preserving each harness's model, configuration, permissions, metadata, and isolated worktree. Attempts, Judge, and synthesis join the same comparison group, with role-based display ordering, without moving sessions beneath another attempt or creating a parent session. Previously persisted native comparisons retain their nesting behavior; a refused evaluator move preserves the participants and their comparison group rather than deleting work. Orchestration remains deterministic service behavior: no extra model-backed coordinator is created.

Status, metrics, worktrees, changes, transcript access, and tool authorization are scoped to the exact participant chat, never a parent's aggregate state or main chat. Move notifications update persisted participant identities. Opening the comparison tiles the exact attempt chats; opening a result targets that participant's chat. The Judge scorecard appears only in the Judge chat.

## Lifecycle invariants

1. The prompt, attachment entries and references, workspace, branch, and every participant's harness/model/effort/permission choice are frozen at launch. Referenced attachment contents are not copied or frozen and may change at their original URI. All roles inherit the current draft's harness and permission/mode choices, with separate role-specific model selections and supported model configuration.
2. Workspace-backed comparisons require every harness to support worktree configuration and the selected Git repository to have at least one commit and a remote. Folderless comparisons require quick-chat support, omit workspace and isolation configuration, and route all participants through `createAndSendQuickChatRequest`; their persisted records have no workspace. Their Judge reviews response transcripts, marking inapplicable validation categories as such, and synthesis answers the original task in a new chat. Unavailable transcripts are reported explicitly, never reconstructed or guessed. Model catalogs for creation accept an absent workspace URI for these chats. Model identifiers remain provider-local and are never matched across providers by identifier or display name. Reasoning effort is stored as model configuration and is offered only when the provider can scope that configuration to the new draft. Each harness stores the opaque permission identifier and display label advertised by its Sessions provider; the provider owns its native configuration mapping and must apply organization policy before the draft's first configuration resolution. A locked or unavailable draft permission blocks launch rather than silently selecting a different permission.
3. Attempts launch concurrently. One launch failure is recorded without deleting successful attempts. If fewer than two attempts launch, comparison setup fails and any successful sessions remain available outside the comparison group. An attempt whose launch was interrupted by a window reload is recorded as a failed launch. The comparison service remains the single orchestration owner for Judge and synthesis creation; Agent Host does not infer ownership from client subscription state. Opening the comparison opens every available attempt together in a tiled Sessions grid, regardless of whether the Judge or a synthesis session is available. Judge and synthesis sessions remain directly accessible from their participant rows.
4. The Judge calls `readAttemptComparison` once to obtain the original task, successful participants, worktree locations, changed files, change summaries, and exact provider-owned transcript targets. Because terminal commands start in the Judge worktree, it explicitly changes to the manifest's exact attempt working directory for every command that inspects or validates that attempt. It reviews every attempt's diff, calls the existing `get_session_context` tool with those exact targets to inspect validation claims or other focused transcript evidence, and runs missing targeted validation when needed. It records whether each validation result came from the attempt report, a Judge run, unavailable evidence, or did not apply. It submits a recommendation, concise categorized rationale, attempt evidence, and conflicts through `completeAttemptComparison`, without custom synthesis decision sections. A rejected invalid verdict may be corrected and retried, but a successful verdict is not resubmitted. It does not discover sessions, guess references, create sessions, or modify attempts.
5. After the Judge submits a verdict, its chat remains open with a scorecard docked above the input. The header names the winning model and the Judge's one-line explanation, beside Open Attempt N and, when configured, Synthesize. Below it, every attempt is a row, recommended first: model and reasoning effort, total time, and provider-reported tokens, with thin meters to compare time and tokens, and an always-visible Open action for that attempt's session. Rows are identified by model name alone; the attempt number used in `Open Attempt N` and accessible labels is not shown visually. Expanding any row, including the winner, shows a compact validation strip for tests, build, lint, and diagnostics (each check with its result, and a hover for its source and what it verifies) beneath its narrative, followed by Open Attempt N. The recommended row's narrative is the four rationale points in this order: solution, comparison, validation, and code quality. Another row's narrative is what is worth keeping from it and its gaps. Each rationale point is bounded by the verdict tool schema so the result remains scannable. Opening the winner records a preference and opens its session without automatically opening its Changes editor; it does not apply changes to the user's working tree, and its split-button menu opens any other attempt. **Synthesize** starts recommended synthesis directly. Its split-button menu opens a persisted additional-instructions field. The field includes **Start Synthesis with Instructions** and supports Ctrl/Cmd+Enter, so entering requirements has an explicit submission path.
6. Judge recommendations are advisory. Synthesis creates a new isolated participant in the comparison group (or an existing legacy parent), considering the recommendation and treating any additional free-form instructions as user requirements. Original attempts remain available. Restoration ignores obsolete decision sections and per-decision selections while preserving additional instructions and already-created synthesis participants; missing evaluator configuration never implicitly selects a fallback model.

## Agent-driven evaluation

With Compare Models and the experimental `sessions.chat.compareAgents.tools.enabled` setting enabled (on by default in Insiders and off by default in Stable), Agents-window agents can use `getComparisonModels` to discover provider-local fixed model selections and configuration schemas, then `createModelComparison` to launch one scenario with two to ten attempts and an optional Judge and Synthesizer. Creation uses the caller's host, canonical project workspace, and provider-owned permission intent, including when the caller is a nested chat. Explicit folderless comparisons omit the workspace and branch but may include a Judge and Synthesizer. Creation uses normal tool approval, revalidates the prepared configuration before launch, and leaves the evaluator chat focused. Comparison participants cannot recursively launch comparisons. The comparison service remains the single owner of participant creation and lifecycle; these client tools do not invoke or change the native Agent Host `create_session` tool's private orchestration counters.

Agent-created comparisons persist the exact initiating chat resource, separate from participant identities and the legacy owning session. `listModelComparisons` defaults to that chat's comparisons, independently of sidebar filters, with bounded pages and optional archive, workspace, and ID filters. Explicit `scope: "window"` includes other chats' comparisons, manual comparisons, and older records without an initiating chat. This is a discovery default, not an access boundary. `readModelComparison` is read-only and available to any eligible agent in the window, not just the comparison's creator or Judge. It exposes the original task, stable attempt numbers including failed launches, per-chat state and bounded change evidence, available completion metrics, and the persisted structured verdict. Participant records include exact context targets for reachable attempt, Judge, and synthesis chats. `get_session_context` owns follow-up trajectory retrieval with its existing summary, digest, full, and recent-turn limits; unsupported providers and other hosts have explicit unavailable reasons rather than guessed targets. Archived records remain readable even when live worktrees or transcripts no longer exist.

These evaluator tools do not change the Judge/Synthesizer authorization of `readAttemptComparison` or the Judge-only write authority of `completeAttemptComparison`. Disabling the evaluator-tool setting removes all four evaluator tools and rejects pending invocations, including launches awaiting approval, without disabling manual comparisons or existing participant tools. Disabling comparison setup also removes evaluator tools and prevents new launches, while existing participant tools retain their completion/restoration behavior. Evaluation collections use existing comparison groups; agents orchestrate multiple tool calls and produce reports without a separate collection store, scheduler, or reporting UI.

## Evidence

The Judge result uses the persisted structured verdict and provider-neutral participant state. Missing validation evidence is shown as unknown rather than inferred as successful or equal.

`readAttemptComparison` is intentionally a bounded manifest rather than a second transcript API. Agent Host already owns transcript retrieval through `get_session_context`, including summary, digest, and full detail levels. For attempts owned by the same provider authority as the Judge, the manifest maps provider-neutral participant records to exact provider-owned targets accepted by that existing tool. Cross-provider or cross-host attempts remain comparable through their bounded change, worktree, and validation evidence, but do not advertise an unusable transcript target.

Every transcript detail level returns bounded excerpts. Shortened completed assistant replies expose `assistantTruncated` and a stable `responseTurnId`; the same context tool accepts that ID and a `responseOffset` to retrieve contiguous response pages. Judge and synthesis participants must follow `nextResponseOffset` until `truncated` is false before treating a shortened answer as fully reviewed. Unsupported pagination, unfinished replies, and otherwise unavailable evidence remain explicit limitations.

The participant tools and evaluator tools are registered as ordinary workbench language-model tools and members of hidden internal tool sets. This follows the same client-tool publication path as other workbench-provided Agent Host tools: `AgentHostActiveClientService` publishes enabled tool-set members through `SessionActiveClient.tools`, and the owning VS Code client executes their implementations. Registering a tool without adding it to a tool set does not make it available to Agent Host sessions.

## End-to-end flow

```mermaid
flowchart TD
	Composer[New-session composer] --> Setup[Guided model picker<br/>Attempts, optional Judge, optional Synthesizer]
	Setup -->|Done, then Run N Attempts| Service[SessionComparisonService<br/>Launch independent participants]

	subgraph Group[Comparison group with peer sessions]
		direction TB
		A1[Attempt 1 session<br/>isolated worktree]
		A2[Attempt 2 session<br/>isolated worktree]
		AN[Attempt N session<br/>isolated worktree]
		Judge[Judge session<br/>selected agent + model]
		Synthesis[Synthesis session<br/>selected agent + model<br/>optional isolated worktree]
	end

	Service -->|createAndSendNewChatRequest| A1
	Service -->|createAndSendNewChatRequest| A2
	Service -->|createAndSendNewChatRequest| AN
	Service -->|Open comparison| Grid[Sessions grid<br/>all available attempts]
	Grid -.-> A1
	Grid -.-> A2
	Grid -.-> AN
	A1 --> Terminal{At least two launched attempts terminal}
	A2 --> Terminal
	AN --> Terminal
	Terminal -->|Only when Judge configured| Judge

	Judge -->|1. readAttemptComparison comparisonId| 	Manifest[Bounded manifest<br/>task + participant IDs + worktrees<br/>changed files + change summaries + context targets]
	Manifest --> Judge
	Judge -.->|2. get_session_context exact target<br/>only when more transcript evidence is needed| Context[Existing Agent Host transcript reader]
	Context -.-> Judge
	Judge -->|3. completeAttemptComparison successfully| Verdict[Persisted structured verdict]
	Verdict -->|Render in Judge chat| Result[Judge result<br/>winner + evidence + other strengths]
	Result -->|Focus winner explicitly| A1
	Result -->|Synthesize explicitly, only when configured| Synthesis
```
