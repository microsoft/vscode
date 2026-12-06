---
description: 'Find source-backed Visual Studio Code design guidance and product examples when building or changing UI.'
applyTo: "src/vs/**/browser/**/*.{ts,css},**/*.design.md"
---

# Design guidance

For UI implementation or design-guidance changes, use the [design-system skill](../skills/design-system/SKILL.md) to find the relevant principles, component specification, and implementation workflow. This instruction supplies the automatic entry point for matching files; the skill and the documents it links to own the guidance.

When making UI pattern decisions, follow **consistency by default, intentional divergence**: inspect analogous surfaces first, reuse shared contracts rather than copying implementations, and treat existing code as evidence rather than authority. See [design principles](../skills/design-system/foundations/principles.design.md#6-sameness-signals-sameness) for the prior-art workflow.
