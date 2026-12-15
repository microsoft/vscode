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

Everything people see in VS Code expresses its brand: layout, controls, color, typography, language, motion, and artwork. Brand expression is the deliberate use of those elements to help people recognize VS Code and to make a moment clearer, easier, or more memorable.

This foundation is the shared home for VS Code identity and art direction. Agents use it to plan and build expressive work; people use it to brief agents and review what they produce. [Illustration](illustration.design.md) and [Motion](motion.design.md) own their subjects and link here for their expressive parts.

Work through the page in order:

1. [Start from the job](#start-from-the-job) to decide how much expression the surface needs.
2. [Stay recognizable](#stay-recognizable) to keep the work within the VS Code identity.
3. Choose a [recipe](#recipes) that matches the job, or a [brand element](#brand-elements) when no recipe fits.
4. [Brief the work](#brief-the-work) and [review the result](#review-the-result) in its intended surface.

## Start from the job

Expression should help the person do what they came to do. Find the row that matches the surface, then use the quietest treatment that supports its job. Leaving a surface plain is often the right choice.

| Surface | The job | How expression can help | Intensity |
| --- | --- | --- | --- |
| **Website and campaigns** | Help people discover VS Code and decide to download it | Carry the full identity through brand elements, illustration, and motion. [TBD: website and campaign art direction.] | Bold |
| **Onboarding** | Get a new person from first launch to a first success | Show what a step does, then get out of the way, as in [walkthroughs](../../../../src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.ts). | Measured |
| **Learning a concept** | Help people understand how something works, such as agents and sessions | Picture the concept so it is quicker to grasp than text alone, as in [Level Up with Copilot](../../../../src/vs/workbench/contrib/chat/browser/levelUp/levelUpEditor.ts). | Measured |
| **Active work** | Help the person finish the task | Communicate state, such as an image that takes shape while it generates. | Quiet |
| **Failure and recovery** | Explain what went wrong and how to fix it | Lead with the diagnosis and the recovery action. Use a [Codicon](illustration.design.md#when-to-use), not art. | Plain |
| **Between tasks** | Mark progress or offer a moment of delight | Celebrate a milestone or give an empty surface character. Keep it optional. | Measured |

- **Bold:** The full identity leads.
- **Measured:** One brand element or illustration supports the content.
- **Quiet:** Expression only communicates state.
- **Plain:** Standard components with no added expression.

If the intensity is plain, use standard components and skip to [Review the result](#review-the-result). Otherwise, continue.

## Stay recognizable

A coherent identity makes VS Code familiar and trustworthy. Build expression from the product's own language so it reads as part of the tool.

- **Start from the product.** Use existing components, [theme tokens](colors.design.md), [Codicons](iconography.design.md), and [product typography](typography.design.md). Campaign art can inspire a client treatment; derive one that fits the client rather than placing campaign assets in it.
- **Let identity come from the whole experience.** Typography, color, layout, and interaction make work feel like VS Code; a logo is never required. If you use the VS Code name or logo, follow the [brand guidelines](https://code.visualstudio.com/brand).
- **Save signature treatments for key moments.** Use a [brand element](#brand-elements) at an opening, a reveal, or a milestone. Elsewhere, choose the form that explains the point best: a sentence, a chart, real product UI, or an illustration.
- **Keep the person in control.** Let people skip, dismiss, and return to optional experiences. Make persistent effects optional, and give time-limited treatments a clear end. See [Delight earns its keep](principles.design.md#7-delight-earns-its-keep).

## Brand elements

These elements carry VS Code identity across the editor, the Agents window, and the website. Each adapts its intensity to [the job](#start-from-the-job). Where a [recipe](#recipes) uses an element, start from the recipe's shipped example.

### Blobby

Blobby is the VS Code character in both the editor and the Agents window. Reuse its existing [design and colors](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts) rather than drawing a new version, and follow [chat pet sprite creation](../../chat-pet-sprite-creation/SKILL.md) when changing its art.

- **Where it appears:** Companion moments and small celebrations. [TBD: whether Blobby appears in loading, empty, or error states, and in teaching moments that explain a concept or guide the next step.]
- **Outside the client:** [TBD: how Blobby appears on the website, in campaigns, and in other marketing material.]

### Modular pattern

Small repeated units form a recognizable subject, such as a picture drawn in glyphs or an image that resolves from a pattern. The [koi background](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundRenderer.ts) and the [image generation reveal](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageReveal.ts) use it today. It is a supported direction while its details are settled.

- **Units:** [TBD: which units to use, such as glyphs, dots, squares, or shapes derived from the logo, and their size and spacing.]
- **Fades:** [TBD: how the pattern fades in or out, including direction and opacity.]
- **Prompt vocabulary:** [TBD: a short description of the pattern that agents can use to generate consistent assets.]

### Gradients and glows

Soft color can signal a mode or set a mood. The [voice mode glow](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/media/voiceGlow.css) shows that Voice Mode is connected, and becomes a solid line in high-contrast themes.

- **Recipes:** [TBD: color stops, angles, opacity, and fade timing for each approved treatment, gathered from existing product, website, and voice mode examples.]
- **Where each fits:** [TBD: which recipes suit the client and which are limited to the website and campaigns.]

### Spot illustration

Spot illustrations share one identity in and outside the client; their purpose and intensity change with the surface. In the client, follow [Illustration](illustration.design.md) to explain a concept.

- **Outside the client:** [TBD: style, color, and subject rules for website, campaign, and editorial illustrations.]
- **Shared traits:** [TBD: what every VS Code illustration has in common, in and outside the client.]

## Recipes

Each recipe comes from a shipped example. Inspect the example before adapting it, and reuse its assets or approach when they serve the same job.

| Recipe | Job | Example | How it works |
| --- | --- | --- | --- |
| Glyph background | Between tasks | [Koi background](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundRenderer.ts) | Draw a recognizable subject in glyphs behind the content. Provide light and dark variants and a composed still for reduced motion, and let people turn it off. |
| Loading reveal | Active work | [Image generation reveal](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageReveal.ts) | Grow the loading material into the result. Show activity, not progress, unless progress can be measured. |
| Mode glow | Active work | [Voice mode glow](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/media/voiceGlow.css) | Edge the active surface in soft color while the mode is on, keeping its controls readable. Use a solid line in high-contrast themes. |
| Working mark | Active work | [Working logo](../../../../src/vs/workbench/contrib/chat/browser/widget/chatWorkingLogo.ts) | Animate the product mark while chat works on a request, with static artwork for reduced motion. Use a [conventional indicator](motion.design.md#patterned-activity) for generic loading. |
| Concept illustration | Onboarding, learning a concept | [Level Up with Copilot](../../../../src/vs/workbench/contrib/chat/browser/levelUp/levelUpIllustration.ts) | Picture one concept in simplified product UI beside the text that explains it. Follow [Illustration](illustration.design.md). |
| Character moment | Between tasks | [Blobby](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts) | Use the existing character for a brief reaction beside the content. |

## Tell a story in a dedicated surface

Some surfaces exist to present information as a sequence, such as [release notes](../../../../src/vs/workbench/contrib/update/browser/releaseNotesEditor.ts). Tell a story only on a surface built for it; in everyday work, keep text on the task, status, result, or next action. Follow [Content](content.design.md) for the writing.

1. **Start with the reader's question.** Decide what they should understand, remember, or be able to do.
2. **Choose a few accurate points** that answer it.
3. **Order them clearly.** Open with a useful frame, develop the main points, and close with a takeaway.
4. **Make each point stand on its own** so readers can follow the parts that matter to them.
5. **Offer a relevant next step** connected to the subject of the story.

## Brief the work

A clear brief gets consistent results from agents and from people. People can use this list to brief an agent; agents can use it to restate the task before starting.

- **Surface and job:** Where the work appears and what the person is trying to do there.
- **Intensity:** The level from [Start from the job](#start-from-the-job), and what the expression should add.
- **Recipe or element:** The [recipe](#recipes) or [brand element](#brand-elements) to start from, with a link to its shipped example.
- **Real materials:** Product components, theme tokens, Codicons, and existing assets to use.
- **States:** Light, dark, and high-contrast themes; reduced motion; and how the treatment ends or is dismissed.
- **Open decisions:** Any `[TBD]` on this page that the work depends on. Raise it with a designer rather than settling it in the work.

For example: "Add a Level Up with Copilot illustration for a new technique. Measured intensity: one concept illustration beside the explanatory text. Start from the concept illustration recipe and reuse parts from the [illustration kit](../../../../src/vs/workbench/contrib/chat/common/levelUp/illustrations/illustrationKit.ts). Support light, dark, and high-contrast themes, and use the final frame as the reduced-motion still."

## Review the result

Judge the work in its intended surface, with representative content, beside the plain version.

- **Job:** The expression helps the person do what they came to do, and the next action stays clear.
- **Identity:** The work feels like VS Code through its typography, color, layout, and interaction, including in small or cropped versions.
- **Restraint:** The treatment is the quietest one that does the job, and signature treatments appear only at key moments.
- **Themes:** Density and contrast work in light, dark, high-contrast, and custom themes.
- **Motion:** The work follows [Motion](motion.design.md#expression-and-delight), with a composed still for reduced motion.
- **Access:** Decorative art is hidden from assistive technology, and required information is available without art, hover, or motion. See [Accessibility](accessibility.design.md).
