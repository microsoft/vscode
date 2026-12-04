# Markdown Math

**Notice:** This extension is bundled with Visual Studio Code. It can be disabled but not uninstalled.

Adds math rendering using [KaTeX](https://katex.org) to VS Code's built-in markdown preview and markdown cells in notebooks.

The rich Markdown editor also honors `markdown.math.enabled` and `markdown.math.macros`. Changes apply to open editors without modifying the Markdown source. When math is disabled, delimiters and their contents are parsed as ordinary Markdown.

Notebook `text/latex` outputs can mix prose with `$…$` inline math or `$$…$$` display math. A standalone `\left … \right` pair, such as a bracketed matrix from `IPython.display.Latex`, also renders without dollar signs.
