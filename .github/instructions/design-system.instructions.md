---
description: 'Find source-backed Visual Studio Code design guidance and product examples before building, changing, prototyping, or reviewing UI.'
applyTo: "src/vs/**/browser/**/*.{ts,css},**/*.{html,htm},**/*.fixture.{ts,tsx},**/*.design.md"
---

# Design guidance

Before building, changing, prototyping, or reviewing UI, use the [design-system skill](../skills/design-system/SKILL.md). Find a matching product precedent, identify the component or service to reuse, and read the owning guidance before writing custom UI. Apply the same conventions to HTML prototypes and component fixtures, and use the skill's self-check before presenting UI as ready.

For design-guidance changes, use the skill's authoring and review procedures. This instruction supplies the automatic entry point for matching files; the skill and the documents it links to own the guidance. Writing a new specification is not required for ordinary UI work.

When making UI pattern decisions, follow **consistency by default, intentional divergence**: inspect analogous surfaces first, reuse shared contracts rather than copying implementations, and treat existing code as evidence rather than authority. See [design principles](../skills/design-system/foundations/principles.design.md#6-sameness-signals-sameness) for the prior-art workflow.
