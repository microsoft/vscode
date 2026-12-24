# Language Features for Markdown files

**Notice:** This extension is bundled with Visual Studio Code. It can be disabled but not uninstalled.

## Features

See [Markdown in Visual Studio Code](https://code.visualstudio.com/docs/languages/markdown) to learn about the features of this extension.

### Markdown Editor safety fallbacks

The Markdown Editor requires the browser's `EditContext` API. Its custom editor
contribution declares `"when": "isEditContextSupported"`, so browsers without
this API do not offer the Markdown Editor, and Markdown Editor default
associations fall back to the Text Editor.

The contribution also declares `"maxFileSize": 65536`: automatic Markdown
Editor opens use the Text Editor for files larger than 64 KiB. Files on disk are
checked using their file size; loaded documents, including unsaved changes, are
checked using their UTF-8 size. For diffs, either side exceeding the limit
triggers the fallback. A message in the notification center explains the
fallback. Explicitly choosing **Reopen Editor With > Markdown Editor** bypasses
the size limit without changing the default association. Existing open editors
are not switched when their content grows.

Markdown Editor onboarding nudges are not shown in screen-reader mode. Enabling
screen-reader mode also dismisses a nudge already on screen. Explicit editor
choices remain available.

## Testing

Run `pnpm run test-editor-title` from this directory to verify that the source and preview title actions keep a consistent order alongside Git's Open Changes action.
