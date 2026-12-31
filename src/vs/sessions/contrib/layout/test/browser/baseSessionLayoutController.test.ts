/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { StorageScope, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { ViewContainerLocation } from '../../../../../workbench/common/views.js';
import { TERMINAL_VIEW_ID } from '../../../../../workbench/contrib/terminal/common/terminal.js';
import { EmptyFileEditorInput } from '../../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { SideBySideEditorInput } from '../../../../../workbench/common/editor/sideBySideEditorInput.js';
import { DiffEditorInput } from '../../../../../workbench/common/editor/diffEditorInput.js';
import { BaseLayoutController } from '../../browser/baseSessionLayoutController.js';
import { IMenuItem, isIMenuItem, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyValue, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING, SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING, SESSION_ACTIVITY_BAR_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { SessionEditorWorkingSetService } from '../../common/sessionEditorWorkingSet.js';
import { SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { constObservable, observableValue } from '../../../../../base/common/observable.js';
import { OS } from '../../../../../base/common/platform.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { KeybindingResolver, ResultKind } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../../../../platform/keybinding/common/resolvedKeybindingItem.js';
import { createUSLayoutResolvedKeybinding } from '../../../../../platform/keybinding/test/common/keybindingsTestUtils.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IsSessionsWindowContext, LayoutModeContext } from '../../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IChatWindow, IChatWindowService } from '../../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ChatWindowLayoutMode } from '../../../../../workbench/contrib/chatWindow/common/chatWindowLayout.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { CustomViewVisibleContext } from '../../../../common/agentsWindowContextKeys.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { addPeerChat, createTestHarness, ICreateOptions, ITestLayoutHarness, makePaneComposite, makeSession, setActiveChat, TestStubEditorInput } from './layoutControllerTestUtils.js';
import { stubSessionsHostLayout } from '../../../../test/browser/sessionsHostLayoutTestUtils.js';
import { SessionWorktreeCleanupEditorInput } from '../../../../../workbench/contrib/sessions/browser/sessionInputBanners/sessionWorktreeCleanupEditorInput.js';

/** Concrete, behaviourless subclass so the abstract base (its view-state hook is a no-op) can be instantiated. */
class TestBaseLayoutController extends BaseLayoutController { }

/** Mirrors the desktop panel model: workbench-level visibility, per-session view. */
class TestWorkbenchPanelLayoutController extends BaseLayoutController {
	protected override get _isPanelVisibilityPerSession(): boolean { return false; }
}

class TestRevealEmptyWorkingSetLayoutController extends BaseLayoutController {
	protected override _shouldRevealEditorPartForEmptyWorkingSet(revealEditorPart: boolean): boolean { return revealEditorPart; }
	protected override _shouldHideEditorPartOnApply(editorPartHidden: boolean): boolean { return editorPartHidden; }
}

const noOtherEditorParts = upcastPartial<IEditorGroupsService>({ parts: [] });

suite('BaseLayoutController', () => {

	const store = new DisposableStore();
	let harness: ITestLayoutHarness;

	function createController(options: ICreateOptions = {}): TestBaseLayoutController {
		harness = createTestHarness(store, options);
		return store.add(harness.instaService.createInstance(TestBaseLayoutController));
	}

	function createWorkbenchPanelController(options: ICreateOptions = {}): TestWorkbenchPanelLayoutController {
		harness = createTestHarness(store, options);
		return store.add(harness.instaService.createInstance(TestWorkbenchPanelLayoutController));
	}

	function createRevealEmptyWorkingSetController(options: ICreateOptions = {}): TestRevealEmptyWorkingSetLayoutController {
		harness = createTestHarness(store, options);
		return store.add(harness.instaService.createInstance(TestRevealEmptyWorkingSetLayoutController));
	}

	teardown(() => store.clear());
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function describeWorkingSetRestore() {
		const { owner, restoring, applying } = harness.editorWorkingSetService.restoreState.get();
		return { owner: owner && { session: owner.sessionResource.toString(), chat: owner.chatResource?.toString() }, restoring, applying };
	}

	test('keeps docked Worktree Cleanup open when the session layout owner changes', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
		const session = makeSession(URI.parse('session:cleanup'));
		harness.activeSessionObs.set(session, undefined);
		await timeout(0);
		harness.activeEditorInput = store.add(new SessionWorktreeCleanupEditorInput());
		harness.onDidActiveEditorChange.fire();
		harness.applyWorkingSetCalls = [];
		harness.activeSessionObs.set(undefined, undefined);
		await timeout(0);
		const deferred = { applies: [...harness.applyWorkingSetCalls], restore: describeWorkingSetRestore() };
		harness.activeEditorInput = undefined;
		harness.onDidActiveEditorChange.fire();
		await timeout(0);
		assert.deepStrictEqual({ deferred, applies: harness.applyWorkingSetCalls, restore: describeWorkingSetRestore() }, {
			deferred: { applies: [], restore: { owner: undefined, restoring: true, applying: false } },
			applies: ['empty'],
			restore: { owner: undefined, restoring: false, applying: false },
		});
	});

	for (const chatLayoutMode of [undefined, 'chat'] as const) {
		test(`defers working sets during Cleanup without overwriting incoming editors (${chatLayoutMode ?? 'legacy'})`, async () => {
			createController({ useModal: 'some', chatLayoutMode, desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }] });
			const sessionA = makeSession(URI.parse('session:a'));
			const sessionB = makeSession(URI.parse('session:b'));
			const sessionC = makeSession(URI.parse('session:c'));
			const fileA = store.add(new TestStubEditorInput(URI.file('/repo/a.ts')));
			const fileB = store.add(new TestStubEditorInput(URI.file('/repo/b.ts')));
			harness.visibleEditorsList = [{}];
			harness.activeSessionObs.set(sessionB, undefined);
			await timeout(0);
			harness.activeGroupEditors = [fileB];
			harness.activeEditorInput = fileB;
			harness.activeSessionObs.set(sessionA, undefined);
			await timeout(0);
			harness.activeGroupEditors = [fileA];
			harness.activeEditorInput = store.add(new SessionWorktreeCleanupEditorInput());
			harness.onDidActiveEditorChange.fire();
			harness.applyWorkingSetCalls = [];
			harness.activeSessionObs.set(sessionB, undefined);
			await timeout(0);
			const savesBeforeShutdown = harness.saveWorkingSetCalls.length;
			harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
			const deferred = {
				applies: [...harness.applyWorkingSetCalls],
				restoring: describeWorkingSetRestore().restoring,
				shutdownSavedIncoming: harness.saveWorkingSetCalls.length !== savesBeforeShutdown,
			};
			harness.activeSessionObs.set(sessionA, undefined);
			await timeout(0);
			const returnedToOriginal = {
				applies: [...harness.applyWorkingSetCalls],
				restoring: describeWorkingSetRestore().restoring,
			};
			harness.activeSessionObs.set(sessionB, undefined);
			await timeout(0);
			harness.activeSessionObs.set(sessionC, undefined);
			await timeout(0);
			harness.activeEditorInput = undefined;
			harness.onDidActiveEditorChange.fire();
			await timeout(0);
			const afterClose = { applies: [...harness.applyWorkingSetCalls], restoring: describeWorkingSetRestore().restoring };
			harness.activeSessionObs.set(sessionB, undefined);
			await timeout(0);
			const restoredB = harness.activeGroupEditors.map(editor => editor.resource?.toString());
			harness.activeSessionObs.set(sessionA, undefined);
			await timeout(0);
			assert.deepStrictEqual({
				deferred, returnedToOriginal, afterClose, restoredB,
				restoredA: harness.activeGroupEditors.map(editor => editor.resource?.toString()),
			}, {
				deferred: { applies: [], restoring: true, shutdownSavedIncoming: false },
				returnedToOriginal: { applies: [], restoring: false },
				afterClose: { applies: ['empty'], restoring: false },
				restoredB: [fileB.resource.toString()],
				restoredA: [fileA.resource.toString()],
			});
		});
	}

	test('the side panel\'s command, run in a chat window, toggles the editor of that window, never the side panel of the main window, whatever key the user binds to it', () => {
		disposables.add(BaseLayoutController.registerSidePaneToggleAction());
		const layoutMode = observableValue('layoutMode', ChatWindowLayoutMode.SideBySide);
		const chatWindow = new class extends mock<IChatWindow>() {
			override readonly layoutMode = layoutMode;
			override setLayoutMode(mode: ChatWindowLayoutMode) { layoutMode.set(mode, undefined); }
			override showEditor() { layoutMode.set(ChatWindowLayoutMode.SideBySide, undefined); }
		}();
		const active: { window: IChatWindow | undefined } = { window: chatWindow };
		const sidePaneToggles: boolean[] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IChatWindowService, new class extends mock<IChatWindowService>() {
			override get activeWindow() { return active.window; }
		}());
		instantiationService.stub(IAgentWorkbenchLayoutService, new class extends mock<IAgentWorkbenchLayoutService>() {
			override toggleSidePane() { sidePaneToggles.push(true); return true; }
		}());
		stubSessionsHostLayout(instantiationService);
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		const run = () => instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(TOGGLE_SIDE_PANEL_COMMAND_ID)!.handler(accessor));

		run();
		const hidden = layoutMode.get();
		run();
		const shown = layoutMode.get();
		active.window = undefined;
		run();

		// A user's key for the command, such as Cmd+I in the Agents window, runs it in a chat window, where it is enabled even
		// while the main window shows a custom view.
		const chatWindowValues: Record<string, ContextKeyValue> = { [IsSessionsWindowContext.key]: true, [ChatContextKeys.enabled.key]: true, [LayoutModeContext.key]: ChatWindowLayoutMode.SideBySide, [CustomViewVisibleContext.key]: true };
		const chatWindowContext: IContext = { getValue: <T extends ContextKeyValue>(key: string) => chatWindowValues[key] as T | undefined };
		const userKeybinding = new ResolvedKeybindingItem(createUSLayoutResolvedKeybinding(KeyMod.CtrlCmd | KeyCode.KeyI, OS), TOGGLE_SIDE_PANEL_COMMAND_ID, null, IsSessionsWindowContext, false, null, false);
		const resolved = new KeybindingResolver([], [userKeybinding], () => { }).resolve(chatWindowContext, [], userKeybinding.chords[0]);
		const precondition = CommandsRegistry.getCommand(TOGGLE_SIDE_PANEL_COMMAND_ID) && MenuRegistry.getCommand(TOGGLE_SIDE_PANEL_COMMAND_ID)?.precondition;

		assert.deepStrictEqual({
			hidden, shown, sidePaneToggles,
			resolved: resolved.kind === ResultKind.KbFound ? resolved.commandId : undefined,
			enabledInChatWindow: precondition?.evaluate(chatWindowContext),
		}, {
			hidden: ChatWindowLayoutMode.ChatOnly,
			shown: ChatWindowLayoutMode.SideBySide,
			sidePaneToggles: [true],
			resolved: TOGGLE_SIDE_PANEL_COMMAND_ID,
			enabledInChatWindow: true,
		});
	});

	test('shows the side panel toggle at the top of the session activity bar only while it can show there', () => {
		disposables.add(BaseLayoutController.registerSidePaneToggleAction());
		const find = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).filter(item => item.command.id === 'workbench.action.agentToggleSidePanel');
		const titleBar = find(AgentsWindowMenus.TitleBarSessionMenu)[0];
		const activityBar = find(Menus.SessionActivityBar)[0];
		const appearance = find(MenuId.MenubarAppearanceMenu)[0];
		// Where the toggle shows in each layout, for a hidden panel and a closed welcome view in the main window.
		const base: Record<string, ContextKeyValue> = { agentSessionsDesktopLayout: true, [`config.${SESSION_ACTIVITY_BAR_SETTING}`]: true, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: true };
		const scenarios: Record<string, Record<string, ContextKeyValue>> = {
			layoutActions: base,
			layoutActionsOff: { ...base, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: false },
			docked: { ...base, [`config.${SESSION_ACTIVITY_BAR_LAYOUT_ACTIONS_SETTING}`]: false, [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`]: true },
			dockedActivityBarOff: { ...base, [`config.${SESSION_ACTIVITY_BAR_SETTING}`]: false, [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`]: true },
			dockedEditorMaximized: { ...base, editorMaximized: true, [`config.${SESSION_ACTIVITY_BAR_FIXED_COLUMN_SETTING}`]: true },
			activityBarOff: { ...base, [`config.${SESSION_ACTIVITY_BAR_SETTING}`]: false },
			// The activity bar is hidden with the Sessions part while the editor is maximized, and in the phone layout.
			editorMaximized: { ...base, editorMaximized: true },
			phoneLayout: { ...base, sessionsIsPhoneLayout: true },
		};
		const shows = (item: IMenuItem | undefined, values: Record<string, ContextKeyValue>) => !!item && item.when?.evaluate({ getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined } satisfies IContext) !== false;
		const placement = Object.fromEntries(Object.entries(scenarios).map(([name, values]) => [name, [
			...(shows(titleBar, values) ? ['titleBar'] : []),
			...(shows(activityBar, values) ? ['activityBar'] : []),
		]]));

		assert.deepStrictEqual({ titleBar: { group: titleBar?.group, order: titleBar?.order }, activityBar: { group: activityBar?.group, order: activityBar?.order }, appearance: { group: appearance?.group, order: appearance?.order }, placement }, {
			titleBar: { group: 'navigation', order: 11 },
			activityBar: { group: '1_sidePanel', order: 0 },
			appearance: { group: '2_workbench_layout', order: 2 },
			placement: {
				layoutActions: ['activityBar'],
				layoutActionsOff: ['titleBar'],
				docked: ['titleBar'],
				dockedActivityBarOff: ['titleBar'],
				dockedEditorMaximized: ['titleBar'],
				activityBarOff: ['titleBar'],
				editorMaximized: ['titleBar'],
				phoneLayout: ['titleBar'],
			},
		});
	});

	// --- [B1] Panel visibility ---

	test('[B1] hides panel by default when no record exists', () => {
		createController();
		const session = makeSession(URI.parse('session:1'));

		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session, undefined);

		assert.ok(
			harness.setPartHiddenCalls.some(c => c.part === Parts.PANEL_PART && c.hidden === true),
			'panel should be hidden by default'
		);
	});

	test('[B1] remembers panel visibility per session', () => {
		createController();
		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		harness.activeSessionObs.set(session1, undefined);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });

		harness.activeSessionObs.set(session2, undefined);

		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session1, undefined);

		const panelCall = harness.setPartHiddenCalls.find(c => c.part === Parts.PANEL_PART);
		assert.ok(panelCall);
		assert.strictEqual(panelCall!.hidden, false, 'panel should be visible for session 1');
	});

	test('[B1] hides panel when there is no active session', () => {
		createController();

		assert.ok(
			harness.setPartHiddenCalls.some(c => c.part === Parts.PANEL_PART && c.hidden === true),
			'panel should be hidden when no session'
		);
	});

	test('[B1] does not sync the panel on session switch when panel visibility is not per session', () => {
		createWorkbenchPanelController();
		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session1, undefined);
		harness.activeSessionObs.set(session2, undefined);

		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.PANEL_PART),
			'panel visibility should be left to the workbench, not synced on switch'
		);
	});

	test('[B1] does not restore a per-session panel record when panel visibility is not per session', () => {
		createWorkbenchPanelController();
		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		// Panel shown while on session 1 — must not be recorded against the session.
		harness.activeSessionObs.set(session1, undefined);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });

		harness.activeSessionObs.set(session2, undefined);
		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session1, undefined);

		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.PANEL_PART),
			'returning to session 1 should not restore a per-session panel state'
		);
	});

	test('[R13] a phone transition leaves per-chat panel visibility untouched, then resumes the focused chat\'s own preference', () => {
		createController({ chatLayoutMode: 'chat', desktopLayout: true });
		const session = makeSession(URI.parse('session:1'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);

		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: false });
		setActiveChat(session, peer);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });

		harness.setPartHiddenCalls = [];

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.PANEL_PART),
			'suspending must not sync panel visibility'
		);

		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: false });

		setActiveChat(session, main);
		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.PANEL_PART),
			'a chat switch while suspended must not sync panel visibility'
		);

		harness.setPartHiddenCalls = [];

		harness.chatLayoutIsPhoneObs.set(false, undefined);
		const mainPanelCall = harness.setPartHiddenCalls.find(c => c.part === Parts.PANEL_PART);
		assert.ok(mainPanelCall);
		assert.strictEqual(mainPanelCall!.hidden, true, 'resuming restores the currently-focused chat\'s own panel visibility');

		harness.setPartHiddenCalls = [];
		setActiveChat(session, peer);
		const peerPanelCall = harness.setPartHiddenCalls.find(c => c.part === Parts.PANEL_PART);
		assert.ok(peerPanelCall);
		assert.strictEqual(peerPanelCall!.hidden, false, 'the peer chat\'s own panel visibility must be unaffected by a toggle made while suspended');
	});

	// --- [B6] Panel view (which view the panel shows) ---

	test('[B6] restores the session\'s panel view on switch while the panel is visible', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		harness.activeSessionObs.set(session1, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		harness.activeSessionObs.set(session2, undefined);
		harness.activePaneCompositeId = 'view.b';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.b'), viewContainerLocation: ViewContainerLocation.Panel });

		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(session1, undefined);

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B6] does not force the panel view open while the panel is hidden', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		harness.activeSessionObs.set(session1, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		harness.partVisibility.set(Parts.PANEL_PART, false);
		harness.activeSessionObs.set(session2, undefined);
		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(session1, undefined);

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [], 'the panel must not be forced open to restore a view');
	});

	test('[B6] restores the session\'s panel view when the panel is shown', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session1 = makeSession(URI.parse('session:1'));
		harness.activeSessionObs.set(session1, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		// The panel is hidden and its active view diverges, then it is shown again.
		harness.partVisibility.set(Parts.PANEL_PART, false);
		harness.activePaneCompositeId = 'view.b';
		harness.openPaneCompositeCalls = [];
		harness.partVisibility.set(Parts.PANEL_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.PANEL_PART, visible: true });

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B6] restores the session panel state after a custom view closes', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);
		const session = makeSession(URI.parse('session:1'));
		harness.activeSessionObs.set(session, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		harness.partVisibility.set(Parts.CUSTOM_VIEW_GRID_PART, true);
		harness.onDidChangePartVisibility.fire({ partId: Parts.CUSTOM_VIEW_GRID_PART, visible: true });
		harness.activePaneCompositeId = 'view.b';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.b'), viewContainerLocation: ViewContainerLocation.Panel });
		harness.openPaneCompositeCalls = [];
		harness.partVisibility.set(Parts.CUSTOM_VIEW_GRID_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.CUSTOM_VIEW_GRID_PART, visible: false });

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B1/B6] hidden session changes do not overwrite the custom view panel state', () => {
		createController();
		const first = makeSession(URI.parse('session:1'));
		const second = makeSession(URI.parse('session:2'));
		harness.activeSessionObs.set(first, undefined);
		harness.partVisibility.set(Parts.CUSTOM_VIEW_GRID_PART, true);
		harness.partVisibility.set(Parts.PANEL_PART, true);
		harness.activePaneCompositeId = 'view.custom';
		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(second, undefined);

		assert.deepStrictEqual({
			panelVisible: harness.partVisibility.get(Parts.PANEL_PART),
			opened: harness.openPaneCompositeCalls,
		}, {
			panelVisible: true,
			opened: [],
		});
	});

	test('[B6] persists the session\'s panel view', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session1 = makeSession(URI.parse('session:1'));
		harness.activeSessionObs.set(session1, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		const stored = harness.storageService.get('sessions.layoutState', StorageScope.WORKSPACE);
		assert.ok(stored, 'layout state should be written');
		const entry = JSON.parse(stored!).find((e: any) => e.sessionResource === 'session:1');
		assert.strictEqual(entry.panelViewContainerId, 'view.a');
	});

	test('[B6] restores a persisted panel view on switch after reload', () => {
		const layoutState = [{ sessionResource: 'session:1', panelViewContainerId: 'view.a' }];
		createWorkbenchPanelController({ layoutState });
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session1 = makeSession(URI.parse('session:1'));
		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(session1, undefined);

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B6] falls back to the Terminal when a session has no record, then prefers its remembered view', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session1 = makeSession(URI.parse('session:1'));

		// No record for session 1 → the panel falls back to the Terminal.
		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(session1, undefined);
		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: TERMINAL_VIEW_ID, location: ViewContainerLocation.Panel }]);

		// The user opens another view while on session 1, which is remembered.
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		const session2 = makeSession(URI.parse('session:2'));
		harness.activeSessionObs.set(session2, undefined);

		// Returning to session 1 restores its remembered view, not the default.
		harness.openPaneCompositeCalls = [];
		harness.activeSessionObs.set(session1, undefined);
		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B6] carries a draft\'s remembered panel view to its committed session on submit', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const draft = makeSession(URI.parse('session:draft'));
		const committed = makeSession(URI.parse('session:committed'));

		// The user opens a view while on the draft — remembered against the draft.
		harness.activeSessionObs.set(draft, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		// Submit atomically replaces the draft with its committed session: the
		// remembered view transfers so the panel does not fall back to the Terminal.
		harness.activeSessionObs.set(committed, undefined);
		harness.openPaneCompositeCalls = [];
		harness.onDidReplaceSession.fire({ from: draft, to: committed });

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B6] carries a draft\'s remembered panel view when replaced by another draft', () => {
		createWorkbenchPanelController();
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const draft1 = makeSession(URI.parse('session:draft1'), { status: SessionStatus.Untitled, isCreated: false });
		const draft2 = makeSession(URI.parse('session:draft2'), { status: SessionStatus.Untitled, isCreated: false });

		harness.activeSessionObs.set(draft1, undefined);
		harness.activePaneCompositeId = 'view.a';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.a'), viewContainerLocation: ViewContainerLocation.Panel });

		harness.activeSessionObs.set(draft2, undefined);
		harness.openPaneCompositeCalls = [];
		harness.onDidReplaceNewDraftSession.fire({ from: draft1, to: draft2 });

		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.a', location: ViewContainerLocation.Panel }]);
	});

	test('[B2] replaces an active new draft session without wiping working set or open editors', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const draft1 = makeSession(URI.parse('session:draft1'), { status: SessionStatus.Untitled, isCreated: false });
		const draft2 = makeSession(URI.parse('session:draft2'), { status: SessionStatus.Untitled, isCreated: false });

		harness.activeSessionObs.set(draft1, undefined);
		await timeout(0);

		harness.applyWorkingSetCalls = [];
		harness.onDidReplaceNewDraftSession.fire({ from: draft1, to: draft2 });
		harness.activeSessionObs.set(draft2, undefined);
		await timeout(0);

		assert.strictEqual(
			harness.applyWorkingSetCalls.filter(call => call === 'empty').length,
			0,
			'replacing an active draft with a new draft must not apply an empty working set'
		);
	});

	test('[B2] only tracks replacements while the outgoing draft is shown', () => {
		const controller = createController();
		const existing = makeSession(URI.parse('session:existing'));
		harness.activeSessionObs.set(existing, undefined);
		for (let i = 0; i < 12; i++) {
			const from = makeSession(URI.parse(`session:draft-${i}`), { status: SessionStatus.Untitled, isCreated: false });
			const to = makeSession(URI.parse(`session:replacement-${i}`), { status: SessionStatus.Untitled, isCreated: false });
			harness.onDidReplaceNewDraftSession.fire({ from, to });
		}
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Verify retained state without exposing a test-only API.
		assert.strictEqual(controller['_replacedSessionResources'].size, 0);
	});

	test('[B2] switching away discards an empty untitled editor bound to a file path instead of saving it into the working set', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		const untitled = URI.from({ scheme: 'untitled', path: '/REPORT.md.' });
		const regular = URI.file('/repo/a.ts');

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		harness.untitledWithPath = [{ resource: untitled, content: '' }];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(untitled, { dirty: true })), store.add(new TestStubEditorInput(regular))];
		harness.visibleEditorsList = [{}, {}];

		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.revertedUntitledResources.map(r => r.toString()), [untitled.toString()]);
		assert.deepStrictEqual(harness.saveWorkingSetCalls, [`session-working-set:${sessionA.resource.toString()}`]);

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.activeGroupEditors.map(e => e.resource?.toString()), [regular.toString()]);
	});

	test('[B2] switching away does not revert an empty untitled editor open in an external window, and does not save a working set when only floating editors exist', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders });

		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:forked'));
		const sharedUntitled = URI.from({ scheme: 'untitled', path: '/SHARED.md' });
		const floatingOnly = store.add(new TestStubEditorInput(URI.file('/repo/floating-changes.ts')));

		harness.activeSessionObs.set(session, undefined);
		await timeout(0);

		// Empty main editor area with a floating Changes window open in another window.
		harness.activeGroupEditors = [];
		harness.externalGroupEditors = [floatingOnly];
		harness.visibleEditorsList = [floatingOnly];

		setActiveChat(session, peer);
		await timeout(0);
		const afterEmptyMainSwitch = {
			saves: [...harness.saveWorkingSetCalls],
			applyScopes: [...harness.applyWorkingSetScopes],
		};

		// Shared untitled editor open in both main and a floating window must not be reverted on switch.
		const mainUntitled = store.add(new TestStubEditorInput(sharedUntitled, { dirty: true }));
		const externalUntitled = store.add(new TestStubEditorInput(sharedUntitled, { dirty: true }));
		harness.untitledWithPath = [{ resource: sharedUntitled, content: '' }];
		harness.activeGroupEditors = [mainUntitled];
		harness.externalGroupEditors = [externalUntitled];
		harness.visibleEditorsList = [mainUntitled, externalUntitled];

		setActiveChat(session, session.mainChat.get());
		await timeout(0);

		assert.deepStrictEqual({
			afterEmptyMainSwitch,
			reverted: harness.revertedUntitledResources.map(r => r.toString()),
			saveScopes: harness.saveWorkingSetScopes,
			applyScopes: harness.applyWorkingSetScopes,
		}, {
			afterEmptyMainSwitch: {
				saves: [],
				applyScopes: ['mainWindow'],
			},
			reverted: [],
			saveScopes: ['mainWindow'],
			applyScopes: ['mainWindow', 'mainWindow'],
		});
	});

	test('[B2] switching away discards empty path-associated untitled editors in main-window modal parts but keeps nonempty ones', async () => {
		createController({ useModal: 'all', workspaceFolders: [{ uri: URI.file('/repo') }] });
		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		const empty = URI.from({ scheme: Schemas.untitled, path: '/empty.md' });
		const nonempty = URI.from({ scheme: Schemas.untitled, path: '/nonempty.md' });
		harness.untitledWithPath = [{ resource: empty, content: '' }, { resource: nonempty, content: 'Keep me' }];
		const editors = [empty, nonempty].map(resource => store.add(new TestStubEditorInput(resource, { dirty: true })));
		harness.additionalEditorParts = [upcastPartial<IEditorPart>({
			windowId: mainWindow.vscodeWindowId,
			isTransient: false,
			groups: [upcastPartial<IEditorGroup>({ id: 3, editors })],
		})];

		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.revertedUntitledResources.map(resource => resource.toString()), [empty.toString()]);
	});

	for (const transient of [false, true]) {
		for (const kind of ['diff', 'sideBySide'] as const) {
			test(`[B2] preserves empty untitled models on both sides of ${kind} editors in ${transient ? 'transient main-window' : 'floating'} parts`, async () => {
				createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
				const sessionA = makeSession(URI.parse('session:a'));
				const sessionB = makeSession(URI.parse('session:b'));
				harness.activeSessionObs.set(sessionA, undefined);
				await timeout(0);

				const resources = ['primary', 'secondary'].map(name => URI.from({ scheme: Schemas.untitled, path: `/${name}.md` }));
				const [primary, secondary] = resources.map(resource => store.add(new TestStubEditorInput(resource, { dirty: true })));
				harness.untitledWithPath = resources.map(resource => ({ resource, content: '' }));
				harness.activeGroupEditors = [primary, secondary];
				const wrapper = store.add(kind === 'diff'
					? harness.instaService.createInstance(DiffEditorInput, 'Diff', undefined, secondary, primary, undefined)
					: harness.instaService.createInstance(SideBySideEditorInput, 'Side by Side', undefined, secondary, primary));
				harness.additionalEditorParts = [upcastPartial<IEditorPart>({
					windowId: mainWindow.vscodeWindowId + (transient ? 0 : 1),
					isTransient: transient,
					groups: [upcastPartial<IEditorGroup>({ id: 3, editors: [wrapper] })],
				})];

				harness.activeSessionObs.set(sessionB, undefined);
				await timeout(0);

				assert.deepStrictEqual(harness.revertedUntitledResources, []);
			});
		}
	}

	test('[B2] switching away from an applied session whose files moved to another window saves the placeholder-only set instead of keeping the stale one', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		const fileA = store.add(new TestStubEditorInput(URI.file('/repo/a.ts')));
		harness.activeGroupEditors = [fileA];
		harness.visibleEditorsList = [fileA];
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		const fileB = store.add(new TestStubEditorInput(URI.file('/repo/b.ts')));
		harness.activeGroupEditors = [fileB];
		harness.visibleEditorsList = [fileB];
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		const placeholder = store.add(new EmptyFileEditorInput(undefined, harness.layoutService, noOtherEditorParts));
		harness.activeGroupEditors = [placeholder];
		harness.visibleEditorsList = [placeholder, store.add(new TestStubEditorInput(URI.file('/repo/in-a-chat-window.ts')))];
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.saveWorkingSetCalls, [`session-working-set:${sessionA.resource.toString()}`, `session-working-set:${sessionB.resource.toString()}`, `session-working-set:${sessionA.resource.toString()}`]);
		assert.strictEqual(harness.editorWorkingSetService.takeEditorsFor(sessionA, sessionA.mainChat.get().resource)?.editors.length, 0);
	});

	test('[B2] closing every file of a restored session while the empty-file placeholder remains saves the empty set when switching away', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		const placeholder = store.add(new EmptyFileEditorInput(undefined, harness.layoutService, noOtherEditorParts));
		harness.activeGroupEditors = [placeholder];
		harness.visibleEditorsList = [placeholder];
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.activeGroupEditors.map(editor => editor.resource?.path), []);
	});

	test('a stash whose handoff fails while its session is focused again is applied to the main part', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		const handle = harness.editorWorkingSetService.takeEditorsFor(sessionA, sessionA.mainChat.get().resource);
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		const whileLeased = harness.activeGroupEditors.map(editor => editor.resource?.path);
		handle?.dispose();
		await timeout(0);

		assert.deepStrictEqual({ whileLeased, afterFailure: harness.activeGroupEditors.map(editor => editor.resource?.path) }, { whileLeased: [], afterFailure: ['/repo/util.ts'] });
	});

	test('takes the editors of a session whose working set is saved, which stay saved until the taker has them', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		const taken = harness.editorWorkingSetService.takeEditorsFor(sessionA, sessionA.mainChat.get().resource);
		const beforeAccept = harness.deleteWorkingSetCalls.length;
		taken?.accept();

		assert.deepStrictEqual({
			editors: taken?.editors.map(editor => editor.resource?.path),
			deletedBeforeAccept: beforeAccept,
			deletedAfterAccept: harness.deleteWorkingSetCalls,
			takenAgain: harness.editorWorkingSetService.takeEditorsFor(sessionA, sessionA.mainChat.get().resource),
			ofTheActiveSession: harness.editorWorkingSetService.takeEditorsFor(sessionB, sessionB.mainChat.get().resource),
		}, {
			editors: ['/repo/util.ts'],
			deletedBeforeAccept: 0,
			deletedAfterAccept: [`session-working-set:${sessionA.resource.toString()}`],
			takenAgain: undefined,
			ofTheActiveSession: undefined,
		});
	});

	test('hands a session\'s stashed editors to one taker at a time until it accepts or disposes', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		const chat = sessionA.mainChat.get().resource;

		const first = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);
		const whileTaken = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);
		first?.dispose();
		const afterDispose = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);
		afterDispose?.accept();
		afterDispose?.dispose();

		assert.deepStrictEqual({
			first: first?.editors.length,
			whileTaken,
			afterDispose: afterDispose?.editors.length,
			afterAccept: harness.editorWorkingSetService.takeEditorsFor(sessionA, chat),
		}, { first: 1, whileTaken: undefined, afterDispose: 1, afterAccept: undefined });
	});

	test('accepting a stash disposes the resolved editors the window did not adopt', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		const handle = harness.editorWorkingSetService.takeEditorsFor(sessionA, sessionA.mainChat.get().resource);
		handle?.accept();

		assert.deepStrictEqual(handle?.editors.map(editor => editor.isDisposed()), [true]);
	});

	test('a stash taken for a window is not applied to the main part meanwhile, and the old handle never removes a newer stash', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		const chat = sessionA.mainChat.get().resource;

		const handle = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/newer.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		handle?.accept();
		handle?.dispose();
		const newer = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);

		assert.deepStrictEqual({
			taken: handle?.editors.length,
			newer: newer?.editors.map(editor => editor.resource?.path),
		}, { taken: 1, newer: ['/repo/newer.ts'] });
		newer?.dispose();
	});

	test('a stash whose handoff fails after its session was removed is not resurrected', async () => {
		createController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		const chat = sessionA.mainChat.get().resource;

		const handle = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);
		harness.onDidChangeSessions.fire({ added: [], removed: [sessionA], changed: [] });
		handle?.dispose();

		assert.deepStrictEqual({
			taken: handle?.editors.length,
			afterDispose: harness.editorWorkingSetService.takeEditorsFor(sessionA, chat),
		}, { taken: 1, afterDispose: undefined });
	});

	test('a stash whose handoff fails after its session was replaced is restored under the replacement', async () => {
		createController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }] });

		const sessionA = makeSession(URI.parse('session:a'));
		const replacement = makeSession(URI.parse('session:a2'));
		const sessionB = makeSession(URI.parse('session:b'));
		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/repo/util.ts')))];
		harness.visibleEditorsList = harness.activeGroupEditors;
		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);
		const chat = sessionA.mainChat.get().resource;

		const handle = harness.editorWorkingSetService.takeEditorsFor(sessionA, chat);
		harness.onDidReplaceSession.fire({ from: sessionA, to: replacement });
		handle?.dispose();
		const restored = harness.editorWorkingSetService.takeEditorsFor(replacement, replacement.mainChat.get().resource);

		assert.deepStrictEqual({
			taken: handle?.editors.length,
			restored: restored?.editors.map(editor => editor.resource?.path),
			old: harness.editorWorkingSetService.takeEditorsFor(sessionA, chat),
		}, { taken: 1, restored: ['/repo/util.ts'], old: undefined });
		restored?.dispose();
	});

	test('[B2] switching away keeps an untitled editor bound to a file path that has content and restores it on return', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));
		const untitled = URI.from({ scheme: 'untitled', path: '/REPORT.md.' });
		const regular = URI.file('/repo/a.ts');

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		harness.untitledWithPath = [{ resource: untitled, content: 'hello' }];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(untitled, { dirty: true })), store.add(new TestStubEditorInput(regular))];
		harness.visibleEditorsList = [{}, {}];

		harness.activeSessionObs.set(sessionB, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.revertedUntitledResources, []);

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.activeGroupEditors.map(e => e.resource?.toString()), [untitled.toString(), regular.toString()]);
	});

	test('[B2] a state flush keeps an empty untitled editor bound to a file path open in the active session', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const sessionA = makeSession(URI.parse('session:a'));
		const untitled = URI.from({ scheme: 'untitled', path: '/REPORT.md.' });

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		harness.untitledWithPath = [{ resource: untitled, content: '' }];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(untitled, { dirty: true }))];
		harness.visibleEditorsList = [{}];

		harness.storageService.testEmitWillSaveState(WillSaveStateReason.NONE);

		assert.deepStrictEqual(harness.revertedUntitledResources, []);
	});

	test('[B6] a same-resource draft promotion does not block the committed session\'s next outgoing working-set save', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const resource = URI.parse('session:same');
		const draft = makeSession(resource, { status: SessionStatus.Untitled, isCreated: false });
		const committed = makeSession(resource, { status: SessionStatus.Completed });
		const other = makeSession(URI.parse('session:other'));

		harness.visibleEditorsList = [{}];
		harness.activeSessionObs.set(draft, undefined);
		await timeout(0);

		harness.activeSessionObs.set(committed, undefined);
		harness.onDidReplaceSession.fire({ from: draft, to: committed });
		await timeout(0);

		const sameEditors = [store.add(new TestStubEditorInput(URI.file('/repo/same-a.ts'))), store.add(new TestStubEditorInput(URI.file('/repo/same-b.ts')))];
		harness.activeGroupEditors = sameEditors;
		harness.visibleEditorsList = sameEditors;

		harness.saveWorkingSetCalls = [];
		harness.activeSessionObs.set(other, undefined);
		await timeout(0);

		assert.deepStrictEqual(
			harness.saveWorkingSetCalls,
			[`session-working-set:${resource.toString()}`],
			'the committed session\'s outgoing working set must still be saved after a same-resource promotion, not suppressed by a stale blacklist entry'
		);
	});

	test('[B6] a cross-resource promotion\'s blacklist marker is consumed on the draft\'s own switch-away even though it is Untitled, so it cannot later block an unrelated session reusing that resource', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const draftResource = URI.parse('session:draft');
		const draft = makeSession(draftResource, { status: SessionStatus.Untitled, isCreated: false });
		const committed = makeSession(URI.parse('session:committed'));

		harness.activeSessionObs.set(draft, undefined);
		await timeout(0);

		harness.onDidReplaceSession.fire({ from: draft, to: committed });
		harness.activeSessionObs.set(committed, undefined);
		await timeout(0);

		const laterReuse = makeSession(draftResource, { status: SessionStatus.Completed });
		const unrelated = makeSession(URI.parse('session:unrelated'));

		harness.activeSessionObs.set(laterReuse, undefined);
		await timeout(0);
		const reusedFile = store.add(new TestStubEditorInput(URI.file('/repo/reused.ts')));
		harness.activeGroupEditors = [reusedFile];
		harness.visibleEditorsList = [reusedFile];

		harness.saveWorkingSetCalls = [];
		harness.activeSessionObs.set(unrelated, undefined);
		await timeout(0);

		assert.deepStrictEqual(
			harness.saveWorkingSetCalls,
			[`session-working-set:${draftResource.toString()}`],
			'a later, unrelated session reusing the promoted draft\'s resource must still have its own outgoing working set saved, not suppressed by a leftover blacklist marker'
		);
	});

	test('[R5] same-session A/B/A keeps each chat\'s own editor working set and panel view distinct', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createWorkbenchPanelController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders });
		harness.partVisibility.set(Parts.PANEL_PART, true);

		const session = makeSession(URI.parse('session:a'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await timeout(0);

		const mainFile = store.add(new TestStubEditorInput(URI.file('/repo/main.ts')));
		harness.activeGroupEditors = [mainFile];
		harness.visibleEditorsList = [mainFile];
		harness.activePaneCompositeId = 'view.main';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.main'), viewContainerLocation: ViewContainerLocation.Panel });

		setActiveChat(session, peer);
		await timeout(0);
		assert.deepStrictEqual(harness.openPaneCompositeCalls.at(-1), { id: TERMINAL_VIEW_ID, location: ViewContainerLocation.Panel }, 'a peer chat starts with no remembered panel view on first visit');

		const peerFiles = [store.add(new TestStubEditorInput(URI.file('/repo/peer-1.ts'))), store.add(new TestStubEditorInput(URI.file('/repo/peer-2.ts')))];
		harness.activeGroupEditors = peerFiles;
		harness.visibleEditorsList = peerFiles;
		harness.activePaneCompositeId = 'view.peer';
		harness.onDidPaneCompositeOpen.fire({ composite: makePaneComposite('view.peer'), viewContainerLocation: ViewContainerLocation.Panel });
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const peerWorkingSetName = harness.saveWorkingSetCalls.at(-1);

		harness.openPaneCompositeCalls = [];
		harness.applyWorkingSetCalls = [];
		setActiveChat(session, main);
		await timeout(0);
		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.main', location: ViewContainerLocation.Panel }], 'returning to the main chat restores its own panel view, not the peer\'s');

		harness.openPaneCompositeCalls = [];
		harness.applyWorkingSetCalls = [];
		setActiveChat(session, peer);
		await timeout(0);
		assert.deepStrictEqual(harness.openPaneCompositeCalls, [{ id: 'view.peer', location: ViewContainerLocation.Panel }], 'returning to the peer chat restores its own panel view, not the main chat\'s');
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [{ id: peerWorkingSetName, name: peerWorkingSetName }], 'returning to the peer chat restores its own distinct editor working set');
	});

	// --- [B2] Editor working sets ---

	test('[B2] a settled-owner update supersedes the published owner while older restore work drains', () => {
		const service = new SessionEditorWorkingSetService();
		const first = { sessionResource: URI.parse('session:first'), chatResource: undefined };
		const second = { sessionResource: URI.parse('session:second'), chatResource: undefined };
		const restore = service.beginRestore(first);
		service.setCurrentOwner(second);
		const whilePending = service.restoreState.get();
		restore.dispose();

		assert.deepStrictEqual({
			whilePending: {
				owner: whilePending.owner?.sessionResource.toString(),
				restoring: whilePending.restoring,
				applying: whilePending.applying,
			},
			settled: {
				owner: service.restoreState.get().owner?.sessionResource.toString(),
				restoring: service.restoreState.get().restoring,
				applying: service.restoreState.get().applying,
			},
		}, {
			whilePending: { owner: 'session:second', restoring: true, applying: false },
			settled: { owner: 'session:second', restoring: false, applying: false },
		});
	});

	test('[B2] does not reveal the editor part on reload when its working set is restored but the part was hidden', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];

		// Reload: a session has a saved working set (editors were kept open) but the
		// editor part was hidden by the user. The controller must not reveal it.
		const layoutState = [{
			sessionResource: 'session:1',
			editorWorkingSet: { id: 'ws-1', name: 'ws-1' },
			viewState: { auxiliaryBarVisible: false, auxiliaryBarActiveViewContainerId: undefined },
		}];
		createController({ useModal: 'some', workspaceFolders, layoutState });

		harness.partVisibility.set(Parts.EDITOR_PART, false);
		const session1 = makeSession(URI.parse('session:1'));
		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session1, undefined);
		// Flush the working-set sequencer (queued microtasks)
		await timeout(0);

		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.EDITOR_PART && c.hidden === false),
			'editor part should not be revealed on initial restore'
		);
	});

	test('[B2] does not reveal the editor part on switch when the session left it hidden', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		// Session 1 keeps editors open but the user hid the editor part (e.g. by
		// closing the Side Panel). The [B2] listener captures this eagerly.
		const session1File = store.add(new TestStubEditorInput(URI.file('/repo/s1.ts')));
		harness.activeGroupEditors = [session1File];
		harness.visibleEditorsList = [session1File];
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: false });

		// Switch away (captures session 1's working set + hidden editor part)…
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);

		// …and back: the working set is restored but the editor part stays hidden.
		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);

		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.EDITOR_PART && c.hidden === false),
			'editor part should stay hidden when the session left it hidden'
		);
	});

	test('[B2][B5] does not capture the editor part hidden state while multiple sessions are visible', () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		// Two sessions visible at once: the editor area is shared, so its
		// visibility is not a per-session choice — the [B2] listener must skip
		// capturing it even when the editor part visibility changes.
		const sharedFile = store.add(new TestStubEditorInput(URI.file('/repo/shared.ts')));
		harness.activeGroupEditors = [sharedFile];
		harness.visibleEditorsList = [sharedFile];
		harness.visibleSessionsObs.set([session1, session2], undefined);
		harness.activeSessionObs.set(session1, undefined);
		harness.partVisibility.set(Parts.EDITOR_PART, false);
		harness.onDidChangePartVisibility.fire({ partId: Parts.EDITOR_PART, visible: false });

		// Persist on shutdown.
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		const stored = harness.storageService.get('sessions.layoutState', StorageScope.WORKSPACE);
		assert.ok(stored, 'layout state should be written');
		const entry = JSON.parse(stored!).find((e: any) => e.sessionResource === 'session:1');
		assert.ok(entry, 'session 1 entry should be persisted');
		assert.strictEqual(entry.editorPartHidden, undefined, 'editor part hidden state must not be captured while multiple sessions are visible');
	});

	test('[B2] restores the working set on switch without forcing the editor part visible in modal mode', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];

		// `useModal: 'all'` — editors are otherwise forced modal, but browser
		// tabs still dock in the shared grid editor part, so working sets must
		// still be captured/restored per session on switch.
		createController({ useModal: 'all', workspaceFolders });

		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));

		const modalModeFile = store.add(new TestStubEditorInput(URI.file('/repo/modal.ts')));
		harness.activeGroupEditors = [modalModeFile];
		harness.visibleEditorsList = [modalModeFile];
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);

		// Switch away (captures session 1's working set)…
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);

		// …and back: the working set is restored, but the editor part is never
		// force-revealed in modal mode (modal editors manage their own visibility).
		harness.applyWorkingSetCalls = [];
		harness.setPartHiddenCalls = [];
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);

		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			[{ id: `session-working-set:${session1.resource.toString()}`, name: `session-working-set:${session1.resource.toString()}` }],
			'working set should be restored on switch in modal mode'
		);
		assert.ok(
			!harness.setPartHiddenCalls.some(c => c.part === Parts.EDITOR_PART && c.hidden === false),
			'editor part should not be revealed in modal mode'
		);
	});

	test('[B2] saves the outgoing session working set eagerly even when the incoming session workspace is not ready', async () => {
		// The workspace-gated `activeSessionForWorkingSet` derive holds back while
		// the incoming session's workspace folders resolve. The outgoing session's
		// working set must still be saved eagerly (on the raw active session change)
		// so it — including which editor was active — is restored on return, rather
		// than being lost because another autorun closed its editors during the lag.
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', workspaceFolders });

		const session1 = makeSession(URI.parse('session:1'));
		// Session 2's workspace folder is not (yet) registered, so the gated derive
		// holds back and never fires an apply for it.
		const session2 = makeSession(URI.parse('session:2'), {
			workspace: {
				uri: URI.file('/other'),
				label: 'other',
				icon: Codicon.repo,
				folders: [{ root: URI.file('/other'), workingDirectory: URI.file('/other'), name: 'other', description: undefined, gitRepository: undefined }],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			},
		});

		const eagerFile = store.add(new TestStubEditorInput(URI.file('/repo/eager.ts')));
		harness.activeGroupEditors = [eagerFile];
		harness.visibleEditorsList = [eagerFile];
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);

		harness.saveWorkingSetCalls = [];
		harness.applyWorkingSetCalls = [];
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);

		assert.deepStrictEqual(
			harness.saveWorkingSetCalls,
			[`session-working-set:${session1.resource.toString()}`],
			'the outgoing session working set should be saved eagerly despite the gated apply holding back'
		);
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [], 'the gated apply should hold back while the incoming workspace is not ready');
	});

	test('[B2] publishes an initial owner as settled when no working set needs to be applied', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
		const session = makeSession(URI.parse('session:1'));

		harness.activeSessionObs.set(session, undefined);
		await timeout(0);

		assert.deepStrictEqual({
			restore: describeWorkingSetRestore(),
			applies: harness.applyWorkingSetCalls,
		}, {
			restore: { owner: { session: 'session:1', chat: undefined }, restoring: false, applying: false },
			applies: [],
		});
	});

	test('[B2] publishes an owner that was already active when the controller starts', () => {
		const session = makeSession(URI.parse('session:1'));
		harness = createTestHarness(store, { useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
		harness.activeSessionObs.set(session, undefined);
		store.add(harness.instaService.createInstance(TestBaseLayoutController));

		assert.deepStrictEqual(describeWorkingSetRestore(), {
			owner: { session: 'session:1', chat: undefined },
			restoring: false,
			applying: false,
		});
	});

	test('[B2] publishes the queued incoming owner before workspace hydration and settles it after apply', async () => {
		const otherWorkspace = {
			uri: URI.file('/other'),
			label: 'other',
			icon: Codicon.repo,
			folders: [{ root: URI.file('/other'), workingDirectory: URI.file('/other'), name: 'other', description: undefined, gitRepository: undefined }],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		};
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'), { workspace: otherWorkspace });
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);
		harness.applyWorkingSetCalls = [];

		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);
		const whileHydrating = describeWorkingSetRestore();

		harness.workspaceFolders = [...harness.workspaceFolders, { uri: otherWorkspace.uri }];
		harness.onDidChangeWorkspaceFolders.fire();
		await timeout(0);

		assert.deepStrictEqual({
			whileHydrating,
			settled: describeWorkingSetRestore(),
			applies: harness.applyWorkingSetCalls,
		}, {
			whileHydrating: { owner: { session: 'session:2', chat: undefined }, restoring: true, applying: false },
			settled: { owner: { session: 'session:2', chat: undefined }, restoring: false, applying: false },
			applies: ['empty'],
		});
	});

	test('[R16] a held-back restore settles when its session switches to a chat with another workspace, and a later same-session switch does not restore again', async () => {
		const otherWorkspace = {
			uri: URI.file('/other'),
			label: 'other',
			icon: Codicon.repo,
			folders: [{ root: URI.file('/other'), workingDirectory: URI.file('/other'), name: 'other', description: undefined, gitRepository: undefined }],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		};
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'), { workspace: otherWorkspace });
		const main = session2.activeChat.get();
		const peer = { ...addPeerChat(session2, URI.parse('session:2#peer')), workspace: constObservable(undefined) };
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);
		harness.applyWorkingSetCalls = [];

		// Session 2's restore waits for its main chat's workspace, which the folders never get: the user switches to a chat without one.
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);
		const whileHydrating = describeWorkingSetRestore();
		setActiveChat(session2, peer);
		harness.onDidChangeWorkspaceFolders.fire();
		await timeout(0);
		const settled = { restore: describeWorkingSetRestore(), applies: harness.applyWorkingSetCalls.length };

		// Back to the main chat, whose workspace now arrives: the session's working set stays, rather than restoring again.
		harness.workspaceFolders = [...harness.workspaceFolders, { uri: otherWorkspace.uri }];
		setActiveChat(session2, main);
		harness.onDidChangeWorkspaceFolders.fire();
		await timeout(0);

		assert.deepStrictEqual({ whileHydrating, settled, appliesAfterSwitchBack: harness.applyWorkingSetCalls.length }, {
			whileHydrating: { owner: { session: 'session:2', chat: undefined }, restoring: true, applying: false },
			settled: { restore: { owner: { session: 'session:2', chat: undefined }, restoring: false, applying: false }, applies: 1 },
			appliesAfterSwitchBack: 1,
		});
	});

	test('[B2] once a held-back workspace folder arrives, the gated apply restores the still-current session\'s own saved working set, not a stale or empty one', async () => {
		const otherWorkspace = {
			uri: URI.file('/other'),
			label: 'other',
			icon: Codicon.repo,
			folders: [{ root: URI.file('/other'), workingDirectory: URI.file('/other'), name: 'other', description: undefined, gitRepository: undefined }],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		};
		const workspaceFolders = [{ uri: URI.file('/repo') }, { uri: URI.file('/other') }];
		createController({ useModal: 'some', workspaceFolders });

		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'), { workspace: otherWorkspace });

		harness.visibleEditorsList = [{}];
		harness.activeGroupEditors = [store.add(new TestStubEditorInput(URI.file('/other/a.txt')))];
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);

		harness.workspaceFolders = harness.workspaceFolders.filter(folder => !isEqual(folder.uri, otherWorkspace.uri));
		harness.onDidChangeWorkspaceFolders.fire();
		await timeout(0);

		harness.applyWorkingSetCalls = [];
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.applyWorkingSetCalls, [], 'the gated apply must hold back while session 2\'s workspace folder is missing from the catalog');

		harness.workspaceFolders = [...harness.workspaceFolders, { uri: otherWorkspace.uri }];
		harness.onDidChangeWorkspaceFolders.fire();
		await timeout(0);

		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			[{ id: `session-working-set:${session2.resource.toString()}`, name: `session-working-set:${session2.resource.toString()}` }],
			'once the previously missing workspace folder arrives, the gated apply must fire for the still-current session\'s own real saved working set, not a stale or empty one'
		);
	});

	test('[B2] gates working-set restoration on the active chat workspace', async () => {
		const chatWorkspace = {
			uri: URI.file('/chat'),
			label: 'chat',
			icon: Codicon.repo,
			folders: [{ root: URI.file('/chat'), workingDirectory: URI.file('/chat'), name: 'chat', description: undefined, gitRepository: undefined }],
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
		};
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/chat') }] });
		const session = makeSession(URI.parse('session:1'), {
			workspace: {
				uri: URI.file('/aggregate'),
				label: 'aggregate',
				icon: Codicon.repo,
				folders: [{ root: URI.file('/aggregate'), workingDirectory: URI.file('/aggregate'), name: 'aggregate', description: undefined, gitRepository: undefined }],
				requiresWorkspaceTrust: false,
				isVirtualWorkspace: false,
			},
			chatWorkspace,
		});
		const otherSession = makeSession(URI.parse('session:2'), { workspace: chatWorkspace });

		const gatedFile = store.add(new TestStubEditorInput(URI.file('/chat/gated.ts')));
		harness.activeGroupEditors = [gatedFile];
		harness.visibleEditorsList = [gatedFile];
		harness.activeSessionObs.set(session, undefined);
		await timeout(0);
		harness.activeSessionObs.set(otherSession, undefined);
		await timeout(0);
		harness.applyWorkingSetCalls = [];
		harness.activeSessionObs.set(session, undefined);
		await timeout(0);

		assert.deepStrictEqual(harness.applyWorkingSetCalls, [{
			id: `session-working-set:${session.resource.toString()}`,
			name: `session-working-set:${session.resource.toString()}`,
		}]);
	});

	test('[B2] publishes the incoming session as the working-set restore owner until its apply settles', async () => {
		createController({ useModal: 'some', workspaceFolders: [{ uri: URI.file('/repo') }] });
		const session1 = makeSession(URI.parse('session:1'));
		const session2 = makeSession(URI.parse('session:2'));
		harness.activeSessionObs.set(session1, undefined);
		await timeout(0);

		const statesDuringApply: ReturnType<typeof describeWorkingSetRestore>[] = [];
		harness.onApplyWorkingSet = () => statesDuringApply.push(describeWorkingSetRestore());
		harness.activeSessionObs.set(session2, undefined);
		await timeout(0);

		assert.deepStrictEqual({ statesDuringApply, settled: describeWorkingSetRestore() }, {
			statesDuringApply: [{ owner: { session: 'session:2', chat: undefined }, restoring: true, applying: true }],
			settled: { owner: { session: 'session:2', chat: undefined }, restoring: false, applying: false },
		});
	});

	test('[B2] publishes the focused chat as the working-set restore owner when layout is scoped to chats', async () => {
		createWorkbenchPanelController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders: [{ uri: URI.file('/repo') }] });
		const session = makeSession(URI.parse('session:a'));
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await timeout(0);

		setActiveChat(session, peer);
		await timeout(0);

		assert.deepStrictEqual(describeWorkingSetRestore(), { owner: { session: 'session:a', chat: 'chat:peer' }, restoring: false, applying: false });
	});

	test('[R4] a superseded working-set apply does not publish stale reveal/hide once the chat-layout owner has moved on', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		const layoutState = [{ sessionResource: 'session:a', editorPartHidden: true }];
		createRevealEmptyWorkingSetController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders, layoutState });

		const sessionC = makeSession(URI.parse('session:c'));
		const sessionA = makeSession(URI.parse('session:a'));
		const sessionB = makeSession(URI.parse('session:b'));

		harness.activeSessionObs.set(sessionC, undefined);
		await timeout(0);
		harness.setPartHiddenCalls = [];
		harness.applyWorkingSetCalls = [];

		let raced = false;
		harness.onApplyWorkingSet = () => {
			if (!raced) {
				raced = true;
				harness.activeSessionObs.set(sessionB, undefined);
			}
		};

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			['empty', 'empty'],
			'both the superseded and the superseding apply must still run to completion'
		);
		assert.deepStrictEqual(
			harness.setPartHiddenCalls.filter(c => c.part === Parts.EDITOR_PART),
			[],
			'the superseded (A) apply must not hide the editor part once stale — the still-current (B) owner wants it left visible'
		);
	});

	test('[R13] a working-set apply superseded by a phone transition does not publish stale reveal/hide', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		const layoutState = [{ sessionResource: 'session:a', editorPartHidden: true }];
		createRevealEmptyWorkingSetController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders, layoutState });

		const sessionC = makeSession(URI.parse('session:c'));
		const sessionA = makeSession(URI.parse('session:a'));

		harness.activeSessionObs.set(sessionC, undefined);
		await timeout(0);
		harness.setPartHiddenCalls = [];
		harness.applyWorkingSetCalls = [];

		let raced = false;
		harness.onApplyWorkingSet = () => {
			if (!raced) {
				raced = true;
				harness.chatLayoutIsPhoneObs.set(true, undefined);
			}
		};

		harness.activeSessionObs.set(sessionA, undefined);
		await timeout(0);

		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			['empty'],
			'the in-flight apply for A must still run to completion despite the phone transition'
		);
		assert.deepStrictEqual(
			harness.setPartHiddenCalls.filter(c => c.part === Parts.EDITOR_PART),
			[],
			'a phone transition landing mid-apply must suppress the stale reveal/hide, the same as a superseding session switch'
		);
	});

	test('[R13] entering and leaving a phone layout freezes the working-set derive, resuming with whichever chat is focused on exit', async () => {
		const workspaceFolders = [{ uri: URI.file('/repo') }];
		createController({ useModal: 'some', chatLayoutMode: 'chat', desktopLayout: true, workspaceFolders });

		const session = makeSession(URI.parse('session:a'));
		const main = session.mainChat.get();
		const peer = addPeerChat(session, URI.parse('chat:peer'));
		harness.activeSessionObs.set(session, undefined);
		await timeout(0);
		assert.ok(session.activeChat.get() === main);

		const mainFile = store.add(new TestStubEditorInput(URI.file('/repo/main-phone.ts')));
		harness.activeGroupEditors = [mainFile];
		harness.visibleEditorsList = [mainFile];
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		const [mainWorkingSetName] = harness.saveWorkingSetCalls;

		setActiveChat(session, peer);
		await timeout(0);
		const peerFiles = [store.add(new TestStubEditorInput(URI.file('/repo/peer-phone-1.ts'))), store.add(new TestStubEditorInput(URI.file('/repo/peer-phone-2.ts')))];
		harness.activeGroupEditors = peerFiles;
		harness.visibleEditorsList = peerFiles;
		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);
		assert.deepStrictEqual(harness.saveWorkingSetCalls.slice(0, 2), [mainWorkingSetName, mainWorkingSetName]);
		const peerWorkingSetName = harness.saveWorkingSetCalls.at(-1);
		assert.notStrictEqual(peerWorkingSetName, mainWorkingSetName, 'each chat must capture its working set under a distinct owner key');

		harness.applyWorkingSetCalls = [];

		harness.chatLayoutIsPhoneObs.set(true, undefined);
		await timeout(0);
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [], 'suspending must not itself trigger a working-set apply');

		setActiveChat(session, main);
		await timeout(0);
		assert.deepStrictEqual(harness.applyWorkingSetCalls, [], 'a chat switch while suspended must not trigger a working-set apply');

		harness.chatLayoutIsPhoneObs.set(false, undefined);
		await timeout(0);
		assert.deepStrictEqual(
			harness.applyWorkingSetCalls,
			[{ id: mainWorkingSetName, name: mainWorkingSetName }],
			'resuming must apply the currently-focused chat\'s own working set, not the one focused when suspension began'
		);
	});

	// --- [B3] Persistence & migration / [B4] Save ---

	test('[B3] migrates legacy sessions.workingSets key and [B4] persists to sessions.layoutState', () => {
		const legacyData = JSON.stringify([{
			sessionResource: 'session:legacy',
			editorWorkingSet: { id: 'ws-1', name: 'ws-1' },
			auxiliaryBarState: { visible: false, activeViewContainerId: 'legacy.view' },
		}]);

		harness = createTestHarness(store);
		harness.storageService.store('sessions.workingSets', legacyData, StorageScope.WORKSPACE, 0);

		const controller = store.add(harness.instaService.createInstance(TestBaseLayoutController));

		assert.strictEqual(
			harness.storageService.get('sessions.workingSets', StorageScope.WORKSPACE),
			undefined,
			'legacy key should be removed after migration'
		);

		harness.storageService.testEmitWillSaveState(WillSaveStateReason.SHUTDOWN);

		const newStored = harness.storageService.get('sessions.layoutState', StorageScope.WORKSPACE);
		assert.ok(newStored, 'new key should be written after migration');

		const parsed = JSON.parse(newStored!);
		const entry = parsed.find((e: any) => e.sessionResource === 'session:legacy');
		assert.ok(entry);
		assert.deepStrictEqual(entry.viewState, {
			auxiliaryBarVisible: false,
			auxiliaryBarActiveViewContainerId: 'legacy.view',
		});

		controller.dispose();
	});
});
