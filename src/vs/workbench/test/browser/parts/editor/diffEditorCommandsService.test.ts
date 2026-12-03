/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodeEditor, IDiffEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorType } from '../../../../../editor/common/editorCommon.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ITextResourceConfigurationService } from '../../../../../editor/common/services/textResourceConfiguration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { DiffEditorCommandsService, FocusTextDiffEditorMode, type IDiffEditorChangeNavigator } from '../../../../browser/parts/editor/diffEditorCommandsService.js';
import { TextDiffEditor } from '../../../../browser/parts/editor/textDiffEditor.js';
import { DiffEditorInput } from '../../../../common/editor/diffEditorInput.js';
import { IEditorPane, IVisibleEditorPane } from '../../../../common/editor.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';

suite('DiffEditorCommandsService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	interface IWrite { readonly resource: URI | undefined; readonly key: string; readonly value: unknown }

	function createModifiedEditor(model: ITextModel | undefined, hasFocus: boolean): ICodeEditor {
		return new class extends mock<ICodeEditor>() {
			override getModel() { return model ?? null; }
			override focus() { focusCalls.push('modified'); }
			override hasTextFocus() { return false; }
			override hasWidgetFocus() { return hasFocus; }
		};
	}

	function createOriginalEditor(hasFocus: boolean): ICodeEditor {
		return new class extends mock<ICodeEditor>() {
			override focus() { focusCalls.push('original'); }
			override hasTextFocus() { return hasFocus; }
			override hasWidgetFocus() { return hasFocus; }
		};
	}

	let focusCalls: string[] = [];
	let goToDiffCalls: Array<'next' | 'previous'> = [];
	let resetWidthBasedLayoutCalls = 0;

	function createDiffEditorControl(model: ITextModel | undefined, originalFocused: boolean, modifiedFocused: boolean, calls: Array<'next' | 'previous'> = goToDiffCalls): IDiffEditor {
		return new class extends mock<IDiffEditor>() {
			override getEditorType() { return EditorType.IDiffEditor; }
			override getOriginalEditor() { return createOriginalEditor(originalFocused); }
			override getModifiedEditor() { return createModifiedEditor(model, modifiedFocused); }
			override goToDiff(target: 'next' | 'previous') { calls.push(target); }
			override resetWidthBasedLayout(): void { resetWidthBasedLayoutCalls++; }
		};
	}

	function createTextDiffEditor(control: IDiffEditor | undefined): TextDiffEditor {
		const editor = Object.create(TextDiffEditor.prototype) as TextDiffEditor;
		(editor as unknown as { getControl(): IDiffEditor | undefined }).getControl = () => control;
		return editor;
	}

	function createDiffEditorInput(modified: IDiffEditorChangeNavigator, primaryResource?: URI): DiffEditorInput {
		const input = Object.create(DiffEditorInput.prototype) as DiffEditorInput;
		Object.defineProperty(input, 'modified', { value: modified });
		if (primaryResource) {
			Object.defineProperty(input, 'primary', { value: { resource: primaryResource } });
		}
		return input;
	}

	function createVisibleTextDiffEditor(control: IDiffEditor | undefined, input: DiffEditorInput, groupId: number): TextDiffEditor & IVisibleEditorPane {
		const editor = Object.create(TextDiffEditor.prototype) as TextDiffEditor & IVisibleEditorPane;
		Object.defineProperties(editor, {
			getControl: { value: () => control },
			group: { value: { id: groupId } as IVisibleEditorPane['group'] },
			input: { value: input }
		});
		return editor;
	}

	function createEditorPane(input: DiffEditorInput, groupId: number): IVisibleEditorPane {
		return new class extends mock<IVisibleEditorPane>() {
			override get group() { return { id: groupId } as IVisibleEditorPane['group']; }
			override get input() { return input; }
		};
	}

	function createService(activeEditorPane: IEditorPane | undefined, visibleEditorPanes: readonly IVisibleEditorPane[] = [], activeEditor: IEditorService['activeEditor'] = undefined): { service: DiffEditorCommandsService; resourceWrites: IWrite[] } {
		const resourceWrites: IWrite[] = [];

		const editorService = new class extends mock<IEditorService>() {
			override get activeEditorPane() { return activeEditorPane as IVisibleEditorPane | undefined; }
			override get activeEditor() { return activeEditor; }
			override get visibleEditorPanes() { return [...visibleEditorPanes]; }
			override get visibleEditors() { return []; }
		};
		const textResourceConfigurationService = new class extends mock<ITextResourceConfigurationService>() {
			override getValue<T>(): T { return true as unknown as T; }
			override updateValue(resource: URI | undefined, key: string, value: unknown): Promise<void> {
				resourceWrites.push({ resource, key, value });
				return Promise.resolve();
			}
		};
		const contextKeyService = new class extends mock<IContextKeyService>() {
			override getContextKeyValue<T>(): T | undefined { return undefined; }
		};

		const service = new DiffEditorCommandsService(editorService, textResourceConfigurationService, contextKeyService);
		return { service, resourceWrites };
	}

	setup(() => {
		focusCalls = [];
		goToDiffCalls = [];
		resetWidthBasedLayoutCalls = 0;
	});

	test('navigateInDiffEditor goes to the next/previous change of the active text diff editor', () => {
		const control = createDiffEditorControl(undefined, false, false);
		const { service } = createService(createTextDiffEditor(control));

		service.navigateInDiffEditor([], true);
		service.navigateInDiffEditor([], false);

		assert.deepStrictEqual(goToDiffCalls, ['next', 'previous']);
	});

	test('navigateInDiffEditor forwards to an active custom editor diff that can navigate', () => {
		const navigateCalls: boolean[] = [];
		const modified: IDiffEditorChangeNavigator = {
			async navigateToChange(next) {
				navigateCalls.push(next);
			}
		};
		const { service } = createService(undefined, [], createDiffEditorInput(modified));

		service.navigateInDiffEditor([], true);
		service.navigateInDiffEditor([], false);

		assert.deepStrictEqual(navigateCalls, [true, false]);
	});

	test('navigateInDiffEditor prefers the active text diff editor over a custom diff navigator', () => {
		const navigateCalls: boolean[] = [];
		const modified: IDiffEditorChangeNavigator = {
			async navigateToChange(next) {
				navigateCalls.push(next);
			}
		};
		const control = createDiffEditorControl(undefined, false, false);
		const { service } = createService(createTextDiffEditor(control), [], createDiffEditorInput(modified));

		service.navigateInDiffEditor([], true);

		assert.deepStrictEqual({ goToDiffCalls, navigateCalls }, {
			goToDiffCalls: ['next'],
			navigateCalls: []
		});
	});

	test('navigateInDiffEditor prefers the active custom diff over an inactive text diff in another group', () => {
		const navigateCalls: boolean[] = [];
		const modified: IDiffEditorChangeNavigator = {
			async navigateToChange(next) {
				navigateCalls.push(next);
			}
		};
		const activeInput = createDiffEditorInput(modified);
		const activePane = createEditorPane(activeInput, 2);
		const inactiveTextDiffInput = createDiffEditorInput({ async navigateToChange() { } });
		const inactiveTextDiff = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false), inactiveTextDiffInput, 1);
		const { service } = createService(activePane, [inactiveTextDiff], activeInput);

		service.navigateInDiffEditor([], true);

		assert.deepStrictEqual({ navigateCalls, goToDiffCalls }, {
			navigateCalls: [true],
			goToDiffCalls: []
		});
	});

	test('navigateInDiffEditor targets the custom diff in the editor commands context', () => {
		const activeNavigationCalls: boolean[] = [];
		const targetNavigationCalls: boolean[] = [];
		const activeInput = createDiffEditorInput({
			async navigateToChange(next) {
				activeNavigationCalls.push(next);
			}
		});
		const targetInput = createDiffEditorInput({
			async navigateToChange(next) {
				targetNavigationCalls.push(next);
			}
		});
		const activePane = createEditorPane(activeInput, 1);
		const targetPane = createEditorPane(targetInput, 2);
		const { service } = createService(activePane, [targetPane], activeInput);

		service.navigateInDiffEditor([{ groupId: 2 }], true);

		assert.deepStrictEqual({ activeNavigationCalls, targetNavigationCalls }, {
			activeNavigationCalls: [],
			targetNavigationCalls: [true]
		});
	});

	test('navigateInDiffEditor routes a resource to its matching visible text diff', () => {
		const resourceA = URI.file('/a.md');
		const resourceB = URI.file('/b.md');
		const activeCalls: Array<'next' | 'previous'> = [];
		const targetCalls: Array<'next' | 'previous'> = [];
		const activeInput = createDiffEditorInput({ async navigateToChange() { } }, resourceA);
		const targetInput = createDiffEditorInput({ async navigateToChange() { } }, resourceB);
		const activeEditor = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false, activeCalls), activeInput, 1);
		const targetEditor = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false, targetCalls), targetInput, 2);
		const { service } = createService(activeEditor, [targetEditor], activeInput);

		service.navigateInDiffEditor([resourceB], true);

		assert.deepStrictEqual({ activeCalls, targetCalls }, {
			activeCalls: [],
			targetCalls: ['next']
		});
	});

	test('navigateInDiffEditor routes a resource to a visible text diff before the active custom diff', () => {
		const resourceA = URI.file('/a.md');
		const resourceB = URI.file('/b.md');
		const customNavigationCalls: boolean[] = [];
		const targetCalls: Array<'next' | 'previous'> = [];
		const activeModified = {
			resource: resourceA,
			async navigateToChange(next: boolean) {
				customNavigationCalls.push(next);
			}
		};
		const activeInput = createDiffEditorInput(activeModified, resourceA);
		const targetInput = createDiffEditorInput({ async navigateToChange() { } }, resourceB);
		const activePane = createEditorPane(activeInput, 1);
		const targetEditor = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false, targetCalls), targetInput, 2);
		const { service } = createService(activePane, [targetEditor], activeInput);

		service.navigateInDiffEditor([resourceB], true);

		assert.deepStrictEqual({ customNavigationCalls, targetCalls }, {
			customNavigationCalls: [],
			targetCalls: ['next']
		});
	});

	test('navigateInDiffEditor routes a resource to a visible custom diff', () => {
		const resourceA = URI.file('/a.md');
		const resourceB = URI.file('/b.md');
		const activeCalls: Array<'next' | 'previous'> = [];
		const customNavigationCalls: boolean[] = [];
		const activeInput = createDiffEditorInput({ async navigateToChange() { } }, resourceA);
		const activeEditor = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false, activeCalls), activeInput, 1);
		const modified = {
			resource: resourceB,
			async navigateToChange(next: boolean) {
				customNavigationCalls.push(next);
			}
		};
		const customInput = createDiffEditorInput(modified, resourceB);
		const customPane = createEditorPane(customInput, 2);
		const { service } = createService(activeEditor, [customPane], activeInput);

		service.navigateInDiffEditor([resourceB], true);

		assert.deepStrictEqual({ activeCalls, customNavigationCalls }, {
			activeCalls: [],
			customNavigationCalls: [true]
		});
	});

	test('navigateInDiffEditor prefers the context group custom diff for a shared resource', () => {
		const resource = URI.file('/shared.md');
		const group1Calls: Array<'next' | 'previous'> = [];
		const group2NavigationCalls: boolean[] = [];
		const group1Input = createDiffEditorInput({ async navigateToChange() { } }, resource);
		const group1TextDiff = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false, group1Calls), group1Input, 1);
		const group2Modified = {
			resource,
			async navigateToChange(next: boolean) {
				group2NavigationCalls.push(next);
			}
		};
		const group2Input = createDiffEditorInput(group2Modified, resource);
		const group2Pane = createEditorPane(group2Input, 2);
		const { service } = createService(group1TextDiff, [group2Pane], group1Input);

		service.navigateInDiffEditor([resource, { groupId: 2 }], true);

		assert.deepStrictEqual({ group1Calls, group2NavigationCalls }, {
			group1Calls: [],
			group2NavigationCalls: [true]
		});
	});

	test('navigateInDiffEditor prefers the context group text diff for a shared resource', () => {
		const resource = URI.file('/shared.md');
		const group1Calls: Array<'next' | 'previous'> = [];
		const group2NavigationCalls: boolean[] = [];
		const group1Input = createDiffEditorInput({ async navigateToChange() { } }, resource);
		const group1TextDiff = createVisibleTextDiffEditor(createDiffEditorControl(undefined, false, false, group1Calls), group1Input, 1);
		const group2Modified = {
			resource,
			async navigateToChange(next: boolean) {
				group2NavigationCalls.push(next);
			}
		};
		const group2Input = createDiffEditorInput(group2Modified, resource);
		const group2Pane = createEditorPane(group2Input, 2);
		const { service } = createService(group2Pane, [group1TextDiff], group2Input);

		service.navigateInDiffEditor([resource, { groupId: 1 }], true);

		assert.deepStrictEqual({ group1Calls, group2NavigationCalls }, {
			group1Calls: ['next'],
			group2NavigationCalls: []
		});
	});

	test('navigateInDiffEditor is a no-op when there is no active text diff editor', () => {
		const { service } = createService(undefined);

		service.navigateInDiffEditor([], true);

		assert.deepStrictEqual(goToDiffCalls, []);
	});

	test('focusInDiffEditor focuses the requested side', () => {
		const control = createDiffEditorControl(undefined, false, false);
		const { service } = createService(createTextDiffEditor(control));

		service.focusInDiffEditor([], FocusTextDiffEditorMode.Original);
		service.focusInDiffEditor([], FocusTextDiffEditorMode.Modified);

		assert.deepStrictEqual(focusCalls, ['original', 'modified']);
	});

	test('focusInDiffEditor toggle focuses the other side', () => {
		const modifiedFocusedControl = createDiffEditorControl(undefined, false, true);
		const { service: service1 } = createService(createTextDiffEditor(modifiedFocusedControl));
		service1.focusInDiffEditor([], FocusTextDiffEditorMode.Toggle);
		assert.deepStrictEqual(focusCalls, ['original']);

		focusCalls = [];

		const originalFocusedControl = createDiffEditorControl(undefined, false, false);
		const { service: service2 } = createService(createTextDiffEditor(originalFocusedControl));
		service2.focusInDiffEditor([], FocusTextDiffEditorMode.Toggle);
		assert.deepStrictEqual(focusCalls, ['modified']);
	});

	test('toggleDiffIgnoreTrimWhitespace flips the setting for the modified side model', async () => {
		const model = { uri: URI.file('/foo.txt') } as ITextModel;
		const control = createDiffEditorControl(model, false, false);
		const { service, resourceWrites } = createService(createTextDiffEditor(control));

		await service.toggleDiffIgnoreTrimWhitespace([]);

		assert.deepStrictEqual(resourceWrites, [{ resource: model.uri, key: 'diffEditor.ignoreTrimWhitespace', value: false }]);
	});

	test('toggleDiffIgnoreTrimWhitespace is a no-op when there is no modified model', async () => {
		const control = createDiffEditorControl(undefined, false, false);
		const { service, resourceWrites } = createService(createTextDiffEditor(control));

		await service.toggleDiffIgnoreTrimWhitespace([]);

		assert.deepStrictEqual(resourceWrites, []);
	});

	test('sets explicit and automatic diff view modes', async () => {
		const model = { uri: URI.file('/foo.txt') } as ITextModel;
		const control = createDiffEditorControl(model, false, false);
		const { service, resourceWrites } = createService(createTextDiffEditor(control));

		await service.setViewMode([], 'inline');
		await service.setViewMode([], 'sideBySide');
		await service.setViewMode([], 'automatic');

		assert.deepStrictEqual({
			resourceWrites,
			resetWidthBasedLayoutCalls,
		}, {
			resourceWrites: [
				{ resource: model.uri, key: 'diffEditor.renderSideBySide', value: false },
				{ resource: model.uri, key: 'diffEditor.renderSideBySide', value: true },
				{ resource: model.uri, key: 'diffEditor.useInlineViewWhenSpaceIsLimited', value: false },
				{ resource: model.uri, key: 'diffEditor.renderSideBySide', value: true },
				{ resource: model.uri, key: 'diffEditor.useInlineViewWhenSpaceIsLimited', value: true },
			],
			resetWidthBasedLayoutCalls: 1,
		});
	});

	test('sets the view mode for a multi-diff editor pane and resets all embedded layouts', async () => {
		const model = { uri: URI.file('/foo.txt') } as ITextModel;
		const control = createDiffEditorControl(model, false, false);
		let resetAllCalls = 0;
		const pane = new class extends mock<IEditorPane>() {
			override getControl() { return control; }
			resetDiffEditorWidthBasedLayout(): void { resetAllCalls++; }
		};
		const { service, resourceWrites } = createService(pane);

		await service.setViewMode([], 'automatic');

		assert.deepStrictEqual({
			resourceWrites,
			resetAllCalls,
			resetActiveControlCalls: resetWidthBasedLayoutCalls,
		}, {
			resourceWrites: [
				{ resource: model.uri, key: 'diffEditor.renderSideBySide', value: true },
				{ resource: model.uri, key: 'diffEditor.useInlineViewWhenSpaceIsLimited', value: true },
			],
			resetAllCalls: 1,
			resetActiveControlCalls: 0,
		});
	});

	test('sets and toggles the view mode of an active editor that lays out its diffs by its own view mode, not the diff editor settings, unless a resource is targeted', async () => {
		const model = { uri: URI.file('/foo.txt') } as ITextModel;
		const control = createDiffEditorControl(model, false, false);
		const calls: string[] = [];
		const pane = new class extends mock<IEditorPane>() {
			override getControl() { return control; }
			setDiffEditorViewMode(mode: string): void { calls.push(`set:${mode}`); }
			toggleDiffEditorRenderSideBySide(): void { calls.push('toggle'); }
		};
		const { service, resourceWrites } = createService(pane);

		await service.setViewMode([], 'inline');
		await service.toggleRenderSideBySide([]);
		await service.setViewMode([model.uri], 'sideBySide');

		assert.deepStrictEqual({ calls, resourceWrites }, {
			calls: ['set:inline', 'toggle'],
			resourceWrites: [
				{ resource: model.uri, key: 'diffEditor.renderSideBySide', value: true },
				{ resource: model.uri, key: 'diffEditor.useInlineViewWhenSpaceIsLimited', value: false },
			],
		});
	});

	test('sets the view mode of the editor of the group a view mode command is invoked from, though another editor is active', async () => {
		const model = { uri: URI.file('/foo.txt') } as ITextModel;
		const calls: string[] = [];
		const owner = new class extends mock<IVisibleEditorPane>() {
			override get group() { return { id: 2 } as IVisibleEditorPane['group']; }
			setDiffEditorViewMode(mode: string): void { calls.push(`set:${mode}`); }
			toggleDiffEditorRenderSideBySide(): void { calls.push('toggle'); }
		};
		const { service, resourceWrites } = createService(createTextDiffEditor(createDiffEditorControl(model, false, false)), [owner]);

		await service.setViewMode([{ groupId: 2 }], 'inline');
		await service.toggleRenderSideBySide([undefined, { groupId: 2 }]);

		assert.deepStrictEqual({ calls, resourceWrites }, { calls: ['set:inline', 'toggle'], resourceWrites: [] });
	});
});
