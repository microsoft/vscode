# Modern UI theming

CSS selector performance requirements, audit scope, and the repeatable workbench
benchmark are documented in [CSS_PERFORMANCE.md](./CSS_PERFORMANCE.md).

Modern UI uses the standard workbench color theme system. Theme authors can use these color IDs in a theme's `colors` object, and users can use them in `workbench.colorCustomizations`.

The Modern UI colors below are experimental and require a build that supports them. Enable `workbench.experimental.modernUI` to use them in the main workbench. The shared `modernTab.*` and `modernEditorTab.*` colors also apply to the modern tab style in the Agents window. `statusBar.inactiveBackground` works in both classic and Modern UI layouts.

## Layout density

With Modern UI enabled, `window.density.layout` set to `default` keeps the workbench's floating cards, outer gutters, and rounded corners. In `compact` density, the main editor window's panels meet each other and the surrounding window chrome without outer spacing or corner radii. Internal separators and control padding remain intact; status bar items stay centered and keep their own horizontal inset. This perimeter treatment does not change modal editors, auxiliary editor windows, or the Agents window.

Standard HC Connected editors use the editor card's perimeter and `modernPanel.border`, without a second inset group frame. Compact layout shares its square grid-edge seams with adjacent panels. Agents-window detail editors keep their separately owned frame and use `agentsPanel.border`; tab focus and selection accents remain independent of either frame.

The floating editor's content curve follows the inside of its frame: the card clips its content to its padding edge, so tab-strip corners stay concentric with the card, including with a customized editor-area radius or fractional zoom. The content rounds no second clip inside the card, because Chromium applies one rounded clip per draw quad and would draw the editor through offscreen render passes.

Modal editors keep one rounded clip on the part itself, with equal radii on all four corners. It clips the header, optional sidebar and square content to the curve inside its border. The shadow wrapper paints but does not clip. This applies with or without Modern UI: Chromium supports one rounded clip per draw quad, so nesting another forces offscreen render surfaces. Unequal corner radii also force a render surface on macOS.

## Suggestion menu corners

Editor and workbench suggestion menus use the Outer radius on their first item's upper corners and their last item's lower corners. These styles are shared with the Agents window, where they apply independently of the main workbench's Modern UI setting. These boundaries follow logical list positions, not virtualized DOM order; a single-item menu receives all four corners. The editor widget clips partially scrolled highlights and its status bar; its list keeps a square clip, because Chromium applies one rounded clip per draw quad and nesting rounded clips forces offscreen render surfaces. The widget's four clip radii stay equal, including with a status bar, so macOS can apply them through Core Animation rather than a render surface. The workbench widget instead keeps its rounded list viewport, without clipping its resize sashes. Interior corners stay at the Control tier, and a visible status bar keeps the last row at that tier rather than rounding the footer seam.

## Editor tab style

`workbench.experimental.modernUIEditorTabStyle` chooses the editor tab treatment when `workbench.experimental.modernUI` is enabled:

- `connected` (default): the bottom row's active tab joins the editor surface with an outside stroke and curved shoulders. Active caps touching the left frame omit their own left stroke and outside shoulder; the editor frame paints that edge once. Inactive tabs, upper wrapped rows, and a separate pinned row retain symmetric rounded pills. Active caps own their rounded top outline independently of the editor frame.
- `pill`: separate rounded tabs, without the connected stroke or shoulders.

In the editor window, this selection also applies to the Panel, Primary Side Bar, and Secondary Side Bar tab strips, for both text and icon labels, including the top and bottom Activity Bar positions. Connected headers continue the recessed tab-strip background through their toolbar actions, while the selected tab opens into its panel's own background. Selected caps fill the header height, with generous internal padding for text and icon labels; overflow controls retain their compact sizing. The first tab meets the frame without a second leading stroke or shoulder, and floating caps share the card's snapped perimeter stroke rather than drawing a second inset line. Bottom-positioned strips connect upward. Accounts, Settings, inactive tabs, and overflow actions remain separate controls. High-contrast themes retain explicit connected borders and keyboard-focus indicators. These panel and horizontal Activity Bar styles do not change the Agents window.

Connected pane and horizontal Activity Bar caps use the same convex corner radius as editor tabs. Concave shoulder radii remain independent and stable through focus changes. Floating caps can paint beyond their header or footer to the card's rounded outer edge. At a rounded frame-touching corner, the first cap's fill follows the frame and leaves its curved stroke visible; the cap retains its own straight perimeter stroke. Square compact and Activity Bar joins retain their existing treatment. If a compact menu precedes the tab strip, the first tab retains its own leading stroke, rounded cap, and shoulder until the menu is removed.

The default vertical Activity Bar retains its existing selection, hover, background colors, sizing, and overflow behavior independently of the editor tab style.

Horizontal connected pane tabs use the editor's `tab.divider` color for subtle inset separators between adjacent inactive tabs. Light 2026 gives this shared color a darker default, including in other tab styles that display dividers. Customizing `tab.border` still changes the dividers in Modern UI even though Light 2026 defines `tab.divider`; an explicit `tab.divider` customization takes precedence. The default vertical Activity Bar remains separator-free. Dividers are omitted next to the selected tab, before overflow controls, and during drag-and-drop.

Appearance changes made while a pane is hidden defer tab remeasurement until its next visible layout, so reopening a narrow pane retains correct overflow.

Icon hover fills stay square and centered within their wider hit targets; text hover fills follow the label width. Cap outlines stop at the shoulder tangents so straight side strokes cannot cross the curved connection; footer tabs mirror this join upward. Their separator belongs to the top edge, while the card frame alone owns the bottom boundary. Legacy active-tab underline colors and resets do not paint connected strokes. Keyboard focus uses a separate outline without recoloring a structural shoulder.

In high-contrast themes, the Pill tab fill owns the entire outer hover or focus stroke, including behind the Close action. The outer focus stroke remains visible when focus moves to Close. The action overlay does not redraw that stroke; the Close button retains its own hover and keyboard-focus outline.

Changes apply immediately, including in auxiliary editor windows. The Agents window follows the same setting for chat and side-panel tabs, independently of the broader Modern UI setting. Connected tabs are the default in both windows; select `pill` to restore the separate rounded tabs.

The connected root marker is defined with the editor control constants and shared by editor layout, the Modern UI and Sessions contributions, and theming. Each contribution owns toggling the marker on its workbench containers. Core editor-tab behavior depends on the connected marker independently of the broader Modern UI marker. `connectedEditorTabs.css` owns marker-gated geometry shared by Modern UI and Agents tabs, while `connectedEditorTabs.ts` owns marker-gated theme derivations. Core editor-tab code only handles behavior that CSS cannot provide: row classification, label compression, shoulder-aware reveal, and viewport clipping.

Connected tabs use end ellipsis before the decoration badge and action column when shrinking. File icons collapse first in constrained fixed or shrink sizing and return when the editor is widened; content-sized `fit` tabs retain their icons even for short names. Full names remain available in the hover and accessible label. Active close actions and dirty indicators remain visible, while clean inactive close actions appear on hover or keyboard focus. The final tab and the right viewport boundary keep an inset curved shoulder instead of a straight clipped edge. Explicit compact pinned tabs retain their icon-only sizing.

Editor tabs use Pill's 4px Control radius for convex upper corners, including the active Connected cap. The concave bottom shoulders independently use the Inner radius plus the outside stroke (7px with the default tokens), including at clipped viewport edges. Each shoulder paints a complete curved stroke meeting the body separator and extends the active fill through the concave corner. No separate straight-edge mask covers that curve. Only active-cap corners adjoining the left frame are straight. Wrapped freestanding tabs reuse Pill's Control radius, 28px action reservation, and 2px fill inset on every side, giving 4px between painted tabs and rows. Their painted heights are 24px default or 20px compact within unchanged 28px/24px hitboxes. The active bottom cap retains the geometry needed for its open document connection and shoulders. Pill geometry and Legacy styling are unchanged; Pill shares the action-space and Close-visibility corrections described below.

Connected tabs use Pill's selection-outline treatment and retain modified-file bars independently. The active bottom cap keeps that outline open where it joins the document. Keyboard focus has its own visible cue.

Upper-row pills have no structural top stroke in regular themes. Explicit top-border color customizations and modified indicators remain visible; high-contrast themes retain their full contrast outline.

The active cap has no bottom border, and its shoulders end at the same baseline. Floating cards do not shift the cap by a nominal stroke width: fractional zoom can make the rendered border narrower than that token. The editor frame owns clipping at its outer corners; selection accents retain the same inset on first and middle tabs.

The fill paints the active background. The connected edge paints the cap's outline only above the shoulder tangents, where the shoulders take over the curved stroke. The clipped cap uses the same separation so straight side strokes cannot cross the connected fill.

Single-row Connected caps own their continuous rounded outline, including at clipped viewport edges. Neighboring single-row fills are inset from the cap and body seam and retain Pill's Control radius, just like freestanding wrapped and pinned-row pills. Convex upper corners and concave shoulders have separate radius owners, both invariant when wrapping changes, independently of workbench or tab-height density. In both workbench layout densities, the cap's top paint is inset: its content area matches Pill's 24px default or 20px compact painted height, while a 3px lower connection region reaches the document seam. Selecting a bottom-row or single-row tab does not enlarge its content area. Wrapped freestanding tabs share Pill's outer container padding as well as its internal gutters. The 28px default and 24px compact Connected hitboxes stay unchanged.

Close-action clearance is derived from the existing tab height and row gutters, independently of the shoulder radius. The same clearance reserves label space and positions the 20px hover target. Painted borders are excluded from the available content area: a wrapped connected row centers its action below the cap's top stroke, while a single standard row uses the shared frame. Stroke clearance is reserved in inactive tabs too, so selecting a tab never moves its close target. Separate pinned-row pills add their horizontal fill inset to the reservation. Left and right actions use the same centered action surface. High-contrast hover and focus indicators belong to the close target, not a second border around its action container.

Wrapped tabs reserve the upper pill's action space before row classification; assigning upper-row and row-end markers must not change fit-tab widths or trigger another reflow. Close targets share the same trailing clearance on upper and bottom rows, including at compact density. Selection must not change a tab's width or margin. Shoulder space is reserved only after the final tab, independently of selection; intermediate shoulders paint over adjacent tab surfaces without inserting a gap.

Freestanding upper bars and wrapped rows share their fill insets and outer padding. The outermost bar has matching 4px top and left insets. A separate pinned bar uses this same upper-bar treatment, whether it wraps or not, so its pills have the same painted height, corner radius, and stroke as other upper-row pills. Only the document-adjacent bar reserves the body separator; adjacent bars share the same row gutter instead of adding another top gutter.

Connected tabs paint their modified bar on the owning surface's border-box background: the fill for freestanding tabs and the connected edge for the active bottom cap. The bar is flush with the top, clipped to that surface's corners, and independent of the selection outline. It does not expand over nominal border gutters, move Close targets, or change tab dimensions.

Connected tab action containers do not repaint the tab background or its modified bar. Hover and focus backgrounds belong to the Close or Pin button, whether action space is reserved or transient.

High-contrast modified tabs retain the same dashed hover boundary as unmodified pills. The side and bottom strokes communicate hover or selection; the solid modified bar independently owns the top accent.

Changes to `workbench.editor.tabActionReserveSpace` immediately invalidate cached fit widths in both Modern UI styles. Switching the setting on restores the reserved column; switching it off returns clean inactive tabs to their compact width. Reservation does not make clean inactive Close buttons permanently visible: they appear on hover or keyboard focus, while active tabs and persistent dirty or pin indicators remain visible. The setting remains Modern UI-only; Legacy's layout is unchanged.

Automatic reveal includes the complete shoulder and rounds fractional layout bounds outward so the selected action is not clipped. Reveal and clipping use the same viewport, excluding a sticky Add Tab control. The terminal editor tab reserves its shoulder margin even when Add Tab follows it in the DOM. Manual scrolling can still move part of the selected tab, including its action, offscreen. In that case a stationary cap and shoulder finish the visible outline; their stroke is aligned with the document separator, and the clipping mask falls back to `editor.background` when the theme does not define a tab-strip background.

By default, the connected design uses `editor.background` for the active tab so the selected tab and editor body read as one document well. The strip and inactive tabs use `editorGroupHeader.connectedTabsBackground`, and their hover fill is derived from `foreground` over that background. Explicit tab fill, label, and action color customizations from `tab.*`, `modernTab.*`, and `modernEditorTab.*` override those defaults for connected and pill tabs alike; editor-specific Modern UI colors take precedence over shared Modern UI colors, which take precedence over legacy colors. In the main workbench, the outside stroke, shoulders, and strip separator use `modernPanel.border`, matching connected pane tabs, with `editorGroupHeader.tabsBorder` and `tab.border` as fallbacks. Explicit `tab.border` or `editorGroupHeader.tabsBorder` customizations take precedence. Pane tab outlines can be customized independently of their frames with `panelTitle.connectedTabsBorder` for the Panel and `sideBarTitle.connectedTabsBorder` for both side bars, including in high contrast themes and top/bottom Activity Bar positions. Upper wrapped and separate pinned rows change only the tab shape, not its color precedence.

When a Modern UI editor tab reserves an action column, including the connected label layout, its action container stays transparent. In regular themes, explicit `modernEditorTab.*ActionBackground` customizations color the rounded action button on hover or focus; without an override, it uses `toolbar.hoverBackground`. High-contrast themes retain their outline-based action indicators. Unreserved Pill actions retain their overlay background and fade; Connected action containers stay transparent in both reservation modes.

Connected selection strokes belong to the tab fill and selection indicator, not the action container. Multi-selection, hover, and keyboard focus must not add an action-container border or move the Close target.

Agents chat tabs use the same connected shape, strip colors, and theme-aware stroke as side-panel tabs, with the selected tab joining the active or inactive session's background instead of `editor.background`. Overflowing chat tabs expose a thin, draggable horizontal scrollbar on hover without increasing the tab-row height. Tab selection, close actions, status indicators, inline renaming, drag and drop, and keyboard navigation retain their existing behavior.

Explicit top accents and hover-action backgrounds apply equally to bottom connected tabs, upper wrapped pills, and separate pinned rows.

`editorGroupHeader.connectedTabsBackground` defaults to `editorGroupHeader.tabsBackground`, so themes can keep their established strip palette without customization. The bundled connected palettes are Dark 2026 `#202122`, Light 2026 `#F0F0F3`, Dark Modern `#2B2B2B`, Light Modern `#E5E5E5`, the classic dark themes `#303031`, the classic light themes `#E8E8E8`, and Quiet Light `#E4E4E4`. Their original global `editorGroupHeader.tabsBackground` and `tab.inactiveBackground` values remain unchanged. Shared connected theme derivations, including Agents-window tabs, use `editorGroupHeader.tabsBackground` outside Modern UI; Modern UI editor and pane tabs adopt the dedicated connected-strip palette.

Connected tabs use `tab.inactiveForeground` rather than dimming the general foreground to 50% opacity. The default palettes pair these fills with readable inactive text (at least 4.5:1), including in inactive editor groups. Light Modern and the classic light themes use the existing neutral `#616161`; the classic dark themes use `#A6A6A6`. Explicit legacy foreground customizations still take precedence. HC styling and the original pill label defaults are unchanged.

In high contrast, the connected boundary uses `focusBorder` for the active editor group and `contrastBorder` for other groups. One rounded group frame encloses the title, breadcrumbs, editor header, and document body, including docked Details in the Agents window. With multiple tabs, the surrounding editor-area card stroke is transparent in HC, including in compact layout, so it does not create a second frame. Single and hidden-tab modes retain their original editor-card outline. Keyboard focus and multi-selection indicators remain visible. The frame's inside paint layer does not change editor dimensions when switching themes or active groups.

## Frosted glass overlays

`workbench.modernUIFrostedGlass` is enabled by default in desktop editor and Agents
windows. Editor windows require `workbench.experimental.modernUI`; the Agents
window already uses its own modern design. The treatment applies to quick input
(including the Command Palette), custom menus and pickers, hovers, custom dialogs,
spotlight callouts, floating comment cards, the notification center, and settled notification toasts. It also applies in
auxiliary editor windows. Native OS menus/dialogs, rich quick-input overlays,
editor backgrounds, panels, session cards, chat inputs, and web windows are unchanged.

`workbench.modernUIFrostedGlassOpacity` controls the background tint
as a percentage from **50 to 100**, with **80** as the default.
Lower values reveal more of the blurred backdrop; **100** retains the full theme
background color. Changes apply immediately across all supported overlays,
including shadow-root menus and auxiliary editor windows, without fading text
or controls. The Agents window uses the same preferences and fallbacks, keeping
its existing panel-derived colors for menus and pickers. For a more visible
effect, try:

```json
{
	"workbench.experimental.modernUI": true,
	"workbench.modernUIFrostedGlass": true,
	"workbench.modernUIFrostedGlassOpacity": 75
}
```

The minimum retains a background tint, but lower values can reduce contrast over
busy content. Increase opacity if needed. This setting does not override any
accessibility or GPU fallback.

Both settings use the existing configuration telemetry: explicitly configured
values and their configuration source are reported at workbench startup, subject
to the normal telemetry controls, including application preferences shared with
non-default profiles. Defaults are not reported as explicit choices.
Desktop windows migrate existing preferences from the former experimental setting
names; values explicitly set using the new names take precedence. Web windows
leave the legacy preferences unchanged because these settings are desktop-only.

The normal theme backgrounds remain the fallback. Glass is enabled only after
Electron reports hardware-accelerated GPU compositing, and only where CSS supports
both backdrop filtering and color mixing. Pending, failed, disabled, or software
compositing state reads retain solid surfaces. A shared main-process service owns
GPU lifecycle monitoring for both crash telemetry and all windows. GPU-process
exits invalidate its cached capabilities until a fresh GPU information update
arrives. Each renderer reads the initial state once and subscribes to changes,
including while glass is disabled, without reloading or polling. The effect does
not bypass Chromium's GPU blocklist or change native window transparency.

High-contrast themes, forced colors, OS reduced transparency, and
`workbench.reduceTransparency: "on"` retain the normal backgrounds. OS reduced
transparency is respected even when the workbench setting is `"off"`.
Set `workbench.modernUIFrostedGlass` to `false` to immediately restore
the original presentation if a driver reports acceleration but still renders
incorrectly or performs poorly. Capability reporting cannot detect every driver
or compositor defect.

Each surface uses its existing theme color with the configured tint over one
decorative blur layer. Blur is not applied to the interactive container,
so it does not introduce a containing block for fixed-position child widgets.
Menus install their material through the shared menu stylesheet, including
menus hosted in shadow roots. Context menus, dropdowns, and submenus scale their
glass background, shadow, and contents together without fading. This keeps the selected
tint and real backdrop blur continuous from the first visible frame, including
in nested submenus. Opening a submenu completes any active glass entrance before
positioning it, so the submenu does not jump when the scale animation ends.
Action-list dropdowns use the same scale-only entrance in both window types,
including plain, tabbed, and submenu popups. Their shared renderers enable motion
after measuring the popup, without requiring each trigger to opt in. Updating
items or switching tabs does not replay the entrance. This covers task, provider,
agent, model, workspace, branch, and permission pickers.
Menus and dropdown pickers share closing-motion eligibility: Modern UI or an
active glass root, with motion enabled on that same root. This includes Agents
glass overlays without the editor-only Modern UI class and preserves immediate
dismissal when motion is reduced.
The glass layer follows the closing scale and fades out with the menu contents,
so an empty glass panel never outlives the items. Its opacity is applied to the
blurred layer itself rather than an ancestor, so the backdrop stays real while it
fades. Submenus use the
full theme tint while an ancestor's closing fade isolates their backdrops;
closing pickers use the same fallback. Glass menus do not
retain opacity compositor hints after motion finishes.
Controls, selection/focus indicators, sticky headings, and embedded
editor backgrounds stay solid. Quick input opens and dismisses without its opacity
animation in glass mode because that animation isolates the backdrop; toasts retain their
animation and switch to glass only after it finishes. With reduced motion,
toasts apply glass immediately without waiting for a transition event.

GPU lifecycle coverage uses [an Electron integration test](../../../platform/gpu/test/electron-main/gpuProcess.integrationTest.ts)
with a separate process and temporary profile. It crashes that process's GPU via
the DevTools protocol and observes Electron's native exit/recovery events,
capability invalidation, and renderer IPC reconnects.
It covers service startup both before and after GPU initialization.
A separate launch disables hardware acceleration and verifies solid-surface
eligibility across reconnects. No GPU events or feature-status values are mocked.
After transpiling, run it with
`./scripts/test-integration.sh --run src/vs/platform/gpu/test/electron-main/gpuProcess.integrationTest.ts`
(or `scripts\test-integration.bat` on Windows).

## Colors

| Color ID | Purpose | Default |
| --- | --- | --- |
| `modernUI.shellBackground` | Background of the shell gutters around floating workbench surfaces in an active window | `titleBar.activeBackground` |
| `modernUI.inactiveShellBackground` | Background of the shell gutters in an inactive window | `titleBar.inactiveBackground` |
| `surface.background` | Background of framed container surfaces used by the modern layout | `sideBar.background` in dark and high contrast themes; `editor.background` in light themes |
| `surface.foreground` | Foreground of framed container surfaces | `sideBar.foreground` |
| `surface.border` | Shared frame border and default for region-specific frame borders | `foreground` at 15% alpha composited over `surface.background`, producing an opaque color in dark and light themes; `contrastBorder` in high contrast themes |
| `editor.border` | Border of the editor surface in the modern layout | `surface.border` |
| `modernPanel.border` | Outer border of the floating panel surface | `surface.border` |
| `panelTitle.connectedTabsBorder` | Outline and separator of connected panel tabs | `modernPanel.border`, or `contrastBorder` in high contrast themes |
| `sideBarTitle.connectedTabsBorder` | Outline and separator of connected tabs in both side bars | `modernSideBar.border`, then `modernPanel.border`; `modernSideBar.border`, then `contrastBorder` in high contrast themes |
| `modernSash.gripForeground` | Color of the resting resize grip dots between top-level workbench parts | `foreground` at 40% alpha in dark and light themes; opaque `foreground` in high contrast themes |
| `modernTab.activeBackground` | Background of active Modern UI tabs | `list.inactiveSelectionBackground` |
| `modernTab.activeForeground` | Foreground of active Modern UI tabs | `list.inactiveSelectionForeground`, then `foreground` |
| `modernTab.hoverBackground` | Background of hovered Modern UI tabs | `list.hoverBackground` |
| `modernTab.hoverForeground` | Foreground of hovered Modern UI tabs | `list.hoverForeground`, then `foreground` |
| `editorGroupHeader.connectedTabsBackground` | Background of connected tab strips in editor group and pane headers | `editorGroupHeader.tabsBackground` |
| `modernEditorTab.activeBackground` | Background of active Modern UI editor tabs | `modernTab.activeBackground` |
| `modernEditorTab.activeActionBackground` | Opaque background of actions on active Modern UI editor tabs | `modernEditorTab.activeBackground` composited over `editor.background` |
| `modernEditorTab.activeForeground` | Foreground of active Modern UI editor tabs | `modernTab.activeForeground` |
| `modernEditorTab.activeHoverBackground` | Background of active Modern UI editor tabs when hovered | `modernEditorTab.hoverBackground` |
| `modernEditorTab.activeHoverActionBackground` | Opaque background of actions on active Modern UI editor tabs when hovered | `modernEditorTab.activeHoverBackground` composited over `editor.background` |
| `modernEditorTab.inactiveBackground` | Background of inactive Modern UI editor tabs | Transparent |
| `modernEditorTab.hoverBackground` | Background of hovered Modern UI editor tabs | `modernTab.hoverBackground` |
| `modernEditorTab.hoverActionBackground` | Opaque background of actions on hovered Modern UI editor tabs | `modernEditorTab.hoverBackground` composited over `editor.background` |
| `modernEditorTab.hoverForeground` | Foreground of hovered Modern UI editor tabs | `modernTab.hoverForeground` |
| `modernEditorTab.selectedActionBackground` | Opaque background of actions on selected Modern UI editor tabs | `tab.selectedBackground` composited over `editor.background` |
| `modernActivityBar.background` | Background of the Modern UI activity bar in the default side position | `activityBar.background` |
| `modernActivityBar.inactiveBackground` | Background of the Modern UI activity bar in the default side position in an inactive window | `modernActivityBar.background` |
| `modernActivityBar.border` | Frame border of the Modern UI activity bar in the default side position | `surface.border` |
| `modernSideBar.background` | Background of the primary and secondary side bars, including their view surfaces | Unset (`null`), retaining the existing side bar and surface defaults |
| `modernSideBar.foreground` | Foreground of the primary and secondary side bar surfaces | Unset (`null`), retaining the existing side bar and surface defaults |
| `modernSideBar.border` | Frame and connected tab border of the primary and secondary side bars | Unset (`null`), retaining the existing side bar, surface, and tab border defaults |
| `modernActivityBarItem.activeBackground` | Background of active Modern UI activity bar items in the default side position | `modernTab.activeBackground` |
| `modernActivityBarItem.activeForeground` | Foreground of active Modern UI activity bar items in the default side position | `modernTab.activeForeground` |
| `modernActivityBarItem.hoverBackground` | Background of hovered Modern UI activity bar items in the default side position | `modernTab.hoverBackground` |
| `modernActivityBarItem.hoverForeground` | Foreground of hovered Modern UI activity bar items in the default side position | `modernTab.hoverForeground` |
| `statusBar.inactiveBackground` | Resting status bar background in an inactive window with a workspace or folder open | Unset (`null`), retaining `statusBar.background` |

## Roles and precedence

Customize both shell colors when changing the shell palette. `modernUI.inactiveShellBackground` defaults to `titleBar.inactiveBackground`, not to `modernUI.shellBackground`. Only when the inactive shell color resolves to no value does the active shell color take over.

Shell colors with alpha are composited over the workbench background to produce an opaque backdrop. The title bar itself continues to use `titleBar.*`, falling back to `titleBar.activeBackground` when its inactive background is absent.

The `surface.*` colors provide shared framing defaults, not a replacement for every region's semantic colors. Side bars, the panel, and the editor retain their existing theme colors when no Modern UI override is set. Use `modernSideBar.background`, `modernSideBar.foreground`, and `modernSideBar.border` to customize both side bars only in the Modern UI. When `modernSideBar.background` is unset, the primary floating side bar retains `surface.background`; docked side bars, the secondary floating side bar, and side bar view surfaces retain `sideBar.background`. A translucent `modernSideBar.background` is composited over `sideBar.background` to produce a consistent opaque surface. Treat the background and foreground as a pair and verify their contrast when customizing either. Sidebar title, section-header, sticky-scroll, and drop-feedback colors remain controlled by their existing tokens; section headers retain `sideBar.background` at rest. Check their contrast too when changing the sidebar colors. A terminal in a side bar follows its background unless `terminal.background` is set; terminal foreground colors remain independent. Override `editor.border`, `modernPanel.border`, or `modernActivityBar.border` to distinguish a frame from the shared `surface.border`.

Inside the panel, the existing `panelSection.border` separates horizontally arranged views and `panelSectionHeader.border` separates vertically stacked views. Neither controls the outer floating frame. Side bar section dividers use `sideBarSectionHeader.border`. High contrast border defaults use `contrastBorder`, but explicit theme overrides remain effective.

Resize grip dots mark only boundaries between top-level parts, not editor splits, view resizers, or the resize edges of widgets shown above the workbench, such as a modal editor or a suggestion list. They appear with `window.density.layout` set to `default` and are hidden in `compact` density. On hover or drag, the dots yield to the sash highlight controlled by `sash.hoverBorder`.

The editor and Agents windows share `modernSash.gripForeground` for their resting grip dots, with no additional opacity reduction. This includes the Agents window's session-grid, side-pane, and bottom-panel grips.

Activity bar items in non-default top or bottom positions use the `modernTab.*` colors because they share the pane tab presentation.

Editor tab fill, label, and action colors have the same precedence in the `connected` and `pill` styles. Existing `tab.*` fill and label customizations remain effective unless the corresponding `modernTab.*` or `modernEditorTab.*` color is explicitly customized. Connected action backgrounds retain their seamless defaults until an explicit editor action color overrides them; frame borders continue to use the connected treatment described above.

`statusBar.inactiveBackground` only changes the resting background in an inactive window with a workspace or folder open. Debugging and other status bar background overrides take precedence. Empty windows continue to use `statusBar.noFolderBackground`. Leaving the inactive color unset preserves the existing status bar behavior.

With `window.density.layout` set to `default`, a status bar painted with the shell color merges with the gutter above it into one band, so its items are centered in that band. A status bar with its own color, for example while debugging, centers its items within its own background instead.

## Examples

Use hexadecimal color values, not color ID strings. The defaults in the table describe fallback relationships, not valid JSON values.

In a color theme file:

```json
{
  "colors": {
    "modernUI.shellBackground": "#181818",
    "modernUI.inactiveShellBackground": "#202020",
    "surface.background": "#181818",
    "surface.foreground": "#cccccc",
    "surface.border": "#3a3a3a",
    "editor.border": "#505050",
    "modernPanel.border": "#505050",
    "modernSash.gripForeground": "#cccccc66",
    "modernTab.activeBackground": "#3d3d3d",
    "modernTab.activeForeground": "#f0f0f0",
    "modernTab.hoverBackground": "#292929",
    "modernTab.hoverForeground": "#f0f0f0",
    "modernEditorTab.activeBackground": "#454545",
    "modernEditorTab.activeActionBackground": "#454545",
    "modernEditorTab.activeForeground": "#ffffff",
    "modernEditorTab.activeHoverBackground": "#505050",
    "modernEditorTab.activeHoverActionBackground": "#505050",
    "modernEditorTab.inactiveBackground": "#242424",
    "modernEditorTab.hoverBackground": "#323232",
    "modernEditorTab.hoverActionBackground": "#323232",
    "modernEditorTab.hoverForeground": "#ffffff",
    "modernEditorTab.selectedActionBackground": "#454545",
    "modernActivityBar.background": "#181818",
    "modernActivityBar.inactiveBackground": "#202020",
    "modernActivityBar.border": "#3a3a3a",
    "modernActivityBarItem.activeBackground": "#3d3d3d",
    "modernActivityBarItem.activeForeground": "#f0f0f0",
    "modernActivityBarItem.hoverBackground": "#292929",
    "modernActivityBarItem.hoverForeground": "#f0f0f0",
    "statusBar.inactiveBackground": "#202020"
  }
}
```

To try a smaller set of overrides in `settings.json`:

```json
{
  "workbench.experimental.modernUI": true,
  "window.density.layout": "default",
  "workbench.colorCustomizations": {
    "modernUI.shellBackground": "#181818",
    "modernUI.inactiveShellBackground": "#202020",
    "modernPanel.border": "#505050",
    "modernSash.gripForeground": "#cccccc66",
    "statusBar.inactiveBackground": "#202020"
  }
}
```

CSS custom properties prefixed with `--modern-ui-` are internal implementation details, not public theme APIs. Use the registered color IDs above instead.

The color registrations and canonical descriptions are defined in `src/vs/workbench/common/theme.ts`.
