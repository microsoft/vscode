# Language Features for CSS, SCSS, and LESS files

**Notice:** This extension is bundled with Visual Studio Code. It can be disabled but not uninstalled.

## Features

See [CSS, SCSS and Less in VS Code](https://code.visualstudio.com/docs/languages/css) to learn about the features of this extension.

CSS custom data files can set `"useDefaultDataProvider": false` alongside `"version": 1.1` to replace the built-in CSS data. For example, an extension that targets a platform with its own stylesheet vocabulary can contribute a replacement through `contributes.css.customData`. VS Code continues to load other custom data files. The built-in data returns when no loaded custom data file requests a replacement.

Please read the [CONTRIBUTING.md](https://github.com/microsoft/vscode/blob/master/extensions/css-language-features/CONTRIBUTING.md) file to learn how to contribute to this extension.
