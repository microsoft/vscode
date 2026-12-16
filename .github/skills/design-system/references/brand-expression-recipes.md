# Brand expression recipes

Use this reference after [Brand expression](../foundations/brand-expression.design.md) has set the surface's job, intensity, and element. It holds working detail that changes as treatments are refined; when it disagrees with the foundation, follow the foundation.

## Recipes

Each recipe comes from a shipped example. Read the example's source before adapting it, and reuse its assets when they serve the same job.

| Recipe | Job | Example | How it works |
| --- | --- | --- | --- |
| Glyph background | Between tasks | [Koi background](../../../../src/vs/workbench/contrib/sessions/browser/chatBackgroundService.ts) | Draw a recognizable subject in glyphs behind the content. Ship light and dark variants and a static still for reduced motion. Hide it in high contrast and let people turn it off. |
| Loading reveal | Active work | [Image generation reveal](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageReveal.ts) | Transform loading glyphs into the result. Show activity, not progress, unless progress can be measured. See [reveal checks](#check-a-reveal). |
| Mode glow | Active work | [Voice Mode glow](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/media/voiceGlow.css) | Edge the active surface in soft color. Keep an explicit mode cue that stays clear without the glow or keyboard focus. |
| Working mark | Active work | [Working logo](../../../../src/vs/workbench/contrib/chat/browser/widget/chatWorkingLogo.ts) | Animate the product mark while chat works on a request, with static artwork for reduced motion. Use a [conventional indicator](../foundations/motion.design.md#patterned-activity) for generic loading. |
| Concept illustration | Onboarding, learning a concept | [Level Up with Copilot](../../../../src/vs/workbench/contrib/chat/browser/levelUp/levelUpIllustration.ts) | Picture one concept in simplified product UI beside the text that explains it. Follow [Illustration](../foundations/illustration.design.md). |
| Character moment | Between tasks | [Blobby](../../../../src/vs/workbench/contrib/chat/browser/widget/chatPetWidget.ts) | Use the existing character for a brief reaction beside the content. |
| Milestone celebration | Between tasks | [Completion confetti](../../../../src/vs/base/browser/ui/animations/animations.ts) | Prefer a visual that explains the accomplishment. A burst can acknowledge it once, but it should not cover status, controls, or the completed result. |

### Draft recipes

These treatments come from a seasonal year-in-review experience and are still being evaluated. Don't use them as product defaults; try each independently and [evaluate](#evaluate-a-recipe) it before promotion.

| Recipe | When to try it | Build it with | Check |
| --- | --- | --- | --- |
| Dithered cell artwork | A recognizable shape, chart, or background supports the message. | [Modular pattern construction](#build-the-modular-pattern) | The subject reads at a glance, and fades still look like discrete cells. Cells that encode data keep their meaning and have a text equivalent. |
| Corner accent wash | A dedicated surface needs color to mark a moment without adding a panel. | [Gradient and glow construction](#build-gradients-and-glows) | The headline and action still lead, and removing the wash loses no information. |
| Same-material transition | Two related scenes or states, where motion shows the connection. | [Modular pattern motion](#build-the-modular-pattern) | The destination makes sense on its own and appears immediately with reduced motion. A loading reveal never implies a completion estimate. |

## Build the modular pattern

These notes support the [modular pattern](../foundations/brand-expression.design.md#modular-pattern).

The [image generation reveal](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageGlyphSurface.ts) and its [textures](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageTextures.ts) are the most complete reference. The values below are starting points taken from it; tune them in the real surface.

- **Subject:** Start with a silhouette on a fixed grid. Vary the density of the marks to describe its shape, and leave cells empty where the background should show through. Check that the subject still reads at the smallest intended size.
- **Units:** Use one or two unit types per piece: binary 0s and 1s, shade blocks, small squares, or terminal-style lines and dots. A glyph ramp from light to heavy, such as `· : = + * #`, carries tone through shape as well as opacity. [TBD: the approved set, including any shapes derived from the logo.]
- **Grid and scale:** Place units on an even grid in the editor font, with cells close to the surrounding text size. Change scale between stages rather than within one: a coarse grid while waiting, then a grid at half size as the subject resolves. [TBD: unit size and spacing for each surface.]
- **Tone ramp:** Rest most units at low opacity, around 10–40% of a muted foreground, in several steps. Shape the subject with mid tones, around 35–80%, mixed toward the accent. Keep near-full foreground for a few focal units. An ordered (Bayer) dither or glyph weight fills the steps between, so the subject keeps soft edges without blur.
- **Depth and variation:** Block in the focal shape and its mid tones before adding texture. Vary density and glyph weight across regions, not just opacity cell by cell. Add a dim offset layer or sparse twinkle only if it reinforces the subject.
- **Calm areas:** Leave most of the surface near empty. Fade the pattern before it reaches text or controls. If the still looks like an even field at the intended size, remove marks and widen the tone differences before adding motion.
- **Intensity:** Quiet confines a small or sparse field to the result area. Measured places one subject behind or beside the content. Bold lets the units form the main image of a dedicated surface, such as a story's charts.
- **Motion:** A wave can use a soft leading edge and an eased, fading tail. Tune it in context rather than copying the example's timing. Keep data units still once placed, and use standard [content replacement](../foundations/motion.design.md#content-replacement) for text and controls.

A good prompt names the subject, grid, marks, negative space, and what changes over time. These prompts describe the shipped examples:

| Example | Prompt |
| --- | --- |
| [Koi light](../../../../src/vs/sessions/services/chatBackground/browser/media/koi-light-static.webp) and [koi dark](../../../../src/vs/sessions/services/chatBackground/browser/media/koi-dark-static.webp) | "Draw koi from above on a fixed character grid. Use denser marks for the body, sparse fins, and a forked tail. Keep the warm patches inside the silhouettes. Let the fish drift around the edges of the empty chat, away from the input. Match the 30-second loop and compose a still for each theme. Hide the background in high contrast." |
| [Image generation](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageGlyphSurface.ts) | "Start with a square field of `0` and `1` in `descriptionForeground` at 10%, 20%, 30%, and 40% opacity. Pass a crest of `· : = + * #` through the grid. Let the same cells pick up the image's colors and resolve into the result. Keep the loading status available without the texture. Skip the animated reveal in reduced motion and high contrast." |

For the image example, reuse `getGlyphMessageBit` to repeat `happy_coding!` in binary across rows. The crest mixes `focusBorder` toward `foreground`. The [wave](../../../../src/vs/workbench/contrib/chat/browser/attachments/chatImageTextures.ts) signals activity, not how much time remains.

### Check a reveal

- Use the same alignment for the waiting field and the result. Change the density inside the frame rather than shifting surrounding content. Preserve the final frame's geometry when it is known.
- Start the reveal when the result is ready. Make the result recognizable early in the transition; don't replay the waiting wave or make someone wait for the full settle to see it.
- If work fails, replace the activity cue with the explanation and recovery action. With reduced motion or high contrast, keep the status and show the result without the animated texture.

## Build gradients and glows

These notes support [gradients and glows](../foundations/brand-expression.design.md#gradients-and-glows). The values below describe existing examples, not defaults for every surface.

| Job | Color and placement | Motion and exit |
| --- | --- | --- |
| Voice Mode is connected | Use `chat.voiceListeningGlow` when set, otherwise `chat.voiceGlowBaseColor`, which defaults to `focusBorder`. The [rim](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/voiceGlow.ts) targets 3:1 contrast against `input.background`. Its elliptical gradients form a hairline, an inner wash fading over 28 px at full size, and a blurred outer edge. | The [controller](../../../../src/vs/workbench/contrib/chat/browser/voiceClient/voiceGlowController.ts) uses a 2.3 s cycle, responds to audio, and fades opacity over 600 ms. Hold a still rim for reduced motion. In high contrast, use a solid `charts.blue` line, or `charts.orange` for a warning. |
| A chat request is running | The optional [working border](../../../../src/vs/workbench/contrib/chat/browser/widget/media/chat.css) uses `chat.inputWorkingBorderColor1`, which defaults to `button.background` in light and dark themes. The conic gradient starts at 135 degrees, with these angle and opacity pairs: `0deg 0%`, `20deg 90%`, `30deg 100%`, `50deg 60%`, `90deg 0%`. | The border fades in and out over 350 ms. The [input](../../../../src/vs/workbench/contrib/chat/browser/widget/input/chatInputPart.ts) sets the rotation period from its width. Keep the status text and Cancel action when motion is off. |
| A visitor is choosing a download | The [download page](https://code.visualstudio.com/download) uses two radial washes of the site's `--dl-accent`, starting at 5% and 3% opacity and fading to transparent at 78% and 80%. | On a platform card, a faint field of binary digits can appear near the pointer and fade before the card edges. Keep the download action readable without hover or motion, and keep pointer effects on the website. |

- **Corner accent wash (draft):** Use one theme accent for the moment. Fade two soft radial washes from opposing corners into the base surface, one quieter than the other, for example about 24% and 15% of the accent fading out by two-thirds of the way across. In a multi-step story, the wash can shift to each step's accent over several hundred milliseconds. The [year-in-review proposal](https://github.com/microsoft/vscode/pull/352694) pairs it with one statistic per page and a related shape built from dithered glyphs; it is for that story, not a background for active work.
- **Ambient glow (draft):** Add depth behind a wash with one or two large, heavily blurred accent shapes at low opacity, around 10–16%, partly off the edge. If they move, drift them slowly over tens of seconds. Remove them with reduced motion's animation and in high contrast.
- **Values:** [TBD: which of the example values above become approved defaults.]
- **Where each fits:** [TBD: which treatments suit the client and which are limited to the website and campaigns.]

Check a mode glow at its quietest point in light and dark themes. If the mode is easy to miss, make the label or control clearer before making the glow brighter. In high contrast, verify that the mode boundary remains distinct from keyboard focus.

## Brief the work

Use this brief when designing a treatment, not when testing whether the guidance leads to one. Resolve open decisions only when they affect the work.

```text
Surface and job: <where it appears and what the person needs to understand or do>
Intensity: <bold | measured | quiet | plain>, and what expression adds
Start from: <matching recipe, or a form that explains the task better>
Real materials: <components, type roles, theme tokens, Codicons, existing assets>
States: <light, dark, high contrast; reduced motion; how it ends or is dismissed>
Open decisions: <any [TBD] the work depends on; raise it with a designer rather than settling it in the work>
```

A useful brief names an outcome, not a mood. Instead of "Make onboarding more exciting", write:

> Help first-time users find their new session in Level Up with Copilot. Measured: one concept illustration beside the instruction, with the action unchanged. Start from the concept illustration recipe and reuse parts from the [illustration kit](../../../../src/vs/workbench/contrib/chat/common/levelUp/illustrations/illustrationKit.ts). Support light, dark, and high-contrast themes; the final frame is the reduced-motion still.

## Review the result

View the work in its real surface with representative content, beside the plain version. Watch motion play through, interrupt it, and replay it. Each answer should be yes; report any state you couldn't check.

- **Job:** Does the expression make something easier to recognize, understand, or do? If not, keep the plain version.
- **Cohesion:** Does it share the [visual language](../foundations/brand-expression.design.md#shared-visual-language) of other VS Code expression, in color, light, form, and motion, whatever medium it uses?
- **Restraint:** Is this the quietest intensity that works, with signature treatments only at key moments?
- **Foundations:** Do typography and control styles follow the host surface? If the expression encodes data, does it preserve the values and have a text equivalent?
- **Depth:** Does the artwork have a clear luminance hierarchy, with a few bright focal points over mostly faint material and calm areas, rather than an even texture? Is it comfortable to look at for a while?
- **Hierarchy:** At a narrow width, can you still read the message, find the next action, and see keyboard focus over the artwork?
- **Brand:** Is Blobby or the product mark reused rather than redrawn, and does any name or logo follow the brand guidelines?
- **Themes:** Do text, controls, and state cues hold in light, dark, high-contrast, and a custom theme?
- **Motion:** Does it follow [Motion](../foundations/motion.design.md#expression-and-delight), with a composed still for reduced motion and a clear end or off switch? Can you act without waiting for the animation?
- **Access:** Can you complete the task by keyboard without hover, and does a screen reader convey the needed information while skipping decoration?

## Evaluate a recipe

Promote a draft recipe only when its written description reliably produces the intended outcome. Test the guidance with a real product job rather than a prescribed effect, so the result shows whether the guidance leads to a good choice.

Write the brief as the task a person has, without naming a treatment, and list the questions that decide whether it worked. For example:

> Show that a request is running while I type a follow-up in the VS Code chat input. Let me cancel it. Show what happens if the connection fails and I retry.
>
> Success: you can tell work is still running, find Cancel, and keep typing. [One cue leads](../foundations/motion.design.md#let-one-cue-lead) and stops when work ends. A failure replaces the cue with a plain explanation and a retry action.

1. Fix the task, host, model, and success criteria. Supply the same content and assets to both runs, including the final image if the transition is the subject. Save the exact brief and guidance revision.
2. Run the same brief in fresh, independent sessions, without design-system guidance and with it. Give both runs the same access to product source and the same asset-reuse rules.
3. Compare the two runs at the same size, with matched states and inputs. Frame the part being designed. For motion, replay the full sequence through its settled state.
4. Judge task success first and cohesion second, not whether the result uses a particular element. Record regressions as well as improvements before revealing which run had guidance.
5. When the same problem recurs, change one instruction, rerun the same brief, and then try the change on a different task.

To compare treatments rather than the guidance, keep the same brief and swap one treatment at a time. For the example above, try the [six-dot indicator](../../../../src/vs/base/browser/ui/pixelSpinner/pixelSpinner.ts) beside Cancel, a glyph wave beside the status, or a soft edge on the input, each instead of the working mark.
