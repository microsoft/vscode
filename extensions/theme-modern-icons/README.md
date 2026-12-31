# VS Code Modern Icons

This built-in extension provides two file icon themes:

- **VS Code Modern Icons** (`fileicons/vscode-modern-icons-icon-theme.json`) is a monochrome icon set. Image icons are rendered as masks filled with the current VS Code foreground color, so only the shape of each icon matters.
- **VS Code Modern Color Icons** (`fileicons/vscode-modern-color-icons-icon-theme.json`) uses the same glyphs with a single brand or file-type tint, while neutral icons and ignore slashes follow the foreground color. CSS, JavaScript and TypeScript retain their logo colors.

Both themes contain the same 162 icon definitions and file, language and folder associations. Switching themes changes the color treatment, not the available file types or underlying glyphs. CSS, JavaScript and TypeScript use transparent lettering in the monochrome theme so their logos remain legible as foreground masks.

## Design source

The A group comes from [Ticket 1862 - VSCode 3rd Party Seti](https://www.figma.com/design/CnjK8irotB7IEUIgXdbS6M/Ticket-1862---VSCode-3rd-Party-Seti?node-id=4584-939):

- `apple` (`4584:939`)
- `argdown` (`4584:941`)
- `asm` (`4584:943`)
- `audio` (`4584:945`)

The brand palette and additional icon designs come from the Color frame of [Visual Studio Code Icons](https://www.figma.com/design/Jb1prHdrZ6qseav6ytcU0J4C/Visual-Studio-Code-Icons?node-id=12436-379). Existing monochrome artwork is the geometry baseline for both themes. Additional multicolor designs are simplified to silhouettes, cutouts or outlined facets that remain distinguishable in monochrome.

## Asset format

- Use standalone SVG files with a `16 16` view box and a transparent background.
- Use `currentColor` for monochrome fill and stroke colors. This theme renders image icons as masks so they inherit the surrounding VS Code foreground color.
- Do not include scripts, external resources, embedded fonts, CSS variables, or raster images inside SVG files.
- Optimize paths and align strokes to the 16-pixel canvas.
- Because icons are rendered as masks, only their shape is used. Colors, including light and high-contrast variants, are ignored.
- Name files in lowercase kebab case and place them in `fileicons/images`.

Color icons follow the same rules, with these differences:

- Use literal colors instead of `currentColor`. The color theme does not set `usesCurrentColor`, so icons are rendered as images and `currentColor` does not resolve to the VS Code foreground color.
- Color tints are shared across light, dark and high contrast themes and maintain at least 3:1 contrast against standard light and dark workbench backgrounds. JavaScript uses a yellow tile with dark lettering, and TypeScript uses a `#3179c6` tile with white lettering. `tsconfig.json` uses blue JSON braces. Neutral icons and dark ignore slashes follow the surrounding text color through a separate foreground mask.
- Use a varied file-type palette rather than defaulting to blue: purple audio, teal images, green CSV, red PDF, rose YAML, and warm SVG, XML and configuration marks. Related WebAssembly marks use distinct violet tones, and Markdown-related marks share purple. Retain recognizable brand hues, including blue TypeScript and PowerShell and purple Kotlin. Shape and filename remain the primary identifiers; color is supplementary.
- Embedded CSV and SVG labels also use foreground masks so their lettering follows the surrounding text color.
- Keep ordinary glyphs near a 14px footprint inside the 16px canvas. JavaScript and TypeScript use centered 14px rounded tiles with a 1px inset on all sides. Align text wordmarks to a shared cap height and baseline, allowing their natural widths to vary. Preserve recognizable brand hues while keeping chromatic tints legible on dark surfaces.
- Reuse the monochrome glyph geometry rather than maintaining a differently drawn color variant. Update both assets together. CSS, JavaScript and TypeScript retain filled color backgrounds and lettering, with cutout counterparts in monochrome.
- Place files in `fileicons/images-color`, reusing the monochrome file name when an icon exists in both sets.
- Preserve the exported view box for artwork with a non-square source canvas.
- Place foreground masks in `fileicons/images-color-masks` and reference them with `iconMaskPath` alongside `iconPath`. Only the mask's alpha channel is used. Keep colored details out of the mask, including details that overlap neutral shapes.
- Make white details on adaptive neutral shapes transparent cutouts, so the details remain visible when the foreground becomes light. Preserve whites on colored areas.
- Retain the neutral artwork in the base SVG as a fallback for clients that do not support foreground masks.

For example:

```json
"_cake": {
	"iconPath": "./images-color/cake.svg",
	"iconMaskPath": "./images-color-masks/cake.svg"
}
```

`iconMaskPath` can also be used alone for a fully foreground-colored icon. The theme-level `usesCurrentColor` option retains its existing behavior: it masks the complete `iconPath` instead of layering the separate mask.

`IconLabel` provides the foreground-layer element automatically. Standalone file-icon hosts can opt in by adding `monaco-file-icon-wrapper` and a decorative `monaco-file-icon` child, sizing the child and its mask together. Hosts without that child retain the base SVG fallback.

## Color icon artwork

- The CSS icon is based on the [CSS-Next small logo](https://github.com/CSS-Next/logo.css/blob/main/css.small.svg), released under CC0 1.0. Its purple background is adjusted to `#8458b4` for contrast in dark themes.
- The JavaScript icon uses the community [logo.js mark](https://github.com/voodootikigod/logo.js), released under the MIT License, with a rounded tile. The SVG retains the original copyright and license notice.
- The Less wordmark is too wide to remain legible at the 16-pixel file-icon size, so the existing brace design is retained and recolored with a brighter navy based on the [Less logo](https://github.com/less/logo/blob/master/less_logo.svg) (`#4e6f98`) for visibility on dark surfaces.

## Theme mappings

Add each asset to `iconDefinitions` in both theme files, keeping definition IDs and associations identical, then reference it using one or more of:

- `fileExtensions`
- `fileNames`
- `languageIds`
- `folderNames`
- `folderNamesExpanded`
- `rootFolderNames`
- `rootFolderNamesExpanded`

Mappings are case-insensitive. Extension keys do not include a leading period, and filename keys do not include path segments.

Language associations cover HLSL, ShaderLab, Visual Basic and Raku, along with Astro, MDX, Gleam, Mojo, WGSL and Typst. These use related existing glyphs for shaders, HTML, Markdown, Elixir, Python, Perl, TeX and project files; no new icon artwork or definitions are required.

Both themes leave `showLanguageModeIcons` unset so language icons contributed by extensions remain available for language IDs without a theme mapping.
