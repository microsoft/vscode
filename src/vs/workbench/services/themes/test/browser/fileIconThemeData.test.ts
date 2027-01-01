/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, append } from '../../../../../base/browser/dom.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { getIconClasses } from '../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { IExtensionResourceLoaderService } from '../../../../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { mock } from '../../../../test/common/workbenchTestServices.js';
import { FileIconThemeData, FileIconThemeLoader } from '../../browser/fileIconThemeData.js';
import '../../../../contrib/welcomeGettingStarted/browser/media/gettingStarted.css';
import '../../../../contrib/chat/browser/widget/media/chat.css';
import '../../../../contrib/chat/browser/widget/chatContentParts/media/chatInlineAnchorWidget.css';

declare const __readFileInTests: (path: string) => Promise<string>;

suite('FileIconThemeData', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function loadTheme(usesCurrentColor?: boolean): Promise<string | undefined> {
		return loadThemeDocument({
			iconDefinitions: {
				_test: { iconPath: './color.svg' }
			},
			fileExtensions: {
				test: '_test'
			},
			...(usesCurrentColor ? { usesCurrentColor: true } : {}),
			showLanguageModeIcons: false
		});
	}

	async function loadThemeDocument(document: object, languageIcons: Record<string, { light: URI; dark: URI }> = {}, location?: URI): Promise<string | undefined> {
		const resourceLoaderService = new class extends mock<IExtensionResourceLoaderService>() {
			override async readExtensionResource(): Promise<string> {
				return JSON.stringify(document);
			}
		};
		const languageService = new class extends mock<ILanguageService>() {
			override getRegisteredLanguageIds(): string[] { return Object.keys(languageIcons); }
			override getIcon(languageId: string) { return languageIcons[languageId]; }
		};
		const themeData = FileIconThemeData.createUnloadedTheme('test');
		themeData.location = location ?? URI.parse(new URL('./testData/fileIcons/icon-theme.json', import.meta.url).href);

		return new FileIconThemeLoader(resourceLoaderService, languageService).load(themeData);
	}

	async function renderTheme(document: object, languageIcons?: Record<string, { light: URI; dark: URI }>, location?: URI) {
		const container = append(mainWindow.document.body, $('.show-file-icons'));
		const stylesheet = append(container, $('style'));
		store.add(toDisposable(() => container.remove()));
		stylesheet.textContent = (await loadThemeDocument(document, languageIcons, location))!;
		const label = store.add(new IconLabel(container));
		return { container, stylesheet, label };
	}

	async function rasterizeIcon(directory: URI, path: string, size = 160): Promise<Uint8ClampedArray> {
		const svg = await __readFileInTests(URI.joinPath(directory, path).fsPath);
		const image = $<HTMLImageElement>('img', { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
		await image.decode();
		const canvas = $<HTMLCanvasElement>('canvas');
		canvas.width = canvas.height = size;
		const context = canvas.getContext('2d')!;
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
		return context.getImageData(0, 0, canvas.width, canvas.height).data;
	}

	test('modern themes have matching coverage and glyphs, with legible monochrome logo cutouts', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		interface ModernIconTheme {
			readonly fileExtensions: Record<string, string>;
			readonly iconDefinitions: Record<string, { iconPath: string; iconMaskPath?: string }>;
			readonly languageIds: Record<string, string>;
			readonly usesCurrentColor?: boolean;
		}
		const readTheme = async (name: string): Promise<ModernIconTheme> => JSON.parse(await __readFileInTests(URI.joinPath(directory, name).fsPath));
		const [monochrome, color] = await Promise.all([
			readTheme('vscode-modern-icons-icon-theme.json'),
			readTheme('vscode-modern-color-icons-icon-theme.json'),
		]);
		const { iconDefinitions: monochromeIcons, usesCurrentColor: monochromeUsesCurrentColor, ...monochromeMappings } = monochrome;
		const { iconDefinitions: colorIcons, usesCurrentColor: colorUsesCurrentColor, ...colorMappings } = color;
		assert.deepStrictEqual({
			count: Object.keys(monochromeIcons).length,
			ids: Object.keys(monochromeIcons).sort(),
			mappings: monochromeMappings,
			foreground: [monochromeUsesCurrentColor, colorUsesCurrentColor],
		}, {
			count: 162,
			ids: Object.keys(colorIcons).sort(),
			mappings: colorMappings,
			foreground: [true, undefined],
		});

		const expectedLanguageMappings = {
			astro: '_html',
			gleam: '_elixir',
			hlsl: '_cu',
			mdx: '_markdown',
			mojo: '_python',
			raku: '_perl',
			shaderlab: '_cu',
			typst: '_tex',
			vb: '_project',
			wgsl: '_cu',
		};
		const expectedFileExtensionMappings = {
			astro: '_html',
			bas: '_project',
			brs: '_project',
			cginc: '_cu',
			compute: '_cu',
			fx: '_cu',
			fxh: '_cu',
			gleam: '_elixir',
			hlsl: '_cu',
			hlsli: '_cu',
			mdx: '_markdown',
			mojo: '_python',
			nqp: '_perl',
			p6: '_perl',
			pl6: '_perl',
			pm6: '_perl',
			raku: '_perl',
			rakudoc: '_perl',
			rakumod: '_perl',
			rakutest: '_perl',
			shader: '_cu',
			typ: '_tex',
			vb: '_project',
			vba: '_project',
			vbs: '_project',
			vsh: '_cu',
			psh: '_cu',
			wgsl: '_cu',
		};
		assert.deepStrictEqual(Object.fromEntries(Object.keys(expectedLanguageMappings).map(id => [id, monochrome.languageIds[id]])), expectedLanguageMappings);
		assert.deepStrictEqual(Object.fromEntries(Object.keys(expectedFileExtensionMappings).map(extension => [extension, monochrome.fileExtensions[extension]])), expectedFileExtensionMappings);
		for (const iconId of Object.values(expectedLanguageMappings)) {
			assert.ok(monochromeIcons[iconId], `Missing icon definition ${iconId}`);
		}
		assert.ok(colorIcons._folder.iconMaskPath);
		assert.ok(colorIcons._folderOpen.iconMaskPath);
		const [jsonGlyph, tsconfigGlyph] = await Promise.all(['images/json.svg', 'images/tsconfig.svg'].map(path => rasterizeIcon(directory, path)));
		assert.deepStrictEqual(tsconfigGlyph, jsonGlyph);

		const failures = [];
		for (const [id, definition] of Object.entries(colorIcons)) {
			const [glyph, image, mask] = await Promise.all([
				rasterizeIcon(directory, monochromeIcons[id].iconPath),
				rasterizeIcon(directory, definition.iconPath),
				definition.iconMaskPath ? rasterizeIcon(directory, definition.iconMaskPath) : undefined,
			]);
			let glyphPixels = 0;
			let maskPixels = 0;
			let differentPixels = 0;
			const logoWithCutouts = ['_css', '_javascript', '_typescript', '_reasonml', '_wasm'].includes(id);
			for (let i = 3; i < glyph.length; i += 4) {
				glyphPixels += glyph[i] > 0 ? 1 : 0;
				maskPixels += (mask?.[i] ?? 0) > 0 ? 1 : 0;
				const colorAlpha = Math.max(image[i], mask?.[i] ?? 0);
				// Ignore edge rounding, but include partial cutout alpha from WebKit's scaled masks.
				if ((logoWithCutouts || (glyph[i] > 0) !== (colorAlpha > 0)) && Math.abs(glyph[i] - colorAlpha) > 1) {
					differentPixels++;
				}
			}
			const labelWithForegroundMask = id === '_csv' || id === '_svg';
			const hasUnexpectedCoverage = logoWithCutouts ? differentPixels < 100 : !labelWithForegroundMask && differentPixels > 0;
			if (glyphPixels === 0 || (definition.iconMaskPath !== undefined && maskPixels === 0) || hasUnexpectedCoverage) {
				failures.push({ id, glyphPixels, maskPixels, differentPixels });
			}
		}
		assert.deepStrictEqual(failures, []);
	});

	test('modern color icon tints remain visible on dark and light surfaces', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		interface ModernIconTheme {
			readonly iconDefinitions: Record<string, { iconPath: string }>;
		}
		const colorTheme: ModernIconTheme = JSON.parse(await __readFileInTests(URI.joinPath(directory, 'vscode-modern-color-icons-icon-theme.json').fsPath));
		const iconPaths = new Set(Object.values(colorTheme.iconDefinitions).map(({ iconPath }) => iconPath));
		const backgroundChannel = 30 / 255;
		const darkBackgroundLuminance = ((backgroundChannel + 0.055) / 1.055) ** 2.4;
		const lightBackgroundChannel = 248 / 255;
		const lightBackgroundLuminance = ((lightBackgroundChannel + 0.055) / 1.055) ** 2.4;
		const failures: string[] = [];
		for (const iconPath of iconPaths) {
			const svg = await __readFileInTests(URI.joinPath(directory, iconPath).fsPath);
			for (const [, color] of svg.matchAll(/(?:fill|stroke)=["'](#[\da-f]{3}(?:[\da-f]{3})?)["']/gi)) {
				const hex = color.slice(1);
				const channels = hex.length === 3
					? [...hex].map(channel => parseInt(channel + channel, 16))
					: [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16));
				if (Math.max(...channels) - Math.min(...channels) < 24) {
					continue;
				}
				const luminance = channels.reduce((sum, channel, index) => {
					const value = channel / 255;
					const linearValue = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
					return sum + linearValue * (index === 0 ? 0.2126 : index === 1 ? 0.7152 : 0.0722);
				}, 0);
				if ((luminance + 0.05) / (darkBackgroundLuminance + 0.05) < 3) {
					failures.push(`${color} in ${iconPath}`);
				}
				const javascriptLogoBackground = iconPath === './images-color/javascript.svg' && color.toLowerCase() === '#f8e01f';
				if (!javascriptLogoBackground && (lightBackgroundLuminance + 0.05) / (luminance + 0.05) < 3) {
					failures.push(`${color} in ${iconPath} on light surfaces`);
				}
			}
		}
		assert.deepStrictEqual(failures, []);
	});

	test('modern Windows icons have transparent gaps at file-icon size', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		const results = await Promise.all(['images/windows.svg', 'images-color/windows.svg'].map(async path => {
			const pixels = await rasterizeIcon(directory, path, 16);
			const alpha = (x: number, y: number) => pixels[(y * 16 + x) * 4 + 3];
			return {
				panes: [[3, 3], [12, 3], [3, 12], [12, 12]].map(([x, y]) => alpha(x, y)),
				gaps: [[7, 3], [8, 3], [3, 7], [3, 8], [7, 7], [8, 8], [0, 0]].map(([x, y]) => alpha(x, y)),
			};
		}));
		assert.deepStrictEqual(results, Array.from({ length: 2 }, () => ({
			panes: [255, 255, 255, 255],
			gaps: [0, 0, 0, 0, 0, 0, 0],
		})));
	});

	test('modern logo tiles and text marks use consistent optical bounds', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		const alphaBounds = async (path: string) => {
			const size = 160;
			const pixels = await rasterizeIcon(directory, path, size);
			let left = size;
			let top = size;
			let right = -1;
			let bottom = -1;
			for (let y = 0; y < size; y++) {
				for (let x = 0; x < size; x++) {
					if (pixels[(y * size + x) * 4 + 3] > 0) {
						left = Math.min(left, x);
						top = Math.min(top, y);
						right = Math.max(right, x + 1);
						bottom = Math.max(bottom, y + 1);
					}
				}
			}
			return { width: right - left, height: bottom - top, centerX: (left + right) / 2, bottom };
		};
		const cssTiles = await Promise.all([
			'images/css.svg',
			'images-color/css.svg',
		].map(alphaBounds));
		const logoTiles = await Promise.all([
			'images/javascript.svg',
			'images-color/javascript.svg',
			'images/typescript.svg',
			'images-color/typescript.svg',
		].map(alphaBounds));
		const roundedCorners = await Promise.all([
			'images/javascript.svg',
			'images-color/javascript.svg',
			'images/typescript.svg',
			'images-color/typescript.svg',
		].map(async path => {
			const pixels = await rasterizeIcon(directory, path, 160);
			const alpha = (x: number, y: number) => pixels[(y * 160 + x) * 4 + 3];
			return [alpha(10, 10), alpha(20, 20)];
		}));
		const typescriptPixels = await rasterizeIcon(directory, 'images-color/typescript.svg');
		const typescriptPixelAt = (x: number, y: number) => Array.from(typescriptPixels.slice((y * 160 + x) * 4, (y * 160 + x) * 4 + 4));
		const javascriptPixels = await rasterizeIcon(directory, 'images-color/javascript.svg');
		const javascriptPixelAt = (x: number, y: number) => Array.from(javascriptPixels.slice((y * 160 + x) * 4, (y * 160 + x) * 4 + 4));
		const wordmarks = await Promise.all([
			'images/asm.svg',
			'images/makefile.svg',
		].map(alphaBounds));

		assert.ok(cssTiles.every(({ width, height, centerX }) => width >= 138 && width <= 142 && height >= 138 && height <= 142 && Math.abs(centerX - 80) <= 1));
		assert.deepStrictEqual(logoTiles, Array.from({ length: 4 }, () => ({ width: 140, height: 140, centerX: 80, bottom: 150 })));
		assert.deepStrictEqual(roundedCorners, Array.from({ length: 4 }, () => [0, 255]));
		assert.deepStrictEqual([typescriptPixelAt(80, 20), typescriptPixelAt(50, 70), javascriptPixelAt(80, 20), javascriptPixelAt(65, 70)], [
			[49, 121, 198, 255], [254, 254, 254, 255], [248, 224, 31, 255], [0, 0, 0, 255],
		]);
		assert.ok(Math.max(...wordmarks.map(({ height }) => height)) - Math.min(...wordmarks.map(({ height }) => height)) <= 4);
		assert.ok(Math.max(...wordmarks.map(({ bottom }) => bottom)) - Math.min(...wordmarks.map(({ bottom }) => bottom)) <= 2);
	});

	test('modern TypeScript and JavaScript tiles match their monochrome cutouts', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		const paths = ['images-color/javascript.svg', 'images/javascript.svg', 'images-color/typescript.svg', 'images/typescript.svg'];
		// Color fills and masks can rasterize their edges differently.
		const documents = await Promise.all(paths.map(async path => {
			const svg = await __readFileInTests(URI.joinPath(directory, path).fsPath);
			return new DOMParser().parseFromString(svg, 'image/svg+xml');
		}));
		const letterAttributes = (path: Element) => Array.from(path.attributes)
			.filter(attribute => attribute.name !== 'fill')
			.map(({ name, value }) => [name, value])
			.sort(([first], [second]) => first.localeCompare(second));
		for (const [index, fill] of [[0, 'black'], [2, '#FEFEFE']] as const) {
			const color = documents[index];
			const monochrome = documents[index + 1];
			const colorLetters = [...color.querySelectorAll('path')].filter(path => path.getAttribute('fill') === fill);
			const mask = monochrome.querySelector('mask');
			const cutouts = [...(mask?.querySelectorAll('path') ?? [])];
			const maskId = mask?.getAttribute('id');
			assert.deepStrictEqual({
				viewBox: monochrome.documentElement.getAttribute('viewBox'),
				colorLetterCount: colorLetters.length,
				hasGlyphData: colorLetters.every(path => !!path.getAttribute('d')),
				cutouts: cutouts.map(path => ({ attributes: letterAttributes(path), fill: path.getAttribute('fill') })),
				maskBounds: ['x', 'y', 'width', 'height'].map(attribute => mask?.getAttribute(attribute)),
				maskUnits: mask?.getAttribute('maskUnits'),
				maskContentUnits: mask?.getAttribute('maskContentUnits') ?? 'userSpaceOnUse',
				maskType: mask?.style.getPropertyValue('mask-type'),
				maskBackground: mask?.querySelector('rect')?.getAttribute('fill'),
				hasMaskId: !!maskId,
				maskReference: monochrome.querySelector('[mask]')?.getAttribute('mask'),
				transforms: [color.querySelectorAll('[transform]').length, monochrome.querySelectorAll('[transform]').length],
			}, {
				viewBox: color.documentElement.getAttribute('viewBox'),
				colorLetterCount: 2,
				hasGlyphData: true,
				cutouts: colorLetters.map(path => ({ attributes: letterAttributes(path), fill: 'black' })),
				maskBounds: ['0', '0', '16', '16'],
				maskUnits: 'userSpaceOnUse',
				maskContentUnits: 'userSpaceOnUse',
				maskType: 'luminance',
				maskBackground: 'white',
				hasMaskId: true,
				maskReference: `url(#${maskId})`,
				transforms: [0, 0],
			}, paths[index]);
		}
		const failures: string[] = [];
		for (const size of [16, 32, 160]) {
			const icons = await Promise.all(paths.map(path => rasterizeIcon(directory, path, size)));
			for (const index of [0, 2]) {
				let tileDifferences = 0;
				for (let y = 0; y < size; y++) {
					for (let x = 0; x < size; x++) {
						if (y >= size * 5 / 16 && x >= size * 2 / 16) {
							continue;
						}
						const offset = (y * size + x) * 4 + 3;
						if ((icons[index][offset] >= 128) !== (icons[index + 1][offset] >= 128)) {
							tileDifferences++;
						}
					}
				}
				if (tileDifferences > Math.max(1, Math.ceil(size / 32))) {
					failures.push(`${paths[index + 1]} at ${size}px: ${tileDifferences} tile pixels differ`);
				}
				for (const [letter, left] of [2, 8].entries()) {
					let colorPixels = 0;
					let cutoutPixels = 0;
					for (let y = size * 6 / 16; y < size * 14 / 16; y++) {
						for (let x = size * left / 16; x < size * (left + 6) / 16; x++) {
							const offset = (y * size + x) * 4;
							colorPixels += (index === 0 ? icons[index][offset] < 128 : icons[index][offset] > 150) ? 1 : 0;
							cutoutPixels += icons[index + 1][offset + 3] < 128 ? 1 : 0;
						}
					}
					const minimumPixels = Math.ceil(4 * (size / 16) ** 2);
					if (colorPixels < minimumPixels || cutoutPixels < minimumPixels) {
						failures.push(`${paths[index]} at ${size}px: letter ${letter + 1} has ${colorPixels} color and ${cutoutPixels} cutout pixels`);
					}
				}
			}
		}
		assert.deepStrictEqual(failures, []);
	});

	test('renders image icons with current color when enabled', async () => {
		const content = await loadTheme(true);

		assert.deepStrictEqual({
			backgroundColor: content?.includes('background-color: currentColor'),
			mask: content?.includes('mask: url('),
			maskPlacement: content?.includes('no-repeat var(--file-icon-mask-position, left center)'),
			maskSize: content?.includes('mask-size: var(--file-icon-mask-size, 16px)'),
			webkitMask: content?.includes('-webkit-mask: url('),
			webkitMaskSize: content?.includes('-webkit-mask-size: var(--file-icon-mask-size, 16px)'),
			noBackgroundImage: content?.includes('background-image: none')
		}, {
			backgroundColor: true,
			mask: true,
			maskPlacement: true,
			maskSize: true,
			webkitMask: true,
			webkitMaskSize: true,
			noBackgroundImage: true
		});
	});

	test('renders image icons as background images by default', async () => {
		const content = await loadTheme();

		assert.deepStrictEqual({
			backgroundImage: content?.includes('background-image: url('),
			backgroundColor: content?.includes('background-color: currentColor'),
			mask: content?.includes('mask: url(')
		}, {
			backgroundImage: true,
			backgroundColor: false,
			mask: false
		});
	});

	test('a separate mask follows foreground changes without recoloring the image or replacing badges', async () => {
		const { container, stylesheet, label } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		stylesheet.textContent += '.mask-badge::after { content: "M"; }';
		label.setLabel('file', undefined, { extraClasses: ['file-icon', 'mask-badge'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const states = ['rgb(66, 66, 66)', 'rgb(204, 204, 204)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(255, 0, 255)'].map(color => {
			container.style.color = color;
			const style = mainWindow.getComputedStyle(icon);
			const mask = mainWindow.getComputedStyle(icon, '::before');
			return {
				display: style.display,
				image: style.backgroundImage.includes('color.svg'),
				mask: mask.maskImage.includes('neutral.svg'),
				color: mask.backgroundColor,
				size: [style.width, style.height, mask.maskSize.replace(/ auto$/, '')],
				hiddenFromAccessibility: icon.ariaHidden,
				legacyContent: mainWindow.getComputedStyle(label.element, '::before').content,
				badge: mainWindow.getComputedStyle(label.element, '::after').content,
			};
		});
		assert.deepStrictEqual(states, ['rgb(66, 66, 66)', 'rgb(204, 204, 204)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(255, 0, 255)'].map(color => ({
			display: 'block', image: true, mask: true, color, size: ['16px', '22px', '16px'],
			hiddenFromAccessibility: 'true', legacyContent: 'none', badge: '"M"',
		})));
	});

	test('modern color ignore icons keep their logos while their slashes follow the foreground', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		const location = URI.joinPath(directory, 'vscode-modern-color-icons-icon-theme.json');
		const document: {
			fileNames: Record<string, string>;
			iconDefinitions: Record<string, { iconPath: string; iconMaskPath?: string }>;
		} = JSON.parse(await __readFileInTests(location.fsPath));
		const { container, label } = await renderTheme(document, undefined, location);
		const modelService = new class extends mock<IModelService>() {
			override getModel() { return null; }
		};
		const languageService = new class extends mock<ILanguageService>() {
			override guessLanguageIdByFilepathOrFirstLine() { return null; }
		};
		const filenames = [
			{ name: 'data.csv', icon: 'csv' },
			{ name: '.gitignore', icon: 'gitignore' },
			{ name: '.git-blame-ignore-revs', icon: 'gitignore' },
			{ name: '.dockerignore', icon: 'gitignore' },
			{ name: '.eslintignore', icon: 'gitignore' },
			{ name: '.prettierignore', icon: 'gitignore' },
			{ name: '.stylelintignore', icon: 'gitignore' },
			{ name: '.npmignore', icon: 'npmignored' },
			{ name: 'example.svg', icon: 'svg' },
		];
		const colors = ['rgb(66, 66, 66)', 'rgb(204, 204, 204)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)'];
		const styles = filenames.flatMap(({ name, icon }) => {
			label.setLabel(name, undefined, { extraClasses: getIconClasses(modelService, languageService, URI.file(`/project/${name}`)) });
			const layer = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
			return colors.map(color => {
				container.style.color = color;
				const overlay = mainWindow.getComputedStyle(layer, '::before');
				return {
					name,
					image: mainWindow.getComputedStyle(layer).backgroundImage.includes(`/images-color/${icon}.svg`),
					mask: overlay.maskImage.includes(`/images-color-masks/${icon}.svg`),
					foreground: overlay.backgroundColor,
				};
			});
		});
		assert.deepStrictEqual(styles, filenames.flatMap(({ name }) => colors.map(foreground => ({ name, image: true, mask: true, foreground }))));

		const artwork = [];
		for (const { name, brand } of [
			{ name: '.gitignore', brand: [240, 81, 51] },
			{ name: '.npmignore', brand: [203, 56, 55] },
		]) {
			const definition = document.iconDefinitions[document.fileNames[name]];
			assert.ok(definition.iconMaskPath, `${name} must have a foreground mask`);
			const [base, mask] = await Promise.all([rasterizeIcon(directory, definition.iconPath), rasterizeIcon(directory, definition.iconMaskPath)]);
			let slashPixels = 0;
			let uncoveredSlashPixels = 0;
			let logoPixels = 0;
			let coveredLogoPixels = 0;
			for (let i = 0; i < base.length; i += 4) {
				if (base[i] === 35 && base[i + 1] === 31 && base[i + 2] === 32 && base[i + 3] === 255) {
					slashPixels++;
					if (mask[i + 3] < 254) {
						uncoveredSlashPixels++;
					}
				} else if (base[i] === brand[0] && base[i + 1] === brand[1] && base[i + 2] === brand[2] && base[i + 3] === 255) {
					logoPixels++;
					if (mask[i + 3] > 1) {
						coveredLogoPixels++;
					}
				}
			}
			artwork.push({ name, slashPresent: slashPixels > 100, uncoveredSlashPixels, logoPresent: logoPixels > 100, coveredLogoPixels });
		}
		assert.deepStrictEqual(artwork, [
			{ name: '.gitignore', slashPresent: true, uncoveredSlashPixels: 0, logoPresent: true, coveredLogoPixels: 0 },
			{ name: '.npmignore', slashPresent: true, uncoveredSlashPixels: 0, logoPresent: true, coveredLogoPixels: 0 },
		]);
	});

	test('modern color CSS, Less, JavaScript and TypeScript icons render their selected artwork and mappings', async () => {
		const directory = URI.joinPath(FileAccess.asFileUri(''), '../extensions/theme-modern-icons/fileicons');
		const location = URI.joinPath(directory, 'vscode-modern-color-icons-icon-theme.json');
		const document: {
			fileExtensions: Record<string, string>;
			languageIds: Record<string, string>;
			iconDefinitions: Record<string, { iconPath: string }>;
		} = JSON.parse(await __readFileInTests(location.fsPath));
		const { container, label } = await renderTheme(document, undefined, location);
		const modelService = new class extends mock<IModelService>() {
			override getModel() { return null; }
		};
		const languageService = new class extends mock<ILanguageService>() {
			override guessLanguageIdByFilepathOrFirstLine() { return null; }
		};
		const icons = [
			{ name: 'styles.css', extension: 'css', languageId: 'css', id: '_css', color: '#8458b4' },
			{ name: 'styles.less', extension: 'less', languageId: 'less', id: '_less', color: '#4e6f98' },
			{ name: 'app.js', extension: 'js', languageId: 'javascript', id: '_javascript', color: '#F8E01F' },
			{ name: 'app.ts', extension: 'ts', languageId: 'typescript', id: '_typescript', color: '#3179C6' },
		];
		const themes = ['', 'vs', 'vs-dark', 'hc-black', 'hc-light'];
		const states = [];
		for (const theme of themes) {
			container.className = theme ? `show-file-icons ${theme}` : 'show-file-icons';
			for (const { name, extension, languageId, id, color } of icons) {
				label.setLabel(name, undefined, { extraClasses: getIconClasses(modelService, languageService, URI.file(`/project/${name}`)) });
				const definition = document.iconDefinitions[id];
				const svg = await __readFileInTests(URI.joinPath(directory, definition.iconPath).fsPath);
				const backgroundImage = mainWindow.getComputedStyle(label.element, '::before').backgroundImage;
				states.push({
					name,
					fileExtension: document.fileExtensions[extension],
					languageMapping: document.languageIds[languageId],
					image: backgroundImage.includes(definition.iconPath.slice(2)),
					colorPresent: svg.includes(color),
					licensePresent: name !== 'app.js' || svg.includes('The MIT License (MIT)'),
				});
			}
		}

		assert.deepStrictEqual(states, themes.flatMap(() => icons.map(({ name, id }) => ({
			name,
			fileExtension: id,
			languageMapping: id,
			image: true,
			colorPresent: true,
			licensePresent: true,
		}))));
	});

	test('specific image, font and language icons override a default mask, including theme variants', async () => {
		const { container, label } = await renderTheme({
			iconDefinitions: {
				masked: { iconMaskPath: './neutral.svg' },
				image: { iconPath: './color.svg' },
				font: { fontCharacter: 'F' },
			},
			file: 'masked',
			fileExtensions: { image: 'image', font: 'font' },
			light: { fileExtensions: { image: 'masked' } },
			highContrast: { fileExtensions: { image: 'masked' } },
		}, {
			provided: {
				light: URI.parse(new URL('./testData/fileIcons/color.svg?light.svg', import.meta.url).href),
				dark: URI.parse(new URL('./testData/fileIcons/color.svg?dark.svg', import.meta.url).href),
			},
		});
		const scope = append(container, $('.show-file-icons'));
		const states = [
			{ theme: '', classes: ['file-icon'] },
			{ theme: '', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
			{ theme: '', classes: ['file-icon', 'font-ext-file-icon', 'ext-file-icon'] },
			{ theme: '', classes: ['file-icon', 'provided-lang-file-icon'] },
			{ theme: 'vs', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
			{ theme: 'hc-black', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
			{ theme: 'hc-light', classes: ['file-icon', 'image-ext-file-icon', 'ext-file-icon'] },
		].map(({ theme, classes }) => {
			container.className = theme;
			scope.append(label.element);
			label.setLabel('file', undefined, { extraClasses: classes });
			const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
			const style = mainWindow.getComputedStyle(label.element, '::before');
			return { display: mainWindow.getComputedStyle(icon).display, content: style.content, image: style.backgroundImage.includes('color.svg') || style.backgroundImage.includes('dark.svg') };
		});
		assert.deepStrictEqual(states, [
			{ display: 'block', content: 'none', image: false },
			{ display: 'none', content: '"\u2001"', image: true },
			{ display: 'none', content: '"F"', image: false },
			{ display: 'none', content: '"\u2001"', image: true },
			{ display: 'block', content: 'none', image: true },
			{ display: 'block', content: 'none', image: true },
			{ display: 'block', content: 'none', image: true },
		]);
	});

	test('switching away from a masked theme restores legacy rendering on an existing label', async () => {
		const { stylesheet, label } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			fileExtensions: { test: 'mixed' },
			showLanguageModeIcons: false,
		});
		label.setLabel('file', undefined, { extraClasses: ['file-icon', 'test-ext-file-icon', 'ext-file-icon'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const displays = [mainWindow.getComputedStyle(icon).display];
		stylesheet.textContent = (await loadTheme())!;
		displays.push(mainWindow.getComputedStyle(icon).display);
		assert.deepStrictEqual({ displays, legacyImage: mainWindow.getComputedStyle(label.element, '::before').backgroundImage.includes('color.svg') }, { displays: ['block', 'none'], legacyImage: true });
	});

	test('usesCurrentColor keeps the full icon mask behavior when a separate mask is also supplied', async () => {
		const { label } = await renderTheme({
			usesCurrentColor: true,
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		label.setLabel('file', undefined, { extraClasses: ['file-icon'] });
		assert.deepStrictEqual({
			fullMask: mainWindow.getComputedStyle(label.element, '::before').maskImage.includes('color.svg'),
			layered: mainWindow.getComputedStyle(label.element.querySelector<HTMLElement>('.monaco-file-icon')!).display,
		}, { fullMask: true, layered: 'none' });
	});

	test('a standalone file icon shares its size and placement with the foreground mask', async () => {
		const { container, stylesheet } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		container.style.fontSize = '13px';
		const standalone = append(container, $('span.file-icon.monaco-file-icon-wrapper'));
		const icon = append(standalone, $('span.monaco-file-icon', { 'aria-hidden': 'true' }));
		const base = mainWindow.getComputedStyle(icon);
		const mask = mainWindow.getComputedStyle(icon, '::before');
		assert.deepStrictEqual({
			display: base.display,
			size: [base.width, base.height],
			image: [base.backgroundSize.replace(/ auto$/, ''), base.backgroundPosition],
			mask: [mask.maskSize.replace(/ auto$/, ''), mask.maskPosition],
		}, { display: 'inline-block', size: ['16px', '16px'], image: ['16px', '0% 50%'], mask: ['16px', '0% 50%'] });

		stylesheet.textContent += '.compact-icon > .monaco-file-icon { width: 12px; height: 12px; background-size: 12px; background-position: center; --file-icon-mask-size: 12px; --file-icon-mask-position: center; }';
		standalone.classList.add('compact-icon');
		assert.deepStrictEqual({
			display: base.display,
			size: [base.width, base.height],
			image: [base.backgroundSize.replace(/ auto$/, ''), base.backgroundPosition],
			mask: [mask.maskSize.replace(/ auto$/, ''), mask.maskPosition],
		}, { display: 'inline-block', size: ['12px', '12px'], image: ['12px', '50% 50%'], mask: ['12px', '50% 50%'] });
	});

	test('Welcome keeps only its product icon when the file theme provides a foreground layer', async () => {
		const { container, label } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		container.classList.add('file-icons-enabled');
		append(container, $('.show-file-icons')).append(label.element);
		label.setLabel('Welcome', undefined, { extraClasses: ['file-icon', 'vscode_getting_started_page-name-file-icon'] });
		const product = mainWindow.getComputedStyle(label.element, '::before');
		assert.deepStrictEqual({
			product: product.content !== 'none' && product.backgroundImage.includes('code-icon.svg'),
			mask: product.maskImage,
			layer: mainWindow.getComputedStyle(label.element.querySelector<HTMLElement>('.monaco-file-icon')!).display,
		}, { product: true, mask: 'none', layer: 'none' });
	});

	test('attachment foreground layers use compact artwork without adding a second gap', async () => {
		const { container, label } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		container.classList.add('monaco-workbench');
		container.style.setProperty('--vscode-codiconFontSize-compact', '12px');
		const session = append(container, $('.interactive-session'));
		const context = append(session, $('.chat-attached-context'));
		append(context, $('.chat-attached-context-attachment.show-file-icons')).append(label.element);
		label.setLabel('file', undefined, { extraClasses: ['file-icon'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const base = mainWindow.getComputedStyle(icon);
		const mask = mainWindow.getComputedStyle(icon, '::before');
		assert.deepStrictEqual({
			size: [base.width, base.height],
			margin: base.marginRight,
			alignment: base.alignSelf,
			gap: mainWindow.getComputedStyle(label.element).columnGap,
			image: [base.backgroundSize, base.backgroundPosition],
			mask: [mask.maskSize, mask.maskPosition],
		}, { size: ['12px', '12px'], margin: '0px', alignment: 'center', gap: '4px', image: ['contain', '50% 50%'], mask: ['contain', '50% 50%'] });
	});

	test('standalone consumers keep base artwork while chat wrappers render a compact foreground layer', async () => {
		const { container } = await renderTheme({
			iconDefinitions: { mixed: { iconPath: './color.svg', iconMaskPath: './neutral.svg' } },
			file: 'mixed',
			showLanguageModeIcons: false,
		});
		const standalone = append(container, $('span.file-icon'));
		const fallback = mainWindow.getComputedStyle(standalone, '::before');
		const states = ['chat-inline-anchor-widget', 'chat-codeblock-pill-widget'].map(className => {
			const pill = append(container, $(`span.${className}.show-file-icons`));
			pill.style.fontSize = '14px';
			const host = append(pill, $('span.icon.file-icon.monaco-file-icon-wrapper', { 'aria-hidden': 'true' }));
			const icon = append(host, $('span.monaco-file-icon'));
			const base = mainWindow.getComputedStyle(icon);
			const mask = mainWindow.getComputedStyle(icon, '::before');
			return {
				display: base.display,
				image: base.backgroundImage.includes('color.svg'),
				mask: mask.maskImage.includes('neutral.svg'),
				compactSize: [base.width, base.height].every(size => Math.abs(parseFloat(size) - 12.6) < 0.02),
				artwork: [base.backgroundSize, mask.maskSize],
				legacyContent: mainWindow.getComputedStyle(host, '::before').content,
			};
		});
		assert.deepStrictEqual({
			fallback: { content: fallback.content, image: fallback.backgroundImage.includes('color.svg') },
			states,
		}, {
			fallback: { content: '"\u2001"', image: true },
			states: Array(2).fill({ display: 'inline-block', image: true, mask: true, compactSize: true, artwork: ['contain', 'contain'], legacyContent: 'none' }),
		});
	});

	test('expanding a folder replaces its foreground layer with the expanded image', async () => {
		const { container, label } = await renderTheme({
			iconDefinitions: { masked: { iconMaskPath: './neutral.svg' }, image: { iconPath: './color.svg' } },
			folder: 'masked',
			folderExpanded: 'image',
			showLanguageModeIcons: false,
		});
		const twistie = append(container, $('.monaco-tl-twistie.collapsible.collapsed'));
		const contents = append(container, $('.monaco-tl-contents'));
		contents.append(label.element);
		label.setLabel('folder', undefined, { extraClasses: ['folder-icon'] });
		const icon = label.element.querySelector<HTMLElement>('.monaco-file-icon')!;
		const collapsed = mainWindow.getComputedStyle(icon).display;
		twistie.classList.remove('collapsed');
		assert.deepStrictEqual({
			collapsed,
			expanded: mainWindow.getComputedStyle(icon).display,
			expandedImage: mainWindow.getComputedStyle(label.element, '::before').backgroundImage.includes('color.svg'),
		}, { collapsed: 'block', expanded: 'none', expandedImage: true });
	});
});
