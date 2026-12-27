# Mermaid Markdown Features

**Notice:** This extension is bundled with Visual Studio Code. It can be disabled but not uninstalled.

Adds [Mermaid.js](https://mermaid.js.org) diagram rendering to built-in chat, Markdown previews, and notebooks.

## Building the webviews

Run `pnpm run build-webview` from this directory to build the webview bundles.
All webviews (chat, the diagram editor, the Markdown preview, the notebook renderer, and the Markdown editor) are built together into `webview-out` as minified ES modules with code splitting, so they share chunks and Mermaid's diagram implementations and add-ons can load on demand.
When copying or packaging the extension, include all emitted files in `webview-out`: the entry modules load sibling chunks using relative URLs.

Run `node --test scripts/renderMermaidBlocks.browser.test.mts` from this directory to check shared diagram rendering, including sequence diagram contrast in every built-in color theme, theme changes in Markdown Preview, and label legibility under system forced colors.
