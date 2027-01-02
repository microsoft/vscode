/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Color } from '../../../../../base/common/color.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { editorBackground, editorHoverLinkForeground, foreground, inputBackground, inputForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { ColorThemeData } from '../../common/colorThemeData.js';

suite('ColorThemeData - loading', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('includes the theme location when plist settings are not an array', async () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark');
		theme.location = URI.file('/themes/invalid.tmTheme');
		const resourceLoaderService = new class extends mock<IExtensionResourceLoaderService>() {
			override async readExtensionResource(): Promise<string> {
				return '<plist><dict><key>settings</key><string>invalid</string></dict></plist>';
			}
		};

		let message: string | undefined;
		try {
			await theme.ensureLoaded(resourceLoaderService);
		} catch (error) {
			assert.ok(error instanceof Error);
			message = error.message;
		}
		assert.strictEqual(message, `Problem parsing tmTheme file: ${theme.location.toString()}. 'settings' is not array.`);
	});

	test('uses token backgrounds only from customizations and from themes with the flag', async () => {
		async function loadTokenBackgrounds(tokenBackgrounds: boolean | undefined) {
			const theme = ColorThemeData.createUnloadedTheme('vs');
			theme.location = URI.file('/themes/theme.json');
			await theme.ensureLoaded(new class extends mock<IExtensionResourceLoaderService>() {
				override async readExtensionResource(): Promise<string> {
					return JSON.stringify({ tokenBackgrounds, tokenColors: [{ scope: 'string', settings: { background: '#EEEEEE' } }] });
				}
			});
			theme.setCustomTokenColors({ textMateRules: [{ scope: 'comment', settings: { background: '#DDDDDD' } }] });
			return ['string', 'comment'].map(scope => theme.tokenColors.find(rule => rule.scope === scope)?.settings.background);
		}

		assert.deepStrictEqual({ withoutFlag: await loadTokenBackgrounds(undefined), withFlag: await loadTokenBackgrounds(true) }, {
			withoutFlag: [undefined, '#DDDDDD'],
			withFlag: ['#EEEEEE', '#DDDDDD'],
		});
	});

	test('lets a theme turn off the token backgrounds of a theme it includes', async () => {
		const theme = ColorThemeData.createUnloadedTheme('vs');
		theme.location = URI.file('/themes/theme.json');
		await theme.ensureLoaded(new class extends mock<IExtensionResourceLoaderService>() {
			override async readExtensionResource(resource: URI): Promise<string> {
				return JSON.stringify(resource.path === '/themes/theme.json'
					? { include: './included.json', tokenBackgrounds: false }
					: { tokenBackgrounds: true, tokenColors: [{ scope: 'string', settings: { foreground: '#111111', background: '#EEEEEE' } }] });
			}
		});

		const { foreground, background } = theme.tokenColors.find(rule => rule.scope === 'string')!.settings;
		assert.deepStrictEqual({ foreground, background }, { foreground: '#111111', background: undefined });
	});

	test('restores token backgrounds only from caches written since the flag exists', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		function restoreTokenBackground(cacheMarker: object) {
			const cachedTheme = { id: 'vs', settingsId: 'theme', themeTokenColors: [{ scope: 'string', settings: { background: '#EEEEEE' } }], ...cacheMarker };
			storageService.store(ColorThemeData.STORAGE_KEY, JSON.stringify(cachedTheme), StorageScope.PROFILE, StorageTarget.USER);
			const theme = ColorThemeData.fromStorageData(storageService)!;
			theme.toStorage(storageService);
			const restoredAgain = ColorThemeData.fromStorageData(storageService)!;
			return [theme, restoredAgain].map(({ tokenColors }) => tokenColors.find(rule => rule.scope === 'string')?.settings.background);
		}

		assert.deepStrictEqual({ oldCache: restoreTokenBackground({}), newCache: restoreTokenBackground({ tokenBackgroundsFiltered: true }) }, {
			oldCache: [undefined, undefined],
			newCache: ['#EEEEEE', '#EEEEEE'],
		});
	});
});

suite('ColorThemeData - hover link color', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('accepts a customization without defining a default in any theme', () => {
		const results = ['vs', 'vs-dark', 'hc-black', 'hc-light'].map(id => {
			const theme = ColorThemeData.createUnloadedTheme(id);
			const fallback = theme.getColor(editorHoverLinkForeground);
			theme.setCustomColors({ [editorHoverLinkForeground]: '#abcdef' });
			const customized = theme.getColor(editorHoverLinkForeground)?.toString();
			theme.setCustomColors({});
			return { fallback, customized, restored: theme.getColor(editorHoverLinkForeground) };
		});

		assert.deepStrictEqual(results, Array(4).fill({ fallback: undefined, customized: '#abcdef', restored: undefined }));
	});
});

suite('ColorThemeData - transient colors', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('updates programmatic colors, derived defaults and token caches', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [foreground]: '#eeeeee', [editorBackground]: '#202020' });
		const beforeTokens = theme.tokenColors;
		theme.setTransientColors({ [foreground]: Color.fromHex('#ddccbb'), [editorBackground]: Color.fromHex('#28221e') });
		assert.deepStrictEqual({
			foreground: theme.getColor(foreground, false)?.toString(),
			derived: theme.getColor(inputForeground)?.toString(),
			defines: theme.defines(foreground),
			tokenBackground: theme.tokenColors[0].settings.background,
			tokensInvalidated: theme.tokenColors !== beforeTokens,
		}, {
			foreground: '#ddccbb',
			derived: '#ddccbb',
			defines: true,
			tokenBackground: '#28221E',
			tokensInvalidated: true,
		});
	});

	test('resolves theme colors independently of user and transient overrides', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#202020' });
		theme.setCustomColors({ [editorBackground]: '#123456', [foreground]: '#abcdef' });
		theme.setTransientColors({ [editorBackground]: Color.fromHex('#654321') });

		assert.deepStrictEqual({
			active: theme.getColor(editorBackground)?.toString(),
			theme: theme.getColor(editorBackground, false, true)?.toString(),
			fallback: theme.getColor(foreground, true, true)?.toString(),
			missing: theme.getColor(foreground, false, true),
		}, {
			active: '#654321',
			theme: '#202020',
			fallback: '#cccccc',
			missing: undefined,
		});
	});

	test('preserves default-color customization semantics', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#202020' });
		theme.setCustomColors({ [editorBackground]: 'default' });
		assert.deepStrictEqual({
			active: theme.getColor(editorBackground)?.toString(),
			explicit: theme.getColor(editorBackground, false),
			theme: theme.getColor(editorBackground, false, true)?.toString(),
		}, {
			active: '#1e1e1e',
			explicit: undefined,
			theme: '#202020',
		});
	});

	test('clearing runtime colors restores theme and user-customized colors', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#202020' });
		theme.setCustomColors({ [inputBackground]: '#123456' });
		theme.setTransientColors({ [inputBackground]: Color.fromHex('#654321'), [editorBackground]: Color.fromHex('#28221e') });
		theme.setTransientColors(undefined);
		assert.deepStrictEqual({
			editor: theme.getColor(editorBackground)?.toString(),
			input: theme.getColor(inputBackground)?.toString(),
			customization: theme.getColorCustomization(inputBackground)?.toString(),
		}, { editor: '#202020', input: '#123456', customization: '#123456' });
	});

	test('exposes untinted startup colors without changing the active theme', () => {
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#202020' });
		theme.setCustomColors({ [inputBackground]: '#123456' });
		theme.setTransientColors({ [inputBackground]: Color.fromHex('#654321'), [editorBackground]: Color.fromHex('#28221e') });
		const baseTheme = theme.getBaseTheme();
		assert.deepStrictEqual({
			active: theme.getColor(editorBackground)?.toString(),
			base: baseTheme.getColor(editorBackground)?.toString(),
			baseCustomization: baseTheme.getColor(inputBackground)?.toString(),
			activeTokenBackground: theme.tokenColors[0].settings.background,
			baseTokenBackground: baseTheme.tokenColors[0].settings.background,
		}, {
			active: '#28221e',
			base: '#202020',
			baseCustomization: '#123456',
			activeTokenBackground: '#28221E',
			baseTokenBackground: '#202020',
		});
	});

	test('does not persist generated colors or affect another theme instance', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		const theme = ColorThemeData.createUnloadedTheme('vs-dark', { [editorBackground]: '#202020' });
		theme.toStorage(storageService);
		const originalStorage = storageService.get(ColorThemeData.STORAGE_KEY, StorageScope.PROFILE);
		const otherWindowTheme = ColorThemeData.fromStorageData(storageService)!;
		theme.setTransientColors({ [editorBackground]: Color.fromHex('#28221e') });
		theme.toStorage(storageService);
		const restored = ColorThemeData.fromStorageData(storageService)!;
		assert.deepStrictEqual({
			active: theme.getColor(editorBackground)?.toString(),
			otherWindow: otherWindowTheme.getColor(editorBackground)?.toString(),
			restored: restored.getColor(editorBackground)?.toString(),
			unchangedStorage: storageService.get(ColorThemeData.STORAGE_KEY, StorageScope.PROFILE) === originalStorage,
		}, { active: '#28221e', otherWindow: '#202020', restored: '#202020', unchangedStorage: true });
	});
});
