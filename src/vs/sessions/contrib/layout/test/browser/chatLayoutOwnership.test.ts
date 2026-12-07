/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { TestStorageService } from '../../../../../workbench/test/common/workbenchTestServices.js';
import { ViewContainerLocation } from '../../../../../workbench/common/views.js';
import { IChatDeletedEvent } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChat, ISessionWorkspace, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { DesktopLayoutController } from '../../browser/desktopLayoutController.js';
import { EmptyFileEditorInput } from '../../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { ChatLayoutOwnerKeyRegistry } from '../../browser/chatLayoutOwnerKeys.js';
import { addPeerChat, createTestHarness, ICreateOptions, ITestLayoutHarness, makePaneComposite, makeQuickChatWithWorkspaceChild, makeSession, makeTestWorkspace, setActiveChat, TestStubEditorInput } from './layoutControllerTestUtils.js';
import { ITestSessionWithChat, withCreatedStatus } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

const SIDE_PANE_COMPOSITION_STORAGE_KEY = 'sessions.chatLayout.sidePaneComposition';
const SIDE_PANE_PRE_HIDE_COMPOSITION_STORAGE_KEY = 'sessions.chatLayout.sidePanePreHideComposition';
const CHAT_LAYOUT_STATE_STORAGE_KEY = 'sessions.singlePane.chatLayoutState';

suite('Chat-owned layout (R1/R5/R8/R13)', () => {

	const store = new DisposableStore();
	let harness: ITestLayoutHarness;

	class RecordingLogService extends NullLogService {
		readonly errors: unknown[] = [];
		override error(message: unknown): void {
			this.errors.push(message);
		}
	}

	class TestDesktopController extends DesktopLayoutController {
		ownerKeyFor(session: ITestSessionWithChat): URI {
			const key = this._ownerKeyFor({ session, chat: session.activeChat.get() });
			assert.ok(key, 'expected an owner key while chat layout is active');
			return key;
		}
		composition(ownerKey: URI) {
			return this._compositionStore?.get(ownerKey);
		}
		capturedPanelVisibility(ownerKey: URI): boolean | undefined {
			return this._panelVisibilityBySession.get(ownerKey);
		}
		capturedPanelView(ownerKey: URI): string | undefined {
			return this._panelViewBySession.get(ownerKey);
		}
		capturedWorkingSet(ownerKey: URI) {
			return this._workingSets.get(ownerKey);
		}
		override preHideComposition(ownerKey: URI) {
			return super.preHideComposition(ownerKey);
		}
	}

	function createDesktopController(options: ICreateOptions = {}, initialSession?: ITestSessionWithChat): TestDesktopController {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], ...options });
		if (initialSession) {
			harness.activeSessionObs.set(initialSession, undefined);
		}
		return store.add(harness.instaService.createInstance(TestDesktopController));
	}

	async function settle(): Promise<void> {
		for (let i = 0; i < 6; i++) {
			await timeout(0);
		}
	}

	function visible(): { readonly editor: boolean; readonly auxiliaryBar: boolean } {
		return {
			editor: harness.layoutService.isVisible(Parts.EDITOR_PART, mainWindow),
			auxiliaryBar: harness.layoutService.isVisible(Parts.AUXILIARYBAR_PART),
		};
	}

	function setVisible(editor: boolean, auxiliaryBar: boolean): void {
		harness.layoutService.setPartHidden(!editor, Parts.EDITOR_PART);
		harness.layoutService.setPartHidden(!auxiliaryBar, Parts.AUXILIARYBAR_PART);
	}

	teardown(() => store.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function editorState() {
		return {
			resources: harness.activeGroupEditors.map(editor => editor.resource?.path),
			active: harness.activeEditorInput?.resource?.path,
			composition: visible(),
			panel: harness.layoutService.isVisible(Parts.PANEL_PART),
		};
	}

	function openOrdinaryEditors(prefix: string): void {
		harness.activeGroupEditors = ['one', 'two'].map(name => store.add(new TestStubEditorInput(URI.file(`/${prefix}-${name}.txt`))));
		harness.activeEditorInput = harness.activeGroupEditors[1];
		harness.visibleEditorsList = harness.activeGroupEditors;
	}

	for (const mode of ['session-shared', 'chat-shared', 'chat'] as const) {
		test(`[review regression] ${mode} Details-only collapsed files round-trip without reopening another owner's files`, async () => {
			createDesktopController({ chatLayoutMode: mode, activateAux: true });
			const session = makeSession(URI.parse('session:collapsed'));
			const main = session.mainChat.get();
			const peer = addPeerChat(session, URI.parse('chat:collapsed-peer'));
			const other = makeSession(URI.parse('session:collapsed-other'));
			harness.activeSessionObs.set(session, undefined);
			await settle();
			setVisible(true, true);
			openOrdinaryEditors('collapsed-main');
			setVisible(false, true);
			await settle();
			const collapsed = harness.activeGroupEditors.filter(editor => editor.resource?.scheme === Schemas.file).map(editor => editor.resource?.path);
			if (mode === 'session-shared') {
				harness.activeSessionObs.set(other, undefined);
			} else {
				setActiveChat(session, peer);
			}
			await settle();
			setVisible(true, true);
			await settle();
			const otherFiles = harness.activeGroupEditors.filter(editor => editor.resource?.scheme === Schemas.file).map(editor => editor.resource?.path);
			if (mode === 'session-shared') {
				harness.activeSessionObs.set(session, undefined);
			} else {
				setActiveChat(session, main);
			}
			await settle();
			setVisible(true, true);
			await settle();
			const restored = harness.activeGroupEditors.filter(editor => editor.resource?.scheme === Schemas.file).map(editor => editor.resource?.path);
			assert.deepStrictEqual({ collapsed, otherFiles, restored }, {
				collapsed: [], otherFiles: [],
				restored: mode === 'session-shared' ? [] : ['/collapsed-main-one.txt', '/collapsed-main-two.txt'],
			});
		});
	}

	for (const mode of ['chat', 'chat-shared'] as const) {
		for (const sameResource of [false, true]) {
			test(`[review regression] ${mode} main draft promotion transfers composition and last-open state with same-resource=${sameResource}`, async () => {
				const controller = createDesktopController({ chatLayoutMode: mode });
				const existing = makeSession(URI.parse('session:promotion-existing'));
				harness.activeSessionObs.set(existing, undefined);
				await settle();
				setVisible(true, false);
				await settle();
				harness.layoutService.toggleSidePane();
				await settle();

				const draft = makeSession(URI.parse('session:promotion-main-draft'), { isCreated: false });
				harness.activeSessionObs.set(draft, undefined);
				await settle();
				setVisible(false, true);
				await settle();
				harness.layoutService.toggleSidePane();
				await settle();
				const before = { composition: controller.composition(draft.resource), preHide: controller.preHideComposition(draft.resource) };
				const committed = makeSession(sameResource ? draft.resource : URI.parse('session:promotion-main-committed'));
				harness.onDidReplaceSession.fire({ from: draft, to: committed });
				const transferred = { composition: controller.composition(committed.resource), preHide: controller.preHideComposition(committed.resource) };
				const source = { composition: controller.composition(draft.resource), preHide: controller.preHideComposition(draft.resource) };
				harness.activeSessionObs.set(committed, undefined);
				await settle();
				harness.layoutService.toggleSidePane();
				await settle();
				const reopened = visible();
				assert.deepStrictEqual({ before, transferred, source, reopened }, {
					before: { composition: { editor: false, auxiliaryBar: false }, preHide: { editor: false, auxiliaryBar: true } },
					transferred: { composition: { editor: false, auxiliaryBar: false }, preHide: { editor: false, auxiliaryBar: true } },
					source: sameResource
						? { composition: { editor: false, auxiliaryBar: false }, preHide: { editor: false, auxiliaryBar: true } }
						: { composition: undefined, preHide: undefined },
					reopened: mode === 'chat-shared' ? { editor: true, auxiliaryBar: false } : { editor: true, auxiliaryBar: true },
				});
			});
		}

		for (const action of ['delete', 'archive', 'remap'] as const) {
			for (const compositionOnly of [false, true]) {
				test(`[review regression] ${mode} reload ${action} cleans an unvisited ${compositionOnly ? 'composition-only' : 'layout'} peer with an unhydrated catalog`, async () => {
					harness = createTestHarness(store, { desktopLayout: true, chatLayoutMode: mode, workspaceFolders: [{ uri: URI.file('/repo') }] });
					const session = makeSession(URI.parse('session:reload-source'));
					const peerResource = URI.parse('chat:unhydrated-peer');
					const keys = new ChatLayoutOwnerKeyRegistry();
					const oldKey = keys.resolveKey({ sessionResource: session.resource, chatResource: peerResource }, session.mainChat.get().resource);
					const committed = makeSession(URI.parse('session:reload-destination'));
					const newKey = keys.resolveKey({ sessionResource: committed.resource, chatResource: peerResource }, committed.mainChat.get().resource);
					const compositionKey = mode === 'chat-shared' ? 'sessions.sharedChatLayout.sidePaneComposition' : SIDE_PANE_COMPOSITION_STORAGE_KEY;
					const preHideKey = mode === 'chat-shared' ? 'sessions.sharedChatLayout.sidePanePreHideComposition' : SIDE_PANE_PRE_HIDE_COMPOSITION_STORAGE_KEY;
					const layoutKey = mode === 'chat-shared' ? 'sessions.singlePane.sharedChatLayoutState' : CHAT_LAYOUT_STATE_STORAGE_KEY;
					const composition = { editor: false, auxiliaryBar: false };
					const preHide = { editor: true, auxiliaryBar: true };
					const workingSet = { id: 'persisted-peer', name: 'persisted-peer' };
					harness.storageService.store(compositionKey, JSON.stringify({ version: 1, entries: [[oldKey.toString(), composition]] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
					harness.storageService.store(preHideKey, JSON.stringify({ version: 1, entries: [[oldKey.toString(), preHide]] }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
					if (!compositionOnly) {
						harness.storageService.store(layoutKey, JSON.stringify({
							version: 1, entries: [{
								sessionResource: oldKey.toString(), editorWorkingSet: workingSet, panelVisible: true, panelViewContainerId: 'view.persisted-peer',
							}]
						}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
					}
					const controller = store.add(harness.instaService.createInstance(TestDesktopController));
					await settle();
					const retainedBeforeLifecycle = { composition: controller.composition(oldKey), preHide: controller.preHideComposition(oldKey), workingSet: controller.capturedWorkingSet(oldKey) };
					if (action === 'delete') {
						harness.onDidDeleteChat.fire({ session, sessionResource: session.resource, chatResource: peerResource });
					} else if (action === 'archive') {
						const archived = { ...session, isArchived: observableValue('archived', true) };
						harness.onDidChangeSessions.fire({ added: [], removed: [], changed: [archived] });
					} else {
						harness.onDidReplaceSession.fire({ from: session, to: committed });
					}
					await settle();
					const source = {
						composition: controller.composition(oldKey), preHide: controller.preHideComposition(oldKey),
						workingSet: controller.capturedWorkingSet(oldKey), panel: controller.capturedPanelVisibility(oldKey), view: controller.capturedPanelView(oldKey),
					};
					const destination = {
						composition: controller.composition(newKey), preHide: controller.preHideComposition(newKey),
						workingSet: controller.capturedWorkingSet(newKey), panel: controller.capturedPanelVisibility(newKey), view: controller.capturedPanelView(newKey),
					};
					const empty = { composition: undefined, preHide: undefined, workingSet: undefined, panel: undefined, view: undefined };
					assert.deepStrictEqual({ retainedBeforeLifecycle, source, destination, deletedHandles: harness.deleteWorkingSetCalls }, {
						retainedBeforeLifecycle: { composition, preHide, workingSet: compositionOnly ? undefined : workingSet },
						source: empty,
						destination: action === 'remap' ? {
							composition, preHide, workingSet: compositionOnly ? undefined : workingSet,
							panel: compositionOnly ? undefined : true, view: compositionOnly ? undefined : 'view.persisted-peer',
						} : empty,
						deletedHandles: action === 'remap' || compositionOnly ? [] : [workingSet.id],
					});
				});
			}
		}
	}

	for (const composition of [
		{ editor: false, auxiliaryBar: false },
		{ editor: true, auxiliaryBar: false },
		{ editor: false, auxiliaryBar: true },
		{ editor: true, auxiliaryBar: true },
	]) {
		for (const panel of [false, true]) {
			test(`chat keeps empty Existing defaults hidden: Editor=${composition.editor} Details=${composition.auxiliaryBar} bottom=${panel}`, async () => {
				const snapshots = [];
				for (const mode of ['session-shared', 'chat'] as const) {
					const session = makeSession(URI.parse(`session:defaults-${mode}`));
					const controller = createDesktopController({
						chatLayoutMode: mode,
						sidePaneVisibilityState: { editorVisible: composition.editor, auxiliaryBarVisible: composition.auxiliaryBar },
						initialPartVisibility: new Map([[Parts.PANEL_PART, panel]]),
					}, session);
					await settle();
					snapshots.push({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) });
					if (mode === 'chat') {
						openOrdinaryEditors('main');
						setVisible(!composition.editor, !composition.auxiliaryBar);
						const peer = addPeerChat(session, URI.parse('chat:default-peer'));
						setActiveChat(session, peer);
						await settle();
						const peerComposition = { editor: false, auxiliaryBar: false };
						snapshots.push({
							composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART),
						});
						assert.deepStrictEqual({
							editors: harness.activeGroupEditors.map(editor => editor.resource?.path),
							savedComposition: controller.composition(controller.ownerKeyFor(session)),
							savedPanel: controller.capturedPanelVisibility(controller.ownerKeyFor(session)),
						}, {
							editors: [],
							// A peer shown with the side pane closed records no composition.
							savedComposition: composition.editor && composition.auxiliaryBar ? undefined : composition,
							savedPanel: panel,
						});
						assert.deepStrictEqual(visible(), peerComposition);
					}
					controller.dispose();
				}
				assert.deepStrictEqual(snapshots, [
					{ composition, panel },
					{ composition: { editor: false, auxiliaryBar: false }, panel },
					{ composition: { editor: false, auxiliaryBar: false }, panel },
				]);
			});
		}
	}

	test('session/chat Details and whole-pane toggles share the same transition sequence', async () => {
		const snapshots = [];
		for (const mode of ['session-shared', 'chat'] as const) {
			const controller = createDesktopController({ chatLayoutMode: mode });
			harness.activeSessionObs.set(makeSession(URI.parse(`session:toggles-${mode}`)), undefined);
			await settle();
			openOrdinaryEditors('toggles');
			setVisible(true, false);
			const sequence = [visible()];
			controller.toggleDetails();
			await settle();
			sequence.push(visible());
			harness.layoutService.toggleSidePane();
			await settle();
			sequence.push(visible());
			harness.layoutService.toggleSidePane();
			await settle();
			sequence.push(visible());
			controller.toggleDetails();
			await settle();
			sequence.push(visible());
			snapshots.push(sequence);
			controller.dispose();
		}
		const expected = [
			{ editor: true, auxiliaryBar: false },
			{ editor: true, auxiliaryBar: true },
			{ editor: false, auxiliaryBar: false },
			{ editor: true, auxiliaryBar: true },
			{ editor: true, auxiliaryBar: false },
		];
		assert.deepStrictEqual(snapshots, [expected, expected]);
	});

	for (const mode of ['chat', 'chat-shared'] as const) {
		test(`${mode} hides the bottom panel without an active owner and preserves its previous visibility preference`, async () => {
			createDesktopController({ chatLayoutMode: mode });
			const session = makeSession(URI.parse('session:no-owner'));
			harness.activeSessionObs.set(session, undefined);
			await settle();
			harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
			const before = harness.layoutService.isVisible(Parts.PANEL_PART);
			harness.activeSessionObs.set(undefined, undefined);
			await settle();
			const withoutOwner = harness.layoutService.isVisible(Parts.PANEL_PART);
			harness.activeSessionObs.set(session, undefined);
			await settle();
			assert.deepStrictEqual({
				before, withoutOwner, restored: harness.layoutService.isVisible(Parts.PANEL_PART),
			}, { before: true, withoutOwner: false, restored: true });
		});
	}

	test('an unsaved peer initializes bottom visibility from the workbench, then retains its own choice', async () => {
		const session = makeSession(URI.parse('session:panel-default'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:panel-default-peer'));
		const controller = createDesktopController({ chatLayoutMode: 'chat', initialPartVisibility: new Map([[Parts.PANEL_PART, true]]) }, session);
		await settle();
		const mainKey = controller.ownerKeyFor(session);
		setActiveChat(session, peer);
		await settle();
		const peerKey = controller.ownerKeyFor(session);
		const firstVisit = harness.layoutService.isVisible(Parts.PANEL_PART);
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		setActiveChat(session, main);
		await settle();
		const mainVisibility = harness.layoutService.isVisible(Parts.PANEL_PART);
		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual({
			firstVisit, mainVisibility, peerVisibility: harness.layoutService.isVisible(Parts.PANEL_PART),
			saved: [controller.capturedPanelVisibility(mainKey), controller.capturedPanelVisibility(peerKey)],
		}, { firstVisit: true, mainVisibility: true, peerVisibility: false, saved: [true, false] });
	});

	test('draft entry and restore use the same lifecycle for each focused chat', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
		const session = makeSession(URI.parse('session:draft-peers'), { status: SessionStatus.Untitled, isCreated: false });
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:draft-peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		const initial = visible();
		setVisible(true, true);
		const mainKey = controller.ownerKeyFor(session);
		setActiveChat(session, peer);
		await settle();
		const peerInitial = visible();
		setVisible(true, false);
		const peerKey = controller.ownerKeyFor(session);
		setActiveChat(session, main);
		await settle();
		const restoredMain = visible();
		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual({
			initial, peerInitial, restoredMain, restoredPeer: visible(),
			saved: [controller.composition(mainKey), controller.composition(peerKey)],
		}, {
			initial: { editor: false, auxiliaryBar: true },
			peerInitial: { editor: false, auxiliaryBar: true },
			restoredMain: { editor: true, auxiliaryBar: true },
			restoredPeer: { editor: true, auxiliaryBar: false },
			saved: [{ editor: true, auxiliaryBar: true }, { editor: true, auxiliaryBar: false }],
		});
	});

	for (const crossSession of [false, true]) {
		test(`shared ${crossSession ? 'cross-session/cross-workspace' : 'same-session'} A/B/A keeps editors and active tabs per owner but shares composition and bottom visibility`, async () => {
			const controller = createDesktopController({ chatLayoutMode: 'chat-shared' });
			const first = makeSession(URI.parse('session:shared-a'));
			const otherWorkspace = {
				...first.workspace.get()!,
				uri: URI.file('/other'),
				folders: [{ ...first.workspace.get()!.folders[0], root: URI.file('/other'), workingDirectory: URI.file('/other') }],
			};
			const second = crossSession ? makeSession(URI.parse('session:shared-b'), { workspace: otherWorkspace }) : first;
			const peer = crossSession ? second.mainChat.get() : addPeerChat(first, URI.parse('chat:shared-peer'));
			harness.visibleSessionsObs.set([first, second], undefined);
			harness.activeSessionObs.set(first, undefined);
			await settle();
			setVisible(true, true);
			openOrdinaryEditors('a');
			harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
			harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });
			await settle();
			const firstKey = controller.ownerKeyFor(first);

			if (crossSession) {
				harness.workspaceFolders = [{ uri: URI.file('/other') }];
				harness.onDidChangeWorkspaceFolders.fire();
				harness.activeSessionObs.set(second, undefined);
			} else {
				setActiveChat(first, peer);
			}
			await settle();
			assert.deepStrictEqual(editorState(), {
				resources: [], active: undefined, composition: { editor: true, auxiliaryBar: true }, panel: true,
			});
			openOrdinaryEditors('b');
			controller.toggleDetails();
			harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.b'), viewContainerLocation: ViewContainerLocation.Panel });
			harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
			await settle();
			const secondKey = controller.ownerKeyFor(second);

			harness.workspaceFolders = [{ uri: URI.file('/repo') }];
			harness.onDidChangeWorkspaceFolders.fire();
			if (crossSession) {
				harness.activeSessionObs.set(first, undefined);
			} else {
				setActiveChat(first, first.mainChat.get());
			}
			await settle();
			assert.deepStrictEqual({
				...editorState(),
				views: [controller.capturedPanelView(firstKey), controller.capturedPanelView(secondKey)],
			}, {
				resources: ['/a-one.txt', '/a-two.txt'], active: '/a-two.txt',
				composition: { editor: true, auxiliaryBar: false }, panel: false,
				views: ['view.a', 'view.b'],
			});
			harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
			await settle();
			assert.strictEqual(harness.openPaneCompositeCalls.at(-1)?.id, 'view.a');
		});
	}

	for (const composition of [
		{ editor: false, auxiliaryBar: false },
		{ editor: true, auxiliaryBar: false },
		{ editor: false, auxiliaryBar: true },
		{ editor: true, auxiliaryBar: true },
	]) {
		test(`shared first peer preserves Editor=${composition.editor} Details=${composition.auxiliaryBar} and close/reopen uses global last-open`, async () => {
			createDesktopController({ chatLayoutMode: 'chat-shared' });
			const session = makeSession(URI.parse('session:combination'));
			const peer = addPeerChat(session, URI.parse('chat:combination'));
			harness.activeSessionObs.set(session, undefined);
			await settle();
			setVisible(composition.editor, composition.auxiliaryBar);
			harness.layoutService.setPartHidden(composition.editor, Parts.PANEL_PART);
			await settle();
			setActiveChat(session, peer);
			await settle();
			assert.deepStrictEqual(editorState(), {
				resources: [], active: undefined, composition, panel: !composition.editor,
			});
			if (composition.editor || composition.auxiliaryBar) {
				harness.layoutService.toggleSidePane();
				await settle();
				setActiveChat(session, session.mainChat.get());
				await settle();
				assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false });
				harness.sidePaneStateBeforeHide = { editor: true, auxiliaryBar: false };
				harness.layoutService.toggleSidePane();
				await settle();
				assert.deepStrictEqual(visible(), composition);
			}
		});

		test(`shared settled managed tabs preserve first-peer Editor=${composition.editor} Details=${composition.auxiliaryBar}`, async () => {
			createDesktopController({ chatLayoutMode: 'chat-shared', activateAux: true });
			const session = makeSession(URI.parse('session:managed-shared'));
			const peer = addPeerChat(session, URI.parse('chat:managed-shared'));
			harness.activeSessionObs.set(session, undefined);
			await settle();
			openOrdinaryEditors('managed-main');
			setVisible(composition.editor, composition.auxiliaryBar);
			await settle();
			setActiveChat(session, peer);
			await settle();
			assert.deepStrictEqual({
				composition: visible(),
				ordinaryEditors: harness.activeGroupEditors.filter(editor => editor.resource?.scheme === Schemas.file).map(editor => editor.resource?.path),
			}, { composition, ordinaryEditors: [] });
		});

		test(`chat settled managed tabs keep empty first-peer defaults hidden for Editor=${composition.editor} Details=${composition.auxiliaryBar}`, async () => {
			createDesktopController({
				chatLayoutMode: 'chat', activateAux: true,
				sidePaneVisibilityState: { editorVisible: composition.editor, auxiliaryBarVisible: composition.auxiliaryBar },
			});
			const session = makeSession(URI.parse('session:managed-chat'));
			const peer = addPeerChat(session, URI.parse('chat:managed-chat'));
			harness.activeSessionObs.set(session, undefined);
			await settle();
			openOrdinaryEditors('managed-main');
			setVisible(!composition.editor, !composition.auxiliaryBar);
			await settle();
			setActiveChat(session, peer);
			await settle();
			assert.deepStrictEqual({
				composition: visible(),
				ordinaryEditors: harness.activeGroupEditors.filter(editor => editor.resource?.scheme === Schemas.file).map(editor => editor.resource?.path),
			}, { composition: { editor: false, auxiliaryBar: false }, ordinaryEditors: [] });
		});
	}

	test('shared draft and Quick Chat round trips, promotion, and deletion never overwrite global existing preferences', async () => {
		createDesktopController({ chatLayoutMode: 'chat-shared' });
		const existing = makeSession(URI.parse('session:existing'));
		const peer = addPeerChat(existing, URI.parse('chat:existing-peer'));
		harness.activeSessionObs.set(existing, undefined);
		await settle();
		setVisible(true, false);
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		for (const transient of [
			makeSession(URI.parse('session:draft'), { status: SessionStatus.Untitled, isCreated: false }),
			makeSession(URI.parse('session:quick'), { isQuickChat: true }),
		]) {
			harness.activeSessionObs.set(transient, undefined);
			await settle();
			setVisible(false, true);
			harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
			await settle();
			harness.activeSessionObs.set(existing, undefined);
			await settle();
			assert.deepStrictEqual({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
				composition: { editor: true, auxiliaryBar: false }, panel: true,
			});
		}
		const draft = makeSession(URI.parse('session:promotion'), { isCreated: false });
		harness.activeSessionObs.set(draft, undefined);
		await settle();
		setVisible(false, true);
		await settle();
		const committed = makeSession(URI.parse('session:committed'));
		harness.onDidReplaceSession.fire({ from: draft, to: committed });
		harness.activeSessionObs.set(committed, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false });
		harness.onDidChangeSessions.fire({ added: [], removed: [committed], changed: [] });
		harness.activeSessionObs.set(existing, undefined);
		setActiveChat(existing, peer);
		await settle();
		harness.onDidDeleteChat.fire({ session: existing, sessionResource: existing.resource, chatResource: existing.mainChat.get().resource });
		await settle();
		assert.deepStrictEqual({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
			composition: { editor: true, auxiliaryBar: false }, panel: true,
		});
	});

	test('shared phone suspension preserves global preferences and resumes the focused owner', async () => {
		createDesktopController({ chatLayoutMode: 'chat-shared' });
		const session = makeSession(URI.parse('session:phone'));
		const peer = addPeerChat(session, URI.parse('chat:phone'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		setVisible(true, false);
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		openOrdinaryEditors('phone-a');
		await settle();
		harness.chatLayoutIsPhoneObs.set(true, undefined);
		setVisible(false, true);
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: true });
		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();
		assert.deepStrictEqual(editorState(), {
			resources: [], active: undefined, composition: { editor: true, auxiliaryBar: false }, panel: true,
		});
	});

	for (const quick of [false, true]) {
		for (const multiple of [false, true]) {
			test(`shared ${quick ? 'Quick Chat conversion' : 'same-resource draft submit'} applies existing preferences with multiple-visible=${multiple}`, async () => {
				createDesktopController({ chatLayoutMode: 'chat-shared' });
				const existing = makeSession(URI.parse('session:conversion-existing'));
				harness.activeSessionObs.set(existing, undefined);
				await settle();
				setVisible(true, false);
				harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
				await settle();
				const isCreated = observableValue('created', quick);
				const isQuickChat = observableValue('quick', quick);
				const transient = { ...makeSession(URI.parse('session:conversion-transient'), { isQuickChat: quick }), ...withCreatedStatus(isCreated), isQuickChat };
				harness.visibleSessionsObs.set(multiple ? [existing, transient] : [transient], undefined);
				harness.activeSessionObs.set(transient, undefined);
				await settle();
				setVisible(false, true);
				harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
				await settle();
				if (quick) {
					transaction(tx => {
						(transient.workspace as ISettableObservable<ISessionWorkspace | undefined>).set(makeTestWorkspace(), tx);
						isQuickChat.set(false, tx);
					});
				} else {
					isCreated.set(true, undefined);
				}
				await settle();
				assert.deepStrictEqual({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
					composition: { editor: true, auxiliaryBar: false }, panel: true,
				});
			});
		}
	}

	for (const mode of ['chat', 'chat-shared'] as const) {
		test(`${mode}: switching between a workspace child of a quick chat and the quick chat swaps their own compositions`, async () => {
			createDesktopController({ chatLayoutMode: mode });
			harness.onApplyWorkingSet = () => harness.editorGroupsHaveContent = harness.activeGroupEditors.length > 0;
			const { session, parent, child } = makeQuickChatWithWorkspaceChild();
			setActiveChat(session, child);
			harness.activeSessionObs.set(session, undefined);
			await settle();
			openOrdinaryEditors('child');
			setVisible(true, false);
			await settle();

			setActiveChat(session, parent);
			await settle();
			const parentShown = editorState();
			setActiveChat(session, child);
			await settle();

			assert.deepStrictEqual({ parentShown, childShownAgain: editorState() }, {
				parentShown: { resources: [], active: undefined, composition: { editor: false, auxiliaryBar: false }, panel: false },
				childShownAgain: { resources: ['/child-one.txt', '/child-two.txt'], active: '/child-two.txt', composition: { editor: mode === 'chat', auxiliaryBar: false }, panel: false },
			});
		});
	}

	test('per-chat same-session switching captures ordinary editor resources and active tab without a shutdown save', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		const session = makeSession(URI.parse('session:ordinary'));
		const peer = addPeerChat(session, URI.parse('chat:ordinary'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		openOrdinaryEditors('main');
		setVisible(true, true);
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual(editorState(), {
			resources: [], active: undefined, composition: { editor: false, auxiliaryBar: false }, panel: true,
		});
		openOrdinaryEditors('peer');
		setVisible(true, false);
		await settle();
		setActiveChat(session, session.mainChat.get());
		await settle();
		assert.deepStrictEqual(editorState(), {
			resources: ['/main-one.txt', '/main-two.txt'], active: '/main-two.txt', composition: { editor: true, auxiliaryBar: true }, panel: true,
		});
	});

	test('manual reload restores each mode independently, including shared closed and last-open composition', async () => {
		const storage = store.add(new TestStorageService());
		const session = makeSession(URI.parse('session:mode-reload'));
		const peer = addPeerChat(session, URI.parse('chat:mode-reload'));
		let controller: TestDesktopController | undefined;
		const reload = async (mode: 'chat-shared' | 'chat') => {
			controller?.dispose();
			harness = createTestHarness(store, { desktopLayout: true, chatLayoutMode: mode, workspaceFolders: [{ uri: URI.file('/repo') }] });
			harness.storageService = storage;
			harness.instaService.stub(IStorageService, storage);
			controller = store.add(harness.instaService.createInstance(TestDesktopController));
			harness.activeSessionObs.set(session, undefined);
			await settle();
		};
		await reload('chat');
		setVisible(true, true);
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		setActiveChat(session, peer);
		await settle();
		setVisible(false, true);
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		storage.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const perChatBefore = [
			SIDE_PANE_COMPOSITION_STORAGE_KEY, SIDE_PANE_PRE_HIDE_COMPOSITION_STORAGE_KEY, CHAT_LAYOUT_STATE_STORAGE_KEY,
		].map(key => storage.get(key, StorageScope.WORKSPACE));

		await reload('chat-shared');
		setVisible(true, false);
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		storage.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const sharedBefore = [
			'sessions.sharedChatLayout.sidePaneComposition', 'sessions.sharedChatLayout.sidePanePreHideComposition', 'sessions.singlePane.sharedChatLayoutState',
		].map(key => storage.get(key, StorageScope.WORKSPACE));
		await reload('chat-shared');
		assert.deepStrictEqual({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
			composition: { editor: false, auxiliaryBar: false }, panel: false,
		});
		setActiveChat(session, session.mainChat.get());
		await settle();
		harness.sidePaneStateBeforeHide = { editor: false, auxiliaryBar: true };
		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false });
		assert.deepStrictEqual([
			SIDE_PANE_COMPOSITION_STORAGE_KEY, SIDE_PANE_PRE_HIDE_COMPOSITION_STORAGE_KEY, CHAT_LAYOUT_STATE_STORAGE_KEY,
		].map(key => storage.get(key, StorageScope.WORKSPACE)), perChatBefore);
		const sharedAfterReopen = storage.get('sessions.sharedChatLayout.sidePaneComposition', StorageScope.WORKSPACE);

		await reload('chat');
		assert.deepStrictEqual({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
			composition: { editor: false, auxiliaryBar: false }, panel: false,
		});
		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual({ composition: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
			composition: { editor: false, auxiliaryBar: false }, panel: true,
		});
		assert.deepStrictEqual([
			'sessions.sharedChatLayout.sidePaneComposition', 'sessions.sharedChatLayout.sidePanePreHideComposition', 'sessions.singlePane.sharedChatLayoutState',
		].map(key => storage.get(key, StorageScope.WORKSPACE)), [sharedAfterReopen, ...sharedBefore.slice(1)]);
	});

	test('[R1] disabled: a same-session chat switch never affects the shared composition', async () => {
		createDesktopController({ chatLayoutMode: 'session-shared' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		setVisible(true, false);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false });

		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false }, 'disabled mode ignores the active chat identity');

		setActiveChat(session, session.mainChat.get());
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false });
	});

	test('[R-seed] enabling chat layout for the first time inherits the existing per-session state from the disabled key, and leaves it intact', async () => {
		const layoutState = [{
			sessionResource: 'session:a',
			editorWorkingSet: { id: 'ws-1', name: 'ws-1' },
		}];
		createDesktopController({ chatLayoutMode: 'chat', layoutState });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			[{ id: 'ws-1', name: 'ws-1' }],
			'the main chat (session-keyed owner) must inherit the working set seeded under the disabled-mode key'
		);

		const legacyRaw = harness.storageService.get('sessions.singlePane.layoutState', StorageScope.WORKSPACE);
		assert.notStrictEqual(legacyRaw, undefined, 'the legacy disabled-mode key must survive the one-time copy-forward read');
		assert.deepStrictEqual(JSON.parse(legacyRaw!), layoutState, 'the legacy key\'s content must be unchanged by the read');
	});

	test('[R-seed] a peer chat does not inherit the legacy session-keyed working set on its first visit', async () => {
		const layoutState = [{
			sessionResource: 'session:a',
			editorWorkingSet: { id: 'ws-1', name: 'ws-1' },
		}];
		createDesktopController({ useModal: 'some', chatLayoutMode: 'chat', layoutState });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		harness.applyWorkingSetCalls = [];

		setActiveChat(session, peer);
		await settle();

		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			['empty'],
			'a peer chat\'s first visit must not inherit the legacy session-keyed working set'
		);
	});

	test('[R-seed] a fresh controller restores a saved peer chat\'s own composition, working set and panel view, without pruning its entry or touching the main chat\'s legacy state', async () => {
		const layoutState = [{
			sessionResource: 'session:a',
			editorWorkingSet: { id: 'ws-legacy', name: 'ws-legacy' },
		}];
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat', layoutState });
		const firstRunStore = new DisposableStore();
		const controllerA = firstRunStore.add(harness.instaService.createInstance(TestDesktopController));

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [{ id: 'ws-legacy', name: 'ws-legacy' }], 'the main chat must still inherit the legacy session-keyed working set exactly once');

		setActiveChat(session, peer);
		await settle();
		setVisible(true, true);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.peer'), viewContainerLocation: ViewContainerLocation.Panel });
		await settle();
		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/peer-a.txt'))), store.add(new TestStubEditorInput(URI.file('/peer-b.txt')))];
		harness.activeEditorInput = harness.activeGroupEditors[1];
		const peerKey = controllerA.ownerKeyFor(session);
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const peerWorkingSetName = harness.saveWorkingSetCalls.at(-1);
		assert.notStrictEqual(peerWorkingSetName, undefined, 'the peer chat\'s own editor working set must be captured while it is the active chat');

		setActiveChat(session, session.mainChat.get());
		await settle();

		const legacyRawBefore = harness.storageService.get('sessions.singlePane.layoutState', StorageScope.WORKSPACE);
		assert.notStrictEqual(legacyRawBefore, undefined, 'the legacy session-keyed key must still exist after a peer chat is visited and switched away from');
		const chatLayoutStateRaw = harness.storageService.get(CHAT_LAYOUT_STATE_STORAGE_KEY, StorageScope.WORKSPACE);
		assert.notStrictEqual(chatLayoutStateRaw, undefined, 'the peer chat\'s own working set and panel view must be serialized under the per-chat key before reconstructing storage');
		const compositionRaw = harness.storageService.get(SIDE_PANE_COMPOSITION_STORAGE_KEY, StorageScope.WORKSPACE);
		firstRunStore.dispose();

		const reconstructedStorageService = store.add(new TestStorageService());
		reconstructedStorageService.store('sessions.singlePane.layoutState', legacyRawBefore!, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		reconstructedStorageService.store(CHAT_LAYOUT_STATE_STORAGE_KEY, chatLayoutStateRaw!, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		if (compositionRaw !== undefined) {
			reconstructedStorageService.store(SIDE_PANE_COMPOSITION_STORAGE_KEY, compositionRaw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		harness.instaService.set(IStorageService, reconstructedStorageService);
		harness.storageService = reconstructedStorageService;

		const controllerB = store.add(harness.instaService.createInstance(TestDesktopController));
		harness.openPaneCompositeCalls = [];
		harness.applyWorkingSetCalls = [];
		harness.partVisibility.set(Parts.PANEL_PART, false);
		harness.activeGroupEditors = [];
		harness.activeEditorInput = undefined;

		harness.activeSessionObs.set(session, undefined);
		await settle();
		harness.applyWorkingSetCalls = [];
		setActiveChat(session, peer);
		await settle();

		assert.deepStrictEqual(
			{ editor: harness.layoutService.isVisible(Parts.EDITOR_PART, mainWindow), auxiliaryBar: harness.layoutService.isVisible(Parts.AUXILIARYBAR_PART) },
			{ editor: true, auxiliaryBar: true },
			'a fresh controller must restore the saved peer chat\'s own composition, independent of the main chat'
		);
		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			[{ id: peerWorkingSetName, name: peerWorkingSetName }],
			'a fresh controller must restore the saved peer chat\'s own distinct editor working set'
		);
		assert.deepStrictEqual(
			harness.activeGroupEditors.map(editor => editor.resource?.toString()),
			[URI.file('/peer-a.txt').toString(), URI.file('/peer-b.txt').toString()],
			'a fresh controller restoring the peer\'s working set must reopen its exact saved editor resources, not just replay an opaque working-set id'
		);
		assert.strictEqual(
			editorState().active,
			'/peer-b.txt',
			'a fresh controller restoring the peer\'s working set must also restore its own active tab'
		);
		assert.strictEqual(harness.layoutService.isVisible(Parts.PANEL_PART), true, 'the peer\'s own persisted bottomVisible must be restored once it becomes the active chat');
		assert.deepStrictEqual(
			harness.openPaneCompositeCalls,
			[{ id: 'view.peer', location: ViewContainerLocation.Panel }],
			'restoring the peer\'s persisted bottomVisible must also restore its own panel view, not force it open merely to restore it'
		);
		assert.notStrictEqual(controllerB.composition(peerKey), undefined, 'the peer\'s composition catalog entry must not be pruned by a fresh controller restoring the main chat first');

		const legacyRawAfter = harness.storageService.get('sessions.singlePane.layoutState', StorageScope.WORKSPACE);
		assert.deepStrictEqual(legacyRawAfter, legacyRawBefore, 'restoring a saved peer chat on a fresh controller must not touch the legacy session-keyed key');
	});

	test('[R7] a fresh controller restores a saved peer chat\'s own bottomVisible independently of the main chat and of its panel view', async () => {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat' });
		const firstRunStore = new DisposableStore();
		const controllerA = firstRunStore.add(harness.instaService.createInstance(TestDesktopController));

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		setActiveChat(session, peer);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.peer'), viewContainerLocation: ViewContainerLocation.Panel });
		await settle();
		const peerKey = controllerA.ownerKeyFor(session);

		setActiveChat(session, session.mainChat.get());
		await settle();

		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const chatLayoutStateRaw = harness.storageService.get(CHAT_LAYOUT_STATE_STORAGE_KEY, StorageScope.WORKSPACE);
		assert.notStrictEqual(chatLayoutStateRaw, undefined, 'the peer chat\'s own bottomVisible must be serialized under the per-chat key before reconstructing storage');
		assert.ok((JSON.parse(chatLayoutStateRaw!) as { entries: { panelVisible?: boolean }[] }).entries.some(entry => entry.panelVisible === true), 'the serialized per-chat entries must include the peer\'s captured panelVisible');
		firstRunStore.dispose();

		const reconstructedStorageService = store.add(new TestStorageService());
		reconstructedStorageService.store(CHAT_LAYOUT_STATE_STORAGE_KEY, chatLayoutStateRaw!, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		harness.instaService.set(IStorageService, reconstructedStorageService);
		harness.storageService = reconstructedStorageService;

		const controllerB = store.add(harness.instaService.createInstance(TestDesktopController));
		harness.partVisibility.set(Parts.PANEL_PART, false);
		harness.setPartHiddenCalls = [];
		harness.openPaneCompositeCalls = [];

		harness.activeSessionObs.set(session, undefined);
		await settle();
		assert.strictEqual(harness.partVisibility.get(Parts.PANEL_PART), false, 'the main chat has no saved bottomVisible and must stay hidden on a fresh restart');
		assert.strictEqual(controllerB.capturedPanelVisibility(peerKey), true, 'the peer\'s own persisted bottomVisible must be loaded from storage even before it becomes the active chat, like its other per-chat state');

		setActiveChat(session, peer);
		await settle();

		assert.strictEqual(harness.partVisibility.get(Parts.PANEL_PART), true, 'switching to the saved peer chat on a fresh controller must restore its own persisted bottomVisible, independent of the main chat');
		assert.deepStrictEqual(
			harness.openPaneCompositeCalls,
			[{ id: 'view.peer', location: ViewContainerLocation.Panel }],
			'restoring bottomVisible must independently also restore the peer\'s own panel view, not just reveal the panel'
		);
	});

	test('[R7] a fresh controller keeps a saved peer\'s hidden bottom hidden without opening its remembered view, then restores that exact view once the bottom is shown', async () => {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat' });
		const firstRunStore = new DisposableStore();
		const controllerA = firstRunStore.add(harness.instaService.createInstance(TestDesktopController));

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		setActiveChat(session, peer);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.custom'), viewContainerLocation: ViewContainerLocation.Panel });
		await settle();
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: false });
		await settle();
		const peerKey = controllerA.ownerKeyFor(session);
		assert.strictEqual(controllerA.capturedPanelView(peerKey), 'view.custom', 'the peer\'s own remembered view must survive re-hiding the panel');

		setActiveChat(session, session.mainChat.get());
		await settle();
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const chatLayoutStateRaw = harness.storageService.get(CHAT_LAYOUT_STATE_STORAGE_KEY, StorageScope.WORKSPACE);
		assert.ok((JSON.parse(chatLayoutStateRaw!) as { entries: { panelVisible?: boolean; panelViewContainerId?: string }[] }).entries.some(entry => entry.panelVisible === false && entry.panelViewContainerId === 'view.custom'), 'the serialized per-chat entry must keep bottomVisible false alongside its remembered view, not discard either');
		firstRunStore.dispose();

		const reconstructedStorageService = store.add(new TestStorageService());
		reconstructedStorageService.store(CHAT_LAYOUT_STATE_STORAGE_KEY, chatLayoutStateRaw!, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		harness.instaService.set(IStorageService, reconstructedStorageService);
		harness.storageService = reconstructedStorageService;

		const controllerB = store.add(harness.instaService.createInstance(TestDesktopController));
		harness.partVisibility.set(Parts.PANEL_PART, false);
		harness.setPartHiddenCalls = [];
		harness.openPaneCompositeCalls = [];

		harness.activeSessionObs.set(session, undefined);
		await settle();
		setActiveChat(session, peer);
		await settle();

		assert.strictEqual(harness.partVisibility.get(Parts.PANEL_PART), false, 'a fresh controller restoring a peer whose bottom was saved hidden must keep it hidden, not open it to restore the view');
		assert.deepStrictEqual(harness.openPaneCompositeCalls, [], 'the remembered view must not be opened while the bottom stays hidden');
		assert.strictEqual(controllerB.capturedPanelView(peerKey), 'view.custom', 'the peer\'s remembered view must still be loaded from storage even while the bottom is hidden');

		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });
		await settle();

		assert.deepStrictEqual(
			harness.openPaneCompositeCalls,
			[{ id: 'view.custom', location: ViewContainerLocation.Panel }],
			'showing the bottom after a fresh restart must restore the peer\'s exact remembered view that survived reconstruction'
		);
	});

	test('[R7] a well-formed entry followed by a malformed entry discards the whole saved layout record rather than half-applying it', async () => {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat' });
		harness.storageService.store(CHAT_LAYOUT_STATE_STORAGE_KEY, JSON.stringify({
			version: 1,
			entries: [
				{ sessionResource: 'session:a', panelVisible: true },
				{ sessionResource: 'session:b', panelVisible: 'not-a-boolean' },
			],
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const logService = new RecordingLogService();
		harness.instaService.set(ILogService, logService);

		const controller = store.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		assert.strictEqual(controller.capturedPanelVisibility(URI.parse('session:a')), undefined, 'a record with any malformed entry must not leave an earlier valid entry partially applied');
		assert.strictEqual(logService.errors.length, 1, 'the malformed entry must be reported, not silently discarded while its valid sibling is kept');
		assert.strictEqual(harness.storageService.get(CHAT_LAYOUT_STATE_STORAGE_KEY, StorageScope.WORKSPACE), undefined, 'the unreadable record must be cleared so it does not keep failing to load');
	});

	test('[R7] a malformed panelVisible value discards the saved layout record instead of silently misreading it', async () => {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat' });
		harness.storageService.store(CHAT_LAYOUT_STATE_STORAGE_KEY, JSON.stringify({
			version: 1,
			entries: [{ sessionResource: 'session:a', panelVisible: 'yes' }],
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const logService = new RecordingLogService();
		harness.instaService.set(ILogService, logService);

		const controller = store.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		assert.strictEqual(controller.capturedPanelVisibility(URI.parse('session:a')), undefined, 'a non-boolean panelVisible must not be interpreted as valid data');
		assert.strictEqual(logService.errors.length, 1, 'a non-boolean panelVisible must be reported, not coerced or silently accepted');
	});

	test('[R7] a malformed editorWorkingSet shape discards the saved layout record instead of silently misreading it', async () => {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat' });
		harness.storageService.store(CHAT_LAYOUT_STATE_STORAGE_KEY, JSON.stringify({
			version: 1,
			entries: [{ sessionResource: 'session:a', editorWorkingSet: { id: 'missing-name-field' } }],
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		const logService = new RecordingLogService();
		harness.instaService.set(ILogService, logService);

		const controller = store.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		assert.strictEqual(controller.capturedWorkingSet(URI.parse('session:a')), undefined, 'an editorWorkingSet missing its required name field must not be accepted as valid');
		assert.strictEqual(logService.errors.length, 1, 'a malformed editorWorkingSet shape must be reported, not silently discarded');
	});

	test('[R5] enabled: same-group chat tab switching keeps each chat\'s own composition distinct', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set([session], undefined);
		await settle();

		openOrdinaryEditors('tab-main');
		setVisible(true, true);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: true });
		assert.deepStrictEqual(controller.composition(controller.ownerKeyFor(session)), { editor: true, auxiliaryBar: true });

		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'a first-visit peer without editors keeps the pane closed');

		setVisible(true, false);
		setVisible(false, false);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false });
		assert.deepStrictEqual(controller.composition(controller.ownerKeyFor(session)), { editor: false, auxiliaryBar: false });

		setActiveChat(session, main);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: true });

		setActiveChat(session, peer);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false });

	});

	test('[R5] enabled: toggling the side pane closed on A, visiting B, then reopening the side pane on A restores A\'s own composition', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		setVisible(true, true);
		await settle();
		assert.deepStrictEqual(controller.composition(controller.ownerKeyFor(sessionA)), { editor: true, auxiliaryBar: true });

		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'toggling closed hides both parts');

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		setVisible(false, true);
		await settle();
		assert.deepStrictEqual(controller.composition(controller.ownerKeyFor(sessionB)), { editor: false, auxiliaryBar: true });

		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'toggling closed on B hides both parts');

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: true }, 'reopening via the real toggle must restore A\'s own composition, not B\'s legacy pre-hide state');
	});

	test('chat: revisiting an owner first shown with the side pane closed keeps it closed', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		setVisible(false, false);
		await settle();

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		harness.activeSessionObs.set(sessionB, undefined);
		await settle();

		assert.deepStrictEqual({ composition: visible(), savedB: controller.composition(controller.ownerKeyFor(sessionB)) }, { composition: { editor: false, auxiliaryBar: false }, savedB: undefined });
	});

	for (const dockedOnly of [false, true]) {
		for (const peerChat of [false, true]) {
			test(`chat: opening an existing ${peerChat ? 'peer' : 'session'} with ${dockedOnly ? 'docked-only' : 'empty'} editors keeps the side pane closed`, async () => {
				createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
				const session = makeSession(URI.parse('session:empty-sidepane'));
				const main = session.mainChat.get();
				const peer = addPeerChat(session, URI.parse('chat:empty-sidepane'));
				const other = makeSession(URI.parse('session:other-sidepane'));
				harness.activeSessionObs.set(session, undefined);
				if (peerChat) {
					setActiveChat(session, peer);
				}
				await settle();
				if (dockedOnly) {
					const files = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
					harness.activeGroupEditors = [files];
					harness.activeEditorInput = files;
				}
				setVisible(!dockedOnly, dockedOnly);
				await settle();
				if (peerChat) {
					setActiveChat(session, main);
				} else {
					harness.activeSessionObs.set(other, undefined);
				}
				await settle();
				openOrdinaryEditors('outgoing');
				setVisible(true, false);
				await settle();
				if (peerChat) {
					setActiveChat(session, peer);
				} else {
					harness.activeSessionObs.set(session, undefined);
				}
				await settle();
				const afterOpen = visible();
				harness.layoutService.toggleSidePane();
				await settle();
				assert.deepStrictEqual({ afterOpen, explicitlyOpened: harness.layoutService.isSidePaneVisible() }, {
					afterOpen: { editor: false, auxiliaryBar: false },
					explicitlyOpened: true,
				});
			});
		}
	}

	for (const sameResource of [false, true]) {
		for (const activeAtSubmit of [false, true]) {
			test(`chat: docked-only draft submission preserves only the active transition (sameResource=${sameResource}, active=${activeAtSubmit})`, async () => {
				createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
				const isCreated = observableValue('isCreated', false);
				const draft = { ...makeSession(URI.parse('session:docked-draft'), { isCreated: false }), ...withCreatedStatus(isCreated) };
				const other = makeSession(URI.parse('session:docked-other'));
				harness.activeSessionObs.set(draft, undefined);
				await settle();
				setVisible(false, false);
				harness.layoutService.toggleSidePane();
				await settle();
				const draftVisible = visible();
				if (!activeAtSubmit) {
					harness.activeSessionObs.set(other, undefined);
					await settle();
				}
				const beforeSubmit = visible();
				const committed = makeSession(sameResource ? draft.resource : URI.parse('session:docked-committed'));
				transaction(tx => {
					isCreated.set(true, tx);
					harness.onDidReplaceSession.fire({ from: draft, to: committed });
					if (activeAtSubmit) {
						harness.activeSessionObs.set(committed, tx);
					}
				});
				await settle();
				const afterSubmit = visible();
				harness.activeSessionObs.set(other, undefined);
				await settle();
				harness.activeSessionObs.set(committed, undefined);
				await settle();
				assert.deepStrictEqual({ draftVisible, beforeSubmit, afterSubmit, reopened: visible() }, {
					draftVisible: { editor: false, auxiliaryBar: true },
					beforeSubmit: activeAtSubmit ? draftVisible : { editor: false, auxiliaryBar: false },
					afterSubmit: activeAtSubmit ? draftVisible : { editor: false, auxiliaryBar: false },
					reopened: { editor: false, auxiliaryBar: false },
				});
			});
		}
	}

	for (const sameResource of [false, true]) {
		test(`chat: a session submitted with a closed pane explicitly reopens both areas (sameResource=${sameResource})`, async () => {
			createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
			const isCreated = observableValue('isCreated', false);
			const draft = { ...makeSession(URI.parse('session:closed-submit'), { isCreated: false }), ...withCreatedStatus(isCreated) };
			harness.activeSessionObs.set(draft, undefined);
			await settle();
			setVisible(false, true);
			harness.layoutService.toggleSidePane();
			await settle();
			harness.layoutService.toggleSidePane();
			await settle();
			const draftReopened = visible();
			harness.layoutService.toggleSidePane();
			await settle();
			const committed = makeSession(sameResource ? draft.resource : URI.parse('session:closed-committed'));
			transaction(tx => {
				isCreated.set(true, tx);
				harness.onDidReplaceSession.fire({ from: draft, to: committed });
				harness.activeSessionObs.set(committed, tx);
			});
			await settle();
			const afterSubmit = visible();
			harness.layoutService.toggleSidePane();
			await settle();
			assert.deepStrictEqual({ draftReopened, afterSubmit, explicitlyOpened: visible() }, {
				draftReopened: { editor: false, auxiliaryBar: true },
				afterSubmit: { editor: false, auxiliaryBar: false },
				explicitlyOpened: { editor: true, auxiliaryBar: true },
			});
		});
	}

	test('chat: a nested session submitted with a closed pane explicitly reopens both areas', async () => {
		createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
		const session = makeSession(URI.parse('session:nested-closed-submit'));
		const status = observableValue('nestedStatus', SessionStatus.Untitled);
		const nested = addPeerChat(session, URI.parse('chat:nested-closed-submit'), { status });
		harness.activeSessionObs.set(session, undefined);
		await settle();
		setActiveChat(session, nested);
		await settle();
		setVisible(false, true);
		harness.layoutService.toggleSidePane();
		harness.layoutService.toggleSidePane();
		await settle();
		const draftReopened = visible();
		harness.layoutService.toggleSidePane();
		status.set(SessionStatus.Completed, undefined);
		await settle();
		const afterSubmit = visible();
		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual({ draftReopened, afterSubmit, explicitlyOpened: visible() }, {
			draftReopened: { editor: false, auxiliaryBar: true },
			afterSubmit: { editor: false, auxiliaryBar: false },
			explicitlyOpened: { editor: true, auxiliaryBar: true },
		});
	});

	test('chat: a new nested session keeps its docked-only pane through submission but not a later visit', async () => {
		createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
		const session = makeSession(URI.parse('session:nested-draft'));
		const main = session.mainChat.get();
		const status = observableValue('nestedStatus', SessionStatus.Untitled);
		const nested = addPeerChat(session, URI.parse('chat:nested-draft'), { status });
		harness.activeSessionObs.set(session, undefined);
		await settle();
		setVisible(false, true);
		setActiveChat(session, nested);
		await settle();
		setVisible(false, true);
		await settle();
		setActiveChat(session, main);
		await settle();
		setActiveChat(session, nested);
		await settle();
		const draftReopened = visible();
		const beforeSubmit = visible();
		status.set(SessionStatus.Completed, undefined);
		await settle();
		const afterSubmit = visible();
		setActiveChat(session, main);
		await settle();
		setActiveChat(session, nested);
		await settle();
		assert.deepStrictEqual({ draftReopened, beforeSubmit, afterSubmit, reopened: visible() }, {
			draftReopened: { editor: false, auxiliaryBar: true },
			beforeSubmit: { editor: false, auxiliaryBar: true },
			afterSubmit: { editor: false, auxiliaryBar: true },
			reopened: { editor: false, auxiliaryBar: false },
		});
	});

	for (const auxiliaryBarVisible of [false, true]) {
		test(`chat: a nested draft does not reveal an empty Editor from Existing defaults (Details=${auxiliaryBarVisible})`, async () => {
			createDesktopController({
				chatLayoutMode: 'chat', activateAux: true,
				sidePaneVisibilityState: { editorVisible: true, auxiliaryBarVisible },
			});
			const session = makeSession(URI.parse('session:nested-empty-defaults'));
			const nested = addPeerChat(session, URI.parse('chat:nested-empty-defaults'), { status: observableValue('nestedStatus', SessionStatus.Untitled) });
			harness.activeSessionObs.set(session, undefined);
			await settle();
			setActiveChat(session, nested);
			await settle();
			assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false });
		});
	}

	test('chat: a nested draft keeps its saved docked-only pane while workspace restoration is pending', async () => {
		createDesktopController({ chatLayoutMode: 'chat', activateAux: true });
		const session = makeSession(URI.parse('session:nested-pending'));
		const main = session.mainChat.get();
		const nested = addPeerChat(session, URI.parse('chat:nested-pending'), { status: observableValue('nestedStatus', SessionStatus.Untitled) });
		harness.activeSessionObs.set(session, undefined);
		await settle();
		setActiveChat(session, nested);
		await settle();
		setVisible(false, true);
		await settle();
		setActiveChat(session, main);
		await settle();
		setVisible(false, true);
		harness.workspaceFolders = [];
		harness.onDidChangeWorkspaceFolders.fire();
		setActiveChat(session, nested);
		await settle();
		const whilePending = visible();
		harness.workspaceFolders = [{ uri: URI.file('/repo') }];
		harness.onDidChangeWorkspaceFolders.fire();
		await settle();
		assert.deepStrictEqual({ whilePending, restored: visible() }, {
			whilePending: { editor: false, auxiliaryBar: true },
			restored: { editor: false, auxiliaryBar: true },
		});
	});

	test('chat: explicitly opening the pane while workspace restoration is pending keeps it open', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		const target = makeSession(URI.parse('session:delayed-target'));
		const other = makeSession(URI.parse('session:delayed-other'));
		harness.activeSessionObs.set(target, undefined);
		await settle();
		setVisible(true, false);
		harness.activeSessionObs.set(other, undefined);
		await settle();
		openOrdinaryEditors('delayed-outgoing');
		setVisible(true, false);
		harness.workspaceFolders = [];
		harness.onDidChangeWorkspaceFolders.fire();
		harness.activeSessionObs.set(target, undefined);
		await settle();
		const whilePending = visible();
		harness.layoutService.toggleSidePane();
		harness.workspaceFolders = [{ uri: URI.file('/repo') }];
		harness.onDidChangeWorkspaceFolders.fire();
		await settle();
		assert.deepStrictEqual({ whilePending, explicitlyOpened: harness.layoutService.isSidePaneVisible() }, {
			whilePending: { editor: false, auxiliaryBar: false },
			explicitlyOpened: true,
		});
	});

	for (const editor of [false, true]) {
		test(`chat: explicitly revealing ${editor ? 'Editor' : 'Details'} during working-set application keeps it open`, async () => {
			createDesktopController({ chatLayoutMode: 'chat' });
			const target = makeSession(URI.parse('session:applying-target'));
			const other = makeSession(URI.parse('session:applying-other'));
			harness.activeSessionObs.set(target, undefined);
			await settle();
			setVisible(true, false);
			harness.activeSessionObs.set(other, undefined);
			await settle();
			harness.onApplyWorkingSet = () => {
				if (editor) {
					harness.layoutService.revealEditorPartExplicitly();
				} else {
					harness.layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);
				}
			};
			harness.activeSessionObs.set(target, undefined);
			await settle();
			assert.deepStrictEqual(visible(), { editor, auxiliaryBar: !editor });
		});
	}

	test('[R5] a fresh controller backed by an independently reconstructed storage service restores A\'s own normal-toggle last-open composition, not B\'s, with no geometry involved', async () => {
		harness = createTestHarness(store, { desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }], chatLayoutMode: 'chat' });
		const firstRunStore = new DisposableStore();
		const controllerA = firstRunStore.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		const ownerKeyA = controllerA.ownerKeyFor(sessionA);
		const ownerKeyB = controllerA.ownerKeyFor(sessionB);
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		setVisible(true, true);
		await settle();
		assert.deepStrictEqual(controllerA.composition(ownerKeyA), { editor: true, auxiliaryBar: true });

		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'closing A via the real toggle hides both parts');
		assert.deepStrictEqual(controllerA.preHideComposition(ownerKeyA), { editor: true, auxiliaryBar: true }, 'A\'s own normal-toggle last-open composition must be captured before the controller is recreated');

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		setVisible(false, true);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'closing B via the real toggle hides both parts and overwrites the shared legacy before-hide cache with B\'s own state, not A\'s');

		const rawCurrent = harness.storageService.get(SIDE_PANE_COMPOSITION_STORAGE_KEY, StorageScope.WORKSPACE);
		const rawPreHide = harness.storageService.get(SIDE_PANE_PRE_HIDE_COMPOSITION_STORAGE_KEY, StorageScope.WORKSPACE);
		assert.notStrictEqual(rawPreHide, undefined, 'a serialized pre-hide composition entry must exist before reconstructing storage');
		firstRunStore.dispose();

		const reconstructedStorageService = store.add(new TestStorageService());
		if (rawCurrent !== undefined) {
			reconstructedStorageService.store(SIDE_PANE_COMPOSITION_STORAGE_KEY, rawCurrent, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		if (rawPreHide !== undefined) {
			reconstructedStorageService.store(SIDE_PANE_PRE_HIDE_COMPOSITION_STORAGE_KEY, rawPreHide, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		harness.instaService.set(IStorageService, reconstructedStorageService);
		harness.storageService = reconstructedStorageService;

		const controllerB = store.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'A\'s own composition at the time it was hidden must be reapplied unchanged by a fresh controller reading the reconstructed storage');

		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: true }, 'a fresh controller reading an independently reconstructed storage service must restore A\'s own persisted normal-toggle last-open composition, not B\'s and not a default');
		assert.deepStrictEqual(controllerB.preHideComposition(ownerKeyB), { editor: false, auxiliaryBar: true }, 'B\'s own persisted normal-toggle last-open composition must also survive the reconstruction, unaffected by A\'s restore');
	});

	test('[R5] enabled: focusing owners restores each saved composition after initial activation', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const both = addPeerChat(session, URI.parse('chat:both'));
		const editorOnly = addPeerChat(session, URI.parse('chat:editorOnly'));
		const auxOnly = addPeerChat(session, URI.parse('chat:auxOnly'));
		const neither = addPeerChat(session, URI.parse('chat:neither'));
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set([session], undefined);
		await settle();

		const cases: readonly { readonly chat: IChat; readonly editor: boolean; readonly auxiliaryBar: boolean }[] = [
			{ chat: both, editor: true, auxiliaryBar: true },
			{ chat: editorOnly, editor: true, auxiliaryBar: false },
			{ chat: auxOnly, editor: false, auxiliaryBar: true },
			{ chat: neither, editor: false, auxiliaryBar: false },
		];

		for (const c of cases) {
			setActiveChat(session, c.chat);
			await settle();
			if (c.editor) {
				openOrdinaryEditors(c.chat.resource.path);
			}
			setVisible(true, false);
			setVisible(c.editor, c.auxiliaryBar);
			await settle();
		}

		for (const c of cases) {
			setActiveChat(session, c.chat);
			await settle();
			assert.deepStrictEqual({
				visible: visible(),
				stored: controller.composition(controller.ownerKeyFor(session)),
			}, {
				visible: { editor: c.editor, auxiliaryBar: c.editor && c.auxiliaryBar },
				stored: { editor: c.editor, auxiliaryBar: c.auxiliaryBar },
			}, `focusing ${c.chat.resource.toString()} must restore its saved composition`);
		}
	});

	test('[R5] enabled: side-pane visibility stays global while two sessions are simultaneously visible', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		setVisible(true, true);
		await settle();
		const keyA = controller.ownerKeyFor(sessionA);
		assert.deepStrictEqual(controller.composition(keyA), { editor: true, auxiliaryBar: true });

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		setVisible(true, false);
		setVisible(false, false);
		await settle();
		const keyB = controller.ownerKeyFor(sessionB);
		assert.deepStrictEqual(controller.composition(keyB), { editor: false, auxiliaryBar: false });

		harness.visibleSessionsObs.set([sessionA, sessionB], undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'becoming multi-visible while B is focused must keep B\'s own composition on screen');

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: false }, 'focusing A while both remain visible must not reveal its saved composition');

		setVisible(true, false);
		await settle();
		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		assert.deepStrictEqual({
			visible: visible(),
			compositionA: controller.composition(keyA),
			compositionB: controller.composition(keyB),
		}, {
			visible: { editor: true, auxiliaryBar: false },
			compositionA: { editor: true, auxiliaryBar: true },
			compositionB: { editor: false, auxiliaryBar: false },
		}, 'multi-visible side-pane changes must stay global without overwriting either owner');
	});

	test('[R5] enabled: pane visibility stays global while multiple chats in one session are visible', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:multiple-chats'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:peer'));

		setActiveChat(session, peer);
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set([session], undefined);
		await settle();
		setVisible(true, false);
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.peer'), viewContainerLocation: ViewContainerLocation.Panel });
		await settle();
		const peerKey = controller.ownerKeyFor(session);

		setActiveChat(session, main);
		await settle();
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.main'), viewContainerLocation: ViewContainerLocation.Panel });
		setVisible(false, true);
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		const mainKey = controller.ownerKeyFor(session);

		harness.additionalShownChatsObs.set(1, undefined);
		await settle();
		harness.openPaneCompositeCalls = [];
		setActiveChat(session, peer);
		await settle();
		const afterPeerFocus = {
			composition: visible(),
			panelVisible: harness.layoutService.isVisible(Parts.PANEL_PART),
			openedViews: [...harness.openPaneCompositeCalls],
		};

		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		setVisible(true, true);
		await settle();
		harness.openPaneCompositeCalls = [];
		setActiveChat(session, main);
		await settle();

		assert.deepStrictEqual({
			afterPeerFocus,
			afterMainFocus: {
				composition: visible(),
				panelVisible: harness.layoutService.isVisible(Parts.PANEL_PART),
				openedViews: [...harness.openPaneCompositeCalls],
			},
			mainComposition: controller.composition(mainKey),
			peerComposition: controller.composition(peerKey),
		}, {
			afterPeerFocus: {
				composition: { editor: false, auxiliaryBar: true },
				panelVisible: false,
				openedViews: [],
			},
			afterMainFocus: {
				composition: { editor: true, auxiliaryBar: true },
				panelVisible: true,
				openedViews: [{ id: 'view.main', location: ViewContainerLocation.Panel }],
			},
			mainComposition: { editor: false, auxiliaryBar: true },
			peerComposition: { editor: true, auxiliaryBar: false },
		});
	});

	type SidePaneTabs = 'Changes' | 'Browser' | 'Changes and Browser';

	/** Maximizes the focused pane as the grid does: it is maximized before the chats of the panes it hides stop showing. */
	function maximizePane(hiddenChats: number): void {
		harness.paneMaximizedObs.set(true, undefined);
		harness.additionalShownChatsObs.set(harness.additionalShownChatsObs.get() - hiddenChats, undefined);
	}

	/** Restores the maximized pane as the grid does: the chats of the panes it hid show before it stops being maximized. */
	function restorePane(hiddenChats: number): void {
		harness.additionalShownChatsObs.set(harness.additionalShownChatsObs.get() + hiddenChats, undefined);
		harness.paneMaximizedObs.set(false, undefined);
	}

	function paneState() {
		return { sidePane: visible(), panel: harness.layoutService.isVisible(Parts.PANEL_PART) };
	}

	/** Shows `session` alone, saving its side pane and bottom panel open or closed, then shows `other` beside it. */
	async function showBesideSavedLayout(session: ITestSessionWithChat, other: ITestSessionWithChat, savedOpen: boolean): Promise<void> {
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set([session], undefined);
		await settle();
		setVisible(true, true);
		harness.layoutService.setPartHidden(!savedOpen, Parts.PANEL_PART);
		if (!savedOpen) {
			harness.layoutService.toggleSidePane();
		}
		await settle();
		harness.visibleSessionsObs.set([session, other], undefined);
		await settle();
	}

	/** Opens the side pane of `session` with only `tabs`, and the bottom panel, which several shown chats share. */
	async function openSidePane(session: ITestSessionWithChat, tabs: SidePaneTabs): Promise<void> {
		const changes = store.add(harness.instaService.createInstance(SessionChangesEditorInput, harness.sessionChangesService.getChangesEditorResource(session.resource)));
		const browser = store.add(new TestStubEditorInput(URI.parse(`browser://${session.resource.path}`)));
		harness.activeGroupEditors = tabs === 'Changes' ? [changes] : tabs === 'Browser' ? [browser] : [changes, browser];
		harness.activeEditorInput = harness.activeGroupEditors[0];
		harness.onDidEditorsChange.fire();
		harness.onDidActiveEditorChange.fire();
		setVisible(true, true);
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
	}

	for (const savedOpen of [true, false]) {
		for (const tabs of ['Changes', 'Browser', 'Changes and Browser'] as const) {
			test(`[R5] enabled: maximizing and restoring a session pane keeps a side pane with ${tabs} and the bottom panel as they were (saved ${savedOpen ? 'open' : 'closed'})`, async () => {
				const controller = createDesktopController({ chatLayoutMode: 'chat' });
				await settle();
				const sessionA = makeSession(URI.parse('session:a'));
				await showBesideSavedLayout(sessionA, makeSession(URI.parse('session:b')), savedOpen);
				const keyA = controller.ownerKeyFor(sessionA);
				await openSidePane(sessionA, tabs);
				const before = paneState();

				maximizePane(1);
				await settle();
				const maximized = paneState();
				restorePane(1);
				await settle();

				assert.deepStrictEqual({
					maximized,
					restored: paneState(),
					savedA: { composition: controller.composition(keyA), panel: controller.capturedPanelVisibility(keyA) },
				}, {
					maximized: before,
					restored: before,
					savedA: { composition: { editor: savedOpen, auxiliaryBar: savedOpen }, panel: savedOpen },
				});
			});
		}
	}

	test('[R5] enabled: maximizing a pane of a window that starts with two panes shown keeps its Changes-only side pane', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		transaction(tx => {
			harness.activeSessionObs.set(sessionA, tx);
			harness.visibleSessionsObs.set([sessionA, sessionB], tx);
		});
		await settle();
		await openSidePane(sessionA, 'Changes');
		const before = paneState();

		maximizePane(1);
		await settle();
		const maximized = paneState();
		restorePane(1);
		await settle();

		assert.deepStrictEqual({ maximized, restored: paneState() }, { maximized: before, restored: before });
	});

	test('[R5] enabled: toggling the side pane and the bottom panel of a maximized pane does not overwrite what its chat saved', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		await showBesideSavedLayout(sessionA, makeSession(URI.parse('session:b')), true);
		const keyA = controller.ownerKeyFor(sessionA);
		await openSidePane(sessionA, 'Browser');
		const saved = () => ({ composition: controller.composition(keyA), preHide: controller.preHideComposition(keyA), panel: controller.capturedPanelVisibility(keyA) });
		const before = saved();

		maximizePane(1);
		await settle();
		harness.layoutService.toggleSidePane();
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		const toggled = paneState();
		restorePane(1);
		await settle();

		assert.deepStrictEqual({ toggled, restored: paneState(), saved: saved() }, {
			toggled: { sidePane: { editor: false, auxiliaryBar: false }, panel: false },
			restored: { sidePane: { editor: false, auxiliaryBar: false }, panel: false },
			saved: before,
		});
	});

	test('[R5] enabled: closing the pane a maximized pane hides applies what the remaining chat saved', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		await showBesideSavedLayout(sessionA, makeSession(URI.parse('session:b')), false);
		await openSidePane(sessionA, 'Browser');
		const before = paneState();

		maximizePane(1);
		await settle();
		const maximized = paneState();
		// The grid leaves the closed pane, whose chat it hid, then stops being maximized.
		transaction(tx => {
			harness.visibleSessionsObs.set([sessionA], tx);
			harness.additionalShownChatsObs.set(0, tx);
		});
		harness.paneMaximizedObs.set(false, undefined);
		await settle();

		assert.deepStrictEqual({ maximized, closed: paneState() }, {
			maximized: before,
			closed: { sidePane: { editor: false, auxiliaryBar: false }, panel: false },
		});
	});

	test('[R5] enabled: closing a split chat of a maximized pane keeps the side pane until the grid shows one chat', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		harness.activeSessionObs.set(sessionA, undefined);
		harness.visibleSessionsObs.set([sessionA], undefined);
		await settle();
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		harness.layoutService.toggleSidePane();
		await settle();
		// A shows a second chat split beside its own, then B shows beside A.
		harness.additionalShownChatsObs.set(1, undefined);
		harness.visibleSessionsObs.set([sessionA, makeSession(URI.parse('session:b'))], undefined);
		await settle();
		await openSidePane(sessionA, 'Changes');
		const before = paneState();

		maximizePane(1);
		await settle();
		harness.additionalShownChatsObs.set(-1, undefined);
		await settle();
		const splitClosed = paneState();
		restorePane(1);
		await settle();
		const restored = paneState();
		harness.visibleSessionsObs.set([sessionA], undefined);
		harness.additionalShownChatsObs.set(0, undefined);
		await settle();

		assert.deepStrictEqual({ splitClosed, restored, closed: paneState() }, {
			splitClosed: before,
			restored: before,
			closed: { sidePane: { editor: false, auxiliaryBar: false }, panel: false },
		});
	});

	test('[R5] enabled: closing the other of two shown panes applies what the remaining chat saved', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		await showBesideSavedLayout(sessionA, makeSession(URI.parse('session:b')), false);
		await openSidePane(sessionA, 'Browser');

		harness.visibleSessionsObs.set([sessionA], undefined);
		await settle();

		assert.deepStrictEqual(paneState(), { sidePane: { editor: false, auxiliaryBar: false }, panel: false });
	});

	test('[R5] enabled: switching the chat of a maximized pane keeps visibility window-global and does not overwrite what the other chat saved', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		const a1 = sessionA.mainChat.get();
		const a2 = addPeerChat(sessionA, URI.parse('chat:a2'));
		harness.activeSessionObs.set(sessionA, undefined);
		harness.visibleSessionsObs.set([sessionA], undefined);
		setActiveChat(sessionA, a2);
		await settle();
		setVisible(true, true);
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		harness.layoutService.toggleSidePane();
		await settle();
		const keyA2 = controller.ownerKeyFor(sessionA);
		const savedA2 = () => ({ composition: controller.composition(keyA2), panel: controller.capturedPanelVisibility(keyA2) });
		const saved = savedA2();
		setActiveChat(sessionA, a1);
		await settle();
		harness.visibleSessionsObs.set([sessionA, makeSession(URI.parse('session:b'))], undefined);
		await settle();
		await openSidePane(sessionA, 'Browser');
		const before = paneState();

		maximizePane(1);
		await settle();
		setActiveChat(sessionA, a2);
		await settle();
		const switched = paneState();
		restorePane(1);
		await settle();

		assert.deepStrictEqual({ switched, restored: paneState(), saved, savedA2: savedA2() }, {
			switched: before,
			restored: before,
			saved: { composition: { editor: false, auxiliaryBar: false }, panel: false },
			savedA2: saved,
		});
	});

	test('[R5] enabled: a phone layout round trip of a maximized pane keeps the side pane and the bottom panel as they were', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		await showBesideSavedLayout(sessionA, makeSession(URI.parse('session:b')), false);
		const keyA = controller.ownerKeyFor(sessionA);
		await openSidePane(sessionA, 'Browser');
		maximizePane(1);
		await settle();
		const before = paneState();

		// The phone layout shows the maximized pane alone, which the grid keeps maximized.
		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await settle();
		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();

		assert.deepStrictEqual({ returned: paneState(), savedA: { composition: controller.composition(keyA), panel: controller.capturedPanelVisibility(keyA) } }, {
			returned: before,
			savedA: { composition: { editor: false, auxiliaryBar: false }, panel: false },
		});
	});

	test('[R5] enabled: dismissing a custom view over a maximized pane keeps the bottom panel as it was', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();
		const sessionA = makeSession(URI.parse('session:a'));
		await showBesideSavedLayout(sessionA, makeSession(URI.parse('session:b')), false);
		await openSidePane(sessionA, 'Browser');
		maximizePane(1);
		await settle();
		const before = paneState();

		harness.partVisibility.set(Parts.CUSTOM_VIEW_GRID_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.CUSTOM_VIEW_GRID_PART, visible: true });
		await settle();
		harness.partVisibility.set(Parts.CUSTOM_VIEW_GRID_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.CUSTOM_VIEW_GRID_PART, visible: false });
		await settle();

		assert.deepStrictEqual(paneState(), before);
	});

	test('chat-shared: a maximized Quick Chat keeps its panel toggles window-global, then shows its own panel once it is the only chat shown', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat-shared' });
		await settle();
		const quickChat = makeSession(URI.parse('session:quick'), { isQuickChat: true });
		harness.activeSessionObs.set(quickChat, undefined);
		harness.visibleSessionsObs.set([quickChat], undefined);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		const keyQuickChat = controller.ownerKeyFor(quickChat);
		const sharedExistingKey = URI.from({ scheme: 'vscode-chat-layout-visibility', path: '/existing' });
		const sharedExisting = controller.capturedPanelVisibility(sharedExistingKey);
		harness.visibleSessionsObs.set([quickChat, makeSession(URI.parse('session:existing'))], undefined);
		await settle();

		maximizePane(1);
		await settle();
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		const toggled = { panel: harness.layoutService.isVisible(Parts.PANEL_PART), quickChat: controller.capturedPanelVisibility(keyQuickChat), sharedExisting: controller.capturedPanelVisibility(sharedExistingKey) };
		restorePane(1);
		await settle();
		harness.visibleSessionsObs.set([quickChat], undefined);
		await settle();

		assert.deepStrictEqual({ toggled, alone: harness.layoutService.isVisible(Parts.PANEL_PART) }, {
			toggled: { panel: false, quickChat: true, sharedExisting },
			alone: true,
		});
	});

	test('[R5] enabled: focused owner editor working set round-trips while two sessions are simultaneously visible', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		harness.visibleEditorsList = [{} as never];

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		assert.deepStrictEqual(harness.applyWorkingSetCalls, ['empty'], 'B\'s first visit starts with an empty working set');
		assert.deepStrictEqual(harness.saveWorkingSetCalls, ['session-working-set:session:a'], 'switching away from A must save A\'s working set');
		harness.visibleEditorsList = [{} as never];

		harness.visibleSessionsObs.set([sessionA, sessionB], undefined);
		await settle();
		harness.applyWorkingSetCalls = [];
		harness.saveWorkingSetCalls = [];

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		assert.deepStrictEqual(harness.saveWorkingSetCalls, ['session-working-set:session:b'], 'switching focus to A while both remain visible must still save B\'s outgoing working set');
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [{ id: 'session-working-set:session:a', name: 'session-working-set:session:a' }], 'switching focus to A while both remain visible must apply A\'s own saved working set');
		harness.visibleEditorsList = [{} as never];
		harness.applyWorkingSetCalls = [];
		harness.saveWorkingSetCalls = [];

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		assert.deepStrictEqual(harness.saveWorkingSetCalls, ['session-working-set:session:a'], 'switching focus back to B while both remain visible must still save A\'s outgoing working set');
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [{ id: 'session-working-set:session:b', name: 'session-working-set:session:b' }], 'switching focus back to B while both remain visible must apply B\'s own saved working set, not A\'s');
	});

	test('[R5] enabled: panel visibility stays global while panel views remain owner-scoped with two visible sessions', async () => {
		createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });
		await settle();

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.b'), viewContainerLocation: ViewContainerLocation.Panel });
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();

		harness.visibleSessionsObs.set([sessionA, sessionB], undefined);
		await settle();
		assert.strictEqual(harness.layoutService.isVisible(Parts.PANEL_PART), false, 'becoming multi-visible while B is focused must keep B\'s own (hidden) panel state');

		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		assert.deepStrictEqual({
			panelVisible: harness.layoutService.isVisible(Parts.PANEL_PART),
			openedViews: harness.openPaneCompositeCalls,
		}, {
			panelVisible: false,
			openedViews: [],
		}, 'focusing A while both remain visible must preserve the global hidden state without opening content');

		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }], 'showing the global panel while A is focused must restore A\'s own panel view');
		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		assert.deepStrictEqual({
			panelVisible: harness.layoutService.isVisible(Parts.PANEL_PART),
			openedViews: harness.openPaneCompositeCalls,
		}, {
			panelVisible: true,
			openedViews: [{ id: 'view.b', location: ViewContainerLocation.Panel }],
		}, 'focusing B must keep the global panel visible while restoring B\'s own panel view');
	});

	test('[R5] enabled: global panel visibility changes do not overwrite owner state while panel view changes remain owner-scoped', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		const aKey = controller.ownerKeyFor(sessionA);

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		const bKey = controller.ownerKeyFor(sessionB);

		harness.visibleSessionsObs.set([sessionA, sessionB], undefined);
		await settle();
		harness.layoutService.setPartHidden(true, Parts.PANEL_PART);
		await settle();
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		await settle();
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.b'), viewContainerLocation: ViewContainerLocation.Panel });
		await settle();
		assert.deepStrictEqual({
			panelVisible: harness.layoutService.isVisible(Parts.PANEL_PART),
			aVisibility: controller.capturedPanelVisibility(aKey),
			bVisibility: controller.capturedPanelVisibility(bKey),
			aView: controller.capturedPanelView(aKey),
		}, {
			panelVisible: true,
			aVisibility: false,
			bVisibility: true,
			aView: 'view.b',
		}, 'multi-visible visibility changes must stay global while the focused owner still captures panel content');
	});

	test('[R8] a confirmed peer-chat deletion clears only that owner\'s composition', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		setVisible(true, true);
		await settle();
		const mainKey = controller.ownerKeyFor(session);
		assert.notStrictEqual(controller.composition(mainKey), undefined, 'the main chat\'s composition must be captured before the peer deletion');

		setActiveChat(session, peer);
		await settle();
		setVisible(false, true);
		await settle();
		const peerKey = controller.ownerKeyFor(session);
		assert.notStrictEqual(controller.composition(peerKey), undefined, 'the peer chat\'s composition must be captured before deletion');

		const event: IChatDeletedEvent = { session, sessionResource: session.resource, chatResource: peer.resource };
		harness.onDidDeleteChat.fire(event);
		await settle();

		assert.strictEqual(controller.composition(peerKey), undefined, 'a confirmed chat deletion clears its owner composition');
		assert.notStrictEqual(controller.composition(mainKey), undefined, 'the main chat\'s composition is unaffected by a peer deletion');
	});

	test('[R8] a confirmed peer-chat deletion also forgets its captured editor working set and panel visibility/view', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		setActiveChat(session, peer);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.peer'), viewContainerLocation: ViewContainerLocation.Panel });
		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/peer-handle.txt')))];
		await settle();
		const peerKey = controller.ownerKeyFor(session);
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		assert.notStrictEqual(controller.capturedWorkingSet(peerKey), undefined, 'the peer chat\'s editor working set must be captured before deletion');
		assert.strictEqual(controller.capturedPanelVisibility(peerKey), true, 'the peer chat\'s panel visibility must be captured before deletion');
		assert.strictEqual(controller.capturedPanelView(peerKey), 'view.peer', 'the peer chat\'s panel view must be captured before deletion');

		setActiveChat(session, session.mainChat.get());
		await settle();

		const event: IChatDeletedEvent = { session, sessionResource: session.resource, chatResource: peer.resource };
		harness.onDidDeleteChat.fire(event);
		await settle();

		assert.strictEqual(controller.capturedWorkingSet(peerKey), undefined, 'a confirmed chat deletion must forget the deleted chat\'s own editor working set, not only its composition');
		assert.strictEqual(controller.capturedPanelVisibility(peerKey), undefined, 'a confirmed chat deletion must forget the deleted chat\'s own panel visibility');
		assert.strictEqual(controller.capturedPanelView(peerKey), undefined, 'a confirmed chat deletion must forget the deleted chat\'s own panel view');
	});

	test('[R8] a confirmed peer-chat deletion deletes only that peer\'s real working-set handle, leaving the main chat\'s handle untouched and still applicable', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/main-handle.txt')))];
		await settle();
		const mainKey = controller.ownerKeyFor(session);
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const mainWorkingSet = controller.capturedWorkingSet(mainKey);
		assert.notStrictEqual(mainWorkingSet, undefined, 'the main chat\'s editor working set must be captured before the peer deletion');

		setActiveChat(session, peer);
		await settle();
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/peer-handle.txt')))];
		await settle();
		const peerKey = controller.ownerKeyFor(session);
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const peerWorkingSet = controller.capturedWorkingSet(peerKey);
		assert.notStrictEqual(peerWorkingSet, undefined, 'the peer chat\'s editor working set must be captured before its own deletion');

		harness.deleteWorkingSetCalls = [];
		const event: IChatDeletedEvent = { session, sessionResource: session.resource, chatResource: peer.resource };
		harness.onDidDeleteChat.fire(event);
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [peerWorkingSet!.id], 'only the deleted peer\'s own working-set handle must reach the real editor-groups deleteWorkingSet call');
		assert.deepStrictEqual(controller.capturedWorkingSet(mainKey), mainWorkingSet, 'the main chat\'s working-set handle must remain untouched by the sibling peer\'s deletion');

		setActiveChat(session, session.mainChat.get());
		harness.applyWorkingSetCalls = [];
		await settle();

		assert.deepStrictEqual(harness.applyWorkingSetCalls, [mainWorkingSet], 'returning to the main chat after the peer\'s deletion must still apply the main chat\'s original, still-live working-set handle');
	});

	test('[R8] a draft promotion carries a peer chat\'s editor working set and panel visibility/view to its new owner key', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const draft = makeSession(URI.parse('session:draft'), { status: SessionStatus.Completed });
		const draftPeer = addPeerChat(draft, URI.parse('chat:draftPeer'));
		harness.activeSessionObs.set(draft, undefined);
		await settle();

		setActiveChat(draft, draftPeer);
		await settle();
		harness.layoutService.setPartHidden(false, Parts.PANEL_PART);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.draftPeer'), viewContainerLocation: ViewContainerLocation.Panel });
		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/draft-peer-handle.txt')))];
		await settle();
		const oldKey = controller.ownerKeyFor(draft);
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const oldWorkingSet = controller.capturedWorkingSet(oldKey);
		assert.notStrictEqual(oldWorkingSet, undefined, 'the draft peer chat\'s editor working set must be captured before promotion');

		const committed = makeSession(URI.parse('session:committed'));
		const committedPeer = addPeerChat(committed, draftPeer.resource);
		harness.onDidReplaceSession.fire({ from: draft, to: committed });
		harness.activeSessionObs.set(committed, undefined);
		await settle();
		setActiveChat(committed, committedPeer);
		await settle();

		const newKey = controller.ownerKeyFor(committed);
		assert.deepStrictEqual(controller.capturedWorkingSet(newKey), oldWorkingSet, 'the promoted peer chat keeps its pre-commit editor working set under its new owner key');
		assert.strictEqual(controller.capturedPanelVisibility(newKey), true, 'the promoted peer chat keeps its pre-commit panel visibility under its new owner key');
		assert.strictEqual(controller.capturedPanelView(newKey), 'view.draftPeer', 'the promoted peer chat keeps its pre-commit panel view under its new owner key');
		assert.strictEqual(controller.capturedWorkingSet(oldKey), undefined, 'the stale draft owner key\'s editor working set is forgotten');
		assert.strictEqual(controller.capturedPanelVisibility(oldKey), undefined, 'the stale draft owner key\'s panel visibility is forgotten');
		assert.strictEqual(controller.capturedPanelView(oldKey), undefined, 'the stale draft owner key\'s panel view is forgotten');
	});

	test('[R8] a confirmed peer-chat deletion also forgets its normal-toggle last-open composition cache', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		setVisible(true, true);
		await settle();

		setActiveChat(session, peer);
		await settle();
		setVisible(true, false);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		const peerKey = controller.ownerKeyFor(session);
		assert.deepStrictEqual(controller.preHideComposition(peerKey), { editor: true, auxiliaryBar: false }, 'closing the side pane on the peer chat must capture its last-open composition');

		const event: IChatDeletedEvent = { session, sessionResource: session.resource, chatResource: peer.resource };
		harness.onDidDeleteChat.fire(event);
		await settle();

		assert.strictEqual(controller.preHideComposition(peerKey), undefined, 'a confirmed chat deletion must also forget its last-open toggle cache, not only its composition catalog entry');
	});

	test('[R8] a draft promotion carries a peer chat\'s normal-toggle last-open composition to its new owner key', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const draft = makeSession(URI.parse('session:draft'), { status: SessionStatus.Completed });
		const draftPeer = addPeerChat(draft, URI.parse('chat:draftPeer'));
		harness.activeSessionObs.set(draft, undefined);
		await settle();
		setActiveChat(draft, draftPeer);
		await settle();
		setVisible(false, true);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		const oldKey = controller.ownerKeyFor(draft);
		assert.deepStrictEqual(controller.preHideComposition(oldKey), { editor: false, auxiliaryBar: true }, 'closing the side pane on the draft peer chat must capture its last-open composition');

		const committed = makeSession(URI.parse('session:committed'));
		const committedPeer = addPeerChat(committed, draftPeer.resource);
		harness.onDidReplaceSession.fire({ from: draft, to: committed });
		harness.activeSessionObs.set(committed, undefined);
		await settle();
		setActiveChat(committed, committedPeer);
		await settle();

		const newKey = controller.ownerKeyFor(committed);
		assert.deepStrictEqual(controller.preHideComposition(newKey), { editor: false, auxiliaryBar: true }, 'the promoted peer chat keeps its last-open toggle cache under its new owner key');
		assert.strictEqual(controller.preHideComposition(oldKey), undefined, 'the stale draft owner key\'s toggle cache is forgotten');
	});

	test('[R8] a draft promotion carries a peer chat\'s composition to its new owner key', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const draft = makeSession(URI.parse('session:draft'), { status: SessionStatus.Completed });
		const draftPeer = addPeerChat(draft, URI.parse('chat:draftPeer'));
		harness.activeSessionObs.set(draft, undefined);
		await settle();

		setActiveChat(draft, draftPeer);
		await settle();
		setVisible(true, true);
		await settle();
		const oldKey = controller.ownerKeyFor(draft);
		assert.notStrictEqual(controller.composition(oldKey), undefined);

		const committed = makeSession(URI.parse('session:committed'));
		const committedPeer = addPeerChat(committed, draftPeer.resource);
		harness.onDidReplaceSession.fire({ from: draft, to: committed });
		harness.activeSessionObs.set(committed, undefined);
		await settle();
		setActiveChat(committed, committedPeer);
		await settle();

		const newKey = controller.ownerKeyFor(committed);
		assert.notStrictEqual(newKey.toString(), oldKey.toString());
		assert.deepStrictEqual(controller.composition(newKey), { editor: true, auxiliaryBar: true }, 'the promoted peer chat keeps its pre-commit composition under its new owner key');
		assert.strictEqual(controller.composition(oldKey), undefined, 'the stale draft owner key is forgotten');
	});

	test('[R8] toggling the side pane while a Quick Chat is active does not capture its composition into the durable owner catalog', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const quickChat = makeSession(URI.parse('session:quick'), { isQuickChat: true });
		harness.activeSessionObs.set(quickChat, undefined);
		await settle();
		setVisible(true, true);
		await settle();

		setVisible(true, false);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();

		const quickChatKey = controller.ownerKeyFor(quickChat);
		assert.strictEqual(controller.preHideComposition(quickChatKey), undefined, 'a Quick Chat side-pane toggle must not populate the durable owner last-open cache');
		assert.strictEqual(controller.composition(quickChatKey), undefined, 'a Quick Chat side-pane toggle must not populate the durable owner composition catalog');
	});

	test('[R13] entering a phone layout freezes the on-screen composition; exiting resumes the focused chat\'s own composition', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		openOrdinaryEditors('phone-main');
		setVisible(true, true);
		await settle();
		setVisible(true, false);
		await settle();
		const mainKey = controller.ownerKeyFor(session);
		setActiveChat(session, peer);
		await settle();
		setVisible(false, true);
		await settle();
		const peerKey = controller.ownerKeyFor(session);
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: true });

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: true }, 'suspension must not apply the shared session composition on entry');

		setActiveChat(session, main);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: true }, 'a focus change while suspended must not trigger a restore');

		setVisible(true, true);
		await settle();
		assert.deepStrictEqual(controller.composition(mainKey), { editor: true, auxiliaryBar: false }, 'a toggle while suspended must not overwrite the focused owner\'s stored composition');
		assert.deepStrictEqual(controller.composition(peerKey), { editor: false, auxiliaryBar: true }, 'a toggle while suspended must not overwrite the other owner\'s stored composition either');

		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false }, 'resuming applies the focused owner\'s own composition, not the transient suspended state');
	});

	test('[R13] a normal toggle while suspended neither writes a stale last-open cache entry nor loses the one captured before suspension', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const main = session.mainChat.get();
		harness.activeSessionObs.set(session, undefined);
		await settle();
		setVisible(true, false);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		const mainKey = controller.ownerKeyFor(session);
		assert.deepStrictEqual(controller.preHideComposition(mainKey), { editor: true, auxiliaryBar: false }, 'closing the side pane before suspension must capture the focused owner\'s last-open composition');

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		setVisible(true, true);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(controller.preHideComposition(mainKey), { editor: true, auxiliaryBar: false }, 'toggles made while suspended must not overwrite the pre-suspension last-open cache, even when the on-screen composition differs while suspended');

		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();
		setActiveChat(session, main);
		await settle();
		harness.layoutService.toggleSidePane();
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false }, 'resuming and reopening must still restore the pre-suspension last-open composition, not a stale state leaked from the suspension');
	});

	test('[R13] a phone transition while B is focused never reads or writes under A\'s (the main chat\'s) owner key', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		setVisible(true, true);
		await settle();
		const mainKey = controller.ownerKeyFor(session);
		const mainComposition = controller.composition(mainKey);

		setActiveChat(session, peer);
		await settle();
		setVisible(false, false);
		await settle();

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await settle();
		setVisible(true, false);
		await settle();
		setVisible(false, true);
		await settle();
		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();

		assert.deepStrictEqual(controller.composition(mainKey), mainComposition, 'the main chat\'s own composition must be unaffected by a suspension that occurred while a peer chat was focused');
	});

	test('[R13] a session switch while suspended does not apply any composition, and resumes with the newly focused session\'s own composition', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		openOrdinaryEditors('phone-session-a');
		setVisible(true, false);
		await settle();
		const keyA = controller.ownerKeyFor(sessionA);
		const compositionA = controller.composition(keyA);

		harness.activeSessionObs.set(sessionB, undefined);
		await settle();
		setVisible(false, true);
		await settle();
		const keyB = controller.ownerKeyFor(sessionB);
		const compositionB = controller.composition(keyB);

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: true }, 'suspension must not change the on-screen composition on entry');

		harness.activeSessionObs.set(sessionA, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: false, auxiliaryBar: true }, 'a session switch while suspended must not apply the newly focused session\'s composition');
		assert.deepStrictEqual(controller.composition(keyA), compositionA, 'a session switch while suspended must not overwrite the switched-to session\'s stored composition');
		assert.deepStrictEqual(controller.composition(keyB), compositionB, 'a session switch while suspended must not overwrite the switched-from session\'s stored composition');

		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();
		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false }, 'resuming applies the now-focused session A\'s own composition, not the transient suspended on-screen state');
	});

	test('[R13] resuming re-applies the focused owner\'s own composition even when the owner key is unchanged across the suspension', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const session = makeSession(URI.parse('session:a'));
		harness.activeSessionObs.set(session, undefined);
		await settle();
		openOrdinaryEditors('phone-same-owner');
		setVisible(true, true);
		await settle();
		setVisible(true, false);
		await settle();
		const ownerKey = controller.ownerKeyFor(session);
		assert.deepStrictEqual(controller.composition(ownerKey), { editor: true, auxiliaryBar: false });

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await settle();

		setVisible(false, true);
		await settle();
		assert.deepStrictEqual(controller.composition(ownerKey), { editor: true, auxiliaryBar: false }, 'suspension must not overwrite the stored composition');

		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await settle();

		assert.deepStrictEqual(visible(), { editor: true, auxiliaryBar: false }, 'resuming with the same owner still focused must re-apply its own composition, not leave the stale phone-era on-screen state');
	});

	test('[R8] a working-set handle still referenced by the frozen legacy (disabled-mode) storage key survives an ordinary outgoing save that overwrites the enabled-mode owner\'s copy, and the fresh replacement handle is still correctly freed once unreferenced', async () => {
		const legacyWorkingSet = { id: 'legacy-handle', name: 'legacy-handle' };
		const controller = createDesktopController({
			chatLayoutMode: 'chat',
			layoutState: [{ sessionResource: 'session:a', editorWorkingSet: legacyWorkingSet }],
		});
		await settle();

		const session = makeSession(URI.parse('session:a'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		const key = controller.ownerKeyFor(session);
		assert.deepStrictEqual(controller.capturedWorkingSet(key), legacyWorkingSet, 'the frozen legacy working set must be copied forward into the enabled-mode owner on first load');

		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/new-main-content.txt')))];
		await settle();
		const other = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(other, undefined);
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [], 'overwriting a working set still referenced by the frozen legacy storage key must not call the destructive deleteWorkingSet API');
		const refreshedWorkingSet = controller.capturedWorkingSet(key);
		assert.notStrictEqual(refreshedWorkingSet?.id, legacyWorkingSet.id, 'the outgoing save must have captured a fresh working set distinct from the legacy-referenced one');

		harness.onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [refreshedWorkingSet!.id], 'a unique, unreferenced working-set handle must still be destroyed exactly once when its owner is actually removed');
	});

	test('[R8] a working-set handle shared with the frozen legacy storage key survives an outgoing overwrite even when the versioned chat-layout key already has its own current entries on reload', async () => {
		const sharedWorkingSet = { id: 'legacy-handle', name: 'legacy-handle' };
		harness = createTestHarness(store, { desktopLayout: true, chatLayoutMode: 'chat', workspaceFolders: [{ uri: URI.file('/repo') }] });
		harness.storageService.store(
			'sessions.singlePane.layoutState',
			JSON.stringify([{ sessionResource: 'session:a', editorWorkingSet: sharedWorkingSet }]),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE
		);
		harness.storageService.store(
			CHAT_LAYOUT_STATE_STORAGE_KEY,
			JSON.stringify({ version: 1, entries: [{ sessionResource: 'session:a', editorWorkingSet: sharedWorkingSet }] }),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE
		);
		const controller = store.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		const session = makeSession(URI.parse('session:a'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		const key = controller.ownerKeyFor(session);
		assert.deepStrictEqual(controller.capturedWorkingSet(key), sharedWorkingSet, 'the working set must load from the versioned chat-layout key, which already has its own current entry on this reload');

		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/new-main-content.txt')))];
		await settle();
		const other = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(other, undefined);
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [], 'the handle must still be recognised as legacy-referenced and preserved even though it was reached via the versioned-key branch, not the legacy-fallback branch, on this reload');
		const refreshedWorkingSet = controller.capturedWorkingSet(key);
		assert.notStrictEqual(refreshedWorkingSet?.id, sharedWorkingSet.id, 'the outgoing save must have captured a fresh working set distinct from the legacy-referenced one');

		harness.onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [refreshedWorkingSet!.id], 'the unique, unreferenced replacement handle must still be destroyed exactly once when its owner is actually removed');
	});

	test('[R8] deleting a session\'s main chat entity clears its own tracked working set like any other owner, but never destroys a handle still referenced by the frozen legacy storage key', async () => {
		const legacyWorkingSet = { id: 'legacy-handle', name: 'legacy-handle' };
		const controller = createDesktopController({
			chatLayoutMode: 'chat',
			layoutState: [{ sessionResource: 'session:a', editorWorkingSet: legacyWorkingSet }],
		});
		await settle();

		const session = makeSession(URI.parse('session:a'));
		harness.activeSessionObs.set(session, undefined);
		await settle();

		const key = controller.ownerKeyFor(session);
		assert.deepStrictEqual(controller.capturedWorkingSet(key), legacyWorkingSet, 'the frozen legacy working set must be copied forward into the enabled-mode owner on first load');

		const mainChatDeleted: IChatDeletedEvent = { session, sessionResource: session.resource, chatResource: session.mainChat.get().resource };
		harness.onDidDeleteChat.fire(mainChatDeleted);
		await settle();

		assert.strictEqual(controller.capturedWorkingSet(key), undefined, 'deleting the main chat entity must clear its own tracked working set like any other owner, per R8');
		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [], 'the destructive deleteWorkingSet API must not be called while the frozen legacy storage key still references the handle');

		harness.onDidChangeSessions.fire({ added: [], removed: [session], changed: [] });
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [], 'the session itself is removed after its main chat entity was already forgotten, so there is no live owner reference left to delete and the legacy-referenced handle must remain untouched');
	});

	test('[R8] a promotion that collapses a peer chat onto an already-used owner key never calls the destructive deleteWorkingSet API on the incoming handle, correctly frees the orphaned pre-existing destination handle it overwrites, and still cleans up the surviving handle exactly once on later removal', async () => {
		const controller = createDesktopController({ chatLayoutMode: 'chat' });
		await settle();

		const shared = makeSession(URI.parse('chat:shared'));
		harness.activeSessionObs.set(shared, undefined);
		await settle();
		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/legacy-handle.txt')))];
		await settle();
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const legacyKey = controller.ownerKeyFor(shared);
		const preExistingDestinationWorkingSet = controller.capturedWorkingSet(legacyKey);
		assert.notStrictEqual(preExistingDestinationWorkingSet, undefined, 'the pre-promotion session\'s editor working set must be captured at the shared owner key');

		const draft = makeSession(URI.parse('session:draft'));
		const draftPeer = addPeerChat(draft, URI.parse('chat:shared'));
		harness.activeSessionObs.set(draft, undefined);
		await settle();
		setActiveChat(draft, draftPeer);
		await settle();
		const draftMainWorkingSet = controller.capturedWorkingSet(draft.resource);
		assert.ok(draftMainWorkingSet, 'the outgoing main owner also has a working-set reference before promotion');
		harness.visibleEditorsList = [{} as never];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/draft-peer-handle.txt')))];
		await settle();
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const draftKey = controller.ownerKeyFor(draft);
		const peerWorkingSet = controller.capturedWorkingSet(draftKey);
		assert.notStrictEqual(peerWorkingSet, undefined, 'the draft peer chat\'s editor working set must be captured before promotion');
		assert.notStrictEqual(peerWorkingSet!.id, preExistingDestinationWorkingSet!.id, 'the promoted peer handle and the pre-existing destination handle must be genuinely distinct for this to be a meaningful collision test');

		harness.deleteWorkingSetCalls.length = 0;
		harness.onDidReplaceSession.fire({ from: draft, to: shared });
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [preExistingDestinationWorkingSet!.id, draftMainWorkingSet.id], 'both displaced destination and main-owner handles are released, never the incoming peer handle');
		assert.deepStrictEqual(controller.capturedWorkingSet(legacyKey), peerWorkingSet, 'the promoted peer chat\'s working set becomes the tracked working set at the collapsed shared owner key');

		harness.onDidChangeSessions.fire({ added: [], removed: [shared], changed: [] });
		await settle();

		assert.deepStrictEqual(harness.deleteWorkingSetCalls, [preExistingDestinationWorkingSet!.id, draftMainWorkingSet.id, peerWorkingSet!.id], 'removing the session deletes its surviving peer handle exactly once, without re-deleting either displaced handle');
	});

	test('[R7] a persisted peer-chat owner record survives before the peer is known to the session\'s chat catalog, and restores once the peer is observed and focused', async () => {
		const sessionResource = URI.parse('session:a');
		const peerResource = URI.parse('chat:peer');
		const peerKey = URI.from({
			scheme: 'vscode-chat-layout-owner',
			path: `/${encodeURIComponent(sessionResource.toString())}/${encodeURIComponent(peerResource.toString())}`,
		});

		harness = createTestHarness(store, { desktopLayout: true, chatLayoutMode: 'chat', workspaceFolders: [{ uri: URI.file('/repo') }] });
		harness.storageService.store(
			CHAT_LAYOUT_STATE_STORAGE_KEY,
			JSON.stringify({
				version: 1,
				entries: [{ sessionResource: peerKey.toString(), editorWorkingSet: { id: 'ws-peer', name: 'ws-peer' }, panelViewContainerId: 'view.peer', panelVisible: false }],
			}),
			StorageScope.WORKSPACE,
			0
		);
		harness.storageService.store(
			SIDE_PANE_COMPOSITION_STORAGE_KEY,
			JSON.stringify({ version: 1, entries: [[peerKey.toString(), { editor: false, auxiliaryBar: true }]] }),
			StorageScope.WORKSPACE,
			0
		);
		const controller = store.add(harness.instaService.createInstance(TestDesktopController));
		await settle();

		const session = makeSession(sessionResource);
		harness.activeSessionObs.set(session, undefined);
		await settle();

		assert.strictEqual(controller.capturedWorkingSet(peerKey)?.id, 'ws-peer', 'the persisted peer owner record must survive controller startup even though the peer chat is not yet present in the session\'s chat catalog');
		assert.strictEqual(controller.capturedPanelView(peerKey), 'view.peer', 'the persisted peer panel view must survive controller startup before the peer is known to the catalog');
		assert.strictEqual(controller.capturedPanelVisibility(peerKey), false, 'the persisted peer panel visibility must survive controller startup before the peer is known to the catalog');
		assert.deepStrictEqual(controller.composition(peerKey), { editor: false, auxiliaryBar: true }, 'the persisted peer composition must survive controller startup before the peer is known to the catalog');

		harness.applyWorkingSetCalls = [];
		const peer = addPeerChat(session, peerResource);
		setActiveChat(session, peer);
		await settle();

		assert.deepStrictEqual(harness.applyWorkingSetCalls, [{ id: 'ws-peer', name: 'ws-peer' }], 'once the peer actually appears in the session\'s chat catalog and is focused, its persisted editor working set is restored');
		assert.strictEqual(harness.partVisibility.get(Parts.PANEL_PART), false, 'the peer\'s persisted hidden panel visibility is applied on focus, not left at a default');
		assert.deepStrictEqual(controller.composition(controller.ownerKeyFor(session)), { editor: false, auxiliaryBar: true }, 'focusing the peer chat restores its own persisted composition, not a default');
	});
});
