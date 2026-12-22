# Mobile Agents Window architecture

> **Specification change gate:** Do not update this document for responsive bug fixes, control behavior, styling, or unfinished work. Update it only when mobile composition, navigation ownership, or the adaptation contract changes.

## Scope

The phone layout adapts the Agents Window to a narrow, touch-first viewport without creating a separate session, provider, or command model.

This specification defines stable mobile composition and ownership. Exact dimensions, touch targets, styling, picker contents, and individual feature availability belong in code, design tokens, component fixtures, and tests.

## Core principle

Mobile components are presentation adapters over shared Sessions services. They may replace a desktop part, picker, or editor presentation, but must preserve provider-neutral session identity, scoped context, and command semantics.

Alternative web entry points supply a workbench factory and select concrete presentations at startup. Shared contracts do not import their default implementations or choose a mobile fallback. Concrete replacements and their styles belong to the entry that selects them.

Shared session implementations live in `vs/workbench` and do not register themselves. Entries load the common session-service registrations and their own presentation registrations separately. Importing an implementation is not sufficient to activate its service or contribution.

Features omitted by an entry must not become required dependencies of shared views. The selecting entry supplies optional presentation hooks; omission creates no feature controller, listeners, or UI. Required shared services, such as editor working sets and session state, still use their real implementations.

For starting browser sessions, each entry registers its `ISessionRepositoryPicker` implementation. Providers call that required service without selecting or importing a picker implementation; authentication, cancellation, and repository validation remain provider-owned. The regular entry registers the existing quick picker, while the experimental mobile entry registers its repository sheet.

The mobile new-session presentation can route workspace search directly to the selected host's repository picker or folder list. The workspace picker supplies only that target's recents and cancels the interaction when the target changes; the provider still resolves the selection. For an empty repository search, recent picks take precedence over repositories from already-cached sessions. Reading these suggestions must not refresh session history or connect to a host.

`IChatViewFactory` supplies composer options, including editor metrics and new-session chrome. These options are forwarded to new-session, nested-chat, running-chat, and edited-request inputs; mode/model presentation does not control font sizing or clipboard access. File and clipboard attachments are registered through the existing chat context-item mechanism by each entry. The experimental mobile entry reads the clipboard only after selection and resolves device files to shared image or text-content attachments, not paths on the agent's host. Workspace-file references remain owned by shared context search.

New-session and nested-chat views require an entry-selected `INewSessionPresentation`. It owns welcome composition, picker placement, styles, and matching accessibility help; shared widgets retain workspace selection, drafts, provider configuration, and sending. The regular presentation owns the collapsible options tray and its preferences. Mobile selects compact choices without constructing or importing that tray.

Directly composed chat inputs, such as automation prompts, receive the same editor options from the view factory and pass them to their input component.

The isolated entry registers its own Automations custom view rather than mounting the desktop cards or catalogue editor. It reads the shared provider catalogue, opens existing sessions through the shared run-history component, and delegates creation and changes to the same guarded commands as desktop. Each entry also registers its own Automations dialog presentation and accessible views; the shared dialog service and form keep validation and saving and do not register themselves.

The view factory also owns optional chat-background presentation for the session grid and transcript. Shared chat views receive a background adapter through their options rather than importing a renderer or configuration service. The regular entry supplies the background feature; the isolated mobile entry omits its presentation, registrations, and media. Both entries share built-in skill definitions and discovery; packaging a skill does not register the tools it uses.

`IChatViewFactory.newSessionInput` composes optional composer behavior, isolation-picker decoration, and the corresponding accessibility help. The regular entry supplies worktree suggestions through this contract; mobile omits their service, implementation, and styles. The shared configuration picker still owns provider configuration writes. Composer controllers, trigger rendering, and open-picker subscriptions belong to their respective view, trigger, and picker lifetimes.

View factories receive the owning host's instantiation service for each view. Mobile headers use that same scope; they must not capture a global service or reuse another view's scope.

`ISessionsListPresentation` owns list chrome, interactions, and name editing. The regular implementation starts the list's inline editor; the experimental implementation prompts before committing. Session and group changes still go through the list and its shared services. List dimensions are passed as component options. Its optional `pinnedCanvases` model is supplied by the entry that selects pinning; shared views do not require the pinned-canvas service.

`IChatEditPresentationService` owns text-edit rendering and external-edit opening. The regular entry selects compare editors and ordinary editor navigation; the experimental entry selects edit rows and mobile overlays. Shared chat owns compare-model creation, and each returned presentation owns its rendering resources. Mobile diff overlays read through the standard text-model service, including in-memory snapshots.

`IChatAttachmentWidgetRegistry` supplies optional image editing to both attachment widgets and their carousel previews. The regular registry supplies native editing when supported; the mobile entry selects the shared registry without that capability. The editor must be available when the registry is constructed, before restored attachments first render, rather than installed by a later contribution. Each entry also registers its screenshot context item: browser capture uses the shared host service without requiring native screenshot tooling. Ordinary image attachments and previews remain shared.

## Isolated web composition

The experimental `agents.web.mobile.main.internal.ts` entry composes the shared core with an explicit set of contributions, a fixed phone workbench, and entry-owned presentation services. Existing desktop and web entries neither import its implementations nor activate its defaults. Ordinary production build targets do not include this entry; its opt-in [isolated package](../../../build/next/MOBILE.md) has separate assets and localization.

After transpiling the checkout, `node scripts/code-sessions-web.js --mobile --no-open` serves this entry locally. Add `--mock` for the mock-services entry. This source launcher does not publish an artifact.

## Viewport classification

The Agents Window derives phone layout from the current viewport and platform environment. Mobile context keys are declarative inputs for menus, view registration, and presentation selection; they are not the source of truth for model or provider behavior.

Part factories select their mobile or desktop implementation once during construction, based on the initial viewport. They do not replace part instances when the viewport later crosses the phone breakpoint.

## Composition

Phone layouts prioritize one primary surface:

```text
Mobile title bar
Active session or custom view
Mobile navigation and transient overlays
```

Desktop side parts do not remain as permanently visible columns. Their content is presented through mobile navigation, drawers, sheets, or full-screen overlays as appropriate.

The main window's session host identifies the session and chat shown on the phone. Mobile controls use that host or the explicit chat supplied by their input, while `ISessionsService` owns the shared grid and navigation operations. Mobile navigation must not create a second active-session store.

The Sessions Part projects only the active session onto the phone surface while retaining the desktop split topology, sash allocations, and live views. Crossing the breakpoint in either direction adapts the existing part, regardless of which subclass was selected at startup. Phone dimensions do not overwrite desktop geometry; returning to a non-phone viewport restores that arrangement at the available size. Structural session changes made on phone still update the canonical grid.

## Mobile part pattern

When a factory selects a mobile subclass, that instance remains alive for the part's lifetime. It checks the current viewport and delegates to desktop behavior after rotating or resizing out of phone layout. A mobile subclass:

- reuses the shared service and contribution contract;
- changes only composition, interaction, or presentation;
- gates mobile behavior on the current viewport without recreating the part;
- preserves scoped session context for commands and menus.

Desktop-only behavior must be gated before presentation rather than hidden with CSS after instantiation when the underlying component is unsuitable for phone layout.

## Navigation

The workbench-owned `MobileNavigationStack` tracks nested mobile layers such as drawers, custom views, pickers, and full-screen editors. Platform back navigation dismisses the top layer before leaving the current session surface; it does not control part-instance lifetime.

Opening another session resets or replaces transient navigation layers through the owning service. Components do not coordinate navigation by reading another component's storage keys.

## Pickers and actions

Mobile pickers adapt the same underlying selection controllers used by desktop. Provider selection, model selection, configuration, and workspace resolution remain owned by their shared services.

Actions use shared commands and menu IDs with mobile context-key gating. Presentation-specific action view items may differ, but invoking an action must resolve the same scoped session and operation.

## Editors and changes

Mobile file and diff review use phone-native editor presentations. The design for mobile diff surfaces is documented in [MOBILE_DIFF_EDITORS.md](browser/parts/mobile/contributions/MOBILE_DIFF_EDITORS.md).

Editor inputs still open through `IEditorService`. Mobile overlays and navigation wrappers must preserve editor lifecycle and disposal behavior.

## Custom views

Custom views use the same `ICustomViewService` state as desktop. Phone presentation pushes the custom view onto mobile navigation and dismisses it through the normal back-navigation path.

## Feature gating

Features that do not have a usable phone presentation are excluded through their registration or enablement conditions. Mobile-specific gating must remain orthogonal to AI entitlement and provider capabilities.

Do not infer feature support from provider IDs. Shared capabilities determine whether an operation exists; mobile context determines whether its presentation is available.

## Testing

Use focused tests for viewport selection, navigation-stack behavior, command scope, and mobile part factories. Use component fixtures or live workbench validation for layout, touch interaction, virtual keyboard behavior, and narrow viewports.

Source-entry isolation tests and the mobile package policy exclude omitted feature implementations and styles. Behavior tests cover both shared interactions without those services and the capabilities supplied by the regular entry.

## Change policy

Update this specification only when viewport ownership, mobile composition, the part-subclass pattern, or navigation contracts change. Do not append file maps, CSS values, unfinished work, individual control behavior, or regression narratives.

## Related specifications

- [Layout](LAYOUT.md)
- [Layout controllers](LAYOUT_CONTROLLER.md)
- [Sessions architecture](SESSIONS.md)
