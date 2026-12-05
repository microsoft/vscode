# AI customizations architecture

> **Specification change gate:** Do not update this document for UI changes, migrations, discovery fixes, or race handling. Update it only when shared ownership, an interface, the item pipeline, or harness semantics changes.

## Scope

The AI customizations experience discovers and manages agents, skills, instructions, prompts, hooks, MCP servers, tools, and plugins across workspace, user, extension, built-in, and external sources.

This specification defines stable ownership and extension contracts shared by the editor workbench and Agents Window. Individual controls, migration flows, copy, styling, and bug behavior belong in code, component fixtures, and focused tests.

## Ownership

The shared management editor and contracts live under:

- `vs/workbench/contrib/chat/browser/aiCustomization/`;
- `vs/workbench/contrib/chat/common/`.

The Agents Window contributes:

- the customizations tree under `vs/sessions/contrib/aiCustomizationTreeView/`;
- Sessions-specific workspace and harness adapters under `vs/sessions/contrib/chat/`;
- Sessions sidebar entry points under `vs/sessions/contrib/sessions/`.

Shared workbench code owns reusable discovery and management behavior. Sessions code adapts active-session context and provider-backed harnesses without adding Sessions dependencies to `vs/workbench`.

Harness-specific built-in skills belong to their provider. Copilot Agent Host supplies `troubleshoot` through the SDK skill provider on both create and resume, enriching its Markdown lazily with the exact host-local SDK conversation log and session-state directory. Explicit session-reference attachments take precedence over the current conversation. The extension troubleshooting skill handles extension debug logs and is registered only for Local sessions. SDK-provided invocation names take precedence over same-named disk skills under the SDK catalog contract. Virtual-workspace Copilot sessions retain their disabled skill discovery.

The host-owned troubleshooting Markdown is defined in code and loaded through the SDK skill provider, without a separate packaged skill asset. Its customization entry is discovery-only, like Claude's built-in skills, and has no openable source. Session-reference trajectory attachments retain their existing Copilot CLI path handling; this skill does not change how referenced sessions are resolved.

## Service boundary

### `IActiveChatSessionService`

The shared read-only service derives the current chat context from the window's owning UI model: the focused chat widget in editor windows, or the focused session host and its composer in the Agents Window. A composer without a bound session exposes available target metadata with no session resource; missing or unknown explicit targets never resolve to a different focused chat. Harness-specific untitled lookup URIs do not establish that a session exists.

### `IAICustomizationWorkspaceService`

This service supplies per-window policy to the shared editor:

- available management sections;
- whether the surface is in the Agents Window;
- the active project root;
- the active project display label;
- the active target's harness, project, and environment display labels;
- welcome-page capabilities.

The editor workbench resolves project context from its workspace. The Agents Window resolves it from the scoped active session.

### `ICustomizationHarnessService`

A harness represents the execution environment that consumes customizations. Storage answers where an item came from; a harness answers which runtime can use it.

The service owns:

- registered harness descriptors;
- the active harness;
- dynamic external harness registration;
- harness-specific item and enablement providers.

Default harness selection follows the shared current-chat context rather than imperative synchronization by commands or contributions. The customization editor owns a disposable explicit-session binding for the lifetime of its input, keeping its harness and workspace target pinned while focus changes. Closing the input releases that binding; explicitly reopening for another session replaces it.

Core workbench registrations may expose Local, Copilot CLI, and Claude harnesses when their backing agents are available. The Agents Window exposes harnesses backed by registered session content providers and does not assume a Local fallback.

### `ICustomizationMigrationService`

This shared workbench service computes customization migrations for an explicit chat session. File migrations include source URIs and migratable-configuration metadata for flows that need source type and storage. MCP migrations report known servers' binary harness compatibility, discovery and policy-coverage state, eligible source-to-target candidates, and excluded servers with localized details explaining why they cannot be migrated. MCP candidates and failures identify user or workspace storage so consumers can scope hints, checklist entries, and activity consistently. MCP execution revalidates candidates and ordered session working-directory roots before guarded writes and returns structured per-server results. The service also produces a localized, harness-specific hint with navigation metadata so UI consumers can open the relevant file migration or MCP server surface.
The service exposes migration-relevant customization changes so consumers can recompute without depending directly on the underlying prompt, Agent Host, or MCP services.
Guidance-only migrations expose participant and tool-set inventory separately from executable candidates. They contribute to migration hints and counts, but consumers must not include them in automatic or agent-guided migration execution.
Harness-specific MCP migration planning and execution are supplied by the active harness descriptor so the shared service does not depend on a provider implementation.
MCP candidates may carry raw snapshots of properties that migration removes. Consumers must explain those removals before confirmation; providers and execution revalidate the snapshots so the approved changes cannot silently expand.

### `IHarnessDescriptor`

Descriptors declare presentation and discovery policy. Widgets consume the descriptor rather than branching on a harness identifier.

A descriptor may define:

- visible management sections;
- per-section creation behavior;
- hidden or renamed item types;
- MCP collection exclusions that do not hide host-published servers;
- an optional, session-scoped MCP compatibility provider;
- an optional MCP migration provider;
- an optional provider-owned marketplace management service;
- an optional provider-owned plugin source installer that leaves native installation and configuration to the harness;
- required agent availability;
- external items, enablement, and plugin actions.

Harness compatibility is distinct from MCP runtime and enablement state. Providers acquire a ref-counted scope for the active session and publish resolved state plus generic per-server compatibility and localized details, allowing shared widgets to present support without importing provider-specific assessment logic.

Copilot-owned plugin activation is authoritative in the runtime. Global inventory supplies persisted enablement; an initialized chat supplies effective repository enablement. Legacy workbench and Agent Host plugin overrides do not layer over those decisions. Global installation controls use runtime mutations without mirroring local storage. Contextual plugin actions offer global and repository scopes, never session-only activation, and preserve the owning backend session and advertised chat identities. Hosts without the optional plugin-management capability remain read-only; other plugin providers and standalone MCP enablement retain their existing ownership.

Native plugin management uses nine typed `vscode/...` extension requests over the existing AHP connection, gated by the host's `vscode.pluginManagement` initialization capability. These requests cover marketplace management and plugin installation, inventory, removal, and enablement without exposing general host management or requiring a second connection. The local workbench waits for a connected protocol client, including cold startup and recovery, and uses the same requests over MessagePort. Its ingress opts into plugin management without enabling other host-control extensions. Hosts validate parameters and retain runtime policy enforcement; scoped or passive relay connections cannot use or advertise this capability. Installed-content URIs cross the owning connection's resource mapper exactly once. These nine operations are no longer exposed by the administrative management IPC service; their customization-management contract is independent of it. Hosts without the optional extension remain usable without native plugin management.

Catalog search, installation inventory, prepare/apply/recovery transactions, and native MCP configuration use six typed `vscode/...` requests gated independently by `vscode.customizationCatalogManagement`. Local and remote consumers use the owning AHP connection, not administrative IPC. Host-issued operation IDs, generation and ownership tokens remain opaque; apply is never automatically replayed. Skill receipt URIs cross the owning resource mapper once. Catalog plugin activation uses native inventory and harness-owned enablement without waiting for client plugin discovery or changing client enablement storage. Configuration values, installation answers and credential-bearing preparation details are redacted from AHP diagnostic logs.

An MCP configuration provider may name a global destination through its `label`. Such destinations are provider-owned rather than client files: the Add Server flow calls the captured provider, rejects target changes, and never falls back to local configuration writes or opens an ambient configuration file. Without a labelled destination, the existing file-based choices remain unchanged. Runtime policy enforcement and confirmation/configuration review remain authoritative; adding a server to AHP root configuration is separate from persisting native runtime configuration.

The temporary repository settings writer targets `.github/copilot/settings.json` under the exact chat working directory, which is where the SDK resolves its repository override. An enclosing Git root is only used to validate that the directory belongs to a repository; it must not replace the SDK's settings scope for a nested workspace or worktree.

Repository plugin intent has three states: inheritance, explicit enablement, and explicit disablement. Host inventory and plugin metadata report `repositoryEnabled` separately from effective activation: `null` means inheritance and absence means unavailable. The binary enablement switch targets global activation while inheriting, or the workspace override when present, with a This Workspace badge beside the switch. Manage Enablement for This Workspace creates an override matching current effective activation; Use Global Enablement removes it and follows global enablement, which may change activation. Scope selection is disabled on older hosts that cannot report intent. Clearing an override uses `null` in the internal management API; global activation still requires a boolean. Managed-policy and session-readiness guards apply to both the switch and scope changes.

Local Copilot plugin discovery uses the runtime inventory for installation identities, content URIs, and activation, including when the runtime uses a non-default home. It does not read or watch the runtime's installation settings. Harness-published session customization changes and host restarts refresh inventory; the local management proxy does not synthesize installation notifications. The host supplies a shared content revision through inventory and customization metadata, stable across activation changes, so discovery retains loaded entries until content changes. The runtime resolves what an organization requires for each session, so a runtime-installed plugin's organization state comes from its harness-published session customization, not from this session-free inventory. Local file reads are limited to the reported plugin content. Session-free customization management remains a separate concern.

When a new descriptor field is added, update every descriptor factory and both workbench registrations.

### Harness operations

`ICustomizationHarness` (under `vs/workbench/contrib/chat/common/customizationHarness/`) groups the operations a harness owns: marketplaces, plugins, MCP servers, and catalog installations. A descriptor exposes it through `operations`. `acquire(sessionResource)` returns the operation groups bound to one chat session, shared until the last reference is released. Each group is an observable whose value is `undefined` while the harness does not support it; a group can appear later, for example when an Agent Host advertises a capability after connecting. Inventories are observables. Enablement uses `global`, `workspace`, and `session` levels; `null` removes an override so the level inherits.

The Local harness implements the operations with VS Code's own plugin, marketplace, and MCP services; catalog installation remains in `ICustomizationMarketplaceInstallService`. Agent Host harnesses implement them the same way for local and remote hosts, forwarding to the owning connection and offering only the groups the host advertises. These contracts will replace the descriptor's operation providers.

`ICustomizationHarnessService.activeOperations` holds the operations of the active harness for the active session while it is observed. The Plugins section lists, counts, enables, updates, and uninstalls installed plugins through it, and shows what the harness reports for the session without merging in VS Code's plugins. It lists plugins that VS Code provides to an Agent Host session in a separate From VS Code group. Installing, marketplaces, MCP servers, and catalog installations still use the descriptor's operation providers until they move.

### Service ownership

Customization services fall into three categories. A service belongs to the harness whose customizations it reads or changes, not to the UI that presents them.

| Category | Used by | Services |
|---|---|---|
| Shared | Management UI and every harness | `ICustomizationHarnessService`, `IAICustomizationWorkspaceService`, `IAICustomizationItemsModel`, `ICustomizationMarketplaceService`, `ICustomizationMarketplaceInstallService`, `ICustomizationMigrationService`, `ICustomizationInstallationConfigurationService`, `ICustomizationsTelemetryService`, the contracts in `common/customizationHarness/`, and harness-neutral helpers and types in `vs/workbench/contrib/chat/common/` |
| Local harness only | `LocalCustomizationHarness` | `IPromptsService`, `IChatExtensionCustomizationsService`, `IAgenticSkillsService`, `IAgentPluginService`, `IAgentPluginEnablementService`, `IPluginMarketplaceService`, `IPluginInstallService`, `IAgentPluginRepositoryService`, `IWorkspacePluginSettingsService`, `IPluginGitService`, `IMcpService`, `IMcpRegistry`, `IMcpWorkbenchService`, `IWorkbenchMcpManagementService`, `IMcpWorkspaceInstallTargetService` |
| Agent Host harnesses | `AgentHostCustomizationHarness`, for local and remote hosts | The owning connection's AHP management requests (`IAgentHostService`, `IAgentConnection`), `IAgentHostCustomizationService`, `IAgentHostActiveClientService`, `IAgentHostClientCustomizationsService`, `IAgentHostToolSetEnablementService`, `IAgentHostMcpAppToolsService` |

Copilot features that are not VS Code's own customizations, such as connectors, agent extensions, and the Copilot global MCP configuration, belong to the Copilot Agent Host harness.

Shared code and Agent Host harness code do not use Local-only services. When an Agent Host component needs data the client discovers itself, the code that registers the harness passes it in through a harness-neutral type in `vs/workbench/contrib/chat/common/`. The shared harness contracts depend on neither Local nor Agent Host modules.

Plugins that a harness's runtime installed, such as those of the Copilot runtime, belong to that harness. The Local plugin service also lists them, but they are never forwarded to another harness's sessions.

`local/code-no-restricted-path-imports` in `eslint.config.js` enforces these rules for `agentSessions/agentHost/`, `remoteAgentHost/`, and `common/customizationHarness/`. Its `ignores` list the files that still violate them; remove an entry when its file is fixed.

### Customization sources

`IMcpWorkspaceInstallTargetService` supplies supported workspace MCP install destinations to both the shared pickers and installation validation. The editor implementation offers project folders and the workspace configuration when present; the Sessions implementation offers only project folders, excluding its synthetic window-settings workspace. Configuration-format feature gates remain separate from destination eligibility.

Customization source-folder providers may assign an opaque workspace group identity to creation folders and discovered migration candidates. Migration uses that identity to keep each workspace customization in its originating root without inferring provenance from URI path similarity.

`AICustomizationSource` distinguishes local, user, extension, plugin, and built-in items. Source providers and workspace services apply their applicable discovery policy before view-model grouping. Filtering changes presentation only; it does not mutate the underlying customization.

`AICustomizationScope` is an internal presentation axis that answers who a customization applies to: `user`, `workspace`, or `application` (built into VS Code or the agent, shown as Built-in). Scope drives the primary grouping of every management section; storage source continues to drive what can be done with an item. Who supplied an item within its scope is a separate `origin`: a plugin, an extension, or an organization is shown as a nested row in that scope, and the agent's own items are tagged in Built-in. The shared normalizer derives scope from the source and identifies organization files from the default chat extension. Extensions and organization customizations belong to the user. Agent Host adapters derive scope from existing discovery-source metadata (`repository`, `user`, `plugin`, or `builtin`) and MCP configuration sources, retaining an internal scope override for read-only items whose grouping comes from a parent configuration. Built-in agents declare `source: 'builtin'` through `vscode.customizationDiscovery`; no separate scope field crosses the extension API or Agent Host boundary. Absent or unknown host provenance does not establish that an item is built in. Internal items may also carry an origin and a `syncedFromClient` delivery for items synced to a remote agent environment. Local discovery skips same-named duplicates and hides built-in skills that a user or workspace skill replaces. An agent host may list a client-synced built-in skill alongside a same-named user or workspace skill. The legacy `remote-host` and `remote-client` group keys are delivery markers, not display groups.

## Item pipeline

Customization sources adapt their data into the shared item contract. The management model aggregates those items, applies harness and storage filters, and projects list items for the active section.

```text
source providers
    -> customization item contract
    -> harness and storage filtering
    -> management model and section counts
    -> list/tree presentation
```

Section counts and rendered rows consume the same filtered model so hidden or disabled sources cannot appear in one surface but not the other.

Controls belonging to an unfocused chat use a disposable session-scoped items model over the same discovery and filtering pipeline. Reading their counts and section links must not retarget the window's active customization harness.

Prompt-based items use the prompts service adapter. MCP servers, tools, plugins, and external harness items use their owning providers directly when their data does not fit the prompt-file contract.

Host-published MCP items retain the runtime-reported configuration source through typed metadata and the shared item contract, independently of lifecycle state or the availability of a local configuration definition. `IAgentHostMcpServer.skillBundle` carries the raw skill-bundle identity and listed child count for effectively enabled MCP containers, allowing navigation from MCP rows to the same bundle in Skills without interpreting scoped server IDs.

Internal item actions may expose a checked state and an optional scope for an inline enablement toggle. The provider owns their state, availability, explanation, and mutation; the shared UI does not infer harness capabilities from action labels or plugin provenance.

The This Workspace scope badge is a keyboard-accessible button. It opens a menu containing the same Use Global Enablement action as the row menu; opening or dismissing it never changes scope. The badge explains that enablement is managed separately for the workspace in its hover, exposes its current scope and menu state accessibly, and restores focus after dismissal.

Scope changes show immediate inline progress and announce the operation while disabling enablement and scope controls. Pending presentation is keyed by the selected session and plugin, survives row rerenders, and ends only after the mutation and authoritative item refresh settle. The UI never optimistically changes activation or scope; failures clear progress, restore controls, and report the error.

The home page shows the original Overview until the default-off marketplace visibility flag and at least one marketplace source are enabled; it then shows unified Discover. With Marketplace visibility off, the legacy MCP and Plugin Available sections remain available. Switching surfaces disposes the previous surface and restores the current visible sections and harness context. Discover normalizes installed item-bearing sections from their existing owners and uses the platform `ICustomizationMarketplaceService` as its available catalog source. Catalog results are not installed customizations, do not contribute to customization counts, and do not imply compatibility with the active harness or permission to install. The UI and installation consumers depend on source-neutral contracts, not individual catalog backends. Marketplace-backed installation state and reversible install, repair, or uninstall operations remain owned by `ICustomizationMarketplaceInstallService`.

Marketplace composition supplies `ICustomizationMarketplaceProvider`s with unique provider IDs and user-visible source IDs. Multiple internal providers can belong to one contributed source; selecting that source queries all of its applicable providers while results and errors retain the contributed source ID. Per-source enablement and the query service remain independent for legacy management lists; only Discover presentation and Marketplace installation apply the separate visibility setting on top of enabled sources. The platform service contributes only existing platform registries such as MCP Gallery. The workbench composes configured Plugin marketplaces and Connectors, and an active harness may contribute the GitHub Feed through its SDK search provider. Only selected providers are instantiated and queried. Each provider owns transport, response validation, metadata normalization, and validation of any installation provenance. Resource identity includes the source ID, opaque identifier, and version, including for deduplication and pending installation state. Optional resource icons accept either one theme-independent URI or a `{ light, dark }` URI bundle; consumers resolve bundles against the active VS Code theme. GitHub Feed MCP resources may also carry bounded connector identifiers; Discover matches them against connector and connector-owned MCP server identifiers, promotes the matching Copilot connector as the primary result, and collapses its linked MCP entry behind an “alternative customization” disclosure by default. Among results made available by the enabled source settings, Discover orders Copilot Connector groups first, GitHub Feed MCP servers and plugins next, GitHub Feed skills after those, and resources from other marketplace sources last. Native result order remains stable within each tier.

Harnesses that provide `marketplaceManagementProvider` own their marketplace inventory and mutations. The management UI uses that provider exclusively and does not merge `chat.plugins.marketplaces`; each available provider marketplace is also projected as an independently selectable Discover source backed by the provider's browse operation. Harnesses without the capability retain the VS Code configuration-backed marketplace flow. Runtime-backed providers remain authoritative for managed-policy enforcement.

External `vscode://chat-plugin/add-marketplace?ref=owner/repo` and `vscode://chat-plugin/install?source=owner/repo&plugin=name` links target Copilot-native or VS Code-managed shared installation on the receiving machine, followed by source- and destination-aware consent. An optional `harness=copilot` or `harness=vscode` selects the owner and skips the target picker, but never bypasses consent; links without a harness ask the user to select the owner. Empty, repeated, and unsupported values are rejected. Sources may be URL-escaped Git URLs or base64-encoded references, including `#revision`; plugin names are plain query-parameter values. Copilot uses local management IPC and global SDK marketplace and plugin operations without creating or trusting a chat session or the open workspace. Unpinned Awesome Copilot plugin links resolve through the enabled GitHub Feed and its existing owner installation provider; other plugin links add the exact marketplace source, resolve the named plugin in that marketplace, and install its runtime-owned identity. VS Code uses its source installer and configuration-backed marketplace inventory, preserving marketplace trust and strict policy checks. Shared installation does not imply native Claude/Codex ownership or compatibility. Remote-workspace and web windows reject these links, failures never switch owners, and runtime policy enforcement remains authoritative for Copilot.

Harnesses may supply an `ICustomizationMarketplaceInstallProvider`. Its SDK or runtime inventory is authoritative for installation identity, ownership, recovery, and removal; the workbench does not create a second durable installation record. The install service removes legacy machine-profile installation records without reading or migrating them. It projects provider inventory through the same immutable snapshot used by Skills, MCP, Discover, and management actions, and keeps only a bounded, in-memory association between a provider installation and catalog presentation metadata seen in the current window. That association can enrich installed rows with icons and descriptions but cannot make a resource installed. The Agent Host provider likewise names a configured MCP server after its MCP registry entry when the server's configuration key is a registry server name; the name is presentation only, held in memory for the current registry, and inventory does not wait for it. Provider inventory remains usable when the catalog is offline or no longer returns an entry, with fallback type icons and retained SDK catalog metadata.

An Agent Host MCP server installation is confirmed through `ICustomizationInstallationConfigurationService` rather than in its own UI, whether or not it needs a connection choice, values, or secrets. The visible Customizations editor presents the request as a form page in place of its current page. The form shows what will be configured, so submitting it confirms the installation; cancelling it, leaving the page, or having no visible editor cancels the installation. Skill and plugin installations and all removals are still confirmed in a dialog. The provider remains the only caller of the runtime and sends the answers once.

A harness may contribute GitHub Feed search and optional saved-feed retrieval through `ICustomizationMarketplaceSearchProvider`; there is no direct REST transport for either operation. A harness without that provider, including Local, does not advertise or query the GitHub Feed even when its setting is enabled. Product-configured saved-feed IDs supply ordered, semantic sections for queryless Browse through session-bound SDK `catalog.getSavedFeed`, using its generated request and result types. The runtime owns retrieval, authentication, policy, resource validation, and candidate handles. Available entries retain feed order and SDK icons; unavailable and filtered entries are omitted. Discovery-only entries remain visible with installation disabled. The workbench uses each feed candidate's own installation selection, never associates it with a separate search result by name or URL. Skills, MCP servers, and plugins marked installable use the SDK's confirmed installation plans; plugin support is negotiated through `agent-plugin-confirmed-installation`, opts Copilot sessions in to `AGENT_FINDER_PLUGIN_INSTALL`, and remains subject to runtime managed settings and policy. If the saved feeds are unavailable, Browse keeps the source error and falls back to ordinary catalog grouping. Runtimes that cannot negotiate the required feed capability report unsupported.

Selecting the GitHub Feed with no query reuses its saved-feed sections. Queryless catalog requests, including type-filtered requests, return no results until search text is entered; non-empty queries use bound SDK catalog search. An authentication refusal becomes a neutral source status with an explicit Sign In action; successful sign-in retries the same query, while cancellation leaves it stopped. Persistent authentication, unsupported-runtime, or unavailable-session refusals become source errors rather than successful empty results. SDK search, feed retrieval, inventory, recovery, and installation always bind to a hidden policy session, whether or not a Copilot chat is open. The runtime admits these requests only when the policy session's GitHub credential was verified through `gitHubAuth.setCredentials`; a credential supplied at chat creation is never verified, so a visible chat's session would be refused with `policy-context-unavailable`. Agent Host lazily creates the hidden session with no tools, instructions, memory, session store, or enabled MCP servers and verifies its credential. That session is never published in session discovery, is reused while current, and is deleted on client restart, authentication change, or after ten minutes idle. SDK search projects only candidates the runtime marks installable and whose source VS Code can pass to the owning install operation; it omits discovery-only Skills and policy-blocked or embedded-source candidates. Native pagination remains retained so the workbench can backfill later actionable pages. SDK candidate handles and pagination tokens remain inside Agent Host behind bounded, expiring workbench selection and cursor IDs; installing an SDK search or feed result consumes the exact retained candidate instead of repeating a text search. Harness changes or replacement of the hidden policy session invalidate marketplace continuations and in-flight feed retrievals. SDK catalog and receipt rows use a validated GitHub publisher avatar when available. MCP rows without one join their trusted GitHub MCP Registry card URL to the same curated owner-avatar snapshot used by GitHub App; unknown or non-GitHub identities retain the type-icon fallback. Icons remain presentation data and never establish ownership.

Marketplace page size bounds the combined result list, not each source's contribution. Search sources return a descending sequence of optional 0–100 relevance scores across their native pages; a score is an adapter-assigned ranking signal, not a trust or quality rating. The service merges those sequences by score, treating absent scores as zero. Adapter-assigned entry priority breaks equal relevance scores and orders queryless browsing into tiers: custom entries precede defaults, and entries at the same tier interleave round-robin. Neither priority nor relevance is displayed as a quality or trust rating. The service preserves each source's native order and browse rotation across page boundaries. It queries sources concurrently, backfills short pages, preserves stable native fetch sizes, and buffers undisplayed entries without re-querying exhausted sources. Queryless Browse can render ranked snapshots as individual sources settle and can immediately reuse a bounded, window-lifetime in-memory source snapshot while every source revalidates; query changes and continuations never use those stale snapshots, and source identity, configuration, policy-session, or authentication changes invalidate them. During an initial queryless load, the first non-empty curated or fallback presentation remains selected until the request settles, and later snapshots update existing resources in place while appending newly visible resources so independently settling sources do not replace or reorder content already being scanned.

Native fetch failures suspend only the affected sources. Pages retain validated results, report per-source errors, and leave the combined total unknown; those errors persist through healthy-source pagination and IPC. A native page can report a terminal failure after a valid prefix, or a non-terminal warning when one underlying marketplace failed but its other pages remain available. Consumers show source-specific warnings and retry actions, including when every source fails, rather than presenting failures as successful empty results. A workbench source can provide a user-initiated recovery action, such as authorization, before restarting the query; recovery callbacks are renderer-owned and never cross catalog IPC. Sources can classify recovery as sign-in-required rather than a transport failure; consumers preserve that distinction in source status and empty states. Caller/source cancellation and invalid query, page, or continuation contracts still reject the request.

Marketplace continuations are opaque, short-lived references scoped to the issuing service, query, type, page size, and selected sources. Buffered entries, suspended-source errors, and native cursors remain in a bounded service-owned cache rather than travelling through caller-controlled continuations as installation provenance. Partial failures and cancellation do not consume the prior continuation's buffered state or browse rotation. Source retry restarts the combined query, replacing rather than appending recovered results so ranking stays valid. Expired or evicted continuations require starting a new search.

Context-bound sources can supply an in-process `cacheToken` whose lifetime is independent of request cancellation. The aggregator validates it before using buffered entries and after native fetches; invalidating a source's context requires a new query even when the next page would not otherwise fetch that source. Validity tokens never cross marketplace IPC.

The GitHub Feed's `chat.customizations.marketplace.sources.publicFeed.enabled` setting defaults on, but the feed is usable only while Marketplace visibility is enabled and the active harness supplies SDK search. A disabled feed is not initialized or queried; changing the setting, harness, or active session cancels its pending queries and installations. Sources with legacy management surfaces remain independently available. Removing the REST compatibility path avoids duplicate catalog requests, candidate validation, and installation planning in VS Code, at the cost that Local and SDK versions without catalog search have no GitHub Feed.

The existing MCP Gallery feed participates whenever Marketplace is visible; it has no separate marketplace feature flag. Its renderer-local adapter reads the configured MCP registry, maps display metadata without executable configuration, and carries the registry's opaque cursor without assigning a relevance or quality score. A custom source is advertised only when its configured URL differs from the product registry. When the product does not declare a default gallery, the default provider reuses the active manifest that powers the legacy MCP feed. Its installation descriptor preserves the validated registry URL and server-card URL. For a harness with an install provider, installation uses the provider so its runtime fetches the card and evaluates installation policy; other harnesses retain VS Code MCP management. Until [authenticated direct-card planning](https://github.com/github/copilot-agent-runtime/issues/26495) is available, a losslessly representable remote or local-package card is provisionally applied through `mcp.config.add` after the existing review, appears in provider inventory as configuration-owned, and is removed through `mcp.config.remove`; richer cards fail closed. For local packages, the Agent Host reuses the Gallery schema adapters and manifest parser only after matching the fetched card against the SDK plan's canonical content digest. Required inputs, secrets, parser notices, and configuration-field mismatches refuse installation; the review includes the resolved command, arguments, and environment. Candidate-backed installs continue to use receipt-owned confirmed installation and uninstall. Registry changes cancel and reset discovery. When Marketplace is visible, MCP management keeps installed-server controls but routes gallery discovery to Discover; otherwise its original Available section and gallery search remain.

Manual Copilot Global additions provisionally route through the active harness descriptor's MCP configuration provider. The Copilot harness delegates to the provider's raw `mcp.config.add` API instead of having VS Code write `~/.copilot/mcp-config.json` directly. This path preserves the existing validation and destination UX but remains configuration-owned: it does not produce an installation receipt or use confirmed-installation policy admission. Harnesses and remote Agent Hosts that do not expose the optional provider retain the direct-file behavior for compatibility. Replace this provisional path when [authenticated direct-card planning](https://github.com/github/copilot-agent-runtime/issues/26495) can bind a caller-provided card to the selected policy session.

Uninstalling a Copilot-configured MCP server uses the owning harness's exact installation ID and goes through Agent Host to the SDK, even when the server has no receipt. A local row can represent a provider installation only when its matched host server points to the same configuration URI; a name match alone leaves a separate provider row. Agent Host watches the Copilot MCP configuration file for out-of-band edits.

Configured Plugin marketplaces are also an existing feature with no additional marketplace flag. The Plugin source composes custom and default native providers behind one logical source ID, matching MCP Gallery composition. `IPluginMarketplaceService` owns effective references, policy filtering, opaque pagination, and partial native-marketplace errors; thin adapters select custom or default references and map display metadata. Plugin providers remain in the renderer and are independent of the SDK GitHub Feed. Custom Plugin entries precede defaults at equal relevance. Configured Plugin marketplaces filter unsupported formats before paging so totals count only supported plugins.

The default-on preview setting `chat.customizations.marketplace.enabled` controls marketplace visibility and remains experiment-controlled. When it is off, Overview and the legacy Plugin Available marketplace (default, custom, and workspace marketplaces) remain visible; Discover performs no catalog or installation work. When it is on, configured Plugin marketplaces move from Plugin Available to Discover even if the GitHub Feed is off. Changing Marketplace visibility or the independently enabled GitHub Feed cancels and resets discovery. Source availability also gates installation and repair of its resources; disabling a source cancels its pending work without deleting provider inventory or owner state and without cancelling another source's installs. Marketplace visibility does not bypass AI-disable, MCP installation policy, or plugin trust and managed-marketplace restrictions, and disabling it does not remove previously installed resources.

The independent default-on preview setting `chat.customizations.copilotConnectors.enabled` adds an authenticated Copilot connectors source and remains experiment-controlled. The existing editor preview-feature policy forces both settings off, overriding explicit opt-ins; its removal restores the configured preferences. The effective connector setting also gates connector authentication and is mirrored to Agent Host, so the same policy disables runtime connector access. The workbench composes connectors with the SDK GitHub Feed and MCP Gallery while connector account selection and catalog state remain in the renderer. The shared GitHub engine owns bounded catalog, connect, and disconnect requests to the product-defined endpoint, executing through account-grant leases over shared-process IPC on desktop and local providers on web. Credentials stay broker-owned rather than being supplied as request arguments. Neither connector credentials nor recovery actions cross the other catalog channels.

The connector experiment never changes the scopes requested by normal default-account sign-in. Existing sessions are checked silently; browsing and read-only connection checks cannot prompt for consent. An ordinary GitHub OAuth session may browse the eligible `/plugins` catalog and display its returned connection status and public metadata without Connector scope. Visible connection state is distinct from permission to manage connections or enable runtime MCP access. An HTTP 403 on a narrow-scope catalog request is reported as a catalog/access limitation and never converted into permission to request the Connector scope. GitHub Feed sign-in recovery uses this same default account and prefers an already-authorized Connector-scoped session for it, rather than selecting another signed-in GitHub account. When both sources need only the default account, Discover coalesces their recovery into one Sign In invitation and one query restart. The additional Connector permission is requested only from an explicit Connect, Reconnect, or Disconnect action. Authorization preserves the active account, reuses already-authorized sessions, uses the authentication provider's normal consent flow rather than storing or manufacturing credentials, and is unavailable for GitHub Enterprise. Lacking the optional Connector permission must not prevent ordinary Copilot authentication or catalog browsing. Connectors validate catalog metadata and HTTPS MCP endpoints and route installation through the connector consent flow. The MCP page includes only connected connector MCP servers in its Installed tree and routes their rows to connector-managed details and lifecycle controls; available connectors remain in Discover. Before a Copilot agent session becomes available, Agent Host enables the Copilot runtime's Connector and managed-MCP feature flags, resolves the runtime's opaque account selection for the session credential, and invokes the runtime Connector reconciliation API. After an authoritative scoped catalog refresh establishes or changes connected membership, the local Agent Host marks every live Copilot backing stale behind its active turn. The next turn transparently resumes the same chat and history through the normal launch path, which reconciles the runtime-owned Connector projection before sending; a session initializing across the change is marked stale before registration, and unscoped catalog results never change live tool availability. The runtime owns connector service requests, catalog validation, collision-safe managed MCP projection, credential refresh, and endpoint-bound credential delivery; Agent Host does not fetch or parse connector MCP definitions itself.

Connector search ranks the cached catalog locally using VS Code fuzzy matching, without additional search API or model requests. Its field-weighted relevance is heuristic, not calibrated to SDK catalog relevance despite sharing the 0–100 interval. Queryless connector browsing remains unscored and retains native catalog order. Connector continuations pin a bounded source-owned snapshot, so ordinary catalog refreshes affect new searches rather than reorder existing pages. The catalog service supplies snapshots bound to its source/default-account/authentication-session lifetime and invalidates them when that context changes. It retains one grant-scoped GitHub client for conditional catalog revalidation, releasing it when that context changes, the source is disabled, or the service is disposed. Mutations never use retained response bodies, and overlapping catalog refreshes remain separate requests.

The shared workbench `ICustomizationMarketplaceInstallService` routes explicit install actions using the source-validated installation descriptor, never by interpreting an identifier or pagination token. When the active harness supplies an install provider, provider inventory and mutations take precedence. Copilot SDK Skills and MCP servers use receipt-owned list, plan, confirmation, apply, recovery, and uninstall operations; SDK plugins use their canonical plugin install identity. The workbench presents the exact SDK review before allowing apply, and the Agent Host accepts confirmation only for the still-pending operation and matching review. A provider restart or expired plan requires a fresh review.

Harnesses without an install provider can install only resources from existing owning services: configured Plugin marketplaces, MCP Gallery, and Connectors. Skill, direct MCP, direct plugin, and other SDK catalog installation kinds require the harness provider and never fall back to a VS Code-owned installer. Copilot provider-owned MCP installation currently supports only the SDK's user scope; workspace `.mcp.json` ownership requires a future SDK workspace scope and must not fall back to VS Code-side policy or installation. Local associations are window-local and derived from exact configured-plugin identity, MCP registry identity, or connector account state; they are not restored as independent installation truth. Connector connection state remains remotely authoritative, and configured Plugin or MCP Gallery discovery can reconstruct exact associations after restart. Catalog presentation metadata is best effort: installed resources always retain fallback type icons, while custom icons appear after the matching catalog entry has been observed in the current window.

Contributed management sections can declare `enablementSettings` to gate visibility and instantiation on any listed setting being enabled, implement `setVisible` to scope work to the selected section in a visible editor, and provide `getAccessibilityContent` when their visual inventory needs the shared Accessible View. Without an enablement property the section is ungated; an empty list never enables it. Any built-in or contributed section can register a badge with `registerBadge`, independently of its widget, to describe why it needs attention. Entry points read a section's badge only while the active harness shows the section, as reading it may log an experiment trigger. The navigation entry and sidebar link of the section show its badge, and the Customizations button shows a single dot with the description of the first visible section that has one, after pending migrations. Cross-section navigation uses the management editor command rather than a registry-owned callback. Disabling the last setting disposes its widget and returns to the active home surface. Sections that perform remote discovery must cancel discovery requests when hidden or disposed and must not start discovery while AI features are disabled. Confirmed installs belong to their services rather than the section widget; skill imports revalidate their initiating context and source-enablement lifetime before and after the final move, removing their new target if cancellation occurs during it.

## Active-session context

In the Agents Window, the customization harness and project root track the chat of the focused session host (`IFocusedSessionHostService`). Opening the editor synchronizes it with that chat, and focusing another chat or window can update the editor's harness and project context. A transient project-root override takes precedence while it is set.

The management-editor command may select a section, target a session type, reveal a URI-addressable customization, and open migration mode for a targeted migration category. Operations that migrate files bind destination resolution and confirmation to their initiating session and stop if the active session changes.

Provider-backed items retain provider identity through the shared contract. Shared widgets must not import or branch on provider implementations.

A provider may also report section notices: problems with a section as a whole, such as hook files the runtime could not load. The list shows them above its search box rather than as items, and they are not part of the extension API.

Host-reported MCP provenance distinguishes user, workspace, plugin, built-in, managed-catalog, and signed-in-account sources. Account-contributed servers retain that source through protocol metadata and display a signed-in-account explanation when the runtime does not expose an editable definition. Tool telemetry reports only the bounded source kind, never the account identity.

Canvas management uses the optional `vscode.copilotExtensions` Agent Host capability because declaring-extension discovery and enablement are runtime-owned rather than prompt-file customizations. With no chat target, inventory reports persisted user and plugin extensions plus the provider's effective loading mode. With an exact live chat, inventory reports effective user, project, and plugin extensions with lifecycle status. User and plugin decisions persist through the host-scoped API and reconcile the exact live chat; project extensions are read-only in the first version. The capability is an implementation detail of the Canvases section rather than a separate management destination. It remains optional, and absent hosts can still list and open Canvases without enablement controls.

Canvas transport and presentation remain owned by the shared `ICanvasContextService` and `ICanvasService`. `CanvasDefinitionStore` owns definition refresh, stale-result rejection, and last-good-result retention for menus and management; the management surface composes one store per visible native Canvas context and includes input-requiring definitions for provider routing. Canvas owners remain opaque backend identities; the context service resolves the owning frontend session only for consumers such as extension enablement and customization navigation. Definitions open only while the shared Canvas service is enabled, and the management section is available only on platforms that register that native service. Each definition carries an explicit extension source. The Canvases section initializes while hidden so its Canvas count is available before first navigation, groups every supported extension under Workspace, User, or Other scope sections, with plugin-supplied extensions under User after the user's own, and presents any reported Canvas definitions as children. Session-scoped extensions and their Canvases are outside the first-version scope. Extensions with no definitions remain visible with an explicit empty state. Enablement belongs only to the extension parent; Canvas children are openable capabilities and never carry independent switches. Last-known authoritative children are persisted by scoped extension identity and labeled as last known so a disabled extension remains understandable and can be enabled after the Customizations editor or window is recreated.

## External customization providers

Extensions may contribute customization items through the proposed `chatSessionCustomizationProvider` API. Its internal contract is `ICustomizationItemProvider` and `ICustomizationItem`.

Changes to that item shape must remain aligned across:

1. the proposed extension API;
2. extension-host protocol DTOs;
3. extension-host mapping;
4. main-thread mapping;
5. the internal customization item.

New fields should be optional unless the proposal explicitly introduces a breaking version.

## Feature gating

Customization surfaces are hidden when AI features are disabled. Contributions use `ChatContextKeys.enabled` for declarative visibility and the applicable entitlement state for programmatic hiding.

Optional sections and migrations remain behind their owning configuration or capability. A disabled feature must not perform background discovery solely to populate hidden UI.

## Protocol handler

A customizations page can be opened through `vscode://chat-customizations/open?page=<page>&search=<query>`. Supported page values are `discover`, `agents`, `skills`, `instructions`, `hooks`, `mcp-servers`, `plugins`, `tools`, and `migrations`. The optional `search` parameter populates the search field on pages that expose one.

Examples for VS Code Insiders:

- `vscode-insiders://chat-customizations/open?page=plugins&search=github`
- `vscode-insiders://chat-customizations/open?page=mcp-servers&search=filesystem`
- `vscode-insiders://chat-customizations/open?page=discover&search=azure`
- `vscode-insiders://chat-customizations/open?page=migrations`

Discover requires `chat.customizations.marketplace.enabled` to be enabled.

## Testing

Use focused unit tests for filtering, grouping, counts, and service contracts. Use component fixtures for layout, section presentation, narrow viewports, and theme coverage. Cross-window descriptor changes must validate both the editor workbench and Agents Window registrations.

The executable customization test plan lives in [test/ai-customizations.test.md](test/ai-customizations.test.md).

## Change policy

Update this specification only when ownership, a shared service/interface, the item pipeline, or harness semantics change. Do not append UI walkthroughs, migration algorithms, race analyses, file inventories, or regression narratives. Keep those in tests, short code comments, issues, and pull requests.

The external Copilot runtime discovery snapshot is maintained separately in [copilot-customizations-spec.md](copilot-customizations-spec.md).
