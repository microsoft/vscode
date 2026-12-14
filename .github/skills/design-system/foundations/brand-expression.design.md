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
  - title: "Fluent 2 onboarding"
    url: "https://fluent2.microsoft.design/onboarding"
    description: "Relevance, timing, and optionality for introductions that serve the person's goal."
---

# Brand expression

## Introduction

The product UI is itself an expression of the VS Code brand. Keep its identity coherent across surfaces, and scale expressive treatments to the context so they support work without competing with it.

## Match intensity to the context

Start with what the person is trying to do. Be quiet by default and loud on purpose: choose the quietest treatment that helps, or leave the surface plain.

| Context | Intensity | Examples |
| --- | --- | --- |
| **Outside the product** | Up to bold | Marketing and editorial visuals can lead with the artwork. Scale it back in docs and tutorials where someone is following steps. |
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

- **Use the official identity.** Follow the [brand guidelines](https://code.visualstudio.com/brand) for the name and mark; keep the mark intact and preserve its clear space. Start with [Codicons](iconography.design.md) and [product typography](typography.design.md). Flag proposed new names for review.
- **Use visual cues with purpose.** A matrix-like grid or the koi formed from glyphs in chat backgrounds are examples of recognizable treatments, not treatments that every feature should repeat. Use a cue when it helps explain a subject, show something taking shape, or highlight a meaningful detail.
- **Repeat cues selectively.** A chosen visual cue can build recognition at key moments, such as an opening or reveal. Let product typography, color, layout, and interaction carry the identity elsewhere, and choose the form that best explains each point: a sentence, a chart, real product UI, or an illustration.
- **Bring characters in for a moment.** Use a character when it adds to the moment, such as a small reaction in a companion experience. Reuse the [chat pet's](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts) existing design and colors.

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
| Gradient | A short-lived in-product campaign surface | Adapt the colors to the active theme and end the treatment with the campaign. |
| ASCII or dithered image | A small in-product decorative moment | Make the subject recognizable at its displayed size. Keep necessary text as real text. |
| Character, such as the chat pet | Companion moments and small celebrations | Use the existing design for a brief reaction beside the content. |
| Spot illustration | Onboarding, walkthroughs, empty states | Explain one concept, following [Illustration](illustration.design.md). |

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

- **Identity:** Cover the logo and check small or cropped versions. Rework anything that could move unchanged to an unrelated product.
- **Restraint:** Compare with the plain treatment in context. Keep expression where it adds something and the task stays in focus. Use a recurring visual treatment selectively, and choose the form that explains each point best.
- **Themes:** Tune density and contrast for light, dark, high-contrast, and custom themes.
- **Motion:** Follow [Motion](motion.design.md#expression-and-delight). For reduced motion, design a composed still.
- **Access:** Hide decorative texture from assistive technology. Keep required information available without art, hover, or motion.
- **Story:** The art supports the main takeaway. Check that each personal insight is grounded in its source and that sharing stays in the person's control.
