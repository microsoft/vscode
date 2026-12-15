# Sessions architecture

> **Specification change gate:** Do not update this document for bug fixes, implementation details, telemetry, or UI behavior. Update it only when the shared service ownership, domain contract, or lifecycle intentionally changes.

## Scope

The Sessions subsystem provides the provider-neutral model used by the Agents Window. Providers adapt backend-specific sessions and chats into shared domain objects. Sessions services aggregate those providers and own model and presentation orchestration.

This specification covers stable service ownership, domain contracts, and lifecycles. Layout, list presentation, and provider implementations have separate owning specifications in [README.md](README.md).

## Architecture

```text
Sessions UI and contributions
        |
        v
ISessionsService -------------------- visible and active state
        |
        v
ISessionsManagementService ---------- model orchestration
        |
        v
ISessionsProvidersService ----------- provider registry
        |
        +--> ISessionsProvider (Copilot Chat)
        +--> ISessionsProvider (Agent Host)
        +--> ISessionsProvider (Remote Agent Host)
```

The implementation follows [LAYERS.md](LAYERS.md). Shared Sessions code remains provider-neutral: provider implementations may consume shared contracts, but shared services and contributions must not depend on provider internals.

## Service ownership

### `ISessionsProvidersService`

The registry:

- registers and unregisters providers;
- exposes providers in stable order;
- resolves providers by identifier;
- announces registration changes.

Logical providers own creation choices. A provider can also own internal, connection-bound session backends, which use the same operation contract without contributing creation targets. Default enumeration returns only logical providers; existing-session consumers explicitly include backends. Lookup preserves existing sessions' backend routing identifiers. Backends are available only while their logical owner is registered, regardless of discovery order, and registration notifications include their availability changes.

An existing-session provider may supply a creation target for New Session gestures when its execution workspace or backend is not reusable. The target is inherited only while its logical provider still advertises creation for that workspace.

It does not aggregate sessions, choose a provider for an operation, or own UI state.

### `ISessionsManagementService`

The model-orchestration service:

- aggregates sessions and session types;
- resolves workspaces and selects providers for new sessions;
- owns pending workspace-session, quick-chat, and automation drafts;
- routes model and lifecycle operations to the owning provider;
- exposes provider-neutral lookup and recency APIs;
- emits lifecycle notifications for operations initiated through the service.

It does not own active or visible session state, focus, or layout.

Bulk archiving cancels each session's active requests before submitting it to its provider. It returns one settled outcome per input session, after every operation has finished, and emits archive lifecycle notifications only for successful outcomes. Providers may implement the optional bulk archive contract to coalesce catalog-change notifications; providers without it receive individual archive calls. A failed session does not prevent independent sessions from being archived, and callers retain successful outcomes for Undo while reporting failures.

A provider may show a session as archived before its host confirms the archive. It then reports `ISession.archivePending` until the archive settles, ignores earlier host state while it is pending, and restores the session if the host rejects it. Consumers that discard an archived session's state, such as group membership, comparison groups, pins, canvases and terminals, wait for a confirmed archive through `isSessionArchiveConfirmed`.

Worktree cleanup is a shared workbench editor available in both windows. It uses `getSessions({ includeHidden: true })` to include known sessions outside a provider's listing scope, preserving their ownership and shared-checkout protections without broadening the sidebar. Pinning remains profile-local UI state, but cleanup reads persisted pins across profiles, including the Agents profile when that window is closed, and checks them again after confirmation before submitting a batch. Unreadable pin state blocks cleanup rather than treating those sessions as unpinned. In editor windows, the cleanup editor holds the session providers independently of chat or sidebar visibility while it is open or submitting a cleanup batch. Closing it releases the hold only after submission finishes; accepted host cleanup requests continue independently.

Archived inventory discovery is an optional `IChatSessionsService` capability, registered independently of per-environment controllers so it remains reachable before any archived session is known. Management exposes its observable state and disposable demand to Sessions surfaces. Providers without the capability keep their existing discovery behavior; opening a known session does not depend on archive-list demand.

### `ISessionsService`

The view service:

- owns the main window's grid: its visible-session arrangement and its active pane, which it shows through its grid host (see [Session hosts](#session-hosts));
- opens sessions and chats;
- presents new-session and peer-chat composers;
- owns Back/Forward navigation across session chats, the new-session composer, custom views, and native window canvases, along with focus and visible-session restoration.

It delegates model lifecycle operations to `ISessionsManagementService`.

Navigation and the recent-sessions picker share MRU ordering. Singleton composer, custom-view, and window-canvas entries participate only in the current window's navigation, not persisted session recency or the picker. Back/Forward moves through that order without promoting entries and skips unavailable destinations.

Explicit opens carry navigation intent even when the destination is already visible. Async session/chat opens commit only their final destination and honor cancellation; intermediate selections and history traversal do not promote entries. Custom-view opening state distinguishes explicit opens, history traversal, and restoration while the rendered descriptor remains a derived projection.

`IWindowCanvasService` distinguishes foreground navigation requests from committed canvas destinations and background editor restoration. Session navigation leaves the canvas destination without closing its editor or discarding its window-owned content; Back reveals that same content through the canvas service. Canvas and session opens supersede pending foreground navigation in either direction. The canvas editor may remain visible beside a session, so editor visibility alone does not determine the navigation destination.

Visible-session slots have stable identities independent of list position. The view service coordinates membership, activation, directional placement, cancellation, and persisted leaf bindings; the Sessions Part owns rendering and split geometry. Explicit batch opening resolves and prepares its sessions before committing a visibility change. Geometry and layout operations remain independent of providers and comparison membership. See [LAYOUT.md](LAYOUT.md#sessions-part) for the grid and restoration contract.

### Session hosts

A session host (`ISessionHost`) is a surface that shows a chat: the main window, a chat window, a pane of either (a slot of the grid, or a chat editor), a composer outside a pane, or the automation dialog. The host's chat is its source of truth, and its session is the provider's `ISession` of that chat, or the draft of a new-session composer. A host has no notion of an active chat beyond the one it shows.

- **Ownership.** Window and pane hosts own the session and chat they show. Composers and the automation dialog only draft in them, so lookups skip them. Hosts nest: a pane's parent is its window host, whose window the pane shares.
- **Injection.** UI injects `ISessionHost` and gets the innermost host it is created in: a session view, chat editor, composer, or dialog provides its own host to its scoped instantiation service. Hosts bind their session's context keys on their own context key service, so a `when` clause sees the keys of the host that contains the focused element.
- **Scopes.** The root has no `ISessionHost`; injecting it there throws. The main window's parts are created in a child scope that provides the grid host (`createMainWindowInstantiationService`); each part owns that child. A scope with a host and a context of its own is created with `createSessionHostServices`, which binds `InSessionHostScopeContext` on that context, or binds it with `bindSessionHostScopeContext` where the scope's services are collected elsewhere, as a chat window's. Items that act on the host in workbench-wide menus, such as the chat input's, add that key to their `when`, so they don't show in chat inputs outside host scopes, such as Quick Chat's.
- **A host's session.** A host's session is the provider's session object itself: every host that shows a session shows the same object. What differs per pane is the pane's own state, which the grid owns (`ISessionGridPane`): the chat it shows, its tab strip, and whether it is pinned. A slot of the grid and a detached pane that show chats of one session show the same session object; code tells them apart by pane (`getPaneOfHost`), not by session. The grid keeps that state per incarnation of the session a pane shows: a replacement of the session, such as a draft graduating, keeps the pane and its id, and seeds its tabs from the session's persisted state.
- **Lookups.** `ISessionHostService` finds hosts by id, window, editor group, chat, or session, returning the innermost match, and tells whether any host shows a session or chat. It has no selection. Which pane of the grid is the active one, and which panes are detached, only the grid knows: `ISessionsService.getPaneOfHost` gives the pane a host stands for (the active pane for the grid host, a view's pane for the host of a view of the grid, none for other hosts), and `isActivePane` and `isDetachedPane` answer for a host. `getHostOfSession` uses them to pick, of the panes of a window that show a session, the active one, else the one that is not detached.
- **Focused host.** `IFocusedSessionHostService` is the window host that last gained focus; it stays while the app is in the background. Only window-independent consumers, such as voice, use it; UI uses the host it is in.
- **Command targets.** `resolveSessionCommandTarget` resolves what a command acts on: a host its toolbar or menu passes (`createHostMenuOptions`), an editor or window context, a chat, or a session. Without arguments, it resolves the focused host. Arguments that name something that is not found resolve to `undefined`, and the command does nothing; it never falls back to the focused host. Commands of the main window's grid act on the grid's active pane (`ISessionsPartService.getActiveSessionView()`), and neither run nor match their keybindings while a chat window is the focused host.
- **Chat-host openers.** A surface outside the grid that shows chats, such as a chat window, registers an `IChatHostOpener`. Opening, revealing, opening beside, closing, and activating a chat it shows go through its opener; the grid is not touched. A new chat opened with a reference chat that such a surface shows, such as a side chat, `/btw` or a chat fork, opens beside that chat through the same opener, whatever its origin, unless the opener does not open it there (`opensBeside`): it then opens as if no surface showed the reference chat. An opener may also claim chats it does not show yet, as the surface such chats show in (`claimsChat`, resolved with `IChatHostOpenerService.getOpenerFor`): opening a claimed chat reveals it there instead of in the grid.
- **Side chats in the side pane.** While `ISideChatPlacementService.inSidePane` (the `sessions.experimental.sideChatsInSidePane` setting, in the desktop layout), the main window's side pane shows side chats as editor tabs, and claims them through its opener. The grid holds the side chats of the sessions it shows out of its chat tabs with `hideChatFromGrid`, whether the side pane shows them or not, and never restores one as a session slot's chat; it shows the nearest chat the side chat came from instead (`showAncestorInstead`). Side chats in detached panes of their own stay there. Only side chats open beside a side chat the side pane shows; other chats started from one, such as forks, open in the grid. Each owner of the side pane's editor working set has its own side chats, which close and reopen as the working set of their owner does, and open as their chats load after a reload. A side chat of a chat that a chat window shows opens beside it there.
- **New sessions in chat windows.** A chat window can show a new-session composer as a chat editor, which holds its drafts in a draft slot of its own (`INewSessionDraftHost`). New Session in a chat window (its command, its key while the chat window has focus, and the Sessions picker of the window) opens one as a tab of the window's active chat, or beside it, and shows the active one instead while that is unsent. It starts from the active chat's session: its workspace (including a Dev Container environment), agent, model and mode, and its custom group in the sessions list; the user can change them before sending. Until its session is sent, it stays in its window (moving it to the main window or another window is refused with the reason) and does not take the main window's global composer actions, such as tours or the workspace selection, nor Voice Mode, which keeps addressing the main window's composer. A foreground send turns the tab into the session's main chat in place, held out of the grid like the window's other chats. A background send keeps the tab a composer, reseeded with the same target: the session it starts shows only in the sessions list, and the composer's Open Session link opens it beside the composer. A failed background send gives its prompt back to the composer, or offers it in a notification. An unsent composer restores with its window after a reload, with its input.
- **Grid exclusion.** A chat that a chat window shows is held out of the grid with `ISessionsService.hideChatFromGrid`, while that window shows it. The session leaves the grid when that was the only chat it showed there.
- **Grid host.** `ISessionsService.gridHost` is the main window's host, which shows the grid's active pane. It is the one instance that `ISessionHostService` registers for the main window. The grid's own selection is internal to `ISessionsService`; others read the hosts.

### Browser networks

`SessionBrowserNetworkContribution` registers the browser network resolver before editors are restored. A new browser tab captures its network synchronously: the agent host of its owning chat's session (agent tabs), the active session, or the composer's draft (user tabs). It also captures a storage affinity from the host and the session's folder roots, which selects a partition of the Agents window's workspace storage, so a folder's worktrees share persistent storage; workspace-less sessions have per-tab in-memory storage. Sessions on the local (ambient) agent host and sessions not backed by an agent host use the local network. Local dev container and WSL hosts are proxied, so the browser always shares the agent host's network. Drafts resolve through their provider's host until the host knows the session.

A tab's network is fixed for its lifetime. Tabs opened from the composer follow the draft they were opened for: when that draft is replaced with another host or folders, or starts on a different host, the tab is recreated on the new network at the same URL, keeping its storage scope. Tabs of other drafts, such as one still starting in the background, and tabs hidden with a session that is not shown are unaffected. Switching the active session or activating an existing tab never retargets it.

## Domain model

Provider-neutral interfaces live in `vs/workbench/services/sessions/common/session.ts`.

### Identity

An `ISession` has a provider-owned resource URI, provider identifier, session type, and globally unique session identifier. An `IChat` has its own provider-owned resource URI. Consumers compare resource identity and do not parse provider URI formats.

Catalog identity is independent of execution identity. A provider can publish a stable session facade before it knows the backend session or host. Its optional `getSessionProvider` returns an already acquired execution provider for session-scoped operations; lookup must not acquire one. Consumers pass the session identifier to `ISessionsProvidersService.getProvider` when resolving session-scoped behavior.

Providers may declare `previousIdentities` for a facade whose public identity changed. Management accepts those resources during lookup and the list-model and group services migrate their own persisted state idempotently; later user placement choices take precedence.

Providers also supply independent harness and environment identifiers, plus observable creating-application metadata. These are presentation identities, not routing identities. Application metadata can arrive after discovery, but adopting or opening a session does not change its creating application. Agent hosts persist the initiating client's identity, including the Editor/Agents Window distinction; providers may combine those clients into one application filter.

### Observable state

`ISession` and `IChat` are stable facades. Mutable state is exposed through `IObservable`, including status, title, workspace, chats, model, changes, archive state, and capabilities.

Providers that expose a terminal sandbox toggle can publish its checked state for an individual chat. Composers observe the owning provider for their scoped session and chat; they do not infer sandboxing from workbench settings.

Consumers derive state from those observables. Provider events announce catalog membership changes; they are not a parallel state store.

Drafts may expose `preparationProgress` with a startup phase, an action to open the existing log, and cancellation. This is transient provider-owned state, not chat history. Management retains the submitted input for the lifetime of the in-flight first request. The preparation view uses that snapshot in a view-owned chat model to render the request and progress with the normal transcript renderer, without registering, persisting, or sending that model. The chat composer remains visible with editing disabled and Stop available; the original new-session composer is retained so failed or canceled preparation preserves the submitted prompt and attachments. Leaving the draft does not cancel its preparation: a pane that shows another draft meanwhile gets a composer of its own, and once the retained composer is gone, a request that does not start gives its prompt to the composer that shows, when that is empty, or else offers to restore or copy it.

Sessions backed by a remote agent host may expose `remoteConnectionStatus`, derived from their backing provider; it is absent when the session has no remote host. Its session-facing disconnected variant may include a machine-readable failure reason.

Providers may expose `webUrl`, a web page where the session can be followed and steered from another device, such as a cloud task's GitHub task page, which GitHub Mobile opens in the app. It is absent when the session has none. Session menus offer continuing a session on the web and in GitHub Mobile only for sessions that have one.

Providers may expose immutable creation provenance when a session was created by
another session. `createdBySession` identifies the creating session and may also
identify its chat and turn. The reference is observable so list presentation can
keep related sessions together when creation metadata arrives after discovery.
Creation paths that know the reference include it in the initial session
publication.

### Sessions and chats

A session groups one or more chats and exposes a main chat. Providers advertise multi-chat, fork, side-chat, and other operations through observable capabilities. Shared code gates affordances on those capabilities rather than provider identifiers.

Chat origin and interactivity describe whether a chat is user-created, tool-created, interactive, read-only, or hidden. Presentation code uses those contracts instead of inferring behavior from resource shape.

Draft-only interactivity allows local composition without permitting sends or transcript mutations. Providers may use it for recoverable offline sessions. User composition can request a connection through the owning chat group's connection controller; restored drafts and focus changes do not request a connection.

`ISessionsManagementService.sendRequestInBackground` sends to an explicit existing session/chat through its provider without navigating or discarding an unrelated new-session draft. Unlike the composer's fire-and-forget background option, it waits for provider acceptance and propagates errors so callers can acknowledge submission accurately.

When an unread chat in a multi-chat session becomes active, the view service asks the owning provider to mark that exact chat read. Activating the main chat does not directly mark the stored session aggregate read. The aggregate may remain unread after every chat becomes read, but it must be unread whenever any normal user-visible chat is unread. Tool-created subagent chats retain exact per-chat read state but do not participate in this aggregate. The main row always presents the main chat's exact read state, whether the chat hierarchy is expanded or collapsed; peer read state appears only on the corresponding peer row. Mark as Read and Mark as Unread on a session row target the main chat represented by that row; providers without independent chat read state may implement that operation through their session state.

Bulk chat read actions route all targeted chats in a session through one provider operation when available. Providers may publish the local read-state changes atomically while persisting each chat through their native transport.

### Workspaces and quick chats

`ISession.workspace` describes the complete workspace in which a session operates. `IChat.workspace` describes the effective workspace available to that chat and may be a subset of the session workspace; in a quick chat, a chat that has a folder of its own has a workspace of that folder although the session has none. Internal scratch folders are never part of either. Each folder of a chat's workspace reports that folder's own repository and pull request information, so chats sharing a folder share its pull requests. Each folder also has its own Agent Merge settings: Agent Merge actions and indicators for the focused conversation follow the folder the chat of the focused host works in, while session-wide surfaces such as the sessions list use the session folder (the main chat's). In a session of several folders or repositories, each repository has its own Branch and Uncommitted changesets (`ISession.getRepositoryChangeset`) with its own Git state, base branch, Commit, pull request operations and Agent Merge; Changes that show one repository take their operations and Agent Merge from it. Its other changesets, such as Session and Last Turn, are its chats', filtered to that repository's files, without the operations that act on every repository. A folder that is a VS Code-created worktree (`<repo>.worktrees/<name>`) reports its repository as the folder's project, so a chat working in such a worktree shows that project. Filesystem-facing UI and actions for the focused conversation use the workspace of the chat their host shows (`ISessionHost.chat`); session lifecycle, creation, and list presentation continue to use the aggregate session workspace. In the compact sessions list, a chat row shows the folder its chat works in, on hover or focus, when the session spans more than one project, or is a quick chat, and the chat works in exactly one folder. A quick chat is workspace-less by product intent and is identified through `ISession.isQuickChat`. An absent workspace alone does not prove that a session is a quick chat because workspace state may still be hydrating.

A session workspace can have several folders. The first is the default (main) folder: the session runs in it, or in its worktree, and the other folders are attached as they are. A session created for folders alone has no workspace reference. A session created in a workspace (a `.code-workspace` file) records it as `ISessionWorkspace.workspaceConfig`, with the workspace's folders as they were then; its current folders are those of its session workspace. A workspace created in the Agents window always has an owned `.code-workspace` file of its own, also with one folder and when it is reduced to one, until it is deleted: several workspaces can have the same folder, and a folder keeps listing as a folder beside them. A new session receives its folders and workspace through `ICreateNewSessionOptions.folders` and `workspaceConfig`. The default folder must be the folder the session is created for. A trusted default folder does not vouch for the others: when the workspace requires trust, no session backend starts and no request is sent until every folder is trusted. The management service checks this for headless creation and before a chat adds a folder, and the provider checks it on the other routes. Quick chats are workspace-less and reject these options. A provider whose agent works in only one folder creates the session in the default folder. When a session advertises `ISessionCapabilities.supportsChatFolders`, its chats can add and remove folders through `ISessionsManagementService.addChatFolder` and `removeChatFolder`. A chat's default folder is never removed. A single-folder session is unchanged. When a local editor window with a multi-root workspace opens the Agents window for a new session, it hands over its workspace, whether or not workspaces are enabled: the composer selects its folders. Only the workspace file needs workspaces: where they are enabled, the composer selects that workspace instead, adding its `.code-workspace` file to the known workspaces when needed, unless the file cannot be read. A draft carried over from the editor keeps its folder alone.

`ISessionsRecentWorkspacesService` owns persistent workspace dismissals shared by the new-session pickers. Provider-derived workspaces require a non-archived, non-external session; dismissals also prevent automatic selection and survive provider refreshes and reloads. Only a successful send from the new-session composer clears a dismissal, using the selected workspace captured before session preparation; browsing or sessions created elsewhere do not clear it.

### Capabilities

Capabilities describe operations supported by the backing provider and remain observable when support may change during hydration. Provider-specific checks belong in the provider; shared services and UI consume the capability contract.

### Changes

Sessions expose compact aggregate change summaries; chats own file changes and selectable changeset catalogues. Chats may also expose a compact, provider-scoped `changesSummary`, which session lists read without loading chat details or changesets. A provider may project a session-owned changeset into each chat catalogue, using the changeset resource to identify equivalent projections across chats. Every chat publishes a changeset observable; `undefined` means its catalogue has not been published yet and an empty array is an authoritative empty catalogue. The Changes editor shows the active chat's catalogue, including projected session-owned entries, and preserves its order. Transport, reconciliation, and backend metadata stay in the provider. Presentation stays in the owning changes and layout contributions.

Features may extend individual changeset operation descriptors through contribution-owned contracts, keeping feature-specific capabilities out of `ISessionChangeset`. The Changes contribution defines the Create PR operation's preparation and submission contract and owns its form; providers attach that capability only to supported operations and own generation, creation, and transport. Preparation is read-only and returns repository and branch identity for submission to revalidate before mutations. Submission uses confirmed values, saving any Agent Merge configuration as session-only overrides after creation. Where artifact integrations replace Agent Merge, the form offers Autopilot instead, and submission turns on the chosen rules for the created pull request's artifact as the person's own consent.

The form also supports requesting creation in the chat whose changes it was opened from, through the normal send lifecycle, without invoking programmatic PR creation. The provider validates the same prepared identity without regenerating details before the message is sent. That message contains the PR details and GitHub merge instructions; submission choices travel separately as provider-owned request metadata. A host chat contribution applies Agent Merge choices only after the creation turn is admitted and while it is still active, so monitoring cannot capture the old branch during client-side request preparation. Autopilot choices apply to the pull requests that the creation turn recorded, once that turn ends, so the host rejects such a request while artifact tools are disabled; direct creation records the pull request itself and does not need them. The Changes contribution remembers form options and the last-used submission method across sessions in profile storage; remembering choices does not itself change session configuration or retain PR content.

Turn-level file changes route through `IChatResponseFileChangesService`. The editor workbench opens its standard multi-diff presentation; the Agents Window registers `SessionsChatResponseFileChangesService` to select its canonical Changes editor. Providers expose the data but do not choose the presentation.

### Artifacts, references, and customizations

Sessions may expose the artifacts and references recorded by the agent. Both share one session-scoped observable and are told apart by `isArtifact`: an artifact is something the session produced that is not an ordinary workspace edit, while a reference is something it only points the user at. Consumers that surface one category must filter on that field rather than assuming the observable holds artifacts alone. Chats may expose the customizations used or read during their turns; these are chat-scoped. Providers that cannot determine either may omit the corresponding observable.

The Agents Window and editor-window Agent Host inputs use the same workbench-owned pill catalog, renderer, customization presentation, and subagent grouping and filtering. Surface adapters supply session state and navigation, not separate pill implementations or visibility preferences.

Providers may advertise `supportsRemoveArtifacts` and implement `removeSessionArtifact`. User-initiated removal routes through `ISessionsManagementService` to the owning provider, which persists and publishes the updated artifact list. Removing a record does not remove independent session associations or alter the linked resource.

The composer owns artifact detail selection, anchoring, dismissal and model lifetime. [ArtifactDetailsModel](../workbench/contrib/sessions/browser/chat/artifactDetailsModel.ts) holds the visible artifact's detail leases and projects provider snapshots into the observable [IArtifactDetailsViewData](../workbench/contrib/sessions/browser/chat/artifactDetailsView.ts) contract. Its Autopilot and Activities models own consent commands, history paging and chat navigation; the runtime remains authoritative for execution and saved consent.

The panel and its state-list, Autopilot and Activities widgets render presentation-ready data and invoke its commands. They do not acquire provider details or inspect provider snapshots. List and action identities are provider-qualified; selected tabs, expanded cards and prepared policies belong to artifact-scoped view state, separately from durable automation settings. Closing details releases live subscriptions without changing recorded request-card snapshots.

Chats may expose server-published live canvases through an observable provider-neutral collection when the owning provider permits canvas presentation for that session. Each chat discovers membership from its advertised canvas channel references; each subscribed channel supplies presentation metadata and an optional live HTTP(S) source. Unknown membership is distinct from an authoritative empty collection, and pending canvas state retains its resource without a source. Registered canvas-definition listings use the same distinction: `undefined` means the provider registry is unsettled and consumers retain the last authoritative listing, while an empty array authoritatively clears it. A provider that returns `undefined` must publish another canvas change after the registry settles so consumers request the authoritative snapshot. Agent Host providers enable presentation only for durable Copilot sessions; ephemeral sessions expose no canvas capability. Remote sessions expose it only while browser remote proxying is enabled, unless their host is known not to proxy browser connections, so a temporary disconnect keeps their canvases. Canvas execution and presentation continue to follow the existing canvas enablement setting. Session and chat switches suspend presentation while retaining the live browser model, so returning reattaches the same page and browser-side state. Closing presentation dismisses that canvas lifetime without invoking provider operations; archive, deletion, authoritative membership removal, or source replacement releases its browser model. Closing the canvas itself is a separate user operation that names the canvas by its channel. The Agents Window routes it through `ISessionsManagementService` to the owning provider, and the Editor Window through the chat's canvas context; either way the host ends that live canvas and notifies its canvas provider, and the resulting authoritative membership removal releases the presentation. Metadata and source updates do not reopen a dismissed canvas; a later successful model request to open that instance explicitly permits revealing the existing lifetime again. Open-request identity is derived from the owning chat's tool state and is client-only presentation metadata, not a canvas-channel revision. Canvas membership, sources, and browser models are not persisted across restarts. The workbench owns the shared canvas editor, presentation lifecycle, and retained browser models; the Agents Window supplies its active-session/active-chat context, editor working sets, and layout policy, while the Editor Window permits exact owners represented by visible chat widgets.

A user can pin a live canvas to the Agents Window sidebar. `IPinnedCanvasService` (`contrib/canvases`) keeps each pin live through the optional provider hook `observeCanvas`, routed through `ISessionsManagementService`, which observes one canvas channel without the active-session gate; holding that reference may keep the owning session resident, so pins are capped. The canvas stays owned by its chat, whose agent keeps driving it. Pins persist only identity (provider, session, chat, extension, canvas type, instance ID, and last title) in workspace storage and rebind by instance ID. Activating a pin always shows its canvas page and never the owning chat; a pin that is not connected reconnects through the optional provider hook `observeChatCanvases`, which observes the chat's canvas membership without the active-session gate and contributes the window to the chat's session as showing it would, because the host restores the canvases of a chat whose runtime it released only for a contributing client. A shown pin whose chat lists the canvas without a source yet opens it once, because the restore cannot ask for a consent request its extension's start is held behind, and only a turn or an open can. A shown pin keeps observing until its canvas has a source, and observes its canvas again when an earlier observation failed while its session was released. A chat can lose a canvas it had open, for example when a lazily activated canvas provider stays dormant after an Agent Host restart, so when a shown pin's chat lacks its canvas, the pin asks the chat to open that instance again through `ISessionsManagementService.openCanvas` and binds once the chat publishes it; if the chat cannot open it or does not publish it in time, the pin shows as unavailable until it is shown again. A request made through a session that goes away or is replaced is abandoned and made again once the session returns. A pin is removed when its session is removed or its archive is confirmed, its chat is deleted, or `ISessionsManagementService.onDidCloseCanvas` reports its canvas closed; closing its tab keeps it. A pinned canvas is shown full-page on the canvas custom view and never opens as an editor in another chat's working set: `ICanvasService.isOwnerPresentable` still governs editors, while `isPresentable` also admits a canvas that the canvas page shows. One canvas view at a time attaches a browser model; a hidden view never takes it from a visible one.

A session can also start with a canvas instead of a request. `ISessionsManagementService.createCanvasDraft` returns an unlisted quick chat from the first provider that implements the optional `ISessionsProvider.createCanvasDraft`; it never replaces the composer's draft. The draft lists the canvases it can open without being started: the host launches the draft's runtime early, as it pre-warms a chat, and lists from it without persisting or announcing anything. Opening a canvas in the draft starts it on the host as its first send would, claiming that runtime, and the provider graduates the draft exactly as a first send does, titled after the canvas. Disposing the draft before a canvas opens, or a canvas that does not open, deletes it. A draft with a workspace cannot do either; its first send creates its worktree. The chat stays a draft on the host until its first send, also after a restart, because its runtime persists no history before a turn: when its runtime is released with canvases open, restoring them, or its first send, starts it again with those canvases, as a resume would. The reference `open` resolves to keeps the new chat's canvases observed until the caller releases it, so the caller can pin the canvas before the session is ever shown.

Recorded GitHub issue and pull request artifacts are resolved from `ISession.artifacts` independently of workspace or repository availability, alongside repository-discovered associations. Chat-scoped surfaces use records owned by the focused chat plus unowned session records, while session-wide consumers use the aggregate; repository associations follow the focused chat's workspace or the session workspace respectively. Recorded references never enter the dedicated pull request and issue pills, even when a provider echoes them into its GitHub metadata; they always stay in the references pill. A chat's pull request pill shows the pull requests of its folders' repositories; recorded pull requests from other repositories remain in the artifacts list. The dedicated pills, artifact de-duplication, and pull-request polling share this resolution. Promoted entries retain their optional recorded-reference ID; presentation uses that ID for per-item removal, names the removal after whether the record is an artifact or a reference, and never infers record identity from a title or URL.

## Provider contract

`ISessionsProvider` is defined in `vs/workbench/contrib/sessions/common/sessionsProvider.ts`. A logical provider represents a session destination and may manage several concrete compute environments through internal backends. A provider may advertise multiple session types, and multiple providers may advertise the same logical type. Session and chat resources, session IDs, and backend routing IDs remain stable when a backend belongs to a logical provider; ownership does not rekey existing conversations.

### Discovery and catalog

A provider exposes:

- stable identity and presentation metadata;
- an environment identifier and display name, with observable connectivity for remote environments; multiple providers may share an environment;
- supported session types and their changes;
- the current session catalog and catalog changes;
- workspace browsing and resolution;
- provider capabilities.

Catalog events distinguish added, removed, and changed facades. Facade replacement is a separate `onDidReplaceSession` lifecycle notification; the management service also translates it into an ordinary catalog refresh. Mutable fields on a facade remain observable.

A provider reports a chat that moved to another of its sessions, or became the main chat of a new one, with `onDidMoveChat`, after both catalogs reflect it; providers whose chats never move return `Event.None`. The chat's resource changes with its session while its conversation, including a running turn, does not. The sessions service keeps showing a moved chat: the grid slot that showed it, including one that already fell back because its session dropped the chat first, shows the chat's new session (or that session's own slot when it is already visible) with the chat active, and the change is announced politely to screen readers.

A provider that supersedes sessions from another provider may implement `resolveSessionResource`. Open paths use this hook to redirect persisted or linked resources before lookup. Providers decline unfamiliar resources, in which case callers retain the original resource.

A provider that must establish backend state for an existing session may implement `prepareSessionForOpen`. Ordinary single-session opens activate and present the session while preparation is pending, allowing its loading and connection state to render; they still await preparation before completing. Providers must not rely on preparation completing before presentation. Open-to-side and batch grid operations await preparation before committing their visibility changes. Startup restoration invokes preparation asynchronously only for the active session so inactive restored slots stay lazy and one slow provider cannot block the grid. Restoration is not a request to connect: preparation for `'restore'` must not reconnect a host the user explicitly disconnected, so the restored session stays offline until the user connects the host, while preparation for `'open'` may connect.

### Drafts

`createNewSession` and `createQuickChat` return untitled drafts. A draft remains `Untitled` while its first request is prepared; `isNewSessionRequestInProgress` separately lets the UI present that activity without treating the session as committed. Draft preparation receives the first query so a provider can materialize query-dependent execution state before replacing the draft. A draft enters the committed catalog when its first request is sent. The management service owns the currently presented draft; the provider owns its backend resources. `deleteNewSession` disposes an abandoned draft.

Drafts are held in draft slots (`INewSessionDraftSlot`). The default slot (`defaultNewSessionSlot`) holds the draft of the main window's New Session composer; `createNewSessionSlot` creates an independent slot for a composer elsewhere, such as a chat window's, so its drafts and sends never replace or clear another composer's draft. A slot owns its draft until its first request is dispatched; the request then owns the session until it ends, while the slot may get a new draft meanwhile. While a foreground request is prepared, the slot still holds and shows its draft, but the request already owns it: when the slot lets go of the draft, by getting another draft, discarding its draft or being disposed, the request is accepted as a background request of the slot and goes on, and only the request deletes the draft, when it does not start its session. `onDidAcceptNewSessionRequest` reports an accepted request with its session and owning slot, and `onDidEndNewSessionRequest` reports its end, started or not. When a foreground request of an independent slot ends without starting its session, the slot takes back that still uncreated draft only if the slot is live, holds no other draft, and was created with a `readoptOnFailure` predicate that returns true for it; otherwise the draft is deleted, unless it is a slot's current draft. The default slot neither takes back nor deletes the draft of such a request. Disposing a slot discards its current draft only; requests already dispatched or being prepared continue.

Providers may implement `prepareNewSessionWhileComposing` to prepare resources when a new-session composer has nonempty text. The hook receives only the draft session ID, not the draft text, and must not submit a request or publish a session. Providers own eligibility, reuse on Send, and cleanup when `deleteNewSession` disposes an abandoned draft; shared composer code remains provider-neutral.

An editor-window draft handoff fills the existing New Session composer only when its input and attachments are empty. The handoff preserves occupied live or restored drafts, including their workspace, and yields to newer input or navigation while awaiting setup or workspace creation. It never sends a request or clears the source editor's draft.

A contextual Agents Window invitation identifies an existing chat in the source editor. The handoff either opens that chat or navigates to the new-session composer without activating the invited session. This navigation is independent of onboarding enablement and takes precedence over startup restoration while preserving pending drafts. A dedicated, repeatable tour targets the invited session's list row and, when the handoff opened the chat, the new-session action. The tour is independent of new-session setup onboarding, respects disabled onboarding, and yields to cancellation or subsequent session navigation.

The product protocol link `<product-protocol>://agents/new?prompt=<encoded text>&workspace=<optional encoded URI>` opens the Agents Window and applies its prompt and optional workspace through the same draft handoff. When `workspace` is omitted, the handoff explicitly selects No Workspace. Opening the link never submits the prompt, and an occupied composer remains unchanged.

A chat link opens by the same rules whether it is activated in the window, as `agent-host-session://…`, or reaches the Agents Window through the OS, as `<product-protocol>://agents/agent-host-session/…`, the way canvases open chats. A link activated in a chat window opens there as a tab of the window's active chat, or beside it when opened to the side. A link the OS hands over counts as activated in the chat window that has focus when it arrives. A link from the main window, one that arrives while no chat window has focus, or one a tool or command opens, opens through the main window.

Automation editing uses an independent draft so it cannot replace the ordinary New Session composer. Providers advertise `supportsAutomationSessionConfiguration` when they restore `ISessionsProviderCreateSessionOptions.automationConfiguration` before the draft's first configuration resolution and implement `getAutomationSessionConfiguration` to capture the current template. The management service rejects canonical templates for providers without this capability, while deprecated flat aliases continue through ordinary model, mode, and permission operations. It distinguishes unsupported capture from a valid empty template, a replaced draft, and capture failure.

Provider-specific configuration remains opaque to shared Sessions code. Scoped Automation and New Session surfaces consume the same provider menu contributions through the host they are in; providers may advertise presentation capabilities such as a combined phone Mode/Model picker without exposing provider identity checks to shared UI.

### Saved compositions and scheduled requests

Saved drafts are client-owned compositions, not provider sessions. `ISessionDraftsService` persists complete input and synchronous provider configuration in machine-local profile storage with independent draft IDs and revisions. Providers implementing `getDraftSessionConfiguration` restore those choices through `ISessionsProviderCreateSessionOptions.draftConfiguration`, independently of Automation availability; Automation capability checks remain unchanged. A nonempty New Session becomes a saved draft when navigation stops showing that composition; creation and its notification share that boundary. Autosave, reload, shutdown, and disposal do not create saved drafts or automatically reopen them. The existing singleton composer backup remains separate. Explicitly opening a saved draft resumes its identity through history, and confirmed acceptance removes only its submitted revision. Provisional provider sessions can be replaced without disposing their saved composition. Disabled draft capture preserves existing records.

Each saved revision has an independent immutable storage record so delayed writes from another window cannot replace an entire collection. Mutations retire only observed revisions; concurrent unobserved edits remain recoverable. The latest revision of each draft is presented, and unchanged input and configuration reuse that revision and its timestamps. Stored revisions distinguish new records from legacy or unmarked records: only the latter require retained tombstones to prevent stale legacy-collection migration from resurrecting removed input. New edits therefore do not accumulate tombstones. Unsupported storage is retained without modification.

`IScheduledChatsService` captures a durable request and journals its stable creation identity before handing it to Automations. Retries reconcile that identity rather than selecting another time or rereading captured context. Only an accepted host definition releases the originating input. New-session requests carry the captured session template; existing-chat requests carry the exact session and chat resources and never recreate the conversation or reapply its configuration. The host, not a window timer, owns execution and ordinary queue admission. Cancelling must win the host's admission race before content becomes editable; recovery never overwrites occupied input. The authoring setting does not cancel accepted host work.

### Operations

Providers implement only operations advertised by their contracts, including request sending, model selection, rename, archive, read state, deletion, chat creation, and optional worktree disk-usage measurement. Shared cleanup UI consumes the optional measurement through the management service and remains independent of provider transport or filesystem details. Capability checks happen before invocation. Once invoked, an operation returns a defined result or rejects; unsupported behavior must not be reported as a success-shaped fallback.

The window-scoped worktree cleanup service owns confirmed batch submission and observable operation state independently of the cleanup editor. Closing the editor detaches its measurement and status observation, not confirmed submission; reopening reconnects to the window's outstanding operations and reconciles provider status. The provider owns durable removal after accepting a request. Unsubmitted candidates are not persisted across window shutdown. A missing inventory entry or failed existence check does not establish removal; completion requires the owning host to confirm absence.

`onDidDeleteChat` reports `{ session, sessionResource, chatResource }` only after the provider confirms success. The immutable resource pair is captured before the asynchronous provider operation. Consumers remove that exact chat's state rather than infer deletion from a potentially incomplete chat catalogue.

Chat-owned presentation consumers use the immutable `{ sessionResource, chatResource }` identity derived from the chat the main window's host shows. The workbench exposes one reload-fixed `ChatLayoutPresentation`; its runtime phone suspension invalidates queued presentation snapshots without changing ownership. `ChatLayoutContext` projects the existing active observables and invalidates foreground snapshots on owner changes, including A/B/A transitions. Request-origin ownership remains separately available in the captured snapshot. Replacement maps the supplied source main-chat resource to the destination main-chat resource and retains opaque peer resources, including when the session resource does not change.

### Provider ownership

Backend state, transport, URI formats, recovery, and authentication remain inside provider contributions. Providers adapt those details into `ISession`, `IChat`, and shared operations.

Provider-specific contracts are documented in:

- [Copilot Chat provider](../workbench/contrib/sessions/providers/copilotChatSessions/COPILOT_CHAT_SESSIONS_PROVIDER.md)
- [Agent Host provider](../workbench/contrib/sessions/providers/agentHost/AGENT_HOST_SESSIONS_PROVIDER.md)
- [Remote Agent Host provider](../workbench/contrib/sessions/providers/remoteAgentHost/REMOTE_AGENT_HOST_SESSIONS_PROVIDER.md)

## Principal lifecycle

### Registration

```text
provider contribution loads
    -> registerProvider(provider)
    -> management subscribes to provider state
    -> aggregated types and sessions update
    -> consumers react through services and observables
```

Registration does not imply backend readiness. Providers publish usable types and capabilities as their backend becomes ready. Consumers that support partial state create the best available model and react to later capability changes.

### New session

```text
user chooses a workspace and session type
    -> ISessionsService presents the flow
    -> ISessionsManagementService resolves trust and provider
    -> provider creates a draft
    -> management owns the pending draft
    -> view service presents it
```

On first send, the provider creates or selects the chat, sends the request, and commits the session. Providers may preserve the draft facade or notify the management service through the separate replacement lifecycle. Consumers follow that lifecycle rather than assuming one strategy or a replacement field on a catalog event.

Providers may expose an `ISessionConfigurationSnapshot` of resolved draft configuration. Providers normalize common properties, such as isolation, and retain the full provider-specific values separately in `providerConfig`. Management captures the snapshot before draft preparation or replacement and includes it in the successful first-request notification without interpreting provider values. Consumers use the typed common properties without knowing provider keys; the full snapshot is not a telemetry payload.

### Existing session

Requests route through `ISessionsManagementService` to the provider identified by the session. Providers update chat and session observables. Foreground sends may update view state through lifecycle notifications; background sends do not implicitly steal focus.

A chat view binds its transcript to the content provider serving the chat's session type at load time. When that provider is unregistered and another registers for the same type — a sandbox opened from persisted history whose environment was then woken, or a host that reconnected with a new client — the view reloads the chat so the replacement serves it. A provider that merely goes away leaves the transcript on screen.

### Multiple chats

Creating or forking a peer chat in the same session is a capability-gated provider operation routed by the management service. Provider-neutral fork options may carry an optional initial title; each provider decides whether its transport supports that option. An older Agent Host omits the unsupported title and performs an ordinary fork rather than failing. A fork that includes a first user message requires the owning Agent Host's composed-operation capability; an unsupported host does not silently create a fork without that message.

A chat may expose its own harness identity in the same identity space as the session's; absent means the session's harness. Creating a peer chat may request a harness among the choices the session advertises through its capabilities; shared code gates that choice on the advertised capability, never on provider ids. Reusing an unsent chat for such a request requires that chat to use the requested harness. Providers present a harness id (label and icon) through the optional `getHarnessPresentation`, so shared surfaces can show a chat's harness without knowing provider ids.

Opening an existing chat is view orchestration: `ISessionsService` activates the session, resolves the chat from `session.chats`, and updates visible and active state. Chat-tab presentation remains view-owned configuration and is not carried through service open options.

### Remote delegation

The Remote Sessions contribution exposes `list_agent_hosts`, `create_remote_session`, `get_remote_session`, and `send_remote_message` as client tools in the Agents Window. The window owns connected-host selection and cross-host routing; hosts do not discover or authenticate to one another. Creation uses the management service's background lifecycle and does not replace the current composer or change focus.

The originating chat supplies creation provenance, a return address, and the defaults described below; it does not supply a workspace or grant permissions beyond its own. Omitting the workspace creates a workspace-less session. An explicit target directory must already exist. Placement prefers hosts where that folder is already trusted. Otherwise the coordinating window requests workspace trust for the selected host and folder before starting the session, independently of tool approval. Declining does not fall back to another host. Requested worktree isolation must be supported rather than silently downgraded. Repository cloning and transfer of the source checkout are not part of this creation contract.

Like `create_session`, a session without a requested model continues on the originating chat's model, with its options such as reasoning effort and context window, when the selected host's agent offers that model; otherwise it uses the host default. The model is read from the originating chat's state on its host: the turn that calls the tool, else the chat's draft or latest turn. A model router resolves to the model, effort and context window it chose, and options that were defaults on the originating host are handed on as the session's own choices. A requested model starts with the user's saved options for that model, exactly as if it had been picked in the composer. When `chat.agentHost.sessionModelOptions` is enabled, a requested model that is the originating chat's model keeps that chat's options instead, and the tool also accepts `reasoningEffort` and `contextTier`, which override those values for that session only. A requested option that the host or model cannot apply rejects that host instead of being dropped; inherited options never reject a host. The approval shows the inherited model and reasoning effort.

The session also inherits the originating chat's permissions and mode where the selected host's agent offers them; across agents only allow-all and the default permissions correspond. Otherwise it uses the agent's default permissions and interactive mode, not the user's remembered or configured defaults, and the result reports what was not inherited. A host whose sessions start in autopilot when the mode cannot be set is rejected unless the originating chat uses autopilot. Host policy still applies when the session resolves its configuration.

Remote creation provenance preserves host-qualified session and chat identity. Replies address the originating chat even if the active chat changes, retain agent authorship, and queue behind a busy destination. The coordinating window must remain connected; persisted provenance supports restoration, not offline delivery. Tool approval and AI/remote-host enablement apply independently of host selection.

A recipient replies to the exact sender of a message rather than only to its creator. `send_remote_message` resolves `session: "sender"` from the delegation metadata of the message that started the calling chat's current turn, so a later message from another sender cannot redirect it. `get_session_context` reports the sender of each agent-sent turn as `from`, with the tool that replies to it, so a later turn can still answer an earlier sender. The sender reference is an address, not a grant: replies go through the same resolution, approval, and trust checks as any other target.

The contribution retains background chat models while initial or queued requests are running, independently of which chat is visible. Before queueing a follow-up it explicitly prepares the destination's client tools; ordinary history browsing does not claim them. Model references are released when the chat and its queue become idle, or when the host disconnects. Programmatic creation awaits its preparation callback before applying configuration and sending the first request.

Inspection is a one-shot read of verified protocol state for the exact host-qualified session or chat, independent of whether its workbench chat model is loaded. It returns the chat state and bounded latest-turn response or error, not a full transcript or a delivery acknowledgement. When a session has visible peer chats, it also returns visible chat titles and host-qualified open links, including the main chat when advertised; tool-origin and hidden chats are excluded. It does not claim client tools, mark the chat read, approve input, reconnect, or send a turn. Unavailable targets are reported explicitly rather than returning stale content; temporary subscriptions are released after the read.

## State propagation

Use the narrowest mechanism that represents a change:

- observables for mutable session or chat state;
- provider events for catalog membership;
- management events for operation lifecycle notifications;
- direct service calls for orchestration and control flow.

Do not mirror observable state with events or use storage and provider internals as side channels between components.

## Provider checklist

1. Implement `ISessionsProvider` under `contrib/providers/<provider>/browser/`.
2. Adapt backend state into stable `ISession` and `IChat` facades.
3. Advertise types and capabilities truthfully and reactively.
4. Register through the appropriate `sessions.*.main.ts` entry point.
5. Keep shared contracts provider-neutral.
6. Add focused lifecycle and failure tests.
7. Update this specification only when the shared contract or ownership model changes.

## Related specifications

- [Documentation index](README.md)
- [Layer rules](LAYERS.md)
- [Layout](LAYOUT.md)
- [Layout controller](LAYOUT_CONTROLLER.md)
- [Sessions list](SESSIONS_LIST.md)
- [Mobile](MOBILE.md)
