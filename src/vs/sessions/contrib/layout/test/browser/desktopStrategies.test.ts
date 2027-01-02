/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { spy } from 'sinon';
import { Codicon } from '../../../../../base/common/codicons.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { constObservable, derived, IObservable, ISettableObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { GroupModelChangeKind } from '../../../../../workbench/common/editor.js';
import { WebviewInput } from '../../../../../workbench/contrib/webviewPanel/browser/webviewEditorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionFileChange, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { CanvasInput } from '../../../../../workbench/contrib/canvases/common/canvas.js';
import { WindowCanvasInput, IWindowCanvas } from '../../../../../workbench/contrib/sessions/browser/windowCanvas.js';
import { EmptyFileEditorInput } from '../../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { SESSIONS_FILES_CONTAINER_ID } from '../../../../../workbench/contrib/files/common/files.js';
import { DesktopDetailPanelCoordinator } from '../../browser/desktop/desktopDetailPanelCoordinator.js';
import { DesktopDockedTabsCoordinator } from '../../browser/desktop/desktopDockedTabsCoordinator.js';
import { DesktopDraftSessionStrategy } from '../../browser/desktop/desktopDraftSessionStrategy.js';
import { DesktopExistingSessionStrategy } from '../../browser/desktop/desktopExistingSessionStrategy.js';
import { IDesktopLayoutContext } from '../../browser/desktop/desktopLayoutStrategy.js';
import { DesktopOwnerCompositionStore } from '../../browser/desktop/desktopOwnerCompositionStore.js';
import { FilesDetailsState, getFilesDetailsState } from '../../browser/desktop/desktopSharedHelpers.js';
import { SessionVisibilityProfile, DesktopVisibilityProfileStore } from '../../browser/desktop/desktopVisibilityProfileStore.js';
import { createTestHarness, ICreateOptions, ITestLayoutHarness, makeChange, makeQuickChatWithWorkspaceChild, makeSession, setActiveChat, TestStubEditorInput } from './layoutControllerTestUtils.js';
import { ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';

interface ITestContextState {
	isRestoringSessionLayout: boolean;
	togglingSidePane: boolean;
	setHasSavedWorkingSet(sessionResource: URI, hasSavedWorkingSet: boolean): void;
	endSessionLayoutRestore(): void;
}

function createStrategyTestContext(store: DisposableStore, harness: ITestLayoutHarness, options?: { readonly multipleChatsVisible?: boolean; readonly multipleChatsShown?: boolean; readonly multiplePanesVisible?: IObservable<boolean> }): { readonly ctx: IDesktopLayoutContext; readonly state: ITestContextState } {
	const onDidEndSessionLayoutRestore = store.add(new Emitter<void>());
	const savedWorkingSets = new Set<string>();
	const state: ITestContextState = {
		isRestoringSessionLayout: false,
		togglingSidePane: false,
		setHasSavedWorkingSet: (sessionResource, hasSavedWorkingSet) => {
			const key = sessionResource.toString();
			if (hasSavedWorkingSet) {
				savedWorkingSets.add(key);
			} else {
				savedWorkingSets.delete(key);
			}
		},
		endSessionLayoutRestore: () => onDidEndSessionLayoutRestore.fire(),
	};
	const multipleChatsVisibleObs = options?.multipleChatsVisible === undefined
		? derived(reader => harness.visibleSessionsObs.read(reader).length + harness.additionalShownChatsObs.read(reader) > 1)
		: constObservable(options.multipleChatsVisible);
	const ctx: IDesktopLayoutContext = {
		get isRestoringSessionLayout() { return state.isRestoringSessionLayout; },
		withSessionLayoutRestore: work => {
			const wasRestoring = state.isRestoringSessionLayout;
			state.isRestoringSessionLayout = true;
			const done = () => {
				state.isRestoringSessionLayout = wasRestoring;
				onDidEndSessionLayoutRestore.fire();
			};
			try {
				const result = work();
				if (result instanceof Promise) {
					void result.finally(done);
				} else {
					done();
				}
			} catch (error) {
				done();
				throw error;
			}
		},
		onDidEndSessionLayoutRestore: onDidEndSessionLayoutRestore.event,
		get togglingSidePane() { return state.togglingSidePane; },
		multipleSessionsVisibleObs: derived(reader => harness.visibleSessionsObs.read(reader).length > 1),
		multipleChatsVisibleObs,
		multipleChatsShownObs: options?.multipleChatsShown === undefined ? multipleChatsVisibleObs : constObservable(options.multipleChatsShown),
		multiplePanesVisibleObs: options?.multiplePanesVisible ?? derived(reader => harness.visibleSessionsObs.read(reader).length > 1),
		activeSessionResourceObs: derived(reader => harness.activeSessionObs.read(reader)?.resource),
		hasSavedWorkingSet: sessionResource => savedWorkingSets.has(sessionResource.toString()),
		completeChangesEditorTransition: () => { },
		chatLayoutActive: () => false,
		chatLayoutSuspended: () => false,
		shownByMainWindow: reader => {
			const session = reader ? harness.activeSessionObs.read(reader) : harness.activeSessionObs.get();
			return session && { session, chat: reader ? session.activeChat.read(reader) : session.activeChat.get() };
		},
		mainWindowSession: harness.activeSessionObs,
		ownerKeyFor: shown => shown.session.resource,
		compositionKeyFor: shown => shown.session.resource,
		sharedChatLayout: false,
		compositionStore: harness.instaService.createInstance(DesktopOwnerCompositionStore, false),
	};
	return { ctx, state };
}

suite('Desktop layout strategies', () => {

	const store = new DisposableStore();
	let harness: ITestLayoutHarness;

	teardown(() => store.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function setup(options: ICreateOptions = {}, contextOptions?: Parameters<typeof createStrategyTestContext>[2]): IDesktopLayoutContext {
		harness = createTestHarness(store, options);
		return createStrategyTestContext(store, harness, contextOptions).ctx;
	}

	function activate(session: ITestSessionWithChat | undefined): void {
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set(session ? [session] : [], undefined);
	}

	function createDetailPanel(): DesktopDetailPanelCoordinator {
		return store.add(harness.instaService.createInstance(DesktopDetailPanelCoordinator));
	}

	function createVisibilityStore(): DesktopVisibilityProfileStore {
		return harness.instaService.createInstance(DesktopVisibilityProfileStore, false);
	}

	test('classifies Files Details availability from workspace location and scheme', () => {
		const workspace = makeSession(URI.parse('session:/workspace')).workspace.get()!;
		const workspaceEditor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		const externalEditor = store.add(new TestStubEditorInput(URI.file('/outside/file.ts')));
		const aliasedWorkspaceEditor = store.add(new class extends TestStubEditorInput {
			readonly preferredResource = URI.file('/outside/alias.ts');
		}(URI.file('/repo/aliased.ts')));
		const untitledEditor = store.add(new TestStubEditorInput(URI.from({ scheme: Schemas.untitled, path: 'Untitled-1' })));

		assert.deepStrictEqual({
			workspace: getFilesDetailsState(workspaceEditor, workspace),
			external: getFilesDetailsState(externalEditor, workspace),
			aliasedWorkspace: getFilesDetailsState(aliasedWorkspaceEditor, workspace),
			untitled: getFilesDetailsState(untitledEditor, workspace),
		}, {
			workspace: FilesDetailsState.Active,
			external: FilesDetailsState.Available,
			aliasedWorkspace: FilesDetailsState.Active,
			untitled: FilesDetailsState.Unavailable,
		});
	});

	function createDraftStrategy(ctx: IDesktopLayoutContext, visibilityStore = createVisibilityStore()): DesktopDraftSessionStrategy {
		return store.add(harness.instaService.createInstance(DesktopDraftSessionStrategy, ctx, createDetailPanel(), visibilityStore));
	}

	test('modal editor changes do not suppress revealing a file in the hidden main editor', async () => {
		const ctx = setup();
		activate(makeSession(URI.parse('session:test')));
		store.add(harness.instaService.createInstance(DesktopDockedTabsCoordinator, ctx));
		await timeout(0);
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);

		const suppression = spy(harness.layoutService, 'suppressEditorPartAutoVisibility');
		store.add(toDisposable(() => suppression.restore()));
		harness.onDidEditorsChange.fire({ groupId: 2, event: { kind: GroupModelChangeKind.EDITOR_CLOSE } });
		harness.onDidActiveEditorChange.fire();
		await timeout(0);

		assert.strictEqual(suppression.callCount, 0);
	});

	test('switching main groups reconciles even when they share the same active editor', async () => {
		const ctx = setup();
		activate(makeSession(URI.parse('session:test')));
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		harness.activeGroupEditors.push(editor);
		harness.activeEditorInput = editor;
		const originalGroup = harness.instaService.get(IEditorGroupsService).mainPart.activeGroup;
		const copiedGroup = new class extends mock<IEditorGroup>() {
			override readonly id = 2;
			override readonly onWillDispose = Event.None;
			override get activeEditor() { return originalGroup.activeEditor; }
			override get editors() { return originalGroup.editors; }
		}();
		let activeGroup = originalGroup;
		harness.instaService.stub(IEditorGroupsService, {
			mainPart: new class extends mock<IEditorGroupsService['mainPart']>() {
				override get activeGroup() { return activeGroup; }
				override get groups() { return [originalGroup, copiedGroup]; }
				override getGroup(id: number) { return this.groups.find(group => group.id === id); }
			}(),
		});
		const coordinator = store.add(harness.instaService.createInstance(DesktopDockedTabsCoordinator, ctx));
		await timeout(0);

		const reconcile = spy(coordinator, 'queueReconcile');
		store.add(toDisposable(() => reconcile.restore()));
		activeGroup = copiedGroup;
		harness.onDidActiveEditorChange.fire();
		await timeout(0);

		assert.strictEqual(reconcile.callCount, 1);
	});

	test('Existing Session toggles only the detail panel', () => {
		const ctx = setup();
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		harness.partVisibility.set(Parts.SIDEBAR_PART, true);
		const strategy = store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			harness.instaService.createInstance(DesktopVisibilityProfileStore, false),
			createDetailPanel()
		));
		harness.setPartHiddenCalls.length = 0;

		const nowVisible = strategy.toggleDetails();

		assert.deepStrictEqual({ nowVisible, calls: harness.setPartHiddenCalls }, {
			nowVisible: true,
			calls: [{ hidden: false, part: Parts.AUXILIARYBAR_PART }],
		});
	});

	test('Existing Session keeps observing Changes after a batched incoming editor restore', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		const sessionA = makeSession(URI.parse('session:/outgoing'), { changes: [makeChange('/repo/outgoing.ts')] });
		const sessionB = makeSession(URI.parse('session:/incoming'));
		const editorA = store.add(new TestStubEditorInput(harness.sessionChangesService.getChangesEditorResource(sessionA.resource)));
		const editorB = store.add(new TestStubEditorInput(harness.sessionChangesService.getChangesEditorResource(sessionB.resource)));
		harness.activeGroupEditors.push(editorA);
		harness.activeEditorInput = editorA;
		activate(sessionA);
		store.add(harness.instaService.createInstance(DesktopExistingSessionStrategy, ctx, createVisibilityStore(), createDetailPanel()));
		harness.layoutService.setPartHidden(false, Parts.AUXILIARYBAR_PART);

		state.isRestoringSessionLayout = true;
		transaction(tx => {
			harness.activeGroupEditors.splice(0, 1, editorB);
			harness.activeEditorInput = editorB;
			harness.onDidActiveEditorChange.fire();
			harness.activeSessionObs.set(sessionB, tx);
			harness.visibleSessionsObs.set([sessionB], tx);
		});
		state.isRestoringSessionLayout = false;
		state.endSessionLayoutRestore();
		const afterRestore = harness.partVisibility.get(Parts.AUXILIARYBAR_PART);
		(sessionB.mainChat.get().changes as ISettableObservable<readonly ISessionFileChange[]>).set([makeChange('/repo/incoming.ts')], undefined);
		const afterChangesArrive = harness.partVisibility.get(Parts.AUXILIARYBAR_PART);
		(sessionB.mainChat.get().changes as ISettableObservable<readonly ISessionFileChange[]>).set([], undefined);
		assert.deepStrictEqual({ afterRestore, afterChangesArrive, afterChangesDisappear: harness.partVisibility.get(Parts.AUXILIARYBAR_PART) }, {
			afterRestore: false,
			afterChangesArrive: true,
			afterChangesDisappear: false,
		});
	});

	test('Existing Session hides Files Details after initial restoration settles with a pull request editor', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		state.isRestoringSessionLayout = true;
		const session = makeSession(URI.parse('session:/existing'), { isCreated: true });
		const pullRequestEditor = Object.create(WebviewInput.prototype) as WebviewInput;
		Object.defineProperties(pullRequestEditor, {
			viewType: { value: 'mainThreadWebview-PullRequestOverview' },
			providerId: { value: 'PullRequestOverview' },
		});
		harness.activeGroupEditors.push(pullRequestEditor);
		harness.activeEditorInput = pullRequestEditor;
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		activate(session);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			createVisibilityStore(),
			createDetailPanel(),
		));
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: true });
		harness.setPartHiddenCalls.length = 0;

		state.isRestoringSessionLayout = false;
		state.endSessionLayoutRestore();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: true,
			auxiliaryBarVisible: false,
			visibilityChanges: [
				{ hidden: true, part: Parts.AUXILIARYBAR_PART },
			],
		});
	});

	for (const isCreated of [false, true]) {
		test(`native canvas hides docked Details even when maximized (${isCreated ? 'existing' : 'draft'} session)`, () => {
			harness = createTestHarness(store);
			const { ctx } = createStrategyTestContext(store, harness);
			const session = makeSession(URI.parse('session:/native-canvas'), { isCreated });
			const editor = store.add(harness.instaService.createInstance(WindowCanvasInput, {
				id: 'test.inbox', title: 'Inbox', icon: Codicon.inbox,
				ctor: new SyncDescriptor(class extends mock<IWindowCanvas>() { }),
			}));
			harness.activeGroupEditors.push(editor);
			harness.activeEditorInput = editor;
			harness.editorMaximized = true;
			harness.partVisibility.set(Parts.EDITOR_PART, true);
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
			activate(session);
			if (isCreated) {
				store.add(harness.instaService.createInstance(DesktopExistingSessionStrategy, ctx, createVisibilityStore(), createDetailPanel()));
			} else {
				store.add(harness.instaService.createInstance(DesktopDraftSessionStrategy, ctx, createDetailPanel(), createVisibilityStore()));
			}
			assert.deepStrictEqual({
				editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
				detailsVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			}, { editorVisible: true, detailsVisible: false });
		});
	}

	test('Existing Session hides Files Details after initial restoration settles with a canvas editor', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		state.isRestoringSessionLayout = true;
		const session = makeSession(URI.parse('session:/existing'), { isCreated: true });
		const canvasResource = URI.parse('agent-host-canvas:/preview');
		const canvasEditor = store.add(harness.instaService.createInstance(CanvasInput, {
			providerId: 'local-agent-host',
			session: session.resource,
			chat: URI.parse('agent-host-chat:/session/main'),
			canvas: canvasResource,
		}, {
			resource: canvasResource,
			instanceId: 'preview',
			title: 'Preview',
			source: URI.parse('https://example.test/preview'),
		}));
		harness.activeGroupEditors.push(canvasEditor);
		harness.activeEditorInput = canvasEditor;
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		activate(session);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			createVisibilityStore(),
			createDetailPanel(),
		));
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: true });
		harness.setPartHiddenCalls.length = 0;

		state.isRestoringSessionLayout = false;
		state.endSessionLayoutRestore();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: true,
			auxiliaryBarVisible: false,
			visibilityChanges: [
				{ hidden: true, part: Parts.AUXILIARYBAR_PART },
			],
		});
	});

	test('New Session entry shows Files Details before hiding Editor when Empty Files is the only input', () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		createDraftStrategy(ctx);
		harness.setPartHiddenCalls.length = 0;

		activate(session);

		assert.deepStrictEqual(harness.setPartHiddenCalls, [
			{ hidden: false, part: Parts.AUXILIARYBAR_PART },
			{ hidden: true, part: Parts.EDITOR_PART },
		]);
	});

	test('New Session re-entry restores its recorded composition instead of the entry default', () => {
		const ctx = setup();
		ctx.chatLayoutActive = () => true;
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		createDraftStrategy(ctx);
		harness.setPartHiddenCalls.length = 0;

		activate(session);

		assert.deepStrictEqual(harness.setPartHiddenCalls, [
			{ hidden: false, part: Parts.AUXILIARYBAR_PART },
			{ hidden: true, part: Parts.EDITOR_PART },
		]);

		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: true });

		activate(undefined);
		harness.setPartHiddenCalls.length = 0;

		activate(session);

		assert.deepStrictEqual({
			visibility: {
				editor: harness.partVisibility.get(Parts.EDITOR_PART),
				auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			},
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			visibility: { editor: true, auxiliaryBar: true },
			visibilityChanges: [],
		});
	});

	test('New Session restores its composition when another mounted session is hidden', () => {
		const ctx = setup({}, { multipleChatsVisible: false });
		ctx.chatLayoutActive = () => true;
		const draft = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const other = makeSession(URI.parse('session:/other'));
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, draft.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		ctx.compositionStore.set(ctx.ownerKeyFor({ session: draft, chat: draft.activeChat.get() })!, { editor: false, auxiliaryBar: true });
		createDraftStrategy(ctx);

		harness.visibleSessionsObs.set([draft, other], undefined);
		harness.activeSessionObs.set(draft, undefined);

		assert.deepStrictEqual({
			editor: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editor: false,
			auxiliaryBar: true,
		});
	});

	test('New Session composition recorded before the strategy is ever constructed wins over the entry default on first-ever activation', () => {
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		harness = createTestHarness(store);
		harness.storageService.store(
			'sessions.chatLayout.sidePaneComposition',
			JSON.stringify({ version: 1, entries: [[session.resource.toString(), { editor: true, auxiliaryBar: true }]] }),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
		const { ctx } = createStrategyTestContext(store, harness);
		ctx.chatLayoutActive = () => true;
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		createDraftStrategy(ctx);
		harness.setPartHiddenCalls.length = 0;

		activate(session);

		assert.deepStrictEqual(
			harness.setPartHiddenCalls,
			[{ hidden: false, part: Parts.AUXILIARYBAR_PART }],
			'a composition recorded before the strategy ever existed must be applied directly, and the entry-hide-on-Empty-Files default must not fire'
		);
		assert.deepStrictEqual({
			editor: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, { editor: true, auxiliaryBar: true });
	});

	test('New Session composition does not reveal a fully closed side pane on activation', () => {
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		harness = createTestHarness(store);
		harness.storageService.store(
			'sessions.chatLayout.sidePaneComposition',
			JSON.stringify({ version: 1, entries: [[session.resource.toString(), { editor: true, auxiliaryBar: true }]] }),
			StorageScope.WORKSPACE,
			StorageTarget.MACHINE,
		);
		const { ctx } = createStrategyTestContext(store, harness);
		ctx.chatLayoutActive = () => true;
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		createDraftStrategy(ctx);
		harness.setPartHiddenCalls.length = 0;

		activate(session);

		assert.deepStrictEqual({
			visibility: {
				editor: harness.partVisibility.get(Parts.EDITOR_PART),
				auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			},
			revealCalls: harness.setPartHiddenCalls.filter(call => !call.hidden),
		}, {
			visibility: { editor: false, auxiliaryBar: false },
			revealCalls: [],
		});
	});

	test('New Session composition changes stay global while another chat is simultaneously visible', async () => {
		const ctx = setup();
		ctx.chatLayoutActive = () => true;
		const draft = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const other = makeSession(URI.parse('session:other'));
		createDraftStrategy(ctx);

		activate(draft);
		harness.visibleSessionsObs.set([draft, other], undefined);

		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: false });

		assert.deepStrictEqual(
			ctx.compositionStore.get(ctx.ownerKeyFor({ session: draft, chat: draft.activeChat.get() })!),
			undefined,
			'a visibility change must not overwrite the focused draft owner while another chat is simultaneously visible'
		);
	});

	for (const { composition, noWorkspace, besideDetachedChat } of [
		{ composition: { editor: false, auxiliaryBar: true }, noWorkspace: { editor: true, auxiliaryBar: false } },
		{ composition: { editor: true, auxiliaryBar: true }, noWorkspace: { editor: true, auxiliaryBar: false } },
		{ composition: { editor: true, auxiliaryBar: false }, noWorkspace: { editor: true, auxiliaryBar: false } },
		{ composition: { editor: false, auxiliaryBar: false }, noWorkspace: { editor: false, auxiliaryBar: false } },
		{ composition: { editor: false, auxiliaryBar: true }, noWorkspace: { editor: true, auxiliaryBar: false }, besideDetachedChat: true },
	]) {
		test(`workspace picker shows composition ${JSON.stringify(composition)} as Editor only in No workspace and restores it${besideDetachedChat ? ' beside a detached chat' : ''}`, async () => {
			const ctx = setup({}, besideDetachedChat ? { multiplePanesVisible: constObservable(true) } : undefined);
			if (besideDetachedChat) {
				ctx.chatLayoutActive = () => true;
				harness.additionalShownChatsObs.set(1, undefined);
			}
			const quickChat = makeSession(URI.parse('session:/quick'), { status: SessionStatus.Untitled, isCreated: false, isQuickChat: true });
			const initialWorkspaceSession = makeSession(URI.parse('session:/workspace-initial'), { status: SessionStatus.Untitled, isCreated: false });
			const restoredWorkspaceSession = makeSession(URI.parse('session:/workspace-restored'), { status: SessionStatus.Untitled, isCreated: false });
			const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, restoredWorkspaceSession.workspace.get()));
			harness.activeGroupEditors.push(emptyFiles);
			harness.activeEditorInput = emptyFiles;
			harness.partVisibility.set(Parts.EDITOR_PART, false);
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
			createDraftStrategy(ctx);
			activate(initialWorkspaceSession);
			harness.partVisibility.set(Parts.EDITOR_PART, composition.editor);
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, composition.auxiliaryBar);
			const visibility = () => ({
				editor: harness.partVisibility.get(Parts.EDITOR_PART),
				auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			});
			activate(quickChat);
			await timeout(0);
			const noWorkspaceVisibility = visibility();
			activate(restoredWorkspaceSession);
			await timeout(0);

			assert.deepStrictEqual({
				noWorkspace: noWorkspaceVisibility,
				restored: visibility(),
			}, {
				noWorkspace,
				restored: composition,
			});
		});
	}

	test('workspace picker keeps the side pane closed when it was closed in No workspace', () => {
		const ctx = setup();
		const quickChat = makeSession(URI.parse('session:/quick'), { status: SessionStatus.Untitled, isCreated: false, isQuickChat: true });
		const initialWorkspaceSession = makeSession(URI.parse('session:/workspace-initial'), { status: SessionStatus.Untitled, isCreated: false });
		const restoredWorkspaceSession = makeSession(URI.parse('session:/workspace-restored'), { status: SessionStatus.Untitled, isCreated: false });
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, restoredWorkspaceSession.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		createDraftStrategy(ctx);

		activate(initialWorkspaceSession);
		activate(quickChat);
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: false });
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: false });
		harness.setPartHiddenCalls.length = 0;
		activate(restoredWorkspaceSession);

		assert.deepStrictEqual({
			visibility: {
				editor: harness.partVisibility.get(Parts.EDITOR_PART),
				auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			},
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			visibility: { editor: false, auxiliaryBar: false },
			visibilityChanges: [],
		});
	});

	test('workspace picker keeps an Editor-only side pane that was closed and reopened in No workspace', async () => {
		const ctx = setup();
		const quickChat = makeSession(URI.parse('session:/quick'), { status: SessionStatus.Untitled, isCreated: false, isQuickChat: true });
		const initialWorkspaceSession = makeSession(URI.parse('session:/workspace-initial'), { status: SessionStatus.Untitled, isCreated: false });
		const restoredWorkspaceSession = makeSession(URI.parse('session:/workspace-restored'), { status: SessionStatus.Untitled, isCreated: false });
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, restoredWorkspaceSession.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		createDraftStrategy(ctx);

		activate(initialWorkspaceSession);
		activate(quickChat);
		await timeout(0);
		harness.layoutService.hideSidePane();
		harness.layoutService.toggleSidePane();
		activate(restoredWorkspaceSession);
		await timeout(0);

		assert.deepStrictEqual({
			editor: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, { editor: true, auxiliaryBar: false });
	});

	test('New Session allows Details to stay hidden after Empty Files opens it', () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		createDraftStrategy(ctx);
		activate(session);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: true });
		harness.setPartHiddenCalls.length = 0;

		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.AUXILIARYBAR_PART, visible: false });
		harness.editorMaximized = true;
		harness.onDidChangeEditorMaximized.fire();

		assert.deepStrictEqual({
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			auxiliaryBarVisible: false,
			visibilityChanges: [],
		});
	});

	test('Existing Session restoration shows Details when Empty Files is active', () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/existing'));
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		const visibilityStore = createVisibilityStore();
		visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: true, auxiliaryBarVisible: false });
		harness.activeGroupEditors.push(emptyFiles);
		harness.activeEditorInput = emptyFiles;
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			visibilityStore,
			createDetailPanel()
		));
		harness.setPartHiddenCalls.length = 0;

		activate(session);

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: true,
			auxiliaryBarVisible: true,
			visibilityChanges: [
				{ hidden: false, part: Parts.AUXILIARYBAR_PART },
			],
		});
	});

	test('Existing Session allows Details to hide until Empty Files is opened again', () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/existing'));
		const otherEditor = store.add(new TestStubEditorInput(URI.parse('search-editor://other')));
		const emptyFiles = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(otherEditor, emptyFiles);
		harness.activeEditorInput = emptyFiles;
		const strategy = store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			createVisibilityStore(),
			createDetailPanel()
		));
		activate(session);
		harness.setPartHiddenCalls.length = 0;

		const nowVisible = strategy.toggleDetails();

		assert.deepStrictEqual({
			nowVisible,
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			nowVisible: false,
			auxiliaryBarVisible: false,
			visibilityChanges: [
				{ hidden: true, part: Parts.AUXILIARYBAR_PART },
			],
		});

		harness.editorMaximized = true;
		harness.onDidChangeEditorMaximized.fire();

		assert.deepStrictEqual({
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			lastVisibilityChange: harness.setPartHiddenCalls.at(-1),
		}, {
			auxiliaryBarVisible: false,
			lastVisibilityChange: { hidden: true, part: Parts.AUXILIARYBAR_PART },
		});

		harness.editorMaximized = false;
		harness.activeEditorInput = otherEditor;
		harness.onDidActiveEditorChange.fire();
		harness.activeEditorInput = emptyFiles;
		harness.onDidActiveEditorChange.fire();

		assert.deepStrictEqual({
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			lastVisibilityChange: harness.setPartHiddenCalls.at(-1),
		}, {
			auxiliaryBarVisible: true,
			lastVisibilityChange: { hidden: false, part: Parts.AUXILIARYBAR_PART },
		});
	});

	test('New Session closes the side pane instead of opening Empty Files when its last file closes', () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		harness.activeGroupEditors.push(editor);
		createDraftStrategy(ctx);
		activate(session);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });
		harness.onDidEditorsChange.fire();

		assert.deepStrictEqual({
			editorsAfterCloseCompleted: harness.activeGroupEditors.map(input => input.typeId),
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorsAfterCloseCompleted: [],
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	test('New Session closes the side pane when Empty Files is closed', () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
		const editor = store.add(harness.instaService.createInstance(EmptyFileEditorInput, session.workspace.get()));
		harness.activeGroupEditors.push(editor);
		createDraftStrategy(ctx);
		activate(session);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	test('New Session rules are inert outside the New Session view', async () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/existing'));
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		harness.activeGroupEditors.push(editor);
		createDraftStrategy(ctx);
		activate(session);
		harness.setPartHiddenCalls.length = 0;
		harness.openedViewContainers.length = 0;

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });
		harness.onDidToggleSidePane.fire({
			before: { editor: false, auxiliaryBar: false },
			after: { editor: true, auxiliaryBar: false },
		});
		harness.onWillOpenEditor.fire({ editor, groupId: 1 });
		await Promise.resolve();

		assert.deepStrictEqual({
			hasEmptyFiles: harness.activeGroupEditors.some(input => input instanceof EmptyFileEditorInput),
			partVisibilityChanges: harness.setPartHiddenCalls,
			openedViewContainers: harness.openedViewContainers,
		}, {
			hasEmptyFiles: false,
			partVisibilityChanges: [],
			openedViewContainers: [],
		});
	});

	test('Existing Session closes the side pane when its last editor closes', async () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/existing'));
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		const visibilityStore = harness.instaService.createInstance(DesktopVisibilityProfileStore, false);
		harness.activeGroupEditors.push(editor);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			visibilityStore,
			createDetailPanel()
		));
		activate(session);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.setPartHiddenCalls.length = 0;

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidEditorsChange.fire({ groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_CLOSE } });
		await Promise.resolve();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			partVisibilityChanges: harness.setPartHiddenCalls,
			existingProfile: visibilityStore.get(SessionVisibilityProfile.Existing),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			partVisibilityChanges: [
				{ hidden: true, part: Parts.EDITOR_PART },
				{ hidden: true, part: Parts.AUXILIARYBAR_PART },
			],
			existingProfile: {
				editorVisible: false,
				auxiliaryBarVisible: false,
			},
		});
	});

	test('Existing Session keeps the side pane open when multiple sessions are visible', async () => {
		const ctx = setup();
		const session = makeSession(URI.parse('session:/existing'));
		const otherSession = makeSession(URI.parse('session:/other'));
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		harness.activeGroupEditors.push(editor);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			harness.instaService.createInstance(DesktopVisibilityProfileStore, false),
			createDetailPanel()
		));
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set([session, otherSession], undefined);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.setPartHiddenCalls.length = 0;

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });
		harness.onDidEditorsChange.fire();
		await Promise.resolve();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: true,
			auxiliaryBarVisible: true,
			visibilityChanges: [],
		});
	});

	test('Existing Session closes the side pane when its last editor closes while multiple chats of the session are shown', async () => {
		const ctx = setup({}, { multipleChatsVisible: true });
		ctx.chatLayoutActive = () => true;
		const session = makeSession(URI.parse('session:/existing'));
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		harness.activeGroupEditors.push(editor);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			createVisibilityStore(),
			createDetailPanel()
		));
		activate(session);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidEditorsChange.fire({ groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_CLOSE } });
		await Promise.resolve();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	test('Existing Session closes the side pane when its last editor closes while another mounted session is not shown', async () => {
		const ctx = setup({}, { multipleChatsVisible: false });
		ctx.chatLayoutActive = () => true;
		const session = makeSession(URI.parse('session:/existing'));
		const otherSession = makeSession(URI.parse('session:/other'));
		const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
		harness.activeGroupEditors.push(editor);
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			createVisibilityStore(),
			createDetailPanel()
		));
		harness.activeSessionObs.set(session, undefined);
		harness.visibleSessionsObs.set([session, otherSession], undefined);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidEditorsChange.fire({ groupId: 1, event: { kind: GroupModelChangeKind.EDITOR_CLOSE } });
		await Promise.resolve();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	test('Existing Session keeps a docked-only composition hidden when another mounted session is hidden', () => {
		const ctx = setup({}, { multipleChatsVisible: false });
		ctx.chatLayoutActive = () => true;
		const initialSession = makeSession(URI.parse('session:/initial'));
		const restoredSession = makeSession(URI.parse('session:/restored'));
		store.add(harness.instaService.createInstance(
			DesktopExistingSessionStrategy,
			ctx,
			createVisibilityStore(),
			createDetailPanel(),
		));
		harness.visibleSessionsObs.set([initialSession, restoredSession], undefined);
		harness.activeSessionObs.set(initialSession, undefined);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		ctx.compositionStore.set(ctx.compositionKeyFor({ session: restoredSession, chat: restoredSession.activeChat.get() })!, { editor: false, auxiliaryBar: true });

		harness.activeSessionObs.set(restoredSession, undefined);

		assert.deepStrictEqual({
			editor: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBar: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editor: false,
			auxiliaryBar: false,
		});
	});

	test('Existing Session reveals the Editor before Details when restoring a chat composition', () => {
		const ctx = setup();
		ctx.chatLayoutActive = () => true;
		const outgoing = makeSession(URI.parse('session:/outgoing'));
		const incoming = makeSession(URI.parse('session:/incoming'));
		harness.activeGroupEditors.push(store.add(new TestStubEditorInput(URI.file('/repo/a.ts'))));
		activate(outgoing);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		store.add(harness.instaService.createInstance(DesktopExistingSessionStrategy, ctx, createVisibilityStore(), createDetailPanel()));
		ctx.compositionStore.set(ctx.compositionKeyFor({ session: incoming, chat: incoming.activeChat.get() })!, { editor: true, auxiliaryBar: true });
		harness.setPartHiddenCalls.length = 0;

		const restore = harness.editorWorkingSetService.beginRestore({ sessionResource: incoming.resource, chatResource: incoming.activeChat.get().resource });
		activate(incoming);
		restore.dispose();

		assert.deepStrictEqual(harness.setPartHiddenCalls, [
			{ hidden: true, part: Parts.EDITOR_PART },
			{ hidden: false, part: Parts.EDITOR_PART },
			{ hidden: false, part: Parts.AUXILIARYBAR_PART },
		]);
	});

	test('Quick Chat closes the side pane when its last editor closes while multiple chats are shown', () => {
		const ctx = setup({}, { multipleChatsVisible: true });
		ctx.chatLayoutActive = () => true;
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		const editor = store.add(new TestStubEditorInput(URI.parse('browser://quick')));
		harness.activeGroupEditors.push(editor);
		createDraftStrategy(ctx);
		activate(quickChat);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	for (const maximized of [true, false]) {
		test(`New Session ${maximized ? 'closes the side pane when its last editor closes while it is maximized beside another session' : 'keeps the side pane when its last editor closes beside a detached chat of another session'}`, () => {
			const ctx = setup({}, maximized ? { multipleChatsVisible: true, multipleChatsShown: false } : undefined);
			ctx.chatLayoutActive = () => true;
			const draft = makeSession(URI.parse('session:/new'), { status: SessionStatus.Untitled, isCreated: false });
			const editor = store.add(new TestStubEditorInput(URI.file('/repo/file.ts')));
			harness.activeGroupEditors.push(editor);
			createDraftStrategy(ctx);
			harness.activeSessionObs.set(draft, undefined);
			// A detached chat shows in a pane of its own, which is not a slot of the grid.
			harness.visibleSessionsObs.set(maximized ? [draft, makeSession(URI.parse('session:/other'))] : [draft], undefined);
			harness.additionalShownChatsObs.set(maximized ? 0 : 1, undefined);
			harness.partVisibility.set(Parts.EDITOR_PART, true);
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

			harness.activeGroupEditors.length = 0;
			harness.editorGroupsHaveContent = false;
			harness.onDidCloseEditor.fire({ editor, groupId: 1 });

			assert.deepStrictEqual({
				editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
				auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			}, {
				editorVisible: !maximized,
				auxiliaryBarVisible: !maximized,
			});
		});
	}

	for (const detached of [true, false]) {
		test(`Quick Chat ${detached ? 'keeps the side pane window-global when shown again beside a detached chat' : 'applies its own side pane when shown again beside a split chat of its pane'}`, () => {
			const otherPane = observableValue('otherPane', false);
			const ctx = setup({}, { multiplePanesVisible: otherPane });
			ctx.chatLayoutActive = () => true;
			const { session, parent, child } = makeQuickChatWithWorkspaceChild();
			harness.activeGroupEditors.push(store.add(new TestStubEditorInput(URI.file('/repo/file.ts'))));
			createDraftStrategy(ctx);
			activate(session);
			harness.layoutService.toggleSidePane();
			// A detached chat is a pane of its own; a split chat is a second chat group of the Quick Chat's pane.
			otherPane.set(detached, undefined);
			harness.additionalShownChatsObs.set(1, undefined);
			setActiveChat(session, child);
			harness.layoutService.toggleSidePane();

			setActiveChat(session, parent);

			assert.strictEqual(harness.layoutService.isSidePaneVisible(), detached);
		});
	}

	for (const splitChats of [false, true]) {
		test(`Quick Chat keeps the shared profile when the phone layout hides the Details of its maximized pane${splitChats ? ' with two chat groups' : ''}`, () => {
			const ctx = setup();
			ctx.chatLayoutSuspended = () => true;
			harness.paneMaximizedObs.set(true, undefined);
			harness.additionalShownChatsObs.set(splitChats ? 1 : 0, undefined);
			const visibilityStore = createVisibilityStore();
			visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: true, auxiliaryBarVisible: false });
			harness.activeGroupEditors.push(store.add(new TestStubEditorInput(URI.file('/repo/file.ts'))));
			createDraftStrategy(ctx, visibilityStore);
			activate(makeSession(URI.parse('session:/quick'), { isQuickChat: true }));
			harness.partVisibility.set(Parts.EDITOR_PART, false);
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

			harness.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);

			assert.deepStrictEqual(visibilityStore.get(SessionVisibilityProfile.Existing), { editorVisible: true, auxiliaryBarVisible: false });
		});
	}

	test('Quick Chat closes the side pane when its last editor closes while another mounted session is not shown', () => {
		const ctx = setup({}, { multipleChatsVisible: false });
		ctx.chatLayoutActive = () => true;
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		const otherSession = makeSession(URI.parse('session:/other'));
		const editor = store.add(new TestStubEditorInput(URI.parse('browser://quick')));
		harness.activeGroupEditors.push(editor);
		createDraftStrategy(ctx);
		harness.activeSessionObs.set(quickChat, undefined);
		harness.visibleSessionsObs.set([quickChat, otherSession], undefined);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	test('Quick Chat closes the side pane when its last editor closes', () => {
		const ctx = setup();
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		const editor = store.add(new TestStubEditorInput(URI.parse('browser://quick')));
		const visibilityStore = createVisibilityStore();
		visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: true, auxiliaryBarVisible: false });
		harness.activeGroupEditors.push(editor);
		createDraftStrategy(ctx, visibilityStore);
		activate(quickChat);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.setPartHiddenCalls.length = 0;

		harness.activeGroupEditors.length = 0;
		harness.editorGroupsHaveContent = false;
		harness.onDidCloseEditor.fire({ editor, groupId: 1 });

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
			sharedVisibility: visibilityStore.get(SessionVisibilityProfile.Existing),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			visibilityChanges: [
				{ hidden: true, part: Parts.EDITOR_PART },
				{ hidden: true, part: Parts.AUXILIARYBAR_PART },
			],
			sharedVisibility: { editorVisible: true, auxiliaryBarVisible: false },
		});
	});

	test('Quick Chat keeps the side pane open when an auxiliary editor closes', () => {
		const ctx = setup();
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		const auxiliaryEditor = store.add(new TestStubEditorInput(URI.parse('browser://auxiliary')));
		createDraftStrategy(ctx);
		activate(quickChat);
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.setPartHiddenCalls.length = 0;

		harness.onDidCloseEditor.fire({ editor: auxiliaryEditor, groupId: 2 });

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: false,
			auxiliaryBarVisible: true,
			visibilityChanges: [],
		});
	});

	test('No workspace shows Files in the visible Auxiliary Bar without revealing Editor', async () => {
		const ctx = setup();
		const editor = store.add(new TestStubEditorInput(URI.parse('search-editor://outgoing')));
		const workspaceSession = makeSession(URI.parse('session:/workspace'));
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		harness.activeGroupEditors.push(editor);
		harness.editorGroupsHaveContent = true;
		harness.activeEditorInput = editor;
		createDraftStrategy(ctx);
		activate(workspaceSession);
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.setPartHiddenCalls.length = 0;

		activate(quickChat);
		await timeout(0);

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
			viewContainers: harness.openedViewContainers,
		}, {
			editorVisible: false,
			auxiliaryBarVisible: true,
			visibilityChanges: [],
			viewContainers: [SESSIONS_FILES_CONTAINER_ID],
		});

		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.setPartHiddenCalls.length = 0;
		harness.onDidEditorsChange.fire();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: true,
			visibilityChanges: [],
		});
	});

	test('Quick Chat reload hides an editorless Auxiliary-Bar-only composition after restoration', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		state.isRestoringSessionLayout = true;
		harness.editorGroupsHaveContent = false;
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		createDraftStrategy(ctx);

		activate(quickChat);
		harness.setPartHiddenCalls.length = 0;
		state.isRestoringSessionLayout = false;
		state.endSessionLayoutRestore();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			visibilityChanges: [
				{ hidden: true, part: Parts.EDITOR_PART },
				{ hidden: true, part: Parts.AUXILIARYBAR_PART },
			],
		});
	});

	test('Quick Chat with a saved working set keeps the shared side pane profile instead of the reload editorless-hide default', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		state.setHasSavedWorkingSet(quickChat.resource, true);
		const visibilityStore = createVisibilityStore();
		visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: true, auxiliaryBarVisible: false });
		harness.editorGroupsHaveContent = false;
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		createDraftStrategy(ctx, visibilityStore);

		activate(quickChat);

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
		}, {
			editorVisible: true,
			auxiliaryBarVisible: false,
		}, 'a Quick Chat with a saved working set must keep its recorded shared profile instead of being forced through the editorless-hide default');
	});

	for (const detached of [false, true]) {
		test(`Quick Chat preserves the side pane when a pending restore crosses a multi-${detached ? 'pane layout with a detached pane' : 'session layout'}`, () => {
			harness = createTestHarness(store);
			const otherPane = observableValue('otherPane', false);
			const { ctx, state } = createStrategyTestContext(store, harness, { multiplePanesVisible: otherPane });
			ctx.chatLayoutActive = () => detached;
			const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
			const otherSession = makeSession(URI.parse('session:/other'));
			state.isRestoringSessionLayout = true;
			harness.editorGroupsHaveContent = false;
			harness.partVisibility.set(Parts.EDITOR_PART, true);
			harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
			createDraftStrategy(ctx);

			activate(quickChat);
			if (detached) {
				otherPane.set(true, undefined);
				otherPane.set(false, undefined);
			} else {
				harness.visibleSessionsObs.set([quickChat, otherSession], undefined);
				harness.visibleSessionsObs.set([quickChat], undefined);
			}
			harness.setPartHiddenCalls.length = 0;
			state.isRestoringSessionLayout = false;
			state.endSessionLayoutRestore();

			assert.deepStrictEqual({
				editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
				auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
				visibilityChanges: harness.setPartHiddenCalls,
			}, {
				editorVisible: true,
				auxiliaryBarVisible: false,
				visibilityChanges: [],
			});
		});
	}

	test('Quick Chat reveals its restored editors after layout restoration settles', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
		state.setHasSavedWorkingSet(quickChat.resource, true);
		const visibilityStore = createVisibilityStore();
		visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: false, auxiliaryBarVisible: false });
		createDraftStrategy(ctx, visibilityStore);

		activate(makeSession(URI.parse('session:/workspace')));
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
		activate(quickChat);
		const restoredEditor = store.add(new TestStubEditorInput(URI.parse('browser://restored')));
		harness.activeGroupEditors.push(restoredEditor);
		harness.editorGroupsHaveContent = true;
		harness.activeEditorInput = restoredEditor;
		harness.setPartHiddenCalls.length = 0;

		state.endSessionLayoutRestore();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			visibilityChanges: [],
		});

		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.setPartHiddenCalls.length = 0;
		state.endSessionLayoutRestore();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
		}, {
			editorVisible: false,
			visibilityChanges: [],
		});
	});

	test('Quick Chat records a newly opened editor before its first switch', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		const newQuickChat = makeSession(URI.parse('session:/new-quick'), { isQuickChat: true });
		const restoredQuickChat = makeSession(URI.parse('session:/restored-quick'), { isQuickChat: true });
		state.setHasSavedWorkingSet(restoredQuickChat.resource, true);
		const visibilityStore = createVisibilityStore();
		visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: false, auxiliaryBarVisible: false });
		createDraftStrategy(ctx, visibilityStore);

		activate(newQuickChat);
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: true });
		const openedEditor = store.add(new TestStubEditorInput(URI.parse('browser://new')));
		harness.activeGroupEditors.push(openedEditor);
		harness.editorGroupsHaveContent = true;
		harness.activeEditorInput = openedEditor;
		harness.onDidEditorsChange.fire();

		activate(restoredQuickChat);

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			sharedVisibility: visibilityStore.get(SessionVisibilityProfile.Existing),
		}, {
			editorVisible: true,
			auxiliaryBarVisible: false,
			sharedVisibility: { editorVisible: true, auxiliaryBarVisible: false },
		});
	});

	test('Quick Chat does not reveal the incoming side pane after an editorless chat hid it', () => {
		harness = createTestHarness(store);
		const { ctx, state } = createStrategyTestContext(store, harness);
		const emptyQuickChat = makeSession(URI.parse('session:/empty-quick'), { isQuickChat: true });
		const editorQuickChat = makeSession(URI.parse('session:/editor-quick'), { isQuickChat: true });
		state.setHasSavedWorkingSet(editorQuickChat.resource, true);
		const visibilityStore = createVisibilityStore();
		visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: false, auxiliaryBarVisible: true });
		createDraftStrategy(ctx, visibilityStore);

		activate(makeSession(URI.parse('session:/workspace')));
		harness.partVisibility.set(Parts.EDITOR_PART, true);
		harness.partVisibility.set(Parts.AUXILIARYBAR_PART, true);
		harness.setPartHiddenCalls.length = 0;
		harness.editorGroupsHaveContent = false;

		activate(emptyQuickChat);

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			sharedVisibility: visibilityStore.get(SessionVisibilityProfile.Existing),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			sharedVisibility: { editorVisible: false, auxiliaryBarVisible: true },
		});

		activate(editorQuickChat);
		const restoredEditor = store.add(new TestStubEditorInput(URI.parse('browser://restored')));
		harness.activeGroupEditors.push(restoredEditor);
		harness.editorGroupsHaveContent = true;
		harness.activeEditorInput = restoredEditor;
		harness.setPartHiddenCalls.length = 0;

		state.endSessionLayoutRestore();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			visibilityChanges: harness.setPartHiddenCalls,
			sharedVisibility: visibilityStore.get(SessionVisibilityProfile.Existing),
		}, {
			editorVisible: false,
			auxiliaryBarVisible: false,
			visibilityChanges: [],
			sharedVisibility: { editorVisible: false, auxiliaryBarVisible: true },
		});

		harness.layoutService.toggleSidePane();

		assert.deepStrictEqual({
			editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
			auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
			sharedVisibility: visibilityStore.get(SessionVisibilityProfile.Existing),
		}, {
			editorVisible: true,
			auxiliaryBarVisible: false,
			sharedVisibility: { editorVisible: false, auxiliaryBarVisible: true },
		});

		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: false });

		assert.deepStrictEqual(visibilityStore.get(SessionVisibilityProfile.Existing), {
			editorVisible: false,
			auxiliaryBarVisible: false,
		});
	});

	for (const mode of ['session-shared', 'chat-shared', 'chat'] as const) {
		for (const leftOpen of [true, false]) {
			test(`Quick Chat side pane left ${leftOpen ? 'open' : 'closed'} is ${mode === 'chat' ? 'restored' : 'shared'} (${mode})`, () => {
				harness = createTestHarness(store);
				const { ctx: baseCtx, state } = createStrategyTestContext(store, harness);
				const ctx: IDesktopLayoutContext = {
					...baseCtx,
					get isRestoringSessionLayout() { return baseCtx.isRestoringSessionLayout; },
					get togglingSidePane() { return baseCtx.togglingSidePane; },
					chatLayoutActive: () => mode !== 'session-shared',
					sharedChatLayout: mode === 'chat-shared',
				};
				const quickChat = makeSession(URI.parse('session:/quick'), { isQuickChat: true });
				const otherSession = makeSession(URI.parse('session:/other'));
				state.setHasSavedWorkingSet(quickChat.resource, true);
				const visibilityStore = createVisibilityStore();
				createDraftStrategy(ctx, visibilityStore);
				const canvas = store.add(new TestStubEditorInput(URI.parse('canvas://quick')));

				activate(quickChat);
				harness.activeGroupEditors.push(canvas);
				harness.editorGroupsHaveContent = true;
				harness.activeEditorInput = canvas;
				harness.partVisibility.set(Parts.AUXILIARYBAR_PART, false);
				harness.partVisibility.set(Parts.EDITOR_PART, leftOpen);
				harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: leftOpen });

				activate(otherSession);
				harness.partVisibility.set(Parts.EDITOR_PART, !leftOpen);
				visibilityStore.set(SessionVisibilityProfile.Existing, { editorVisible: !leftOpen, auxiliaryBarVisible: false });

				activate(quickChat);
				state.endSessionLayoutRestore();

				assert.deepStrictEqual({
					editorVisible: harness.partVisibility.get(Parts.EDITOR_PART),
					auxiliaryBarVisible: harness.partVisibility.get(Parts.AUXILIARYBAR_PART),
				}, {
					editorVisible: mode === 'chat' ? leftOpen : !leftOpen,
					auxiliaryBarVisible: false,
				});
			});
		}
	}
});
