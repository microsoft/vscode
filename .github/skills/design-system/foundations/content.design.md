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

Sources: [coding guidelines](../../../instructions/coding-guidelines.instructions.md), [accessibility](accessibility.design.md).

## Introduction

Use this foundation for text in the VS Code interface. Help people scan what is happening and what they can do next. Write for consistency and translation.

For product documentation, follow the [VS Code documentation style guide](https://github.com/microsoft/vscode-docs/wiki/Style-Guide) and [documentation writing instructions](https://github.com/microsoft/vscode-docs/blob/main/.github/instructions/docs-writing.instructions.md).

## Voice and tone

Keep a consistent voice across the product, and adjust the tone to the person's task and situation.

**VS Code voice traits and tone range:** [TBD]

## Wording

- Use concrete verbs and familiar words. Name the outcome, not the implementation.
- Keep labels short. Don't replace meaning with an unexplained icon or abbreviation.
- One concept, one term. Before adding a label, search for existing text for the same state or action and reuse it. For example, a chat waiting for a reply is "Needs input" everywhere, not "Needs input" in one place and "Input needed" or "Attention needed" in another.
- Different concepts need different terms. Distinguish an action from its result.
- In dense UI such as lists, badges, and status rows, prefer the shortest clear label over a grammatically complete sentence.

## Capitalization

- Title case for command labels, buttons, and menu items: "Open Folder". Don't capitalize prepositions of four letters or fewer unless they are first or last.
- Sentence case for view titles and headings, with no trailing period.
- Surfaces that have adopted the modern UI direction use sentence case for controls too: "Start new session". The two conventions aren't reconciled yet; match the surface you're working in.

The [Microsoft Writing Style Guide](https://learn.microsoft.com/en-us/style-guide/capitalization) generally uses sentence case. Where it differs from the rules above, follow VS Code.

## Write instructions and messages

Lead with what the person needs to know or do. For instructions, name the action and where to take it. Put supporting detail after the next step.

Use status messages to say what is happening or what changed. For an empty state, explain what belongs there and how to get started.

For errors, say what happened and offer a recovery step when one is available. If an option is unavailable, explain the reason when it is known.

When text names a command, setting, or view, verify its exact name in the source. When the [VS Code documentation](https://code.visualstudio.com/docs) covers the same task, check that the UI and docs describe the same steps.

## Counts

- Use one string for every count. Don't add a special case for one.
- If the count can ever exceed one, use the plural form: "1 files changed", "2 files changed".
- Never use parenthetical plurals such as "file(s)".
- Make clear what is counted, through the label or its context.

See [Microsoft's pluralization guidance](https://learn.microsoft.com/en-us/globalization/internationalization/pluralization) for why `count === 1` branches and parenthetical plurals don't localize well.

## Localization

- Externalize every user-visible string, including tooltips, accessible names, and announcements.
- Use placeholders such as `{0}`. Keep sentences whole so translators can reorder them; don't build them by concatenating fragments.
- Add a translator comment when a placeholder's meaning isn't obvious.

## Layout

- Check long translations, narrow panes, and zoom.
- Follow the component's wrapping and truncation behavior. If text truncates, make the full text available, for example in a hover.
- Don't hide required information in a tooltip only.

## Build and review

- The next action and its result are clear without unexplained jargon.
- The same state or action uses the same words everywhere.
- Labels are short enough to scan and remain understandable in constrained layouts.
- Capitalization matches the element type and surface.
- Count labels use one plural string.
- Every user-visible string is localized and uses placeholders for values.
- Accessible names match the visible text.
- Status, error, and unavailable messages explain the state and give a useful next step when one is available.
- Named commands, settings, and views exist in the product, and instructions match the documentation.

Review the complete interaction and its accessible names, not only the isolated string.
