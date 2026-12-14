---
title: "Creative visual identity"
kind: "foundation"
isDraft: true
aliases:
  - "visual identity"
  - "expressive design"
  - "brand moments"
references:
  - title: "Visual Studio Code brand guidelines"
    url: "https://code.visualstudio.com/brand"
    description: "Official name, icon, and clear-space requirements."
---

# Creative visual identity

## Introduction

Use these rules for expressive work: backgrounds, illustrations, loading and reveal moments, recaps, share cards, website visuals and experiments. Each project can have its own idea, but it should still feel like VS Code.

Product illustrations that explain a concept follow [Illustration](illustration.design.md). This guidance covers seasonal, celebratory, and brand moments where texture and motion are part of the idea.

## Rules

1. **Start from the brand.** Use the official VS Code name, icon and clear space from the [brand guidelines](https://code.visualstudio.com/brand). Keep the logo intact. Use VS Code blue, theme color tokens and codicons from the `microsoft/vscode` repo before inventing new colors or icons. Don't introduce a new product or feature name without flagging it for review.

2. **Pick one or two motifs.** VS Code's visual vocabulary is binary 0s and 1s, dithering, ASCII and ANSI glyphs, and pixels. Pick the one or two that fit the idea instead of using all of them. Reuse existing assets and recipes from the repos before making new ones.

3. **Make the texture mean something.** Glyphs and dithering should form a real shape or result, like the Koi backgrounds drawn in characters or a generated image resolving out of pixels. A random code overlay that could sit on any product doesn't count. Small easter eggs are welcome when the binary actually says something.

4. **Use the chat pet sparingly.** Blobby is VS Code's chat pet (see [`chatPet*`](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts)). Most work doesn't need a character, but Blobby can add a moment of novelty, like a small reaction or celebration. If you use Blobby, reuse the existing design and colors, and keep the main content in focus.

5. **Quiet by default, loud on purpose.** Detail should reward attention without competing with the task. On the [downloads page](https://code.visualstudio.com/download), 0s and 1s only appear when you hover a platform card. Save bigger moves, like a gradient or a bright card, for short seasonal moments, and keep them to that surface. No glow, fake buttons or decoration that looks clickable.

6. **Keep one material through the motion.** Loading, transition and result should be the same material changing state. The image generation loader is a square that grows into the finished image. Ambient motion should be calm and loop cleanly, and never fake progress we can't measure. Follow [Motion](motion.design.md) for timing and reduced motion.

7. **Design for where it ends up.** Check light and dark themes (adjust density and contrast, don't just invert), small sizes, crops and real content. Anything shareable should still read as VS Code when cropped or screenshotted. Provide a deliberate reduced-motion still, keep decorative texture out of the accessibility tree, and never put required information only in a hover.

## Before it ships

- **Check the story.** Say in one sentence what someone should learn or remember. Show only the details that support it, not everything we have. Keep personal or private data off anything shareable, and let people preview exactly what they'll share.
- **Check the identity.** With the logo covered, does it still feel like VS Code? If a texture, gradient or animation could go on any product unchanged, rework it or cut it.

## Examples

- [Koi Light and Koi Dark chat backgrounds](https://github.com/microsoft/vscode/pull/345942): a meaningful glyph texture with light and dark versions and reduced-motion stills.
- [Image generation loader and reveal](https://github.com/microsoft/vscode/pull/342699): one material from loading to result.
- [Downloads page](https://code.visualstudio.com/download): quiet binary detail on hover.
