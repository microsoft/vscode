---
description: CSS best practices for selector performance and maintainable state styling. Use when writing or reviewing CSS.
applyTo: "**/*.css"
---

# CSS Best Practices

## Selectors

- Avoid `:has()` selectors. Because their result depends on descendant state, DOM mutations can invalidate styles on ancestors and cause expensive style recalculation, especially when selectors are broadly scoped. Instead, represent the state explicitly with a class or data attribute on the smallest container you own, and scope selectors to that marker. Add and remove the marker together with the state it represents.
- Never add a new match on the `class` attribute by substring (`[class*="…"]`, `[class^="…"]`, `[class$="…"]`). A single such selector anywhere in the workbench stylesheet defeats Blink's per-class invalidation: every `classList` change then forces a style recalculation for that element, even when no rule references the class that changed. Measured on a 3.7k-node workbench, the ten `[class*="monaco-decoration-itemColor"]` selectors in the Modern UI tab styles alone made a full style recalculation 2.4x slower. When a class carries a generated suffix, have the code that applies it also set a stable marker class (see `DECORATION_LABEL_COLOR_CLASS`) and match that instead. Existing `codicon-*` substring selectors are a grandfathered compatibility contract and must only be changed in a dedicated, separately validated codicon migration.

## Native controls and scrollbars

- Native controls and unstyled scrollbars in `.monaco-workbench` inherit the workbench theme's `color-scheme`, set per theme class in `src/vs/workbench/browser/media/style.css` and covered by `src/vs/workbench/test/browser/style.test.ts`. Avoid component-local scheme declarations and use the registered `--vscode-scrollbar*` colors for intentional scrollbar styling.
- Workbench and Sessions CSS is checked for local `color-scheme` declarations. Only the workbench theme rules and stylesheets belonging to a separate document rather than a workbench component may opt out by adding `/* stylelint-disable workbench-color-scheme */` on its own line.
- Native scrollbar colors in Workbench and Sessions CSS are checked for theme variables or transparency. For a necessary fallback in a surface without theme variables, add `/* stylelint-disable native-scrollbar-color */` on its own line.
- Do not set inherited `scrollbar-color` on a shared workbench ancestor: Chromium suppresses descendant `::-webkit-scrollbar-thumb:hover` and `:active` styling when a non-`auto` value applies.
- Workbench iframes reset `color-scheme` to `normal` to preserve the embedded document boundary. Test transparency and nested documents when changing this rule.
- Use `DomScrollableElement` when a surface needs VS Code's custom scrollbar behavior instead of a browser-native scrollbar.
