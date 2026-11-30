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

Corners are relationships, not isolated numbers. Choose a radius from the surface's role, then derive every dependent corner (nested surfaces, connected tabs, strokes) from that owning radius and the space between them. Registered values belong to [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts).

Sources: [baseSizes.ts](../../../../src/vs/platform/theme/common/sizes/baseSizes.ts), [design-token CSS guidance](../../../instructions/design-tokens.instructions.md), [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry).

## Introduction

A shape reads as calm when its curves agree with each other: nested corners share a center, connected outlines flow without kinks, and every edge is drawn once. Most corner defects are not a wrong token; they come from a dependent corner that was picked independently, or from two layers painting the same edge.

Apply [Room to breathe](principles.design.md#2-room-to-breathe) and [Elevation is encoded](principles.design.md#5-elevation-is-encoded-not-eyeballed): the role sets the anchor radius, and the geometry around it is derived, never eyeballed.

<a id="shape-roles"></a>
<a id="shape-guidance"></a>
## Round by surface role

Pick one anchor radius per surface from its family: controls (buttons, inputs, list rows) use the small tier, contained surfaces (cards, panes, tab caps, embedded editors) use the medium tier, and floating overlays (dialogs, menus, hovers, floating panels) use the large tier. Keep about three tiers per surface so equivalent roles look equivalent.

Choose by role, not nesting depth. A control inside a large panel remains a control; a child surface does not inherit the container's corner. The anchor is whichever corner is fixed by the role (usually the outer frame); everything nested or attached to it is derived.

<a id="shape-scale"></a>
## Corner scale

Use the registered value that fits the role. A pill or circular marker is fully rounded (radius at least half its height); don't approximate it with the largest fixed radius.

Treat registered values as defaults, not permission to restyle every existing surface. Quick Input, custom dialogs, workbench hovers, notification containers, and native windows retain their component-owned geometry.

<a id="shape-nesting"></a>
## Derive nested corners from the anchor

When a rounded surface sits inside another one, the two curves should share a center so the gap between them stays even around the corner:

- **inner radius = outer radius − inset**, floored at zero. The inset is everything between the two curves: padding, gap, and the outer stroke.
- Derive in one direction from the fixed anchor. If the inner control's radius is fixed by its role, grow the outer one instead: **outer radius = inner radius + inset**.
- When the derived value falls between registered values, round toward the anchor's curve rather than away from it. A smaller-than-derived inner radius pinches the corner; a larger one bulges toward the frame.
- Concentricity binds only while the inset is smaller than the outer radius, so both curves are visible in the same corner. Once the inset reaches the outer radius, the corners no longer read as related; give each surface its own role radius.
- A rounded ancestor that clips its children already supplies the concentric curve. Leave clipped children square instead of rounding them again.

Example: a session view with a medium-tier frame and a one-stroke inset renders its content with a radius one stroke smaller, so the frame stroke keeps an even width around the corner. A floating card inside a dialog with generous padding keeps its own medium tier, because the gap is wider than the dialog's corner.

Counter-example: a fully rounded send button placed a few pixels into a composer's corner bulges toward the frame; the diagonal gap is visibly larger than the side gaps. Either move the button out of the corner zone or derive the composer's corner from the button (button radius + inset).

<a id="shape-stroke"></a>
## Strokes sit on the curve

A stroke has thickness, so it has two curves. When a stroke surrounds a fill, its outer edge uses **fill radius + stroke**, and the stroke counts as an inset for anything nested inside. Translucent strokes are common in dark themes, where they carry elevation, so overlapping strokes are visible as brighter segments.

- Give every stroke segment exactly one owner: straight runs, corners, and the joins between them. Two layers outlining the same edge (a tab cap and the frame it touches, a cap side and the shoulder beneath it) produce a doubled, brighter line.
- Where two shapes share an edge, the surface that owns the boundary paints it and the other leaves it transparent.
- Where one curve hands off to another, end the first stroke where the second begins instead of letting both cover the join. Tangent joins (a shoulder curve landing on a baseline) are the hardest case; any remaining overlap must be limited to antialiasing, never a straight run.

<a id="shape-connected"></a>
## Connected shapes

A connected shape joins two surfaces into one outline, such as an active tab that flows into its content area. Its outline should read as one continuous S-curve.

- **Cap**: the convex corners at the top of the tab use the contained tier, derived like any nested surface, plus the stroke when the stroke is drawn outside the fill.
- **Shoulder**: the concave curves at the base, where the tab meets the strip baseline, use the same radius as the cap so the S-curve has matching halves and no kinks.
- **Frame corner**: when the first tab touches a rounded frame corner, the frame owns that corner and edge, and the tab has no leading shoulder. If the frame clips the tab, leave the leading cap square; if a gap separates them, make the cap concentric with the frame (frame radius − gap, floored at zero).
- **Clamp**: when the straight run between two curves is shorter than their combined radii (dense or compact tabs), scale both curves down together so they still meet tangentially. At zero run the tab side merges into the frame.

Ownership recipe for a connected tab:

1. The tab fill paints the surface and carries a transparent border, so it keeps its box geometry without painting a stroke.
2. A dedicated edge layer paints the cap's sides and top, and is clipped one shoulder radius above the baseline.
3. The shoulders paint only their curves, and fill the concave area with the tab surface so the baseline is hidden under the tab.
4. The strip baseline paints the straight run outside the tab. The frame owns the leading edge of the first tab.

Apply this recipe to every connected tab strip (editor, pane, panel, chat, and modal) rather than tuning each strip's colors or offsets. When a strip changes density, derive the cap from the anchor and inset rather than restating a smaller token; for example, a cap inset by a block gap uses the contained tier minus that gap, plus the stroke.

<a id="shape-optical"></a>
## Optical details

- Pills center their content on the end cap: the inline padding at a rounded end equals the block padding, so a leading icon sits at the cap's center.
- Curved sides read as tighter than straight sides. Add a little extra padding (roughly a fifth of the radius) where content meets a large curve.
- CSS draws circular arcs, not continuous-curvature squircles. Don't fake smoothing with stacked radii; rely on concentricity and single ownership for a smooth result.

## Preserve component-owned geometry

When a panel or window exposes a semantic radius customization, its frame and dependent paint use the resolved value, including zero. Derived corners must follow that value too, so a square frame produces square caps and shoulders. Keep native-window radii, panel preferences, and generic control or overlay tiers separate.

Trace which layer owns the visible perimeter before changing a radius. A child corner can be clipped by an ancestor or obscured by surface paint; changing the numeric value alone may not fix it. See [rounded-surface geometry](../../ux-css-layout/SKILL.md#rounded-surface-geometry) for clipping, paint, and overlay mechanics.

## Build and review

- Each surface has a role-based anchor radius; dependent corners are derived from it, not picked separately.
- Nested corners within the corner zone are concentric; clipped children stay square.
- Connected outlines use matching cap and shoulder radii and flow without kinks, including the first tab at a frame corner and in compact density.
- Every stroke segment, including corners and joins, has one owner. Check translucent and high-contrast borders, where doubling is most visible.
- Pills remain fully rounded, controls retain usable targets, and component or native-window customizations, including square corners, remain effective.

Inspect exposed corners at high zoom in a dark theme with a translucent border, in light, and in high contrast. A computed radius alone cannot prove the painted outline is correct. Use [elevation](elevation.design.md) for surface ownership and [stroke](stroke.design.md) for boundary thickness.
