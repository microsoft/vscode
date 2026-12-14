# Patches on top of upstream

Every commit on the `action-studio` branch that changes VS Code files must be listed here.

| Commit | Purpose | Upstream files touched | Conflict risk |
|---|---|---|---|
| `branding: product.json` | Product name, identifiers and data | `product.json` | Low |
| `tooling: scripts do action-studio` | Build, dev and upstream update scripts | None | None |
| `branding: remover Copilot e servicos Microsoft` | Remove Copilot and Microsoft service endpoints and permissions from product.json | `product.json` | Medium |
| `platform: native Action Platform sign-in` | Native Action Platform sign-in in `src/vs/workbench/contrib/actionPlatform/`: auth provider, commands, status bar, settings, walkthrough | `src/vs/workbench/workbench.common.main.ts` (one import line), `build/lib/i18n.resources.json` (translation project entry required by hygiene) | Low |
| `platform: Action Platform default look` | Default colors, fonts and CSS matching the Action Platform web UI, from `src/vs/workbench/contrib/actionPlatform/browser/` | None | None |
| `platform: route Action Platform requests through the main process` | Action Platform HTTP calls and read-only CLI credential lookup run in the Electron main process (no CORS) through the new `actionPlatformRequest` channel in `src/vs/platform/actionPlatformRequest/` | `src/vs/code/electron-main/app.ts` (two import lines and one `registerChannel` line in `initChannels`) | Low-medium |
| `platform: Action Platform workspaces view` | Activity Bar container with Organization > Project > App tree, clone/pull/sync through `git` run by the main process (`actionPlatformRequest` channel), workspace root and sync settings | None | None |
| `platform: pipeline and pull request status` | Status bar item and tree icon with the CI and pull request state of the current app branch, run log as a read-only document, open/rerun pipeline and open pull request commands, polling with backoff | None | None |
| `platform: deployments and releases per app` | Read-only Deployments (per scope: version, status) and Releases (latest five, notes as read-only Markdown) nodes under each app, with Open in Platform links; no deploy or release actions | None | None |
| `platform: app context and platform.toml support` | Read-only Context entries under each app (opened as Markdown documents) and, for files named `platform.toml`, key and section completion plus warnings for unknown sections and keys | None | None |
| `platform: resolve the Action Platform channel in electron-browser` | The main-process channel comes from an `IActionPlatformChannel` service registered in `contrib/actionPlatform/electron-browser/` (web gets none), so browser code no longer reaches `IMainProcessService` and `valid-layers-check` passes | `src/vs/workbench/workbench.desktop.main.ts` (one import line) | Low |
| `platform: workspaces sync progress, last sync and archived apps` | Sync progress callback, per-app last sync time, `actionPlatform.workspace.multiRoot` and `actionPlatform.workspace.includeArchived` settings, pure page logic (filters, tri-state selection, summaries) with tests | None | None |
| `platform: native Action Platform Workspaces editor` | Native editor pane (no webview) as the main workspaces surface: organization rail, projects and apps table, sync progress, workspace settings; opened by the Activity Bar container, the status bar item, the `Action Platform: Open Workspaces` command, once after the first sign-in and from the welcome success step. The sidebar tree stays for pipelines, deployments, releases and context (each app row has a Details button) | None | None |
| `platform: named project and organization workspaces` | Each project is a saved `<org> · <project>.code-workspace` in `<root>/<org>/<project>/`, regenerated after clone, pull and refresh; Open goes to the project workspace (reveals the app when it is already open), Open Project per project card, Open All Projects writes `<root>/<org>/<org>.code-workspace` | None | None |
| `platform: native App page with pipelines` | Native App editor (no webview) opened by Details on the Workspaces page, the app tree nodes and `Action Platform: Open App`: header with local git state, default branch and token scope pills, tablist, Pipelines tab with runs, stages, failing tests, chunked log, rerun/retry/cancel behind a confirm panel and the fix prompt (copy or read-only document) | None | None |
| `platform: App page deployments tab` | Read-only Deployments tab: current version, status, actor and time per scope, steps and events of the selected deployment, Open in Platform and the deploy fix prompt for failed ones | None | None |
| `platform: App page releases tab` | Read-only Releases tab: tags with latest, prerelease and draft badges, notes, readiness checklist with fixes and the release timeline, Open in Platform | None | None |
| `platform: App page context tab` | Context tab with search, reader, new, edit and delete (confirm panel, gated by write scope and the list's `can_write`/`can_delete`), and the agent briefing (copy with token estimate or read-only document) | None | None |
| `platform: Action Studio README with screenshots` | Root README replaced with the Action Studio overview, feature tour, install, build, maintenance and settings; screenshots in `docs/images/` taken from the installed app against a local fake server with fictional data. LICENSE.txt unchanged | `README.md` | Low |
| `platform: Source Control defaults for worktrees` | Default `git.detectWorktrees: true` and `scm.alwaysShowRepositories: true` in `browser/actionPlatformLook.ts`. A worktree added as a workspace folder is already opened as its own repository (`git.autoRepositoryDetection` defaults to `true`) and its Source Control row takes the workspace folder name; `scm.countBadge` (`all`) and `scm.repositories.visible` (10) already match the issue | None | None |

## Git for workspaces

- Clone and pull run `git` as a child process of the Electron main process (`src/vs/platform/actionPlatformRequest/electron-main/actionPlatformGit.ts`), not through the built-in git extension, so the feature works without extension activation and stays in the core.
- Credentials are the user's own git setup (SSH keys, credential helper). The Action Platform token is never passed to git and is not a git credential. `GIT_TERMINAL_PROMPT=0` makes a missing credential fail instead of hanging.
- Pull is `git fetch` plus `git merge --ff-only @{u}`; a dirty or diverged tree is skipped with a warning. Local folders are never deleted.
- Only https, ssh and scp-like clone URLs are accepted, and the target folder must not exist.

## platform.toml limitations

- The core has no TOML parser or JSON-schema validation for TOML, so `src/vs/workbench/contrib/actionPlatform/common/actionPlatformToml.ts` is a line scanner: it knows the sections and keys of the platform manifest, skips multi-line strings and arrays, and reports unknown sections, unknown keys and `[x]`/`[[x]]` mix-ups as warnings. It does not check value types or TOML syntax.
- `[services]` and `[services.*]` accept any key. Keep the known keys in sync with the manifest in the action-platform repository.
- Completion and validation apply to files named `platform.toml` whatever language mode they use; syntax highlighting needs a TOML extension.

## Maintenance

- Every new commit that touches an upstream file gets a row in this table, in the same PR.
- List the exact files and estimate the risk: low (rarely changed file), medium, high (heavily changed file).
- Prefer new code in `action-studio/` and `src/vs/workbench/contrib/actionPlatform/` over editing upstream files.
- After each `update-upstream.sh`, review the table: remove rows for patches absorbed by upstream and reassess the risk.
