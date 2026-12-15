---
description: VS Code best practices — reusing common UI primitives and patterns. Reference when writing or reviewing code.
applyTo: src/vs/**
---

# Best Practices

## Shared UI Boundaries

- **Find the API for the whole interaction first.** For new UI and consistency bugs, search by the user task, not just the control named in the request. Trace a matching surface to the code that constructs it. Read the API and a caller that supplies different content, if there is one, to see what callers can configure.
- **Reuse at the highest level that fits.** When the API supports the required behavior, make the feature a caller: pass content, state and callbacks, and leave layout, navigation and accessibility to the shared UI. For a consistency bug, migrate equivalent local UI that bypasses that API rather than making it look alike. If the feature already uses the shared API, fix its incorrect input or the shared defect, whichever caused the mismatch.
- **An API gap is not a reason to stop at a visual patch.** Try an existing entry point or a narrow extension that preserves required hosting, state, keyboard/focus, and completion behavior. If the full API still cannot fit, share the smallest composite that owns the divergent behavior and use it from both surfaces. Verify both callers through their production entry points: a screenshot or sizing test alone can pass while the duplication remains. If sharing cannot be done safely in scope, report the blocker; label any local patch as a mitigation, not the fix.
- Before expanding a shared API, explain the general need, why existing options aren't enough, and how affected consumers will be tested.

## Buttons & Actions

- Don't create a new class or custom CSS to render a button or action. Reuse the existing `Button` class (`vs/base/browser/ui/button/button.ts`) and the existing `Action` types (`vs/base/common/actions.ts`). This keeps theming, accessibility, and behavior consistent.
- Render actions inside a toolbar rather than by hand. Prefer `MenuWorkbenchToolBar` (`vs/platform/actions/browser/toolbar.ts`): give it a `MenuId` so actions can be contributed from anywhere (contributions, other components) without coupling.
- Use `WorkbenchToolBar` when you need explicit control over which actions render and where separators go.
- Never add a separator while rendering an action. Add separators with the existing `Separator` class (`vs/base/common/actions.ts`).
- When adding or changing context menu entries (the `group`/`order` of menu contributions or hand-built context menu actions), follow the [`context-menus` skill](../skills/context-menus/SKILL.md) for group order and placement.
- If a `MenuWorkbenchToolBar` lives in a widget/view that can be rendered multiple times at once, give the toolbar a scoped `IContextKeyService` which is scoped to the dom element of that widget/view and set the context keys per individual widget/view instance.

## Icons Beside Wrapping Text

- Don't vertically center an icon, button, or toolbar against text that can wrap or span multiple lines; it drifts between lines as the text reflows. When the icon must line up with the text, align it with the first line, or with the last line when it relates to the end of the text. For example, use `align-items: flex-start` and give the icon box the text's line height.
- When line alignment doesn't matter, anchor controls to the content's corners instead: place toolbars in the top-right corner and buttons in the bottom-left or bottom-right corner.

## Editor/Session Actions

- Don't assume the action runs on the active editor/session. An action (e.g. one contributed to some editor or session related toolbar) can be triggered for an editor/session that isn't active. The `run` method receives arguments describing the invocation context (such as the originating editor group or the originating session).
- Resolve editor action arguments with `resolveCommandsContext` (`vs/workbench/browser/parts/editor/editorCommandsContext.ts`) to get the correct editor(s) instead of reading `editorService.activeEditor`.
- Support multi-selection. The resolved editor actions context can contain several editors (e.g. multi-selected tabs).
- For every action contributed to the Sessions list context menu, explicitly handle multi-selection: apply the action to all selected sessions when that behavior is meaningful; otherwise keep the action visible but disable it while multiple sessions are selected. Use the action's precondition or enablement with `SessionItemIsMultiSelectionContext.negate()` (or the equivalent `!sessionItem.isMultiSelection` extension expression) rather than hiding it with a menu `when` clause.

## Context Keys

- Don't use context keys as a source of truth for application logic (for example, by reading `IContextKeyService.getContextKeyValue()` and branching on the result). Read the state from its owning service or model instead. Context keys are intended for declarative enablement and visibility, such as when clauses, command preconditions, and menu contributions.

## Multi-Window DOM

- Always create workbench DOM elements in the main window JavaScript realm, including elements that will be rendered in an auxiliary window. Use helpers such as `dom.$` and `dom.h`, or use `mainWindow.document.createElement`. Do not use `targetWindow.document.createElement` or `element.ownerDocument.createElement`; auxiliary windows intentionally reject `createElement` so that checks such as `element instanceof HTMLElement` continue to work.
- This rule applies to DOM element creation, not to window-bound APIs. Resolve the target window with `dom.getWindow(element)` when using APIs such as timers, animation frames, focus, observers, or `getComputedStyle`.

## URI

- Don't hardcode URI scheme strings like `'file'`, `'untitled'`, or `'vscode-remote'`. Use the `Schemas` constants from `vs/base/common/network.ts` (e.g. `Schemas.file`, `Schemas.untitled`, `Schemas.vscodeRemote`).
- Don't compare URIs with `===` or `uri.toString()`. Use the comparison utilities from `vs/base/common/resources.ts`: `isEqual` for equality, `isEqualOrParent` for containment, and `getComparisonKey` when a URI is used as a map/set key. These handle path-case sensitivity and fragment/authority correctly. When you need explicit control over case sensitivity, use an `ExtUri` instance (`extUri`, `extUriIgnorePathCase`, or `extUriBiasedIgnorePathCase`) instead of the bound helpers.

## Resource Labels

- Don't set `{ supportIcons: true }` when creating a `ResourceLabel` (`vs/workbench/browser/labels.ts`). This option makes the label parse `$(codicon)` syntax in the name/description and is only needed when you want to render a codicon inline with the resource text. By default (without it), the label computes the proper file-icon CSS classes for the resource, which is what we almost always want. Note that those classes only render as icons when an ancestor DOM element enables file icons (see below); otherwise the label shows text only.
- To actually display file icons for resource labels in a tree/list, an ancestor container must have the `show-file-icons` class and be wired to the active file icon theme. Don't add the class by hand — call `createFileIconThemableTreeContainerScope` (`vs/workbench/contrib/files/browser/views/explorerView.ts`) on the container. It adds the required `show-file-icons` / `file-icon-themable-tree` classes and keeps `align-icons-and-twisties` / `hide-arrows` in sync with the file icon theme. Register the returned `IDisposable`. A common bug is placing a resource-label list/tree outside such a scoped container, which makes file icons silently disappear.

## Styling

- Avoid `getComputedStyle`. If a style value is needed in both CSS and TypeScript, prefer hardcoding the value in TypeScript and setting it directly on the DOM element (e.g. `element.style.width = '100px'`), or set a CSS custom property via `element.style.setProperty('--my-var', value)` when the value is needed across multiple CSS rules.

## Editor Decorations

- For editor highlights, use a regular editor decoration with an `inlineClassName` or `className` plus a CSS rule.
- `ICodeEditorService.registerDecorationType` / `setDecorationsByType` is reserved for the extension host API and should be avoided at all cost.
