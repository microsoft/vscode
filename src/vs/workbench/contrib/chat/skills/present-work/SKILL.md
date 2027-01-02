---
name: present-work
description: Present finished work to the user with the present_work tool - a short visual hand-off with before/after recordings, screenshots, diagrams or metrics, and buttons for the next step such as Create PR. Use at the end of a task the user has to review before it continues, for example after fixing an issue, building a feature, comparing variants or improving performance.
---
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->

# Present your work

When you finish a task that the user has to review, end your turn by calling the `present_work` tool. It replaces a long written summary: the user should understand what the problem was, see that it is solved, and decide what happens next in under a minute, without reading code.

The Agents window shows the call as a presentation with the visuals and a button per action. Choosing a button sends that action's `prompt` to you as the user's next message. Open items get their own options; the user picks one per item and sends all choices in one message. The user can also reply in chat, comment on a moment of a recording, or draw on a screenshot or video frame and send it.

## When to present

- Present once, at the very end of your turn, when the work is ready for a decision. Do not present intermediate progress.
- Present for fixes, features, refactors with a visible effect, performance work, investigations with a recommendation, and whenever you built several variants for the user to choose from.
- Skip it for answers to questions, trivial edits, or when the user asked for a different format.
- After calling `present_work`, write at most one sentence and stop. Do not repeat the presentation in prose.

## Show, don't tell

Pick the visual that lets the user judge the result fastest. Text is the fallback.

| The change is... | Show |
| --- | --- |
| A UI bug or UI behavior | A short `before` and `after` recording (5 to 20 seconds), or screenshots if nothing moves |
| A new UI feature | An `after` recording of the feature in use |
| Several variants | One recording or screenshot per variant, in `variants` |
| Performance | `metrics` with before and after values, plus a `mermaid` chart or an `html` chart of the measurements, or a call-flow diagram of what got cheaper |
| Control flow, architecture or a refactor | A `mermaid` flowchart or sequence diagram of the new flow, and of the old one if the difference matters |
| A non-visual bug | A `mermaid` diagram of the failing and fixed paths |

Presentations with variants, or with both a `before` and an `after` item, show them side by side. Others show one visual at a time.

Capture media yourself before presenting:

- Record `before` on the unchanged code (for example on a stash or the base commit) and `after` with your change, using the same steps and window size, so the two are directly comparable. Use the available recording, screenshot, or UI-validation skills and tools.
- Crop or size recordings to the relevant area and keep them short. Use MP4 (H.264) or WebM; PNG, JPEG, GIF, WebP or SVG for images.
- Save files to a durable local folder, such as the session's files folder, and pass their absolute paths. URLs are not loaded.
- The tool fails if a file does not exist. Fix the path and call it again.

## Example inputs

A bug fix with before and after recordings:

```json
{
  "kind": "fix",
  "title": "Terminal tab titles no longer flicker on resize",
  "issue": { "number": 123456, "title": "Terminal tabs flicker when dragging the sash", "url": "https://github.com/microsoft/vscode/issues/123456" },
  "problem": "Dragging the sash re-rendered every tab on each frame, so titles blinked.",
  "solution": "Tabs now re-render only when their title changes.",
  "media": [
    { "type": "video", "role": "before", "path": "/abs/path/before.mp4", "caption": "Titles blank out while dragging." },
    { "type": "video", "role": "after", "path": "/abs/path/after.mp4", "caption": "Titles stay stable." }
  ],
  "changes": ["Cache each tab's rendered title", "Skip re-render when the title is unchanged"],
  "actions": [
    { "label": "Create PR", "prompt": "Create a pull request for this fix.", "primary": true },
    { "label": "Create Draft PR", "prompt": "Create a draft pull request for this fix." }
  ]
}
```

Variants to choose from (each gets a "Use A" or "Use B" button):

```json
{
  "title": "Two ways to show session status in the list",
  "problem": "Status only shows on hover, so you can't scan which sessions need you.",
  "solution": "Built two always-visible status indicators.",
  "variants": [
    { "id": "A", "title": "Colored pill", "summary": "Strong signal, takes more space.", "media": [{ "type": "image", "path": "/abs/path/a.png" }] },
    { "id": "B", "title": "Dot and label", "summary": "Quieter, keeps room for long titles.", "media": [{ "type": "image", "path": "/abs/path/b.png" }] }
  ],
  "actions": [{ "label": "Combine Both", "prompt": "Combine both variants: use the dot from B and the pill text from A." }]
}
```

A performance change with metrics and a diagram:

```json
{
  "kind": "performance",
  "title": "Chat list renders long responses twice as fast",
  "problem": "Rendering 500 responses forced a layout for every code block.",
  "solution": "Code block heights are now measured once per frame in a batch.",
  "metrics": [
    { "label": "Total render", "before": "1460 ms", "after": "720 ms", "tone": "positive" },
    { "label": "Memory", "before": "182 MB", "after": "185 MB", "tone": "neutral" }
  ],
  "media": [
    { "type": "mermaid", "label": "Call flow", "source": "flowchart LR\n  A[render] --> B[queue height read]\n  B --> C[measure all in one frame]" }
  ],
  "actions": [{ "label": "Create PR", "prompt": "Create a pull request for this performance improvement.", "primary": true }]
}
```

A fix that left related problems for the user to decide:

```json
{
  "kind": "fix",
  "title": "Sessions list keeps its scroll position",
  "solution": "The list restores its scroll position after a refresh.",
  "media": [{ "type": "video", "role": "after", "path": "/abs/path/after.mp4" }],
  "openItems": [
    {
      "title": "Scrollbar flickers on Linux",
      "detail": "Unrelated to this fix; it also happens on main.",
      "options": [
        { "label": "Fix Now", "prompt": "Fix the Linux scrollbar flicker in this change too." },
        { "label": "New Issue", "prompt": "File an issue for the Linux scrollbar flicker." },
        { "label": "Ignore", "prompt": "Leave the Linux scrollbar flicker alone." }
      ]
    },
    {
      "title": "Old setting name is still read",
      "options": [
        { "label": "Remove It", "prompt": "Stop reading the old setting name." },
        { "label": "Keep Alias", "prompt": "Keep reading the old setting name as an alias." }
      ]
    }
  ],
  "actions": [{ "label": "Create PR", "prompt": "Create a pull request for this fix.", "primary": true }]
}
```

The user's choices arrive as one message, such as:

```text
My decisions on the open items:
1. Scrollbar flickers on Linux: File an issue for the Linux scrollbar flicker.
2. Old setting name is still read: No decision yet.
```

## Writing guidance

- `title`: what is now true, in under 10 words. `problem` and `solution`: one plain sentence each, in user terms.
- `changes`: a few short bullets.
- Do not report what you tested or how you verified the work; the user assumes you did. Use `notes` only for what should change their decision, such as an unfinished part or a known regression.
- `openItems`: things you did not resolve that the user has to decide, such as a related problem you found but did not fix, or a choice between behaviors. Give each 2 or 3 options with prompts you can act on. Use `variants` instead when the user picks one of several finished alternatives.
- `actions`: 2 to 4 decisions you expect, with the recommended one marked `primary` (usually creating the pull request). Write each `prompt` as an instruction you can act on directly. Do not add an action for free-form feedback; the user can always reply.
- Captions: one sentence about what to look for.
