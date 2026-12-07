/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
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
import { IKeyMods, IQuickPick, IQuickPickDidAcceptEvent, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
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

	function createProvider(supportsSplitting: boolean) {
		const openedEditorGroups: Array<PreferredGroup | undefined> = [];
		const selections: Array<IRange | ISelection> = [];

		const activeEditor = new class extends mock<EditorInput>() {
			override readonly typeId = 'testEditorInput';
			override readonly resource = undefined;
		};
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidActiveEditorChange = Event.None;
			override readonly activeEditor = activeEditor;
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
			new class extends mock<IOutlineService>() { },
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

	test('shows the symbols of an outline of another editor as they change', async () => {
		let elements: { readonly label: string }[] = [];
		const revealed: object[] = [];
		const changed = store.add(new Emitter<OutlineChangeEvent>());
		const accepted = store.add(new Emitter<IQuickPickDidAcceptEvent>());
		const outline = new class extends mock<IOutline<object>>() {
			override readonly onDidChange = changed.event;
			override readonly config = new class extends mock<IOutlineListConfig<object>>() {
				override readonly quickPickDataSource = { getQuickPickElements: () => elements.map(element => ({ element, label: element.label })) };
			};
			override captureViewState() { return Disposable.None; }
			override async reveal(element: object) { revealed.push(element); }
			override dispose() { }
		};
		const created = new DeferredPromise<IOutline<object>>();
		const provider = new TestGotoSymbolQuickAccessProvider(
			new class extends mock<IEditorService>() {
				override readonly onDidActiveEditorChange = Event.None;
				override readonly activeEditorPane = new class extends mock<IVisibleEditorPane>() { };
			},
			new TestConfigurationService(),
			new class extends mock<ILanguageFeaturesService>() { },
			new class extends mock<IOutlineService>() {
				override canCreateOutline() { return true; }
				override createOutline() { return created.p; }
			},
			new class extends mock<IOutlineModelService>() { },
			new class extends mock<IChatWidgetService>() { },
			new class extends mock<IEditorGroupsService>() { },
		);
		const picker = new class extends mock<IQuickPick<IGotoSymbolQuickPickItem, { useSeparators: true }>>() {
			override value = '@';
			override activeItems: readonly IGotoSymbolQuickPickItem[] = [];
			override selectedItems: readonly IGotoSymbolQuickPickItem[] = [];
			override readonly onDidAccept = accepted.event;
			override readonly onDidChangeValue = Event.None;
			override readonly onDidChangeActive = Event.None;
			private _items: readonly (IGotoSymbolQuickPickItem | IQuickPickSeparator)[] = [];
			// Like the quick pick, new items activate the first one
			override get items() { return this._items; }
			override set items(items) { this._items = items; this.activeItems = items.slice(0, 1) as IGotoSymbolQuickPickItem[]; }
			override hide() { }
		};
		const disposable = provider.pickWithoutTextEditor(picker);
		created.complete(outline);
		await created.p;
		const ariaLabels = [picker.ariaLabel];
		// The editor loads its symbols
		elements = [{ label: 'Introduction' }, { label: 'Methods' }];
		changed.fire({});
		ariaLabels.push(picker.ariaLabel);
		// Something that the picker doesn't show changes
		const items = picker.items;
		elements = [{ label: 'Introduction' }, { label: 'Methods' }];
		changed.fire({});
		const kept = picker.items === items;
		// While the second symbol is active, another label changes, a symbol is added before it, and its own label changes
		picker.activeItems = [picker.items[1] as IGotoSymbolQuickPickItem];
		const active: string[] = [];
		for (const labels of [['$(check) Introduction', 'Methods'], ['Abstract', '$(check) Introduction', 'Methods'], ['Abstract', '$(check) Introduction', '$(check) Methods']]) {
			elements = labels.map(label => ({ label }));
			changed.fire({});
			active.push(...picker.activeItems.map(item => item.label));
		}
		picker.selectedItems = picker.activeItems;
		accepted.fire({ inBackground: false });
		assert.deepStrictEqual({ ariaLabels, kept, active, revealedLatest: revealed[0] === elements[2] }, {
			ariaLabels: ['No matching entries', undefined],
			kept: true,
			active: ['Methods', 'Methods', '$(check) Methods'],
			revealedLatest: true,
		});
		disposable.dispose();
	});
});
