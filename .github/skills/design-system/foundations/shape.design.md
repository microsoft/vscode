---
title: "Shape"
kind: "foundation"
isDraft: false
order: 11
presentation: "foundations"
specimens:
  contexts:
    - kind: "control"
      label: "Control"
      token: "cornerRadius.small"
    - kind: "contained"
      label: "Contained surface"
      token: "cornerRadius.medium"
    - kind: "overlay"
      label: "Overlay"
      token: "cornerRadius.large"
tokenDomain: true
---

# Shape

Shape gives each element a recognizable form and tells people how elements relate. Choose a form and corner by the element's role and size, then decide how its curves relate to neighboring curves: independent, grouped, nested, clipped, or attached. Consistency comes from compatible geometry and paint, not from identical radii everywhere.

This topic owns shape relationships and their geometry. [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts) owns values, [design-token CSS guidance](../../../instructions/design-tokens.instructions.md) owns token usage, and [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry) owns CSS clipping and overlay mechanics.

<a id="shape-roles"></a>
<a id="shape-guidance"></a>
## Round by surface role

Most elements use one of four forms:

- **Rectangle:** buttons, inputs, dropdowns, list rows, cards, panels, menus, and dialogs.
- **Pill:** toggle tracks, slider tracks, tags, badges, and pill-shaped selections.
- **Circle:** avatars and other square elements that represent a person or a single glyph.
- **Attached:** a surface that grows out of another, such as a selected tab joined to its content or a beak joined to its callout body.

For rectangles, use small corners for controls, medium corners for contained surfaces, and large corners for overlays as starting roles. Small elements need proportionally small radii; a radius that suits a dialog makes a badge or checkbox read as a blob. Apply [Room to breathe](principles.design.md#2-room-to-breathe) and [surface ownership](principles.design.md#5-elevation-is-encoded-not-eyeballed); preserve component-owned exceptions.

Then classify the relationship with neighboring curves:

| Relationship | Decision |
| --- | --- |
| Independent controls or generously separated surfaces | Keep each element's role radius. |
| Grouped controls that share an edge, such as a split button, segmented control, or input with an attached button | Round only the group's outer corners. Shared inner edges stay square so no gap or notch appears between parts. |
| Inset paint intended to follow an enclosing corner, such as a toggle thumb in its track or a focus ring around a control | Derive the offset radius from explicitly named reference edges. |
| A child painted through an ancestor's rounded clip | Let that clip supply the intended visible curve. |
| Attached surfaces | Draw one continuous outline around the combined shape. |

Skip rounding where a corner meets a window or screen edge, or where it would open an awkward gap against an adjacent square element.

<a id="shape-scale"></a>
## Corner scale

Use registered defaults from [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts). Keep derived offsets exact with token-based arithmetic; rounding them to another token changes the gap.

A horizontal pill needs a radius of at least half its height, so its ends stay fully round at any width. A circle needs equal width and height.

<a id="shape-nesting"></a>
## Derive nested corners from the anchor

Name the two reference edges and measure their inset, including any border between them. For equal horizontal and vertical inset `d`, circular radii are concentric when `r = R - d` while `d < R`: their centers coincide because `d + r = R`. The same relationship works outward: a focus ring offset `o` outside a control of radius `R` uses `R + o`.

A toggle is the simplest case. A thumb inset `d` inside a pill track of height `H` has diameter `H - 2d` and radius `H/2 - d`, which is exactly `R - d`, so it stays concentric with the track ends.

A uniform CSS border of effective thickness `s` therefore has inner radius `max(0, R - s)`. Use exact expressions such as `max(0px, calc(var(--vscode-cornerRadius-medium) - var(--vscode-strokeThickness)))`; derive the outer radius instead when the inner curve is the design anchor. If the frame snaps its stroke to device pixels, use that same snapped width for `s` and the frame border, not the nominal token. At fractional zoom, the [floating editor frame](../../../../src/vs/workbench/contrib/modernUI/browser/media/editorBorder.css) and [inner corner](../../../../src/vs/workbench/browser/media/floatingPanels.css) share the snapped width.

Concentric corners need equal horizontal and vertical insets. When the insets differ, or the inset reaches the radius, let an ancestor clip supply the visible curve, or let the inner element keep its own role.

### Product examples

- The [composer](../../../../src/vs/workbench/contrib/chat/browser/widget/media/chat.css) clip shapes its editor paint, while its circular send control keeps its own form.
- A [dialog's](../../../../src/vs/base/browser/ui/dialog/dialog.css) buttons keep the [control radius](../../../../src/vs/base/browser/ui/button/button.css).

<a id="shape-stroke"></a>
## Strokes follow the curve

A stroke is part of the shape's outline, so its curve shares the fill's geometry. Measure a stroked corner from the stroke's center line: a corner of radius `R` with stroke thickness `s` follows `R - s/2`.

An outline reads as one continuous line. Where a curve meets a straight edge, both share the same end point and direction, so the line flows through the join at an even thickness and color. When several parts form one shape, the outline traces the whole shape; edges shared inside it are not part of the outline.

<a id="shape-connected"></a>
## Attached shapes

An attached shape grows out of another surface, such as a selected tab joined to its content or a beak joined to its callout body. Its outline is one continuous line that leaves the joined surface, turns, and returns to it.

For a tab, the line runs along the joined edge, curves through a concave corner, rises along the side, turns through a convex corner across the top, and mirrors on the other side. Each curve starts where the previous straight run ends and finishes where the next one starts, heading in the same direction. The convex and concave radii need not match.

For circular center-line radii `rc` (convex) and `rs` (concave), with a distance `D` between the outer edge and the joined edge:

```text
convex corner ends at:      outer edge + rc
concave corner starts at:   joined edge - rs
straight side length:       L = D - rc - rs
```

When the side has no room (`L < 0`), adjust the size or fit of the shape. The same continuous outline holds across states, density, direction, and layout.

The [editor tab fixtures](../../../../src/vs/workbench/test/browser/componentFixtures/editor/tabs.fixture.ts) show one attached shape across density, wrapping, and clipping.

<a id="shape-optical"></a>
## Optical details

For a square icon of width `I` in a pill of height `H`, centering its box on the end-cap center requires `padding = (H - I) / 2`. Equal inline/block padding works only for equal icon and content-box dimensions. Judge text and asymmetric glyphs optically.

## Preserve component-owned geometry

Respect semantic customizations, including zero, only within their contract. A frame customization such as `editorArea.cornerRadius` owns that frame and paint that depends on it, not independently rounded children. Recompute genuinely dependent clips and offsets; preserve native-window and independently chosen control geometry. See [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry) for clipping and overlay mechanics.

## Build and review

- Name the form and relationship first, then predict the visible result.
- Check that each outline reads as one continuous line of even thickness and color, including with a translucent stroke color.
- Check the states that change the boundary, such as hover, selection, density, direction, fractional scale, and overflow.
- Preserve focus, high contrast, hit targets, and semantic customizations.

See [stroke](stroke.design.md) and [elevation](elevation.design.md) for boundary and surface ownership.

## Reference

- [Fluent 2 shapes](https://fluent2.microsoft.design/shapes) describes forms, size-dependent corner radii, and where to avoid rounding, such as between the parts of a split button.
- [Material 3 shape](https://m3.material.io/styles/shape/corner-radius-scale) describes a role-based corner scale, including fully rounded shapes.
- [Diego Haz's connected-shape study](https://x.com/diegohaz/status/2122014119511703753) illustrates convex and concave corners, frames, and insets in attached shapes.
