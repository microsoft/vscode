/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Action } from '../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { EventType as TouchEventType } from '../../../../../base/browser/touch.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { getActiveElement, isAncestorUsingFlowTo, setParentFlowTo } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IAgentsModeService } from '../../../../services/agentsMode/common/agentsMode.js';
import { IHistoryService } from '../../../../services/history/common/history.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { IEditorIdentifier } from '../../../../common/editor.js';
import { IViewDescriptorService, ViewContainer, ViewContainerLocation } from '../../../../common/views.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService, IVisibleEditorsChangeEvent } from '../../../../services/editor/common/editorService.js';
import { IPartVisibilityChangeEvent, IWorkbenchLayoutService, Parts } from '../../../../services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { gettingStartedInputTypeId } from '../../../welcomeGettingStarted/browser/gettingStartedInput.js';
import { AgentsModeActive, CanEnterAgentsMode, ToggleAgentsModeAction } from '../../browser/agentSessions/agentsModeActions.js';
import { AgentsModeAuxiliaryBar } from '../../browser/agentSessions/agentsModeAuxiliaryBar.js';
import { AgentsModeEditorArea } from '../../browser/agentSessions/agentsModeEditorArea.js';
import { AgentsModeButtonActionViewItem } from '../../browser/agentSessions/agentsModeButton.js';
import { ChatViewContainerId, ChatViewId } from '../../browser/chat.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';

suite('Agents mode actions', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** The Chat view, at `location`, which `onOpen` opens: its default container stays in the secondary side bar. */
	function stubViews(instantiation: TestInstantiationService, location = ViewContainerLocation.AuxiliaryBar, onOpen: (id: string) => void | Promise<void> = () => { }): void {
		const chatViewContainer = { id: ChatViewContainerId } as ViewContainer;
		instantiation.stub(IViewDescriptorService, {
			getViewContainerById: (id: string) => id === ChatViewContainerId ? chatViewContainer : null,
			getViewContainerLocation: () => ViewContainerLocation.AuxiliaryBar,
			getViewLocationById: (id: string) => id === ChatViewId ? location : null,
		});
		instantiation.stub(IViewsService, { openView: async (id: string) => { await onOpen(id); return null; } });
	}

	test('exit remains available when AI and entry are disabled', async () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		const chatEnabled = ChatContextKeys.enabled.bindTo(context);
		const modeActive = AgentsModeActive.bindTo(context);
		const canEnter = CanEnterAgentsMode.bindTo(context);
		const commandId = 'workbench.action.chat.toggleAgentsMode';
		if (!CommandsRegistry.getCommand(commandId)) {
			disposables.add(registerAction2(ToggleAgentsModeAction));
		}
		const item = MenuRegistry.getMenuItems(MenuId.TitleBarAdjacentCenter).filter(isIMenuItem).find(item => item.command.id === commandId);
		const command = CommandsRegistry.getCommand(commandId);
		assert.ok(item && command);

		chatEnabled.set(true);
		canEnter.set(true);
		const enter = context.contextMatchesRules(item.when);
		chatEnabled.set(false);
		const entryDisabledByAI = !context.contextMatchesRules(item.when);
		chatEnabled.set(true);
		// The setting turned off, or a build without the mode, leaves the window unable to enter it
		canEnter.set(false);
		const entryDisabledBySetting = !context.contextMatchesRules(item.when);
		chatEnabled.set(false);

		modeActive.set(true);
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IContextKeyService, context);
		instantiation.stub(IStorageService, disposables.add(new InMemoryStorageService()));
		const calls: string[] = [];
		const agentsMode: { isSupported: boolean; isActive: boolean; setActive: (active: boolean) => Promise<void> } = { isSupported: true, isActive: true, setActive: async (active: boolean) => { calls.push(active ? 'enter' : 'leave'); agentsMode.isActive = active; } };
		instantiation.stub(IAgentsModeService, agentsMode);
		// Switching sessions in the mode clears the history, which the toggle saves on entering and restores on leaving
		instantiation.stub(IHistoryService, { saveRecentlyOpened: () => calls.push('save'), restoreRecentlyOpened: () => calls.push('restore') });
		instantiation.stub(ILogService, new NullLogService());
		instantiation.stub(IWorkbenchLayoutService, { isVisible: () => false });
		await command.handler(instantiation);
		const exit = context.contextMatchesRules(item.when);
		chatEnabled.set(true);
		canEnter.set(true);
		modeActive.set(false);
		await command.handler(instantiation);

		// The history is saved before entering, as sessions can switch as soon as the mode is entered. Whenever the
		// window ends up outside the mode, the saved history is restored.
		const runFailing = async (setActive: (active: boolean) => Promise<void>, isActive: boolean) => {
			agentsMode.isActive = isActive;
			agentsMode.setActive = setActive;
			await assert.rejects(Promise.resolve(command.handler(instantiation)), /failed/);
		};
		await runFailing(async () => { calls.push('failed enter'); throw new Error('failed'); }, false);
		await runFailing(async () => { calls.push('switched, then failed'); agentsMode.isActive = true; throw new Error('failed late'); }, false);
		await runFailing(async () => { calls.push('failed leave'); throw new Error('failed'); }, true);
		await runFailing(async () => { calls.push('left, then failed'); agentsMode.isActive = false; throw new Error('failed late'); }, true);

		// An entry that a leave followed before it finished
		agentsMode.isActive = false;
		agentsMode.setActive = async () => { calls.push('entered, then left'); agentsMode.isActive = true; agentsMode.isActive = false; };
		await command.handler(instantiation);

		assert.deepStrictEqual({
			enter,
			entryDisabledByAI,
			entryDisabledBySetting,
			exit,
			calls,
		}, {
			enter: true,
			entryDisabledByAI: true,
			entryDisabledBySetting: true,
			exit: true,
			calls: [
				'leave', 'restore',
				'save', 'enter',
				'save', 'failed enter', 'restore',
				'save', 'switched, then failed',
				'failed leave',
				'left, then failed', 'restore',
				'save', 'entered, then left', 'restore',
			],
		});
	});

	test('saving and restoring the history neither blocks the switch nor hides why it failed', async () => {
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const context = disposables.add(new ContextKeyService(configuration));
		ChatContextKeys.enabled.bindTo(context).set(true);
		CanEnterAgentsMode.bindTo(context).set(true);
		const commandId = 'workbench.action.chat.toggleAgentsMode';
		if (!CommandsRegistry.getCommand(commandId)) {
			disposables.add(registerAction2(ToggleAgentsModeAction));
		}
		const command = CommandsRegistry.getCommand(commandId)!;

		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IContextKeyService, context);
		const calls: string[] = [];
		const agentsMode: { isSupported: boolean; isActive: boolean; setActive: (active: boolean) => Promise<void> } = { isSupported: true, isActive: false, setActive: async active => { calls.push(active ? 'enter' : 'leave'); agentsMode.isActive = active; } };
		instantiation.stub(IAgentsModeService, agentsMode);
		instantiation.stub(IHistoryService, {
			saveRecentlyOpened: () => { throw new Error('save failed'); },
			restoreRecentlyOpened: () => { throw new Error('restore failed'); },
		});
		const logService = new class extends NullLogService {
			override error(error: string | Error): void { calls.push(`logged ${error instanceof Error ? error.message : error}`); }
		};
		instantiation.stub(ILogService, logService);

		// A save that fails still enters the mode
		await command.handler(instantiation);

		// A switch that fails rejects with its own error, not with the error of the restore that follows it
		agentsMode.isActive = false;
		agentsMode.setActive = async () => { calls.push('failed enter'); throw new Error('switch failed'); };
		await assert.rejects(Promise.resolve(command.handler(instantiation)), /switch failed/);

		assert.deepStrictEqual(calls, [
			'logged save failed', 'enter',
			'logged save failed', 'failed enter', 'logged restore failed',
		]);
	});

	test('switching stores the secondary side bar width before the switch, which the mode gives it back once switched', async () => {
		const run = async (auxiliaryBarVisible: boolean, { active = true, maximized = false, width = 292, storage = disposables.add(new InMemoryStorageService()) }: { active?: boolean; maximized?: boolean; width?: number; storage?: IStorageService } = {}) => {
			const sizes: number[] = [];
			const instantiation = disposables.add(new TestInstantiationService());
			instantiation.stub(IStorageService, storage);
			stubViews(instantiation);
			// Any switch, such as entering another workspace, not only the toggle: the mode reports it will change, then
			// moves the side bars and hides the editor area, which squeezes the secondary side bar
			const onWillChange = disposables.add(new Emitter<boolean>());
			const agentsMode = {
				isSupported: true, isActive: active, onWillChange: onWillChange.event,
				setActive: async (enabled: boolean) => { onWillChange.fire(enabled); agentsMode.isActive = enabled; width = maximized ? 573 : 162; maximized = false; },
			};
			instantiation.stub(IAgentsModeService, agentsMode);
			instantiation.stub(IWorkbenchLayoutService, {
				isVisible: (part: Parts) => part === Parts.AUXILIARYBAR_PART && auxiliaryBarVisible,
				isAuxiliaryBarMaximized: () => maximized,
				hasFocus: () => false,
				getContainer: () => mainWindow.document.createElement('div'),
				mainContainerDimension: { width: 1184, height: 800 },
				getSize: () => ({ width, height: 800 }),
				setSize: (_part: Parts, size: { width: number }) => { width = size.width; sizes.push(size.width); },
			});
			instantiation.stub(ILifecycleService, { when: () => new Promise<void>(() => { }) });
			const auxiliaryBar = instantiation.createInstance(AgentsModeAuxiliaryBar);
			await agentsMode.setActive(!active);
			auxiliaryBar.applyWidth();
			auxiliaryBar.dispose();
			return { width, sizes };
		};

		const storage = disposables.add(new InMemoryStorageService());
		assert.deepStrictEqual({
			visible: await run(true),
			hidden: await run(false),
			maximizedFirstEntry: await run(true, { active: false, maximized: true }),
			leave: await run(true, { storage }),
			maximizedEnter: await run(true, { active: false, maximized: true, storage }),
			narrowerEnter: await run(true, { active: false, width: 281, storage }),
			visibleFirstEntry: await run(true, { active: false, width: 281 }),
		}, {
			visible: { width: 292, sizes: [292] },
			hidden: { width: 162, sizes: [] },
			maximizedFirstEntry: { width: 296, sizes: [296] },
			leave: { width: 292, sizes: [292] },
			maximizedEnter: { width: 292, sizes: [292] },
			narrowerEnter: { width: 292, sizes: [292] },
			visibleFirstEntry: { width: 281, sizes: [281] },
		});
	});

	test('title bar button shows the agent icon and label and follows the toggled state', async () => {
		const action: Action = disposables.add(new Action(ToggleAgentsModeAction.ID, undefined, undefined, true, async () => { action.checked = !action.checked; }));
		action.checked = false;
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IKeybindingService, new class extends MockKeybindingService {
			override appendKeybinding(label: string): string { return `${label} (Ctrl+Alt+A)`; }
		});
		const item = disposables.add(instantiation.createInstance(AgentsModeButtonActionViewItem, action, {}));
		const container = document.createElement('div');
		item.render(container);
		const state = () => ({ pressed: container.getAttribute('aria-pressed'), checked: container.classList.contains('checked'), ariaLabel: container.getAttribute('aria-label') });

		const content = Array.from(container.children).map(child => child.classList.contains('codicon-agent') ? `icon:${child.getAttribute('aria-hidden')}` : child.textContent);
		const initial = state();
		container.click();
		await timeout(0);
		const afterClick = state();
		action.checked = false;
		const afterExternalChange = state();

		assert.deepStrictEqual({ content, role: container.getAttribute('role'), initial, afterClick, afterExternalChange }, {
			content: ['icon:true', 'Agents'],
			role: 'button',
			initial: { pressed: null, checked: false, ariaLabel: 'Agents: Turn On Agents Mode (Ctrl+Alt+A)' },
			afterClick: { pressed: null, checked: true, ariaLabel: 'Agents: Turn Off Agents Mode (Ctrl+Alt+A)' },
			afterExternalChange: { pressed: null, checked: false, ariaLabel: 'Agents: Turn On Agents Mode (Ctrl+Alt+A)' },
		});
	});

	test('title bar button toggles once on a double tap', async () => {
		let runs = 0;
		const action = disposables.add(new Action(ToggleAgentsModeAction.ID, undefined, undefined, true, async () => { runs++; }));
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		const item = disposables.add(instantiation.createInstance(AgentsModeButtonActionViewItem, action, {}));
		const container = document.createElement('div');
		item.render(container);

		for (const tapCount of [1, 2]) {
			container.dispatchEvent(Object.assign(new Event(TouchEventType.Tap), { tapCount }));
		}
		await timeout(0);

		assert.strictEqual(runs, 1);
	});

	suite('editor area', () => {

		interface IScenario {
			readonly editors?: number;
			readonly welcome?: boolean;
			/** A Welcome page in an auxiliary editor window */
			readonly auxiliaryWelcome?: boolean;
			readonly chatPartVisible?: boolean;
			readonly panelVisible?: boolean;
			/** Whether the editor area has focus when entering */
			readonly editorFocused?: boolean;
			/** Whether the chat part has focus when leaving: it hides as the mode's settings go, and the focus it had with it */
			readonly chatPartFocusedOnLeave?: boolean;
			/** What happens in the mode before leaving it */
			readonly inMode?: 'openEditor' | 'restart' | 'restartWithWelcome' | 'restartWithoutMode' | 'showChatPart' | 'reopenChatPart';
		}

		async function run(scenario: IScenario) {
			const instantiation = disposables.add(new TestInstantiationService());
			const storage = disposables.add(new InMemoryStorageService());
			const visibleEditorsChange = disposables.add(new Emitter<IVisibleEditorsChangeEvent>());
			const partVisibilityChange = disposables.add(new Emitter<IPartVisibilityChangeEvent>());
			const willChange = disposables.add(new Emitter<boolean>());
			const agentsMode = { isSupported: true, isActive: false, onWillChange: willChange.event };
			const calls: string[] = [];
			let chatPartFocused = false;
			let welcome = !!scenario.welcome;
			let editors = scenario.editors ?? 0;
			let editorVisible = true;
			let chatPartVisible = !!scenario.chatPartVisible;
			let panelVisible = !!scenario.panelVisible;
			// Like the layout, which can't show or hide parts before it laid them out once the window starts
			let laidOut = true;
			instantiation.stub(IStorageService, storage);
			instantiation.stub(IAgentsModeService, agentsMode);
			const editorInputs = (): EditorInput[] => [
				...(welcome ? [gettingStartedInputTypeId] : []),
				...Array.from({ length: editors }, () => 'workbench.editors.files.fileEditorInput'),
			].map(typeId => ({ typeId }) as EditorInput);
			instantiation.stub(IEditorService, {
				onDidVisibleEditorsChange: visibleEditorsChange.event,
				getEditors: () => [
					...editorInputs().map(editor => ({ editor, groupId: 1 })),
					...(scenario.auxiliaryWelcome ? [{ editor: { typeId: gettingStartedInputTypeId } as EditorInput, groupId: 2 }] : []),
				],
				closeEditors: async (toClose: readonly IEditorIdentifier[]) => {
					calls.push(`close ${toClose.map(({ editor }) => editor.typeId).join()}`);
					welcome = welcome && !toClose.some(({ editor }) => editor.typeId === gettingStartedInputTypeId);
				},
			});
			const mainGroup: Partial<IEditorGroup> = { id: 1, get isEmpty() { return editorInputs().length === 0; }, focus: () => { calls.push('focus main group'); } };
			const mainPart: Partial<IEditorPart> = { get groups() { return [mainGroup as IEditorGroup]; }, get activeGroup() { return mainGroup as IEditorGroup; } };
			instantiation.stub(IEditorGroupsService, { mainPart: mainPart as IEditorPart });
			instantiation.stub(IWorkbenchLayoutService, {
				onDidChangePartVisibility: partVisibilityChange.event,
				isAuxiliaryBarMaximized: () => false,
				isVisible: (part: Parts) => part === Parts.EDITOR_PART ? editorVisible : part === Parts.CHAT_PART ? chatPartVisible : part === Parts.AUXILIARYBAR_PART || (part === Parts.PANEL_PART && panelVisible),
				hasFocus: (part: Parts) => part === Parts.EDITOR_PART ? !!scenario.editorFocused && editorVisible : part === Parts.CHAT_PART && chatPartFocused,
				// Like the layout in the mode: focusing the editor part focuses the editor part that has focus, the chat surface's
				focusPart: (part: Parts) => { calls.push(part === Parts.EDITOR_PART && chatPartFocused ? 'focus chat surface group' : `focus ${part}`); },
				setPartHidden: (hidden: boolean, part: Parts) => {
					if (!laidOut) {
						throw new Error('not laid out');
					}
					calls.push(`${hidden ? 'hide' : 'show'} ${part}`);
					editorVisible = !hidden;
					// Like the layout: the editor and panel cannot be hidden at the same time unless a chat part shows
					if (hidden && !panelVisible && !chatPartVisible) {
						panelVisible = true;
					}
				},
				setEditorHiddenByChat: (hidden: boolean) => { calls.push(`hiddenByChat ${hidden}`); editorVisible = !hidden; },
			});
			let restored = new DeferredPromise<void>();
			instantiation.stub(ILifecycleService, { when: () => restored.p });
			const state = () => ({ editorVisible, panelVisible, calls: calls.splice(0) });

			let editorArea = instantiation.createInstance(AgentsModeEditorArea);
			agentsMode.isActive = true;
			await editorArea.enter();
			const afterEnter = state();

			let inMode: { editorVisible: boolean; panelVisible: boolean; calls: string[] } | undefined;
			if (scenario.inMode === 'openEditor') {
				editors++;
				visibleEditorsChange.fire({ isExplicit: true });
				inMode = state();
			} else if (scenario.inMode === 'showChatPart') {
				chatPartVisible = true;
				partVisibilityChange.fire({ partId: Parts.CHAT_PART, visible: true });
				inMode = state();
			} else if (scenario.inMode === 'reopenChatPart') {
				// Like the layout: closing the chat part shows the editor area it had hidden
				chatPartVisible = false;
				editorVisible = true;
				partVisibilityChange.fire({ partId: Parts.CHAT_PART, visible: false });
				chatPartVisible = true;
				partVisibilityChange.fire({ partId: Parts.CHAT_PART, visible: true });
				inMode = state();
			} else if (scenario.inMode === 'restart') {
				editorArea.dispose();
				editorArea = instantiation.createInstance(AgentsModeEditorArea);
			} else if (scenario.inMode === 'restartWithWelcome') {
				// The Welcome page opens in the mode, which shows the editor area, and the window restores in the mode with it: it
				// closes once the window restored, and the editor area hides again
				welcome = true;
				visibleEditorsChange.fire({ isExplicit: true });
				editorArea.dispose();
				restored = new DeferredPromise<void>();
				editorArea = instantiation.createInstance(AgentsModeEditorArea);
				calls.push(`restored after ${calls.length} calls`);
				restored.complete();
				await restored.p;
				await timeout(0);
				inMode = state();
			} else if (scenario.inMode === 'restartWithoutMode') {
				// The window restarts with the mode turned off, so it is no longer in the mode, without having left it: this is
				// created before the layout laid its parts out, and leaves once the window restored
				editorArea.dispose();
				agentsMode.isSupported = false;
				agentsMode.isActive = false;
				laidOut = false;
				restored = new DeferredPromise<void>();
				editorArea = instantiation.createInstance(AgentsModeEditorArea);
				calls.push(`restored after ${calls.length} calls`);
				laidOut = true;
				restored.complete();
				await restored.p;
				await timeout(0);
				inMode = state();
			}

			chatPartFocused = !!scenario.chatPartFocusedOnLeave;
			willChange.fire(false);
			agentsMode.isActive = false;
			// Like the window: the chat surface still has focus as the editor area leaves the mode, it only hides afterwards
			editorArea.leave();
			chatPartFocused = false;
			editorArea.dispose();
			return { afterEnter, ...(inMode ? { inMode } : {}), afterLeave: state() };
		}

		test('hides an empty editor area on entering only when another part takes its place, shows it on leaving, and leaves editors and the panel alone', async () => {
			const hiddenByChat = { editorVisible: false, panelVisible: false, calls: ['hiddenByChat true'] };
			const shownOnLeave = { editorVisible: true, panelVisible: false, calls: [`show ${Parts.EDITOR_PART}`] };
			const untouched = { editorVisible: true, panelVisible: false, calls: [] };
			assert.deepStrictEqual({
				emptyWithChatPart: await run({ chatPartVisible: true }),
				onlyWelcomeWithChatPart: await run({ welcome: true, chatPartVisible: true }),
				welcomeInAuxiliaryWindowWithChatPart: await run({ auxiliaryWelcome: true, chatPartVisible: true }),
				welcomeAndEditorWithChatPart: await run({ welcome: true, editors: 1, chatPartVisible: true }),
				emptyWithPanel: await run({ panelVisible: true }),
				focusedEmptyWithPanel: await run({ panelVisible: true, editorFocused: true }),
				emptyNothingElseVisible: await run({}),
				emptyChatPartShownInMode: await run({ inMode: 'showChatPart' }),
				emptyRestartedInMode: await run({ chatPartVisible: true, inMode: 'restart' }),
				welcomeRestoredInMode: await run({ chatPartVisible: true, inMode: 'restartWithWelcome' }),
				emptyRestartedWithoutMode: await run({ chatPartVisible: true, inMode: 'restartWithoutMode' }),
				emptyChatPartReopenedInMode: await run({ chatPartVisible: true, inMode: 'reopenChatPart' }),
				withEditors: await run({ editors: 1, chatPartVisible: true }),
				editorOpenedInMode: await run({ chatPartVisible: true, inMode: 'openEditor' }),
				chatPartFocusedOnLeave: await run({ chatPartVisible: true, panelVisible: true, chatPartFocusedOnLeave: true }),
				chatPartFocusedOnLeaveWithEditors: await run({ editors: 1, chatPartVisible: true, chatPartFocusedOnLeave: true }),
			}, {
				emptyWithChatPart: { afterEnter: hiddenByChat, afterLeave: shownOnLeave },
				// The Welcome page closes before the editor area is looked at
				onlyWelcomeWithChatPart: { afterEnter: { ...hiddenByChat, calls: [`close ${gettingStartedInputTypeId}`, 'hiddenByChat true'] }, afterLeave: shownOnLeave },
				// The Welcome page of an auxiliary editor window stays: only the main editor area is the mode's
				welcomeInAuxiliaryWindowWithChatPart: { afterEnter: hiddenByChat, afterLeave: shownOnLeave },
				welcomeAndEditorWithChatPart: { afterEnter: { ...untouched, calls: [`close ${gettingStartedInputTypeId}`] }, afterLeave: untouched },
				emptyWithPanel: { afterEnter: { editorVisible: false, panelVisible: true, calls: [`hide ${Parts.EDITOR_PART}`] }, afterLeave: { ...shownOnLeave, panelVisible: true } },
				// The focus the hidden editor area had goes to the Chat view in the secondary side bar
				focusedEmptyWithPanel: { afterEnter: { editorVisible: false, panelVisible: true, calls: [`hide ${Parts.EDITOR_PART}`, `focus ${Parts.AUXILIARYBAR_PART}`] }, afterLeave: { ...shownOnLeave, panelVisible: true } },
				emptyNothingElseVisible: { afterEnter: untouched, afterLeave: untouched },
				// Hidden as the chat part shows, so the layout doesn't squeeze the side bars to keep room for the editor area
				emptyChatPartShownInMode: { afterEnter: untouched, inMode: hiddenByChat, afterLeave: shownOnLeave },
				emptyRestartedInMode: { afterEnter: hiddenByChat, afterLeave: shownOnLeave },
				welcomeRestoredInMode: { afterEnter: hiddenByChat, inMode: { editorVisible: false, panelVisible: false, calls: [`show ${Parts.EDITOR_PART}`, 'restored after 1 calls', `close ${gettingStartedInputTypeId}`, 'hiddenByChat true'] }, afterLeave: shownOnLeave },
				emptyRestartedWithoutMode: { afterEnter: hiddenByChat, inMode: { ...shownOnLeave, calls: ['restored after 0 calls', `show ${Parts.EDITOR_PART}`] }, afterLeave: untouched },
				emptyChatPartReopenedInMode: { afterEnter: hiddenByChat, inMode: hiddenByChat, afterLeave: shownOnLeave },
				withEditors: { afterEnter: untouched, afterLeave: untouched },
				editorOpenedInMode: { afterEnter: hiddenByChat, inMode: { editorVisible: true, panelVisible: false, calls: [`show ${Parts.EDITOR_PART}`] }, afterLeave: untouched },
				// The focus the chat part had goes to the editor area that shows again, as the window entered with it
				chatPartFocusedOnLeave: { afterEnter: { ...hiddenByChat, panelVisible: true }, afterLeave: { editorVisible: true, panelVisible: true, calls: [`show ${Parts.EDITOR_PART}`, 'focus main group'] } },
				chatPartFocusedOnLeaveWithEditors: { afterEnter: untouched, afterLeave: { ...untouched, calls: ['focus main group'] } },
			});
		});
	});

	suite('auxiliary bar', () => {

		interface IScenario {
			readonly visibleBefore?: boolean;
			/** What happens in the mode before leaving it */
			readonly inMode?: 'restart' | 'restartWithoutMode';
			/** Where the Chat view is: in the secondary side bar unless set */
			readonly chatViewLocation?: ViewContainerLocation;
			/**
			 * Whether the Chat view had focus when entering: its chat moves to the chat part, which shows as it enters or
			 * later, and the focus is lost with it, or stays on its input that no longer renders, unless something else took
			 * it meanwhile
			 */
			readonly chatViewFocused?: 'chatPartShown' | 'chatPartShowsLater' | 'inputNoLongerRendered' | 'focusTakenElsewhere';
			/**
			 * Where the focus is, outside the Chat view, when entering, with the chat part shown: in none of the parts, nowhere
			 * or on an overlay that goes with the switch, which can still render as the chat part shows, or in another part
			 */
			readonly focusedOutsideChatView?: 'nowhere' | 'overlay' | 'overlayFlowingToPart' | 'overlayStillShown' | 'editor';
		}

		async function run(scenario: IScenario) {
			const instantiation = disposables.add(new TestInstantiationService());
			const storage = disposables.add(new InMemoryStorageService());
			const willChange = disposables.add(new Emitter<boolean>());
			const partVisibilityChange = disposables.add(new Emitter<IPartVisibilityChangeEvent>());
			const agentsMode = { isSupported: true, isActive: false, onWillChange: willChange.event };
			let visible = !!scenario.visibleBefore;
			let chatViewFocused = !!scenario.chatViewFocused;
			let chatPartVisible = scenario.chatViewFocused === 'chatPartShown' || scenario.chatViewFocused === 'inputNoLongerRendered' || !!scenario.focusedOutsideChatView;
			const calls: string[] = [];
			// Like the layout, which can't show or hide parts before it laid them out once the window starts
			let laidOut = true;
			let restored = new DeferredPromise<void>();
			instantiation.stub(ILifecycleService, { when: () => restored.p });
			instantiation.stub(IStorageService, storage);
			instantiation.stub(IAgentsModeService, agentsMode);
			stubViews(instantiation, scenario.chatViewLocation ?? ViewContainerLocation.AuxiliaryBar, id => {
				calls.push(`open ${id}`);
				visible = true;
			});
			// The containers of the parts of an editor window: asking for one of the parts of the Agents window throws, like the
			// layout. The layout's focus of a part follows an element that flows to it, such as an overlay pointing at it
			const partContainers = new Map<Parts, HTMLElement>();
			const getContainer = (_window: Window, part?: Parts): HTMLElement => {
				if (part === undefined) {
					return mainWindow.document.body;
				}
				if (part === Parts.SESSIONS_PART || part === Parts.CUSTOM_VIEW_GRID_PART) {
					throw new Error(`Unknown part ${part}`);
				}
				let container = partContainers.get(part);
				if (!container) {
					container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
					disposables.add(toDisposable(() => container?.remove()));
					partContainers.set(part, container);
				}
				return container;
			};
			instantiation.stub(IWorkbenchLayoutService, {
				onDidChangePartVisibility: partVisibilityChange.event,
				isAuxiliaryBarMaximized: () => false,
				getSize: () => ({ width: 300, height: 800 }),
				isVisible: (part: Parts) => part === Parts.AUXILIARYBAR_PART ? visible : part === Parts.CHAT_PART && chatPartVisible,
				getContainer,
				hasFocus: (part: Parts) => {
					if (part === Parts.AUXILIARYBAR_PART) {
						return chatViewFocused;
					}
					const activeElement = getActiveElement();
					return !!activeElement && isAncestorUsingFlowTo(activeElement, getContainer(mainWindow, part));
				},
				focusPart: (part: Parts) => { calls.push(`focus ${part}`); },
				setPartHidden: (hidden: boolean, part: Parts) => {
					if (!laidOut) {
						throw new Error('not laid out');
					}
					calls.push(`${hidden ? 'hide' : 'show'} ${part}`);
					visible = !hidden;
				},
			});
			const state = () => ({ visible, calls: calls.splice(0) });
			// What has focus once the Chat view's chat moved: nothing, unless something else took it
			const elsewhere = mainWindow.document.body.appendChild(mainWindow.document.createElement('input'));
			disposables.add(toDisposable(() => elsewhere.remove()));
			(mainWindow.document.activeElement as HTMLElement | null)?.blur();

			const overlay = mainWindow.document.body.appendChild(mainWindow.document.createElement('button'));
			disposables.add(toDisposable(() => overlay.remove()));
			const onOverlay = scenario.focusedOutsideChatView === 'overlay' || scenario.focusedOutsideChatView === 'overlayFlowingToPart' || scenario.focusedOutsideChatView === 'overlayStillShown';
			if (onOverlay) {
				if (scenario.focusedOutsideChatView !== 'overlay') {
					const target = getContainer(mainWindow, Parts.STATUSBAR_PART).appendChild(mainWindow.document.createElement('div'));
					target.id = 'agentsModeTestStatusBarEntry';
					setParentFlowTo(overlay, target);
				}
				overlay.focus();
			} else if (scenario.focusedOutsideChatView === 'editor') {
				getContainer(mainWindow, Parts.EDITOR_PART).appendChild(mainWindow.document.createElement('input')).focus();
			}

			let auxiliaryBar = instantiation.createInstance(AgentsModeAuxiliaryBar);
			willChange.fire(true);
			if (scenario.focusedOutsideChatView !== 'overlayStillShown') {
				overlay.remove();
			}
			agentsMode.isActive = true;
			chatViewFocused = false;
			if (scenario.chatViewFocused === 'focusTakenElsewhere') {
				elsewhere.focus();
			}
			const chatViewInput = mainWindow.document.body.appendChild(mainWindow.document.createElement('input'));
			disposables.add(toDisposable(() => chatViewInput.remove()));
			if (scenario.chatViewFocused === 'inputNoLongerRendered') {
				chatViewInput.focus();
				chatViewInput.style.display = 'none';
			}
			await auxiliaryBar.enter();
			overlay.remove();
			if (scenario.chatViewFocused === 'chatPartShowsLater' || scenario.chatViewFocused === 'focusTakenElsewhere') {
				chatPartVisible = true;
				partVisibilityChange.fire({ partId: Parts.CHAT_PART, visible: true });
			}
			const afterEnter = state();

			let inMode: { visible: boolean; calls: string[] } | undefined;
			if (scenario.inMode === 'restart') {
				auxiliaryBar.dispose();
				auxiliaryBar = instantiation.createInstance(AgentsModeAuxiliaryBar);
			} else if (scenario.inMode === 'restartWithoutMode') {
				// The window restarts with the mode turned off, so it is no longer in the mode, without having left it: this is
				// created before the layout laid its parts out, and leaves once the window restored
				auxiliaryBar.dispose();
				agentsMode.isSupported = false;
				agentsMode.isActive = false;
				laidOut = false;
				restored = new DeferredPromise<void>();
				auxiliaryBar = instantiation.createInstance(AgentsModeAuxiliaryBar);
				calls.push(`restored after ${calls.length} calls`);
				laidOut = true;
				restored.complete();
				await restored.p;
				await timeout(0);
				inMode = state();
			}

			agentsMode.isActive = false;
			auxiliaryBar.leave();
			const afterLeave = state();
			auxiliaryBar.dispose();
			return { afterEnter, ...(inMode ? { inMode } : {}), afterLeave };
		}

		test('shows the Chat view in the secondary side bar on entering, showing a hidden one, and hides it again on leaving', async () => {
			const shownOnEnter = { visible: true, calls: [`open ${ChatViewId}`] };
			const hiddenOnLeave = { visible: false, calls: [`hide ${Parts.AUXILIARYBAR_PART}`] };
			assert.deepStrictEqual({
				hiddenBefore: await run({}),
				chatViewInPanel: await run({ chatViewLocation: ViewContainerLocation.Panel }),
				hiddenBeforeRestartedInMode: await run({ inMode: 'restart' }),
				hiddenBeforeRestartedWithoutMode: await run({ inMode: 'restartWithoutMode' }),
				visibleBefore: await run({ visibleBefore: true }),
				chatViewFocusedChatPartShown: await run({ visibleBefore: true, chatViewFocused: 'chatPartShown' }),
				chatViewFocusedChatPartShowsLater: await run({ visibleBefore: true, chatViewFocused: 'chatPartShowsLater' }),
				chatViewFocusedInputNoLongerRendered: await run({ visibleBefore: true, chatViewFocused: 'inputNoLongerRendered' }),
				chatViewFocusedFocusTakenElsewhere: await run({ visibleBefore: true, chatViewFocused: 'focusTakenElsewhere' }),
				focusedNowhere: await run({ visibleBefore: true, focusedOutsideChatView: 'nowhere' }),
				focusedOnOverlay: await run({ visibleBefore: true, focusedOutsideChatView: 'overlay' }),
				focusedOnOverlayFlowingToPart: await run({ visibleBefore: true, focusedOutsideChatView: 'overlayFlowingToPart' }),
				focusedOnOverlayStillShown: await run({ visibleBefore: true, focusedOutsideChatView: 'overlayStillShown' }),
				focusedInEditorLeftToLayout: await run({ visibleBefore: true, focusedOutsideChatView: 'editor' }),
			}, {
				hiddenBefore: { afterEnter: shownOnEnter, afterLeave: hiddenOnLeave },
				// The user moved the Chat view out of the secondary side bar, which is left alone, though its default container is there
				chatViewInPanel: { afterEnter: { visible: false, calls: [] }, afterLeave: { visible: false, calls: [] } },
				hiddenBeforeRestartedInMode: { afterEnter: shownOnEnter, afterLeave: hiddenOnLeave },
				hiddenBeforeRestartedWithoutMode: { afterEnter: shownOnEnter, inMode: { ...hiddenOnLeave, calls: ['restored after 0 calls', `hide ${Parts.AUXILIARYBAR_PART}`] }, afterLeave: { visible: false, calls: [] } },
				// The Chat view comes to the front, and the secondary side bar stays as the user had it
				visibleBefore: { afterEnter: shownOnEnter, afterLeave: { visible: true, calls: [] } },
				// The focus the Chat view had follows its chat to the chat part, once it shows, but doesn't take it back
				chatViewFocusedChatPartShown: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				chatViewFocusedChatPartShowsLater: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				chatViewFocusedInputNoLongerRendered: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				chatViewFocusedFocusTakenElsewhere: { afterEnter: shownOnEnter, afterLeave: { visible: true, calls: [] } },
				// A focus in none of the parts, which the switch leaves nowhere, goes to the chat part too. One in the editor group goes
				// to the chat part through the layout, as the chat part takes the editor area, so this does not focus it again
				focusedNowhere: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				focusedOnOverlay: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				// Also where the overlay flows to a part, such as a callout pointing at a status bar entry: it goes with the switch
				focusedOnOverlayFlowingToPart: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				// And where the switch still renders the overlay, with its focus, as the chat part shows: it goes right after
				focusedOnOverlayStillShown: { afterEnter: { visible: true, calls: [`open ${ChatViewId}`, `focus ${Parts.CHAT_PART}`] }, afterLeave: { visible: true, calls: [] } },
				focusedInEditorLeftToLayout: { afterEnter: shownOnEnter, afterLeave: { visible: true, calls: [] } },
			});
		});

		test('leaving while the Chat view opens on entering keeps the secondary side bar hidden', async () => {
			const instantiation = disposables.add(new TestInstantiationService());
			const storage = disposables.add(new InMemoryStorageService());
			const agentsMode = { isSupported: true, isActive: false, onWillChange: disposables.add(new Emitter<boolean>()).event };
			let visible = false;
			const calls: string[] = [];
			const opened = new DeferredPromise<void>();
			instantiation.stub(IStorageService, storage);
			instantiation.stub(IAgentsModeService, agentsMode);
			// Opening waits, as for a Chat view not registered yet, and then shows the secondary side bar
			stubViews(instantiation, ViewContainerLocation.AuxiliaryBar, async () => {
				await opened.p;
				visible = true;
			});
			instantiation.stub(IWorkbenchLayoutService, {
				isVisible: (part: Parts) => part === Parts.AUXILIARYBAR_PART && visible,
				setPartHidden: (hidden: boolean, part: Parts) => {
					calls.push(`${hidden ? 'hide' : 'show'} ${part}`);
					visible = !hidden;
				},
			});
			instantiation.stub(ILifecycleService, { when: () => new Promise<void>(() => { }) });
			const auxiliaryBar = disposables.add(instantiation.createInstance(AgentsModeAuxiliaryBar));
			const switching = disposables.add(new CancellationTokenSource());

			agentsMode.isActive = true;
			const entering = auxiliaryBar.enter(switching.token);
			agentsMode.isActive = false;
			switching.cancel();
			auxiliaryBar.leave();
			opened.complete();
			await entering;

			assert.deepStrictEqual({ visible, calls, shownOnEnter: storage.getBoolean(AgentsModeAuxiliaryBar.SHOWN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE) }, {
				visible: false,
				calls: [`hide ${Parts.AUXILIARYBAR_PART}`],
				shownOnEnter: undefined,
			});
		});

		test('entering again while the Chat view still opens on the first entering keeps the secondary side bar shown', async () => {
			const instantiation = disposables.add(new TestInstantiationService());
			const storage = disposables.add(new InMemoryStorageService());
			const agentsMode = { isSupported: true, isActive: false, onWillChange: disposables.add(new Emitter<boolean>()).event };
			let visible = false;
			const calls: string[] = [];
			const opened = new DeferredPromise<void>();
			instantiation.stub(IStorageService, storage);
			instantiation.stub(IAgentsModeService, agentsMode);
			stubViews(instantiation, ViewContainerLocation.AuxiliaryBar, async () => {
				await opened.p;
				visible = true;
			});
			instantiation.stub(IWorkbenchLayoutService, {
				isVisible: (part: Parts) => part === Parts.AUXILIARYBAR_PART && visible,
				setPartHidden: (hidden: boolean, part: Parts) => {
					calls.push(`${hidden ? 'hide' : 'show'} ${part}`);
					visible = !hidden;
				},
			});
			instantiation.stub(ILifecycleService, { when: () => new Promise<void>(() => { }) });
			const auxiliaryBar = disposables.add(instantiation.createInstance(AgentsModeAuxiliaryBar));
			const first = disposables.add(new CancellationTokenSource());
			const second = disposables.add(new CancellationTokenSource());

			agentsMode.isActive = true;
			const enteringFirst = auxiliaryBar.enter(first.token);
			agentsMode.isActive = false;
			first.cancel();
			auxiliaryBar.leave();
			agentsMode.isActive = true;
			const enteringSecond = auxiliaryBar.enter(second.token);
			opened.complete();
			await Promise.all([enteringFirst, enteringSecond]);

			assert.deepStrictEqual({ visible, calls, shownOnEnter: storage.getBoolean(AgentsModeAuxiliaryBar.SHOWN_ON_ENTER_STORAGE_KEY, StorageScope.WORKSPACE) }, {
				visible: true,
				calls: [],
				shownOnEnter: true,
			});
		});
	});
});
