# Agents Window layout

> **Specification change gate:** Do not update this document for layout bug fixes, styling, dimensions, or action placement. Update it only when part ownership, workbench topology, or a cross-part contract intentionally changes.

## Scope

The Agents Window uses a Sessions-owned workbench layout optimized for agent work. This specification defines stable part ownership, composition, and presentation modes. Session/chat capture and restoration are owned by [LAYOUT_CONTROLLER.md](LAYOUT_CONTROLLER.md).

Exact dimensions, styling, action placement, and regression behavior belong in code, design tokens, component fixtures, and focused tests.

## Workbench topology

Startup selects one of two concrete workbenches: `DesktopWorkbench` for every
non-phone window, and `MobileWorkbench` for mobile web windows below the phone
breakpoint. `Workbench` contains only their shared layout mechanics and is not
instantiated directly.

`sessions.experimental.layoutScope` is an experimental window setting
with modes `session-shared`, `chat-shared`, and `chat` (default). Both enabled modes
keep ordinary editors and the selected bottom-panel view owned by
the focused chat. `chat-shared` keeps Editor/Details composition and bottom-panel
visibility shared across all existing workspace chats in the window;
`chat` also scopes that visibility to the focused chat while only one chat
surface is shown. With multiple simultaneously shown chat surfaces, whether
they are split within one session or belong to several sessions, side-pane and
bottom-panel visibility stay window-global so focus
changes do not move the layout. The mode changes
only after manual reload, without a reload notification. There is no boolean
compatibility for this unreleased setting. The concrete workbench
selection remains fixed at startup. If a desktop window enters a runtime phone
viewport, experimental layout suspends without discarding layout state; returning
to desktop resumes the focused owner. Terminal behavior is unchanged in all modes.
Startup phone windows retain the existing mobile behavior.

```text
Title bar
Content
├── Window Stack Bar column (desktop, while the window is in a window stack)
├── Sidebar
├── Main region
│   ├── Sessions Part | Editor | Auxiliary Bar | Custom View Grid
│   └── Panel
└── Session Activity Bar column (desktop)
```

The workbench omits the standard Activity Bar, Status Bar, and Banner. Part positions are fixed by the Agents Window rather than user settings.

| Part | Ownership |
|------|-----------|
| Title bar | Window navigation and window-scoped actions |
| Sidebar | Sessions list and Sessions-owned sidebar views |
| Sessions Part | One or more visible session surfaces |
| Editor | File, browser, diff, and other editor inputs |
| Auxiliary Bar | Session details such as changes and files |
| Panel | Terminal and other panel views |
| Custom View Grid | Contributed views that replace session content and keep the desktop bottom Panel |
| Session Activity Bar column | The active chat's Session Activity Bar; a fixed-width grid view, not a part, shown only while that strip is in it |
| Window Stack Bar column | The bar of the window's window stack (`window.stackWindows`), which switches between the Agents window and editor windows sharing one window; a fixed-width grid view, not a part, at the left edge below the title bar, where editor windows show the same bar over the top of their activity bar |

When window stacking is enabled, the chat headers can switch between layouts for supported saved chats and drafts in a single local folder. Expanding Chat uses the editor's existing maximize layout before revealing Agents with its sessions list open. Switching back collapses the sessions list and shows the selected session's folder in the editor. A window of the stack that already has that folder shows it; otherwise the original editor shows the folder in place under its own workspace id, as Agents mode does, so the stack's bar doesn't change. That editor shows its own folder again when a session of its folder switches back, or when it enters Agents mode. A supported saved chat opens beside the editor area; an unsent Agents draft stays in Agents. The temporary layout changes are restored after the handoff so they do not carry over to ordinary window-stack navigation.

### Chat windows

A chat window shows the Agents window's title bar as its first row, across the full width of the window from edge to edge, in every layout mode and whatever its parts show, at the main window's title bar height for the current density, including under a native OS title bar. The grid keeps the row's room as its first, pinned row inside the window's outer insets, which the cards and the strip keep; the title bar lies over that row across the whole window, so its window controls reach the window's corners as in the main window. It is created with the window's services, so its command center and session actions act on the window's active chat and its session; a session picked from its command center opens as a tab of that window. Main-window navigation (the sessions list toggle, Back/Forward, and New Session) and app-wide items (account and status, update, and remote connections) stay in the main window's title bar; the chat window's title bar adds the window's layout actions. The session header of a chat is in the chat's card, as in the main window, and hides while the chat shows only its input in Stacked mode.

### Window canvases

Built-in native canvases, including Inbox, open as singleton tabs in the Editor rather than replacing the Sessions Part with a custom view. Their definitions and live content belong to `IWindowCanvasService`, not to an agent, session, or chat. The existing Canvas menus expose both native window canvases and provider-owned browser canvases; provider canvases retain their existing ownership and permission model.

Window-canvas content survives tab hiding and session working-set replacement. The service persists which registered canvases are open independently of session working sets, reopens them without taking focus after a working-set restore, and respects the layout's editor visibility. Explicitly closing a tab releases its content and removes it from restoration. Removing a definition (including disabling Inbox or hiding AI) closes its tab and prevents restoration. Inbox's existing session actions, embedded composers, accessibility help, and accessible view remain owned by Inbox.

The Sessions Part contains its own nested two-dimensional split grid. Its leaves are not workbench editor groups, nor the chat groups inside an individual session.

## Grid behavior

The main workbench grid is non-proportional. The Sessions Part is the flexible surface that absorbs container resize and part-visibility deltas. The Sidebar, Editor, Auxiliary Bar, and Panel preserve user-established sizes within their constraints.

At most one high-priority surface is visible in the main horizontal chain: normally the Sessions Part, or the Custom View Grid while a custom view is active. This prevents fixed side parts from absorbing general window resize.

The desktop presentation may place the Auxiliary Bar inside the Editor's grid node. Consumers must distinguish the actual Editor content area from the shared grid node when interpreting visibility or size.

Part sizes and split geometry remain shared window state in chat-specific mode.
The layout service exposes side-pane composition capture/restoration separately
from geometry: restoring a chat's Editor/Details combination or reopening its
last-open combination must not restore an old width or treat a closed grid node's
zero width as a user resize.

The desktop Panel supports two profile-scoped alignments. The default justified alignment places it below the Sessions Part and side pane, preserving the original spanning layout. Center alignment places it below the Sessions Part only, allowing the side pane to use the full content height. Switching alignment reparents the existing grid views without changing panel height or side-pane width. The mobile presentation keeps the justified topology.

The experimental `sessions.experimental.detailsPosition` setting places Details to the left or right of, above, or below editor content within the desktop side pane. The side pane stays beside the Sessions Part, and the workbench grid and Panel alignment do not change. Tabs remain full-width; the editor header follows horizontal content insets and stays above the vertically stacked Editor/Details composition. Left and right positions share the remembered detail width. Detail width and height are remembered independently as window geometry, not session/chat state.

With `sessions.experimental.floatingDetails`, the same Details part overlays visible editor content without reserving editor width or height. Floating presentation takes precedence over the docked detail position without discarding that preference. Existing Details visibility controls whether the floating widget is present. Within that visible widget, the editor part owns transient collapsed, hover/focus-preview, and pinned-open states; these do not write session/chat visibility profiles. The compact widget previews on hover or keyboard focus. Pointer exit schedules a brief dismissal that is canceled on re-entry, focus, pinning, or disposal. An item opening from the view dismisses an unpinned preview immediately; folder expansion does not. The pin control keeps the view open across selections. Unpinning a hovered or focused view returns to preview without collapsing, changing geometry, or moving focus; the normal preview dismissal rules then resume. Escape collapses and returns focus to the editor. Explicit view-focus commands reveal and pin the content before focusing its tree. Expanded width and the saved height limit remain independent of the compact widget's size. Views that expose an intrinsic height shrink to fit their contents and grow only to that limit; other views retain manual sizing. Floating presentation temporarily relaxes view body minimums and restores them when docking or hiding the widget. Content changes do not overwrite saved geometry preferences. When no editor content is visible, Details retain their full-pane presentation. These desktop options do not change the startup phone workbench.

## Sessions Part

The Sessions Part is a frame with exchangeable content. The frame (`vs/workbench/browser/parts/sessions/sessionsPart.ts`) owns the card, its sizing, the progress bar and part visibility. The window names the kind of content it shows; the frame creates that content from `SessionsPartContentRegistry`, renders and lays it out, and disposes it with itself. The frame depends on no session model or chat code. The Agents Window registers its session grid (`SessionsGridContent` in `vs/workbench/contrib/sessions`) from `vs/sessions/browser/parts/sessionsPartContent.registration.ts`; another window registers its own content kind from its own registration module. The content, not the frame, owns the nested grid and binds its leaves to the panes it shows.

Each pane of the grid has one Sessions-owned view. The view presents the chat its pane shows of the pane's session, the provider's session object, and scopes commands, menus, and context keys to that session.

New-session views may opt into `preserveOnSessionCleared` to retain their composer when a draft is cleared to the empty slot. The host preserves that view's input, picker state, and focus rather than constructing a replacement that could restore an automatic workspace; other views keep the default replacement lifecycle.

A child chat may also occupy a standalone leaf in the outer grid. The view service owns this placement as a detached pane of the grid (`ISessionGridPane` of kind `Detached`), which shows that chat of the provider's session object, with unchanged session identity and provider ownership; the parent's slot excludes that chat while its standalone leaf is present. These leaves remain usable without a visible parent pane: closing the parent pane preserves its standalone children, and opening or focusing a standalone child does not reopen the parent. Focus selects the represented chat, and closing or reattaching its pane does not close the owning session. Provider removal still removes all leaves belonging to that session. Outer-grid persistence binds these leaves by both session resource and chat resource and supports layouts containing only child leaves.

Chat-tab presentation is a property of the session view, not of the action that opened a chat. The view observes its configuration directly and consistently applies either tabbed or session-view presentation to every chat, including restored chats and chats opened through navigation or external entry points.

In the side-by-side single-chat presentation, pinning a chat header keeps that chat visible while new chats reuse an unpinned group. If every visible group is pinned, opening another chat creates a group; chat pins persist with the chat-grid layout.

`ISessionsService` owns:

- visible-session identity and order;
- the active visible session;
- which chat is active in each session;
- restoration of the visible arrangement.

The Sessions Part renders that model. It does not create a second active-session store. Stable slot identities belong to the visible-session model; ordinary replacement transfers the slot to the new session. Retained sessions keep their views and live chat widgets across movement, reordering, and arrangement changes.

Opening, closing, and directional insertion or movement operate through `ISessionsService`. The part's session grid content owns the canonical split geometry and user sash sizes, using the shared grid primitive. Maximization and phone presentation project a single live view without changing that geometry. Ordinary structural edits preserve unaffected branches and sizes. Balanced tiling is an explicit arrangement operation over this grid, not a persistent mode or a comparison-specific layout.

The Sessions grid commits leaf container geometry before laying out their descendants through `ISessionGridView`. Explicit layout, structural changes, and presentation transitions finish both phases synchronously, before restoring focus. Allocations delivered directly by the shared grid during a sash gesture share one cancellable animation-frame flush owned by the Sessions grid; they use the latest dimensions and never wait for the gesture to end. Removed views cannot receive pending layout work.

`ISessionsService` persists a versioned geometry snapshot separately from per-session chat state. Saved leaf bindings restore created sessions, the empty composer, active selection, pins, and maximization; untitled provider drafts are not recreated. Legacy ordered-session state remains readable. Restoration projects the saved topology onto available sessions and retains existing views when delayed providers arrive. Explicit navigation or grid interaction supersedes pending restoration.

Session geometry does not determine Editor, Details, or other side-pane visibility policy. That policy remains with the layout controllers.

## Editor presentation

All non-phone Agents windows use the desktop detail layout. Phone viewports use the dedicated mobile presentation.

The Editor and Auxiliary Bar compose one side pane next to the active session. Editor tabs choose either editor content or a details view while the layout coordinators preserve one coherent visibility model.

The main Editor supports exactly one editor group. Its shared multiple-group capability is disabled, which removes editor split/grid commands, keybindings, menus, and split drop targets; the part also rejects group creation and multi-group layout requests from open-to-side and programmatic paths. The independent chat grid remains supported.

With experimental desktop ownership active, this singleton Editor, Details, and
bottom Panel project the focused chat's ordinary working set, active editor,
composition, panel visibility, and selected panel view. When multiple chat
surfaces are shown, the focused chat still owns content and remembered visibility, but
current side-pane and bottom-panel visibility remain window-global. Multiple
visible sessions or chat groups do not create additional editor/detail/panel owners.
Sidebar visibility and all geometry remain window-owned. Managed tabs remain
lifecycle-owned and do not reveal hidden panes during restoration. Transient
Quick Chat side-pane behavior is unchanged.

The durable state and transition catalog lives in [DESKTOP.md](DESKTOP.md). Implementation behavior is covered by the layout-controller and desktop strategy tests.

Editors must be opened through `IEditorService`. Sessions-specific presentation must not bypass editor service behavior by opening directly on an editor group.

Chat input status-pill composition is owned by the shared workbench `ChatInputPills` and `StandardChatInputPillSources` components. The Agents Window and Agent Host editor/panel surfaces supply observable data adapters and their allowed pill kinds only; ordering, per-kind presentation, visibility, context menus, keyboard behavior, compact layout, and lifecycle rendering must not be reimplemented per surface. Per-kind visibility preferences belong to `ISessionChatPillVisibilityService`; data adapters apply them before supplying pill data and option actions to the shared renderer.

Session providers register internal per-session directories as resource label homes. URI labels render as `<home label>/<relative path>`, and breadcrumbs render the same home label as their root segment. Without a matching home formatter, existing URI-label and breadcrumb behavior is unchanged.

## Custom views

`ICustomViewService` owns the active contributed view.

A custom view is mutually exclusive with the Sessions Part, grid Editor, and Auxiliary Bar. On the desktop layout every custom view keeps the bottom Panel; on the phone layout it also replaces the Panel. Each custom-view opening starts with the Panel hidden, and the custom view shows no Panel toggle: only commands and keybindings open it. Its transient panel visibility is independent of the covered session's desired visibility, which is restored when the custom view closes. The title bar and Sidebar remain available. Covered parts retain desired visibility separately from effective grid visibility so their state can be restored when the custom view closes.

`SessionsTerminalContribution` isolates interactive panel terminals by custom-view identity while a custom view is active. Session terminals are hidden rather than reused by the custom view; custom-view terminals stay alive but are hidden when leaving it and cannot be adopted by a session, even with the same working directory. Returning to that custom view in the same window restores its terminals without opening the Panel. Terminal creation still uses the local user-home default, and session terminal routing resumes when the custom view closes. Tool terminals and terminals shown in chat windows retain their existing ownership.

Inbox projects constituent notifications into exclusive session workflow tabs. Hold and occurrence-scoped Done state belong to Inbox, not the provider runtime or the session's archived state. Selecting a row previews evidence without marking the session read. Opening the full session clears completion notifications through the existing read state, but outstanding questions, approvals, CI failures, and review requests remain independent.

Inbox owns one composer region anchored outside its list and evidence scroll areas. It retains the existing new-session and input-only chat views, showing only the one matching the selected conversation or new-session mode. Selection does not change the active Sessions grid. Closing evidence, New Session, or the selected row leaving its workflow tab resets the composer to new-session mode; completion of an older action cannot clear a newer selection. Questions and confirmations belong to evidence, not the collapsed rows or a second composer.

Inbox evidence is scoped to the selected row's exact conversation, independently of the active Sessions grid. Its recorded artifacts retain conversation provenance; command and image-tool results belong to the notification's pending request, or the latest request for other notifications. Visible rows request cached AI action titles while retaining the actual session title separately. The selected row can show a richer Agent interpretation, with empty sections and fallback placeholders hidden. Interpretation may summarize relevant recorded command results and cite their output sources, but raw terminal output remains in the terminal or chat response. Changed files remain in the Changes view rather than the evidence pane. Model interpretation is separate from recorded evidence and is not independent verification. An explicitly selected extension canvas uses the existing canvas definitions and provider operations, but owns a disposable desktop-native presentation rather than borrowing an editor's model or changing the active session. Hiding or disposing that presentation does not close the provider's canvas. Canvas editors do not auto-reveal while Inbox covers the Sessions grid.

Explicit session and chat open actions dismiss the active custom view. Reactive fallback opens driven by session or chat lifecycle changes preserve the custom view while reconciling the hidden Sessions grid. On phone layouts, custom views participate in mobile navigation so platform back navigation dismisses them.

Custom views may handle an unparameterized New Session action through their descriptor and host the shared new-session composer. Such composers bind to the model's pending draft and prepare it with `preserveCustomView`, retaining workspace trust checks without changing the hidden Sessions grid or navigation. Opening or restoring Inbox does not cancel startup restoration; only an explicit New Session action may cancel it. Workspace and agent selection must not dismiss their host. Parameterized New Session actions, including opening to the side or supplying a prompt, retain normal session navigation.

Content-sized composer hosts measure and observe `AbstractChatView.inputContentElement` rather than querying the hosted widget's DOM structure. The element remains owned by the view and must not be reparented. Input-only chat views retain the editor's intrinsic height limit instead of deriving it from the host's previous content height; full conversation and standalone New Session layouts are unchanged.

Back and Forward history records each opening of a custom view. A view that shows one of several items, such as the pinned canvas page, names the item as the opening's `state`; history reopens the view with that state. Through `acceptsState`, the view declines states it can no longer show, which history then skips.

## Session-scoped actions

UI acts on the session and chat of the session host it is in (see [Session hosts](SESSIONS.md#session-hosts)). A window, pane, or Changes view of its own provides its host through a child instantiation service, and the Changes view and the title bar session actions read their session from it. Each host binds the session action context keys on its own scoped context key service (`bindSessionActionContextKeys`). Session action commands resolve their target with `resolveSessionCommandTarget`: the session or host their menu passes, else the focused host for keybindings and the Command Palette.

## Part lifecycle

The workbench:

1. creates the fixed grid and part instances;
2. restores persisted workbench part sizes and visibility;
3. starts the applicable layout controller;
4. reacts to visible-session, editor, and contributed-view state;
5. persists state through the owning services during shutdown.

Part instances and listeners are disposables. Repeatedly created per-session or per-view state is owned by a scoped disposable store.

## Layout-controller boundary

Layout controllers translate session and focused-chat activation into part capture and restoration. They do not own session/chat identity or the visible-session model. Experimental owner and presentation snapshots guard asynchronous restoration; terminal process ownership remains in the terminal contribution, not in layout records.

Mobile and desktop presentations intentionally use different strategies where their compositions differ. Shared behavior belongs in the base controller; presentation-specific behavior stays in the relevant controller or strategy.

See [LAYOUT_CONTROLLER.md](LAYOUT_CONTROLLER.md) for rule tags, persistence, and test ownership.

## Mobile boundary

Phone layouts replace selected parts and pickers with mobile subclasses while preserving the same service and provider contracts. Mobile composition and navigation are specified in [MOBILE.md](MOBILE.md).

## Contributions and loading

Layout contributions register through the appropriate `sessions.*.main.ts` entry point. Shared workbench code should change only when the capability is useful outside the Agents Window; Sessions-specific policy stays under `vs/sessions`.

## Change policy

Update this specification only when part ownership, grid topology, presentation families, or a cross-part invariant changes. Do not update it for:

- pixel values, styling, icons, or action placement;
- individual view or editor behavior;
- bug narratives and rejected implementations;
- per-session restoration scenarios already owned by controller rules and tests.

## Related specifications

- [Documentation index](README.md)
- [Sessions architecture](SESSIONS.md)
- [Layout controllers](LAYOUT_CONTROLLER.md)
- [Desktop scenarios](DESKTOP.md)
- [Mobile layout](MOBILE.md)
