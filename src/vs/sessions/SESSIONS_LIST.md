# Sessions list

> **Specification change gate:** Do not update this document for row rendering, styling, actions, picker flows, or bug fixes. Update it only when placement precedence, state ownership, or a cross-surface list contract changes.

## Scope

The Sessions list is the primary navigation surface in the Agents Window. It aggregates provider-neutral sessions into a grouped, filterable tree and owns user presentation state such as pins, custom groups, ordering, and collapsed sections.

This specification defines stable placement and state-ownership rules. Row styling, labels, icons, action placement, animation, picker workflows, and implementation algorithms belong in code and focused tests.

## Ownership

| Concern | Owner |
|---------|-------|
| Session catalog and lifecycle | `ISessionsManagementService` |
| Pin (of sessions, custom groups, and grouping sections), per-sort ordering, the listing state of automation sessions and of sessions whose canvas is in the sidebar, and sessions provisionally left out of the list | `ISessionsListModelService` |
| Undo of changes made from the list, and completing provisional changes | `ISessionsListUndoService` |
| Order of a session's nested chats | The session's provider |
| Custom groups, group and grouping-section appearance, nesting, automatic-section parents, mixed child order, and session membership | `ISessionGroupsService` |
| Top-level custom group and grouping-section order | `ISessionSectionOrderService` |
| Pinned canvas rows in the Canvases section | `IPinnedCanvasService` |
| Canvas types offered by New Canvas | `ISessionCanvasCatalogService` |
| Tree composition and presentation | `SessionsView` and `SessionsList` |

List-owned state is local presentation state. It is not synchronized back to a provider and must not mutate provider timestamps or metadata.

Grouping-section appearance is persisted by the section's stable identity, independently of its nesting and grouping mode. Temporary absence of a workspace or remote host does not discard its appearance; custom groups and their subgroups keep independent overrides.

## Inputs

The list consumes sessions from `ISessionsManagementService`. Providers decide whether a model represents a workspace session, quick chat, automation, or archived session through provider-neutral fields.

Automation runs are excluded from the primary Sessions list unless they are shown there: explicitly from the run's context menu, or automatically according to a setting (always, once the user sends a message in the run's session, or never). Show Automations, in the filter menu's Show submenu, chooses that setting; it is not a list filter, so resetting the filters keeps it. An explicit hide from the run's context menu overrides the setting, and changing the setting does not rewrite either explicit choice. This listing, including an explicit hide, is client-side list state keyed by session, so it works for the automation runs of every provider. A shown session stays in Automations and otherwise follows the placement precedence below. Surfaces that need session-row presentation without sectioning use `SessionsFlatList`.

## Placement precedence

The sidebar has two layouts, and every navigation entry (Automations, pinned canvases, and the Canvases section) has a placement in each. With a separate navigation list (`sessions.sidebar.separateNavigation`), the entry is a row of that list above the Sessions header. Choosing a row opens what it names, except the Canvases header, which toggles its pinned rows and shares its saved collapse state with the tree layout. Otherwise the entry is a section at the top of the sessions tree. While the separate list is shown, the sessions tree holds no navigation entry. An entry that is added or moved defines its placement, indentation, and activation in both layouts, and is tested in both.

Saved drafts and requests scheduled from the new-session input share the Drafts pending-item section, separate from the provider session catalog. Scheduled entries retain durable Automation identity and their own preview and management actions; they are not editable saved-draft copies and do not claim a running session status. They remain in Drafts until the host creates their session at dispatch, including when ordinary saved drafts are disabled. Scheduled follow-ups instead annotate their existing session and appear alongside steering and queued messages in the exact target chat; they do not create duplicate sidebar rows or enter the immediate-send queue. There is no Scheduled section. The scheduled-only filter retains scheduled entries in Drafts, composes with existing filters and the active-session reveal rule, participates in Reset Filters and Undo, and is inactive when Send Later is disabled. The same search and applicable target/scope filters apply to pending rows. Scheduled entries are ordered by send time, followed by ordinary drafts ordered by recent editing. A host-confirmed dispatch removes pending schedule presentation independently of loaded run-history pages; the resulting new session uses normal session listing rather than the recurring-Automation hide-until-reply rule.

A session appears in exactly one primary section. Higher-precedence states win:

```text
Archived
    > Pinned
    > Custom group
    > External (when dedicated sectioning is enabled)
    > Quick chat (workspace and repository grouping only)
    > Workspace, repository, environment, or date group
```

- Archived sessions appear only in the final archived section.
- Pinned sessions appear in the pinned section.
- A valid custom-group membership places an unpinned, unarchived session in that group, including a quick chat. A session belongs to at most one group at any nesting depth.
- When dedicated external sectioning is enabled, remaining external sessions appear together before the archived section. Pinning and custom-group membership retain their precedence; disabling sectioning returns external sessions to the ordinary grouping rules without changing that presentation state.
- Under workspace or repository grouping, remaining unpinned quick chats appear in the dedicated chats section. Under date or environment grouping there is no chats section; quick chats follow that grouping like other sessions, and so do comparison groups without a workspace.
- Remaining sessions follow the selected workspace, repository, environment, or date grouping.
- A regular session created by another regular session is initially placed
  immediately after its creator. While it has neither custom-group membership
  nor an explicit ungrouped preference, it inherits the creator's custom group
  when one becomes available. Subsequent user grouping, ungrouping, and
  reordering are ordinary persisted list state.
- A session a nested chat was moved to joins the custom group of the session it was moved from, whatever started the move, unless it already has a placement of its own. It keeps ordinary placement when that session has no group.

The active session remains visible even when an ordinary filter, the "+N more" cap of its section, or the "+N more" entry that holds less recent folders would otherwise exclude it. Window scope and the workspace/environment bar are strict in every grouping that uses them: an out-of-scope active session is hidden from the list without closing its conversation.

A caller can acquire a disposable reveal of a session row or its archive action for onboarding. The list temporarily includes that session despite ordinary filters and presentation caps, expands its section, and exposes the requested spotlight target. A reveal outside the current Inbox scope fails explicitly without changing the scope. An archive-action reveal also keeps the action visible without hover or focus. A workspace reveal targets the header of the workspace section that contains the session, or the session row when the list is not grouped by workspace. Releasing the reveal restores normal filtering and action visibility without changing the user's saved filters.

## Grouping

### Workspace grouping

User-created groups and workspace sections share a user-managed order below the fixed sections. Workspace capping may initially hide inactive workspaces; search and explicit user promotion reveal them.

While the editor window's new Sessions list is on, core providers retain their complete available inventories, whether or not its workspaces filter (`sessions.list.workspacesFilter.enabled`) is on. The list owns workspace filtering, including comparisons, pending rows, search and filter choices; changing its scope does not remove sessions from the provider catalog. Otherwise, in the legacy Chat list and in remote windows, providers keep provider-side `ISessionsListingScope` filtering. Extensions may independently limit discovery; the list cannot expose sessions an extension does not publish.

Window scope matches the main chat's working folders, or the session's folders while the main chat has none. A session matches when its working directory is in a window folder, or its root or git repository is exactly a window folder, including worktrees. GitHub sessions match the GitHub repositories of the window folders' `origin`. Matching uses only provider metadata and whole resource URIs, so another host's paths do not match local folders. Quick chats have no workspace and are excluded from ordinary folder scope. Scoped lists retain saved ordering for other workspaces and omit comparisons without an in-scope participant.

The optional workspace/environment bar offers the workspaces of the sessions the list includes before the bar's own pick narrows them, not the window-filtered rows. Its workspace pick is an exact URI and environment identity, and No Workspace means an explicitly identified quick chat. Only the Agents window and empty editor windows show the bar, per `SessionsWindowScopeController.isScopeBarWindow` (the one check for the setting's bar and Inbox's bar alike); folder and multi-root editor windows show none and keep their folders as their scope, except in Agents mode, where the window is an Agents-mode window and shows the bar like the Agents window. With the workspaces filter setting on, the bar shows there in every grouping; without it, only in Inbox. The window's Sessions view creates a `SessionsWindowScopeController`, gives it the filters of its bar (`setScopeBarFilters`), and the controller applies the selected workspace to `WorkbenchScope`; All Workspaces sets an explicit undefined scope, so the window is about all workspaces. It scopes the window while the bar is shown, and also, with AI features enabled and not hidden, while a folder or multi-root window is in Agents mode without the bar (`scopesWindow`). Entering Agents mode starts the pick on the window's first folder, else on the folder or `.code-workspace` file an empty window was opened in the mode for, or on All Workspaces in any other empty window. Where the bar will show, the window-level `SessionsAgentsModeStartPick` stores that pick in the window's storage as the window is about to switch, so the lists already open follow it live and the lists the switch or a later view opens start on it, and the window is never scoped to the previous pick first. Going back into the mode after a declined workspace switch (`resumed`) keeps the pick the user made in the mode. Without the bar, the pick is fixed on the window's first folder (`scopePickFixed`): resetting the filters and reloading them keep it, and revealing a session outside it points to the workspaces filter setting instead of asking to reset the scope. In Agents mode the window's folders follow the focused session, so `IWorkspaceFolderRepositories` lists no folders and reads no repositories until the window leaves the mode. Hiding the bar or disposing the view restores ordinary window scope, unless another component has subsequently changed the scope. The workspace and environment pick is stored per window (workspace storage), so each window reopens on its own pick; lists in the same window share it live. The profile-wide pick that earlier builds stored is removed, not migrated, so no window starts on another window's pick. The other list filters stay in profile storage. The editor window's providers and its Sessions lists share one reading of the window's folders and repositories (`IWorkspaceFolderRepositories`).

### Separate groups and workspaces

Workspace grouping has a Separate Groups and Workspaces toggle in the Sessions view's overflow menu, and in the phone's sort and group sheet, shown while workspaces (`sessions.workspaces.enabled`, Insiders only: Stable neither registers the setting nor honors it when written by hand) and AI features are enabled. The choice is profile-local, and every open Sessions view of the profile follows it as it changes; it is off by default; it applies only while workspaces are enabled, and off, workspace grouping lists as described above. A stored choice of the former Workspaces & Groups grouping opens as workspace grouping with the toggle on, also while workspaces are off; otherwise a choice to turn it off stays. The list's agent tool reads and sets it as `separateGroupsAndWorkspaces`, and takes the former grouping's value as workspace grouping with it on. With the toggle on, below Pinned and Chats, a Groups section holds the top-level custom groups, in their user-managed order, and a Workspaces section holds the workspaces, by name; External and archived follow as in other groupings. A session lists under the workspace of its `.code-workspace` file, else under its default folder, also when the file was renamed since. The workspaces service provides a row's name, icon and color; a folder it does not know shows the folder's name, and sessions without a folder list under Unknown, last. The Agents window's own workspaces list even without sessions, saying so, unless a search or scope narrows the list. Both parent sections and every row keep their collapse state. The top-level headers are muted labels with their twistie after the label, shown while hovered, focused or collapsed, and a gap above each but the first; Chats, Groups and Workspaces show no icon, while the group and workspace rows show theirs. A pinned group or workspace row shows only under Pinned and returns to its place when unpinned.

### Repository grouping

Repository grouping places sessions by the GitHub repository of their primary folder, so the sessions of one repository share a section whichever environment runs them. A cloud session names its repository through its workspace; other sessions report it through their Git metadata. Sessions without a GitHub repository keep their workspace section. A section shows its repository's name, adding the owner only when several repository sections share that name.

Repository sections otherwise behave like workspace sections: they share the user-managed order with custom groups, follow the same capping, and nest comparison groups of their repository.

### Date grouping

User-created groups and the date sections share a user-managed order below the fixed sections. The date sections keep their fixed relative order and cannot be dragged, while groups default above them and can move between and below them. Ungrouped sessions follow in the date sections.

### Environment grouping

Environment grouping uses the provider-neutral environment identity, combining sessions across harnesses and workspaces on This Computer, in Cloud, or on the same remote host. Environment sections otherwise follow workspace sections' user-managed ordering and capping rules. Their identities remain stable across display-name changes.

### Inbox grouping

Inbox is an opt-in presentation of the same catalog, classified into Inbox, Working, On hold, and Acknowledged, with archived inventory in Done or Archived according to the normal archive-action wording. Sessions with pull requests ready to merge appear in Inbox. Acknowledged contains explicitly acknowledged items, not automatically excluded older history, and starts collapsed. Desktop and phone use one scrolling tree. Pinned precedes Inbox, which starts expanded but can be collapsed while populated; its empty-state message stays visible when clear. Empty secondary categories are omitted. All categories, including On hold, list sessions directly without workspace or environment subgroups. Nested chats and comparison containers retain their structure. Selection, explicit reveal, search, and programmatic snapshots cover the whole scoped tree; passive selection restoration must not expand a user-collapsed category. Category expansion is persisted by its existing identity.

The workspace and environment pickers above the tree each select All or one value and filter every category, including Pinned and archived sessions. A workspace is an exact workspace URI plus its execution environment, not a display label or repository shared across machines. No Workspace means an explicitly identified quick chat, not metadata still loading. Inbox-only scope does not change the window's scope; the optional all-grouping bar shares these selections and applies its workspace to the window. The pickers replace the environment submenu wherever the bar is shown; ordinary environment exclusions remain saved and apply again outside those presentations. Harness, creating-application, archive and search filters still compose with scope. Creating-application choices follow the selected environment.

Selecting an incompatible environment explicitly resets the workspace to All. Disconnected or temporarily unavailable selections retain their identities and labels, and metadata hydration refreshes matching rows and picker choices. Reset Filters includes both scope selections and its Undo restores them. An empty scoped Inbox explains that no activity matches rather than reporting all work complete. Comparison placement and visible participants follow the scope without changing saved membership.

Inbox is available when `sessions.list.inboxEnabled` and AI features are enabled, in views that support Inbox. Enabling the setting does not change the current presentation. Desktop and phone toggles share the same mode and restore the previous ordinary grouping when switched off. The selected mode and return grouping are profile-local and survive reloads; a missing or unsupported return grouping falls back to the view's ordinary default. Disabling the setting exits Inbox, including when restoring saved state, and re-enabling it does not reopen Inbox. Commands and agent-tool requests share the availability gate; the tool's `grouping: "inbox"` remains a compatible way to enter Inbox when enabled. Pins remain visible above the categories; archived sessions remain separate. Custom memberships, automatic-section placement, and manual ordering are retained but do not determine Inbox placement. Comparison groups remain intact and follow their highest-attention participant. Switching out of Inbox restores ordinary organization.

Selecting Inbox grouping enables Cmd/Ctrl+Enter for Send in Background and adds focus preservation and an Open Session confirmation to explicit background sends from the new-session composer. Existing Alt+Enter behavior and always-background composers remain available in other groupings.

`ISessionsListModelService` owns profile-local triage state. Completed history from before Inbox attention tracking first starts is excluded unless it has an outstanding question, an actionable notification, or is unread and was modified within the last 7 days. This unread exception uses the session's last-modified time, not its last-turn end time. Once admitted, unread history retains its Inbox placement across reading and reloads. Only the explicit Acknowledge action acknowledges current Inbox activity. Opening, selecting, reading, copying, sending messages, accepting edits, approving tools, and other session actions do not acknowledge it; execution state independently determines Working versus Inbox placement. This acknowledgement does not archive, mark read, stop, delete, or close the session. The persisted `done` triage value places explicitly acknowledged sessions in Acknowledged; synthetic historical-completion state remains excluded. The ordinary Archive/Mark as Done action, icon, keyboard shortcut, and archive wording apply in Inbox too; there is no separate dismissal command. New activity or newly observed notification identities return acknowledged sessions to the inbox. Return to Inbox and expired snoozes override initial placement, including after reload. Put on Hold persists until explicit resumption, regardless of new activity or reloads. Timed and until-activity snoozes share the On hold section but expire automatically into the category appropriate to current activity; none of these states pauses execution. Pinning keeps even held sessions visible. New completions are never acknowledged merely because time passes or a pull request merges.

`ISessionAttentionService.sessionAttention` owns notification-based classification and priority independently of list triage decisions. Enabling `sessions.list.inboxEnabled` starts attention tracking independently of the current grouping and sidebar visibility, so entering Inbox presents current attention state. A visible Inbox-mode list can also acquire explicit tracking demand; releasing that demand does not stop tracking while the setting is enabled. The first tracking activation establishes a persisted, profile-local completion cutoff so late-arriving history does not appear as new work. Tracking respects disabled AI.

Inbox categories have fixed order; rows prioritize the shared notification priority and then the selected created-time or updated-time ordering. Inbox remembers its sorting separately from the other groupings and defaults to updated time, the time its rows show; the other groupings keep their own sorting, which defaults to created time. When sorted by updated time, `sessions.list.inboxPriorityOrder` defaults to giving priority a head start instead of strict precedence: sessions waiting for input always sort first; any other Now session sorts as if updated a day later and a Next session as if updated two hours later, so an old notification such as stale review comments does not stay above recent activity. Its `strict` value, and sorting by created time, list higher priorities first whatever their age. Unless explicitly triaged, a session stays in Working while its aggregate status or any unarchived, user-visible, non-tool chat is working, even when another chat has completed, needs input, has failed, or has an attention notification. Session drops can pin, archive, put on hold, or resume into the category determined by current activity. They do not change saved custom-group membership or manual ordering, and comparison participants cannot be moved individually. Provider-owned nested chat moves are unchanged.

### Nested custom groups

User-created groups form a tree without a depth limit. In every grouping mode, only top-level groups take part in the order above; a group lists its child groups and active automatic sections in a shared user-managed order above its own sessions. Actions on a group's sessions, such as marking them done, include its subgroups and currently nested sections. Deleting a group deletes its subgroups, ungroups their explicit session members, and returns their automatic sections to the top level; undo restores section placements unless they have since moved to another group.

A comparison is one sortable entry alongside ordinary sessions, in its automatic section or an explicitly chosen custom group. Its creation time is the comparison's creation time; its updated time is the latest participant update. Manual sort keys are stored under the comparison group's section identity, independently for each ordering mode. Comparison membership and participant display order remain comparison-owned: moving the parent never regroups or reorders individual participants. A comparison cannot hold subgroups.

Outside Inbox, an agent-created comparison without an explicit custom-group placement appears beneath its initiating chat's session when that session has a rendered, unarchived row. This is presentation only: participants remain independent sessions, and comparison lifecycle and bulk actions do not become operations on the caller. If the caller is unavailable, filtered out, or capped, the comparison keeps its ordinary placement. Inbox continues to place it by participant attention state.

A workspace, repository, or environment section can belong to one custom group at any depth. This places the section, not its sessions, in that group: future matching sessions follow it, and higher-precedence placements remain unchanged. Section placement is remembered independently for each grouping mode, including the workspace fallback in Repository mode, and only applies in that mode. Nested sections do not consume the top-level Recent section limit, while their own session limits still apply. Temporarily empty sections retain their parents and child order without rendering an empty automatic header.

A custom group (other than a comparison) or a workspace, repository, or environment section can be pinned. A pinned header renders, with its contents, at the top of the Pinned section in pin order, instead of in its parent group or the top-level order, and is not capped behind "+N more". Pinning places the header, not its sessions, and keeps its parent and manual position, so unpinning returns it there; moving a pinned header elsewhere unpins it. Section pins are remembered independently for each grouping mode, like section placement. Inbox ignores header pins.

### Quick chats

Quick chats are identified through `ISession.isQuickChat`, not by checking for an absent workspace. They remain session rows; the list never exposes `IChat` objects as top-level rows.

A quick chat can have nested chats like any session whose provider supports multiple chats, and chats move into and out of quick chats; the provider's per-chat movability decides, never the quick-chat flag. Where the grouping has a chats section, a quick chat stays in it even when it holds chats that brought a folder of their own: those chat rows show their folder, and its scratch-folder chats show none.

New Nested Session opens the New Session composer for a nested chat of any session, without the agent (harness) and environment pickers: the nested chat uses the session's agent, provider and host. The folder picker lists folders like the New Session workspace picker (folder name, then its parent folder): it preselects the session's folder, or No Workspace in a session without one, and offers the session's folder, recent folders of the provider, No Workspace, then the provider's browse actions and Open Folder… for a provider on this computer. Folders of the session's other chats are not offered. When the session's folder no longer exists, No Workspace is preselected and the trigger says why; only a definite "not found" counts (a host that can't tell keeps the session folder), and a send waits for that check. Scratch folders, including a quick chat's own, are never offered as folders; the host refuses one. A picked folder joins the session's folders for that chat; No Workspace gives the chat its own scratch folder, also in a workspace session, where it shows no folder. For a Git folder, New Worktree and the branch picker give the chat its own worktree from the picked branch. An agent without multiple working directories offers only the session's folder (No Workspace in a session without one). The choice applies when the first request is sent, to the untitled chat the composer opened with, so the nested session stays one chat: an unchanged default leaves it as it is; otherwise the host gives it the chosen workspace before the request, and refuses (leaving the chat as it was) once the chat has a turn. Hosts that don't advertise `vscode.createChatWorkspace` keep the composer without workspace pickers.

### Archived sessions

Archiving removes custom-group membership. Restoring a session does not restore its former membership, except when undoing an archive from the list's Undo notice: that operation restores the captured membership if the group still exists. User-facing archive terminology may vary, but the underlying archived state and placement rule do not.

The archived section lists its sessions and standalone archived chats by update time, most recent first, whatever the list's sorting and without manual sort keys. Agent Host providers count archiving and restoring a session or chat as an update, so their most recently archived items come first.

Providers may defer archived inventory until the archived section is expanded. Showing archived items in the filter exposes the section even without cached rows, but does not itself request inventory. The list acquires management-owned discovery demand while that section is expanded and visible; collapsing or hiding it releases demand without discarding cached history. Local tree refreshes do not refresh provider inventory.

### Deleted sessions

Providers can't restore deleted sessions, so deleting sessions from the list is a provisional change (see [Undo](#undo)): `ISessionsListModelService` leaves them out of the list and the window stops showing them, without Reopen Closed Chat or Session bringing them back, and the management service deletes them only once Undo is no longer offered. Undo lists them again without involving the provider. Where Undo can't be offered, such as in the web, the sessions are deleted right away, and the confirmation says that it can't be undone.

## Undo

`ISessionsListUndoService` offers Undo for changes made from the list, in the notice of the window's Sessions view (the most recently rendered one that is visible, if there are several), which presents it. A change joins the notice that offers to undo changes of the same kind, which then counts them all, restarts its countdown, and undoes all of them, latest first, also where they changed the same sessions; a change of another kind replaces the notice, ending Undo for the changes it offered. A change that can't be reverted once made stays provisional while Undo is offered for it, and completes once Undo no longer is: when its notice expires, is dismissed or replaced, its Sessions view goes away, or the window closes, which waits for it. The web can't wait as a page unloads, and leaving the page may be cancelled, so there such a change completes right away instead. Without a visible Sessions view, such as one that is collapsed or in a hidden sidebar, a change completes right away; and the notice's countdown pauses while its view is hidden, so that Undo doesn't run out where the user can't reach it. Callers that tell the user beforehand whether Undo is offered, such as in a confirmation, ask `canOfferUndo`.

## Durable user intent

Pin, group, ordering, and automation listing state survives temporary provider-catalog removal. Providers may transiently publish incomplete catalogs while reconnecting or hydrating, so `onDidChangeSessions.removed` is not proof of deletion.

List-owned state is removed only when:

- the management service reports definitive deletion;
- archiving invalidates group membership;
- the user explicitly changes or removes the state.

Stale entries that match no current session are inert and may be compacted by their owning service.

A new session joins the custom group its draft's owner chose. The main window's New Session composer keeps one pending group, such as from New Session on a group. A composer with a draft slot of its own, such as a chat window's, keeps the group of the session it was opened from for its slot (`ISessionGroupsService.setDraftSlotGroup`), and never takes the main composer's pending group. A slot's intent belongs to its owner, not to one draft: it applies to every send of the slot until its registration (the disposable `setDraftSlotGroup` returns) is disposed. Each accepted request copies it into an association of its own with the accepted session, which becomes membership once that session starts and is dropped when the request ends without starting it; the slot's intent stays as it is either way.

## Sorting and filtering

The list supports created-time and updated-time sorting. Manual ordering stores list-owned sort keys for each mode without changing provider timestamps.

With `sessions.list.filterChips.enabled` on desktop, the Agents window and the editor's Chat Sessions list show rounded workspace and environment pills on the left of a separate row. Filter Sessions and Find Session align with the title actions on the right, and the pills truncate first when space is tight. Each pill shows the current value and opens its picker, where users can also clear the selection. In a folder window entering Agents mode, the workspace pick starts on the window's folder but stays editable, even when the workspaces filter setting is off. Filter Sessions is highlighted when a filter other than the workspace or environment is active. Find replaces only that row and leaves active filters applied; Escape restores the row and returns focus to Find Session. The Grouping menu shows Group By and Order By sections, with inline ordering choices and a separate, untitled group for view options.

Filters compose across harness, environment, creating application within each environment, and archive state. Providers apply External visibility before publishing their catalogs; list filters further narrow those catalogs. Application options come from the current catalog before list filtering, including cached sessions from disconnected environments. Environment and application preferences use stable identifiers, not mutable display names, and survive an option's disappearance. The retired persisted Show Automation Runs filter migrates to the automation listing setting: an enabled filter sets it to always where its effective value is defined. The filter's stored value is removed once the setting lists every run, the filter was off, a policy sets the value, or the user changes the setting after a failed write; until then, a later launch retries the write.

The archived filter governs both archived sessions and archived nested chats; there is no per-session archive-visibility override. The agent host filter scopes to every provider the selected host entry covers, which is more than one when that entry groups several hosts and none while such a group is empty. Searching shows the sessions whose title, chat titles, location, group, branch, pull requests, or remote host contain every word of the query, in any order, ignoring case and accents; a session's nested chats show when their title contains a word. A search bypasses presentation capping and expands the rows that hold its results without persisting that expansion, and the rows return to their previous collapse state when it ends.

## Drag and drop

Drag and drop changes only list-owned presentation state, archives or restores sessions through the owning services, or opens sessions through the appropriate service.

A session drop resolves to a destination placement: Pinned, a custom group, an ungrouped section, or Archived. Moving sessions into a placement applies only the state that placement precedence reads: it archives or restores, pins or unpins, and joins or leaves a custom group as needed. A session may enter an ungrouped section only if that is the section it renders in when ungrouped.

- sessions may reorder within valid sections and move into Pinned, a custom group, or their own ungrouped section, which unpins or ungroups them as needed;
- dropping sessions on the archived section archives them with an undo affordance; dropping archived sessions elsewhere restores them;
- date sections derive from the sort key, so dropping on a date section header places sessions at the top of that section, and dropping below the last row places non-archived sessions at the end of the date sections; because date grouping also promotes recently updated sessions and caps Recent, a drop into a date section is offered only when the sessions will render in that section;
- dropping a session on a nested chat row places it after that chat's session;
- a session moved under another session, by dropping it or with Move to Session..., shows as a nested chat of that session as soon as the move starts, rather than once its provider reports the move, which can first load the whole session. The row opens the moved session and offers no other actions until the move ends, and the session shows where it was again if the provider refuses the move or it fails;
- nested chats render in their provider's order (by update time under updated-time sorting); the list never stores an order of its own for them. When moving chats by drag and drop is on and the provider can move a chat, the chat may move to another or a new session, and the provider moves it. Only under Ordering: Created, which shows the provider's order, may it also reorder within its session, by dragging or with Move Up and Move Down, and a drop on a nested row of another session is placed before or after that row. Under Ordering: Updated the rows are not in that order, so these are not offered (no reorder drop feedback, no Move Up and Move Down menu items, and the shortcut does nothing), and a drop on a nested row of another session appends to that session, as a drop on its row does. No move asks for confirmation first. A nested chat the provider can't move, or several nested chats together, can't be dropped, and Move Up and Move Down are unavailable for it;
- user groups and workspace, repository, or environment sections may reorder where the grouping mode allows, move into custom groups, and return to the top level; a user group never moves into itself or one of its subgroups;
- dropping sessions on the Sessions grid opens them through `ISessionsService`.

Archived sections keep a fixed order. Comparison parents can reorder alongside sessions and move into or out of custom groups; comparison participant membership cannot change by dragging. Multi-selection preserves relative order.

## Agent tools

The `readSessionsList` and `organizeSessionsList` client tools let an agent read and change the list as the user can. Reading reports the view options and the composed tree, including rows and sections that capping hides, using stable header ids (section ids, and `group:<id>` for custom groups) and session ids. Changes go through `SessionsList` and `SessionsView` rather than directly through the owning services, so they follow the same placement precedence, validity rules, and undo affordances as drag and drop and the list's actions. The tools exist only in the Agents window, form the `vscodeSessionsList` client tool set, and are deferred behind tool search on agent hosts.

## Reactive presentation

Rows derive title, status, workspace, changes, capabilities, and quick-chat identity from session observables. Renderers must support tree virtualization: reusing a row template for another session must not retain stale state, animations, hovers, or disposables.

Row renderers use tree-supported row classes and APIs rather than traversing tree-owned DOM structure.

Session facades may expose catalog-backed peer-chat identities, titles, interactivity, and status before detailed chat state is loaded. Rendering a virtualized peer-chat row requests provider-neutral chat hydration through `ISessionsManagementService`; collapsed and offscreen sessions therefore do not require eager per-session state loading.

A collapsed session row uses the provider's aggregate status without inspecting individual chat statuses. When expanded, the parent row represents the main chat and visible side chats, while peer rows represent their own chats.

While side chats show in the main window's side pane (`ISideChatPlacementService.inSidePane`), the list does not list them below their sessions, as their own rows or in the Done section. The provider's aggregate status and read state of a collapsed session row still include them.

## Persistence

List presentation state is profile-scoped, kept in the storage of the window's own profile: the editor window's Sessions view does not share it with the Agents window. User state, which Settings Sync roams across devices with UI State, includes grouping, sorting, filtering, section and nested-session collapse, the show more or show less choice of each capped workspace, repository, or environment section, the Chats section, pins, automation sessions shown in the list, and manual sort keys. Custom groups with their appearance, nesting, membership, automatic-section parents and mixed child order, the top-level section order, and sessions left out of the list while their canvas is in the sidebar are machine state that stays on the device, because they refer to sessions, sections, or sidebar pins that are specific to it. They were user state before, so until a device holds groups or an order the user made, or adopted the previously synced value, loading adopts that value once it holds groups or an order, also when Settings Sync downloads it later. Sessions that this device or the synced value left ungrouped stay ungrouped, also before the device adopts anything, so they do not join the group of the session that created them. The synced value stays in place for older builds. A nested session starts expanded, and the user's later collapse or expansion choice persists across list and window recreation. Storage keys are private implementation details; other components change list state through the owning service API.

Pinned canvases are not list state: their rows mirror `IPinnedCanvasService`, which persists them per workspace. Like Automations, they appear in the separate navigation list when it is shown, and otherwise directly below Automations in the sessions tree; they are absent while there are no pins. With `sessions.list.canvasesSection` enabled, they are instead listed under a Canvases header that follows Automations while chat and canvases are enabled. In the separate navigation list, the header and its pins are rows of that list, and choosing the header runs **New Canvas...**; otherwise the Canvases section is a collapsible section of the sessions tree that shows a placeholder while nothing is pinned. Its **New Canvas...** header action starts a session with a canvas (see `SESSIONS.md`) and pins that canvas. It lists the canvases of a canvas draft (see `SESSIONS.md`), so no chat is needed first, and shows the ones `ISessionCanvasCatalogService` remembers from the previous listing while the draft lists them. A session it starts is left out of the Sessions list from the start, so it never flickers there, and is reached through its canvas; when its canvas cannot be pinned, the session is listed and shown instead. It is listed once the user sends a message in it, or once none of its canvases is pinned while it is not done, such as when its last canvas is removed from the sidebar, closed while it is still working, or when a pending archive is rejected or a confirmed archive is undone; a session whose archive is confirmed stays left out. While canvases are disabled (`chat.canvases.enabled`), this exclusion is suspended without discarding the stored state, so backing sessions remain reachable in the Sessions list. The context menu of a pin and the canvas page offer **Show in Sessions List** and **Hide from Sessions List** for the pin's session, and a listed session with a pinned canvas offers **Hide from Sessions List**, which a message does not undo. This listing is client-side list state keyed by session, which follows a session replaced under another ID.

## Change policy

Update this specification only when placement precedence, state ownership, or a cross-surface list invariant changes. Express concrete row behavior, menu enablement, picker flows, and regressions in focused tests instead.

## Related specifications

- [Sessions architecture](SESSIONS.md)
- [Layout](LAYOUT.md)
- [Mobile](MOBILE.md)
