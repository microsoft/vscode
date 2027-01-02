Closes #353256

## Summary

Fixes the bug where indented lines starting with `#` are incorrectly dropped from squash/merge messages and commit templates.

## Problem

The `stripCommitMessageComments` function in `extensions/git/src/git.ts` used the regex `/^\s*#/` to filter comment lines. This incorrectly treats lines like `  # indented note` as comments and removes them.

Git only treats lines that START with `#` (no leading whitespace) as comments. Indented lines like `  # my note` should be preserved.

## Solution

Changed the regex from `/^\s*#/` to `/^#/` to match Git's behavior:
- `/^#/` - matches lines starting with `#` (no whitespace prefix)
- Preserves indented lines like `  # my note`

## Testing

| Input | Before (Bug) | After (Fixed) |
|-------|--------------|---------------|
| `Line 1` | Line 1 | Line 1 |
| `# comment` | (removed) | (removed) |
| `  # indented note` | (removed) | `  # indented note` |
| `Line 2` | Line 2 | Line 2 |