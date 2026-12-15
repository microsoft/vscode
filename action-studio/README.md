# Action Studio

Custom VS Code fork maintained by Action Platform. Changes to upstream files are minimal; our own code lives in `action-studio/` and `src/vs/workbench/contrib/actionPlatform/`.

## Branch strategy

- `main`: mirror of upstream (`microsoft/vscode`). Never receives our commits.
- `action-studio`: all our work, rebased onto each new stable VS Code tag.
- The current base tag is in `action-studio/upstream.json`.
- Patches on top of upstream are listed in `action-studio/PATCHES.md`.

## Build

```bash
./action-studio/scripts/build.sh              # current platform
./action-studio/scripts/build.sh linux-x64    # explicit target
```

Targets: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`. The script loads Node from `.nvmrc` (nvm or fnm), enables pnpm via corepack, runs `pnpm install --frozen-lockfile` and `pnpm run gulp vscode-<target>-min`.

## Release

Pushing a tag named `vX.Y.Z-action.N` (or running the `Action Studio Release` workflow with that tag) builds every target on GitHub Actions and publishes a pre-release with one archive and one `.sha256` per target: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64` and `win32-arm64`. Archives are `.tar.gz` on macOS and Linux and `.zip` on Windows. Builds are unsigned.

```bash
git tag v1.150.0-action.2 && git push origin v1.150.0-action.2
```

## Update upstream

```bash
./action-studio/scripts/update-upstream.sh <new-tag>
```

The tag must be stable (`X.Y.Z`). The script fetches the upstream tags, runs `git rebase --onto <new-tag> <old-tag> action-studio` and updates `upstream.json`. On conflict it stops and shows the steps: resolve, `git rebase --continue` and run the script again to update the JSON. Then review `PATCHES.md`.

## Develop the Action Platform integration

Action Platform integration lives natively in `src/vs/workbench/contrib/actionPlatform/`: sign-in, settings, walkthrough, default look, the Action Platform view (workspaces with clone and sync, pipeline and pull request status, deployments, releases and context per app) and `platform.toml` completion and validation. HTTP and git run in the main process through `src/vs/platform/actionPlatformRequest/`.

```bash
./action-studio/scripts/dev.sh
```

The script runs `pnpm run watch` in the background and opens the editor with `./scripts/code.sh`; the watch stops on exit. Reload the window (`Developer: Reload Window`) to see changes.

## Branding

See `action-studio/branding/README.md`.
