---
title: "Progress bar"
kind: "component"
isDraft: true
id: "progress"
aliases:
  - "progress-bar"
component:
  implementation: "src/vs/base/browser/ui/progressbar/progressbar.ts"
  api:
    - "IProgressBarOptions.ariaLabel"
    - "ProgressBar.infinite"
    - "ProgressBar.total"
    - "ProgressBar.worked"
    - "ProgressBar.done"
    - "ProgressBar.stop"
  fixtures:
    - "baseUI/ProgressBars"
---

# ProgressBar

## Overview

Communicates measured progress or ongoing work with an unknown total.

## Usage

- Use determinate progress only when a meaningful total is available.
- Stop the treatment when the operation completes or no longer runs.
- Use `done()` to finish with the completion transition, or `stop()` when the treatment must stop immediately.
- Do not use a looping treatment to represent an operation waiting for user input.
- Follow [Motion: Progress](../../../../../../.github/skills/design-system/foundations/motion.design.md#progress) for activity and reduced-motion behavior. For inline action feedback, use [Status: Indicate an action in progress](../../../../../../.github/skills/design-system/patterns/status.design.md#indicate-an-action-in-progress) rather than a second progress treatment.

## Accessibility

- Supply an ariaLabel that describes the operation.
- Keep operation state understandable without motion.

## Preview

Determinate and indeterminate progress states.
