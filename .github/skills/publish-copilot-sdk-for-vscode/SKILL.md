---
name: publish-copilot-sdk-for-vscode
description: Backport or revert selected Copilot runtime changes onto the release VS Code bundles, publish a signed unstable SDK, and open a draft VS Code adoption PR. Use when a runtime change needs a custom SDK build for VS Code, not for routine SDK bumps.
disable-model-invocation: true
---

<!--
Maintaining this skill:

Keep it focused on selecting the runtime baseline, publishing and verifying a custom SDK, and handing that exact build off to the VS Code bump workflow.

Update it when a required step, input, check, or release provenance changes. Remove guidance that is no longer true. Link to the runtime publishing playbook and SDK bump skill for the steps they own instead of copying them here.

Don't add release history, specific versions, or one-off failures and workarounds. Fix recurring problems in the workflow or documentation that owns them.
-->

# Publish a Copilot SDK Build for VS Code

```text
/publish-copilot-sdk-for-vscode cherry-pick github/copilot-agent-runtime#12345
/publish-copilot-sdk-for-vscode revert github/copilot-agent-runtime#12345
```

The user can also supply commit SHAs or specify another operation. Only run this workflow when the user explicitly requests publication. That request authorizes committing and pushing topic branches to `github/copilot-agent-runtime` and `microsoft/vscode`, dispatching the public unstable SDK release, and opening and validating a draft VS Code PR. It does not authorize approving release gates, force-pushing, publishing other release channels, posting messages or comments, or opening a runtime PR.

## Prerequisites

- Follow instructions in both repositories. In the runtime repository's current `docs/playbooks/publish.md`, use **Unstable release**, **Find and watch the run**, **Approve and monitor**, **Verify publication**, and **Recover a failed release**. The [SDK bump skill](../bump-copilot-sdk/SKILL.md) owns VS Code adoption and validation.
- This is a maintainer workflow. Confirm access to the runtime repository and Actions, permission to push topic branches to both canonical repositories, access to the VS Code npm feed and SDK Validation pipeline, and a maintainer who can approve signing and public npm publication. If any are missing, hand off to someone with access; don't substitute a fork or bypass a gate.
- Use separate Git worktrees for runtime and VS Code changes. Leave unrelated branches and local changes untouched.

## 1. Find the runtime VS Code actually bundles

Read `@microsoft/copilot-sdk` and `copilotRuntimeVersion` in both manifests (`package.json` and `remote/package.json`) at current canonical `microsoft/vscode` `main`. Record that baseline commit and verify both manifests agree.

Resolve `copilotRuntimeVersion` to the runtime source, usually the `cli-<runtime-version>` tag in `github/copilot-agent-runtime`. If there's no CLI tag, use the `SDK-Release-Identity` in the commit at `sdk-snapshot/v<SDK-version>` in the public `microsoft/copilot-sdk` repository. Match its SDK and runtime versions and verify its `sourceSha` in the **runtime** repository; the exported SDK snapshot commit is not the runtime commit. Record the full runtime SHA and check that its `.github/workflows/publish.yml` supports public unstable SDK-only publication. Stop if the pins disagree, the source is ambiguous, or the workflow is missing or incompatible. Don't use runtime `main` as a substitute.

## 2. Prepare and validate the runtime branch

Inspect the requested PR diffs, merge commits and ancestry before applying them. Create a topic branch from the verified runtime SHA. Cherry-pick or revert the requested changes in the specified order. Ask before proceeding if a PR is unmerged, the commit set or mainline parent is unclear, or a conflict requires a choice between behaviors.

Preserve fixes already on the baseline and update only the affected generated files and tests. Run focused tests for the requested behavior and the runtime repository's required checks. If the patch changes the publishing workflow, re-check that it still supports the intended release. Review the diff, commit, and push to `github/copilot-agent-runtime`. Keep the published runtime topic branch and don't rewrite it: unstable releases don't create a runtime-side release tag, so future backports may need that branch to retrieve this source.

## 3. Publish and verify the exact SDK

Use **public unstable SDK-only** mode. It publishes the SDKs for all supported languages and signed runtime assets, but no standalone CLI release.

```bash
gh workflow run publish.yml --repo github/copilot-agent-runtime --ref "$RUNTIME_BRANCH" \
  --raw-field release-type=unstable --raw-field scope=sdk-only
```

Identify the run using the branch, dispatch time, and pushed SHA. Verify its `headSha` and the workflow's selected source SHA match the validated commit. When signing or GitHub Actions environment approval is pending, give the user the run link and ask an authorized maintainer to act. Resume after approval.

Watch the run with `gh run watch --exit-status`. Confirm its final status and jobs with `gh run view --json status,conclusion,jobs`; a watcher failure does not necessarily mean the workflow failed. Confirm the signing, required SDK checks, runtime asset publication, and public and internal Node.js SDK publish jobs actually succeeded. Inspect failed steps before following the playbook's recovery procedure. Don't dispatch another run to replace a partially published version.

Take the exact SDK and runtime versions from the verified run, not the shared `unstable` dist-tag. Verify the SDK on public npm:

```bash
npm view "@microsoft/copilot-sdk@$SDK_VERSION" version copilotCliVersion dist.tarball \
  --registry=https://registry.npmjs.org/ --json
```

The version and `copilotCliVersion` must match the run, and the tarball must be public. Confirm the exact umbrella SDK and all platform packages are also resolvable from the **VS Code npm feed** used by CI. Upstream's internal publish job is not proof that the VS Code feed can resolve them. If exact-version availability is delayed, check again without changing the version or dispatching again. Report a blocker if the packages remain unavailable or their provenance doesn't match.

## 4. Adopt in VS Code

Use a topic worktree based on current canonical `microsoft/vscode` `main`. If its SDK or runtime pin changed since step 1, stop and confirm the intended baseline before replacing it.

Follow the [SDK bump skill](../bump-copilot-sdk/SKILL.md) from **Update pins and lockfiles** onward. Use the exact unstable version verified in step 3 instead of selecting a stable or preview release. Update both manifests and pnpm lockfiles, including both `copilotRuntimeVersion` pins. Compare the verified runtime SHAs if the unstable build has no CLI tag. Inspect the installed behavior or generated output for the requested change, and run any focused regression tests in addition to the bump skill's checks.

Push to `microsoft/vscode` and open a **draft** PR using the repository template. Describe the old and new SDK and runtime versions and the behavior that changed. Keep private PRs, runtime branches and commits, release workflow links, and internal validation links out of the public PR; provide them in the maintainer handoff instead. Do not mark the PR ready or merge it. Follow the bump skill's GitHub CI and SDK Validation requirements.

## Handoff

Report the baseline versions and runtime source, which changes were applied, both branch names and commit SHAs, the publishing run, the exact published SDK and runtime versions, and the draft PR and validation results. Note that the runtime branch must be retained for source access. If any required step is pending or blocked, say what succeeded and what needs to happen next.
