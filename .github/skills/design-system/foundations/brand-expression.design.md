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

Use one VS Code identity everywhere and scale its intensity to the context. Use expression to welcome, teach, or celebrate, and to make work easier or more satisfying without competing with the task.

## Match intensity to the context

Keep the identity constant; change its size, saturation, detail, and motion.

| Context | Intensity | Examples |
| --- | --- | --- |
| **Outside the product** | Bold | Marketing, website, release posts, documentation, and social. Full-bleed motifs, saturated gradients, and large type fit here. |
| **Between tasks in the product** | Measured | Walkthroughs, welcome, milestones, recaps, personalized backgrounds, empty and idle surfaces, and easter eggs. |
| **Working surfaces** | Quiet by default | Keep standard treatments unless expression supports the task, such as an image reveal that connects the loading state to the result. |

**Campaign treatments allowed in the product, and where:** [TBD]

## Bring expression into the product

- **Translate, don't paste.** Keep the campaign motif; drop its full-bleed composition and fixed colors. Use [theme tokens](colors.design.md) so it holds up in light, dark, high-contrast, and custom themes.
- **Treat the entry point as a working surface.** A badge, banner, or highlighted button leading to an optional experience sits beside someone's work. Keep it quiet and give it an end date.
- **Design for the hundredth view.** Let anything seen often settle after the first view. Stop ambient motion when work resumes or the surface leaves view.
- **Never block or delay.** Let people skip, dismiss, and return. Keep features usable without finding an easter egg.
- **Keep decoration inert.** Art must not look clickable, glow like focus, or compete with the next action.

**Seasonal lifetime, idle behavior, and easter egg review:** [TBD]

## Stay recognizable

- **Start from the identity.** Use the [official name and icon](https://code.visualstudio.com/brand), [Codicons](iconography.design.md), and [product typography](typography.design.md). Don't coin product names or new mascots; keep the [chat pet](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts) in its companion role.
- **Use code-native motifs.** Choose one or two: binary, dithering, ASCII and ANSI glyphs, or pixels. Make the texture form a real subject, such as a koi drawn in glyphs, not a random code overlay.
- **Avoid generic styling.** Ornamental glows, glass, stock sparkles, and emoji-heavy copy could belong to any product.
- **Cover the logo.** The work should still read as VS Code, including when cropped or shared.

**Shared assets and owners, brand palette versus theme colors, and shared style with [explanatory illustration](illustration.design.md):** [TBD]

### Start from existing work

Treat these as references, not defaults for other surfaces.

- [Koi backgrounds](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundRenderer.ts): meaningful glyph texture with theme variants and reduced-motion stills.
- [Image generation reveal](../../../../src/vs/workbench/contrib/chat/browser/widget/chatContentParts/toolInvocationParts/chatImageGenerationProgressPart.ts): one material carried from loading to result.
- [Working logo](../../../../src/vs/workbench/contrib/chat/browser/widget/chatWorkingLogo.ts): an illustrated primary working state.
- [Download page](https://code.visualstudio.com/download): quiet binary detail on hover.
- Minimap gradient and ASCII art for editorial use: [TBD]

## Brief generated work

Give agents and image generators a brief, not an open prompt: the surface, the person's goal, the intensity, the motif, when it ends, and the real tokens and assets. Reject output that invents a palette, icons, or names.

**Use of generated artwork and image models:** [TBD]

## Review checklist

- **Restraint:** The task stays in focus with real content, at small sizes, and on repeat visits.
- **Themes:** Light, dark, and high-contrast versions each have adjusted density and contrast, not just inverted colors.
- **Motion:** It follows [Motion](motion.design.md#expression-and-delight), and reduced motion shows a deliberate still that keeps the meaning.
- **Access:** Decorative texture is hidden from assistive technology; nothing required lives only in art, hover, or motion.
- **Content:** The art supports one true story, following [Content](content.design.md#choose-what-story-to-tell) for facts, privacy, and sharing.
