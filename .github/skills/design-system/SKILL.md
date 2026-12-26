---
name: design-system
description: 'Use before building, changing, prototyping, or reviewing VS Code UI, including component fixtures, and when finding, authoring, updating, reviewing, or auditing design guidance.'
argument-hint: 'lookup | author | update | review | audit [topic, files, or change]'
---

# Design system

Use existing product conventions and shared components for UI implementation, prototypes, fixtures, and visual review. Follow the normal implementation and validation workflow; writing specifications and using an external viewer are optional.

## Before building or changing UI

Identify these in the task context before editing; no separate report is needed:

1. **Product precedent.** Find the closest existing surface for the same user task. Inspect its implementation or live fixture rather than copying its appearance from memory.
2. **Reusable component or service.** Find the existing control and its supported extension points before writing custom DOM or styling. Follow [shared UI boundaries](../../instructions/best-practices.instructions.md#shared-ui-boundaries); keep feature-specific composition local and preserve shared defaults. If reuse does not fit, explain the missing capability before introducing a custom alternative or expanding a shared API.
3. **Owning guidance.** Read the relevant foundation, pattern, and any existing code-local component specification. Use the routes below; follow their applicability and draft status rather than treating every example as a product-wide rule.

Keep the lookup proportional: a focused styling fix needs the affected component and guidance, not a survey of the whole system.

## Route common UI tasks

| Task | Start here |
| --- | --- |
| Choose a dialog, management modal, picker, or editor | [Modal usage](patterns/modal.design.md#usage), [surface services and hosting](foundations/elevation.design.md#use-the-owning-component-or-service), and the [Dialog specification](../../../src/vs/base/browser/ui/dialog/dialog.design.md) |
| Add buttons, toolbars, or menus | [Buttons and actions](../../instructions/best-practices.instructions.md#buttons--actions), the [Menu specification](../../../src/vs/base/browser/ui/menu/menu.design.md), and [context-menu guidance](../context-menus/SKILL.md) |
| Let the user choose a language model, or its effort and context | [Language model select box specification](../../../src/vs/workbench/contrib/chat/browser/languageModels/language-model-select-box.design.md) |
| Build list or tree rows with icons and descriptions | [Workbench trees](../../instructions/tree-widgets.instructions.md), the [IconLabel and ResourceLabel guidance](../../../src/vs/base/browser/ui/iconLabel/icon-label.design.md), and [spacing](foundations/spacing.design.md) |
| Add scrolling or fix clipping and overflow | [Scrollable content](../ux-css-layout/SKILL.md#7-scrollable-content) and [keyboard-accessible scroll regions](../accessibility/SKILL.md#scrollable-regions) |
| Style hover, focus, selection, or disabled states | [Theming and interaction states](../ux-theming/SKILL.md) and [hover guidance](../hover/SKILL.md) |
| Adjust spacing, alignment, corners, or layout | [Spacing](foundations/spacing.design.md), [icons beside wrapping text](../../instructions/best-practices.instructions.md#icons-beside-wrapping-text), [shape](foundations/shape.design.md), and [CSS and layout guidance](../ux-css-layout/SKILL.md) |
| Adjust typography or information hierarchy | [Typography](foundations/typography.design.md), [layout](foundations/layout.design.md), and [content](foundations/content.design.md) |
| Create, brief, or review branded artwork or an expressive moment, such as a background, loading reveal, concept illustration, celebration, or website hero | [Brand expression](foundations/brand-expression.design.md#start-from-the-job) to choose the intensity and brand element, then its [recipes](references/brand-expression-recipes.md) to build, brief, and review the work |
| Build a prototype or component example | The same task-specific guidance above, [design-token instructions](../../instructions/design-tokens.instructions.md), and [component fixtures](../component-fixtures/SKILL.md) for examples using real components |

## Check before presenting UI

Before presenting the UI as ready, inspect the affected surface against its product precedent and owning guidance:

- **Reuse and scope:** the host and controls fit the task; local styling does not change unrelated consumers.
- **Visual structure:** hierarchy, typography, spacing, alignment, and nested corners use the owning roles and component conventions.
- **States and themes:** hover, keyboard focus, selection, and disabled states remain distinct and legible in the affected light, dark, and high-contrast treatments.
- **Interaction:** keyboard users can reach and operate controls, scroll content, and leave the surface with appropriate focus restoration.
- **Scrolling:** exercise overflow and verify the surface uses the [VS Code scrollbar](../ux-css-layout/SKILL.md#7-scrollable-content), including in nested scroll regions.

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
