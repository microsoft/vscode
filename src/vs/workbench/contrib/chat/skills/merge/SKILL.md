---
name: merge
description: Merge changes from the topic branch to the merge base branch. Use when the user wants to merge their session's work back to the base branch.
---
<!-- Customize this skill and select save to override its behavior. Delete that copy to restore the built-in behavior. -->

# Merge Changes

Merge the topic branch (checked out in the current worktree) into the merge base branch (checked out in the main worktree). The context block appended to the prompt contains the source branch, target branch, and main worktree path.

Without a context block, run `git worktree list --porcelain`: the first entry is the main worktree. The topic branch is the one checked out in the current worktree. Ask the user for the base branch unless it is clear.

## Guidelines

- **Never force-push** (`--force`, `--force-with-lease`) without explicit user approval.
- **Never skip pre-push hooks** (do not use `--no-verify`).
- **Never rewrite or drop commits** without asking the user.
- When in doubt about conflict resolution — ask the user.

## Workflow

### 1. Commit uncommitted changes in the current worktree

Check for uncommitted changes in the current worktree:
```
git status --porcelain
```
If there are uncommitted changes, use the `/commit` skill to commit them before continuing.

### 2. Check that the main worktree is clean and has the base branch checked out

```
git -C <main-worktree-path> status --porcelain
```
If this lists changes, stop and tell the user: they are not part of the session, and a switch or a merge could mix them into the base branch.

```
git -C <main-worktree-path> branch --show-current
```
If this is not the base branch, **do not merge yet**: the merge would go into the wrong branch. When the session works in the main worktree itself, this is the topic branch, and merging it into itself changes nothing but looks successful. Ask the user whether to check out the base branch there, and stop if they do not agree:
```
git -C <main-worktree-path> switch <base-branch>
```
The switch can fail, such as when another worktree has the base branch checked out. Run the check again, and merge only if it now shows the base branch. Otherwise, stop and tell the user why.

### 3. Merge the topic branch into the base branch

Use `git -C <main-worktree-path>` to run commands against the main worktree without leaving the current worktree.

```
git -C <main-worktree-path> merge <topic-branch>
```

### 4. Handle merge conflicts

If the merge reports conflicts:

4.1. List conflicted files:
```
git -C <main-worktree-path> diff --name-only --diff-filter=U
```

4.2. For each conflicted file, read the file content, resolve the conflict by preserving the intent of both sides, and stage the resolved file:
```
git -C <main-worktree-path> add <resolved-file>
```

4.3. When in doubt on how to resolve a merge conflict, ask the user for guidance. If the user wants to abort, run:
```
git -C <main-worktree-path> merge --abort
```

4.4. Once all conflicts are resolved and staged, commit the merge:
```
git -C <main-worktree-path> commit --no-edit
```

## Validation

After the merge completes, verify the result:

1. Confirm the main worktree is clean:
```
git -C <main-worktree-path> status --porcelain
```

2. Confirm the topic branch is an ancestor of the base branch (i.e. all commits are merged):
```
git -C <main-worktree-path> merge-base --is-ancestor <topic-branch> <base-branch>
```
