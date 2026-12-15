# Action Studio

A native VS Code fork for the Action Platform.

Action Studio is Visual Studio Code with the Action Platform built into the core: sign in, see every organization, project and app you have access to, clone and sync them into named project workspaces, and follow pipelines and pull requests from the status bar.

![Action Platform Workspaces page](docs/images/02-workspaces-page.png)

## What you get

- **Platform built in.** Sign in with the device flow, a token or your CLI login, then browse every organization, project and app. Clone and sync apps into named project workspaces.
- **Tasks that run local agents.** Describe the outcome or pick an existing issue. Claude Code, Codex, Gemini CLI or GitHub Copilot CLI work in an isolated git worktree and the engine drives the whole delivery.
- **Mission control.** One page per task with the pipeline of every app, structured live log with Markdown and ANSI colors, token usage and cost, a stage inspector and a review queue.
- **Guardrails.** Tests and quality checks before every push, automatic retries on failing CI, an automatic review of the pull request, a loop guard for agents, an optional token budget and an autonomous mode.
- **Everything native.** Plain DOM contributions in the VS Code core. No extensions, no webviews, no Copilot and no Microsoft online services.

## How a task flows

```mermaid
flowchart LR
    A[Task or existing issue] --> B[Approve and Send]
    B --> C[Issue]
    C --> D[Branch and worktree]
    D --> E[Agent]
    E --> F[Tests]
    F --> G[Quality]
    G --> H[Commit]
    H --> I[Push and draft PR]
    I --> J[CI]
    J -->|fails| E
    J --> K[Auto review]
    K --> L[Review]
    L --> M[Deploy, optional]
```

Each arrow is a stage you can inspect: its input, its output and, when it fails, the retry the agent was given. Nothing is merged without you unless you turn on automatic deploy.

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

A task is a description, or an existing issue picked on the New Task page, sent to one or more apps. For each app the engine:

1. creates the issue (or reuses yours), the branch and a worktree under `<app>/.worktrees/`;
2. runs the agent with a briefing built from the task, the app and the context notes you selected;
3. runs the project tests and quality checks (lint, type check, format) and gives the agent up to `maxRetries` attempts to fix failures, including flaky tests;
4. commits with Conventional Commits, pushes and opens a draft pull request;
5. follows CI and retries on failure, then runs an automatic review of the pull request;
6. stops at Ready for Review, or merges and deploys when automatic deploy is on and a deploy scope is set.

If an issue already has an open task, starting another one asks for confirmation, because two tasks on one issue share a branch and a worktree.

#### Settings

| Setting | Default | What it does |
|---|---|---|
| `actionPlatform.tasks.autonomous` | `false` | No questions: agents never ask permission, quality checks and review are on, merge and deploy happen when a deploy scope is set |
| `actionPlatform.tasks.maxRetries` | `6` | Attempts the agent gets to fix failing tests, quality checks or CI |
| `actionPlatform.tasks.qualityChecks` | `true` | Lint, type check and format before every push |
| `actionPlatform.tasks.autoReview` | `true` | The agent reviews its own pull request after CI passes |
| `actionPlatform.tasks.autoDeploy` and `deployScope` | `false` and empty | Merge and deploy to the scope without asking |
| `actionPlatform.tasks.tokenBudget` | `0` (off) | Stops a task that reaches the token budget |
| `actionPlatform.agents.permissionPolicy` | `recommended` | `recommended`, `strict` or `allowAll`, honored by every provider |
| `actionPlatform.agents.executionGuard` | `true` | Warns on repeated steps and interrupts an agent stuck in a loop |
| `actionPlatform.agents.maxParallel` | `3` | Agents running at the same time |

#### Tokens and cost

Token accounting is provider neutral: uncached input, output, cache read and write, requests and cost are counted once per message. Failing test output is optimized before it is sent back to the agent, and a task can have a token budget. The Context Engine modules (ranking, memory, checkpoints, routing, budgets, dashboard) exist as tested building blocks; only the output optimizer, the execution guard and the budget are wired into the engine. No savings have been measured on real runs yet. See [docs/architecture/token-optimization.md](docs/architecture/token-optimization.md).

## Roadmap

- Stable release and signed builds (Windows signing is being applied for through the SignPath Foundation).
- Wire the remaining Context Engine modules into the engine and measure the savings.
- Registering Action Studio as an app in the platform (tracked with the platform dependencies issue).
- Context Engine: output optimizer, execution guard, context ranking, memory, checkpoints, routing, budgets and dashboard, described in `docs/architecture/`.

## Install

Download the latest build for your platform from the [project site](https://actionplatform.github.io/action-studio/) or from [Releases](https://github.com/actionplatform/action-studio/releases). Builds exist for macOS (Apple silicon and Intel), Windows (x64 and Arm64) and Linux (x64 and Arm64). Every file has a `.sha256` checksum.

Current builds are not code signed. On macOS, right-click Action Studio in Applications and choose Open, or remove the quarantine flag:

```bash
xattr -dr com.apple.quarantine "/Applications/Action Studio.app"
```

On Windows, SmartScreen may show an unknown publisher warning: choose More info, then Run anyway. See the [code signing policy](https://actionplatform.github.io/action-studio/code-signing-policy.html) and the [privacy policy](https://actionplatform.github.io/action-studio/privacy.html). Telemetry is off.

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
