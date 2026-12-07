/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { ISelection } from '../../../../../editor/common/core/selection.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { IOutlineModelService } from '../../../../../editor/contrib/documentSymbols/browser/outlineModel.js';
import { IGotoSymbolQuickAccessProviderOptions, IGotoSymbolQuickPickItem } from '../../../../../editor/contrib/quickAccess/browser/gotoSymbolQuickAccess.js';
import { IQuickAccessTextEditorContext } from '../../../../../editor/contrib/quickAccess/browser/editorNavigationQuickAccess.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IKeyMods, IQuickPick, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVisibleEditorPane } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService, PreferredGroup, SIDE_GROUP } from '../../../../services/editor/common/editorService.js';
import { IOutline, IOutlineListConfig, IOutlineService, OutlineChangeEvent } from '../../../../services/outline/browser/outline.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { GotoSymbolQuickAccessProvider } from '../../browser/quickaccess/gotoSymbolQuickAccess.js';

class TestGotoSymbolQuickAccessProvider extends GotoSymbolQuickAccessProvider {

	get openSideBySideDirection(): IGotoSymbolQuickAccessProviderOptions['openSideBySideDirection'] {
		return this.options.openSideBySideDirection;
	}

	gotoSymbol(context: IQuickAccessTextEditorContext, options: { range: IRange; keyMods: IKeyMods; forceSideBySide?: boolean }): void {
		this.gotoLocation(context, options);
	}

	pickWithoutTextEditor(picker: IQuickPick<IGotoSymbolQuickPickItem, { useSeparators: true }>) {
		return this.provideWithoutTextEditor(picker);
	}
}

suite('GotoSymbolQuickAccessProvider', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createProvider(supportsSplitting: boolean, outlineService: IOutlineService = new class extends mock<IOutlineService>() { }) {
		const openedEditorGroups: Array<PreferredGroup | undefined> = [];
		const selections: Array<IRange | ISelection> = [];

		const activeEditor = new class extends mock<EditorInput>() {
			override readonly typeId = 'testEditorInput';
			override readonly resource = undefined;
		};
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidActiveEditorChange = Event.None;
			override readonly activeEditor = activeEditor;
			override readonly activeEditorPane = new class extends mock<IVisibleEditorPane>() { };
			override async openEditor(_editor: unknown, _options?: unknown, group?: PreferredGroup) {
				openedEditorGroups.push(group);
				return undefined;
			}
		};
		const editorGroupService = new class extends mock<IEditorGroupsService>() {
			override readonly supportsSplitting = supportsSplitting;
		};
		const configurationService = new TestConfigurationService({ workbench: { editor: { openSideBySideDirection: 'right' } } });

		const provider = new TestGotoSymbolQuickAccessProvider(
			editorService,
			configurationService,
			new class extends mock<ILanguageFeaturesService>() { },
			outlineService,
			new class extends mock<IOutlineModelService>() { },
			new class extends mock<IChatWidgetService>() { },
			editorGroupService,
		);

		const editor = new class extends mock<ICodeEditor>() {
			override setSelection(selection: IRange | ISelection) { selections.push(selection); }
			override revealRangeInCenter() { }
			override focus() { }
			override getModel() { return null; }
		};

		return { provider, editor, openedEditorGroups, selections };
	}

	test('offers and opens to the side when the editor part supports splitting', () => {
		const { provider, editor, openedEditorGroups, selections } = createProvider(true);
		const range = new Range(2, 1, 2, 5);

		provider.gotoSymbol({ editor }, { range, keyMods: { ctrlCmd: false, alt: false, shift: false }, forceSideBySide: true });

		assert.deepStrictEqual({
			openSideBySideDirection: provider.openSideBySideDirection?.(),
			openedEditorGroups,
			selections
		}, {
			openSideBySideDirection: 'right',
			openedEditorGroups: [SIDE_GROUP],
			selections: []
		});
	});

	test('does not offer or open to the side when the editor part does not support splitting', () => {
		const { provider, editor, openedEditorGroups, selections } = createProvider(false);
		const range = new Range(2, 1, 2, 5);

		provider.gotoSymbol({ editor }, { range, keyMods: { ctrlCmd: false, alt: true, shift: false }, forceSideBySide: true });

		assert.deepStrictEqual({
			openSideBySideDirection: provider.openSideBySideDirection?.(),
			openedEditorGroups,
			selections
		}, {
			openSideBySideDirection: undefined,
			openedEditorGroups: [],
			selections: [range]
		});
	});

	test('shows the symbols of an outline of another editor once it has some, with the same filter, and then no longer rebuilds the picks', async () => {
		let labels: string[] = [];
		const changed = store.add(new Emitter<OutlineChangeEvent>());
		const outline = new class extends mock<IOutline<string>>() {
			override readonly onDidChange = changed.event;
			override get isEmpty() { return labels.length === 0; }
			override readonly config = new class extends mock<IOutlineListConfig<string>>() {
				override readonly quickPickDataSource = { getQuickPickElements: () => labels.map(label => ({ element: label, label })) };
			};
			override captureViewState() { return Disposable.None; }
			override dispose() { }
		};
		const { provider } = createProvider(true, new class extends mock<IOutlineService>() {
			override canCreateOutline() { return true; }
			override async createOutline() { return outline; }
		});
		const picker = new class extends mock<IQuickPick<IGotoSymbolQuickPickItem, { useSeparators: true }>>() {
			override value = '@M';
			override items: readonly (IGotoSymbolQuickPickItem | IQuickPickSeparator)[] = [];
			override selectedItems: readonly IGotoSymbolQuickPickItem[] = [];
			override readonly onDidAccept = Event.None;
			override readonly onDidChangeValue = Event.None;
			override readonly onDidChangeActive = Event.None;
		};
		const disposable = provider.pickWithoutTextEditor(picker);
		await timeout(0);
		const loading = { items: picker.items.map(item => item.label), ariaLabel: picker.ariaLabel };
		// The editor finishes loading
		labels = ['Introduction', 'Methods'];
		changed.fire({});
		const loaded = { items: picker.items.map(item => item.label), ariaLabel: picker.ariaLabel };
		labels = ['Measures', 'Methods'];
		changed.fire({});
		assert.deepStrictEqual({ loading, loaded, later: picker.items.map(item => item.label) }, {
			loading: { items: ['No matching entries'], ariaLabel: 'No matching entries' },
			loaded: { items: ['Methods'], ariaLabel: undefined },
			later: ['Methods'],
		});
		disposable.dispose();
	});
});