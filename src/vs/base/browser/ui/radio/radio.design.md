---
title: "Radio group"
kind: "component"
isDraft: true
component:
  implementation: "src/vs/base/browser/ui/radio/radio.ts"
  api:
    - "IRadioOptions.items"
    - "IRadioOptions.ariaLabel"
    - "IRadioOptions.allowNoSelection"
    - "IRadioOptions.arrowKeyBehavior"
    - "Radio.onDidSelect"
---

# Radio

## Overview

A mutually exclusive option group, including segmented presentations.

## Usage

- Use for one choice among related options, not independent boolean settings.
- Choose arrow-key selection behavior based on whether selection has an immediate side effect.
- Use `allowNoSelection` only when an initially unchecked group is meaningful; otherwise provide a selected option.
- Keep `segmented` items to short single-line labels; describe the selected item below the group when needed.
- Add the `multi-line` class to a segmented group when each option needs an icon and a short description. The group becomes a filled track with dividers, and the selection a raised segment with a neutral border and bold label, so it reads by shape and weight without relying on color. Don't add an indicator bar beneath the selection; it reads as a progress bar. Keyboard focus is the same 1px blue ring as other controls, drawn 1px outside any segment, selected or not, so a focused selection is clearly different from a resting one and no segment changes size.

## Accessibility

- Provide an accessible name for the group and understandable names for its items.
- The default arrow-key behavior selects; focus-only navigation leaves selection to Enter or Space.

## Preview

Standard and segmented groups, including a disabled option.
