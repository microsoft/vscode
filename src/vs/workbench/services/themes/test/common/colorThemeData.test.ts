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
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { editorBackground, editorHoverLinkForeground, foreground, inputBackground, inputForeground, textLinkActiveForeground, textLinkForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { ColorThemeData } from '../../common/colorThemeData.js';

suite('ColorThemeData - loading', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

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

suite('ColorThemeData - pool defaults', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('theme values and customizations win over link defaults from the pool', () => {
		const modes = ['vs', 'vs-dark', 'hc-black', 'hc-light'] as const;
		const results = modes.map(mode => {
			const fallback = ColorThemeData.createUnloadedTheme(mode);
			const theme = ColorThemeData.createUnloadedTheme(mode, { [textLinkForeground]: '#123456' });
			const explicit = theme.getColor(textLinkForeground);
			theme.setCustomColors({ [textLinkForeground]: '#abcdef' });
			return [
				fallback.getColor(textLinkForeground),
				explicit,
				theme.getColor(textLinkForeground),
				theme.getColor(textLinkActiveForeground),
			];
		});
		assert.deepStrictEqual(results, ['#006AB1', '#3794FF', '#21A6FF', '#0F4A85'].map(hex =>
			[hex, '#123456', '#abcdef', hex].map(value => Color.fromHex(value))));
	});

	test('high contrast validation borders still follow the customizable contrast border', () => {
		const results = (['hc-black', 'hc-light'] as const).map(mode => {
			const theme = ColorThemeData.createUnloadedTheme(mode, { 'inputValidation.warningBorder': '#123456' });
			theme.setCustomColors({ contrastBorder: '#abcdef' });
			return ['inputValidation.infoBorder', 'inputValidation.warningBorder', 'inputValidation.errorBorder'].map(id => theme.getColor(id)?.toString());
		});
		assert.deepStrictEqual(results, Array(2).fill(['#abcdef', '#123456', '#abcdef']));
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
