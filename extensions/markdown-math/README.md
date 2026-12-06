# Markdown Math

**Notice:** This extension is bundled with Visual Studio Code. It can be disabled but not uninstalled.

Adds math rendering using [KaTeX](https://katex.org) to VS Code's built-in markdown preview and markdown cells in notebooks.

In the Markdown source editor, typing `<` does not add a matching `>` inside a completed single-line math span (such as `$x + y$` or `$$x + y$$`) or a display equation whose opening `$$` starts a line. For a single-dollar expression in a paragraph, the closing `$` must already be present for the editor to recognize the math.

Notebook `text/latex` outputs can mix prose with `$…$` inline math or `$$…$$` display math. A standalone `\left … \right` pair, such as a bracketed matrix from `IPython.display.Latex`, also renders without dollar signs.
