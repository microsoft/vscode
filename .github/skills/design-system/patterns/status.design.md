---
title: "Status"
kind: "pattern"
isDraft: true
aliases:
  - "session status"
  - "agent status"
  - "status indicators"
---

# Status

Status communicates what is happening and whether a person needs to act. Use the same color and symbol for the same meaning across lists, tabs, references, and summaries.

## Status conventions

Pair a recognizable icon with a concise, localized label. Choose color by meaning; see [semantic color](../foundations/colors.design.md#use-semantic-color-only-when-it-has-meaning).

The tables show proposed mappings, not current product behavior. The `status.*` names are proposed shared foreground tokens, not registered theme colors. `charts.purple` and `icon.foreground` are existing tokens; their use here is part of the draft.

Each row pairs an icon and light/dark color samples with its label. Codicon artwork is from Microsoft's [VS Code Codicons](https://github.com/microsoft/vscode-codicons), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The working matrix represents the product's Pixel Spinner component. The proposed palette samples are illustrative, not shipped `status.*` defaults; themes can supply different values.

| Status | Icon | Color | Label |
| --- | --- | --- | --- |
| Not started | ![Neutral small-dot icon in light and dark themes](status-icons/circle-small-filled-neutral.svg) `circle-small-filled` | ![Proposed neutral swatches in light and dark themes](status-icons/swatches-neutral.svg) Neutral · Muted (`status.neutral`) | Not started |
| Work in progress | ![Information pixel-spinner icon in light and dark themes](status-icons/pixel-spinner-information.svg) Pixel spinner | ![Proposed information swatches in light and dark themes](status-icons/swatches-information.svg) Information · Blue (`status.information`) | Working |
| Needs input | ![Warning question icon in light and dark themes](status-icons/report-question-warning.svg) `report-question` | ![Proposed warning swatches in light and dark themes](status-icons/swatches-warning.svg) Warning · Yellow (`status.warning`) | Needs attention |
| Unread | ![Information unread-dot icon in light and dark themes](status-icons/circle-filled-information.svg) `circle-filled` | ![Proposed information swatches in light and dark themes](status-icons/swatches-information.svg) Information · Blue (`status.information`) | Unread |
| Completed and read | ![Neutral small-dot icon in light and dark themes](status-icons/circle-small-filled-neutral.svg) `circle-small-filled` | ![Proposed neutral swatches in light and dark themes](status-icons/swatches-neutral.svg) Neutral · Muted (`status.neutral`) | Completed |
| Failed | ![Error icon in light and dark themes](status-icons/error-error.svg) `error` | ![Proposed error swatches in light and dark themes](status-icons/swatches-error.svg) Error · Red (`status.error`) | Error |
| Succeeded | ![Success check icon in light and dark themes](status-icons/pass-filled-success.svg) `pass-filled` | ![Proposed success swatches in light and dark themes](status-icons/swatches-success.svg) Success · Green (`status.success`) | Succeeded |
| Archived | ![Neutral archived check icon in light and dark themes](status-icons/pass-filled-neutral.svg) `pass-filled` | ![Proposed neutral swatches in light and dark themes](status-icons/swatches-neutral.svg) Neutral · Muted (`status.neutral`) | Archived |

Animate the working matrix when motion is allowed; show the still matrix with reduced motion. Needs attention means the person must answer, approve, or intervene. Prefer a specific explanation, such as Waiting for approval, when available.

## Indicate an action in progress

Distinguish the available action from its active state: Refresh becomes Refreshing while the request runs. Update the visible label and accessible name together. An icon-only control needs the same distinction in its accessible name.

| State | Icon | Color | Label |
| --- | --- | --- | --- |
| Available | ![Default refresh icon in light and dark themes](status-icons/refresh-default.svg) `refresh` | ![Default icon color swatches in light and dark themes](status-icons/swatches-default.svg) `icon.foreground` | Refresh |
| Running | ![Information loading icon in light and dark themes](status-icons/loading-information.svg) `loading` | ![Proposed information swatches in light and dark themes](status-icons/swatches-information.svg) Information | Refreshing |
| Running, reduced motion | ![Still information loading icon in light and dark themes](status-icons/loading-information.svg) `loading` | ![Proposed information swatches in light and dark themes](status-icons/swatches-information.svg) Information | Refreshing |

The icons above are shown still. In motion-enabled UI, the active loading icon rotates; reduced motion keeps it still while the Refreshing label remains.

These are table examples, not a new button style. Keep the control, icon slot, and hit target stable when its icon or label changes.

Use the conventional spinner for generic loading and refreshing; reserve the working matrix for active agent work. Let one activity cue lead each operation rather than adding competing spinners to the button and its results.

Follow [Motion: Progress](../foundations/motion.design.md#progress) for cadence and [reduced motion](../foundations/motion.design.md#offer-reduced-motion) for the still alternative. A static symbol must retain meaningful status text; merely freezing the idle Refresh icon does not communicate Refreshing.

Prevent duplicate requests while work is pending, without removing focus or a supported cancellation action. Return to the available action when work ends. On failure, stop the activity cue and provide the [recovery message and action](#help-users-recover), not a success state.

Reuse [Button](../../../../src/vs/base/browser/ui/button/button.design.md) for action controls and [Progress bar](../../../../src/vs/base/browser/ui/progressbar/progress-bar.design.md) for region-level progress. Use measured progress only when the operation provides a meaningful total.

## Help users recover

For errors and warnings that need attention, offer a direct, safe next step whenever one is available. Help the user fix the problem, retry, prevent a failure, or continue without the affected feature. Put the action near the message, or take the user directly to the affected item if the status surface is too compact.

Keep logs and output secondary when a recovery action is available. When diagnosis is the only useful next step, offer it without implying it resolves the problem. For example, let users copy error details to share with support.

See [Write actionable error messages](../foundations/content.design.md#write-actionable-error-messages) for guidance on message text and action labels.

## Session status

Use the conventions above for sessions and conversations. Keep lifecycle and read state together in accessible text, such as Completed, unread.

When a list row has one indicator slot, choose in this order:

1. Working, needs attention, or error.
2. Archived.
3. Unread.
4. A linked pull-request outcome for a read, completed session; otherwise the neutral small dot.

Collapsed groups reuse the same meanings: attention first, then failing checks, then unread activity. Exclude archived sessions and omit a working session's checks from the group summary.

### Compact indicators

Use the same working matrix and question icon in compact layouts. When a tab has room for only an attention dot, use a yellow dot (`circle-filled`, proposed `status.warning`) with the Needs attention accessible label. Keep attention and unread distinguishable through their labels and placement.

Use the agent icon (`agent`) for session identity and the conversation icon (`comment-discussion`) for chat identity, both with `icon.foreground`. Use the lock (`lock`, proposed `status.neutral`) for Read-only.

| Object | Icon | Color | Label |
| --- | --- | --- | --- |
| Attention | ![Warning attention dot in light and dark themes](status-icons/circle-filled-warning.svg) `circle-filled` | ![Proposed warning swatches in light and dark themes](status-icons/swatches-warning.svg) Warning | Needs attention |
| Session | ![Default agent icon in light and dark themes](status-icons/agent-default.svg) `agent` | ![Default icon color swatches in light and dark themes](status-icons/swatches-default.svg) `icon.foreground` | Session |
| Conversation | ![Default conversation icon in light and dark themes](status-icons/comment-discussion-default.svg) `comment-discussion` | ![Default icon color swatches in light and dark themes](status-icons/swatches-default.svg) `icon.foreground` | Conversation |
| Read-only | ![Muted lock icon in light and dark themes](status-icons/lock-neutral.svg) `lock` | ![Proposed neutral swatches in light and dark themes](status-icons/swatches-neutral.svg) Neutral · Muted | Read-only |

### Model and string references

The [session model](../../../../src/vs/workbench/services/sessions/common/session.ts) defines these code values. The [session-reference labels](../../../../src/vs/platform/agentHost/common/openSessionLink.ts) provide the preferred wording.

| Model value | Label |
| --- | --- |
| `Untitled` | Not started |
| `InProgress` | Working |
| `NeedsInput` | Needs attention |
| `Completed` | Completed |
| `Error` | Error |

The existing [conversation labels](../../../../src/vs/workbench/contrib/sessions/browser/sessionConversationGroups.ts) are New, In Progress, Attention Needed, Completed, and Failed, respectively.

Reuse [SessionStatusIcon](../../../../src/vs/workbench/contrib/sessions/browser/sessionStatusIcon.ts), the [pixel spinner](../../../../src/vs/base/browser/ui/pixelSpinner/pixelSpinner.ts), and the [shared status resolver](../../../../src/vs/workbench/contrib/sessions/browser/sessionsListModelService.ts). The [group-summary resolver](../../../../src/vs/workbench/contrib/sessions/browser/views/sessionsListHelpers.ts) owns group aggregation.

## Pull requests and checks

A read, completed session can show a linked pull request's outcome. Keep checks as a secondary status. Describe blockers specifically and use the shared [pull-request icon resolver](../../../../src/vs/workbench/common/chatPullRequest.ts).

| Status | Icon | Color | Label |
| --- | --- | --- | --- |
| Open pull request | ![Success pull-request icon in light and dark themes](status-icons/git-pull-request-success.svg) `git-pull-request` | ![Proposed success swatches in light and dark themes](status-icons/swatches-success.svg) Success · Green (`status.success`) | Open |
| Failing checks or merge conflicts | ![Warning pull-request error icon in light and dark themes](status-icons/git-pull-request-error-warning.svg) `git-pull-request-error` | ![Proposed warning swatches in light and dark themes](status-icons/swatches-warning.svg) Warning · Yellow (`status.warning`) | Failing checks, or Merge conflicts |
| Unresolved review comments | ![Success pull-request comment icon in light and dark themes](status-icons/git-pull-request-comment-success.svg) `git-pull-request-comment` | ![Proposed success swatches in light and dark themes](status-icons/swatches-success.svg) Success · Green (`status.success`) | Unresolved review comments |
| Draft pull request | ![Muted draft pull-request icon in light and dark themes](status-icons/git-pull-request-draft-neutral.svg) `git-pull-request-draft` | ![Proposed neutral swatches in light and dark themes](status-icons/swatches-neutral.svg) Neutral · Muted (`status.neutral`) | Draft |
| Merged pull request | ![Purple merged pull-request icon in light and dark themes](status-icons/git-pull-request-done-purple.svg) `git-pull-request-done`, or ![Purple merge icon in light and dark themes](status-icons/git-merge-purple.svg) `git-merge` | ![Purple swatches in light and dark themes](status-icons/swatches-purple.svg) Purple (`charts.purple`) | Merged |
| Closed pull request | ![Error closed pull-request icon in light and dark themes](status-icons/git-pull-request-closed-error.svg) `git-pull-request-closed` | ![Proposed error swatches in light and dark themes](status-icons/swatches-error.svg) Error · Red (`status.error`) | Closed |
| Checks pending | ![Warning compact pending dot in light and dark themes](status-icons/circle-filled-compact-warning.svg) `circle-filled-compact` | ![Proposed warning swatches in light and dark themes](status-icons/swatches-warning.svg) Warning · Yellow (`status.warning`) | Checks pending |
| Checks passed | ![Success compact check icon in light and dark themes](status-icons/pass-filled-compact-success.svg) `pass-filled-compact` | ![Proposed success swatches in light and dark themes](status-icons/swatches-success.svg) Success · Green (`status.success`) | Checks passed |
| Checks failed | ![Error compact check icon in light and dark themes](status-icons/error-compact-error.svg) `error-compact` | ![Proposed error swatches in light and dark themes](status-icons/swatches-error.svg) Error · Red (`status.error`) | Checks failed |

Prefer Checks pending when checks may be queued. The [pull-request hover](../../../../src/vs/workbench/contrib/github/browser/githubResourceHover.ts) uses Checks pending; the [rich reference](../../../../src/vs/workbench/contrib/github/browser/githubLinkPresentation.contribution.ts) currently uses Checks running.

## Accessibility and review

- Include localized status and object identity in an icon-only indicator's accessible name.
- Keep each status understandable without color or motion.
- Preserve selection, keyboard focus, and component theme customizations.
- Keep activation and focus stable during status updates.
- Explain unknown, queued, stopped, or disconnected conditions when the source provides them.
- Check light, dark, high contrast, and reduced motion.
