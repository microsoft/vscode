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

Icon names refer to the product's [Codicons](../../../../src/vs/base/common/codicons.ts). Use the linked product components and status resolvers for implementation. Colors describe semantic roles; themes supply their values.

### Proposed status colors

These are recommended defaults for the proposed `status.*` tokens in the Light 2026 and Dark 2026 themes. They are not registered theme colors yet.

| Token | Light | Dark |
| --- | --- | --- |
| `status.information` | `#0969DA` | `#4493F8` |
| `status.warning` | `#C15A03` | `#F1C21B` |
| `status.error` | `#DA1E28` | `#FA4D56` |
| `status.success` | `#198038` | `#42BE65` |
| `status.neutral` | `#59636E` | `#9198A1` |

Each value has at least 3:1 contrast against the editor and sidebar backgrounds of its theme, the minimum for meaningful icons. Check selected and hovered rows and high contrast themes before adopting them.

| Status | Icon | Color | Label |
| --- | --- | --- | --- |
| Not started | `circle-small-filled` | Neutral · Muted (`status.neutral`) | Not started |
| Work in progress | [Pixel spinner](../../../../src/vs/base/browser/ui/pixelSpinner/pixelSpinner.ts) | Information · Blue (`status.information`) | Working |
| Needs input | `report-question` | Warning · Yellow (`status.warning`) | Needs input |
| Unread | `circle-filled` | Information · Blue (`status.information`) | Unread |
| Completed and read | `circle-small-filled` | Neutral · Muted (`status.neutral`) | Completed |
| Failed | `error` | Error · Red (`status.error`) | Error |
| Succeeded | `pass-filled` | Success · Green (`status.success`) | Succeeded |
| Archived | `pass-filled` | Neutral · Muted (`status.neutral`) | Archived |

Animate the working matrix when motion is allowed; show the still matrix with reduced motion. Use Needs input for a chat waiting for a reply. Prefer a specific explanation for other interventions, such as Waiting for approval, when available.

## Indicate an action in progress

Distinguish the available action from its active state: Refresh becomes Refreshing while the request runs. Update the visible label and accessible name together. An icon-only control needs the same distinction in its accessible name.

| State | Icon | Color | Label |
| --- | --- | --- | --- |
| Available | `refresh` | `icon.foreground` | Refresh |
| Running | `loading` | Information | Refreshing |
| Running, reduced motion | `loading` (still) | Information | Refreshing |

In motion-enabled UI, the active loading icon rotates; reduced motion keeps it still while the Refreshing label remains.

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

Use the same working matrix and question icon in compact layouts. When a chat tab has room for only an attention dot, use a yellow dot (`circle-filled`, proposed `status.warning`) with the Needs input accessible label. Keep attention and unread distinguishable through their labels and placement.

Use the agent icon (`agent`) for session identity and the conversation icon (`comment-discussion`) for chat identity, both with `icon.foreground`. Use the lock (`lock`, proposed `status.neutral`) for Read-only.

| Object | Icon | Color | Label |
| --- | --- | --- | --- |
| Needs input | `circle-filled` | Warning | Needs input |
| Session | `agent` | `icon.foreground` | Session |
| Conversation | `comment-discussion` | `icon.foreground` | Conversation |
| Read-only | `lock` | Neutral · Muted | Read-only |

### Model and string references

The [session model](../../../../src/vs/workbench/services/sessions/common/session.ts) defines these code values. The table shows the suggested labels for these states.

| Model value | Label |
| --- | --- |
| `Untitled` | Not started |
| `InProgress` | Working |
| `NeedsInput` | Needs input |
| `Completed` | Completed |
| `Error` | Error |

The existing [conversation labels](../../../../src/vs/workbench/contrib/sessions/browser/sessionConversationGroups.ts) are New, In Progress, Needs input, Completed, and Failed, respectively.

Reuse [SessionStatusIcon](../../../../src/vs/workbench/contrib/sessions/browser/sessionStatusIcon.ts), the [pixel spinner](../../../../src/vs/base/browser/ui/pixelSpinner/pixelSpinner.ts), and the [shared status resolver](../../../../src/vs/workbench/contrib/sessions/browser/sessionsListModelService.ts). The [group-summary resolver](../../../../src/vs/workbench/contrib/sessions/browser/views/sessionsListHelpers.ts) owns group aggregation.

## Pull requests and checks

A read, completed session can show a linked pull request's outcome. Keep checks as a secondary status. Describe blockers specifically and use the shared [pull-request icon resolver](../../../../src/vs/workbench/common/chatPullRequest.ts).

| Status | Icon | Color | Label |
| --- | --- | --- | --- |
| Open pull request | `git-pull-request` | Success · Green (`status.success`) | Open |
| Failing checks or merge conflicts | `git-pull-request-error` | Warning · Yellow (`status.warning`) | Failing checks, or Merge conflicts |
| Unresolved review comments | `git-pull-request-comment` | Success · Green (`status.success`) | Unresolved review comments |
| Draft pull request | `git-pull-request-draft` | Neutral · Muted (`status.neutral`) | Draft |
| Merged pull request | `git-pull-request-done`, or `git-merge` | Purple (`charts.purple`) | Merged |
| Closed pull request | `git-pull-request-closed` | Error · Red (`status.error`) | Closed |
| Checks pending | `circle-filled-compact` | Warning · Yellow (`status.warning`) | Checks pending |
| Checks passed | `pass-filled-compact` | Success · Green (`status.success`) | Checks passed |
| Checks failed | `error-compact` | Error · Red (`status.error`) | Checks failed |

Prefer Checks pending when checks may be queued. The [pull-request hover](../../../../src/vs/workbench/contrib/github/browser/githubResourceHover.ts) uses Checks pending; the [rich reference](../../../../src/vs/workbench/contrib/github/browser/githubLinkPresentation.contribution.ts) currently uses Checks running.

## Findings from current product

These observations describe the product on December 15, 2026. They come from VS Code's source with the Dark 2026 and Light 2026 themes. They inform future decisions; they are not adopted guidance.

The product uses about 41 icons for status-like signals. An icon used with several colors is counted under each color. Working's six dots animate, and its ring variant pulses.

- **One icon, many meanings.** The filled dot represents eight different statuses. Without color, they are hard to tell apart.
- **One color, many shades.** The product uses 6 shades of blue, 2 of yellow, 3 of red, 4 of green, and 6 of gray.

### Tell a status icon from a general icon

Nielsen Norman Group describes [indicators](https://www.nngroup.com/articles/indicators-validations-notifications/) by three traits. An icon is a status icon when it:

1. **Belongs to one item.** It is shown with the item it describes.
2. **Changes when the item changes.** It appears or updates with the item's state.
3. **Informs passively.** It communicates without requiring action, and it is not a button.

Under those traits, 21 of the icons are status icons. Each has its own shape, so they remain distinguishable without color.

| Category | Statuses |
| --- | --- |
| Information · Blue | Unread; Working; Starting or connecting; Syncing or refreshing |
| Warning · Yellow | Warning; Needs attention; Sign-in required; Pending or queued; Failing checks or conflicts; Unresolved review comments; Unresolved comment |
| Error · Red | Failed; Cancelled; Test couldn't run |
| Success · Green | Succeeded; Connected or running |
| Neutral · Gray | Not started; Offline or disconnected; Skipped; Stopped; Unknown |

### Related work and scope

- [#346963](https://github.com/microsoft/vscode/pull/346963) gave Needs input its own color because it looked muddy in light themes. The [proposed Warning color](#proposed-status-colors) could serve this state.
- [#353197](https://github.com/microsoft/vscode/issues/353197) discusses status icon placement and the gray Done check mark. This proposal does not cover either topic.

## Accessibility and review

- Include localized status and object identity in an icon-only indicator's accessible name.
- Keep each status understandable without color or motion.
- Preserve selection, keyboard focus, and component theme customizations.
- Keep activation and focus stable during status updates.
- Explain unknown, queued, stopped, or disconnected conditions when the source provides them.
- Check light, dark, high contrast, and reduced motion.
