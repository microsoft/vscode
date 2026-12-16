# Steps to publish a new version of monaco-editor-core

## Generate monaco.d.ts

* The `monaco.d.ts` is now automatically generated when running `gulp watch`

## Bump version

* increase version in `build/monaco/package.json`

## Generate npm contents for monaco-editor-core

* Be sure to have all changes committed **and pushed to the remote**
* (the generated files contain the HEAD sha and that should be available on the remote)
* run gulp editor-distro
* To include translations, check out `vscode-loc` as a sibling of the `vscode` repository. The build warns if a locale's translation file is missing and falls back to English for that locale.

## Publish

* `cd out-monaco-editor-core`
* `npm publish`
