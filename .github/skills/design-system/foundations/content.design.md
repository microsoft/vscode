---
title: "Content"
kind: "foundation"
isDraft: true
references:
  - title: "Fluent 2 content design"
    url: "https://fluent2.microsoft.design/content-design"
    description: "Prioritizing information around the audience's goals and state of mind."
  - title: "Atlassian voice and tone"
    url: "https://atlassian.design/foundations/content/voice-tone"
    description: "Keeping a consistent voice while adjusting tone to the situation."
---

# Content

## Introduction

Use this foundation for text in the VS Code interface.

For product documentation, follow the [VS Code documentation style guide](https://github.com/microsoft/vscode-docs/wiki/Style-Guide) and [documentation writing instructions](https://github.com/microsoft/vscode-docs/blob/main/.github/instructions/docs-writing.instructions.md).

## Voice and tone

Keep a consistent voice across the product, and adjust the tone to the person's task and situation.

**VS Code voice traits and tone range:** [TBD]

## Write for the task

Prefer concrete verbs and familiar words. Name the outcome rather than the implementation. Keep a label short enough to scan, but do not replace useful meaning with an unexplained icon or abbreviation.

Use the same term for the same action throughout a workflow. Distinguish an action from its result.

Follow the [coding guidelines](../../../instructions/coding-guidelines.instructions.md): command labels, buttons, and menu items use title-style capitalization. Surfaces that have explicitly adopted the modern UI direction use sentence case instead ("Start new session"). The two conventions are not yet reconciled.

## Write instructions and messages

Lead with what the person needs to know or do. For instructions, name the action and where to take it. Put supporting detail after the next step.

Use status messages to say what is happening or what changed. For an empty state, explain what belongs there and how to get started.

For errors, say what happened and offer a recovery step when one is available. If an option is unavailable, explain the reason when it is known.

When text names a command, setting, view, or procedure, use the exact name from the source and check the [VS Code documentation](https://code.visualstudio.com/docs) for the same task. Keep UI instructions consistent with what the documentation tells people to do.

## Localize visible text

Externalize user-visible strings with the repository's localization APIs. Use placeholders for values; do not build a translated sentence by concatenating fragments. Keep source text grammatically complete so translators can reorder it naturally.

Do not treat UI labels, accessible names, tooltips, error messages, or status announcements as implementation details. Follow the [coding guidelines](../../../instructions/coding-guidelines.instructions.md) for localization and label capitalization, and the [accessibility foundation](accessibility.design.md) for spoken names and feedback.

## Preserve meaning across layouts

Test long translations, narrow panes, and zoom. Let labels wrap or truncate only according to the owning component's behavior; provide access to the full label when the UI truncates it.

Keep the information needed to understand an action visible. A tooltip may add context, but should not be the only way to discover a required label or explanation.

## Build and review

- The next action and its result are clear without unexplained jargon.
- Equivalent actions use consistent terms and capitalization.
- Every user-visible string is localizable and remains meaningful when translated.
- Labels remain understandable in constrained layouts and assistive technology.
- Status, error, and unavailable messages explain the state and give a useful next step when one is available.
- Named commands, settings, and views exist in the product, and instructions match the documentation.

Review the complete interaction and its accessible names, not only the isolated string.
