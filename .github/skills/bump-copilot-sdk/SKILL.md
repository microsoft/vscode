---
name: bump-copilot-sdk
description: Upgrade the bundled `@microsoft/copilot-sdk` and the Copilot runtime it ships. Use when asked to bump, update, or upgrade the Copilot SDK or Copilot runtime version. Covers the upstream release check, pins and lockfiles, adapting to SDK changes, refreshing Agent Host test baselines, and validating with PR CI and the SDK Validation pipeline.
---

<!--
Maintaining this skill:

Keep this file a short outline of what an agent needs on every SDK bump: the steps, the commands, and the few non-obvious facts that would otherwise cost a run time or produce a wrong result. Aim to keep it under about 12KB.

Update it when the bump process itself changes, for example a new required step, a renamed command or pipeline, or a check that moved. Remove anything that stops being true.

Don't add:
- History: how a past bump went, problems already fixed, migrations that are done, or why something used to work differently.
- One-off details: a specific version, failure, flake, or workaround that won't matter on the next bump.
- Things documented elsewhere. Link to the owning skill or doc instead, such as agent-host-e2e-tests, azure-pipelines, the E2E README, or copilot-instructions.md.
- Things an agent can figure out quickly from the code, the command output, or `--help`.
- Extra checks or caveats "just in case". Each one makes every run slower.

When a bump goes wrong, fix the root cause (the code, the pipeline, or the doc that owns the topic) rather than adding a warning here, unless every future bump needs to know about it.
-->

# Bump the Copilot SDK

VS Code bundles `@microsoft/copilot-sdk`, which ships a Copilot runtime (its version is the SDK's `copilotCliVersion`). The Agent Host runs that runtime out of process. A bump is done when a draft PR exists and its GitHub CI and an SDK Validation build (Azure pipeline definition `720`) have both passed on its final commit. If the user asks to skip pipeline 720, the bump is done when GitHub CI passes; say in the PR and the final report that 720 didn't run.

You need `gh` access to `github/copilot-agent-runtime` (private) for the release check, and Azure DevOps access for pipeline 720 (see the `azure-pipelines` skill).

Invoking this skill authorizes pushing a branch to `microsoft/vscode`, opening or updating a **draft** PR, and queueing pipeline 720. Don't mark the PR ready for review or merge it unless asked.

## 1. Choose the version and check the release

```bash
FEED=https://pkgs.dev.azure.com/monacotools/Monaco/_packaging/vscode/npm/registry/
npm view @microsoft/copilot-sdk dist-tags --registry=$FEED
npm view @microsoft/copilot-sdk@<version> copilotCliVersion --registry=$FEED
```

Query the VS Code feed (step 2 explains why) rather than the default registry, which can be days behind.
Use the version the user asked for. For "latest", compare the stable and prerelease tags with the current pin in the root `package.json`, and don't downgrade.

Then confirm that upstream finished publishing. Find the `publish.yml` run in `github/copilot-agent-runtime` that released this SDK version and check that it succeeded, including both Node SDK publish jobs: public npm and the internal feed. VS Code's CI installs from the internal feed, so a package that's only on public npm still breaks CI. One commit can produce several releases, so match the run by the version in its title or inputs, not just by commit.

```bash
gh run list --repo github/copilot-agent-runtime --workflow publish.yml --limit 10
gh run view <run-id> --repo github/copilot-agent-runtime --json conclusion,jobs \
  --jq '.conclusion, (.jobs[] | select(.name | test("nodejs")) | "\(.name): \(.conclusion)")'
```

If the run failed or is still running, stop and tell the user. Don't switch to a different version on your own.

## 2. Update pins and lockfiles

| File | Change |
|---|---|
| `package.json` | `@microsoft/copilot-sdk` version and `copilotRuntimeVersion` |
| `remote/package.json` | The same. The remote server ships its own copy from `remote/node_modules`. |
| `pnpm-lock.yaml`, `remote/pnpm-lock.yaml` | Regenerated |

Pin exact versions (no `^`). `copilotRuntimeVersion` must equal the SDK's `copilotCliVersion`; loading the build scripts fails if they differ.

Resolve and install the SDK from the VS Code feed, which is where CI installs from. Upstream publishes SDK builds to it directly, so new versions are available right away. Other npm registries, including the default proxy on managed Microsoft machines, withhold packages for about 7 days after publication, so a new SDK version is missing there or looks like a 404. They can also record mirror `tarball:` URLs in the lockfile, which CI rejects. Pass the feed per command rather than changing the user's npm configuration:

```bash
pnpm update --workspace-root @microsoft/copilot-sdk@<version> --lockfile-only --ignore-scripts --registry=$FEED
pnpm -C remote update @microsoft/copilot-sdk@<version> --lockfile-only --ignore-scripts --registry=$FEED
# Edit copilotRuntimeVersion in both package.json files, then:
pnpm install --frozen-lockfile --registry=$FEED
pnpm run gulp --tasks-simple
```

`pnpm update` also updates the SDK version in `package.json`. `pnpm run gulp --tasks-simple` loads the build scripts, which checks `copilotRuntimeVersion`.

If the feed returns 401, or 404 for a version you know exists, the credentials are missing or expired. Refresh them for the feed without changing the user's registry, then retry once:

```bash
NPMRC_DIR=$(mktemp -d)
printf 'registry=%s\n' "$FEED" > "$NPMRC_DIR/.npmrc"
artifacts-npm-credprovider -c "$NPMRC_DIR/.npmrc"
rm -rf "$NPMRC_DIR"
```

If `artifacts-npm-credprovider` isn't installed, install it with the first command of the root `setup-feed` script. If sign-in needs the user, ask them to complete it. This does what `npm run reauth-feed` does, but for the VS Code feed even when it isn't the user's default registry; don't run `setup-feed`, which changes that default.

Before continuing, compare the full records in both lockfiles, including integrity hashes and resolution URLs. Only `@microsoft/copilot-sdk` and its eight `@microsoft/copilot-sdk-<platform>` packages should change, with no new `tarball:` entries. Preserve the existing records for unchanged dependencies; the feed can return only SHA-1 for an existing package and cause pnpm to replace its stronger hash.

## 3. Compile and adapt

```bash
pnpm run typecheck-client
pnpm run build-fast --client-only
```

For new compile errors, read what changed in the SDK's types under `node_modules/@microsoft/copilot-sdk` and adapt the callers and test doubles with the smallest typed change. Don't add `any` or casts to silence errors, and don't change unrelated behavior. Every SDK client VS Code creates must keep using `RuntimeConnection.forSpawnedStdio` so the runtime stays out of process.

To see what changed upstream, list the runtime commits between the old and new runtime tags (the compare API returns at most 250 commits):

```bash
gh api repos/github/copilot-agent-runtime/compare/cli-<old-runtime>...cli-<new-runtime> \
  --jq '.commits[].commit.message | split("\n")[0]'
```

Use this to explain test failures and to note upstream changes that matter to VS Code, such as permissions, prompts, session lifecycle, MCP, or telemetry. Account for every change in the PR and every observed behavior difference. Treat upstream changes as intentional by default: routine prompt wording changes can be accepted after review without tracing each line to an upstream commit. Investigate when a change appears to violate a VS Code assumption or make VS Code behave incorrectly; compare against the previous SDK when that helps separate a regression from existing behavior.

When a change appears to need human review, check the Copilot Agent Runtime commit and PR history, relevant GitHub issues, and Slack if available. Look for whether the change was intentional, whether the VS Code impact was already discussed, and what remains uncertain. For example, if a new SDK permission callback might produce an extra VS Code prompt, check whether callers are expected to show it or handle it without prompting.

## 4. Run the Agent Host tests

The `agent-host-e2e-tests` skill and `src/vs/platform/agentHost/test/node/e2e/README.md` own the test mechanics; read them before regenerating anything.

```bash
pnpm run test-agent-host-e2e
./scripts/test-integration.sh --runGlob '**/agentHost/test/node/{*,providerIntegration/*,e2e/providers/copilotPromptsE2E}.integrationTest.js'
```

The first command is the complete deterministic E2E runner. The second runs the direct SDK contract tests, the synthetic-provider suites, and the Copilot prompt snapshots, none of which the runner includes. Check that each command ends with test totals; one that exits without them didn't finish. GitHub PR CI runs these and the other node integration tests on Windows, macOS, and Linux, so local runs are for fast feedback. Open the draft PR (step 5) once types compile and the SDK contract tests pass, and keep working while CI runs.

| Failure | What to do |
|---|---|
| SDK type or API change | Adapt the code or test doubles (step 3). |
| Snapshot drift from a runtime change to prompts, tools, or schemas | Regenerate with the owning test's tokenless update mode (`AGENT_HOST_UPDATE_AHP_SNAPSHOTS=1`), review the diff, then rerun without it. |
| Recorded model traffic no longer replays | Re-record only the affected tests, as described in `agent-host-e2e-tests`. Check that the recorded behavior is still correct. |
| Behavior regression | Reproduce it, compare with the previous SDK, and report it to the user with the evidence. |
| Timeout or infrastructure error | Rerun once. If it fails again, treat it as real. |

Snapshots and fixtures are generated; never hand-edit them. Don't loosen assertions, broaden normalization, or add skips to get a passing run.

## 5. Draft PR and CI

1. Commit, push a branch to `microsoft/vscode`, and open a draft PR using the repository's PR template.
2. Unless the user asked to skip it, queue pipeline 720 and watch it with a background shell, rather than polling with `sleep`:
   ```bash
   node .github/skills/azure-pipelines/azure-pipeline.ts queue --definition 720 --branch <branch>
   node .github/skills/azure-pipelines/azure-pipeline.ts status --definition 720 --build-id <id> --watch 120
   ```
3. Watch the GitHub workflow runs with `gh run watch <run-id> --exit-status`, also in the background.

GitHub CI runs the Agent Host tests from sources. Pipeline 720 builds the shipped product for every desktop platform, so it catches SDK platform packages that are missing from the VS Code feed or packaged wrong; the header of `build/azure-pipelines/sdk-validation-build.yml` lists what else it covers. It takes about 45 minutes, plus any wait for build machines.

One passing 720 build on the final commit is enough. After pushing a fix, queue a new build and cancel the obsolete one. When a job fails, read its log: retry infrastructure failures once, and fix real failures.

If a Linux **Package Dependencies** job fails with "The dependencies list has changed", the SDK's native binaries require a shared library or library version that isn't in `build/linux/{debian,rpm}/dep-lists.ts`. Find which binary added it and whether the supported Linux distributions provide it, and ask the user before updating the lists.

## 6. PR description and final report

The PR is public: don't include internal links, such as Azure DevOps builds or private repositories, or internal data. The description covers:

- Old and new SDK and runtime versions.
- Every changed file, grouping generated files with a count: what changed and why it belongs in the bump. For regenerated snapshots, say what changed in them (prompt wording, tool list, schemas), not just "updated baselines".
- Upstream changes that matter to VS Code.
- Clearly flag anything that still needs a human decision under **Needs human review**. Explain the VS Code behavior or assumption at stake, what the investigation established, and the specific decision needed. Include enough background for a reviewer who doesn't know the feature; link public sources in the PR and keep private links and details out of it.

The final response to the user gives the PR link and its draft state, the versions, the GitHub CI and pipeline 720 results (or that 720 was skipped at the user's request), each change and why it was needed, and any open risks. If something outside your control blocks completion, such as an unfinished upstream release, missing access, or an upstream regression, report the task as incomplete and name the blocker.

## CI mode

The `copilot-sdk-bump` workflow (`.github/workflows/copilot-sdk-bump.md`) runs this skill without a person, private access or credentials:

- Steps 1 and 2 run before you start: a deterministic job resolves the version from public npm, checks its registry signatures, updates the pins and lockfiles, and opens the draft PR. You can't change manifests or lockfiles. A version missing from the VS Code feed fails pipeline 720, which the maintainer runs.
- Step 3: without `github/copilot-agent-runtime`, use the runtime and SDK release notes that the workflow saves, the package in `node_modules` and the public `microsoft/copilot-sdk` repository. List behavior changes that no release note explains under **Needs human review**, for a maintainer to check with the compare above.
- Step 4: re-recording model traffic needs credentials, so list the affected tests under **Needs human review**.
- Step 5: don't queue 720 or wait for CI, which a PR from `GITHUB_TOKEN` doesn't start. The maintainer starts both before merging.
- Step 6: the workflow owns the PR description. Post yours as one PR comment.