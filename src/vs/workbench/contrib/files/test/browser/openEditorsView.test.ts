/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { List } from '../../../../../base/browser/ui/list/listWidget.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { OpenEditor } from '../../common/files.js';
import { CloseGroupAction, SaveAllInGroupAction } from '../../browser/fileActions.js';
import { findFirstDirtyEditor, OpenEditorsView } from '../../browser/views/openEditorsView.js';
import { GroupModelChangeKind } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IGroupModelChangeEvent } from '../../../../common/editor/editorGroupModel.js';
import { IViewContainerModel, IViewDescriptor, IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { IAuxiliaryEditorPart, IEditorGroupsService, IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { DecorationsService } from '../../../../services/decorations/browser/decorationsService.js';
import { IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { CloseEditorAction, UnpinEditorAction } from '../../../../browser/parts/editor/editorActions.js';
import { TestEditorGroupsService, TestEditorGroupView, TestEditorInput, workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';

suite('Files - OpenEditorsView', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	class TestDirtyEditorInput extends TestEditorInput {
		override isDirty(): boolean {
			return true;
		}
	}

	const delegate: IListVirtualDelegate<OpenEditor> = {
		getHeight: () => 20,
		getTemplateId: () => 'openEditor'
	};
	const renderer: IListRenderer<OpenEditor, void> = {
		templateId: 'openEditor',
		renderTemplate: () => undefined,
		renderElement: () => undefined,
		disposeTemplate: () => undefined
	};

	function createList(): List<OpenEditor> {
		const editorIds = new WeakMap<object, number>();
		let editorIdPool = 0;

		return store.add(new List<OpenEditor>('OpenEditors', document.createElement('div'), delegate, [renderer], {
			identityProvider: {
				getId: openEditor => {
					let editorId = editorIds.get(openEditor.editor);
					if (editorId === undefined) {
						editorId = editorIdPool++;
						editorIds.set(openEditor.editor, editorId);
					}

					return `openeditor:${openEditor.groupId}:${editorId}`;
				}
			}
		}));
	}

	function createView(groups: TestEditorGroupView[], configurationService: TestConfigurationService, editorGroupsService = new TestEditorGroupsService(groups)) {
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, store);
		const closeEditorAction = store.add(instantiationService.createInstance(CloseEditorAction, CloseEditorAction.ID, CloseEditorAction.LABEL));
		const unpinEditorAction = store.add(instantiationService.createInstance(UnpinEditorAction, UnpinEditorAction.ID, UnpinEditorAction.LABEL));
		instantiationService.stubInstance(CloseEditorAction, closeEditorAction);
		instantiationService.stubInstance(UnpinEditorAction, unpinEditorAction);
		instantiationService.stubInstance(SaveAllInGroupAction, store.add(instantiationService.createInstance(SaveAllInGroupAction, SaveAllInGroupAction.ID, SaveAllInGroupAction.LABEL)));
		instantiationService.stubInstance(CloseGroupAction, store.add(instantiationService.createInstance(CloseGroupAction, CloseGroupAction.ID, CloseGroupAction.LABEL)));
		instantiationService.stub(IEditorGroupsService, editorGroupsService);
		const viewContainer = new class extends mock<ViewContainer>() {
			override readonly id = 'workbench.view.explorer';
		};
		instantiationService.stub(IViewDescriptorService, {
			onDidChangeLocation: Event.None,
			getViewLocationById: () => ViewContainerLocation.Sidebar,
			getViewDescriptorById: () => null,
			getViewContainerByViewId: () => viewContainer,
			getDefaultContainerById: () => viewContainer,
			getViewContainerModel: () => new class extends mock<IViewContainerModel>() {
				override readonly visibleViewDescriptors = [OpenEditorsView.ID, 'workbench.explorer.fileView'].map(id => new class extends mock<IViewDescriptor>() {
					override readonly id = id;
				}());
				override readonly onDidChangeAllViewDescriptors = Event.None;
				override readonly onDidChangeContainerInfo = Event.None;
			}
		});
		const decorations = store.add(instantiationService.createInstance(DecorationsService));
		instantiationService.stub(IDecorationsService, decorations);
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const view = store.add(instantiationService.createInstance(OpenEditorsView, { id: OpenEditorsView.ID, title: 'Open Editors' }));
		view.render();
		container.appendChild(view.element);
		return { view, decorations, closeEditorAction, unpinEditorAction };
	}

	for (const visibility of ['visible', 'visible with delayed refresh', 'visible with pending refresh', 'hidden', 'hidden with queued notification', 'hidden with pending refresh'] as const) {
		test(`released terminal editor rows do not recreate decorations (${visibility})`, async () => {
			const configurationService = new TestConfigurationService({
				files: {},
				explorer: { decorations: { colors: true, badges: true }, openEditors: { sortOrder: 'editorOrder' } }
			});
			const modelChanged = store.add(new Emitter<IGroupModelChangeEvent>());
			const group = new class extends TestEditorGroupView {
				override readonly onDidModelChange = modelChanged.event;
				override contains(editor: EditorInput): boolean {
					return this.editors.includes(editor);
				}
			}(1);
			const file = store.add(new TestEditorInput(URI.file('/surviving.txt'), 'testEditor'));
			group.editors = [file];
			group.count = 1;
			group.activeEditor = file;
			const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
			try {
				const { view, decorations } = createView([group], configurationService);
				view.setVisible(true);
				const list = Reflect.get(view, 'list') as WorkbenchList<OpenEditor | IEditorGroup>;
				list.layout(200, 400);
				await clock.runAllAsync();
				const cache = Reflect.get(decorations, '_data') as { get(resource: URI): object | undefined };
				const closedResources: URI[] = [];
				for (let i = 0; i < 3; i++) {
					const terminal = store.add(new TestEditorInput(URI.parse(`vscode-terminal:/test/${i}`), 'testEditor'));
					group.editors = [terminal, file];
					group.count = 2;
					modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_OPEN, editor: terminal });
					await clock.runAllAsync();
					assert.ok(cache.get(terminal.resource));
					const hidden = visibility.startsWith('hidden');
					if (hidden) {
						list.setSelection([0, 1]);
						view.setVisible(false);
						view.setVisible(true);
						assert.deepStrictEqual(list.getSelection(), [0, 1]);
						if (visibility === 'hidden with pending refresh') {
							view.setStructuralRefreshDelay(200);
							modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_MOVE, editor: terminal });
						}
						view.setVisible(false);
					}
					if (visibility === 'visible with delayed refresh' || visibility === 'visible with pending refresh') {
						view.setStructuralRefreshDelay(250);
						if (visibility === 'visible with pending refresh') {
							modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_MOVE, editor: terminal });
							await clock.tickAsync(50);
						}
					}
					decorations.clearCachedDecorations(terminal.resource);
					group.editors = [file];
					group.count = 1;
					modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_CLOSE, editor: terminal });
					if (visibility === 'hidden' || visibility === 'hidden with pending refresh') {
						await clock.tickAsync(100);
					}
					if (visibility === 'visible with delayed refresh' || visibility === 'visible with pending refresh') {
						await clock.tickAsync(100);
						assert.strictEqual(list.length, 2, 'structural refresh remains delayed');
						assert.strictEqual(cache.get(terminal.resource), undefined);
						list.splice(0, 1, [list.element(0)]);
						assert.strictEqual(cache.get(terminal.resource), undefined, 'rerendering pending rows does not restore closed labels');
					}
					if (hidden) {
						view.setVisible(true);
						assert.strictEqual(cache.get(terminal.resource), undefined);
					}
					await clock.runAllAsync();
					assert.deepStrictEqual(list.getSelectedElements().map(element => element instanceof OpenEditor ? element.editor : undefined), [file]);
					closedResources.push(terminal.resource);
					assert.deepStrictEqual(closedResources.map(resource => cache.get(resource)), closedResources.map(() => undefined));
				}
				// Reused rows must still render decorations for resources that remain open.
				decorations.clearCachedDecorations(file.resource);
				await clock.runAllAsync();
				assert.ok(cache.get(file.resource));
			} finally {
				clock.restore();
			}
		});
	}

	test('keeps the replaced preview row labeled until the delayed refresh removes it', async () => {
		const configurationService = new TestConfigurationService({
			files: {},
			explorer: { decorations: { colors: true, badges: true }, openEditors: { sortOrder: 'editorOrder' } }
		});
		const modelChanged = store.add(new Emitter<IGroupModelChangeEvent>());
		const group = new class extends TestEditorGroupView {
			override readonly onDidModelChange = modelChanged.event;
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
			override isPinned(): boolean {
				return false;
			}
		}(1);
		class NamedEditorInput extends TestEditorInput {
			override getName(): string {
				return this.resource.path.slice(1);
			}
		}
		const first = store.add(new NamedEditorInput(URI.file('/first.txt'), 'testEditor'));
		const second = store.add(new NamedEditorInput(URI.file('/second.txt'), 'testEditor'));
		group.editors = [first];
		group.count = 1;
		group.activeEditor = first;
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const { view, decorations } = createView([group], configurationService);
			const decorationsChanged = store.add(new Emitter<URI[]>());
			store.add(decorations.registerDecorationsProvider({
				label: 'Test',
				onDidChange: decorationsChanged.event,
				provideDecorations: () => ({ letter: 'M', color: 'testColor' })
			}));
			view.setVisible(true);
			const list = Reflect.get(view, 'list') as WorkbenchList<OpenEditor | IEditorGroup>;
			list.layout(200, 400);
			await clock.runAllAsync();
			const rows = () => [...view.element.querySelectorAll<HTMLElement>('.monaco-list-row')].map(row => ({
				name: row.querySelector('.label-name')?.textContent,
				italic: !!row.querySelector('.italic'),
				decorated: !!row.querySelector('.monaco-decoration-itemColor')
			}));
			assert.deepStrictEqual(rows(), [{ name: 'first.txt', italic: true, decorated: true }]);

			// Replace the preview editor while Explorer delays the structural refresh.
			view.setStructuralRefreshDelay(250);
			const getDecoration = sinon.spy(decorations, 'getDecoration');
			group.editors = [second];
			group.activeEditor = second;
			modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_CLOSE, editor: first });
			modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_OPEN, editor: second });
			await clock.tickAsync(100);
			assert.deepStrictEqual(rows(), [{ name: 'first.txt', italic: true, decorated: false }], 'the closed row keeps its name until the refresh');
			// A row recycled during the delay is rebuilt from the closed editor.
			list.splice(0, 1, [list.element(0)]);
			assert.deepStrictEqual(rows().map(({ name, decorated }) => ({ name, decorated })), [{ name: 'first.txt', decorated: false }], 'rerendering the closed row keeps its name');
			decorationsChanged.fire([first.resource]);
			await clock.tickAsync(100);
			assert.deepStrictEqual(rows().map(({ name, decorated }) => ({ name, decorated })), [{ name: 'first.txt', decorated: false }]);
			assert.deepStrictEqual(getDecoration.getCalls().filter(call => call.args[0].toString() === first.resource.toString()).length, 0, 'the closed row does not query decorations');

			await clock.runAllAsync();
			assert.deepStrictEqual(rows(), [{ name: 'second.txt', italic: true, decorated: true }]);
		} finally {
			clock.restore();
		}
	});

	test('closed rows run no editor actions and recycled closed rows drop dirty and pinned styling', async () => {
		const configurationService = new TestConfigurationService({
			files: {},
			explorer: { decorations: { colors: true, badges: true }, openEditors: { sortOrder: 'editorOrder' } }
		});
		const modelChanged = store.add(new Emitter<IGroupModelChangeEvent>());
		const dirty = store.add(new TestDirtyEditorInput(URI.file('/dirty.txt'), 'testEditor'));
		const file = store.add(new TestEditorInput(URI.file('/surviving.txt'), 'testEditor'));
		const group = new class extends TestEditorGroupView {
			override readonly onDidModelChange = modelChanged.event;
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
			override isSticky(editor: EditorInput): boolean {
				return editor === dirty && this.editors.includes(editor);
			}
		}(1);
		group.editors = [dirty, file];
		group.count = 2;
		group.activeEditor = file;
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const { view, closeEditorAction, unpinEditorAction } = createView([group], configurationService);
			view.setVisible(true);
			const list = Reflect.get(view, 'list') as WorkbenchList<OpenEditor | IEditorGroup>;
			list.layout(200, 400);
			await clock.runAllAsync();
			const firstRow = () => view.element.querySelector<HTMLElement>('.monaco-list-row')!;
			const styling = () => ({ dirty: firstRow().classList.contains('dirty'), sticky: firstRow().classList.contains('sticky') });
			assert.deepStrictEqual(styling(), { dirty: true, sticky: true });
			const runs = [sinon.spy(closeEditorAction, 'run'), sinon.spy(unpinEditorAction, 'run')];

			view.setStructuralRefreshDelay(250);
			group.editors = [file];
			group.count = 1;
			modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_CLOSE, editor: dirty });
			firstRow().querySelector<HTMLElement>('.action-label')!.click();
			// A row recycled during the delay is rebuilt from the closed editor.
			list.splice(0, 1, [list.element(0)]);
			assert.deepStrictEqual(styling(), { dirty: false, sticky: false });
			firstRow().querySelector<HTMLElement>('.action-label')!.click();
			await clock.tickAsync(100);
			assert.deepStrictEqual(runs.map(run => run.callCount), [0, 0]);
			await clock.runAllAsync();
		} finally {
			clock.restore();
		}
	});

	test('released rows of open editors do not query decorations or run editor actions after the editor closes', async () => {
		const configurationService = new TestConfigurationService({
			files: {},
			explorer: { decorations: { colors: true, badges: true }, openEditors: { sortOrder: 'editorOrder' } }
		});
		const modelChanged = store.add(new Emitter<IGroupModelChangeEvent>());
		const group = new class extends TestEditorGroupView {
			override readonly onDidModelChange = modelChanged.event;
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
		}(1);
		const first = store.add(new TestEditorInput(URI.parse('vscode-terminal:/test/1'), 'testEditor'));
		const second = store.add(new TestEditorInput(URI.parse('vscode-terminal:/test/2'), 'testEditor'));
		const file = store.add(new TestEditorInput(URI.file('/surviving.txt'), 'testEditor'));
		group.editors = [first, second, file];
		group.count = 3;
		group.activeEditor = file;
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const { view, decorations, closeEditorAction } = createView([group], configurationService);
			view.setVisible(true);
			const list = Reflect.get(view, 'list') as WorkbenchList<OpenEditor | IEditorGroup>;
			list.layout(200, 400);
			await clock.runAllAsync();
			const cache = Reflect.get(decorations, '_data') as { get(resource: URI): object | undefined };
			const actionLabels = [...view.element.querySelectorAll<HTMLElement>('.monaco-list-row .action-label')];
			assert.strictEqual(actionLabels.length, 3);
			const run = sinon.spy(closeEditorAction, 'run');

			// Closing the second editor refreshes the list, which releases the rows that showed the first editor.
			decorations.clearCachedDecorations(second.resource);
			group.editors = [first, file];
			group.count = 2;
			modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_CLOSE, editor: second });
			await clock.runAllAsync();

			decorations.clearCachedDecorations(first.resource);
			group.editors = [file];
			group.count = 1;
			modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_CLOSE, editor: first });
			await clock.runAllAsync();
			assert.deepStrictEqual([cache.get(first.resource), cache.get(second.resource)], [undefined, undefined]);

			// The rows the list released no longer act on the editors they showed.
			const released = actionLabels.filter(label => !label.isConnected);
			assert.strictEqual(released.length, 2);
			released.forEach(label => label.click());
			assert.strictEqual(run.callCount, 0);
		} finally {
			clock.restore();
		}
	});

	test('closed editors in unannounced groups of a restored floating window do not query decorations', async () => {
		const configurationService = new TestConfigurationService({
			files: {},
			explorer: { decorations: { colors: true, badges: true }, openEditors: { sortOrder: 'editorOrder' } }
		});
		const modelChanged = store.add(new Emitter<IGroupModelChangeEvent>());
		const terminal = store.add(new TestEditorInput(URI.parse('vscode-terminal:/test/1'), 'testEditor'));
		const file = store.add(new TestEditorInput(URI.file('/surviving.txt'), 'testEditor'));
		const mainGroup = new class extends TestEditorGroupView {
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
		}(1);
		mainGroup.editors = [file];
		mainGroup.count = 1;
		mainGroup.activeEditor = file;
		// Restored groups other than the active one are never announced through onDidAddGroup.
		const floatingGroup = new class extends TestEditorGroupView {
			override readonly onDidModelChange = modelChanged.event;
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
		}(2);
		floatingGroup.editors = [terminal];
		floatingGroup.count = 1;
		const floatingActiveGroup = new class extends TestEditorGroupView {
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
		}(3);
		const groupAdded = store.add(new Emitter<IEditorGroup>());
		const auxiliaryPartCreated = store.add(new Emitter<IAuxiliaryEditorPart>());
		const groupsService = new class extends TestEditorGroupsService {
			override readonly onDidAddGroup = groupAdded.event;
			override readonly onDidCreateAuxiliaryEditorPart = auxiliaryPartCreated.event;
		}([mainGroup]);
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const { view, decorations } = createView([mainGroup], configurationService, groupsService);
			view.setVisible(true);
			const list = Reflect.get(view, 'list') as WorkbenchList<OpenEditor | IEditorGroup>;
			list.layout(200, 400);
			await clock.runAllAsync();

			// Like EditorParts, announce only the active group, then the part.
			groupsService.groups = [mainGroup, floatingGroup, floatingActiveGroup];
			groupAdded.fire(floatingActiveGroup);
			auxiliaryPartCreated.fire({ groups: [floatingGroup, floatingActiveGroup] } as unknown as IAuxiliaryEditorPart);
			await clock.runAllAsync();
			const cache = Reflect.get(decorations, '_data') as { get(resource: URI): object | undefined };
			assert.ok(cache.get(terminal.resource));

			decorations.clearCachedDecorations(terminal.resource);
			floatingGroup.editors = [];
			floatingGroup.count = 0;
			modelChanged.fire({ kind: GroupModelChangeKind.EDITOR_CLOSE, editor: terminal });
			await clock.tickAsync(100);
			assert.strictEqual(cache.get(terminal.resource), undefined);
			await clock.runAllAsync();
			assert.strictEqual(cache.get(terminal.resource), undefined);
		} finally {
			clock.restore();
		}
	});

	test('rows of a group removed while hidden do not query decorations when shown', async () => {
		const configurationService = new TestConfigurationService({
			files: {},
			explorer: { decorations: { colors: true, badges: true }, openEditors: { sortOrder: 'editorOrder' } }
		});
		const terminal = store.add(new TestEditorInput(URI.parse('vscode-terminal:/test/1'), 'testEditor'));
		const file = store.add(new TestEditorInput(URI.file('/surviving.txt'), 'testEditor'));
		const removedGroup = new class extends TestEditorGroupView {
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
		}(1);
		removedGroup.editors = [terminal];
		removedGroup.count = 1;
		const survivingGroup = new class extends TestEditorGroupView {
			override contains(editor: EditorInput): boolean {
				return this.editors.includes(editor);
			}
		}(2);
		survivingGroup.editors = [file];
		survivingGroup.count = 1;
		survivingGroup.activeEditor = file;
		const groupRemoved = store.add(new Emitter<IEditorGroup>());
		const groupsService = new class extends TestEditorGroupsService {
			override readonly onDidRemoveGroup = groupRemoved.event;
		}([removedGroup, survivingGroup]);
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		try {
			const { view, decorations } = createView([removedGroup, survivingGroup], configurationService, groupsService);
			view.setVisible(true);
			const list = Reflect.get(view, 'list') as WorkbenchList<OpenEditor | IEditorGroup>;
			list.layout(200, 400);
			await clock.runAllAsync();
			const cache = Reflect.get(decorations, '_data') as { get(resource: URI): object | undefined };
			assert.ok(cache.get(terminal.resource));

			// The group is disposed without a close event for its editors.
			view.setVisible(false);
			decorations.clearCachedDecorations(terminal.resource);
			groupsService.groups = [survivingGroup];
			groupRemoved.fire(removedGroup);
			await clock.tickAsync(100);
			view.setVisible(true);
			// A row of the removed group rendered again before the refresh is still treated as closed.
			const removedRow = list.element(1);
			assert.ok(removedRow instanceof OpenEditor && removedRow.editor === terminal);
			list.splice(1, 1, [removedRow]);
			assert.strictEqual(cache.get(terminal.resource), undefined);
			await clock.runAllAsync();
			assert.strictEqual(cache.get(terminal.resource), undefined);
		} finally {
			clock.restore();
		}
	});

	test('preserves multi-selection when an editor is refreshed', () => {
		const group = new TestEditorGroupView(1);
		const firstEditor = store.add(new TestEditorInput(URI.parse('test:/first'), 'testEditor'));
		const secondEditor = store.add(new TestEditorInput(URI.parse('test:/second'), 'testEditor'));
		const list = createList();

		list.splice(0, 0, [new OpenEditor(firstEditor, group), new OpenEditor(secondEditor, group)]);
		list.setSelection([0, 1]);
		list.splice(1, 1, [new OpenEditor(secondEditor, group)]);

		assert.deepStrictEqual(list.getSelection(), [0, 1]);
	});

	test('preserves multi-selection when editors are resorted', () => {
		const group = new TestEditorGroupView(1);
		const firstEditor = store.add(new TestEditorInput(URI.parse('test:/first'), 'testEditor'));
		const secondEditor = store.add(new TestEditorInput(URI.parse('test:/second'), 'testEditor'));
		const thirdEditor = store.add(new TestEditorInput(URI.parse('test:/third'), 'testEditor'));
		const list = createList();

		list.splice(0, 0, [new OpenEditor(firstEditor, group), new OpenEditor(secondEditor, group), new OpenEditor(thirdEditor, group)]);
		list.setSelection([0, 1]);
		list.splice(0, list.length, [new OpenEditor(thirdEditor, group), new OpenEditor(firstEditor, group), new OpenEditor(secondEditor, group)]);

		assert.deepStrictEqual(list.getSelection(), [1, 2]);
	});

	test('finds the first unsaved editor in index order', () => {
		const firstGroup = new TestEditorGroupView(1);
		const secondGroup = new TestEditorGroupView(2);
		const savedEditor = store.add(new TestEditorInput(URI.parse('test:/saved'), 'testEditor'));
		const firstDirtyEditor = store.add(new TestDirtyEditorInput(URI.parse('test:/firstDirty'), 'testEditor'));
		const secondDirtyEditor = store.add(new TestDirtyEditorInput(URI.parse('test:/secondDirty'), 'testEditor'));

		firstGroup.editors = [savedEditor];
		secondGroup.editors = [savedEditor, firstDirtyEditor, secondDirtyEditor];

		const firstDirty = findFirstDirtyEditor([firstGroup, secondGroup]);

		assert.deepStrictEqual({ editor: firstDirty?.editor, group: firstDirty?.group }, { editor: firstDirtyEditor, group: secondGroup });
	});

	test('finds no unsaved editor when all editors are saved', () => {
		const group = new TestEditorGroupView(1);
		const savedEditor = store.add(new TestEditorInput(URI.parse('test:/saved'), 'testEditor'));

		group.editors = [savedEditor];

		assert.strictEqual(findFirstDirtyEditor([group]), undefined);
	});
});
