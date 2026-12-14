# Action Studio

A native VS Code fork for the Action Platform.

Action Studio is Visual Studio Code with the Action Platform built into the core: sign in, see every organization, project and app you have access to, clone and sync them into named project workspaces, and follow pipelines and pull requests from the status bar.

![Action Platform Workspaces page](docs/images/02-workspaces-page.png)

## What you get

- Sign in to Action Platform Cloud or a self-hosted server with the device flow, an API token or your existing CLI login.
- A Workspaces page with your organizations, projects and apps, their git branch and sync state.
- Clone and fast-forward sync of apps into `<root>/<organization>/<project>/<app>`.
- One saved workspace per project, named `<organization> · <project>`, plus an Open All Projects workspace per organization.
- Pipeline and pull request status of the current app branch in the status bar.
- Deployments, releases and context per app, read-only, in the Action Platform view.
- Completion and warnings for `platform.toml` files.
- Tasks that run local agents (Claude Code, Codex, Gemini CLI, GitHub Copilot CLI) in git worktrees, from an issue or a description, through tests, quality checks, commit, draft pull request, CI with automatic retries, automatic review and an optional deploy.
- Mission control: a task page with the pipeline per app, live structured log, token usage and cost, and a review queue.
- No Copilot and no Microsoft online services in the product configuration.

## Feature tour

### Sign in

![Sign-in card](docs/images/01-sign-in-card.png)

On first launch a sign-in card offers three ways in:

- **Device flow**: Sign in with Action Platform opens the browser and copies a one-time code to the clipboard. The issued token is stored in the OS keychain.
- **Token**: paste an API token created in the web app.
- **Existing CLI login**: when the `action-platform` CLI is already logged in on the machine, its credentials can be reused.

A self-hosted server is set with Use a self-hosted server or the `actionPlatform.serverUrl` setting. Plain `http` is accepted only for `localhost` and `127.0.0.1`.

### Workspaces

The Workspaces page (`Action Platform: Open Workspaces`) lists the organizations you belong to on the left and the projects and apps of the selected organization on the right. Each app shows its branch, its sync state (Synced, Behind, Not cloned, Syncing) and the last sync time. Filter by state, search by name, select apps and Sync them in one step, or Clone and Open a single app.

### Named project workspaces

![Project workspace in the Explorer](docs/images/03-project-workspace.png)

Each project is saved as `<organization> · <project>.code-workspace` in its folder and regenerated after clone, pull and refresh. Open Project opens it with every cloned app of the project as a root folder. Open All Projects writes and opens one workspace per organization.

### Pipelines and pull requests in the status bar

![Pipeline actions from the status bar](docs/images/04-status-bar-pipelines.png)

The status bar shows the current app, its branch, the state of the latest pipeline run on that branch (running, passed, failed, cancelled) and the open pull request. Clicking the item offers Open Run Log, Open Pipeline, Rerun Pipeline, Open Pull Request and Refresh Pipeline Status. Polling backs off while nothing changes.

### Deployments, releases and context

The Action Platform view in the Activity Bar lists, for each app, its deployments per scope (version and status), its latest releases (notes open as Markdown) and its context entries. These nodes are read-only; nothing is deployed or released from the editor.

### platform.toml

Files named `platform.toml` get key and section completion and warnings for unknown sections, unknown keys and `[x]` versus `[[x]]` mix-ups. Value types and TOML syntax are not checked.

### Tasks and agents

A task is a description (or an existing issue picked on the New Task page) sent to one or more apps. For each app the engine creates a worktree and a branch, runs the agent, runs the tests and the quality checks of the project, commits, pushes a draft pull request, follows CI and gives the agent up to `actionPlatform.tasks.maxRetries` attempts to fix failures, runs an automatic review of the pull request and, when configured, merges and deploys it. Every stage is visible on the task page with its input and output.

The main settings are `actionPlatform.tasks.maxRetries`, `qualityChecks`, `autoReview`, `autoDeploy` with `deployScope`, `actionPlatform.agents.permissionPolicy` and `actionPlatform.tasks.autonomous`, which turns on the no-questions mode: agents never ask permission, quality checks and review are on, and the pull request is merged and deployed to the deploy scope when one is set.

Token accounting is provider neutral: uncached input, output, cache read and write, requests and cost are counted once per message. See `docs/architecture/token-optimization.md` for what is measured and what is not.

## Roadmap

- Stable release and signed builds for macOS arm64, Windows and Linux.
- Registering Action Studio as an app in the platform (tracked with the platform dependencies issue).
- Context Engine: output optimizer, execution guard, context ranking, memory, checkpoints, routing, budgets and dashboard, described in `docs/architecture/`.

## Install

Download the latest build from [Releases](https://github.com/actionplatform/action-studio/releases).

Current builds are macOS Intel (`darwin-x64`) and are not signed or notarized, so macOS blocks the first launch. Either right-click Action Studio in Applications and choose Open, or remove the quarantine flag:

```bash
xattr -dr com.apple.quarantine "/Applications/Action Studio.app"
```

## Build from source

Requirements: git, Node from `.nvmrc` (loaded by the scripts through nvm or fnm) and pnpm through corepack (`corepack enable`).

```bash
./action-studio/scripts/build.sh              # current platform
./action-studio/scripts/build.sh darwin-x64   # explicit target
```

Targets: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`. The script runs `pnpm install --frozen-lockfile` and `pnpm run gulp vscode-<target>-min`.

To develop:

```bash
./action-studio/scripts/dev.sh
```

It runs `pnpm run watch` in the background and opens the editor with `./scripts/code.sh`. Reload the window to pick up changes.

## How this fork is maintained

- `main` mirrors upstream `microsoft/vscode` and never receives our commits.
- All work happens on the `action-studio` branch, rebased onto each stable VS Code tag. The current base is in `action-studio/upstream.json`.
- One commit per customization. Every commit that touches an upstream file is listed in [action-studio/PATCHES.md](action-studio/PATCHES.md) with the files and the conflict risk.
- Our code lives in `action-studio/`, `src/vs/workbench/contrib/actionPlatform/` and `src/vs/platform/actionPlatformRequest/`.
- `./action-studio/scripts/update-upstream.sh <tag>` rebases onto a new stable tag and updates `upstream.json`.

More detail in [action-studio/README.md](action-studio/README.md).

## Configuration

| Setting | Default | Description |
|---|---|---|
| `actionPlatform.serverUrl` | `""` | Action Platform server URL. When empty, it is asked for at sign-in. |
| `actionPlatform.organization` | `""` | Organization id or slug sent as `X-Organization`, for tokens that reach every organization. |
| `actionPlatform.tokenScope` | `read,write,release,admin` | Scopes of the token issued at sign-in. `read` is always included. |
| `actionPlatform.workspaceRoot` | `~/ActionStudio` | Folder where apps are cloned, as `<root>/<organization>/<project>/<app>`. |
| `actionPlatform.sync.onOpen` | `true` | Fast-forward pull every cloned app when the window opens. |
| `actionPlatform.sync.newApps` | `false` | Select and clone apps that appear on the platform after the first load. |
| `actionPlatform.sync.refreshInterval` | `5` | Minutes between refreshes of the organizations, projects and apps list. |
| `actionPlatform.workspace.multiRoot` | `true` | Open cloned apps in the saved workspace of their project. |
| `actionPlatform.workspace.includeArchived` | `false` | Show apps archived on the platform. |

## License and upstream

Action Studio is based on [Visual Studio Code - Open Source](https://github.com/microsoft/vscode) and is distributed under the MIT License; see [LICENSE.txt](LICENSE.txt).

Action Studio is not an official Microsoft product. Visual Studio Code is a trademark of Microsoft Corporation.
