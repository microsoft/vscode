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

- **Units:** Start with a silhouette on a fixed grid. Vary the density of the marks to describe its shape. Leave cells empty where the background should show through.
- **Fades:** Keep the strongest contrast on the subject. Fade the pattern before it reaches text or controls. Check that the subject still reads at the smallest intended size.
- **Prompt vocabulary:** Name the subject, grid, marks, negative space and what changes over time. For example: "Draw the fish with the characters themselves. Leave the water between them empty."

Use the reference that fits the job. The koi are finished artwork. The image reveal generates its grid from the state of a request.

| Example | Try this prompt |
| --- | --- |
| [Koi Light](../../../../src/vs/sessions/services/chatBackground/browser/media/koi-light-static.webp) and [Koi Dark](../../../../src/vs/sessions/services/chatBackground/browser/media/koi-dark-static.webp) | "Draw koi from above on a fixed character grid. Use denser marks for the body, sparse fins and a forked tail. Keep the warm patches inside the silhouettes. Let the fish drift around the edges of the empty chat, away from the input. Match the 30-second loop and compose a still for each theme. Hide the background in high contrast." |
| [Image generation](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageGlyphSurface.ts) | "Start with a square field of `0` and `1` in `descriptionForeground` at 10%, 20%, 30% and 40% opacity. Pass a crest of `· : = + * #` through the grid. Let the same cells pick up the image's colors and resolve into the result. Keep the loading status available without the texture. Skip the animated reveal in reduced motion and high contrast." |

For the image example, reuse `getGlyphMessageBit` to repeat `happy_coding!` in binary across rows. The crest mixes `focusBorder` toward `foreground`. The [wave](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageTextures.ts) signals activity, not how much time remains.

### Gradients and glows

Soft color can signal a mode or set a mood. The [voice mode glow](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/media/voiceGlow.css) shows that Voice Mode is connected, and becomes a solid line in high-contrast themes.

Choose the state before the color. Use the [registered chat colors](../../../../src/vs/workbench/contrib/chat/common/widget/chatColors.ts) so theme overrides work. These values describe existing examples, not defaults for every surface.

| Job | Color and placement | Motion and exit |
| --- | --- | --- |
| Voice Mode is connected | Use `chat.voiceListeningGlow` when set, otherwise `chat.voiceGlowBaseColor`, which defaults to `focusBorder`. The [rim](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/voiceGlow.ts) targets 3:1 contrast against `input.background`. Its elliptical gradients form a hairline, an inner wash fading over 28 px at full size and a blurred outer edge. | The [controller](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/voiceGlowController.ts) uses a 2.3 s cycle, responds to audio and fades opacity over 600 ms. Hold a still rim for reduced motion. In high contrast, use a solid `charts.blue` line, or `charts.orange` for a warning. |
| A chat request is running | The optional [working border](../../../../src/vs/workbench/contrib/chat/browser/widget/media/chat.css) uses `chat.inputWorkingBorderColor1`, which defaults to `button.background` in light and dark themes. Start the conic gradient at 135 degrees. Use these angle and opacity pairs: `0deg 0%`, `20deg 90%`, `30deg 100%`, `50deg 60%`, `90deg 0%`. | Fade the border in and out over 350 ms. Let the [input](../../../../src/vs/workbench/contrib/chat/browser/widget/input/chatInputPart.ts) set the rotation period from its width. Keep the status text and Cancel action when motion is off. |
| A visitor is choosing a download | The [download page](https://code.visualstudio.com/download) uses two radial washes of the site's `--dl-accent`. They start at 5% and 3% opacity and fade to transparent at 78% and 80% respectively. | "On a platform card, reveal a faint field of binary digits near the pointer. Fade it before the card edges. Keep the download action readable without hover or motion." Keep the pointer effect on the website. |

For a dedicated story, [Reflections](https://github.com/microsoft/vscode/pull/352694) proposes a different treatment. Try: "Show one statistic per page. Build a related shape from dithered glyphs. Use one `charts.*` accent at 24% in the upper left and 15% in the lower right. Fade each corner to transparent. Keep the full page readable as a still." This is a proposal for that story, not a background for active work.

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

### Test the guidance on a new task

To test the guidance rather than a prescribed effect, give the agent a job without naming a treatment:

> Show that a request is running while I type a follow-up in the VS Code chat input. Let me cancel it. Show what happens if the connection fails and I retry.

1. Keep the task, component, sample content and model fixed. Try the brief in fresh sessions. Save the exact prompt and guidance revision with each result.
2. Compare each result with the existing composer at the same moment. Can you tell work is still running, find Cancel and keep typing? Check that [one cue leads](motion.design.md#let-one-cue-lead) and stops when work ends.
3. Ask what helped or got in the way before showing the intended recipe. Record the reason alongside the preference. If the same problem recurs, change one instruction and try it on another task.

For a separate comparison, try the [six-dot indicator](../../../../src/vs/base/browser/ui/pixelSpinner/pixelSpinner.ts) beside Cancel, a glyph wave beside the status, or a soft edge on the input. Try each **instead of** the working mark. On failure, replace the cue with a plain explanation and a retry action.

## Review the result

Judge the work in its intended surface, with representative content, beside the plain version.

- **Job:** The expression helps the person do what they came to do, and the next action stays clear.
- **Identity:** The work feels like VS Code through its typography, color, layout, and interaction, including in small or cropped versions.
- **Restraint:** The treatment is the quietest one that does the job, and signature treatments appear only at key moments.
- **Themes:** Density and contrast work in light, dark, high-contrast, and custom themes.
- **Motion:** The work follows [Motion](motion.design.md#expression-and-delight), with a composed still for reduced motion.
- **Access:** Decorative art is hidden from assistive technology, and required information is available without art, hover, or motion. See [Accessibility](accessibility.design.md).
