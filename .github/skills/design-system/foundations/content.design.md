---
title: "Content"
kind: "foundation"
isDraft: true
---

# Content

Write UI content that explains the task or next action in plain language. Keep every user-visible string meaningful, concise, and ready for localization.

Sources: [coding guidelines](../../../instructions/coding-guidelines.instructions.md), [accessibility](accessibility.design.md).

## Introduction

Use plain language that explains the task or next action. Keep labels meaningful, consistent, and ready for localization.

## Write for the task

Prefer concrete verbs and familiar words. Name the outcome rather than the implementation. Keep a label short enough to scan, but do not replace useful meaning with an unexplained icon or abbreviation.

Use the same term for the same action throughout a workflow. Distinguish an action from its result, and make errors say what happened and how the user can recover.

Follow the [VS Code coding guidelines](../../../instructions/coding-guidelines.instructions.md#ui-labels): use title case for command labels, buttons, and menu items, and sentence case for view titles and headings. Surfaces that have explicitly adopted sentence case for controls keep that convention. The [Microsoft Writing Style Guide](https://learn.microsoft.com/en-us/style-guide/capitalization) generally recommends sentence case for UI labels, including buttons. The VS Code title-case rule for controls is a product convention, not a Microsoft style requirement.

## Localize visible text

Externalize user-visible strings with the repository's localization APIs. Use placeholders for values; do not build a translated sentence by concatenating fragments. Keep source text grammatically complete so translators can reorder it naturally.

For a VS Code UI label with a count that can exceed one, use one localized string with plural English wording, even when the displayed count is one. Don't add a special case for one or use parenthetical forms like `folder(s)`. Name what the number counts, and use wording that doesn't depend on the count when it reads naturally, such as `Files selected: {0}`.

This is a VS Code convention for count labels. [Microsoft's globalization guidance on pluralization](https://learn.microsoft.com/en-us/globalization/internationalization/pluralization) explains why parenthetical plurals sound unnatural and why a `count === 1` branch doesn't cover other languages. It recommends locale-aware plural rules for text that needs grammatical agreement; it doesn't prescribe a single English plural for all counts.

Do not treat UI labels, accessible names, tooltips, error messages, or status announcements as implementation details. Follow the [coding guidelines](../../../instructions/coding-guidelines.instructions.md) for localization and label capitalization, and the [accessibility foundation](accessibility.design.md) for spoken names and feedback.

## Preserve meaning across layouts

Test long translations, narrow panes, and zoom. Let labels wrap or truncate only according to the owning component's behavior; provide access to the full label when the UI truncates it.

Keep the information needed to understand an action visible. A tooltip may add context, but should not be the only way to discover a required label or explanation.

## Build and review

- The next action and its result are clear without unexplained jargon.
- Equivalent actions use consistent terms and capitalization.
- Every user-visible string is localizable and remains meaningful when translated.
- Labels remain understandable in constrained layouts and assistive technology.
- Errors and unavailable states provide a truthful reason and useful next step.

Review the complete interaction and its accessible names, not only the isolated string.
