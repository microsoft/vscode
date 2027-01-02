---
title: "Content"
kind: "foundation"
isDraft: true
---

# Content

Write UI text that tells people what is happening and what they can do next.

Sources: [coding guidelines](../../../instructions/coding-guidelines.instructions.md), [accessibility](accessibility.design.md).

## Introduction

UI text is not prose. Optimize for scanning, consistency, and translation.

## Wording

- Use plain, concrete words. Name the outcome, not the implementation.
- Keep labels short. Don't replace meaning with an unexplained icon or abbreviation.
- One concept, one term. Before adding a label, search for existing text for the same state or action and reuse it. For example, a chat waiting for a reply is "Needs input" everywhere, not "Needs input" in one place and "Input needed" or "Attention needed" in another.
- Different concepts need different terms. Don't reuse a term for something that behaves differently.
- In dense UI such as lists, badges, and status rows, prefer the shortest clear label over a grammatically complete sentence.
- Errors say what happened and how to recover.
- Distinguish an action from its result.

## Write actionable error messages

Say what failed or what is at risk in terms of the user's task. Give the cause when it's known and helps the user act. Make the next step clear in the message or action label.

Use action labels that name what the user can do. For example, pair "The export can't be saved to this read-only folder." with "Choose Another Folder".

See [Help users recover](../patterns/status.design.md#help-users-recover) for guidance on choosing and placing recovery actions.

## Capitalization

- Title case for command labels, buttons, and menu items: "Open Folder". Don't capitalize prepositions of four letters or fewer unless they are first or last.
- Sentence case for view titles and headings, with no trailing period.
- Surfaces that have adopted the modern UI direction use sentence case for controls too: "Start new session". The two conventions aren't reconciled yet; match the surface you're working in.

The [Microsoft Writing Style Guide](https://learn.microsoft.com/en-us/style-guide/capitalization) generally uses sentence case. Where it differs from the rules above, follow VS Code.

## Counts

- Use one string for every count. Don't add a special case for one.
- If the count can ever exceed one, use the plural form: "1 files changed", "2 files changed".
- Never use parenthetical plurals such as "file(s)".
- Make clear what is counted, through the label or its context.

See [Microsoft's pluralization guidance](https://learn.microsoft.com/en-us/globalization/internationalization/pluralization) for why `count === 1` branches and parenthetical plurals don't localize well.

## Localization

- Externalize every user-visible string, including tooltips, accessible names, and announcements.
- Use placeholders such as `{0}`. Never build a sentence by concatenating fragments.
- Add a translator comment when a placeholder's meaning isn't obvious.

## Layout

- Check long translations, narrow panes, and zoom.
- If text truncates, make the full text available, for example in a hover.
- Don't hide required information in a tooltip only.

## Build and review

- The same state or action uses the same words everywhere.
- Labels are short enough to scan in their surface.
- Capitalization matches the element type and surface.
- Count labels use one plural string.
- Every string is localized and uses placeholders.
- Accessible names match the visible text.
- The next action and its result are clear without unexplained jargon.
- Error, warning, and unavailable-state messages explain the impact and make the next step clear when one is available.

Review the complete interaction and its accessible names, not only the isolated string.
