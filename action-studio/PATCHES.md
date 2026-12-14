# Patches on top of upstream

Every commit on the `action-studio` branch that changes VS Code files must be listed here.

| Commit | Purpose | Upstream files touched | Conflict risk |
|---|---|---|---|
| `branding: product.json` | Product name, identifiers and data | `product.json` | Low |
| `tooling: scripts do action-studio` | Build, dev and upstream update scripts | None | None |
| `platform: extensao embutida action-platform` | Bundle `extensions/action-platform/` into the build | `build/gulpfile.extensions.ts`, `build/npm/dirs.ts`, `pnpm-workspace.yaml`, `pnpm-lock.yaml` | Medium-low |
| `branding: remover Copilot e servicos Microsoft` | Remove Copilot and Microsoft service endpoints and permissions from product.json | `product.json` | Medium |
| `platform: native Action Platform sign-in` | Native Action Platform sign-in in `src/vs/workbench/contrib/actionPlatform/`: auth provider, commands, status bar, settings, walkthrough | `src/vs/workbench/workbench.common.main.ts` (one import line), `build/lib/i18n.resources.json` (translation project entry required by hygiene) | Low |
| `platform: Action Platform default look` | Default colors, fonts and CSS matching the Action Platform web UI, from `src/vs/workbench/contrib/actionPlatform/browser/` | None | None |

## Maintenance

- Every new commit that touches an upstream file gets a row in this table, in the same PR.
- List the exact files and estimate the risk: low (rarely changed file), medium, high (heavily changed file).
- Prefer new code in `action-studio/` and `extensions/action-platform/` over editing upstream files.
- After each `update-upstream.sh`, review the table: remove rows for patches absorbed by upstream and reassess the risk.
