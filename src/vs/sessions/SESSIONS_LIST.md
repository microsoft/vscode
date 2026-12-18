# Sessions list

The Agents window and editor windows share the Sessions list. Providers own sessions and chats. The list decides which sessions to show, where to place them, and which user choices to remember. A missing row does not imply a missing session.

> **Change policy:** Update this specification only when ownership, placement precedence, persistence, or a contract between components changes. Keep rendering details, picker flows, settings defaults, and regressions in code and focused tests.

## Ownership

| Question | Owner |
| --- | --- |
| Does the session exist? | `ISessionsManagementService` owns the [catalog and lifecycle](SESSIONS.md). Providers own chat membership, movability, and order within a session. |
| Is it listed, pinned, manually ordered, or triaged? | [ISessionsListModelService](../workbench/contrib/sessions/browser/sessionsListModelService.ts) owns those choices, including provisional exclusions. |
| Which group contains it? | [ISessionGroupsService](../workbench/contrib/sessions/browser/sessionGroupsService.ts) owns membership, nesting, child order, and group and section appearance. |
| Where does a top-level group or section belong? | [ISessionSectionOrderService](../workbench/services/sessions/browser/sessionSectionOrderService.ts) owns top-level order. |
| Which rows should appear? | [SessionsView](../workbench/contrib/sessions/browser/views/sessionsView.ts) configures the view. [SessionsList](../workbench/contrib/sessions/browser/views/sessionsList.ts) supplies state to [buildSessionsListModel](../workbench/contrib/sessions/browser/views/sessionsListModel.ts), which returns tree elements and a snapshot without touching the DOM. |
| When does a provisional change become final? | [ISessionsListUndoService](../workbench/contrib/sessions/browser/sessionsListUndoService.ts) owns [Undo](#undo) and pending commits. |

List changes go through the owning service. Never write another component's storage keys or change provider timestamps to reorder rows.

Grouping-section appearance is persisted by the section's stable identity, independently of its nesting and grouping mode. Temporary absence of a workspace or remote host does not discard its appearance; custom groups and their subgroups keep independent overrides.

Group and section appearance use optional `icon` and `color` strings in `sessionsListControl.localGroups`. An icon is a registered icon ID or a single literal emoji. A color is an ANSI theme ID (normal or bright) or a lowercase opaque `#rrggbb` value. With an emoji icon the color still applies: it tints the label text while the emoji keeps its own colors. Missing fields use the header defaults. Unrecognized values are retained without migration. An appearance update changes only the supplied fields; resetting both leaves the name and identity intact. A tinted header's icon uses the same contrast-corrected color as its label in every state; where the label is not tinted (high contrast or a translucent shell), the icon keeps the raw tint.
While the experimental `workbench.appearanceCustomization.enabled` setting is `true` (default `false`), custom groups and eligible grouping sections offer one Edit Appearance... action that opens the shared name, color and icon editor. Changes stay in a draft until Save; derived section names are read-only. Double-clicking a group or workspace header opens no editor; each opens only from its menu entry. With the setting disabled, the existing Group editor and separate icon and color picker flows remain in their current surfaces. Workspace-file rows retain Edit Workspace... for managing the workspace. Stored appearance values render the same in either mode, and comparison groups have no appearance actions.

## Inputs

Listing comes before grouping. A pin or group membership does not by itself make an excluded session eligible.

- **Automation runs.** An explicit show or hide overrides the automatic listing policy for that session. Changing the policy preserves both choices. Resetting filters does not reset the policy. Shown runs remain in [Automations](AUTOMATIONS.md).
- **Drafts and scheduled requests.** A scheduled new session appears in Drafts until the host dispatches it, even if saved drafts are disabled. It retains its automation identity. Dispatch replaces the pending item with a normally listed session, without waiting for run history or a reply. A scheduled follow-up belongs to its target chat and creates no sidebar row.
- **Pinned canvases.** [IPinnedCanvasService](../workbench/contrib/sessions/browser/pinnedCanvases.ts) owns workspace pins. A session started through **New Canvas** stays out of the list while reachable through its pin. Sending a message clears this default exclusion, but not an explicit hide. If pinning fails or the last pin goes away, an unarchived session remains reachable through the list. Disabling canvases suspends the exclusion without erasing it.

## Scope and filtering

**Scope is strict.** An active session or temporary onboarding reveal can bypass ordinary filters and section limits, but cannot widen window scope or an applied workspace or environment selection. Hiding an out-of-scope session does not close its conversation. Releasing a reveal restores normal visibility without changing saved filters.

The shared editor list filters the available catalog locally. Changing scope must not discard provider inventory or saved order outside the scope. Legacy Chat and remote windows can still use provider-side listing scope. The list cannot recover sessions a provider never publishes.

Match workspace selections by URI and execution environment, not display name or filesystem path alone. A workspace file is distinct from its folders. **No Workspace** means an explicit quick chat, not missing metadata. Preserve selections across disconnects and reevaluate them when metadata arrives.

The optional Inbox bar filters the list. A hidden bar's saved selection does not narrow Inbox. In a folder or multi-root editor window in Agents mode, [SessionsWindowScopeController](../workbench/contrib/sessions/browser/views/sessionsWindowScopeController.ts) fixes the selection to the window's own workspace file or folder and applies it to workbench scope. Reset and reload cannot widen it. The controller releases only the scope it still owns.

The window's identity is independent of the [folders it shows](../workbench/contrib/sessions/browser/workspaceFolderManagement.ts). With no chat open, an editor window in Agents mode prefers the main composer's draft workspace, then the filter folder, then the last eligible workspace. A chat without a workspace skips the draft. The Agents window uses none of these fallbacks. Selecting a filter folder never grants trust. See [workspace mounting tests](../workbench/contrib/sessions/test/browser/workspaceFolderManagement.test.ts).

Search bypasses presentation limits and temporarily expands matches. It preserves saved collapse state. Filter options come from the catalog before ordinary exclusions. Environment and application preferences use stable IDs and survive temporary absence.

See [scope tests](../workbench/contrib/sessions/test/browser/views/sessionsWindowScopeController.test.ts), [filter tests](../workbench/contrib/sessions/test/browser/views/sessionsListFilters.test.ts), and [search tests](../workbench/contrib/sessions/test/browser/views/sessionsListSearch.test.ts).

## Placement precedence

Outside [Inbox](#inbox), each visible session has one primary placement. The first matching rule wins. This is precedence, not visual order.

1. **Archived.** Archived sessions appear only in the final section.
2. **Pinned.** Pinning a session overrides its group without removing membership.
3. **Custom group.** A session belongs to at most one group, at any depth. This includes quick chats and external sessions.
4. **External.** A dedicated External section takes remaining external sessions when enabled.
5. **Chats.** Use `ISession.isQuickChat`. Workspace and repository grouping can provide a Chats section. Editor lists can also request one for date grouping. Without that section, quick chats follow the selected grouping.
6. **Automatic section.** Group by workspace, repository, environment, or date. Repository grouping combines the same GitHub repository across environments and falls back to workspace grouping. Environment grouping uses stable environment identity.

[Model tests](../workbench/contrib/sessions/test/browser/views/sessionsListModel.test.ts) cover placement, capping, and snapshot contents. [List tests](contrib/sessions/test/browser/sessionsList.test.ts) cover the resulting rows and interactions.

### Groups and comparisons

Custom groups form a tree. Each group orders its subgroups and nested automatic sections together above its own sessions. Nesting a workspace, repository, or environment section moves the section, not its members. Future matching sessions follow it. Section parents and pins are specific to the grouping mode. Empty sections retain their placement.

Pinning a header moves the whole subtree to Pinned without pinning individual sessions. Unpinning restores its parent and position. Moving it elsewhere unpins it. Deleting a group deletes its subgroups, ungroups explicit members, and returns automatic sections to the top level. Undo must not reclaim sections moved elsewhere since deletion.

A [comparison](SESSION_COMPARISONS.md) is one sortable entry. Moving it never changes participant membership or order. Outside Inbox, an agent-created comparison without an explicit placement can appear under its initiating session. If that row is unavailable, the comparison keeps its ordinary placement. Scope can hide participants without changing membership.

### Inbox

Inbox preserves session pins and archived placement. It ignores ordinary groups, header pins, and manual order without deleting them. Leaving Inbox restores the previous grouping. Inbox remembers its sort separately. Comparisons stay together and follow their highest-attention participant.

[ISessionAttentionService](../workbench/contrib/sessions/browser/sessionAttentionService.ts) tracks activity and notifications independently of the visible list. A persisted cutoff distinguishes historical completions from new activity. The list model owns explicit triage. [Inbox placement](../workbench/contrib/sessions/common/sessionInbox.ts) combines both:

- Reading or opening a session does not acknowledge it. New activity or notifications can return an acknowledged session to Inbox.
- An explicit hold survives new activity until resumed. A snooze ends at its deadline or on activity, according to its kind. Neither pauses execution.
- Without explicit triage, a working session or eligible working chat keeps the session in Working. Priority affects order within a category, not the category itself.

See [attention tests](../workbench/contrib/sessions/test/browser/sessionAttentionService.test.ts) and [triage and listing tests](../workbench/contrib/sessions/test/browser/sessionsListModelService.test.ts).

## Moving sessions and chats

Drag and drop changes only the state needed for the destination to win placement precedence. An ungrouped destination is valid only if the session will actually render there. Multi-selection preserves relative order. Created and updated sorting have independent manual sort keys.

Providers own nested chat moves, including moves involving quick chats. Created sorting exposes provider order and allows reordering when supported. Updated sorting derives order from timestamps and does not allow manual reordering. A pending move replaces the source session row with a nested row. Failure restores the source. A chat moved to a new session takes the destination group, otherwise the source group unless the new session already has a placement.

The Agents window's [list tools](contrib/sessions/browser/sessionsListTools.ts) use the same view operations, validation, and Undo as the UI. `readSessionsList` respects filters but reports capped rows as hidden. `organizeSessionsList` uses the reported header and session IDs. A batch stops at the first failure without rolling back earlier operations.

See [chat move tests](contrib/sessions/test/browser/sessionsListChatMoveDnd.test.ts) and [tool tests](contrib/sessions/test/browser/sessionsListTools.test.ts).

## Undo

Provider deletion is irreversible. While Undo is available, the list hides the session provisionally and the window excludes it from reopening. Undo releases the exclusion without calling the provider. Expiry, dismissal, replacement, view disposal, or window shutdown commits the deletion. Desktop shutdown waits for pending commits. Without a visible presenter or on the web, deletion proceeds immediately. Confirmations use `canOfferUndo` with `commits: true`.

Changes of the same kind in one notice undo in reverse order. A different kind ends the previous offer. Archiving removes group membership. Ordinary restore does not recover it. Undo of the archive can restore captured membership, but must not recreate deleted groups or move sessions already restored independently.

See [Undo tests](../workbench/contrib/sessions/test/browser/sessionsListUndoService.test.ts) and [archive and deletion tests](contrib/sessions/test/browser/sessionsArchiveActions.test.ts).

## Persistence

**Eviction is not deletion.** Providers can publish incomplete catalogs during reconnect or hydration. `onDidChangeSessions.removed` must not erase pins, ordering, listing choices, triage, or group membership. Use `onDidDeleteSession` for definitive deletion. Carry user choices across session identity replacement.

| Scope | State |
| --- | --- |
| Profile, synced as UI state | Grouping, sorting, ordinary filters, collapse and show-more choices, pins, automation listing, manual ordering, and Inbox triage |
| Profile, device only | Exclusions for sessions reached through pinned canvases |
| Application, device only | Custom groups, appearance, membership, nesting, top-level section order, and comparisons shared across windows |
| Workspace | Workspace and environment selection shared by lists in the window, and workspace canvas pins |

Only the Agents window adopts legacy profile state into shared storage. Once the device owns its [groups and order](../workbench/services/sessions/common/sessionsListStorage.ts), clearing them must not resurrect older synced values.

A session created by another session starts beside its creator. It can inherit the creator's group later, unless it has its own membership or an explicit ungrouped preference.

The main composer holds one pending group choice. An independent draft slot never consumes that choice. Its `setDraftSlotGroup` registration applies to every send until disposal. Each accepted request copies the slot's choice so cancellation cannot affect later sends. See [group tests](../workbench/contrib/sessions/test/browser/sessionGroupsService.test.ts).

## View lifecycle

- **Navigation.** On desktop in the Agents window, while AI features are enabled and visible, New Session, Automations, Customizations and pinned canvases appear as rows above the Sessions header and never also in the tree. On phones, while AI features are disabled or hidden, and in editor windows, there are no navigation rows: Automations and pinned canvases appear in the tree, and the Agents window's Sessions header offers the New menu. When present, the Canvases header toggles its pins and shares collapse state across both placements. The add action starts **New Canvas**. Test both placements.
- **Archived inventory.** Only a visible, expanded archive section requests deferred discovery. Collapsing or hiding it releases demand without discarding cached rows. Local refreshes do not refresh provider inventory. Archived sessions and standalone archived chats sort together by latest update, ignoring manual order.
- **Virtualized rows.** Derive row state from observables. Reusing a template must release the previous row's subscriptions, hovers, and animations. Request chat details through session management when a peer-chat row renders. Do not eagerly load collapsed or offscreen chats. Side chats shown in the side pane must not also appear or count toward summaries in the tree.
