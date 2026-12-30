---
title: "Language model select box"
kind: "component"
isDraft: true
aliases:
  - "language-model-picker"
  - "model-picker"
component:
  implementation: "src/vs/workbench/contrib/chat/browser/languageModels/languageModelSelectBox.ts"
  relatedSources:
    - "src/vs/workbench/contrib/chat/browser/languageModels/languageModelPicker.ts"
  api:
    - "ILanguageModelSelectBoxOptions.models"
    - "ILanguageModelSelectBoxOptions.selectedModel"
    - "ILanguageModelSelectBoxOptions.modelConfiguration"
    - "ILanguageModelSelectBoxOptions.ariaLabel"
    - "ILanguageModelSelectBoxOptions.contextViewLayer"
    - "LanguageModelSelectBox.onDidSelectModel"
---

# LanguageModelSelectBox

## Overview

A form field for choosing a language model together with its settings, such as effort and context size. It shows the chosen model and those settings, and opens the same list of models that the chat input does.

## Choose the right entry point

| Surface | Use |
| --- | --- |
| A form, editor or dialog with a field for a model | `LanguageModelSelectBox` |
| A control of your own that should open the list of models | [`LanguageModelPicker.show()`](languageModelPicker.ts) |
| A chat input | [`ModelPickerActionItem`](../widget/input/modelPicker/modelPickerActionItem.ts), which adds what only a chat has, such as pinned models and comparison |

Don't build another list of models from a `SelectBox`, a Quick Pick or a menu, and don't put effort or context in fields of their own beside the model. They belong to the model: which values there are, and which is the default, changes with it.

`LanguageModelPicker.showChat()` is for the chat input only. When another surface needs something from it, move that to the shared input rather than passing chat options from a form.

## Add to the picker

Code in this folder doesn't know what uses it, and doesn't import from the chat input's folder. A host adds what only it has through [`ILanguageModelPickerInput`](languageModelPicker.ts):

| To | Use |
| --- | --- |
| Say something before a choice is made | `listNotice` and `detailsNotice` |
| Mark some of the models, or explain which are listed | `getModelBadges`, `listsEveryModel` and `renderFooter` |
| List models that have their own rows and details page | `hostTab`, an [`ILanguageModelPickerTab`](languageModelPickerTab.ts) |
| Let the user choose something other than one model | `mode`, an [`ILanguageModelPickerMode`](languageModelPickerMode.ts) |

The chat input uses all of them: for its prompt cache, its agent's models, on-device models and comparison. Look at its [folder](../widget/input/modelPicker/) for examples.

## Usage

- The host owns the selection. Handle `onDidSelectModel` by updating `selectedModel`; until then the field keeps showing the earlier model.
- The event's `source` is `automatic` when the picker replaced a model the account can no longer use. A host that writes a file, or otherwise saves on selection, should act only on `user`.
- Without `modelConfiguration`, changing effort or context changes the user's own settings for that model everywhere. A surface that stores its own values, such as an editor for a file, must pass its own.
- When leaving a setting out means something other than the model's own default, offer that as a choice of its own. A route without an effort leaves it to the router, so the Model Routers form adds "Default"; showing the model's default level instead would say something untrue, and choosing that level would save nothing. The same goes for a route with models to fall back to, which can each have another default.
- Keep the field while models or settings change, and update the observables instead. Creating it again closes a list that is open and loses the focus.
- When a stored value names a model that isn't listed, offer that name as a model too, so that it stays visible and can be configured and chosen again. The [Model Routers form](../chatManagement/modelRouterForm.ts) does this for families such as `opus`.
- The list opens below the field when there is room for it, and above otherwise. Pass `contextViewLayer` when the host is shown above other context views.

## Accessibility

- Enter, Space and the arrow keys open the list, and closing it returns focus to the field. Escape on the closed field is left to the surface.
- Pass an `ariaLabel` that says what the model is for, such as "Route 1 model". The field adds the model and its settings.
- Effort and context are on the model's details page, which Right Arrow opens from the list. Say so in the surface's accessibility help, as there is no field for them to find.

## Check a change

The list is shared, so a change to it reaches every chat input: the chat view and editor, quick chat, inline chat, and the new-session, session and automation inputs of the Agents window. Render the `chat/languageModelSelectBox`, `chat/modelRouters` and model picker fixtures, and compare them with those of the base branch.
