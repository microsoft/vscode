/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { Color, RGBA } from '../../../../../base/common/color.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { editorRuler, ghostTextForeground } from '../../../../../editor/common/core/editorColorRegistry.js';
import { IExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { editorBackground, editorFindMatch, editorFindMatchForeground, editorFindMatchHighlight, editorFindMatchHighlightBorder, editorFindMatchHighlightForeground, getColorRegistry, listHoverBackground, minimapFindMatch, overviewRulerFindMatchForeground, quickInputBackground, quickInputListFocusBackground, quickInputListFocusForeground, quickInputListFocusHighlightForeground, quickInputListFocusIconForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { PrimitiveColor, primitiveColors } from '../../../../../platform/theme/common/colors/primitiveColors.js';
import { statusPalette } from '../../../../../platform/theme/common/colors/semanticColors.js';
import { ACTIVITY_BAR_BADGE_BACKGROUND, BANNER_BACKGROUND, BANNER_FOREGROUND, BANNER_ICON_FOREGROUND, EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND, PANEL_BACKGROUND, STATUS_BAR_ERROR_ITEM_BACKGROUND, STATUS_BAR_ERROR_ITEM_FOREGROUND, STATUS_BAR_ERROR_ITEM_HOVER_BACKGROUND, STATUS_BAR_ERROR_ITEM_HOVER_FOREGROUND, STATUS_BAR_ITEM_COMPACT_HOVER_BACKGROUND, STATUS_BAR_REMOTE_ITEM_BACKGROUND, STATUS_BAR_REMOTE_ITEM_FOREGROUND, STATUS_BAR_REMOTE_ITEM_HOVER_BACKGROUND, STATUS_BAR_REMOTE_ITEM_HOVER_FOREGROUND, TAB_BORDER, TAB_DIVIDER, TAB_INACTIVE_FOREGROUND } from '../../../../common/theme.js';
import { ColorThemeData } from '../../../../services/themes/common/colorThemeData.js';
import { resolveTabDividerBorderCustomization } from '../../../../services/themes/common/tabDividerColor.js';
import { ansiColorMap, TERMINAL_BACKGROUND_COLOR } from '../../../terminal/common/terminalColorRegistry.js';

suite('Default theme colors', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	async function loadDefaultTheme(name: string, selector: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light', extension = 'theme-defaults'): Promise<ColorThemeData> {
		const theme = ColorThemeData.createUnloadedTheme(selector);
		theme.location = FileAccess.asFileUri(`vs/../../extensions/${extension}/themes/${name}`);
		await theme.ensureLoaded(new class extends mock<IExtensionResourceLoaderService>() {
			override async readExtensionResource(resource: URI): Promise<string> {
				return fs.promises.readFile(resource.fsPath, 'utf8');
			}
		}());
		return theme;
	}

	function poolColor(kind: 'light' | 'dark', selection: PrimitiveColor | { readonly light: PrimitiveColor; readonly dark: PrimitiveColor }): Color {
		return Color.fromHex(primitiveColors[typeof selection === 'string' ? selection : selection[kind]][kind]);
	}

	function getTokenForeground(theme: ColorThemeData, scope: string): string | undefined {
		return theme.tokenColors.findLast(rule => {
			return Array.isArray(rule.scope) ? rule.scope.includes(scope) : rule.scope === scope;
		})?.settings.foreground?.toLowerCase();
	}

	for (const { kind, selector } of [{ kind: 'light', selector: 'vs' }, { kind: 'dark', selector: 'vs-dark' }] as const) {
		test(`2027 ${kind} ANSI colors use the private palette and remain readable`, async () => {
			const theme = await loadDefaultTheme(`2027-${kind}.json`, selector);
			const backgrounds = [PANEL_BACKGROUND, editorBackground].map(surface => theme.getColor(TERMINAL_BACKGROUND_COLOR) ?? theme.getColor(surface)!);
			const colors = Object.keys(ansiColorMap).map(id => {
				const color = theme.getColor(id, false);
				const minimumContrast = kind === 'light' && id === 'terminal.ansiBrightWhite' ? 3 : 4.5;
				assert.ok(color && color.isOpaque(), `${id} must be an explicit, opaque theme color`);
				for (const background of backgrounds) {
					const contrast = color.getContrastRatio(background);
					assert.ok(contrast >= minimumContrast, `${id} has ${contrast.toFixed(2)}:1 contrast on ${background}; expected at least ${minimumContrast}:1`);
				}
				return color.toString();
			});
			const palette = new Set(Object.entries(primitiveColors)
				.filter(([id]) => id.startsWith('base.neutral.') || id.startsWith('decorative.'))
				.map(([, primitive]) => Color.fromHex(primitive[kind]).toString()));
			assert.deepStrictEqual({
				distinct: new Set(colors).size,
				outsidePalette: colors.filter(color => !palette.has(color)),
			}, {
				distinct: colors.length,
				outsidePalette: [],
			});
		});

		test(`2027 ${kind} uses the workbench palette without exposing private customization keys`, async () => {
			const [base, pilot] = await Promise.all([
				loadDefaultTheme(`2026-${kind}.json`, selector),
				loadDefaultTheme(`2027-${kind}.json`, selector),
			]);
			const ids = getColorRegistry().getColors().map(color => color.id);
			const link = 'textLink.foreground';
			pilot.setCustomColors({ [link]: '#123456' });
			assert.deepStrictEqual({
				backgrounds: ['editor.background', 'sideBar.background', 'panel.background', 'input.background'].map(id => pilot.getColor(id)),
				publicPrimitives: ids.filter(id => Object.hasOwn(primitiveColors, id) || Object.hasOwn(statusPalette, id)),
				overridden: pilot.getColor(link),
				focus: pilot.getColor('focusBorder', false),
				linkOriginal: pilot.getColor(link, false, true),
				warning: pilot.getColor('problemsWarningIcon.foreground', false),
				gitAdded: pilot.getColor('gitDecoration.addedResourceForeground', false),
				remote: [STATUS_BAR_REMOTE_ITEM_BACKGROUND, ACTIVITY_BAR_BADGE_BACKGROUND].map(id => pilot.getColor(id, false)),
				editorError: pilot.getColor('editorError.foreground', false),
			}, {
				backgrounds: (['base.neutral.0', { light: 'base.neutral.10', dark: 'base.neutral.20' }, { light: 'base.neutral.10', dark: 'base.neutral.20' }, { light: 'base.neutral.10', dark: 'base.neutral.20' }] as const).map(selection => poolColor(kind, selection)),
				publicPrimitives: [],
				overridden: Color.fromHex('#123456'),
				focus: poolColor(kind, 'accent.primary.750'),
				linkOriginal: poolColor(kind, 'accent.primary.750'),
				warning: poolColor(kind, { light: 'decorative.yellow.550', dark: 'decorative.yellow.800' }),
				gitAdded: poolColor(kind, { light: 'decorative.green.700', dark: 'decorative.green.800' }),
				remote: [0, 1].map(() => poolColor(kind, { light: 'accent.primary.600', dark: 'accent.primary.400' })),
				editorError: poolColor(kind, { light: 'decorative.red.550', dark: 'decorative.red.600' }),
			});
			assert.deepStrictEqual(pilot.getColor('editor.foreground'), base.getColor('editor.foreground'));
		});

		test(`2027 ${kind} overrides only selected syntax foregrounds and user rules still win`, async () => {
			const [base, pilot] = await Promise.all([
				loadDefaultTheme(`2026-${kind}.json`, selector),
				loadDefaultTheme(`2027-${kind}.json`, selector),
			]);
			const expected = {
				'keyword': poolColor(kind, 'decorative.red.800'),
				'entity.name.function': poolColor(kind, { light: 'decorative.purple.650', dark: 'decorative.purple.800' }),
				'string': poolColor(kind, 'decorative.blue.850'),
			};
			const background = pilot.getColor(editorBackground)!;
			for (const [scope, color] of Object.entries(expected)) {
				assert.strictEqual(getTokenForeground(pilot, scope), color.toString());
				assert.ok(color.getContrastRatio(background) >= 4.5, `${scope} must remain readable on the editor background`);
			}
			assert.strictEqual(getTokenForeground(pilot, 'comment'), getTokenForeground(base, 'comment'));
			pilot.setCustomTokenColors({ textMateRules: [{ scope: 'keyword', settings: { foreground: '#123456' } }] });
			assert.strictEqual(getTokenForeground(pilot, 'keyword'), '#123456');
		});

		test(`2027 ${kind} uses the warning role without coupling independent public keys`, async () => {
			const pilot = await loadDefaultTheme(`2027-${kind}.json`, selector);
			const warning = poolColor(kind, statusPalette['status.warning.indicator']).toString();
			pilot.setCustomColors({ 'inputValidation.warningBorder': '#123456' });
			assert.deepStrictEqual(
				['inputValidation.warningBorder', 'problemsWarningIcon.foreground', 'notificationsWarningIcon.foreground'].map(id => pilot.getColor(id)?.toString()),
				['#123456', warning, warning],
			);
		});

		test(`2027 ${kind} workbench accents and status colors remain readable`, async () => {
			const theme = await loadDefaultTheme(`2027-${kind}.json`, selector);
			const textSurface = theme.getColor(editorBackground)!;
			const sidebar = theme.getColor('sideBar.background')!;
			const selected = theme.getColor('list.activeSelectionBackground')!.makeOpaque(sidebar);
			const pairs: (readonly [foreground: string, background: Color, minimum: number])[] = [
				['textLink.foreground', textSurface, 4.5],
				['textLink.activeForeground', textSurface, 4.5],
				['button.foreground', theme.getColor('button.background')!, 4.5],
				['button.foreground', theme.getColor('button.hoverBackground')!, 4.5],
				['focusBorder', theme.getColor('input.background')!, 3],
				['input.border', theme.getColor('input.background')!, 3],
				...(['Error', 'Warning', 'Info'].map(role => [`problems${role}Icon.foreground`, theme.getColor(PANEL_BACKGROUND)!, 3] as const)),
				...(['Error', 'Warning', 'Info'].map(role => [`editor${role}.foreground`, textSurface, 3] as const)),
				['statusBar.debuggingForeground', theme.getColor('statusBar.debuggingBackground')!, 4.5],
				['statusBarItem.remoteForeground', theme.getColor(STATUS_BAR_REMOTE_ITEM_BACKGROUND)!, 4.5],
				['statusBarItem.remoteHoverForeground', theme.getColor(STATUS_BAR_REMOTE_ITEM_HOVER_BACKGROUND)!, 4.5],
				['statusBarItem.prominentForeground', theme.getColor('statusBarItem.prominentBackground')!, 4.5],
				['statusBarItem.prominentHoverForeground', theme.getColor('statusBarItem.prominentHoverBackground')!, 4.5],
				['statusBarItem.focusBorder', theme.getColor('statusBar.background')!, 3],
				...(['added', 'modified', 'deleted', 'renamed'].map(role => [`gitDecoration.${role}ResourceForeground`, selected, 4.5] as const)),
				...(['foreground', 'descriptionForeground', 'sideBar.foreground', 'activityBar.inactiveForeground', 'statusBar.foreground', 'tab.inactiveForeground'].map(id => [id, sidebar, 4.5] as const)),
				...(['editor.foreground', 'editorLineNumber.foreground', 'editor.placeholder.foreground', 'breadcrumb.foreground'].map(id => [id, textSurface, 4.5] as const)),
				['list.activeSelectionForeground', selected, 4.5],
				['list.inactiveSelectionForeground', theme.getColor('list.inactiveSelectionBackground')!.makeOpaque(sidebar), 4.5],
				['tab.activeForeground', theme.getColor('tab.activeBackground')!, 4.5],
				['badge.foreground', theme.getColor('badge.background')!, 4.5],
				['quickInputList.focusForeground', theme.getColor(quickInputListFocusBackground)!, 4.5],
				['menu.selectionForeground', theme.getColor('menu.selectionBackground')!.makeOpaque(theme.getColor('menu.background')!), 4.5],
				['notifications.foreground', theme.getColor('notifications.background')!, 4.5],
				['input.placeholderForeground', theme.getColor('input.background')!, 4.5],
				['checkbox.border', theme.getColor('checkbox.background')!, 3],
				...(['info', 'warning', 'error'].map(role => [`inputValidation.${role}Foreground`, theme.getColor(`inputValidation.${role}Background`)!, 4.5] as const)),
				...(['info', 'warning', 'error'].map(role => [`inputValidation.${role}Border`, theme.getColor(`inputValidation.${role}Background`)!, 3] as const)),
			];
			for (const [id, background, minimum] of pairs) {
				const foreground = theme.getColor(id);
				assert.ok(foreground, `${id} must resolve to a color`);
				const contrast = foreground.getContrastRatio(background);
				assert.ok(contrast >= minimum, `${id} has ${contrast.toFixed(2)}:1 contrast on ${background}; expected at least ${minimum}:1`);
			}
		});

		test(`2027 ${kind} change and check indicators share colors without sharing customization keys`, async () => {
			const theme = await loadDefaultTheme(`2027-${kind}.json`, selector);
			theme.setCustomColors({ 'chat.linesAddedForeground': '#123456' });
			const colors = (ids: string[]) => ids.map(id => theme.getColor(id, false)?.toString());
			assert.deepStrictEqual({
				customizedAddedCount: theme.getColor('chat.linesAddedForeground')?.toString(),
				addedLabel: colors(['gitDecoration.addedResourceForeground']),
				removedLabels: colors(['chat.linesRemovedForeground', 'gitDecoration.deletedResourceForeground']),
				addedMarks: colors(['editorGutter.addedBackground', 'testing.iconPassed', 'charts.green']),
				removedMarks: colors(['editorGutter.deletedBackground', 'testing.iconFailed', 'charts.red']),
				attentionMarks: colors(['agentSessionNeedsInput.foreground', 'testing.iconQueued', 'editorLightBulb.foreground']),
			}, {
				customizedAddedCount: '#123456',
				addedLabel: Array(1).fill(poolColor(kind, { light: 'decorative.green.700', dark: 'decorative.green.800' }).toString()),
				removedLabels: Array(2).fill(poolColor(kind, 'decorative.red.800').toString()),
				addedMarks: Array(3).fill(poolColor(kind, { light: 'decorative.green.550', dark: 'decorative.green.700' }).toString()),
				removedMarks: Array(3).fill(poolColor(kind, { light: 'decorative.red.550', dark: 'decorative.red.600' }).toString()),
				attentionMarks: Array(3).fill(poolColor(kind, { light: 'decorative.yellow.550', dark: 'decorative.yellow.800' }).toString()),
			});
		});

		test(`2027 ${kind} change counts, status icons and diff text remain readable`, async () => {
			const theme = await loadDefaultTheme(`2027-${kind}.json`, selector);
			const editor = theme.getColor(editorBackground)!;
			const sidebar = theme.getColor('sideBar.background')!;
			const panel = theme.getColor(PANEL_BACKGROUND)!;
			const selection = theme.getColor('list.activeSelectionBackground')!;
			const pairs = [
				...['chat.linesAddedForeground', 'chat.linesRemovedForeground'].flatMap(id =>
					[sidebar, panel].flatMap(surface => [surface, selection.makeOpaque(surface)]).map(surface => [id, surface, 4.5] as const)),
				...['agentSessionNeedsInput.foreground', 'testing.iconPassed', 'testing.iconFailed', 'testing.iconQueued', 'charts.green', 'charts.red', 'charts.purple'].flatMap(id =>
					[sidebar, panel].flatMap(surface => [surface, selection.makeOpaque(surface)]).map(surface => [id, surface, 3] as const)),
				...['editorGutter.addedBackground', 'editorGutter.deletedBackground', 'editorGutter.modifiedBackground', 'editorLightBulb.foreground'].map(id => [id, editor, 3] as const),
			];
			for (const [id, surface, minimum] of pairs) {
				const ratio = theme.getColor(id, false)!.getContrastRatio(surface);
				assert.ok(ratio >= minimum, `${id} has ${ratio.toFixed(2)}:1 contrast on ${surface}; expected at least ${minimum}:1`);
			}
			for (const change of ['inserted', 'removed']) {
				const line = theme.getColor(`diffEditor.${change}LineBackground`, false)!;
				const text = theme.getColor(`diffEditor.${change}TextBackground`, false)!;
				assert.ok(line.rgba.a > 0 && line.rgba.a < text.rgba.a && text.rgba.a < 1, `${change} text must be emphasized without hiding the underlying line`);
				const surface = text.makeOpaque(line.makeOpaque(editor));
				const ratio = theme.getColor('editor.foreground')!.getContrastRatio(surface);
				assert.ok(ratio >= 4.5, `${change} text has ${ratio.toFixed(2)}:1 contrast on ${surface}; expected at least 4.5:1`);
			}
		});
	}

	test('Light Modern Quick Pick focus is distinct from idle and hovered rows with readable content', async () => {
		const theme = await loadDefaultTheme('light_modern.json', 'vs');
		const background = theme.getColor(quickInputBackground)!;
		const focusedBackground = theme.getColor(quickInputListFocusBackground)!.makeOpaque(background);
		const hoveredBackground = theme.getColor(listHoverBackground)!.makeOpaque(background);

		assert.deepStrictEqual({
			distinctFromIdle: focusedBackground.getContrastRatio(background) >= 3,
			distinctFromHover: focusedBackground.getContrastRatio(hoveredBackground) >= 3,
			content: [quickInputListFocusForeground, quickInputListFocusIconForeground, quickInputListFocusHighlightForeground].map(id => ({
				id,
				readable: theme.getColor(id)!.makeOpaque(focusedBackground).getContrastRatio(focusedBackground) >= 4.5,
			})),
		}, {
			distinctFromIdle: true,
			distinctFromHover: true,
			content: [quickInputListFocusForeground, quickInputListFocusIconForeground, quickInputListFocusHighlightForeground].map(id => ({ id, readable: true })),
		});
	});

	for (const { name, file, selector } of [
		{ name: 'Dark 2026', file: '2026-dark.json', selector: 'vs-dark' },
		{ name: 'Light 2026', file: '2026-light.json', selector: 'vs' },
	] as const) {
		test(`${name} remote indicator matches the theme accent with a darker hover and remains readable`, async () => {
			const theme = await loadDefaultTheme(file, selector);
			const background = theme.getColor(STATUS_BAR_REMOTE_ITEM_BACKGROUND)!;
			const foreground = theme.getColor(STATUS_BAR_REMOTE_ITEM_FOREGROUND)!;
			const hoverBackground = theme.getColor(STATUS_BAR_REMOTE_ITEM_HOVER_BACKGROUND)!.makeOpaque(background);
			const hoverForeground = theme.getColor(STATUS_BAR_REMOTE_ITEM_HOVER_FOREGROUND)!;

			assert.deepStrictEqual({
				matchesBadge: background.toString() === theme.getColor(ACTIVITY_BAR_BADGE_BACKGROUND)!.toString(),
				hoverPreservesAccent: Math.abs(hoverBackground.hsla.h - background.hsla.h) <= 1 && Math.abs(hoverBackground.hsla.s - background.hsla.s) <= 0.02,
				darkerHover: hoverBackground.getRelativeLuminance() < background.getRelativeLuminance(),
				readable: foreground.makeOpaque(background).getContrastRatio(background) >= 4.5,
				readableHover: hoverForeground.makeOpaque(hoverBackground).getContrastRatio(hoverBackground) >= 4.5,
			}, {
				matchesBadge: true,
				hoverPreservesAccent: true,
				darkerHover: true,
				readable: true,
				readableHover: true,
			});
		});

		test(`${name} editor placeholders are readable and quieter than entered text`, async () => {
			const theme = await loadDefaultTheme(file, selector);
			// The browser contribution registers the placeholder color with this fallback.
			const placeholder = theme.getColor('editor.placeholder.foreground') ?? theme.getColor(ghostTextForeground)!;
			const foreground = theme.getColor('editor.foreground')!;
			const surfaces = ['input.background', 'sideBar.background', 'editor.background', 'editorWidget.background', 'agentsChatInput.background'];

			assert.deepStrictEqual(surfaces.map(surface => {
				const background = theme.getColor(surface)!;
				const contrast = placeholder.makeOpaque(background).getContrastRatio(background);
				return {
					surface,
					readable: contrast > 4.5,
					quieterThanEnteredText: contrast < foreground.getContrastRatio(background),
				};
			}), surfaces.map(surface => ({ surface, readable: true, quieterThanEnteredText: true })));
		});

		test(`${name} input placeholders meet the contrast requirement`, async () => {
			const theme = await loadDefaultTheme(file, selector);
			const inputs = [
				{ placeholder: 'input.placeholderForeground', background: 'input.background' },
				{ placeholder: 'agentsChatInput.placeholderForeground', background: 'agentsChatInput.background' },
			] as const;

			assert.deepStrictEqual(inputs.map(({ placeholder, background }) => {
				const inputBackground = theme.getColor(background)!;
				return {
					placeholder,
					readable: theme.getColor(placeholder)!.makeOpaque(inputBackground).getContrastRatio(inputBackground) >= 4.5,
				};
			}), inputs.map(({ placeholder }) => ({ placeholder, readable: true })));
		});

		test(`${name} defines a distinct confetti palette visible on workbench surfaces`, async () => {
			const theme = await loadDefaultTheme(file, selector);
			const surfaces = ['editor.background', 'sideBar.background', 'agents.background', 'agentsChatInput.background', 'editorWidget.background'];
			const palette = Array.from({ length: 6 }, (_, index) => {
				const id = `confetti.color${index + 1}`;
				return { id, color: theme.getColor(id, false) };
			});
			assert.deepStrictEqual({
				distinctColors: new Set(palette.map(({ color }) => color?.toString())).size,
				palette: palette.map(({ id, color }) => ({
					id,
					opaque: color?.isOpaque(),
					visible: surfaces.every(surface => {
						const background = theme.getColor(surface);
						return color !== undefined && background !== undefined && color.getContrastRatio(background) >= 3;
					}),
				})),
			}, {
				distinctColors: 6,
				palette: palette.map(({ id }) => ({ id, opaque: true, visible: true })),
			});
		});
	}

	test('Light 2026 inline code and code links remain distinct and readable on Markdown surfaces', async () => {
		const theme = await loadDefaultTheme('2026-light.json', 'vs');
		const editorBackground = theme.getColor('editor.background')!;
		const quoteBackground = theme.getColor('textBlockQuote.background')!.makeOpaque(editorBackground);
		const codeBackground = theme.getColor('textPreformat.background')!;
		const codeForeground = theme.getColor('textPreformat.foreground')!;
		const quoteCodeBackground = codeBackground.makeOpaque(quoteBackground);
		const textContrast = ['editor.background', 'sideBar.background', 'editorWidget.background', 'textBlockQuote.background'].map(surface => {
			const background = theme.getColor(surface)!.makeOpaque(editorBackground);
			const renderedBackground = codeBackground.makeOpaque(background);
			return {
				surface,
				readable: codeForeground.makeOpaque(renderedBackground).getContrastRatio(renderedBackground) >= 4.5,
			};
		});
		const linkDistinction = ['textLink.foreground', 'textLink.activeForeground'].map(foreground => ({
			foreground,
			distinctFromText: theme.getColor(foreground)!.getContrastRatio(theme.getColor('foreground')!) >= 3,
		}));
		const keywordForeground = getTokenForeground(theme, 'keyword');
		assert.ok(keywordForeground);
		const codeBlockBackground = theme.getColor('textCodeBlock.background')!.makeOpaque(editorBackground);

		assert.deepStrictEqual({
			distinctFromQuote: quoteCodeBackground.getContrastRatio(quoteBackground) >= 1.3,
			textContrast,
			linkDistinction,
			readableCodeBlockKeyword: Color.fromHex(keywordForeground).getContrastRatio(codeBlockBackground) >= 4.5,
		}, {
			distinctFromQuote: true,
			textContrast: textContrast.map(result => ({ ...result, readable: true })),
			linkDistinction: linkDistinction.map(result => ({ ...result, distinctFromText: true })),
			readableCodeBlockKeyword: true,
		});
	});

	test('Light 2026 rulers have at least the contrast of Light Modern', async () => {
		const themes = await Promise.all([
			loadDefaultTheme('2026-light.json', 'vs'),
			loadDefaultTheme('light_modern.json', 'vs'),
		]);
		const [contrast, referenceContrast] = themes.map(theme => {
			const background = theme.getColor('editor.background')!;
			return theme.getColor(editorRuler)!.makeOpaque(background).getContrastRatio(background);
		});

		assert.ok(contrast >= referenceContrast, `Light 2026 ruler contrast ${contrast} is below Light Modern's ${referenceContrast}`);
	});

	test('Light 2026 connected tabs have a light strip, visible dividers, and readable labels', async () => {
		const theme = await loadDefaultTheme('2026-light.json', 'vs');
		const strip = theme.getColor(EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND)!.makeOpaque(theme.getColor('editor.background')!);
		const divider = theme.getColor(TAB_DIVIDER)!.makeOpaque(strip);
		const activeSurfaces = ['editor.background', 'sideBar.background', 'panel.background'];
		const inactiveForegrounds = [TAB_INACTIVE_FOREGROUND, 'activityBarTop.inactiveForeground', 'panelTitle.inactiveForeground'];

		assert.deepStrictEqual({
			lightStrip: strip.getRelativeLuminance() >= 0.85,
			darkerDivider: divider.getRelativeLuminance() < strip.getRelativeLuminance(),
			distinctDivider: divider.getContrastRatio(strip) >= 1.3,
			distinctActiveSurfaces: activeSurfaces.map(id => theme.getColor(id)!.getContrastRatio(strip) >= 1.08),
			readableInactiveForegrounds: inactiveForegrounds.map(id => theme.getColor(id)!.makeOpaque(strip).getContrastRatio(strip) >= 4.5),
		}, {
			lightStrip: true,
			darkerDivider: true,
			distinctDivider: true,
			distinctActiveSurfaces: activeSurfaces.map(() => true),
			readableInactiveForegrounds: inactiveForegrounds.map(() => true),
		});

		theme.setCustomColors({
			[EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND]: '#123456',
			[TAB_DIVIDER]: '#abcdef',
		});
		assert.deepStrictEqual([
			theme.getColor(EDITOR_GROUP_HEADER_CONNECTED_TABS_BACKGROUND)?.toString(),
			theme.getColor(TAB_DIVIDER)?.toString(),
		], ['#123456', '#abcdef']);
	});

	test('Light 2026 dividers follow a customized tab.border unless tab.divider is customized', async () => {
		const theme = await loadDefaultTheme('2026-light.json', 'vs');
		const resolve = (customColors: { [id: string]: string }) => {
			theme.setCustomColors(customColors);
			return [resolveTabDividerBorderCustomization(theme)?.toString(), theme.getColor(TAB_DIVIDER)?.toString()];
		};

		assert.deepStrictEqual([
			resolve({}),
			resolve({ [TAB_BORDER]: '#ff0000' }),
			resolve({ [TAB_BORDER]: '#ff0000', [TAB_DIVIDER]: '#00ff00' }),
		], [
			[undefined, '#cecece'],
			['#ff0000', '#cecece'],
			[undefined, '#00ff00'],
		]);
	});

	test('minimap find markers stay visible and match the overview ruler in default themes', async () => {
		const themes = await Promise.all([
			loadDefaultTheme('dark_modern.json', 'vs-dark'),
			loadDefaultTheme('light_modern.json', 'vs'),
			loadDefaultTheme('2026-dark.json', 'vs-dark'),
			loadDefaultTheme('2026-light.json', 'vs'),
		]);

		assert.deepStrictEqual(themes.map(theme => {
			const background = theme.getColor('editor.background')!;
			const marker = theme.getColor(minimapFindMatch)!;
			const ruler = theme.getColor(overviewRulerFindMatchForeground)!;
			return {
				matchesRuler: marker.rgba.r === ruler.rgba.r && marker.rgba.g === ruler.rgba.g && marker.rgba.b === ruler.rgba.b,
				opacity: marker.rgba.a,
				visibleFullLine: marker.transparent(0.5).makeOpaque(background).getContrastRatio(background) >= 1.5,
			};
		}), themes.map(() => ({ matchesRuler: true, opacity: 0.8, visibleFullLine: true })));
	});

	for (const { file, selector } of [
		{ file: 'hc_black.json', selector: 'hc-black' },
		{ file: 'hc_light.json', selector: 'hc-light' },
	] as const) {
		test(`${selector} find match fills distinguish the current match and keep text readable`, async () => {
			const theme = await loadDefaultTheme(file, selector);
			const background = theme.getColor(editorBackground)!;
			const current = theme.getColor(editorFindMatch)?.makeOpaque(background);
			const other = theme.getColor(editorFindMatchHighlight)?.makeOpaque(background);
			const currentForeground = theme.getColor(editorFindMatchForeground);
			const otherForeground = theme.getColor(editorFindMatchHighlightForeground);
			const stackedCurrent = other && theme.getColor(editorFindMatch)?.makeOpaque(other);
			const syntaxForegrounds = ['constant.regexp', 'string'].map(scope => getTokenForeground(theme, scope));
			const border = theme.getColor(editorFindMatchHighlightBorder)!;

			assert.deepStrictEqual({
				currentVisible: current !== undefined && current.getContrastRatio(background) >= 3,
				otherVisible: other !== undefined && other.getContrastRatio(background) >= 1.5 && border.getContrastRatio(other) >= 3,
				currentStandsOut: current !== undefined && other !== undefined && current.getContrastRatio(background) > other.getContrastRatio(background),
				syntaxTextReadable: syntaxForegrounds.every(tokenForeground => tokenForeground !== undefined && current !== undefined && other !== undefined
					&& (currentForeground ?? Color.fromHex(tokenForeground)).getContrastRatio(current) >= 4.5
					&& (otherForeground ?? Color.fromHex(tokenForeground)).getContrastRatio(other) >= 4.5),
				matchTextReadable: current !== undefined && other !== undefined && currentForeground !== undefined && otherForeground !== undefined
					&& currentForeground.getContrastRatio(current) >= 4.5 && otherForeground.getContrastRatio(other) >= 4.5,
				overlappingMatchTextReadable: stackedCurrent !== undefined && currentForeground !== undefined && currentForeground.getContrastRatio(stackedCurrent) >= 4.5,
			}, { currentVisible: true, otherVisible: true, currentStandsOut: true, syntaxTextReadable: true, matchTextReadable: true, overlappingMatchTextReadable: true });
		});
	}

	test('high-contrast minimap find markers use the editor match border', async () => {
		const themes = await Promise.all([
			loadDefaultTheme('hc_black.json', 'hc-black'),
			loadDefaultTheme('hc_light.json', 'hc-light'),
		]);

		assert.deepStrictEqual(themes.map(theme => theme.getColor(minimapFindMatch)?.rgba), themes.map(theme => theme.getColor(editorFindMatchHighlightBorder)!.rgba));
	});

	test('minimap find markers follow customized overview colours and preserve explicit minimap colours', async () => {
		const theme = await loadDefaultTheme('2026-light.json', 'vs');
		theme.setCustomColors({ [overviewRulerFindMatchForeground]: '#52a37019' });
		const inherited = theme.getColor(minimapFindMatch)!.rgba;
		const customColors = ['#123456', '#98765440', '#abcdef00'];
		const customized = customColors.map(color => {
			theme.setCustomColors({
				[overviewRulerFindMatchForeground]: '#52a37019',
				[minimapFindMatch]: color,
			});
			return theme.getColor(minimapFindMatch)!.rgba;
		});

		assert.deepStrictEqual({ inherited, customized }, {
			inherited: new RGBA(82, 163, 112, 0.8),
			customized: customColors.map(color => Color.fromHex(color).rgba),
		});
	});

	test('Quiet Light banner text, links and icon remain readable', async () => {
		const theme = await loadDefaultTheme('quietlight-color-theme.json', 'vs', 'theme-quietlight');
		const background = theme.getColor(BANNER_BACKGROUND)!;
		const foreground = theme.getColor(BANNER_FOREGROUND)!;
		const icon = theme.getColor(BANNER_ICON_FOREGROUND)!;

		assert.deepStrictEqual({
			readableTextAndLinks: foreground.makeOpaque(background).getContrastRatio(background) >= 4.5,
			distinctIcon: icon.makeOpaque(background).getContrastRatio(background) >= 3,
		}, {
			readableTextAndLinks: true,
			distinctIcon: true,
		});
	});

	test('Dark 2026 error status hover stays red, distinguishable and readable', async () => {
		const theme = await loadDefaultTheme('2026-dark.json', 'vs-dark');
		const background = theme.getColor(STATUS_BAR_ERROR_ITEM_BACKGROUND)!;
		const foreground = theme.getColor(STATUS_BAR_ERROR_ITEM_FOREGROUND)!;
		const hoverBackground = theme.getColor(STATUS_BAR_ERROR_ITEM_HOVER_BACKGROUND)!.makeOpaque(background);
		const hoverForeground = theme.getColor(STATUS_BAR_ERROR_ITEM_HOVER_FOREGROUND)!;
		const compactBackground = theme.getColor(STATUS_BAR_ITEM_COMPACT_HOVER_BACKGROUND)!.makeOpaque(hoverBackground);

		assert.deepStrictEqual({
			hoverHue: hoverBackground.hsla.h,
			distinctHover: background.getContrastRatio(hoverBackground) >= 1.2,
			hoverForeground: hoverForeground.toString(),
			readableHover: hoverForeground.getContrastRatio(hoverBackground) >= 4.5,
			readableCompactHover: hoverForeground.getContrastRatio(compactBackground) >= 4.5,
		}, {
			hoverHue: background.hsla.h,
			distinctHover: true,
			hoverForeground: foreground.toString(),
			readableHover: true,
			readableCompactHover: true,
		});
	});
});
