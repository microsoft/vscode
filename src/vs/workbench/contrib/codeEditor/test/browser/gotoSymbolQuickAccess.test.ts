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

	interface ITestElement { readonly id: string; readonly label: string; readonly description?: string }

	/**
	 * Opens Go to Symbol in Editor on an outline of another editor, and returns the picker with functions
	 * that change the elements of the outline and accept the active item.
	 */
	async function pickOutlineSymbols() {
		let elements: ITestElement[] = [];
		const revealed: ITestElement[] = [];
		const changed = store.add(new Emitter<OutlineChangeEvent>());
		const accepted = store.add(new Emitter<IQuickPickDidAcceptEvent>());
		const outline = new class extends mock<IOutline<ITestElement>>() {
			override readonly onDidChange = changed.event;
			override readonly config = new class extends mock<IOutlineListConfig<ITestElement>>() {
				override readonly quickPickDataSource = { getQuickPickElements: () => elements.map(element => ({ element, label: element.label, description: element.description })) };
				override readonly options = {
					accessibilityProvider: { getAriaLabel: (element: ITestElement) => element.label, getWidgetAriaLabel: () => '' },
					identityProvider: { getId: (element: ITestElement) => element.id },
				};
			};
			override captureViewState() { return Disposable.None; }
			override preview() { return Disposable.None; }
			override async reveal(element: ITestElement) { revealed.push(element); }
			override dispose() { }
		};
		const created = new DeferredPromise<IOutline<ITestElement>>();
		const pane = new class extends mock<IVisibleEditorPane>() { };
		const provider = new TestGotoSymbolQuickAccessProvider(
			new class extends mock<IEditorService>() {
				override readonly onDidActiveEditorChange = Event.None;
				override readonly activeEditorPane = pane;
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
			private _items: readonly (IGotoSymbolQuickPickItem | IQuickPickSeparator)[] = [];
			override value = '@';
			override activeItems: readonly IGotoSymbolQuickPickItem[] = [];
			override selectedItems: readonly IGotoSymbolQuickPickItem[] = [];
			override ariaLabel: string | undefined = undefined;
			override busy = false;
			override readonly onDidAccept = accepted.event;
			override readonly onDidChangeValue = Event.None;
			override readonly onDidChangeActive = Event.None;
			override get items() { return this._items; }
			// Like the quick pick, new items make the first one active
			override set items(items: readonly (IGotoSymbolQuickPickItem | IQuickPickSeparator)[]) {
				this._items = items;
				this.activeItems = items.slice(0, 1) as IGotoSymbolQuickPickItem[];
			}
			override hide() { }
		};
		const disposable = provider.pickWithoutTextEditor(picker);
		created.complete(outline);
		await created.p;
		return {
			picker,
			revealed,
			setElements(newElements: ITestElement[]) {
				elements = newElements;
				changed.fire({});
			},
			accept() {
				picker.selectedItems = picker.activeItems;
				accepted.fire({ inBackground: false });
			},
			dispose: () => disposable.dispose(),
		};
	}

	test('shows the symbols of an outline of another editor as they change, and keeps the active one', async () => {
		const { picker, revealed, setElements, accept, dispose } = await pickOutlineSymbols();
		const ariaLabels = [picker.ariaLabel];
		// The editor loads its symbols
		const first: ITestElement = { id: 'first', label: 'Example', description: 'Page 1' };
		const second: ITestElement = { id: 'second', label: 'Example', description: 'Page 1' };
		setElements([first, second]);
		ariaLabels.push(picker.ariaLabel);
		picker.activeItems = [picker.items[1] as IGotoSymbolQuickPickItem];
		// Only something that the picker doesn't show changes
		const items = picker.items;
		setElements([{ ...first }, { ...second }]);
		const kept = picker.items === items;
		// A symbol is added before the active one, which has the same label as another
		setElements([{ id: 'abstract', label: 'Abstract' }, first, second]);
		accept();
		assert.deepStrictEqual({ ariaLabels, kept, labels: picker.items.map(item => item.label), revealed }, {
			ariaLabels: ['No matching entries', undefined],
			kept: true,
			labels: ['Abstract', 'Example', 'Example'],
			revealed: [second],
		});
		dispose();
	});

	test('keeps the active one of symbols that share an id, like the headings of a notebook cell', async () => {
		const { picker, revealed, setElements, accept, dispose } = await pickOutlineSymbols();
		const code: ITestElement = { id: 'cell1', label: 'print()' };
		const introduction: ITestElement = { id: 'cell2', label: 'Introduction' };
		const methods: ITestElement = { id: 'cell2', label: 'Methods' };
		setElements([code, introduction, methods]);
		picker.activeItems = [picker.items[2] as IGotoSymbolQuickPickItem];
		// Another row changes, e.g. the execution state of a code cell
		setElements([{ ...code, description: 'Running' }, introduction, methods]);
		const active = picker.activeItems.map(item => item.label);
		// A heading is added before the active one in its cell
		setElements([code, { id: 'cell2', label: 'Abstract' }, introduction, methods]);
		accept();
		assert.deepStrictEqual({ active, revealed }, { active: ['Methods'], revealed: [methods] });
		dispose();
	});
});
