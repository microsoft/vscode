<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->

# Color and icon for a group, section or terminal tab

**[#350096](https://github.com/microsoft/vscode/issues/350096): change an item's color and icon without opening its context menu twice.**

## Availability

Everything below applies only while `workbench.appearanceCustomization.enabled` is `true`. The setting is tagged `experimental`, defaults to `false` and is experiment-controlled (`experiment: { mode: 'auto' }`, which also adds the `onExP` tag), so an experiment treatment `config.workbench.appearanceCustomization.enabled` can turn it on for a targeted audience; a value the user sets wins. It is read each time a menu, panel or keyboard shortcut is evaluated, so a change applies to the next one.

While it is `false`, every entry point keeps its previous behavior:

- Session group and section menus show the separate **Change Icon...** and **Change Color...** quick picks of [sessionGroupAppearancePicker.ts](../../contrib/sessions/browser/views/sessionGroupAppearancePicker.ts), double-click opens the existing group editor, and group rows have no F2 rename or Ctrl+N (Cmd+N on macOS) new-session keybinding. Finishing a group rename does not move focus to the group row.
- Terminal tab and terminal editor tab menus, the terminal Change Color... and Change Icon... commands, and terminal accessibility help keep the quick picks and their previous wording.
- The Workspace and Group editors offer the original six colors.

The setting does not change stored values, and rendering does not depend on it: session groups and sections render any stored codicon, emoji, ANSI or hex value, and terminals render the bright ANSI colors, so items customized while it was `true` keep their appearance. The Group editor also shows saved emoji in its icon preview and accessible label. An open Workspace or Group editor updates its swatches when the setting changes. A color the eight swatches offer but the original six do not, such as `terminal.ansiBrightRed`, shows as a custom color in the Workspace and Group editors while the setting is `false`.

## What opens

Right-click the item, or use its keyboard context gesture. By default its existing menu shows one standard submenu item, **Appearance**, in place of the separate Change Color... and Change Icon... commands. With the hidden setting `workbench.appearanceCustomization.layout` set to `separate`, it shows two items instead: **Change Color** and **Change Icon**, in that order. They are ordinary menu rows, with the same height, hover, focus ring and trailing submenu chevron as any other submenu item.

| Layout | Setting value | Menu items |
|---|---|---|
| Combined (default) | `combined` | **Appearance** |
| Separate | `separate` | **Change Color**, **Change Icon** |

The layout setting is tagged `experimental` and `advanced`, so the Settings editor shows it only for `@tag:advanced` or a search for its ID. It is read each time a menu or panel opens; a change applies to the next menu.

Hovering, clicking or pressing Right Arrow or Enter on an item opens its flyout beside the menu:

- **Appearance:** a **Color** row of the eight theme color swatches, then **Reset Color to Default** and, in sessions, **More Colors**; below it an **Icon** row of eight preset codicons (`github-alt`, `lightbulb`, `bell`, `beaker`, `book`, `symbol-method`, `heart`, `globe`), then **Reset Icon to Default** and **More Icons**. The reset and More buttons are icon buttons (circle-slash and ellipsis) whose hover reads **Reset to Default** or **More**, and they line up in the same columns. More expands one section below a divider: the hex color header and the editor color picker, or the searchable icon grid with (in sessions, where the OS has an emoji picker) the emoji hint. Only one section is expanded at a time; activating the other More switches to it, and activating the same More again collapses it. A click on More Icons also moves focus to its search, so typing or the OS emoji picker goes there at once. As the flyout grows or shrinks it stays where it opened, moving only as far as it must to stay within the window, so the pointer stays over it.
- **Change Color** (`separate`): one row of eight theme color swatches, then (in sessions) the hex color header and the editor color picker, then **Reset to Default**.
- **Change Icon** (`separate`): the searchable icon grid, then (in sessions, where the OS has an emoji picker) the emoji hint, then **Reset to Default**.

There is no Customize submenu, Back navigation or third popup. The flyouts are the shared panels of [appearanceCustomizationWidget.ts](appearanceCustomizationWidget.ts); one implementation serves sessions and terminals, with capabilities (custom color, emoji) offered per consumer. Terminals have no custom color, so their Appearance color row has no More Colors.

### Staying open

Color, codicon and emoji choices apply immediately and close nothing, so both properties can be changed in one visit: in **Appearance**, pick a color and then an icon; with `separate`, pick a color, move to **Change Icon** and pick an icon. Dismissal follows where the cursor is:

- Pointer inside the flyout: the flyout and the menu both stay open.
- Pointer back in the menu: the flyout closes after a short grace period (about 300ms) unless the pointer returns; while the pointer travels toward an open flyout it stays open. The menu stays open, and hovering another submenu item opens its flyout.
- Keyboard focus follows the same rule: focus in the flyout keeps both open; Escape, or Left Arrow on the first choice of a row or on Reset to Default, closes the flyout and returns focus to its item. A flyout opened from the keyboard does not close when the pointer leaves it.
- The whole menu closes only on Escape in the first level, a click outside, or choosing a regular action. Enter in the hex input applies the color and returns focus to the hex header; the flyout stays open.

Each **Reset to Default** clears only its own property. In the separate flyouts it and its separator are spaced like the menu's own rows and separators; after keyboard activation, the now-unavailable row keeps its focus highlight until focus moves. Tab and Shift+Tab continue cycling through the remaining available controls. In **Appearance** it is the checked choice of its row while that property is at its default. Other commands keep their groups and order; **Rename...** remains a normal menu entry that starts the existing inline rename.

### Detailed choices

- **Color:** session groups, sections and terminals offer the same eight swatches, the bright ANSI colors `APPEARANCE_PRESET_COLORS`: Red, Yellow, Green, Cyan, Blue, Magenta, Gray and White (`terminal.ansiBrightRed` ... `terminal.ansiBrightMagenta`, then `terminal.ansiBrightBlack` and `terminal.ansiBrightWhite`). The Workspace and Group editors offer the same list. The swatches are one radio group: Left and Right move between them. In sessions, the hex color header follows: it shows the current color as `#rrggbb` on that color, **Mixed**, or **Hex Color** when unset. Its text and icon are black or white, whichever contrasts more with the color, rather than the workbench icon color, so both stay readable on any color. Double-click, Enter, Space or F2 turns it into a text input; Enter or Tab applies a valid six-digit hex value (the `#` is optional) and Escape cancels, leaving the flyout open in both cases; invalid text reverts and announces **Enter a color as # followed by six hexadecimal digits.** The editor color picker follows the header. Terminals offer the swatches and Reset to Default only. Any other stored ANSI color still renders and can be reset: sessions show it in the header and picker, terminals check no swatch, and opening the menu never rewrites it. Color stays available when the icon is an emoji (see [Choosing and storing appearance](#choosing-and-storing-appearance)).
- **Icons:** browse the same registered glyphs as the workbench icon picker, one entry per glyph. An existing alias remains selected by its exact ID, and typing an alias ID finds it without filling the grid with duplicate glyphs. With enough vertical space, only the grid scrolls vertically; search and Reset stay fixed. Sessions also accept one emoji typed or pasted in the search; terminals have codicons only.
- **Emoji (sessions):** the placeholder reads **Search icons or enter an emoji**. Where the desktop app has an OS emoji picker (Windows and macOS), a muted, non-interactive hint above Reset to Default (the search input's `aria-describedby`, not a tab stop) reads **Press {0} to open the emoji picker.** with its shortcut (Windows+. or ⌃⌘Space); elsewhere (Linux, web) there is no hint. No character in the search opens a picker; `:` is ordinary text. One emoji entered through the OS picker, paste, a keyboard or an input method applies as the icon immediately, and screen readers hear **Icon set to {0}**. The search keeps focus and leaves the input method's text and selection untouched, including after a composition ends. This lets the Windows picker insert repeatedly and after closing and reopening. Further picks can accumulate in the search, but each inserted emoji applies individually and the last one wins. The next ordinary typing, paste or deletion replaces the committed search text; the OS picker retains its normal dismissal gestures. An emoji inserted after typed search text, such as `roc🚀`, is judged by the inserted text alone. An emoji composition applies immediately. An input method converting its own script (such as `すし` to `🍣`) applies only when the composition ends, and Escape belongs to it until then. Surrounding whitespace is ignored, and an emoji with a missing or lone presentation selector (U+FE0F), such as `❤`, is accepted and stored in its fully-qualified form when one exists. Digits and other ASCII text are searched, not applied. When the current icon is an emoji, the empty search leads with it as the option **Emoji: {0}**, marked current like the current codicon. The flyout survives an OS picker taking window focus, and stays open with the search focused while the pointer is outside the window, as over the OS picker; when the pointer comes back elsewhere than the flyout, the flyout closes after the usual grace period. This is not an emoji catalog: there is no emoji browsing or name search. Terminals use the **Search icons** placeholder with no hint, and show **No results** for a typed emoji.

### Keyboard

Color and icon choices use 32px square hit targets with 2px between presets and 4px flyout edge padding. Each glyph or swatch is centered in the whole square, leaving at least 2px between it and the selection marker. The current choice has a rounded 8px by 3px marker flush with the target's bottom edge, using `inputOption.activeBorder`, including in high-contrast themes. Keyboard focus uses a separate `focusBorder` outline immediately outside the whole target; moving focus never moves the current-choice marker until a choice is applied. The expanded icon grid uses the same marker and target size, with 2px row gaps and at least 2px between columns, and its column navigation accounts for the gaps.

Up and Down move between menu items. Right Arrow, Enter or Space on a submenu item opens its flyout.

- **Appearance:** focus starts on the checked choice of the Color row, which is **Reset Color to Default** while the color is at its default (the Icon row when a Change Icon command opened the panel). Left and Right move within a row; Up and Down move between the rows and keep the column. Down from the Icon row reaches the expanded section's hex header or search, and Up from the search returns to the Icon row. Enter or Space applies the focused choice. **More Colors** and **More Icons** are disclosure buttons: Enter or Space toggles the section and focus stays on the button. Escape, or Left Arrow on the first choice of a row, closes the flyout and returns to **Appearance**.
- **Change Color** and **Change Icon** (`separate`): focus starts on the current swatch (or the first) or on the search. In the color flyout, Left and Right move between swatches, Up and Down move between the swatches, hex header and Reset, and Enter or Space applies the focused swatch. Escape (or Left Arrow on the first swatch or Reset to Default) closes the flyout and returns to its item.

Escape in the hex input only cancels the edit. Escape on the menu closes it and keeps the edits. In the flyouts, the user's **Open Accessibility Help** keybinding (Alt+F1 by default; Shift+Alt+F1 on Linux) opens help and the **Open Accessible View** keybinding (Alt+F2; Shift+Alt+F2 on Linux) reads the current choices, both respecting accessibility verbosity; the help describes the active layout, both in a menu and when a command or native menu opens the panel on its own.

With a custom group row focused in either the Agents window or the editor-window Sessions view, F2 starts **Rename...**. In the Agents window, Ctrl+N (Cmd+N on macOS) starts **New Session** in that group when Chat is enabled. The group menu shows the active shortcuts as trailing labels, including user remaps. Enter commits a group rename and Escape cancels it, returning focus to the group row; clicking elsewhere commits and leaves focus there.

Terminal tab rename is unchanged: with one tab selected, F2 on the focused tab (Enter on macOS) starts inline rename; the generic Rename command has no default keybinding. Inside the flyouts, keyboard focus shows the focus border ring on swatches, icon choices, search, the hex header and the hex input.

### Placement

Prefer a flyout beside the menu, aligned to the invoking row. If neither side has room, open it below or above the row. When its full height will not fit, let the flyout scroll in the larger space so Reset remains reachable. In very small windows, where neither space can show half the panel, use the available window rather than an unusably short strip.

When the window is narrower than a preset row, the panel scrolls horizontally rather than shrinking or overlapping the choices. When its content is taller than the viewport, the panel scrolls vertically rather than clipping the color picker or footer. Keyboard focus reveals off-screen choices, including Reset and More.

The table shows the default layout. With `separate`, **Change Color** and **Change Icon**, in that order, take the place of **Appearance**.

| Context | Menu |
|---|---|
| Custom group header | `4_manage`: Appearance, separator, Rename... (or **Edit Group...** where the window has the Workspace editor), Delete Group (last). New Session, Mark All as Read/Done, Create Subgroup and `Menus.SessionGroupContext` contributions stay in their groups. |
| Eligible workspace/folder, worktree, environment or repository section | `4_manage`: Appearance. Move to Group, Remove from Group, Create Group and `Menus.SessionSectionContext` contributions stay. No Rename... or Delete Group. |
| Sessions in the editor window | The same items on the same eligible headers. The Agents-only New Session action is not added. The experimental list keeps its existing enablement. |
| Terminal tab menu and single-tab inline view | `TerminalTabContext`, `3_edit`: Appearance, Rename..., Toggle Size to Content Width. Split, Move, Kill, Join, Unsplit, chat and extension contributions keep their groups. |
| Terminal editor tab menu | `EditorTitleContext`, `2_files`, terminal scheme only: Appearance, Rename..., Move Terminal into Panel, Toggle Size to Content Width. The items replace, in place, the registered Change Color... and Change Icon... items for the clicked tab's terminal, even when another editor is active. Other entries and contributions keep their groups and order. |

In terminal menus the appearance items take the position of the first registered Change Color... or Change Icon... item, and the other one is removed, so one **Appearance** item replaces the pair.

Comparison groups, ordinary session rows, Date and fixed sections, other ineligible headers, ordinary editor tabs and the mobile bottom sheet are unchanged.

### Native and registry-built menus

Native OS menus cannot host HTML. In them, the first level is the native menu with the same items; they read **Appearance...** in the combined layout or **Change Color...** and **Change Icon...** in the separate layout, because choosing one asks for more input. Choosing an item closes the native menu and opens that item's panel on its own at the invocation point: the same content as the custom flyout, with the same keep-open behavior. Escape, a click outside or focus leaving it closes the panel.

Whether context menus are native follows `window.menuStyle`, as decided by `hasNativeContextMenu` in [window.ts](../../../platform/window/common/window.ts). The web never uses them. With `native`, they are used on macOS, or on Windows and Linux only with a native title bar: there, `native` is ignored with the default custom title bar. With `inherit`, they follow a native title bar; `custom` never uses them. The default, in [desktop.contribution.ts](../../electron-browser/desktop.contribution.ts), is `inherit` in Insiders and other non-Stable builds; Stable uses `native` on macOS and `inherit` elsewhere. The Agents window defaults to `custom`. On Windows and Linux a `menuStyle` change needs a full restart.

The editor tab context menu is built from `MenuId.EditorTitleContext` registry items. An editor type can adapt it for its clicked tab with `registerEditorTabContextMenuAdapter` in [editorTabContextMenu.ts](../parts/editor/editorTabContextMenu.ts), which registers an adapter class whose constructor receives only injected services. Each time the menu opens, the tabs control instantiates the class and passes the clicked editor, the flattened registry actions (including contributions), the tab, the anchor and whether the keyboard opened it. It then shows the returned actions and disposes them when the menu hides. Terminal editors use it to substitute the items. Without a terminal instance, the registered Change Color... and Change Icon... commands remain and open the panel on its own.

### Reusing the items

`AppearanceCustomization.createMenuActions(getOptions)` returns the **Appearance** action, or with `separate` the Change Color and Change Icon actions, in that order. Insert them in the consumer's own menu group and dispose them when the menu hides; one close summary is reported then, however many flyouts were opened. `getOptions` is read when a flyout first opens and returns the target label, current appearance (or **Mixed**), the consumer's `palette` of swatches and `otherColors` (labels for stored colors it does not offer), capabilities, `apply(patch)`, `reset()`, `resetProperty(property)` and `onClose(summary)`. `show(options)` opens the Appearance panel on its own, for commands, with its Icon row focused for `initialControl: 'icon'`; with `separate`, it opens the Color panel, or the Icon panel for `initialControl: 'icon'`.

Final dismissal releases the controller's session and its consumer callbacks. Accessibility Help and Accessible View temporarily suspend it instead, so returning restores the same session.

## Multiple selection and terminals

- Terminals offer the eight shared swatches and codicons only; no custom color or emoji.
- For several selected tabs, a differing property shows **Mixed** with no checked choice. A choice changes that property on every selected tab; Reset to Default clears it on every selected tab. Profile and URI icons are kept when only the color changes.
- Opening the context menu on an unselected tab targets only that tab, leaving the selection unchanged. Keyboard context menus likewise target only the focused tab when it is outside the selection.
- Rename... and F2 (Enter on macOS) keep the existing inline rename and automatic-title reset. Right-clicking an inactive terminal editor tab targets that tab.

## Interaction counts

The Windows Code OSS walkthrough counts pointer clicks and non-modifier key presses from the visible row, with no menu open, until the change is applied and verified. For F2 paths the row is already focused. The menu stays open after a choice; dismissing it is optional and costs one additional click or key press. Before, each picker visit was three clicks: open the menu, choose the command, and choose a value. Rename was open the menu, **Rename...**, typing, and Enter. There was no Hex color or Emoji option.

| Task | Before (separate pickers) | After (measured) |
|---|---|---|
| Group: name + quick color + icon, menu Rename | 8 clicks + 15 keys (derived) | 5 clicks + 15 keys (derived) |
| Group: name + quick color + icon, F2 Rename | F2 unavailable | 3 clicks + 16 keys |
| Terminal: name + quick color + icon, menu Rename | 8 clicks + 7 keys (derived) | 5 clicks + 7 keys |
| Terminal: name + quick color + icon, F2 Rename | 6 clicks + 8 keys (derived) | 3 clicks + 8 keys (derived) |
| One quick color, group or terminal | 3 clicks (derived) | 2 clicks each |
| One quick icon, group or terminal | 3 clicks (derived) | 2 clicks each |
| Hex color, group | Not available | 3 clicks + 9 keys |
| Icon by search, group (`arrow`) | 3 clicks + 5 keys (derived) | 2 clicks + 10 keys (derived) |
| Icon by search, terminal (`rocket`) | 3 clicks + 6 keys (derived) | 4 clicks + 6 keys |
| Rename through the menu, group or terminal | 2 clicks + typing + Enter (derived) | 2 clicks + typing + Enter (derived) |
| Rename group with F2 | F2 unavailable | 0 clicks + F2 + typing + Enter (derived) |
| Rename terminal with F2 | 0 clicks + F2 + typing + Enter (derived) | 0 clicks + F2 + typing + Enter (derived) |

The After column was measured with the previous design, whose first-level menu held the swatches and quick icons. In the flyout design, hovering **Appearance**, **Change Color** or **Change Icon** opens its flyout without a click, so a single theme color is still two clicks; a single icon from the grid is two clicks when it is visible without searching. In **Appearance**, a preset color and a preset icon together are three clicks (derived): open the menu, then one click in each row, with no move between flyouts. Derived values use the earlier flow or recorded event segments rather than separately measured journeys. The combined examples replace the names with "Design Review" and "Build"; key counts include Select All, Enter and F2 where used. Terminal F2 is Enter on macOS. Measurements cover an Agents-window group and a terminal panel tab, not the native menu fallback.

Quick choices save one click, or stay equal if the new menu is dismissed with a click. The combined menu paths save three clicks; menu rename stays equal. The terminal search path clicked both the chevron and the search field, adding one click compared with the earlier picker. The group search used hover and keyboard navigation, so its click and key counts are not directly comparable with the pointer baseline. Telemetry counts instrumented interactions, not complete pointer or keyboard journeys.

## Choosing and storing appearance

| Choice | Behavior | Stored value |
|---|---|---|
| Codicon | Choose or filter the [icon grid](../../../base/browser/ui/icons/iconSelectBox.ts). Use **No results** for an empty search. | Registered codicon ID. |
| Emoji (sessions) | Accept one emoji grapheme typed or pasted in the icon search, including flags, modifiers and joined families, and a missing or lone presentation selector. Render it as text; the emoji glyph keeps its own colors. **Change Color** stays available: in sessions a color tints the label text but not the emoji. | Literal emoji, fully qualified when that form exists; the color is stored independently. |
| ANSI | Tint both glyph and label for sessions, only the tab icon for terminals. Resolve theme colors again when the theme changes. | Theme ID, e.g. `terminal.ansiBlue`. A stored ANSI ID that is not a swatch, e.g. `terminal.ansiBlue` saved by an earlier version, stays valid and renders. |
| Custom color (sessions) | Keep the hex header and [editor color picker](../../../editor/contrib/colorPicker/browser/colorPickerWidget.ts) in sync. Accept six hex digits with an optional leading `#`, case-insensitive; no alpha. Typing in the hex header is the keyboard alternative to dragging. | Lowercase `#rrggbb`. Use it directly for the glyph. Apply the existing 4.5:1 rule for the session label; retain the theme foreground in HC or on translucent shells. Do not persist adjusted colors. |

The [groups service](../../contrib/sessions/browser/sessionGroupsService.ts) loads optional `icon` and `color` strings from `sessionsListControl.localGroups`. Keep existing IDs, storage keys and missing values. No write on open or migration; unknown values fall back visually without data loss. The widened meanings are documented in [SESSIONS_LIST.md](../../../sessions/SESSIONS_LIST.md). [Terminal instances](../../contrib/terminal/browser/terminalInstance.ts) retain `TerminalIcon` and `shellLaunchConfig.color`; [terminal icon styles](../../contrib/terminal/browser/terminalIcon.ts) also cover stored bright colors. Preserve profile/URI icons on unrelated edits and honor Reset on restored tabs. No extension API, profile schema or contrast-policy change.

<details>
<summary>Labels, accessibility and command compatibility</summary>

Localize whole strings with placeholders (`{0}`); never concatenate fragments. Use Title Case for menu items and sentence case for state text. A chevron indicates disclosure; it is not part of a translated label or spoken name. Do not put "checked" or "expanded" in an accessible name; expose the state separately.

| Element | Visible / accessible wording | State rules |
|---|---|---|
| Menu items | **Appearance** (**Appearance...** in native menus); with `separate`, **Change Color**, **Change Icon** (**Change Color...**, **Change Icon...** in native menus) | Standard submenu items (`aria-haspopup`, expanded state). The flyouts are named **Appearance**, **Color** and **Icon** for screen readers. |
| Appearance rows | Radio groups **Color** and **Icon**; their last radios **Reset Color to Default** and **Reset Icon to Default** (hover **Reset to Default**); preset icons named by their codicon IDs; buttons **More Colors** and **More Icons** (hover **More**), which name the sections they control | Only one radio of each row is a tab stop. Reset is checked while its property is at its default. More exposes `aria-expanded` and `aria-controls`; the divider is decorative. |
| Colors | A **Theme Colors** radio group of the eight shared colors: Red, Yellow, Green, Cyan, Blue, Magenta, Gray, White. The normal ANSI colors are only named, e.g. **Dark Red**, **Black** or **Light Gray** in Accessible View. Sessions add the hex header (button **Hex color {0}**, **Hex color, mixed** or **Hex color, not set**, described by **Press Enter or F2 to edit.**; visible text the hex value, **Mixed** or **Hex Color**), its **Hex color** input and the color picker. | No checked swatch at defaults, when mixed or for a color that is not a swatch. Such a color, for example one picked from an earlier palette, still shows on the item; sessions show it as the hex color, its value in the current theme, and the Workspace editor as its custom color. Invalid hex text announces **Enter a color as # followed by six hexadecimal digits.** |
| Icons | **Icon name: {0}**, **Search icons** (the search's accessible name; placeholders **Search icons**, **Search icons or enter an emoji**), **No results**; where an OS emoji picker exists, the hint **Press {0} to open the emoji picker.** is the search's description; in sessions, a typed or current emoji is the option **Emoji: {0}**, and applying an emoji from the search announces **Icon set to {0}**. | Codicon identifiers are not translated. The emoji option is a grid option like a codicon, counted in its set size and position; Enter during an input method's conversion does not apply. Applying an emoji leaves focus in the search, so the announcement is the only sign of the change. |
| Mixed values | **The selected items use different colors.** / **icons.** | Exposed as flyout descriptions, not hue alone or a hover. |
| Reset | **Reset to Default** in each flyout | Clears only that property; disabled at its default. Never changes the name or the other property. |

The rounded marker at the target's bottom edge (see [Keyboard](#keyboard)) marks the stored color or icon. Moving the pointer or keyboard focus does not change it. In high contrast, hover uses a dashed outline and keyboard focus a solid outline immediately outside the target. The **Reset to Default** rows paint focus like other menu rows: the menu hover fill, plus the menu selection border only where the theme defines one, as in high contrast. Announce mixed states once, not on every movement. Anchor and restore focus in the invoking window, including auxiliary windows. Terminal accessibility help describes the menu items, flyouts, per-property reset and Rename....

### Command ID alias map

The terminal prefix below is `workbench.action.terminal.`. Terminal palette entries, arguments and default keybindings are unchanged.

| ID(s) | Behavior |
|---|---|
| `changeColor`, `changeIcon` | While the setting is `false`, open the previous quick picks. Otherwise open the Appearance panel on its own (with `separate`, the Color or Icon panel) for the specified resource or active terminal. Used by the palette and automation; in the terminal editor tab menu their positions are replaced by the appearance items. |
| `changeColorActiveTab`, `changeIconActiveTab` | `f1: false`. While the setting is `false`, unchanged. Otherwise, in tab menus their positions are replaced by the appearance items; invoked directly, they open the panel on its own for the selected tabs. |
| `rename`, `renameActiveTab`, `renameWithArg` | Unchanged: quick-input rename, inline tab rename (F2, or Enter on macOS) and the argument-taking command. |
| `sessions.renameFocusedGroup` | Keybinding-only, while the setting is `true`: F2 in either Sessions view renames the focused custom group. The group header's **Rename...** item is the same list-built action as before. |
| `sessionsView.newSessionInFocusedGroup` | Keybinding-only, while the setting is `true`: Ctrl+N (Cmd+N on macOS) in the Agents window, when Chat is enabled and a custom group is focused, starts a new session in that group like the group header's **New Session** (`sessionsView.newSessionInGroup`). |

The group menu shows these two shortcuts beside **New Session** and **Rename...** only while the setting is `true`; the group actions themselves have no keybindings, so nothing about them changes while it is `false`.

No Customize command or Customize-specific keybinding is added. The items are list-built actions with IDs `appearanceCustomization.appearance`, `appearanceCustomization.color` and `appearanceCustomization.icon`, not registered commands.

</details>

<details>
<summary>Implementation and success measures</summary>

### Shared component

`appearanceCustomization` lives in **workbench/browser**: it composes editor UI and platform services for two consumers. `vs/sessions` may import workbench, never the reverse. Consumers pass the shared palette from `workbench/common/appearanceCustomization/appearanceValue.ts`; the component imports neither consumer. The items are `MenuContentAction`s whose flyouts are hosted by the HTML context menu, so focus and pointer activity in a flyout stay inside the menu's dismissal boundary.

### Measuring the change

The consumer's `onClose` receives one summary per menu interaction, however many flyouts opened. On it, emit `appearanceCustomizationDismissed` once for every reported close, whether or not anything changed, and additionally emit `appearanceCustomizationApplied` once if final values differ from entry. Dismissed is therefore the close event, not a cancellation event, and its `hadChanges` matches whether Applied was also sent. Reverting to the original values is not a net change.

Because the items appear in every eligible context menu, opening the menu is not intent to customize. Context-menu sessions, including panels opened from native menus, are reported only when a flyout or panel was used (at least one instrumented interaction or a net change). Standalone terminal commands are always reported, even when attributed to a context-menu entry point; the terminal editor tab menu reports as a context menu, and its registered Change Color... and Change Icon... commands only remain when the tab has no terminal instance. The denominator is therefore **used menus and standalone command invocations**, not all menus opened or eligible targets.

| Event | String properties (closed sets) | Measurements (`isMeasurement: true`) |
|---|---|---|
| Both | `surface`: `agentsGroup`, `agentsSection`, `editorGroup`, `editorSection`, `terminalPanel`, `terminalEditor`; `entryPoint`: `pointerContext`, `keyboardContext`, `command`; `layout`: `combined`, `separate` (the `workbench.appearanceCustomization.layout` value when the menu or panel opened) | `durationMs`: elapsed from open to close |
| Applied only | `changedParts`: `icon`, `color`, `icon+color` (the schema's `name` values are not emitted: names change through rename, which is not counted); `iconKind`: `default`, `codicon`, `emoji`, `other`, `mixed`; `colorKind`: `default`, `ansi`, `hex`, `other`, `mixed` | `interactionCount`; `usedIconFilter`, `usedCustomColor`, `isNewGroup`: booleans |
| Dismissed only | No additional strings | `hadChanges`: boolean, same net-change test as Applied |

`interactionCount` starts at 1 for a `pointerContext` or `keyboardContext` entry point and 0 for `command`, then adds instrumented choice, reset, color-picker and confirmation interactions. It does not count every focus or search click or typed key. The removed Customize activation is no longer counted; choosing Appearance, Change Icon or Change Color in a native menu is not observed and not counted. Use `publicLog2`, existing consent, `SystemMetaData` / `FeatureInsight`, per-field comments and owner `chryw`. Never send names, filters, emoji, color values, target IDs or command arguments. `isNewGroup` is currently always false. The terminal editor tab menu reports `keyboardContext` when opened by keyboard. When the editor-title Change Color... or Change Icon... commands open a panel, they report the last keyboard or pointer activation observed while the menu was open; native menus and menus opened before the lightweight modality contribution starts at the `Eventually` phase fall back to `pointerContext`. The customization service remains delayed.
**Week 1:** per surface, entry point and layout, count used closes (all Dismissed events) and telemetry sessions with a used close; applied rate = Dismissed events with `hadChanges` / all Dismissed events, computed from one event so the numerator is a subset of the denominator; median `interactionCount` per Applied event; median `durationMs` per close. **Week 2:** compare the next complete week with week 1 for the same shipping builds/channel. These are usage counts, not a population-wide adoption rate: the events do not count every opened menu, eligible targets, all product sessions, or created sessions/tabs. Compare context-menu and command entry points separately, noting that an editor-title command can carry a context-menu entry point without the use filter. Compare `combined` and `separate` closes only within the same surface and entry point: `separate` is opt-in, so its users are self-selected rather than randomly assigned. A dismissed event means a close, not cancellation or reverting live edits.

The following queries are illustrative and have not been run against real data. Set `start` to the UTC start of observation and replace `shippingBuilds` with the deployed commit hashes for the desired channel; `version` and `build` retain build-level comparisons without assuming a channel property. Use two complete weeks after deployment; partial periods and transmission loss can bias the applied rate.

```kusto
let start = startofday(ago(14d));
let shippingBuilds = dynamic(["<shipping-commit-hash>"]);
database("VSCode").RawEventsVSCode
| where ServerUploadTimestamp >= start and ServerUploadTimestamp < start + 14d
| where EventName in ("monacoworkbench/appearancecustomizationapplied", "monacoworkbench/appearancecustomizationdismissed")
| extend build = tostring(Properties["commithash"]), version = tostring(Properties["version"])
| where build in (shippingBuilds)
// Every reported close emits Dismissed; Applied is an extra event for net-changed closes.
| extend isClose = EventName == "monacoworkbench/appearancecustomizationdismissed",
    isApplied = EventName == "monacoworkbench/appearancecustomizationapplied",
    surface = tostring(Properties["surface"]),
    week = iff(ServerUploadTimestamp < start + 7d, "week1", "week2")
| extend changedClose = isClose and todouble(Measures["hadchanges"]) == 1
| summarize usedCloses = countif(isClose),
    usedSessions = dcountif(SessionId, isClose),
    changedCloses = countif(changedClose),
    medianInteractionCount = percentile(iff(isApplied, todouble(Measures["interactioncount"]), real(null)), 50),
    medianDurationMs = percentile(iff(isClose, todouble(Measures["durationms"]), real(null)), 50)
    by surface, entryPoint = tostring(Properties["entrypoint"]), layout = tostring(Properties["layout"]), week, version, build
| extend appliedRate = iff(usedCloses > 0, todouble(changedCloses) / usedCloses, real(null))
| order by surface asc, layout asc, week asc
```

Compare the final icon/color mix among applied closes in both weeks. Keep every emitted category, including `emoji`, `hex` and `mixed` for multi-selection. This describes changed closes, not the distribution of all existing appearances.

```kusto
let start = startofday(ago(14d));
let shippingBuilds = dynamic(["<shipping-commit-hash>"]);
let mixes = materialize(
    database("VSCode").RawEventsVSCode
    | where ServerUploadTimestamp >= start and ServerUploadTimestamp < start + 14d
    | where EventName == "monacoworkbench/appearancecustomizationapplied"
    | extend build = tostring(Properties["commithash"]), version = tostring(Properties["version"])
    | where build in (shippingBuilds)
    | summarize appliedCloses = count()
        by surface = tostring(Properties["surface"]),
        layout = tostring(Properties["layout"]),
        week = iff(ServerUploadTimestamp < start + 7d, "week1", "week2"),
        version, build,
        iconKind = tostring(Properties["iconkind"]), colorKind = tostring(Properties["colorkind"])
);
mixes
| join kind=inner (mixes | summarize totalApplied = sum(appliedCloses) by surface, layout, week, version, build)
    on surface, layout, week, version, build
| project surface, layout, week, version, build, iconKind, colorKind, appliedCloses,
    appliedShare = todouble(appliedCloses) / totalApplied
| order by surface asc, layout asc, week asc, appliedCloses desc
```

</details>
