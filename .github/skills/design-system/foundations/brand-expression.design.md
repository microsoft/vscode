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

The product UI is itself an expression of the VS Code brand. Keep its identity coherent across surfaces, and scale expressive treatments to the context so they support work without competing with it.

This foundation is the shared home for VS Code identity and art direction. [Illustration](illustration.design.md) and [Motion](motion.design.md) own their subjects and link here when their work is expressive.

## Match intensity to the context

Start with what the person is trying to do. A treatment that works on a marketing page can compete with active work in the client. Choose the quietest treatment that helps, or leave the surface plain.

| Context | Intensity | Examples |
| --- | --- | --- |
| **Between tasks in the product** | Measured | Walkthroughs, welcome, milestones, recaps, personalized backgrounds, empty and idle surfaces, and easter eggs. |
| **Working surfaces** | Quiet by default | Keep standard treatments unless expression supports the task, such as an image reveal that connects the loading state to the result. |

## Expression in the client UI

Every part of the client UI—from its layout and controls to color, typography, language, motion, and illustration—expresses the VS Code brand. A coherent identity helps people recognize the product and creates a familiar, trustworthy working environment. Carefully chosen expression can also support productivity by clarifying information or state, guiding attention, and making meaningful moments easier or more satisfying. Expression is not decoration by default; artwork is one possible tool.

Use campaign artwork and marketing material as optional references when exploring visual direction. Derive treatments that fit client UI rather than assuming those assets belong in the product.

- **Build on the product's visual language.** Use existing components, [theme tokens](colors.design.md), [Codicons](iconography.design.md), and [product typography](typography.design.md).
- **Choose expression for a reason.** Use illustration, motion, color, shape, or interaction when it clarifies information, signals state, guides attention, or adds to a meaningful experience.
- **Keep the task in focus.** Give the next action and focus states clear priority. When a task fails, show the standard error message and recovery action.
- **Respect people's time and control.** Let people skip, dismiss, and return to optional experiences. Make persistent effects optional, and give time-limited treatments a clear end.

## Stay recognizable

- **Use the official identity.** Start with [Codicons](iconography.design.md) and [product typography](typography.design.md). If you include the VS Code name or logo, follow the [brand guidelines](https://code.visualstudio.com/brand). Keep any logo intact and preserve its clear space. Flag proposed new names for review.
- **Use visual cues with purpose.** A [modular pattern](#modular-pattern), such as the koi formed from glyphs in chat backgrounds, is a recognizable treatment, not one that every feature should repeat. Use a cue when it helps explain a subject, show something taking shape, or highlight a meaningful detail.
- **Repeat cues selectively.** A chosen visual cue can build recognition at key moments, such as an opening or reveal. Let product typography, color, layout, and interaction carry the identity elsewhere, and choose the form that best explains each point: a sentence, a chart, real product UI, or an illustration.
- **Bring characters in for a moment.** Use [Blobby](#blobby) when it adds to the moment, such as a small reaction in a companion experience.

### Start from existing work

Inspect the closest example before inventing a treatment. Reuse its assets or approach when they serve the same purpose.

- [Koi backgrounds](https://github.com/microsoft/vscode/pull/345942): use glyphs to draw the subject, with theme variants and a composed still for reduced motion. See the [background renderer](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundRenderer.ts).
- [Image generation reveal](https://github.com/microsoft/vscode/pull/342699): carry the same form from loading into the result, without implying measurable progress. See the [preview implementation](../../../../src/vs/workbench/contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatImageGenerationProgressPart.ts).
- [Working logo](../../../../src/vs/workbench/contrib/chat/browser/widget/chatWorkingLogo.ts): an illustrated primary working state.

### Recipes

| Asset | Where it fits | Recipe |
| --- | --- | --- |
| Glyph backgrounds, such as Koi | Optional backgrounds and empty surfaces | Draw a recognizable subject in glyphs. Provide theme variants and a composed still. Keep it behind content and let people turn it off. |
| Loading reveal | A result that takes time to arrive | Grow the same material into the result. Show activity unless progress can be measured. |
| Editorial feature | A dedicated product surface, such as release notes or a time-limited recap | Present a few useful points in a clear sequence. Use a recognizable treatment at the opening or a key reveal, not throughout. |
| Share image | An optional export from a product experience | Make it recognizable as VS Code when cropped. Follow [personal data and sharing](#handle-personal-data-and-sharing). |
| Gradient | A short-lived in-product campaign surface | Adapt the colors to the active theme and end the treatment with the campaign. See [Gradients and fades](#gradients-and-fades). |
| ASCII or dithered image | A small in-product decorative moment | Make the subject recognizable at its displayed size. Keep necessary text as real text. |
| Character, such as [Blobby](#blobby) | Companion moments and small celebrations | Use the existing design for a brief reaction beside the content. |
| Spot illustration | Onboarding, walkthroughs, empty states | Explain one concept, following [Illustration](illustration.design.md) and [Spot illustration](#spot-illustration). |

## Brand elements

These elements carry VS Code identity across the editor, the Agents window, and surfaces outside the client. Each one adapts its intensity to the [context](#match-intensity-to-the-context).

### Blobby

Blobby is the VS Code character in both the editor and the Agents window. Reuse its existing [design and colors](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts) rather than drawing a new version.

- **Where it appears:** Companion moments and small celebrations. [TBD: whether Blobby appears in loading, empty, or error states, and in teaching moments that explain a concept or guide the next step.]
- **Outside the client:** [TBD: how Blobby appears on the website, in campaigns, and in other marketing material.]

### Modular pattern

Small repeated units can form a recognizable subject, such as a picture drawn in glyphs or an image that resolves from a pattern. The [koi backgrounds](#start-from-existing-work) and [image generation reveal](#start-from-existing-work) are current examples.

- **Units:** [TBD: which units to use, such as glyphs, dots, squares, or shapes derived from the logo, and their size and spacing.]
- **Fades:** [TBD: how the pattern fades in or out, including direction and opacity.]
- **Prompt vocabulary:** [TBD: a short description of the pattern that agents can use to generate consistent assets.]

### Gradients and fades

Use a gradient or a motion fade when it supports a moment, such as a campaign surface or an active voice session. Adapt its colors to the active theme.

- **Recipes:** [TBD: color stops, angles, opacity, and fade timing for each approved treatment, gathered from existing product, website, and voice-mode examples.]
- **Where each fits:** [TBD: which recipes suit the client UI and which are limited to the website and campaigns.]

### Spot illustration

Spot illustrations share one identity across the client and outside it, while their purpose and intensity change with the context. In the client, follow [Illustration](illustration.design.md) for explanatory artwork.

- **Outside the client:** [TBD: style, color, and subject rules for website, campaign, and editorial illustrations.]
- **Shared traits:** [TBD: what every VS Code illustration has in common, in and outside the client.]

## Choose what story to tell

Use editorial storytelling only in dedicated product surfaces whose purpose is to present it, such as release notes or a time-limited recap. VS Code is a development tool, not an article browser. In everyday work surfaces, keep text focused on the task, status, result, or next action.

For a dedicated editorial experience, follow [Content](content.design.md) for the writing and use these choices to make the story useful:

1. **Start with the reader's question.** Decide what they should understand, remember, or be able to do.
2. **Choose a few relevant points.** Use accurate information that serves the reader's question; do not try to cover everything.
3. **Give the story a clear sequence.** Open with a useful frame, develop the main points, and close with a takeaway or next step.
4. **Make each point understandable on its own.** Let readers follow the parts that matter to them without needing every section.
5. **Offer a relevant next step.** Connect an optional suggestion to the subject of the story and honor the person's feature settings.

Keep facts, data disclosures, and product promises precise. Let warmth or playfulness support the message rather than compete with it.

### Handle personal data and sharing

- **Verify personal claims.** Use a reliable source and describe uncertainty when the information is incomplete.
- **Put people in control of sharing.** Keep identifying details out by default and show exactly what will be shared before export.
- **Respect existing settings.** Honor the person's data and feature settings, and describe data collection and use accurately.

## Brief generated work

Name the surface, the person's goal, and what the expression should add. Specify the intensity, visual treatment, reference, and when the effect ends.

Supply the real assets and tokens. Judge the result in its intended surface with representative content.

## Review checklist

- **Identity:** Check that the design feels like VS Code through its typography, colors, layout, or interactions, without relying on a logo. Review small or cropped versions where applicable.
- **Restraint:** Compare with the plain treatment in context. Keep expression where it adds something and the task stays in focus. Use a recurring visual treatment selectively, and choose the form that explains each point best.
- **Themes:** Tune density and contrast for light, dark, high-contrast, and custom themes.
- **Motion:** Follow [Motion](motion.design.md#expression-and-delight). For reduced motion, design a composed still.
- **Access:** Hide decorative texture from assistive technology. Keep required information available without art, hover, or motion.
- **Story:** The art supports the main takeaway. Check that each personal insight is grounded in its source and that sharing stays in the person's control.
