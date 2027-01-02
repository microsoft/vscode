# Markdown Math

**Notice:** This extension is bundled with Visual Studio Code. It can be disabled but not uninstalled.

Adds math rendering using [KaTeX](https://katex.org) to VS Code's built-in markdown preview and markdown cells in notebooks.

Both render `$…$` inline math and `$$…$$` display math in the text of HTML blocks. For example, `<div>$a &lt; b$</div>` renders the inequality `a < b`. Math stays literal in HTML attributes, comments, SVG, MathML, `code`, `pre` and text-only elements such as `title`. Image descriptions preserve the formula text in the `alt` attribute.

As in a browser, the obsolete `<plaintext>` element makes the rest of the document or cell literal, even after `</plaintext>`. Untrusted notebooks remove this element and its contents.

In both trusted and untrusted workspaces, notebook cells expose equations to screen readers through MathML.

Notebook `text/latex` outputs can mix prose with `$…$` inline math or `$$…$$` display math. A standalone `\left … \right` pair, such as a bracketed matrix from `IPython.display.Latex`, also renders without dollar signs.
