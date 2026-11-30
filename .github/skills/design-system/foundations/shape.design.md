---
title: "Shape"
kind: "foundation"
isDraft: true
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

Choose corners by surface role, then identify whether adjacent curves are independent, nested offsets, or one connected boundary. Consistency requires compatible geometry and paint, not identical radii.

This topic owns shape relationships and their geometry. [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts) owns values, [design-token CSS guidance](../../../instructions/design-tokens.instructions.md) owns token usage, and [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry) owns CSS clipping and overlay mechanics.

<a id="shape-roles"></a>
<a id="shape-guidance"></a>
## Round by surface role

Use small corners for controls, medium corners for contained surfaces, and large corners for overlays as starting roles. Apply [Room to breathe](principles.design.md#2-room-to-breathe) and [surface ownership](principles.design.md#5-elevation-is-encoded-not-eyeballed); preserve component-owned exceptions.

| Relationship | Decision |
| --- | --- |
| Independent controls or generously separated surfaces | Keep each component's role radius. |
| Inset paint intended to follow an enclosing corner | Derive the offset from explicitly named reference edges. |
| A child painted through an ancestor's rounded clip | Let that clip supply the intended visible curve. |
| Attached surfaces, such as a selected tab and its content | Construct their combined exterior boundary before dividing it into paint layers. |

<a id="shape-scale"></a>
## Corner scale

Use registered defaults from [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts). Keep derived offsets exact with token-based arithmetic; rounding them to another token changes the gap.

A horizontal pill needs a radius at least half its height. A circle also needs equal width and height; a large radius alone cannot make a rectangle circular.

<a id="shape-nesting"></a>
## Derive nested corners from the anchor

Name the two reference edges and measure their inset, including any border between them. For equal horizontal and vertical inset `d`, circular radii are concentric when `r = R - d` while `d < R`: their centers coincide because `d + r = R`.

A uniform CSS border of effective thickness `s` therefore has inner radius `max(0, R - s)`. Use exact expressions such as `max(0px, calc(var(--vscode-cornerRadius-medium) - var(--vscode-strokeThickness)))`; derive the outer radius instead when the inner curve is the design anchor. If the frame snaps its stroke to device pixels, use that same snapped width for `s` and the frame border, not the nominal token. At fractional zoom, the [floating editor frame](../../../../src/vs/workbench/contrib/modernUI/browser/media/editorBorder.css) and [inner corner](../../../../src/vs/workbench/browser/media/floatingPanels.css) share the snapped width.

Unequal horizontal and vertical insets cannot produce concentric circles with one scalar child radius. Taking the larger inset does not solve that geometry.

At `d >= R`, there is no corresponding inner circular arc. An offset clip becomes square there; an independent inset control still keeps its own role.

Let an ancestor clip supply the intended visible curve; do not remove additional paint with an unnecessary child clip.

### Product counterexamples

Product fixtures demonstrate the limits of blanket nesting rules:

- The [composer](../../../../src/vs/workbench/contrib/chat/browser/widget/media/chat.css) clips square editor paint at unequal insets. A second child clip adds notches; its independent circular send control does not need a derived radius.
- A [dialog's](../../../../src/vs/base/browser/ui/dialog/dialog.css) button lies beyond its corner zone. Inheriting the dialog radius changes an unrelated [control silhouette](../../../../src/vs/base/browser/ui/button/button.css).

These observations establish the relationships, not replacement radius defaults or equivalence across themes.

<a id="shape-stroke"></a>
## Strokes sit on the curve

CSS border-box edges, visible fill edges, and SVG stroke centerlines are different references. A circular centerline radius `r` with stroke thickness `s` has offsets `r - s/2` and `r + s/2`; concavity reverses which faces the surface. A radius token names the edge `border-radius` would draw, so convex caps and concave shoulders both use centerline radius `max(0, R - s/2)`: the cap's token is its silhouette face, the shoulder's is the face against the fill.

Paint the exterior of the combined surface, not the superposition of its constituent outlines. Internal shared edges are not part of that exterior.

Tangency and compositing are separate tests. Two tangent outlines can still paint pixels twice: coincident layers at opacity `a` produce `1 - (1 - a)²`, so `0.4` becomes `0.64`.

Prefer a continuous border or path through a curved-to-straight join. If layers are necessary, derive their extents from one boundary model.

At zero radius, give the whole square junction to one run. Meeting centerlines alone can still leave overlapping stroke rectangles.

Do not leave a full baseline beneath a reverse curve or mask the overlap with a theme background.

<a id="shape-connected"></a>
## Connected shapes

A selected tab and its content form one exterior outline: convex cap, vertical side, concave shoulder, and horizontal connector. Cap and shoulder radii need **not** match; wrapped editor tabs intentionally use different radii.

For circular centerline radii `rc` and `rs`, with top-to-baseline distance `D`:

```text
cap ends vertically at:      top + rc
shoulder starts vertically:  baseline - rs
straight side length:        L = D - rc - rs
```

Arcs meet straight runs at the same point and tangent direction. Circular arcs provide tangent continuity, not continuous curvature or squircles.

If `L < 0`, change the available height, insets, or component-owned fit policy. Independently normalizing radii on separate CSS boxes cannot guarantee a compatible pair.

1. Establish the visible fill, stroke centerline, strip baseline, clipping viewport, and enclosing frame in one coordinate space.
2. Derive each reverse curve together with its outward horizontal run. The connector begins at the curve's horizontal tangent, never underneath the curve.
3. Join the cap at the vertical tangent. Account for border-box versus centerline radii and preserve any independent top accent.
4. Assign the enclosing frame only its part of the exterior. A flush first tab may omit its leading shoulder; an inset tab may need a concentric cap.
5. Keep the same construction when selection, density, direction, wrapping, sticky regions, or overflow changes the visible boundary.

Implement this construction once and reuse it for every connected-tab strip. Hosts supply layout and theme colors as inputs, not separate radius or overlap patches.

Use the [editor tab fixtures](../../../../src/vs/workbench/test/browser/componentFixtures/editor/tabs.fixture.ts) to check density, wrapping, sticky regions, accents, and clipping.

<a id="shape-optical"></a>
## Optical details

For a square icon of width `I` in a pill of height `H`, centering its box on the cap center requires `padding = (H - I) / 2`. Equal inline/block padding works only for equal icon and content-box dimensions. Judge text and asymmetric glyphs optically, not with a universal radius-to-padding fraction.

## Preserve component-owned geometry

Respect semantic customizations, including zero, only within their contract. `editorArea.cornerRadius` owns the frame and dependent paint, not individual tab corners. Recompute genuinely dependent clips and offsets; preserve native-window and independently chosen control geometry. See [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry) for clipping and overlay mechanics.

## Build and review

- Predict the visible result from the relationship; include an independent-control or clipping counterexample.
- Inspect reference edges and both curve-to-straight joins for brightness, gaps, thickness, and silhouette.
- Expose double painting with a translucent diagnostic stroke; inspect normal themes separately.
- Check selection, density, direction, fractional scales, overflow, wrapping, sticky regions, and accents where applicable.
- Preserve focus, high contrast, clipping, hit targets, and the scope of semantic zero-radius customizations.

Scope evidence to states actually inspected. See [stroke](stroke.design.md) and [elevation](elevation.design.md) for boundary and surface ownership.

## Reference

[Diego Haz's connected-shape study](https://x.com/diegohaz/status/2122014119511703753) illustrates the relationship between caps, shoulders, frames, and insets. Transfer the construction and evaluate its output; do not copy specimen numbers as universal tokens.
