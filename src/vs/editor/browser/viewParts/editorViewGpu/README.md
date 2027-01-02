# Optional editor-view renderer

`@vscode/editor-view` is a **desktop distro dependency**, not an OSS dependency.
The editor builds without it. The host-owned subset of its API is declared in
[`editorViewTypes.ts`](./editorViewTypes.ts); keep it compatible with the version
installed by the distro.

Bracket-pair guides and view zones require a renderer exposing
`setBracketGuides` and `setVerticalLayout`; these APIs are not in the initial
npm `0.0.1` release. Pin `0.0.8` in the distro: it has them and every other API
this integration uses, such as the lines of their own height and the tokens in
their own font that 0.0.5 added, the surface drawn at the size the canvas is
given and `highlightWrappedLines` that 0.0.7 added, and the fixed-height inline
boxes (`supportsInlineBlocks`) that color swatches need, which 0.0.8 added.

## Distro setup

In `microsoft/vscode-distro` (checked out as `.build/distro` during product
builds), add the pinned runtime dependency to `npm/package.json`:

```json
"@vscode/editor-view": "0.0.8"
```

Then refresh that folder's `pnpm-lock.yaml` by running `pnpm install` in `npm/`.
`npm/` is a separate pnpm install root. Its `minimumReleaseAge` exempts
`@vscode/*`, so a new renderer release can be pinned right after it is
published. The package has no install scripts, so it needs no `allowBuilds`
entry, and it has no runtime dependencies.

During the build, the root `pnpm install` installs the distro roots. Then
`build/azure-pipelines/distro/mixin-npm.ts` copies each distro dependency,
following symlinks, into the root `node_modules/@vscode/editor-view`, and
production-dependency packaging picks that copy up. Ship all of `dist/` together: the JS entry point references its
hashed WASM asset relatively. Desktop packaging stores the JS in
`node_modules.asar` and unpacks WASM through the existing `**/*.wasm` rule.
No `product.json` opt-in flag or source `package.json` dependency is required.
This integration does not enable the renderer in standalone web/server builds.

## Availability and failure behavior

`editor.experimentalGpuAcceleration` always offers `off`, `on` and
`editorView`, and the `editor.experimental.editorView*` settings are always
registered. They are experimental, and the default is `off`. Nothing loads the
package until an editor renders with `editorView`; it then loads like other
optional node modules, through `resolveAmdNodeModulePath`: from
`node_modules.asar` in built apps and from `node_modules` in development runs.

- A missing package, failed initialization, exception from `resize` or `render`, or unrecoverable device loss switches the window's editors to DOM rendering in place (`disableEditorView()`), preserving view zones, folded regions and widgets. Only the first failure is reported to logs and error telemetry, including the original and cleanup stacks if disposal also fails. No notification is shown. The setting is unchanged; reloading the window retries the renderer.
- WebGL2 in `@vscode/editor-view` 0.0.8 limits each surface dimension to 2,048 device pixels, even on adapters reporting larger textures. Standalone views start within this limit until the backend is known. Oversized WebGL2 views switch to the DOM before calling `resize`. WebGPU can use the full size.
- Older renderer without `setBracketGuides`: ordinary GPU rendering still works
  with bracket guides disabled. Enabling bracket guides reports an unsupported
  package error and returns to DOM rendering instead of hiding the guides.
- Older renderer without `setVerticalLayout`: GPU rendering continues while the
  editor has no top padding or view zones. As soon as either is needed, it reports
  an unsupported package error and returns to DOM rendering instead of drawing
  lines in the wrong place.

`on` renders with `editorView` too, including the fallback to DOM rendering
above; the older WebGPU renderer is no longer used.

For local development, place the package at `node_modules/@vscode/editor-view`
without declaring it in `package.json` or `pnpm-lock.yaml`. pnpm does not remove
undeclared folders there. Reload the window after installing, updating or
removing it. To use a published release:

```sh
mkdir -p node_modules/@vscode/editor-view
npm pack @vscode/editor-view@0.0.8 --pack-destination /tmp
tar -xzf /tmp/vscode-editor-view-0.0.8.tgz -C node_modules/@vscode/editor-view --strip-components=1
```

To use a local renderer build, run `npm run build` in the package, then link it:
`ln -sfn /path/to/vscode-editor-view node_modules/@vscode/editor-view`.

## Document size

The adapter mirrors the complete view model; there is no renderer-specific
line-count cap. The mirror always has the view model's line count, but holds a
line's text and tokens only once the renderer paints, measures or minimaps it:
`EditorViewModelSync` turns edits into line splices by count and marks changed
lines stale, and the lines a renderer call reads are sent just before it.
Opening a document, a theme change or a view remap (folding, word wrap) sends
the visible lines rather than the document, and background tokenization of
lines never shown sends nothing. Decorations and folding controls are sent
only for the lines around the viewport (one renderer range of margin on each
side), and queried again when they change or scrolling leaves those lines, so
typing in a long document costs what it does in a short one. Large documents
remain subject to normal editor and available-memory limits, not silent
truncation.

## Glyph cache experiment

`editor.experimental.editorViewGlyphCache` (`characters` by default) is sent
as the renderer's `glyphCache` and applies as soon as it changes. ASCII text in
a verified monospace font (and line numbers) is drawn one character per cell
from rasters cached per character and subpixel position. `runs` brings back
one raster per token run, which other text always uses; it remains to compare
the two (rasterization while typing and scrolling, pixel fidelity to the DOM)
and goes away once per-character text has shipped.

## Incremental rendering

`editor.experimental.editorViewIncrementalRendering` (on by default) is sent as
the renderer's `incrementalRendering` and applies as soon as it changes. On
WebGPU, the editor, minimap, overview ruler and scrollbar surfaces keep their
pixels between frames and redraw only the horizontal bands whose content
changed: typing redraws a line or two, scrolling what scrolls into view, and
the minimap paints only the lines that changed. Turning it off redraws every
frame in full, which tells whether a wrong picture comes from it.

## Canvas size

The canvas's backing store is the device pixels the browser shows it in, as
`ResizeObserver`'s `device-pixel-content-box` reports them, so each of its
pixels lands on one of the display's. At a fractional scale those can be a
pixel more or less than the canvas's CSS size times the scale, depending on
where the editor sits, and a canvas of that size would be stretched to fit:
text would blur, and subpixel (ClearType) text's color stripes would no longer
fall on the display's. The observer reports after layout and before paint, so
a frame drawn at the rounded size is drawn again at the observed one before it
shows. It reports only changes of that box, and zoomed out (a ratio below 1) a
CSS resize can keep the box while the new size rounds to another, so the box is
also read when the canvas's CSS size changes. Where the browser can't observe
device pixels, the size is rounded.

## Scrolling by compositor

`editor.experimental.editorViewOverscan` (on by default) makes the canvas draw
a quarter of the viewport's height above and below it. The canvas keeps its
place while the viewport stays within it and moves with a CSS transform as the
editor scrolls: a frame in which only the vertical scroll position changed
neither syncs the renderer nor draws, and the compositor moves the picture as
it moves DOM text. Once the viewport leaves
the canvas, the canvas moves to leave the whole margin ahead of the scroll and
draws only the rows new to it. It applies with WebGPU and incremental
rendering, with renderers that skip frames that change nothing
(`presentNextFrame`), and at any display scale with renderers that draw
content on the document's device pixels (`scrollAnchor`; older ones at
whole-number scales only). The canvas moves by the difference of the
renderer's anchors for the two scroll positions, whole device pixels, so the
picture is not resampled and shows what drawing it there would.
Decorations that change in place are still queried for the visible lines only,
the range whose cache the DOM overlays share; the lines drawn beyond the
viewport get theirs on the first frame that scrolls, before it shows them.

The minimap's canvas does the same under the same conditions, in its own rows:
it paints a quarter of the minimap's rows above and below them, and while the
minimap scrolls within them `Minimap` only moves the canvas, by whole rows,
which are whole device pixels. A clip ends at the minimap's last whole row, and
its border paints the partial row below in the minimap's background, as the
DOM minimap leaves it, so no row of the margin shows there. (At a fractional
scale, a DOM minimap on half a device pixel is resampled, and its last whole
row bleeds faintly into the partial row, where this shows the background.)
Lines and decorations that change in the margin repaint the canvas as they
change. A minimap as tall as the editor (`minimap.size` `fill`, or `fit` once
the document no longer fits) shows all its lines and does not scroll, so it
paints no margin.

## Guide ownership

The GPU owns both indentation and bracket-pair guides through the shared
`guides` capability. VS Code supplies visible/overscan per-view-line guide
descriptions, including active/inactive filtering and wrap remapping, and resolves
the theme palette using the same transparent-color fallbacks as the DOM overlay.
Rust owns endpoint measurement, vertical/horizontal stroke geometry, clipping
and indentation overlap suppression. Both horizontal guide modes and all
bracket-pair settings remain host-controlled. Cursor moves, model edits, theme
changes and scrolling update the next visible batch.

## View zones, padding and line heights

View zones (CodeLens, peek views, inline chat, diff spacers),
`editor.padding.top` and lines with their own height move lines away from
`lineNumber × lineHeight`. A line gets its own height from a `lineHeight`
decoration or from TextMate `fontSize`/`lineHeight` theme rules
(`editor.allowVariableLineHeights`), for example larger Markdown headings.
Before each frame the adapter compares `viewLayout.getWhitespaces()`, the top
padding and `viewLayout.getCustomLineHeights()` with what it last sent, and
sends any change through one `setVerticalLayout` call.
`getCustomLineHeights()` returns the same array until the heights change, so
frames compare them without walking them. The renderer then places all GPU
paint, and computes its visible lines, with the same offsets as `LinesLayout`,
matching VS Code's hit testing. A tall line's highlight, selection, guides and
decorations fill its height, its text sits on the baseline its fonts give it,
and its line number on the editor font's, as in the DOM. Guide batches use
`getLinesViewportDataAtScrollTop`, so they cover the lines visible around
zones. Zone DOM in the content area and the margin sits above the canvas (see
"Layering").

## Layering

The canvas is the editor's bottom layer, in the place of the DOM text it
replaces. `View` mounts it first in the overflow guard. Once the renderer has
painted its first frame, the editor root gets the `editor-view-gpu` class, and
[`editorViewGpu.css`](./editorViewGpu.css) makes the DOM editor and gutter
backgrounds transparent. Until then the DOM backgrounds stay, so loading never
shows an unpainted editor. `View` owns the root's class name and rebuilds it on
focus, configuration and theme changes, so it takes the class from
`EditorViewGpu.editorClassName` instead of the adapter adding it once. With the
backgrounds transparent, every remaining DOM layer stacks above the GPU picture
as it would above DOM text:

- gutter: change bars and other line decorations, glyph-margin icons and
  widgets (breakpoints, lightbulbs), and line numbers with a
  `lineNumberClassName` decoration (coverage, agent feedback). The DOM
  `LineNumbersOverlay` renders only those decorated lines, and the GPU leaves
  their labels blank.
- content: view zones, non-overflowing content widgets, rulers, the
  unsupported-decoration fallback overlay, and the caret: the DOM
  `ViewCursors` draws it, as it blinks without presenting the canvas (the
  renderer can draw it too; see `EDITOR_VIEW_GPU_CAPABILITIES.cursor`).

Content widgets and carets get positions from the renderer through
`RenderingContext`,
because the DOM view lines hold no text in this mode. They measure before the
frame presents, so the renderer gets the editor's configuration as soon as an
option or the model's tab size changes; otherwise the frame that applies a font
change would place them, and set the scroll width, in the previous font. The
renderer loads
asynchronously, and until then these measurements find nothing, so the caret
and widgets stay hidden. When it is ready, `View` renders every part again
rather than waiting for an event that may never come: a click in an empty
document leaves the cursor at 1:1 and the focus unchanged. The one stacking
difference from DOM mode is that DOM layers drawn below text there (rulers,
fallback decorations) draw above the GPU text here.

## Mouse cursor

The DOM view lines hold no text in this mode, so over text the mouse is over the empty `.view-lines` element, whose `cursor: text` would show everywhere. Inline decorations that set another cursor, such as `pointer` on a link that the trigger modifier (Cmd or Ctrl) activates (`goto-definition-link`, `detected-link-active`) or `default` on an inlay hint with text edits, show it on `.view-lines` while the mouse is over their text, as their DOM spans would. The adapter notes which lines have such a decoration in its decoration query, reading each class's computed `cursor` with the inline decoration probe. For the line under the mouse, it combines all of the line's inline decorations, including injected text, as `ViewLine` does, so rules for a combination of classes apply too. It finds the character under the mouse with the renderer's hit testing. It does this as the mouse moves and after every frame, because such decorations usually appear under a still mouse once a definition or link provider answers. A rule that sets a cursor only for a combination of classes, none of which sets one alone, is not followed.

It records the mouse position relative to the editor as the mouse moves, when `MouseHandler` reads the editor's position too, so frames read no layout. The editor can move under a still mouse, for example when the sidebar toggles, and no mouse move reports it: on a layout change it forgets the position, so `.view-lines` shows its own cursor until the mouse moves.

## Line-dependent state

Some of a line's payload depends on more than its own content: gutter labels
(inserts and deletes renumber the lines below, relative and interval modes
follow the primary cursor, and `lineNumbers` can change), and text paint from
inline decorations and, in high-contrast themes, the selection. Relative mode
also left-aligns the cursor line's number (`gutterLabelAlign`), as the DOM's
`.relative-current-line-number` does. The adapter records what it sent for
each line, and before each frame it re-sends visible lines whose label or text
paint changed.

### Inline decorations

Inline decorations (`inlineClassName`) color text: bracket-pair colorization,
ghost text, inlay-hint labels and extension decorations. For lines in the
renderer's range, the adapter reads them as `ViewLine` does, including injected
text, and combines overlapping ones with `LineDecorationsNormalizer`. A hidden
probe span inside the editor root (`.view-line > span > span.mtk1 …`) asks the
browser for each class combination's computed style. Color applies only when
its rule wins over token colors, as in the DOM. Opacity (and
`visibility: hidden`), italic and bold become token overrides, applied by
splitting tokens at decoration edges. Solid and dotted underlines at
`text-underline-position: under` and line-throughs (deprecated symbols,
detected links, short ghost text) replace the token's own `.mtku`/`.mtks`
lines, as decoration rules outrank those on the DOM span. Their
`text-decoration-color` becomes the token's `decorationColor` unless it is
`currentcolor`, so a deprecated call is struck through in the editor
foreground, not its text color. A font
family or size other than the editor's (TextMate `fontFamily`/`fontSize` theme
rules, `editor.allowVariableFonts`, and decorations with `fontFamily` or
`fontSize`) becomes the token's `fontFamily`/`fontSize`, which the renderer
draws it in.

With a renderer that draws inline boxes, a class's background, padding, corner
radii, border and `vertical-align: middle` become a box around each of its
token spans (inlay hints, ghost text with `editorGhostText.border` or
`.background`, which high-contrast themes set), and width-only injected text
becomes empty space. A border whose sides are solid in one color is drawn;
other borders keep only their space, so the text after them moves as in the
DOM. The background reaches under the border, and the box fades with the
class's opacity. The renderer sizes a box by the font of its text, so ghost
text in `editor.inlineSuggest.fontFamily` keeps its font in a box. It aligns
`vertical-align: middle` by the editor's x-height, so text in such a box
(inlay hints in their own font or size) keeps the editor's font.

With a renderer that also draws inline blocks (`supportsInlineBlocks`), a class
that is a fixed-size `inline-block` on the baseline (`width`, `height` and
`line-height` in px), such as the color decorator's swatch, draws as one around
the white space it covers, like the swatch's non-breaking space: the space
collapses, the class's content width becomes the box's right padding, the box
takes its border box's height on a line of its `line-height`, and its side
margins become empty space. Around other text, and with older renderers, the
class is an inline box like the others.

Text that a class collapses with `display: none` or `font-size: 0`, such as
`ghost-text-hidden` on the rest of the line a multi-line suggestion moves,
becomes collapsed tokens: they take no space, so the text, caret and hit
testing after them sit where the DOM puts them.

The rest of a class's CSS, which the GPU cannot draw in place of DOM text, is
left out, and the parts above still apply: outlines, borders that aren't solid
in one color, background images, other text decoration lines (dashed or wavy
lines, overlines, and underlines at the default position, such as
`goto-definition-link`'s and the extension API's `textDecoration`), margins,
font size or family in a middle-aligned box, letter spacing, other `display`
changes, shadows and filters, and `::before`/`::after` content of an
`inlineClassName` (for `beforeContentClassName` and `afterContentClassName`,
see below). Font
weights from 600 are drawn bold. Text with `opacity: 0` or
`visibility: hidden` is drawn invisible and keeps its width, as in the DOM.
The DOM view lines hold no text in this mode, so nothing falls back to them;
drawing the rest needs a DOM fallback for the affected spans or renderer
support.

High-contrast themes color selected text with `editor.selectionForeground`, as
`ViewLine` does with `inline-selected-text` spans. It is applied last, over
inline decorations.

### Before and after content

`beforeContentClassName` and `afterContentClassName` decorations draw text
from CSS `content`: the `⋯` after a folded line (`inline-folded`), and the
extension API's `before`/`after` `contentText`, such as the merge-conflict
"(Current Change)" labels. When it sits at a line's end, the renderer draws it
as the line's `endLabels`, in the DOM's order, after the text and not as
columns. A second probe, `.view-lines > .view-line > span > span.className` in
the editor's font, reads the pseudo-element's computed style: its `content`
strings, color and opacity, bold, italic, and left and right margins (`em`
margins resolve in the editor's font, so labels resolve again when it changes).
White space collapses as in the view line. End labels that paint a box, use
another font or size, a text decoration, an image or a generated value are not
drawn.

`beforeContentClassName` content that text follows, such as a blame annotation
at the start of each line, moves that text, and end labels can't. The adapter
leaves its space with an inline box that covers no text, and
[`EditorViewContentLabels`](./editorViewContentLabels.ts) draws it in a DOM
layer right above the canvas. The browser measures and paints it with the
class's own rules, so it can have a box or another font. Before content of an
empty line is drawn there too, with the caret after it, as in the DOM. The
renderer's `columnOffset` gives its position, so columns, selections and
scroll width include its space, and a click on it lands at its column. It shows
the lines the canvas shows, and moves with the canvas when that scrolls by
compositor. The content is part of no line's text, so it is never copied.
What decorations add to the lines on screen is sent before the frame's first
measurement, not only when it presents, so the caret doesn't stay where the
text was. A selection of a whole line starts after the content here, and before
it in the DOM.

Not drawn there: images (`contentIconPath`), whose size isn't known until they
load; generated values; content out of the line's flow; content on a line with
right-to-left text, where a column's offset doesn't tell which side of the
content the text is on; and content before collapsed text.

`afterContentClassName` content before a line's end is not drawn either. In the
DOM, a caret, selection or decoration at its column ends before it. The
renderer puts all the space at a column before the column's offset, so they
would cover the content. Drawing it needs a field on `InlineBoxInput` that puts
the space of a box that covers no text after its column's offset, for
`columnOffset`, `columnAtOffset`, `hitTest`, `decorationRanges`, selections and
decorations.

As in the DOM, the line's width (`getLineWidth`) includes the labels, so
clicking a folded line's `⋯` unfolds it.

## Minimap

The `Minimap` view part stays mounted and keeps its layout, slider, input,
autohide fades and section headers. On WebGPU it hands the rest of its paint to
`EditorViewGpu.minimapPainter`: characters, selections and decorations are drawn
by the renderer into a canvas that `Minimap` mounts in the slot of its 2D
character canvas, below the decorations canvas, which then draws only section
headers. The canvas is an auxiliary surface on the renderer's device, sharing
its pipelines and glyph atlas, and the renderer reads the lines it already
retains, so the minimap no longer rasterizes characters into `ImageData` on the
CPU. Characters use the token's own colors (`baseForeground`), not inline
decoration colors, as in the DOM minimap. The painter sends settings, the char
sheet and decorations only when they change and skips frames in which nothing
changed. On WebGL2, before the renderer paints, or when a surface fails, the 2D
canvases paint as before. One known difference: with a translucent
`minimap.background`, the DOM blends characters against that background over the
editor background, while the GPU blends them over the translucent background.

## Overview ruler

`DecorationsOverviewRuler` stays mounted and paints through
`EditorViewGpu.overviewRulerPainter` the same way. A sibling canvas with the
same class takes the place of its 2D canvas, and the renderer draws the marks,
cursors, background and border on an auxiliary surface. It places lines with the
vertical layout it already mirrors, including view zones and padding. Colors
resolve as a 2D canvas resolves `fillStyle`, so every CSS color syntax that
extensions use paints the same.

## Device loss

A GPU process restart, a driver update or a lost WebGL2 context takes the
renderer's device and all its textures with it. The package reports the loss
through `onRendererLost`. The adapter then leaves the ready state, so the DOM
backgrounds and the minimap's and overview ruler's 2D canvases show, and asks
the package to rebuild the renderer on the same canvas with `recoverRenderer`.
The document, decorations and measurements retained in WASM survive, and glyphs
re-rasterize into the new atlas on the first frame. Once that frame is drawn the
adapter is ready again and the parts attach their surfaces to the new device. If
no renderer can be created, for example when the browser has disabled WebGPU
after repeated GPU crashes or does not restore a WebGL2 context within five
seconds, the editor falls back to DOM rendering as after a failed start.

## One device per window

The editors of a window share one WebGPU device and glyph atlas through the
package's `EditorViewGroup`, which the adapter creates for the window on its
first editor and disposes when the window closes. They draw with one set of
pipelines, the frames they render in a task are submitted at once, and a glyph
rasterized for one is drawn by all. VS Code builds a new view for every model
an editor shows, so without the group every tab switch, peek view, diff side
and notebook cell scrolled into view acquired a device and filled an atlas of
its own. After a device loss every editor of the window reports it, and they
recover onto one new device. A group needs WebGPU: if it fails to give an
editor a renderer, the window's later editors create devices of their own,
which can fall back to WebGL2. From 0.0.8 they also do where `navigator.gpu`
exists but finds no adapter, as in Chromium on Linux; earlier packages fail
there. Packages without `EditorViewGroup` (npm 0.0.1) give every editor its
own device.

## Decorations that follow focus

Some decorations are styled for a focused editor only: the DOM view overlays
carry the `focused` class while the editor has focus, and
`.monaco-editor .focused .selectionHighlight` gives selection highlights their
full background and their border. The decoration probe carries the same class
while the editor has focus, the resolver keeps what it resolved for each state,
and the adapter sends the decorations again when focus changes. Which
decorations the renderer draws can change with focus, so the DOM
`DecorationsOverlay` checks again too.

## Decoration probes in auxiliary windows

Decoration probe elements are created in the main-window DOM realm even when
the editor root has already been adopted into an auxiliary document. Probes are
temporarily attached to that root and read through its current owner window's
`getComputedStyle`, so they retain main-realm identity while using the editor's
actual stylesheet and theme.

## Validation

Run the editor configuration tests, which cover `disableEditorView()`, and the
Monaco checks:

```sh
./scripts/test.sh --run src/vs/editor/test/browser/config/editorConfiguration.test.ts
pnpm run monaco-compile-check
pnpm run gulp monacodts-check
pnpm run gulp editor-distro
```

Changes to editor options must also preserve the generated Monaco declaration
surface. The declaration generator processes modules in isolation: explicitly
type the availability singleton and keep implementation classes `@internal`.
After intentional API changes, regenerate with `pnpm run gulp monacodts`.
The distro build also tree-shakes class members. GPU hit-test implementations
must explicitly implement `IViewLineHitTestProvider` so its methods are retained.

`editorViewModelSync.test.ts` covers complete mirrors and incremental edits
past 20,000 and 100,000 lines. The package's DOM-vs-GPU compare suite additionally
checks visible text, EOL measurements, pointer hit testing, insert/delete and
undo/redo across the old boundary, and 12,000 model lines wrapping to 60,000
view lines (`npm run test:compare` in the package).
