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

Write UI content that explains the task or next action in plain language. Keep every user-visible string meaningful, concise, and ready for localization.

Sources: [coding guidelines](../../../instructions/coding-guidelines.instructions.md), [accessibility](accessibility.design.md).

## Introduction

Use plain language that explains the task or next action. Keep labels meaningful, consistent, and ready for localization.

## Write for the task

Prefer concrete verbs and familiar words. Name the outcome rather than the implementation. Keep a label short enough to scan, but do not replace useful meaning with an unexplained icon or abbreviation.

Use the same term for the same action throughout a workflow. Distinguish an action from its result, and make errors say what happened and how the user can recover.

Follow the [coding guidelines](../../../instructions/coding-guidelines.instructions.md): command labels, buttons, and menu items use title-style capitalization. Surfaces that have explicitly adopted the modern UI direction use sentence case instead ("Start new session"). The two conventions are not yet reconciled.

## Localize visible text

Externalize user-visible strings with the repository's localization APIs. Use placeholders for values; do not build a translated sentence by concatenating fragments. Keep source text grammatically complete so translators can reorder it naturally.

Do not treat UI labels, accessible names, tooltips, error messages, or status announcements as implementation details. Follow the [coding guidelines](../../../instructions/coding-guidelines.instructions.md) for localization and label capitalization, and the [accessibility foundation](accessibility.design.md) for spoken names and feedback.

## Preserve meaning across layouts

Test long translations, narrow panes, and zoom. Let labels wrap or truncate only according to the owning component's behavior; provide access to the full label when the UI truncates it.

Keep the information needed to understand an action visible. A tooltip may add context, but should not be the only way to discover a required label or explanation.

## Choose what story to tell

Expressive and personalized moments, such as recaps, milestones, and share cards, tell a story about the person and the product. Choose it deliberately; [Brand expression](brand-expression.design.md) owns how it looks.

> **Draft guidance.** `[TBD]` marks incomplete guidance.

- **Lead with one point.** State in one sentence what someone should learn or remember. Cut details that don't support it.
- **Curate for the customer.** Show what matters to the person using VS Code, not every metric the product can count.
- **Reflect the whole product.** Include experiences that don't depend on a single feature, so people who don't use it still see a meaningful story.
- **Celebrate without judging.** Describe what someone did, not how they rank or what they should have done.

### Show only what is true

Every number and claim must come from a real, verified source. Don't ship placeholder, sample, or inferred values as if they were measured.

If a value is estimated or incomplete, say so or leave it out. A delightful moment with one wrong fact undermines trust in everything else the product reports.

**Product promises to reinforce through expressive moments:** [TBD]

### Handle personal data with care

People expect a professional tool to respect their privacy. A surprising personal insight can feel like surveillance if its source is unclear.

- **Explain the source.** Identify the source before or alongside the first personal insight, for example "Based on activity stored on this device".
- **Keep private details private.** Leave project names, file paths, repository names, and other identifying details off anything shareable by default.
- **Preview before sharing.** Let people see and edit exactly what they'll share; never share or post automatically.
- **Respect existing settings.** Honor telemetry, AI, and workspace trust settings; don't imply data collection that isn't happening.

**Permitted data sources, personal insights, and shareable fields:** [TBD]

**Data-source disclosure wording and placement:** [TBD]

### Find the voice

A starting point for VS Code's voice is plain, helpful, and direct. Keep that voice consistent and shift the tone to match what someone is doing and how they might feel.

| Situation | Tone | Illustrative copy |
| --- | --- | --- |
| Inviting someone to explore | Welcoming. Say what they'll get out of it. | "See how you used VS Code." |
| Celebrating a milestone | Warm. Recognize what someone did without grading it. | "You published your first extension." |
| Explaining a problem | Calm. Say what happened and what to do next. | "Couldn't load your activity. Try opening the recap again." |

Keep data disclosures and product promises precise, even when the surrounding copy is playful. Don't rely on jokes, slang, or cultural references for the message to make sense.

The voice and tone examples are proposals, not approved copy.

**VS Code voice traits and the range of expressive tone:** [TBD]

**Localized tone and culturally appropriate examples:** [TBD]

## Build and review

- The next action and its result are clear without unexplained jargon.
- Equivalent actions use consistent terms and capitalization.
- Every user-visible string is localizable and remains meaningful when translated.
- Labels remain understandable in constrained layouts and assistive technology.
- Errors and unavailable states provide a truthful reason and useful next step.
- Personalized content is accurate, explains its data source, and shares nothing without preview.

Review the complete interaction and its accessible names, not only the isolated string.
