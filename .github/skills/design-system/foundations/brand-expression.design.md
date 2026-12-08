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

Give expressive moments in product UI, such as backgrounds, recaps, celebrations, and share cards, a recognizable VS Code identity. This guidance does not cover controls, status, or everyday workflows.

> **Draft guidance.** Treat recipes as examples to learn from, not approved system-wide styles. `[TBD]` marks incomplete guidance.

## Why this needs art direction

Expressive work has the most freedom and the least existing guidance. Generated or improvised visuals can drift from the product's design language, and that drift costs trust.

VS Code is a professional tool. Expression should make it feel crafted and personal without looking like a different product, a marketing page, or a novelty app. Apply [Delight earns its keep](principles.design.md#7-delight-earns-its-keep) first: expression must still help someone recognize, understand, or remember something.

## Choose the level of expression

Start with the person's goal, not the effect. Choose the quietest treatment that helps. If nothing needs highlighting, leave the surface plain.

| Level | Where it fits | What it looks like | Keep in check |
| --- | --- | --- | --- |
| **Quiet** | Persistent surfaces people work beside | Subtle texture or detail that rewards attention | Never competes with content or reads as interactive |
| **Accent** | A moment the person chose, such as a personalized background | One motif, theme-aware, calm ambient motion | Opt-in; easy to turn off |
| **Moment** | Occasional experiences such as a welcome, a milestone, or a seasonal recap | A deliberate composition with a story and one focal point | Bound the treatment; never block the task |

For onboarding, decide what someone should be able to do next. Show the introduction where it helps with that task, and make the benefit clear before they open it. Let people skip optional moments and find them again while they're available.

Keep errors, warnings, and routine progress plain. Use the owning components and [iconography](iconography.design.md) for dense, repeated UI such as menus and lists. A scoped primary working state follows [Motion](motion.design.md#expression-and-delight).

A more prominent entry point borrows attention from the workbench, even when the destination is optional. When considering a seasonal accent, decide what earns that attention and when the accent should go away.

**Seasonal entry points and lifetime:** [TBD]

## Start from the identity

- Use the official product name and icon from the [brand guidelines](https://code.visualstudio.com/brand). Keep the logo intact.
- Build from theme [color tokens](colors.design.md), [Codicons](iconography.design.md), and product typography before inventing colors, icons, or type.
- Don't coin a new product or feature name inside an expressive moment; flag it for review.
- Expression should read as VS Code with the logo covered. If it could ship unchanged on any product, rework it or cut it.

**Brand palette and its relationship to theme colors:** [TBD]

## Choose a motif

VS Code's expressive vocabulary draws from the material of code and screens. Pick one or two motifs that fit the idea rather than combining all of them.

| Motif | Reads as | Use it to |
| --- | --- | --- |
| **Binary** | 0s and 1s | Hint at the code underneath, often as quiet detail |
| **Dithering** | Ordered pixel patterns and tonal steps | Build shape and gradient without photographic effects |
| **ASCII and ANSI glyphs** | Characters drawn as imagery | Draw a real subject in text characters |
| **Pixels** | A visible grid that resolves into an image | Show something forming or arriving |

Make texture mean something. Glyphs and dithering should form a real shape or result, such as a koi drawn in characters. A random code overlay that could sit on any product doesn't count.

**Shared style for expressive art and explanatory illustration, including gradients and texture:** [TBD]

### Reuse existing recipes

Start with an existing recipe when it fits the purpose. These are scoped examples, not an approved library or a reason to add the same effect elsewhere.

| Recipe | Shows | Source |
| --- | --- | --- |
| **Koi backgrounds** | A meaningful glyph texture with light and dark versions and reduced-motion stills | [Chat background media](../../../../src/vs/sessions/services/chatBackground/browser/media/) and [renderer](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundRenderer.ts) |
| **Image generation reveal** | One material from loading to result: a square that grows into the image | [Generation progress](../../../../src/vs/workbench/contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatImageGenerationProgressPart.ts) |
| **Working logo** | An illustrated primary working state | [Working logo](../../../../src/vs/workbench/contrib/chat/browser/widget/chatWorkingLogo.ts) |
| **Download page detail** | Quiet binary detail that appears on hover | [Download page](https://code.visualstudio.com/download) |
| **Minimap gradient and ASCII art** | Brand assets used in documentation and newsletters | [TBD] |

**Shared asset library and reusable recipes:** [TBD]

## Keep characters in their role

The chat pet brings character to its companion experience. Most work doesn't need one. For a small reaction or celebration, reuse its existing design, colors, and [component](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts). Keep the main content in focus.

Don't invent a new mascot, restyle the existing one for a single feature, or use it to explain errors. The [sprite workflow](../../chat-pet-sprite-creation/SKILL.md) owns character art.

**Character usage beyond the companion experience:** [TBD]

## Move as one material

Carry the motif through the movement rather than adding an unrelated flourish. Follow [Motion](motion.design.md#expression-and-delight) to choose and evaluate the choreography, including its reduced-motion alternative.

## Tell a true story

Let the artwork and motion reinforce the story, not introduce a second one. [Content](content.design.md#choose-what-story-to-tell) owns story selection, voice, and the handling of personal data. Expression must never make data look more certain, complete, or public than it is.

## Design for where it ends up

- **Themes:** Check light, dark, and high-contrast themes. Adjust density and contrast for each; don't just invert.
- **Size and crop:** Check small sizes, crops, and real content. Shareable work should still read as VS Code when cropped or screenshotted.
- **Reduced motion:** Provide a deliberate still, not a frozen mid-animation frame.
- **Assistive technology:** Keep decorative texture out of the accessibility tree. Never put required information only in a hover or an animation.
- **Affordance:** No glow, fake buttons, or decoration that looks clickable.

## Direct generated work

Agents and generators produce plausible visuals quickly, which makes drift easy. Give them a direction, not an open brief.

- Name the level of expression, the one or two motifs, and the recipe to start from.
- Supply the real tokens, assets, and components; don't let the generator invent a palette or iconography.
- Reject generic styling that could belong to any product, such as decorative gradients, glows, glass effects, emoji-heavy copy, or stock sparkle imagery.
- Evaluate the result against the checklist below.

**Use of generated artwork and image models:** [TBD]

## Review checklist

- **Story:** One sentence states what someone should learn or remember, and every element supports it.
- **Identity:** With the logo covered, the work still feels like VS Code.
- **Restraint:** The level of expression fits the surface, and the task stays in focus.
- **Trust:** Data is accurate, its source is clear, and nothing private is exposed or shared without preview.
- **Access:** The moment works in every theme, with reduced motion, and without the visuals.
