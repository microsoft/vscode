---
name: design-system
description: 'Use before building, changing, prototyping, or reviewing VS Code UI, including component fixtures, and when finding, authoring, updating, reviewing, or auditing design guidance.'
argument-hint: 'lookup | author | update | review | audit [topic, files, or change]'
---

# Design system

Use existing product conventions and shared components for UI implementation, prototypes, fixtures, and visual review. Follow the normal implementation and validation workflow; writing specifications and using an external viewer are optional.

## Before building or changing UI

Before any product-worktree write, state the explicit UI ownership checkpoint in the [shared UI boundary check](references/shared-ui-boundaries.md). Do not treat an unverified ownership decision as permission to begin with a local implementation.

1. **Choose the interaction owner before editing.** Start with the [shared UI boundary check](references/shared-ui-boundaries.md), including for styling-only requests. For every plausible shared composite, inspect its API, a production caller, and the relevant pointer/keyboard paths through handlers and lifecycle, then sketch how the feature would adapt its data and callbacks and what behavior would differ. Verify material behavior claims against those paths or focused tests rather than inferring them from labels or component names. If a candidate otherwise fits but lacks a capability, evaluate a neutral shared extension before rejecting it or choosing local UI. An incomplete trace is unverified, not evidence that no reusable API exists; do not begin local markup or styling until the check is complete.
2. **Read the owning guidance.** Read the relevant foundation, pattern, and any existing code-local component specification. Use the routes below; follow their applicability and draft status rather than treating every example as a product-wide rule.

Keep the lookup proportional: trace the affected interaction and its closest precedent, not the whole design system. When evaluating in another worktree, read that worktree's guidance and source rather than relying on a different checkout.

## Route common UI tasks

| Task | Start here |
| --- | --- |
| Choose a dialog, management modal, picker, or editor | [Modal usage](patterns/modal.design.md#usage), [surface services and hosting](foundations/elevation.design.md#use-the-owning-component-or-service), and the [Dialog specification](../../../src/vs/base/browser/ui/dialog/dialog.design.md) |
| Add buttons, toolbars, or menus | [Buttons and actions](#buttons-and-actions), the [Menu specification](../../../src/vs/base/browser/ui/menu/menu.design.md), and [context-menu guidance](../context-menus/SKILL.md) |
| Build list or tree rows with icons and descriptions | [Workbench trees](../../instructions/tree-widgets.instructions.md), [resource labels](#resource-labels), the [IconLabel and ResourceLabel guidance](../../../src/vs/base/browser/ui/iconLabel/icon-label.design.md), and [spacing](foundations/spacing.design.md) |
| Add scrolling or fix clipping and overflow | [Scrollable content](../ux-css-layout/SKILL.md#7-scrollable-content) and [keyboard-accessible scroll regions](../accessibility/SKILL.md#scrollable-regions) |
| Style hover, focus, selection, or disabled states | [Theming and interaction states](../ux-theming/SKILL.md) and [hover guidance](../hover/SKILL.md) |
| Adjust spacing, alignment, corners, or layout | [Spacing](foundations/spacing.design.md), [icons beside wrapping text](#icons-beside-wrapping-text), [shape](foundations/shape.design.md), and [CSS and layout guidance](../ux-css-layout/SKILL.md) |
| Adjust typography or information hierarchy | [Typography](foundations/typography.design.md), [layout](foundations/layout.design.md), and [content](foundations/content.design.md) |
| Add editor highlights or decorations | [Editor decorations](#editor-decorations) |
| Build a prototype or component example | The same task-specific guidance above, [design-token instructions](../../instructions/design-tokens.instructions.md), and [component fixtures](../component-fixtures/SKILL.md) for examples using real components |

## VS Code UI implementation patterns

### Buttons and actions

- Reuse the existing `Button` class (`vs/base/browser/ui/button/button.ts`) and `Action` types (`vs/base/common/actions.ts`) instead of creating a parallel button or action implementation.
- Render actions in a toolbar rather than by hand. Prefer `MenuWorkbenchToolBar` (`vs/platform/actions/browser/toolbar.ts`) with a `MenuId` when actions should be contributed without coupling; use `WorkbenchToolBar` when the caller needs explicit control over actions and separators.
- Use the existing `Separator` class (`vs/base/common/actions.ts`) for toolbar separators; don't add separators while rendering actions.
- When a `MenuWorkbenchToolBar` can render multiple times, give each instance an `IContextKeyService` scoped to its DOM element and set context keys for that instance.

### Icons beside wrapping text

- Don't vertically center an icon, button, or toolbar against text that can wrap or span multiple lines. When it must align with the text, align it with the first line, or the last line when it relates to the end of the text; for example, use `align-items: flex-start` and give the icon box the text's line height.
- When line alignment doesn't matter, anchor controls to the content's corners: place toolbars in the top-right corner and buttons in the bottom-left or bottom-right corner.

### Resource labels

- Don't set `{ supportIcons: true }` when creating a `ResourceLabel` (`vs/workbench/browser/labels.ts`) unless its name or description needs inline `$(codicon)` syntax. By default, the label computes the file-icon CSS classes.
- To display file icons in a tree/list, scope the ancestor with `createFileIconThemableTreeContainerScope` (`vs/workbench/contrib/files/browser/views/explorerView.ts`) rather than adding classes by hand. Register its returned `IDisposable`; it keeps the file-icon and alignment classes synchronized with the active icon theme.

### Styling and DOM

- Avoid `getComputedStyle`. If a style value is needed in both CSS and TypeScript, prefer hardcoding it in TypeScript and setting it directly on the DOM element, or use a CSS custom property when multiple CSS rules need it.
- Create workbench DOM elements in the main window JavaScript realm, including elements rendered in an auxiliary window. Use helpers such as `dom.$` and `dom.h`, or `mainWindow.document.createElement`; don't use `targetWindow.document.createElement` or `element.ownerDocument.createElement`.
- This rule applies to DOM creation, not window-bound APIs. Resolve the target window with `dom.getWindow(element)` for timers, animation frames, focus, observers, or computed styles.

### Editor decorations

- For editor highlights, use a regular editor decoration with an `inlineClassName` or `className` plus a CSS rule.
- `ICodeEditorService.registerDecorationType` and `setDecorationsByType` are reserved for the extension host API and should be avoided.

## Check before presenting UI

Before presenting the UI as ready, inspect the affected surface against its product precedent and owning guidance:

- **Reuse and scope:** trace the changed caller using the [shared UI boundary check](references/shared-ui-boundaries.md). If the fix leaves equivalent UI duplicated or expands a shared API, check the stated reason against the code.
- **Visual structure:** hierarchy, typography, spacing, alignment, and nested corners use the owning roles and component conventions.
- **States and themes:** hover, keyboard focus, selection, and disabled states remain distinct and legible in the affected light, dark, and high-contrast treatments.
- **Interaction:** keyboard users can reach and operate controls, scroll content, and leave the surface with appropriate focus restoration.

Reuse relevant tests and fixtures, and report any unverified states. A source check alone does not establish rendered appearance or keyboard behavior.

## Find the owning guidance

For component guidance, read any existing `*.design.md` beside the implementation. If none applies, use the existing source, specifications, and skills for the owning contract.

Find shared guidance in [foundations](foundations/) and [patterns](patterns/) using ordinary repository search. With repository dependencies available, `node .github/skills/design-system/scripts/validate.mts --list` can optionally list specification paths, titles, kinds, and readiness.

## Commands

| Command | Use it to | Reference |
| --- | --- | --- |
| `lookup [topic or task]` | Find an owner, relevant code, and applicable guidance | [Find the owning guidance](#find-the-owning-guidance) |
| `author [topic]` | Create or improve a specification | [author](references/author.md) |
| `update [change]` | Bring existing guidance in step with a UI change | [update](references/update.md) |
| `review [topic or diff]` | Assess guidance for correctness, clarity, ownership, and evidence | [review](references/review.md) |
| `audit [kind or area]` | Find stale guidance and specific coverage gaps | [audit](references/audit.md) |

Use author, update, review, or audit when guidance itself is in scope. A prose edit needs link and editorial checks, not a product build.

## Shared contract

- **Placement.** Shared guidance belongs in `foundations/` or `patterns/`; reusable component contracts live beside their implementation. Follow [authoring conventions](references/authoring-conventions.md).
- **Metadata.** Each specification declares `title` and `kind` in front matter. Set `isDraft: true` for visible, provisional guidance; omit it or use `false` for established guidance. Superseded guidance redirects through `replacedBy`. Front matter holds only identity, readiness, redirects, references, component bindings, and shared `examples`; prose belongs in Markdown.
- **Ownership.** Code and tests own implemented values, APIs, and behavior. Specifications explain intent, usage, and scoped exceptions. Edit a rule once and link to its owner.
- **Composition.** Specifications stay plain Markdown: no viewer presentation keys in front matter and no HTML anchors. External viewers own rendering choices and bind visuals by heading text. Documentation remains useful as Markdown and does not depend on viewer implementation, installation, or validation.
- **Curation.** Component specifications are optional and focus on design-system primitives (reusable building blocks), including composed controls. `kind: "component"` identifies them; fixtures supply examples, not classification.
- **Principles.** Apply the [design principles](foundations/principles.design.md); link to this single owner instead of copying its values, principles, or examples.
- **Evidence.** Keep recommendations, draft guidance, and observed implementation distinct. A specification's presence does not make it product-wide policy.
- **Validation.** When changing specification metadata, placement, or source bindings, run `node .github/skills/design-system/scripts/validate.mts`. Ordinary UI work does not require documentation validation.

## Related skills

- [component-fixtures](../component-fixtures/SKILL.md) for live examples of real components.
- [accessibility](../accessibility/SKILL.md) for the subject's accessibility obligations.
