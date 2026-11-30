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

Choose a corner by its role, then determine whether adjacent corners are independent, nested offsets, or parts of one connected surface. Consistency requires compatible geometry and paint, not identical radii.

Sources: [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts), [design-token CSS guidance](../../../instructions/design-tokens.instructions.md), [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry).

## Introduction

Apply [Room to breathe](principles.design.md#2-room-to-breathe) to spacing and [Elevation is encoded](principles.design.md#5-elevation-is-encoded-not-eyeballed) to surface boundaries. First identify which layer supplies the visible curve: a fill, border, ancestor clip, or native frame.

<a id="shape-roles"></a>
<a id="shape-guidance"></a>
## Round by surface role

Use small corners for controls, medium corners for contained surfaces, and large corners for overlays as starting roles. The component owns established exceptions.

Choose by role, not DOM depth. A button inside a dialog remains an independent control unless its visible edge intentionally follows the dialog's corner.

| Relationship | Decision |
| --- | --- |
| Independent controls or generously separated surfaces | Keep each component's role radius. |
| Inset paint intended to follow an enclosing corner | Derive the offset from explicitly named reference edges. |
| A child painted through an ancestor's rounded clip | Let that clip supply the intended visible curve. |
| Attached surfaces, such as a selected tab and its content | Construct their combined exterior boundary before dividing it into paint layers. |

<a id="shape-scale"></a>
## Corner scale

Use registered defaults from [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts). Derived offsets need not land on another token; rounding an exact offset changes the gap.

A horizontal pill needs a radius at least half its height. A circle also needs equal width and height; a large radius alone cannot make a rectangle circular.

Tokens are defaults, not permission to restyle existing surfaces. Preserve semantic customizations, native-window geometry, and component-owned exceptions.

<a id="shape-nesting"></a>
## Derive nested corners from the anchor

For circular corners intended as parallel offsets, measure the inset between the two edges being compared. Include borders only when they lie between those reference edges.

With equal horizontal and vertical inset `d`, an outer circular radius `R` and inner radius `r` share a center when:

```text
r = R - d             (while d < R)
outer center = (R, R)
inner center = (d + r, d + r)
```

For example, a uniform CSS border of thickness `s` has inner radius `max(0, R - s)`. Derive the outer radius instead if the inner curve is the fixed design anchor.

Unequal horizontal and vertical insets cannot produce concentric circles with one scalar child radius. Taking the larger inset does not solve that geometry.

At `d >= R`, there is no corresponding inner circular arc. An offset clip becomes square there; an independent inset control still keeps its own role.

Do not add a child radius when the ancestor already supplies its intended visible corner. Conversely, an ancestor cannot restore paint removed by an unnecessary child clip.

### Product examples and boundaries

These are observed relationships, not new token defaults:

| Example | Geometry and decision | Rendered evaluation |
| --- | --- | --- |
| [Composer editor paint](../../../../src/vs/workbench/contrib/chat/browser/widget/media/chat.css) | An 8px composer clips square editor paint, with unequal top/left/right insets of 1/11/1px. | Contrasting diagnostic paint follows the ancestor's top-right curve. Rounding the child adds unwanted notches. |
| Composer send control | The 22px circular control has a 7px bottom/right inset within that composer. It is an independent action. | Blindly applying `8 - 7` produces an almost-square button, not a better nested surface. |
| [Dialog](../../../../src/vs/base/browser/ui/dialog/dialog.css) and [button](../../../../src/vs/base/browser/ui/button/button.css) | The observed dialog/button radii are 12/4px; the button's 14px side gap exceeds the dialog's corner radius. | Inheriting 12px changes the button silhouette without following any shared corner. Keep its independent control radius. |

These examples were inspected in Dark 2026 product fixtures. They establish those relationships, not preferred replacement radii or equivalence across every theme.

<a id="shape-stroke"></a>
## Strokes sit on the curve

Name the radius reference before calculating: CSS border-box edge, visible fill edge, and SVG stroke centerline are different curves.

For a circular centerline radius `r` and stroke thickness `s`, the circular offsets are `r - s/2` and `r + s/2`. Concavity reverses which offset faces the surface.

Thus a CSS outer border radius `R` corresponds to centerline radius `R - s/2`, not `R`, for that circular border arc. Handle exhausted inner radii explicitly.

Paint the exterior of the combined surface, not the superposition of its constituent outlines. Internal shared edges are not part of that exterior.

Tangency and compositing are separate tests. Two perfectly tangent shapes can still paint the same pixels twice.

```text
One layer at opacity a:       a
Two coincident layers:        1 - (1 - a)²
Example at a = 0.4:           0.4 becomes 0.64
```

Prefer a continuous border or path through a curved-to-straight join. If layers are necessary, derive their extents from one boundary model.

At zero radius, give the whole square junction to one run. Meeting centerlines alone can still leave overlapping stroke rectangles.

Do not leave a full baseline beneath a reverse curve. Trimming a different overlap, masking with a theme background, or accepting bright pixels as antialiasing does not establish correctness.

<a id="shape-connected"></a>
## Connected shapes

A selected connected tab and its content form one surface. Read its convex cap, vertical side, concave shoulder, and horizontal connector as one exterior outline.

### Derive the tangents

Choose cap and shoulder radii by their roles and available space. They do **not** need equal radii for tangent continuity.

For circular centerline radii `rc` and `rs`, with top-to-baseline distance `D`:

```text
cap ends vertically at:      top + rc
shoulder starts vertically:  baseline - rs
straight side length:        L = D - rc - rs
```

Each arc must meet the straight run at the same point and tangent direction. This gives positional and tangent continuity, not continuous curvature.

If `L < 0`, change the available height, insets, or component-owned fit policy. Independently normalizing radii on separate CSS boxes cannot guarantee a compatible pair.

### Construct and paint the boundary

1. Establish the visible fill, stroke centerline, strip baseline, clipping viewport, and enclosing frame in one coordinate space.
2. Derive each reverse curve together with its outward horizontal run. The connector begins at the curve's horizontal tangent, never underneath the curve.
3. Join the cap at the vertical tangent. Account for border-box versus centerline radii and preserve any independent top accent.
4. Assign the enclosing frame only its part of the exterior. A flush first tab may omit its leading shoulder; an inset tab may need a concentric cap.
5. Keep the same construction when selection, density, direction, wrapping, sticky regions, or overflow changes the visible boundary.

Share this construction across editor, pane, panel, chat, and modal strips. Keep host layout and theme colors as inputs, not separate radius patches.

The [editor tab fixtures](../../../../src/vs/workbench/test/browser/componentFixtures/editor/tabs.fixture.ts) provide density, wrapping, sticky, accent, and clipping cases. A square frame does not automatically require every attached control or shoulder to be square.

<a id="shape-optical"></a>
## Optical details

For a square icon of width `I` inside a pill of height `H`, placing its box center at the cap center requires `padding = (H - I) / 2`.

Equal inline and block padding achieves this only when the icon and content box have equal dimensions. Text runs and asymmetric glyphs may need optical judgment.

Do not prescribe a universal radius-to-padding fraction. Judge perceived spacing after deriving the geometric relationship.

CSS rounded corners do not provide continuous-curvature squircles. Tangent circular arcs can be smooth in direction while their curvature changes abruptly.

## Preserve component-owned geometry

Respect semantic customizations, including zero. Recompute genuinely dependent clips and offsets; retain independently chosen control geometry.

Do not infer a dependency merely because two elements are nearby. Consult [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry) for clipping and overlay mechanics.

## Build and review

- Predict the visible result from the chosen relationship before changing values. Include an independent-control or clipping counterexample.
- Measure reference boxes and tangent points. A computed radius alone does not establish a correct painted outline.
- Inspect both joins: cap-to-side and shoulder-to-horizontal connector. Check brightness, gaps, thickness, and silhouette, not just positional alignment.
- Use a translucent diagnostic stroke over a controlled background to expose double painting. Inspect normal themes separately; the diagnostic is not a theme-specific fix.
- Check first and middle selections, both densities and directions, fractional scales, overflow, wrapping, sticky tabs, and top accents where applicable.
- Preserve focus indicators, high contrast, clipping, hit targets, and independent controls. Exercise semantic zero-radius customizations without assuming every nearby radius must become zero.

Keep evidence scoped to the rendered states actually inspected. See [stroke](stroke.design.md) for boundary thickness and [elevation](elevation.design.md) for surface ownership.

## Reference

[Diego Haz's connected-shape study](https://x.com/diegohaz/status/2122014119511703753) illustrates the relationship between caps, shoulders, frames, and insets. Transfer the construction and evaluate its output; do not copy specimen numbers as universal tokens.
