/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { registerWindow } from '../../../../base/browser/dom.js';
import { ensureCodeWindow, mainWindow } from '../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue, ValueWithChangeEventFromObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { ITextResourceConfigurationService } from '../../../../editor/common/services/textResourceConfiguration.js';
import { createCodeEditorServices } from '../../../../editor/test/browser/testCodeEditor.js';
import { TestConfigurationService } from '../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockScopableContextKeyService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { EditorPart } from '../../../browser/parts/editor/editorPart.js';
import { EditorExtensions, GroupModelChangeKind, IEditorFactoryRegistry } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { AUDIO_PREVIEW_EDITOR_ID, IMAGE_PREVIEW_EDITOR_ID, VIDEO_PREVIEW_EDITOR_ID } from '../../../contrib/mediaPreview/common/mediaPreview.js';
import { ImagePreviewEditorInput } from '../../../contrib/mediaPreview/browser/imagePreviewEditorInput.js';
import { MediaPlayerEditorInput } from '../../../contrib/mediaPreview/browser/mediaPlayerEditorInput.js';
import { MultiDiffEditorInput } from '../../../contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { IMultiDiffSourceResolverService, MultiDiffEditorItem } from '../../../contrib/multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { IOverlayWebview } from '../../../contrib/webview/browser/webview.js';
import { WebviewInput } from '../../../contrib/webviewPanel/browser/webviewEditorInput.js';
import { EditorService } from '../../../services/editor/browser/editorService.js';
import { GroupDirection, IEditorGroup, IEditorGroupsService, IModalEditorPart } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorsChangeEvent, IEditorService } from '../../../services/editor/common/editorService.js';
import { ITextFileEditorModelManager, ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { TestEditorInput, TestEditorParts, workbenchInstantiationService } from '../../../test/browser/workbenchTestServices.js';
import { MainThreadEditorTabs } from '../../browser/mainThreadEditorTabs.js';
import { IEditorTabGroupDto, MainThreadEditorTabsShape, TabModelOperationKind } from '../../common/extHost.protocol.js';
import { ExtHostEditorTabs } from '../../common/extHostEditorTabs.js';
import { CustomEditorTabInput, WebviewEditorTabInput } from '../../common/extHostTypes.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadEditorTabs', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('ignores only missing modal editor label changes', async () => {
		const modalGroup = new class extends mock<IEditorGroup>() {
			override readonly id = 2;
		}();
		const modalEditorPart = new class extends mock<IModalEditorPart>() {
			override readonly groups = [modalGroup];
		}();
		let groupsReadCount = 0;
		const editorGroupsService = new class extends mock<IEditorGroupsService>() {
			override readonly activeModalEditorPart = modalEditorPart;
			override readonly onDidAddGroup = Event.None;
			override readonly onDidRemoveGroup = Event.None;
			override readonly onDidChangeActiveGroup = Event.None;
			override readonly whenReady = Promise.resolve();
			override getGroup(): IEditorGroup | undefined {
				return undefined;
			}
			override get groups(): readonly IEditorGroup[] {
				groupsReadCount++;
				return [];
			}
		}();
		const editorChanges = disposables.add(new Emitter<IEditorsChangeEvent>());
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidEditorsChange = editorChanges.event;
		}();
		const input = disposables.add(new TestEditorInput(URI.parse('test:modal'), 'testEditor'));
		disposables.add(new MainThreadEditorTabs(
			SingleProxyRPCProtocol({}),
			editorGroupsService,
			new TestConfigurationService(),
			new NullLogService(),
			editorService,
		));
		await Promise.resolve();
		groupsReadCount = 0;

		editorChanges.fire({
			groupId: modalGroup.id,
			event: {
				kind: GroupModelChangeKind.EDITOR_LABEL,
				editor: input,
				editorIndex: 0,
			},
		});
		const rebuildsAfterLabelChange = groupsReadCount;
		editorChanges.fire({
			groupId: modalGroup.id,
			event: {
				kind: GroupModelChangeKind.EDITOR_OPEN,
				editor: input,
				editorIndex: 0,
			},
		});

		assert.deepStrictEqual({
			rebuildsAfterLabelChange,
			rebuildsAfterOpen: groupsReadCount,
		}, {
			rebuildsAfterLabelChange: 0,
			rebuildsAfterOpen: 1,
		});
	});

	test('updating a background tab does not make it the active tab', async () => {
		class NamedEditorInput extends TestEditorInput {
			private _dirty = false;
			constructor(resource: URI, typeId: string, private _name: string) {
				super(resource, typeId);
			}
			override getName(): string { return this._name; }
			setName(name: string): void { this._name = name; }
			override isDirty(): boolean { return this._dirty; }
			setDirty(dirty: boolean): void { this._dirty = dirty; }
		}

		const inputA = disposables.add(new NamedEditorInput(URI.parse('test:a'), 'testEditor', 'Panel A'));
		const inputB = disposables.add(new NamedEditorInput(URI.parse('test:b'), 'testEditor', 'Panel B'));
		let activeEditor: EditorInput = inputA;
		let sticky = false;
		let pinned = true;

		const group = new class extends mock<IEditorGroup>() {
			override readonly id = 1;
			override get editors() { return [inputA, inputB]; }
			override isSticky() { return sticky; }
			override isPinned() { return pinned; }
			override isActive(editor: EditorInput) { return editor === activeEditor; }
		}();
		const editorGroupsService = new class extends mock<IEditorGroupsService>() {
			override readonly onDidAddGroup = Event.None;
			override readonly onDidRemoveGroup = Event.None;
			override readonly onDidChangeActiveGroup = Event.None;
			override readonly whenReady = Promise.resolve();
			override readonly activeModalEditorPart = undefined;
			override get groups(): readonly IEditorGroup[] { return [group]; }
			override getGroups(): readonly IEditorGroup[] { return [group]; }
			override get activeGroup(): IEditorGroup { return group; }
			override getGroup(): IEditorGroup | undefined { return group; }
		}();
		const editorChanges = disposables.add(new Emitter<IEditorsChangeEvent>());
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidEditorsChange = editorChanges.event;
		}();

		// Drive a real ext host so the assertions are made against the actual API surface
		const extHostEditorTabs = new ExtHostEditorTabs(
			SingleProxyRPCProtocol(new class extends mock<MainThreadEditorTabsShape>() { })
		);
		disposables.add(new MainThreadEditorTabs(
			SingleProxyRPCProtocol(extHostEditorTabs),
			editorGroupsService,
			new TestConfigurationService(),
			new NullLogService(),
			editorService,
		));
		await Promise.resolve();

		const activeTabLabel = () => extHostEditorTabs.tabGroups.activeTabGroup.activeTab?.label;
		const initial = activeTabLabel();

		// Tab B becomes the active tab
		activeEditor = inputB;
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_ACTIVE, editor: inputB, editorIndex: 1 }
		});
		const afterActivatingB = activeTabLabel();

		// Any update to the background tab A must not steal the active tab
		inputA.setName('Panel A (2)');
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_LABEL, editor: inputA, editorIndex: 0 }
		});
		const afterLabelChange = activeTabLabel();

		inputA.setDirty(true);
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_DIRTY, editor: inputA, editorIndex: 0 }
		});
		const afterDirtyChange = activeTabLabel();

		sticky = true;
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_STICKY, editor: inputA, editorIndex: 0 }
		});
		const afterStickyChange = activeTabLabel();

		pinned = false;
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_PIN, editor: inputA, editorIndex: 0 }
		});
		const afterPreviewChange = activeTabLabel();

		assert.deepStrictEqual({
			initial,
			afterActivatingB,
			afterLabelChange,
			afterDirtyChange,
			afterStickyChange,
			afterPreviewChange,
		}, {
			initial: 'Panel A',
			afterActivatingB: 'Panel B',
			afterLabelChange: 'Panel B',
			afterDirtyChange: 'Panel B',
			afterStickyChange: 'Panel B',
			afterPreviewChange: 'Panel B',
		});
	});

	test('media preview tabs report the custom editor they replaced', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const createWebview = () => new class extends mock<IOverlayWebview>() {
			override readonly onMessage = Event.None;
			override dispose() { }
		}();
		const image = URI.file('/media/pic.png');
		const video = URI.file('/media/clip.mp4');
		const audio = URI.file('/media/tone.wav');
		const editors: EditorInput[] = [
			disposables.add(instantiationService.createInstance(ImagePreviewEditorInput, image, undefined)),
			disposables.add(instantiationService.createInstance(MediaPlayerEditorInput, 'video', video, createWebview())),
			disposables.add(instantiationService.createInstance(MediaPlayerEditorInput, 'audio', audio, createWebview())),
		];

		const group = new class extends mock<IEditorGroup>() {
			override readonly id = 1;
			override get editors() { return editors; }
			override isSticky() { return false; }
			override isPinned() { return true; }
			override isActive(editor: EditorInput) { return editor === editors[0]; }
		}();
		const editorGroupsService = new class extends mock<IEditorGroupsService>() {
			override readonly onDidAddGroup = Event.None;
			override readonly onDidRemoveGroup = Event.None;
			override readonly onDidChangeActiveGroup = Event.None;
			override readonly whenReady = Promise.resolve();
			override readonly activeModalEditorPart = undefined;
			override get groups(): readonly IEditorGroup[] { return [group]; }
			override getGroups(): readonly IEditorGroup[] { return [group]; }
			override get activeGroup(): IEditorGroup { return group; }
			override getGroup(): IEditorGroup | undefined { return group; }
		}();
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidEditorsChange = Event.None;
		}();

		const extHostEditorTabs = new ExtHostEditorTabs(
			SingleProxyRPCProtocol(new class extends mock<MainThreadEditorTabsShape>() { })
		);
		disposables.add(new MainThreadEditorTabs(
			SingleProxyRPCProtocol(extHostEditorTabs),
			editorGroupsService,
			new TestConfigurationService(),
			new NullLogService(),
			editorService,
		));
		await Promise.resolve();

		const tabInputs = extHostEditorTabs.tabGroups.all.flatMap(g => g.tabs).map(tab => tab.input instanceof CustomEditorTabInput
			? { uri: tab.input.uri.toString(), viewType: tab.input.viewType }
			: tab.input
		);
		assert.deepStrictEqual(tabInputs, [
			{ uri: image.toString(), viewType: IMAGE_PREVIEW_EDITOR_ID },
			{ uri: video.toString(), viewType: VIDEO_PREVIEW_EDITOR_ID },
			{ uri: audio.toString(), viewType: AUDIO_PREVIEW_EDITOR_ID },
		]);
	});

	test('webview tabs report the view type of the webview panel', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const createWebview = () => new class extends mock<IOverlayWebview>() {
			override dispose() { }
		}();
		const editors: EditorInput[] = [
			disposables.add(instantiationService.createInstance(WebviewInput, { viewType: 'mainThreadWebview-myWebview', providedId: undefined, name: 'Extension webview', iconPath: undefined }, createWebview())),
			disposables.add(instantiationService.createInstance(WebviewInput, { viewType: 'internalWebview', providedId: undefined, name: 'Internal webview', iconPath: undefined }, createWebview())),
		];

		const group = new class extends mock<IEditorGroup>() {
			override readonly id = 1;
			override get editors() { return editors; }
			override isSticky() { return false; }
			override isPinned() { return true; }
			override isActive(editor: EditorInput) { return editor === editors[0]; }
		}();
		const editorGroupsService = new class extends mock<IEditorGroupsService>() {
			override readonly onDidAddGroup = Event.None;
			override readonly onDidRemoveGroup = Event.None;
			override readonly onDidChangeActiveGroup = Event.None;
			override readonly whenReady = Promise.resolve();
			override readonly activeModalEditorPart = undefined;
			override get groups(): readonly IEditorGroup[] { return [group]; }
			override getGroups(): readonly IEditorGroup[] { return [group]; }
			override get activeGroup(): IEditorGroup { return group; }
			override getGroup(): IEditorGroup | undefined { return group; }
		}();
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidEditorsChange = Event.None;
		}();

		const extHostEditorTabs = new ExtHostEditorTabs(
			SingleProxyRPCProtocol(new class extends mock<MainThreadEditorTabsShape>() { })
		);
		disposables.add(new MainThreadEditorTabs(
			SingleProxyRPCProtocol(extHostEditorTabs),
			editorGroupsService,
			new TestConfigurationService(),
			new NullLogService(),
			editorService,
		));
		await Promise.resolve();

		const viewTypes = extHostEditorTabs.tabGroups.all.flatMap(g => g.tabs).map(tab => tab.input instanceof WebviewEditorTabInput ? tab.input.viewType : undefined);
		assert.deepStrictEqual(viewTypes, ['myWebview', 'internalWebview']);
	});

	test('multi diff tab whose resources changed does not become the active tab', async () => {
		const resources = observableValue<readonly MultiDiffEditorItem[]>('resources', []);
		const sourceResolverService = new class extends mock<IMultiDiffSourceResolverService>() {
			override resolve() {
				return Promise.resolve({ resources: new ValueWithChangeEventFromObservable(resources) });
			}
		}();
		const textFileService = new class extends mock<ITextFileService>() {
			override readonly files = new class extends mock<ITextFileEditorModelManager>() {
				override readonly onDidChangeDirty = Event.None;
			}();
		}();
		const multiDiffInput = disposables.add(new MultiDiffEditorInput(
			URI.parse('multi-diff-editor:test'),
			'Multi Diff',
			undefined,
			false,
			new class extends mock<ITextModelService>() { }(),
			new class extends mock<ITextResourceConfigurationService>() { }(),
			createCodeEditorServices(disposables),
			sourceResolverService,
			textFileService,
		));
		await multiDiffInput.getViewModel();

		const other = disposables.add(new TestEditorInput(URI.parse('test:other'), 'testEditor'));
		const editors: EditorInput[] = [other];
		let activeEditor: EditorInput = other;

		const group = new class extends mock<IEditorGroup>() {
			override readonly id = 1;
			override get editors() { return editors; }
			override isSticky() { return false; }
			override isPinned() { return true; }
			override isActive(editor: EditorInput) { return editor === activeEditor; }
		}();
		const otherGroupEditors: EditorInput[] = [];
		const otherGroup = new class extends mock<IEditorGroup>() {
			override readonly id = 2;
			override get editors() { return otherGroupEditors; }
			override isSticky() { return false; }
			override isPinned() { return true; }
			override isActive() { return false; }
		}();
		const editorGroupsService = new class extends mock<IEditorGroupsService>() {
			override readonly onDidAddGroup = Event.None;
			override readonly onDidRemoveGroup = Event.None;
			override readonly onDidChangeActiveGroup = Event.None;
			override readonly whenReady = Promise.resolve();
			override readonly activeModalEditorPart = undefined;
			override get groups(): readonly IEditorGroup[] { return [group, otherGroup]; }
			override getGroups(): readonly IEditorGroup[] { return [group, otherGroup]; }
			override get activeGroup(): IEditorGroup { return group; }
			override getGroup(id: number): IEditorGroup | undefined { return id === group.id ? group : id === otherGroup.id ? otherGroup : undefined; }
		}();
		const editorChanges = disposables.add(new Emitter<IEditorsChangeEvent>());
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidEditorsChange = editorChanges.event;
		}();

		const extHostEditorTabs = new ExtHostEditorTabs(
			SingleProxyRPCProtocol(new class extends mock<MainThreadEditorTabsShape>() { })
		);
		let tabUpdateCount = 0;
		const acceptTabOperation = extHostEditorTabs.$acceptTabOperation.bind(extHostEditorTabs);
		extHostEditorTabs.$acceptTabOperation = operation => {
			if (operation.kind === TabModelOperationKind.TAB_UPDATE) {
				tabUpdateCount++;
			}
			acceptTabOperation(operation);
		};
		const mainThreadEditorTabs = disposables.add(new MainThreadEditorTabs(
			SingleProxyRPCProtocol(extHostEditorTabs),
			editorGroupsService,
			new TestConfigurationService(),
			new NullLogService(),
			editorService,
		));
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Inspect listener ownership without exposing a test-only API.
		const multiDiffEditorInputListeners = mainThreadEditorTabs['_multiDiffEditorInputListeners'];
		await Promise.resolve();

		// Open the multi diff editor so that its resources listener gets registered
		editors.push(multiDiffInput);
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_OPEN, editor: multiDiffInput, editorIndex: 1 }
		});

		// It becomes the active tab, then its resources change while it is active
		activeEditor = multiDiffInput;
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_ACTIVE, editor: multiDiffInput, editorIndex: 1 }
		});
		resources.set([], undefined);

		// The other tab is activated, leaving the multi diff tab in the background
		activeEditor = other;
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_ACTIVE, editor: other, editorIndex: 0 }
		});
		const afterActivatingOther = extHostEditorTabs.tabGroups.activeTabGroup.activeTab?.label;

		// Updating the background multi diff tab must not hand it the active tab
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_LABEL, editor: multiDiffInput, editorIndex: 1 }
		});
		const afterLabelChange = extHostEditorTabs.tabGroups.activeTabGroup.activeTab?.label;

		assert.deepStrictEqual({ afterActivatingOther, afterLabelChange }, {
			afterActivatingOther: other.getName(),
			afterLabelChange: other.getName(),
		});

		otherGroupEditors.push(multiDiffInput);
		editorChanges.fire({
			groupId: otherGroup.id,
			event: { kind: GroupModelChangeKind.EDITOR_OPEN, editor: multiDiffInput, editorIndex: 0 }
		});
		assert.strictEqual(multiDiffEditorInputListeners.size, 2);

		editors.splice(1, 1);
		editorChanges.fire({
			groupId: group.id,
			event: { kind: GroupModelChangeKind.EDITOR_CLOSE, editor: multiDiffInput, editorIndex: 1 }
		});
		assert.strictEqual(multiDiffEditorInputListeners.size, 1);

		tabUpdateCount = 0;
		resources.set([], undefined);
		assert.strictEqual(tabUpdateCount, 1);

		otherGroupEditors.splice(0, 1);
		editorChanges.fire({
			groupId: otherGroup.id,
			event: { kind: GroupModelChangeKind.EDITOR_CLOSE, editor: multiDiffInput, editorIndex: 0 }
		});
		assert.strictEqual(multiDiffEditorInputListeners.size, 0);
	});

	test('focus moving to the editor part of another window makes its group the active tab group', async () => {
		const store = disposables.add(new DisposableStore());
		const instantiationService = workbenchInstantiationService({ contextKeyService: instantiationService => instantiationService.createInstance(MockScopableContextKeyService) }, store);
		instantiationService.invokeFunction(accessor => Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).start(accessor));
		// The parts resolve the focused window from a test-local source rather than the global document focus
		class FocusTestEditorParts extends TestEditorParts {
			focusedDocument: Document = mainWindow.document;
			override get activePart(): EditorPart {
				return this.getPartByDocument(this.focusedDocument);
			}
		}
		const parts = store.add(instantiationService.createInstance(FocusTestEditorParts));
		parts.testMainPart.create(mainWindow.document.createElement('div'));
		parts.testMainPart.layout(1080, 800, 0, 0);
		await parts.whenReady;
		instantiationService.stub(IEditorGroupsService, parts);
		const editorService = store.add(instantiationService.createInstance(EditorService, undefined));

		// The active tab group as the extension host knows it, and the group updates it receives
		let activeGroupId: number | undefined;
		const updates: number[] = [];
		store.add(new MainThreadEditorTabs(SingleProxyRPCProtocol({
			$acceptEditorTabModel(groups: IEditorTabGroupDto[]) {
				activeGroupId = groups.find(group => group.isActive)?.groupId ?? activeGroupId;
			},
			$acceptTabGroupUpdate(group: IEditorTabGroupDto) {
				updates.push(group.groupId);
				if (group.isActive) {
					activeGroupId = group.groupId;
				}
			},
			$acceptTabOperation() { }
		}), parts, new TestConfigurationService(), new NullLogService(), editorService));
		await Promise.resolve();

		// The editor part of an auxiliary window, created while the main window has focus
		const iframe = mainWindow.document.body.appendChild(mainWindow.document.createElement('iframe'));
		store.add(toDisposable(() => iframe.remove()));
		const auxiliaryWindow = iframe.contentWindow!;
		ensureCodeWindow(auxiliaryWindow, 4749);
		store.add(registerWindow(auxiliaryWindow));
		const auxiliaryPart = store.add(instantiationService.createInstance(EditorPart, parts, 'workbench.parts.auxiliaryEditor.test', 'Window 2', auxiliaryWindow.vscodeWindowId));
		store.add(parts.registerPart(auxiliaryPart));
		auxiliaryPart.create(auxiliaryWindow.document.body.appendChild(mainWindow.document.createElement('div')));
		auxiliaryPart.layout(400, 300, 0, 0);
		const auxiliaryGroupId = auxiliaryPart.activeGroup.id;
		const secondGroupId = auxiliaryPart.addGroup(auxiliaryPart.activeGroup, GroupDirection.RIGHT).id;
		const knownBeforeFocus = activeGroupId;
		updates.length = 0;

		// Focus moves into the auxiliary window's part, whose active group stays the same
		parts.focusedDocument = auxiliaryWindow.document;
		auxiliaryPart.activeGroup.focus();
		const knownAfterFocus = activeGroupId;
		const updatesOnFocus = [...updates];

		// Activating another group within the part tells the extension host once
		updates.length = 0;
		auxiliaryPart.activateGroup(secondGroupId);

		assert.deepStrictEqual({ knownBeforeFocus, knownAfterFocus, updatesOnFocus, updatesOnActivate: updates }, {
			knownBeforeFocus: parts.mainPart.activeGroup.id,
			knownAfterFocus: auxiliaryGroupId,
			updatesOnFocus: [auxiliaryGroupId],
			updatesOnActivate: [secondGroupId],
		});
	});
});
