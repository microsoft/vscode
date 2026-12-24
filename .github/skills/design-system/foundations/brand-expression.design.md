---
title: "Brand expression"
kind: "foundation"
isDraft: true
aliases:
  - "brand"
  - "visual identity"
  - "art direction"
  - "expressive moments"
  - "creative work"
references:
  - title: "Visual Studio Code brand guidelines"
    url: "https://code.visualstudio.com/brand"
    description: "Official product name, icon, and usage rules that expressive work starts from."
---

# Brand expression

## Introduction

Use brand expression when artwork, character, color, or motion helps people recognize VS Code and makes a moment clearer or more memorable. This page sets how much expression a surface gets, the visual language every expressive element shares, and which element carries a given moment.

Work in order: [start from the job](#start-from-the-job), apply the [shared visual language](#shared-visual-language), choose a [brand element](#brand-elements), [build on the foundations](#build-on-the-foundations), then [build and review](#build-and-review). Construction details, prompt wording, and checklists live in [Brand expression recipes](../references/brand-expression-recipes.md). [Illustration](illustration.design.md) and [Motion](motion.design.md) own their subjects and link here for expression.

## Start from the job

Name what the person should understand or do next, then use the quietest intensity that helps. Leaving a surface plain is often the right choice.

| Surface | The job | How expression helps | Intensity |
| --- | --- | --- | --- |
| **Website and campaigns** | Help people discover VS Code and decide what to do next | Show real product UI when explaining the product. Use artwork when it supports the story, and keep the main action visible. | Bold |
| **Onboarding** | Get a new person from first launch to a first success | Show what a step does beside its instruction, then get out of the way, as in [walkthroughs](../../../../src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.ts). | Measured |
| **Learning a concept** | Help people understand how something works, such as agents and sessions | Picture one idea so it is quicker to grasp than text, as in [Level Up with Copilot](../../../../src/vs/workbench/contrib/chat/browser/levelUp/levelUpEditor.ts). | Measured |
| **Dedicated story** | Present a sequence of information, such as [release notes](../../../../src/vs/workbench/contrib/update/browser/releaseNotesEditor.ts) | Give the surface one moment's color and pattern. Open with the reader's question, make a few accurate points, and close with a takeaway or next step. | Measured to bold |
| **Active work** | Help the person finish the task | Show state only, such as an image taking shape while it generates. Use [standard indicators](motion.design.md#progress) for generic loading. | Quiet |
| **Failure and recovery** | Explain what went wrong and how to fix it | Lead with the diagnosis and recovery action. Use a [Codicon](illustration.design.md#when-to-use) for inline errors; consider a [spot illustration](#spot-illustration) on a dedicated error page. | Plain by default |
| **Between tasks** | Orient someone in an empty state or mark an accomplishment | Use a [spot illustration](#spot-illustration) to explain a specific next step, or a [modular pattern](#modular-pattern) for atmosphere. | Measured |

- **Bold:** The full identity leads.
- **Measured:** One brand element or illustration supports the content.
- **Quiet:** Expression only communicates state.
- **Plain:** Standard components and no added expression. When an expressive surface fails, remove the previous artwork so the recovery can lead.

Save signature treatments for an opening, a reveal, or a milestone. Elsewhere, use the form that explains best: a sentence, a chart, real product UI, or an illustration.

## Shared visual language

Expressive work reads as VS Code because of a shared character, not because it uses a particular element. A screenshot hero, a loading reveal, and an empty-state illustration look different but should feel like the same product. Apply these traits to whatever medium the job calls for.

- **Show the real product:** When the subject is VS Code itself, show real product UI or a faithful screenshot. Expression frames the product; it never replaces it with an invented interface.
- **Color from the theme:** Draw color from theme tokens, with one accent leading a moment and the rest of the palette quiet. Color arrives as light, in soft washes and glows, rather than as large saturated fills, so work follows every theme.
- **Light and depth:** Give every piece a clear luminance hierarchy: mostly calm, low-contrast material, a few mid tones that shape the subject, and one bright focal point. Build depth from overlapping light at different strengths, never from an even tint or texture.
- **Precise form:** Keep shapes crisp and aligned to the layout grid, with corners from the [corner roles](shape.design.md#round-by-surface-role). Softness belongs to light, not to the edges of UI or artwork.
- **Motion with a purpose:** Use easing to make movement readable, not to delay the result. Motion explains a change of state, then rests. Follow [Motion](motion.design.md#expression-and-delight).
- **Restraint:** One idea per moment, generous calm space, and nothing that competes with the next action.

## Brand elements

These elements carry VS Code identity across the editor, the Agents window, and the website. Choose by the job and the medium; use none when the shared visual language is enough.

Start with one element. On a dedicated surface, you can combine elements when each one has a different job in the same scene:

- **Subject:** Dithered pixel art draws the main picture, such as a skyline or an hourglass.
- **Atmosphere:** A [modular pattern](#modular-pattern) fills the space around it, such as water or sky, and carries ambient motion.
- **Character:** [Blobby](#blobby) acts within the scene, such as hopping across it in a game.

Keep one focal point. Bring the layers together with a shared palette and related shapes; the pixel art and glyphs don't have to be the same size.

### Blobby

Blobby is the VS Code character in the editor and the Agents window. Keep the character recognizable by reusing its [design and colors](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts). Follow [chat pet sprite creation](../../chat-pet-sprite-creation/SKILL.md) when changing companion sprites.

- **Where it appears:** Companion moments, small celebrations, and [spot illustrations](#spot-illustration) that depict a specific situation.

### Modular pattern

Small repeated units on an even monospace grid evoke code or terminal output. Use them for atmosphere behind content, or let the same units morph to connect related states or reveal a result. Don't convert product UI, photos, or charts that already explain well into units.

Choose the reference that matches the job: the [koi background](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundService.ts) is ambient artwork, while the [image generation reveal](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageReveal.ts) transforms a waiting field into the result.

- **Meaning:** Keep ambient patterns behind the content. When a pattern shows a change, make the destination clear without the animation.
- **Depth:** Apply the [luminance hierarchy](#shared-visual-language) through the units themselves: unit density, glyph weight, and opacity make tone. Units stay crisp; depth comes from their values, not from blur.
- **Color:** Rest in a muted foreground, and add one [chart color](colors.design.md) or the focus accent only where attention belongs. The brightest highlights approach the foreground, so the pattern follows the theme.
- **Motion:** Animate the units, not the surrounding layout. Keep the result readable as soon as it arrives, and follow [Motion](motion.design.md#expression-and-delight).

### Gradients and glows

A **mode glow** edges an active surface to show that a mode, such as Voice Mode, is on. An **accent wash** gives a dedicated surface its moment's color as atmosphere. Choose the state before the color, and use [registered colors](../../../../src/vs/workbench/contrib/chat/common/widget/chatColors.ts) so theme overrides work.

- **Meaning:** A glow appears only while its mode is on and stays distinct from keyboard focus and clickable controls. A wash never looks like an active mode.
- **Layering:** Build light from a few soft, overlapping sources at different strengths, one clearly quieter than the other, so the color has depth instead of a flat tint. Any motion is a slow drift.
- **Placement:** A mode glow stays at the edge of the active surface. A wash stays clear of reading areas and is bold only on dedicated surfaces and the website. Neither appears inside a [spot illustration](#spot-illustration).
- **Theme:** Derive colors from theme tokens and keep text contrast over any wash. In high-contrast themes, remove washes and replace a mode glow with a solid boundary so the mode cue remains.

### Spot illustration

Use a spot illustration to explain a specific situation, concept, or step in a task. Show simplified product UI when the person needs to learn how something works, such as where a session appears after they start it. Follow [Illustration](illustration.design.md) for that treatment.

On a dedicated error page or empty state, use Blobby when its action helps tell the story, such as looking for a page that wasn't found. Keep the state and next step clear in text so the illustration can be removed without losing meaning.

## Build on the foundations

Expression can change how a story is told, not what the product promises or how its controls work. Keep content accurate and preserve standard interaction and reading conventions.

- **Access first:** Decide before building how the task, state, and next action work without art, hover, color, or motion. Hide decorative art from assistive technology, give meaningful visuals a text equivalent, and plan the [reduced-motion](motion.design.md#offer-reduced-motion) result before animating. See [Accessibility](accessibility.design.md).
- **Control:** People can skip, dismiss, or turn off optional expression, and time-limited treatments end on their own. See [Delight earns its keep](principles.design.md#7-delight-earns-its-keep).
- **Typography:** Start with the host surface's heading, body, and label roles. In the client, use [UI type roles](typography.design.md#ui-type-roles). Use monospace for code-like content, not for the surrounding copy.
- **Color:** Text keeps its theme foreground and background pair, including over a wash, and stays a solid color. [Accent](colors.design.md#reserve-accent-for-the-leading-action) marks the leading action; expressive color belongs in the artwork. Use semantic colors only for their meaning.
- **Controls:** Use standard buttons, links, toggles, and [Codicons](iconography.design.md) with default styles.
- **Spacing, shape, and layout:** Use the [spacing ramp](spacing.design.md#spacing-ramp) and [corner roles](shape.design.md#round-by-surface-role). Let artwork fill its region or bleed to the edge instead of adding decorative cards. Content and the next action lead; keep reading areas clear and follow [Layout](layout.design.md) as space narrows.
- **Text in sequences:** Give readers a consistent place to start as the artwork changes from page to page. Use a short heading and emphasize the key figure or takeaway; keep supporting text quieter.
- **Brand marks:** Identity comes from the whole experience; a logo is never required. When you use the VS Code name or logo, follow the [brand guidelines](https://code.visualstudio.com/brand). Adapt campaign ideas for the client rather than placing campaign assets in it.

For the website, start with the type and layout of an existing page with the same job. Don't apply workbench sizes to a website display heading.

## Build and review

Look for a shipped [recipe](../references/brand-expression-recipes.md#recipes) that communicates the same thing. If the task's own form tells the story better, use it and carry the shared visual language into it. Use the reference to [brief the work](../references/brand-expression-recipes.md#brief-the-work) and [review the result](../references/brand-expression-recipes.md#review-the-result).

Keep the expression only if, beside the plain version in its real surface, it helps the person do the job and still reads as VS Code in every theme, with and without motion.
