---
description: 'Find source-backed Visual Studio Code design guidance and product examples before building, changing, prototyping, or reviewing UI.'
applyTo: "src/vs/**/browser/**/*.{ts,css},**/*.{html,htm},**/*.fixture.{ts,tsx},**/*.design.md"
---

# Design guidance

Before building, changing, prototyping, or reviewing UI, use the [design-system skill](../skills/design-system/SKILL.md). Before any product-worktree write, state the explicit UI ownership checkpoint in the [shared UI boundary check](../skills/design-system/references/shared-ui-boundaries.md): inspect each plausible composite's API, a production caller, and the relevant pointer/keyboard paths through handlers and lifecycle; explain the caller adaptation, verified behavior deltas, and exact capability gap, if any. Support material behavior claims with the actual handler path or focused tests rather than inferring them from labels or component names. If a candidate otherwise fits but lacks a capability, evaluate a neutral shared extension before rejecting it or choosing local UI. An incomplete trace is unverified, not evidence that no reusable API exists; continue read-only exploration and do not edit markup, styles, tests, fixtures, or shared APIs while a plausible candidate remains untraced. A feature using a shared button or input may still assemble a duplicate interaction, and visual-only requests do not waive this check. Feature-owned state and policy can stay local while the caller adapts them to a shared interaction. Do not reject a composite solely because its production caller mounts it in a different host; verify its actual construction and container requirements. Use the skill's self-check before presenting UI as ready.

For design-guidance changes, use the skill's authoring and review procedures. This instruction supplies the automatic entry point for matching files; the skill and the documents it links to own the guidance. Writing a new specification is not required for ordinary UI work.
