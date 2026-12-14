---
title: "Button"
kind: "component"
isDraft: true
aliases:
  - "split-button"
  - "dropdown-button"
  - "icon-button"
  - "split-icon-button"
  - "toolbar-dropdown"
component:
  implementation: "src/vs/base/browser/ui/button/button.ts"
  relatedSources:
    - "src/vs/base/browser/ui/dropdown/dropdown.ts"
  api:
    - "IButton.label"
    - "IButtonOptions.secondary"
    - "IButtonOptions.disabled"
    - "IButtonOptions.ariaLabel"
    - "IButton.onDidClick"
  fixtures:
    - "baseUI/Buttons"
---

# Button

Authored usage and accessibility guidance for the Button family. API declarations come from the implementation, and live examples come from its existing fixtures.

## Overview

Runs actions through labeled, icon-only, descriptive, or split buttons.

## Usage

- Use a clear verb for the action. Prefer a link when the purpose is navigation.
- Keep one primary action prominent; use secondary buttons for supporting choices.
- Register the button and its event subscriptions with the owning disposable store. Subscribe through `onDidClick` rather than adding a second DOM click path.
- Use ButtonWithDropdown for a primary action with a separate alternatives menu. Use [Button bar](button-bar.design.md) to group related actions with directional keyboard navigation.
- Use `disabled` for the initial construction state and change `enabled` on an existing button.
- For working source examples, see the [Button fixtures](../../../../workbench/test/browser/componentFixtures/baseUI.fixture.ts).

### Width and alignment

In inline forms, size a standalone action to its label and standard padding. Align it with the leading edge of the fields so it stays easy to find as the form widens. The fields can fill the available space without the button doing the same.

Let the containing layout set the width without changing shared Button defaults. Use full width only when the surface intentionally calls for an edge-to-edge action. Check narrow panes with long localized labels.

## Accessibility

- Enter and Space activate an enabled button.
- Provide an accessible name for icon-only buttons. Disabled buttons must not run their action.

## Preview

Primary, secondary, icon, description, and disabled-button examples.
