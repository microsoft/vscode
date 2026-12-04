/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { getIconClasses, getIconClassesForLanguageId } from '../../../../../editor/common/services/getIconClasses.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { FileKind } from '../../../../../platform/files/common/files.js';
import { ComponentFixtureContext, defineComponentFixture, defineThemedFixtureGroup } from '../fixtureUtils.js';

interface FileIconThemeDocument {
	readonly iconDefinitions: Record<string, { readonly iconPath?: string; readonly iconMaskPath?: string }>;
	readonly file?: string;
	readonly folder?: string;
	readonly folderExpanded?: string;
	readonly rootFolder?: string;
	readonly rootFolderExpanded?: string;
	readonly fileNames?: Record<string, string>;
	readonly fileExtensions?: Record<string, string>;
	readonly languageIds?: Record<string, string>;
	readonly folderNames?: Record<string, string>;
	readonly folderNamesExpanded?: Record<string, string>;
	readonly rootFolderNames?: Record<string, string>;
	readonly rootFolderNamesExpanded?: Record<string, string>;
}

interface IconExample {
	readonly classes: string[];
	readonly expanded?: boolean;
}

async function renderModernIcons({ container, disposableStore }: ComponentFixtureContext, colored: boolean): Promise<void> {
	const themeUrl = new URL(`./extensions/theme-modern-icons/fileicons/vscode-modern${colored ? '-color' : ''}-icons-icon-theme.json`, document.baseURI);
	const response = await fetch(themeUrl);
	if (!response.ok) {
		throw new Error(`Failed to load icon theme ${themeUrl}: ${response.status} ${response.statusText}`);
	}
	const theme: FileIconThemeDocument = await response.json();
	const definitions = Object.keys(theme.iconDefinitions).sort();

	const modelService = new class extends mock<IModelService>() {
		override getModel() { return null; }
	};
	const languageService = new class extends mock<ILanguageService>() {
		override guessLanguageIdByFilepathOrFirstLine() { return null; }
	};
	const examples = new Map<string, IconExample>();
	const addExample = (id: string | undefined, example: IconExample) => {
		if (id && !examples.has(id)) {
			examples.set(id, example);
		}
	};
	const addAssociations = (associations: Record<string, string> | undefined, createExample: (name: string) => IconExample) => {
		for (const [name, id] of Object.entries(associations ?? {})) {
			if (!examples.has(id)) {
				examples.set(id, createExample(name));
			}
		}
	};
	const resourceExample = (name: string, fileKind: FileKind, expanded = false): IconExample => ({
		classes: getIconClasses(modelService, languageService, URI.file(`/icons/${name}`), fileKind),
		expanded,
	});

	addExample(theme.file, { classes: ['file-icon'] });
	addExample(theme.folder, { classes: ['folder-icon'] });
	addExample(theme.folderExpanded, { classes: ['folder-icon'], expanded: true });
	addExample(theme.rootFolder, { classes: ['rootfolder-icon'] });
	addExample(theme.rootFolderExpanded, { classes: ['rootfolder-icon'], expanded: true });
	addAssociations(theme.fileNames, name => resourceExample(name, FileKind.FILE));
	addAssociations(theme.fileExtensions, extension => resourceExample(`file.${extension}`, FileKind.FILE));
	addAssociations(theme.languageIds, language => ({ classes: getIconClassesForLanguageId(language) }));
	addAssociations(theme.folderNames, name => resourceExample(name, FileKind.FOLDER));
	addAssociations(theme.folderNamesExpanded, name => resourceExample(name, FileKind.FOLDER, true));
	addAssociations(theme.rootFolderNames, name => resourceExample(name, FileKind.ROOT_FOLDER));
	addAssociations(theme.rootFolderNamesExpanded, name => resourceExample(name, FileKind.ROOT_FOLDER, true));

	container.classList.add('show-file-icons');
	container.style.width = '680px';
	container.style.padding = 'var(--vscode-spacing-size160)';
	container.style.backgroundColor = 'var(--vscode-sideBar-background)';
	container.style.color = 'var(--vscode-sideBar-foreground, var(--vscode-foreground))';
	container.style.fontSize = 'var(--vscode-fontSize-body1)';

	const heading = append(container, $('h2'));
	heading.textContent = `Modern${colored ? ' (Color)' : ''} file icons (${definitions.length})`;
	heading.style.fontSize = 'var(--vscode-fontSize-body1)';
	heading.style.margin = '0 0 var(--vscode-spacing-size160)';

	const definitionsHeading = append(container, $('h3'));
	definitionsHeading.textContent = 'All icon definitions';
	definitionsHeading.style.fontSize = 'var(--vscode-fontSize-body1)';
	definitionsHeading.style.margin = '0 0 var(--vscode-spacing-size80)';

	const list = append(container, $('ul'));
	list.style.display = 'grid';
	list.style.gridTemplateColumns = 'repeat(4, minmax(0, 1fr))';
	list.style.gap = 'var(--vscode-spacing-size80) var(--vscode-spacing-size120)';
	list.style.listStyle = 'none';
	list.style.margin = '0';
	list.style.padding = '0';

	for (const id of definitions) {
		const example = examples.get(id);
		if (!example) {
			throw new Error(`No file icon association found for ${id}`);
		}

		const item = append(list, $('li'));
		item.dataset.iconDefinitionId = id;
		item.style.minWidth = '0';
		if (example.expanded) {
			const twistie = append(item, $('.monaco-tl-twistie.collapsible', { 'aria-hidden': 'true' }));
			twistie.style.position = 'absolute';
			twistie.style.visibility = 'hidden';
		}
		const contents = append(item, $('.monaco-tl-contents'));
		const label = disposableStore.add(new IconLabel(contents));
		const name = id.replace(/^_/, '').replaceAll('_', ' ').replace(/(?<first>[a-z])(?<second>[A-Z])/g, '$<first> $<second>').toLowerCase();
		label.setLabel(name, undefined, { extraClasses: example.classes });
	}

	const imagePaths = new Set(Object.values(theme.iconDefinitions).flatMap(definition =>
		[definition.iconPath, definition.iconMaskPath].filter((path): path is string => !!path)
	));
	await Promise.all([...imagePaths].map(async path => {
		const image = $<HTMLImageElement>('img', { src: new URL(path, themeUrl).href });
		await image.decode();
	}));
}

export default defineThemedFixtureGroup({ path: 'editor/' }, {
	ModernFileIcons: defineComponentFixture({
		fileIconTheme: 'vscode-modern-icons',
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		virtualTime: { enabled: false },
		expectedVisualDescriptions: [
			'Every Modern icon is shown at file-icon size, using the foreground color and the same glyphs and coverage as the color variant.',
		],
		render: context => renderModernIcons(context, false),
	}),
	ModernColorFileIcons: defineComponentFixture({
		fileIconTheme: 'vscode-modern-color-icons',
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		virtualTime: { enabled: false },
		expectedVisualDescriptions: [
			'Every Modern (Color) icon is shown at file-icon size, with matching monochrome glyphs, brand tints, CSS and JavaScript logos, and theme-reactive neutral details.',
		],
		render: context => renderModernIcons(context, true),
	}),
});
