/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Separator } from '../../../../../base/common/actions.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { constObservable, derived, observableValue, waitForState } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, isISubmenuItem, MenuId, MenuRegistry, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { NullCommandService } from '../../../../../platform/commands/test/common/nullCommandService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpression, ContextKeyValue, IContext } from '../../../../../platform/contextkey/common/contextkey.js';
import { ICustomizationMarketplaceService } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceConfiguration, CustomizationMarketplaceSources } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { ActiveEditorContext, IsAuxiliaryWindowContext, LayoutModeContext, MainEditorAreaVisibleContext } from '../../../../../workbench/common/contextkeys.js';
import { CanvasInput, ICanvasContextService, ICanvasService } from '../../../../../workbench/contrib/canvases/common/canvas.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection } from '../../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus, SessionCanvasMenuGroup } from '../../../../browser/agentsWindowMenus.js';
import { SessionActiveChatCanvasReferenceKeysContext, SessionActiveChatResourceContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { ActiveSessionCanvasReferenceContext } from '../../../../common/agentsWindowContextKeys.js';
import { IChat, ISessionCanvas, ISessionCanvasDefinition, ISessionCapabilities } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionHost, ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { NEW_SESSION_ACTION_ID } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { getSessionCanvasDefinitionInstanceId, WindowCanvasesAvailableContext } from '../../common/sessionCanvas.js';
import { CREATE_SESSION_CANVAS_COMMAND_ID, DISCOVER_SESSION_CANVASES_COMMAND_ID, OPEN_SESSION_CANVAS_COMMAND_ID, registerSessionCanvasActions, REOPEN_SESSION_CANVAS_COMMAND_ID } from '../../electron-browser/sessionCanvasActions.js';
import { SessionCanvasRegistryService } from '../../electron-browser/sessionCanvasService.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { getCanvasReferenceKey, ICanvasReference } from '../../../../../workbench/common/canvasReference.js';
import { TestProgressService } from '../../../../../workbench/test/browser/workbenchTestServices.js';

suite('SessionCanvasRegistryService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(definitions: readonly ISessionCanvasDefinition[]) {
		const sessionResource = URI.parse('agent-host-session:/session');
		const chatResource = URI.parse('agent-host-chat:/session/main');
		const canvases = observableValue<readonly ISessionCanvas[] | undefined>('canvases', []);
		const canvasDefinitionsChanged = store.add(new Emitter<void>());
		const chat = upcastPartial<IChat>({ resource: chatResource, canvases, onDidChangeCanvasDefinitions: canvasDefinitionsChanged.event });
		const activeChat = observableValue<IChat>('activeChat', chat);
		const capabilities = observableValue<ISessionCapabilities>('capabilities', { supportsCanvases: true, supportsMultipleChats: true });
		const session = upcastPartial<ITestSessionWithChat>({
			providerId: 'local-agent-host',
			resource: sessionResource,
			activeChat,
			chats: observableValue<readonly IChat[]>('chats', [chat]),
			capabilities,
		});
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', session);
		const listedChats: URI[] = [];
		const didListCanvases = store.add(new Emitter<URI>());
		const opened: Array<{ chat: URI; canvas: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>; instanceId: string }> = [];
		let currentDefinitions: readonly ISessionCanvasDefinition[] | undefined = definitions;
		let listingGate: DeferredPromise<void> | undefined;
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			onDidChangeSessions: Event.None,
			onDidDeleteChat: Event.None,
			listCanvases: async (_session, targetChat) => {
				listedChats.push(targetChat.resource);
				didListCanvases.fire(targetChat.resource);
				if (listingGate) {
					await listingGate.p;
				}
				return currentDefinitions;
			},
			openCanvas: async (_session, targetChat, canvas, instanceId) => {
				opened.push({ chat: targetChat.resource, canvas, instanceId });
			},
		});
		const enabled = observableValue('enabled', true);
		const revealed: ICanvasReference[] = [];
		const canvasService = upcastPartial<ICanvasService>({
			enabled,
			reopenableCanvases: observableValue('reopenableCanvases', []),
			isOwnerPresentable: (_reference, reader) => enabled.read(reader),
			revealCanvas: async reference => { revealed.push(reference); },
			reopenCanvas: async () => { },
		});
		const contextService = upcastPartial<ICanvasContextService>({
			contexts: derived(reader => {
				const currentSession = activeSession.read(reader);
				const currentChat = currentSession?.activeChat.read(reader);
				return currentSession && currentChat ? [{
					owner: { providerId: currentSession.providerId, session: currentSession.resource, chat: currentChat.resource },
					canvases: currentChat.canvases ?? constObservable([]),
				}] : [];
			}),
		});
		const registryService = store.add(new SessionCanvasRegistryService(
			focusedSessionHostServiceOf(activeSession),
			sessionsManagementService,
			canvasService,
			new TestNotificationService(),
			new TestProgressService(),
			new NullLogService(),
		));
		return {
			activeChat,
			activeSession,
			capabilities,
			canvasDefinitionsChanged,
			canvases,
			enabled,
			canvasService,
			contextService,
			revealed,
			listedChats,
			onDidListCanvases: didListCanvases.event,
			opened,
			registryService,
			setDefinitions: (value: readonly ISessionCanvasDefinition[] | undefined) => currentDefinitions = value,
			holdListing: () => {
				listingGate = new DeferredPromise<void>();
			},
			releaseListing: (value: readonly ISessionCanvasDefinition[]) => {
				currentDefinitions = value;
				const gate = listingGate;
				listingGate = undefined;
				gate?.complete();
			},
		};
	}

	/** A context of the Session Activity Bar: by default, that of the main window beside its main chat. */
	function createActivityBarContext(keys: Record<string, ContextKeyValue> = {}) {
		const values = new Map<string, ContextKeyValue>(Object.entries({
			[IsAuxiliaryWindowContext.key]: false,
			[LayoutModeContext.key]: undefined,
			[WindowCanvasesAvailableContext.key]: false,
			[SessionActiveChatResourceContext.key]: 'agent-host-chat:/session/main',
			...keys,
		}));
		return store.add(new class extends MockContextKeyService {
			override contextMatchesRules(rules: ContextKeyExpression | undefined): boolean {
				return rules?.evaluate({
					getValue: <T extends ContextKeyValue>(key: string) => (values.has(key) ? values.get(key) : true) as T,
				} satisfies IContext) ?? true;
			}
		});
	}

	/** The Canvas entry of the Session Activity Bar in a context: its command's title, or its submenu's titles. */
	function readActivityBarCanvas(keys: Record<string, ContextKeyValue> = {}) {
		const menuService = store.add(new MenuService(NullCommandService, new MockKeybindingService(), store.add(new InMemoryStorageService())));
		return menuService.getMenuActions(Menus.SessionActivityBar, createActivityBarContext(keys)).flatMap(([, actions]) => actions)
			.filter(action => action instanceof SubmenuItemAction ? action.item.submenu === AgentsWindowMenus.SessionActivityBarCanvas : action.id === AgentsWindowMenus.SessionActivityBarCanvas.id)
			.map(action => action instanceof SubmenuItemAction ? { submenu: action.actions.filter(child => !(child instanceof Separator)).map(child => child.label) } : { command: action.label });
	}

	test('activity bar offers the available canvas types while the chat has no canvas', async () => {
		const harness = createHarness([{
			canvasId: 'plan', extensionId: 'user:plan', extensionSource: 'user',
			displayName: 'Plan', description: 'A plan canvas.', requiresInput: false,
		}]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));

		const withoutCanvas = readActivityBarCanvas();
		const available = MenuRegistry.getMenuItems(AgentsWindowMenus.SessionActivityBarCanvas).filter(isIMenuItem).find(item => item.group === SessionCanvasMenuGroup.Available);
		await CommandsRegistry.getCommand(available!.command.id)?.handler(upcastPartial<ServicesAccessor>({}));
		harness.canvases.set([{
			resource: URI.parse('agent-host-canvas:/session/plan'), instanceId: 'plan',
			title: 'Plan', source: URI.parse('https://example.com/plan'),
		}], undefined);
		const withCanvas = readActivityBarCanvas();
		harness.canvases.set([], undefined);
		const afterCanvasRemoved = readActivityBarCanvas();
		registration.dispose();

		const availableAndDiscover = [{ submenu: ['Plan', 'Create a Canvas...', 'Browse Canvases'] }];
		assert.deepStrictEqual({
			withoutCanvas,
			opened: harness.opened.map(entry => entry.canvas.canvasId),
			withCanvas,
			afterCanvasRemoved,
			afterDispose: readActivityBarCanvas(),
		}, {
			withoutCanvas: availableAndDiscover,
			opened: ['plan'],
			withCanvas: [{ command: 'Plan' }],
			afterCanvasRemoved: availableAndDiscover,
			afterDispose: [],
		});
	});

	test('activity bar shows no canvas entry when the chat does not support canvases', () => {
		const harness = createHarness([]);
		harness.capabilities.set({ supportsCanvases: false, supportsMultipleChats: true }, undefined);
		const before = MenuRegistry.getMenuItems(Menus.SessionActivityBar);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const entries = MenuRegistry.getMenuItems(Menus.SessionActivityBar).filter(item => !before.includes(item));
		registration.dispose();
		assert.deepStrictEqual(entries, []);
	});

	test('activity bar shows the canvases of the chat it is beside, and the available canvas types only beside the focused chat, across a focus switch', async () => {
		const harness = createHarness([{
			canvasId: 'plan', extensionId: 'user:plan', extensionSource: 'user',
			displayName: 'Plan', description: 'A plan canvas.', requiresInput: false,
		}]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const windowChat = URI.parse('agent-host-chat:/other/window');
		const emptyWindowChat = URI.parse('agent-host-chat:/session/empty');
		const canvas = (name: string, chat: string): ISessionCanvas => ({
			resource: URI.parse(`agent-host-canvas:/${chat}/${name}`), instanceId: name, title: name, source: URI.parse(`https://example.com/${name}`),
		});
		const contextService = upcastPartial<ICanvasContextService>({
			contexts: derived(reader => [...harness.contextService.contexts.read(reader), {
				owner: { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/other'), chat: windowChat },
				canvases: constObservable([canvas('Notes', 'window'), canvas('Board', 'window')]),
			}]),
		});
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, contextService));
		const chatWindow = { [IsAuxiliaryWindowContext.key]: true, [LayoutModeContext.key]: 'chatOnly' };
		const snapshot = () => ({
			mainWindow: readActivityBarCanvas(),
			chatWindow: readActivityBarCanvas({ ...chatWindow, [SessionActiveChatResourceContext.key]: windowChat.toString() }),
			emptyChatWindow: readActivityBarCanvas({ ...chatWindow, [SessionActiveChatResourceContext.key]: emptyWindowChat.toString() }),
			floatingEditorWindow: readActivityBarCanvas({ [IsAuxiliaryWindowContext.key]: true, [SessionActiveChatResourceContext.key]: windowChat.toString() }),
		});
		const mainWindowFocused = snapshot();
		harness.canvases.set([canvas('Plan', 'main')], undefined);
		const mainWindowWithCanvas = snapshot();
		harness.activeChat.set(upcastPartial<IChat>({ resource: emptyWindowChat, canvases: observableValue<readonly ISessionCanvas[] | undefined>('emptyCanvases', []) }), undefined);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const emptyChatWindowFocused = snapshot();
		const available = MenuRegistry.getMenuItems(AgentsWindowMenus.SessionActivityBarCanvas).filter(isIMenuItem).find(item => item.group === SessionCanvasMenuGroup.Available);
		await CommandsRegistry.getCommand(available!.command.id)?.handler(upcastPartial<ServicesAccessor>({}));

		const availableAndDiscover = [{ submenu: ['Plan', 'Create a Canvas...', 'Browse Canvases'] }];
		assert.deepStrictEqual({
			mainWindowFocused,
			mainWindowWithCanvas,
			emptyChatWindowFocused,
			openedIn: harness.opened.map(entry => entry.chat.toString()),
		}, {
			mainWindowFocused: { mainWindow: availableAndDiscover, chatWindow: [{ submenu: ['Notes', 'Board'] }], emptyChatWindow: [], floatingEditorWindow: [] },
			mainWindowWithCanvas: { mainWindow: [{ command: 'Plan' }], chatWindow: [{ submenu: ['Notes', 'Board'] }], emptyChatWindow: [], floatingEditorWindow: [] },
			emptyChatWindowFocused: { mainWindow: [], chatWindow: [{ submenu: ['Notes', 'Board'] }], emptyChatWindow: availableAndDiscover, floatingEditorWindow: [] },
			openedIn: [emptyWindowChat.toString()],
		});
	});

	test('activity bar opens the single canvas of the chat in the window it runs from', async () => {
		const harness = createHarness([]);
		const mainCanvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/plan'), instanceId: 'plan', title: 'Plan', source: URI.parse('https://example.com/plan'),
		};
		const windowCanvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/other/notes'), instanceId: 'notes', title: 'Notes', source: URI.parse('https://example.com/notes'),
		};
		const windowChat = URI.parse('agent-host-chat:/other/window');
		harness.canvases.set([mainCanvas], undefined);
		const contextService = upcastPartial<ICanvasContextService>({
			contexts: derived(reader => [...harness.contextService.contexts.read(reader), {
				owner: { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/other'), chat: windowChat },
				canvases: constObservable([windowCanvas]),
			}]),
		});
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, contextService));
		const chatWindowId = 7;
		const accessor = upcastPartial<ServicesAccessor>({
			get: <T>() => upcastPartial<ISessionHostService>({
				getHostOfWindow: windowId => windowId === chatWindowId ? upcastPartial<ISessionHost>({ chat: constObservable(upcastPartial<IChat>({ resource: windowChat })) }) : undefined,
			}) as T,
		});
		const command = CommandsRegistry.getCommand(AgentsWindowMenus.SessionActivityBarCanvas.id)!;
		await command.handler(accessor, { windowId: chatWindowId });
		await command.handler(accessor);

		assert.deepStrictEqual(harness.revealed.map(reference => reference.canvas.toString()), [windowCanvas.resource.toString(), mainCanvas.resource.toString()]);
	});

	test('activity bar opens its single live canvas directly without a submenu', async () => {
		const harness = createHarness([]);
		const canvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/triage'), instanceId: 'triage',
			title: 'Daily Triage', source: URI.parse('https://example.com/triage'),
		};
		harness.canvases.set([canvas], undefined);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const entries = readActivityBarCanvas();
		await CommandsRegistry.getCommand(AgentsWindowMenus.SessionActivityBarCanvas.id)?.handler(upcastPartial<ServicesAccessor>({}));
		registration.dispose();
		assert.deepStrictEqual({
			entries,
			revealed: harness.revealed.map(reference => ({
				session: reference.session.toString(), chat: reference.chat.toString(), canvas: reference.canvas.toString(),
			})),
		}, {
			entries: [{ command: 'Daily Triage' }],
			revealed: [{ session: 'agent-host-session:/session', chat: 'agent-host-chat:/session/main', canvas: canvas.resource.toString() }],
		});
	});

	test('activity bar toggles its single command and multiple-canvas submenu with the active Canvas editor', () => {
		const harness = createHarness([]);
		const first: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/first'), instanceId: 'first',
			title: 'First', source: URI.parse('https://example.com/first'),
		};
		const second: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/second'), instanceId: 'second',
			title: 'Second', source: URI.parse('https://example.com/second'),
		};
		const activeEditor = CanvasInput.EDITOR_ID;
		let editorAreaVisible = true;
		const firstReference = {
			providerId: 'local-agent-host',
			session: URI.parse('agent-host-session:/session'),
			chat: URI.parse('agent-host-chat:/session/main'),
			canvas: first.resource,
		};
		const secondReference = { ...firstReference, canvas: second.resource };
		let activeCanvasReference = getCanvasReferenceKey(firstReference);
		const activeChatCanvasReferences = [activeCanvasReference, getCanvasReferenceKey(secondReference)];
		const contextKeyService = store.add(new class extends MockContextKeyService {
			override contextMatchesRules(rules: ContextKeyExpression | undefined): boolean {
				return rules?.evaluate({
					getValue: <T extends ContextKeyValue>(key: string) => {
						if (key === ActiveEditorContext.key) {
							return activeEditor as T;
						}
						if (key === MainEditorAreaVisibleContext.key) {
							return editorAreaVisible as T;
						}
						if (key === ActiveSessionCanvasReferenceContext.key) {
							return activeCanvasReference as T;
						}
						if (key === SessionActiveChatCanvasReferenceKeysContext.key) {
							return activeChatCanvasReferences as T;
						}
						if (key === SessionActiveChatResourceContext.key) {
							return firstReference.chat.toString() as T;
						}
						if (key === IsAuxiliaryWindowContext.key || key === WindowCanvasesAvailableContext.key) {
							return false as T;
						}
						return true as T;
					},
				} satisfies IContext) ?? true;
			}
		});
		const menuService = store.add(new MenuService(NullCommandService, new MockKeybindingService(), store.add(new InMemoryStorageService())));
		const getAction = () => {
			const action = menuService.getMenuActions(Menus.SessionActivityBar, contextKeyService).flatMap(([, actions]) => actions)
				.find(action => action.label === 'First' || action.label === 'Canvas');
			assert.ok(action);
			return action;
		};
		harness.canvases.set([first], undefined);
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const singleActive = getAction().checked;
		activeCanvasReference = getCanvasReferenceKey({ ...firstReference, chat: URI.parse('agent-host-chat:/session/sibling') });
		const singleSiblingCanvas = getAction().checked;
		activeCanvasReference = activeChatCanvasReferences[0];
		editorAreaVisible = false;
		const singleHidden = getAction().checked;
		editorAreaVisible = true;
		harness.canvases.set([first, second], undefined);
		activeCanvasReference = activeChatCanvasReferences[1];
		const multiple = getAction();
		assert.ok(multiple instanceof SubmenuItemAction);
		const multipleActive = { checked: multiple.checked, childChecks: multiple.actions.map(action => action.checked) };
		editorAreaVisible = false;
		const multipleClosed = getAction().checked;

		assert.deepStrictEqual({
			singleActive,
			singleSiblingCanvas,
			singleHidden,
			multipleActive,
			multipleClosed,
		}, {
			singleActive: true,
			singleSiblingCanvas: false,
			singleHidden: false,
			multipleActive: { checked: true, childChecks: [undefined, undefined] },
			multipleClosed: false,
		});
	});

	test('activity bar does not change its menus when the canvases re-emit unchanged', async () => {
		const harness = createHarness([{
			canvasId: 'plan', extensionId: 'user:plan', extensionSource: 'user',
			displayName: 'Plan', description: 'A plan canvas.', requiresInput: false,
		}]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const canvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/triage'), instanceId: 'triage',
			title: 'Daily Triage', source: URI.parse('https://example.com/triage'),
		};
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		let changes = 0;
		store.add(MenuRegistry.onDidChangeMenu(e => {
			if (e.has(Menus.SessionActivityBar) || e.has(AgentsWindowMenus.SessionsEditorTabsBarAddTab)) {
				changes++;
			}
		}));
		const changesFor = async (canvases: readonly ISessionCanvas[]) => {
			await timeout(0);
			const before = changes;
			harness.canvases.set(canvases, undefined);
			await timeout(0);
			return changes - before;
		};

		assert.deepStrictEqual({
			emptyAgain: await changesFor([]),
			added: await changesFor([canvas]),
			sameCanvasAgain: await changesFor([{ ...canvas }]),
			renamed: await changesFor([{ ...canvas, title: 'Renamed' }]),
			renamedAgain: await changesFor([{ ...canvas, title: 'Renamed' }]),
		}, {
			emptyAgain: 0,
			added: 1,
			sameCanvasAgain: 0,
			renamed: 1,
			renamedAgain: 0,
		});
	});

	test('activity bar tracks live canvas membership, titles, active chat, enablement and disposal', () => {
		const harness = createHarness([]);
		const first: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/first'), instanceId: 'first',
			title: 'Board', source: URI.parse('https://example.com/first'),
		};
		const second: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/second'), instanceId: 'second',
			title: 'Board', source: URI.parse('https://example.com/second'),
		};
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const snapshot = () => readActivityBarCanvas({ [SessionActiveChatResourceContext.key]: harness.activeChat.get().resource.toString() });
		harness.canvases.set([first, second], undefined);
		const multiple = snapshot();
		harness.canvases.set([{ ...first, title: 'Renamed Board' }], undefined);
		const single = snapshot();
		harness.activeChat.set(upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/peer'),
			canvases: observableValue<readonly ISessionCanvas[] | undefined>('peerCanvases', []),
		}), undefined);
		const otherChat = snapshot();
		harness.activeChat.set(upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/main'), canvases: harness.canvases,
		}), undefined);
		harness.enabled.set(false, undefined);
		const disabled = snapshot();
		harness.enabled.set(true, undefined);
		const enabled = snapshot();
		harness.canvases.set(undefined, undefined);
		const unsettled = snapshot();
		harness.canvases.set([first], undefined);
		harness.activeSession.set(undefined, undefined);
		const noSession = snapshot();
		registration.dispose();
		const discoverOnly = { submenu: ['Create a Canvas...', 'Browse Canvases'] };
		assert.deepStrictEqual({ multiple, single, otherChat, disabled, enabled, unsettled, noSession, disposed: snapshot() }, {
			multiple: [{ submenu: ['Board (first)', 'Board (second)'] }],
			single: [{ command: 'Renamed Board' }],
			otherChat: [discoverOnly],
			disabled: [],
			enabled: [{ command: 'Renamed Board' }],
			unsettled: [discoverOnly],
			noSession: [],
			disposed: [],
		});
	});

	test('activity bar preserves hidden state across session and single-to-multiple canvas transitions', async () => {
		const harness = createHarness([]);
		const canvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/board'), instanceId: 'board',
			title: 'Board', source: URI.parse('https://example.com/board'),
		};
		harness.canvases.set([canvas], undefined);
		const storageService = store.add(new InMemoryStorageService());
		const menuService = store.add(new MenuService(NullCommandService, new MockKeybindingService(), storageService));
		const contextKeyService = store.add(new class extends MockContextKeyService {
			override contextMatchesRules(): boolean { return true; }
		});
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const getAction = () => {
			const action = menuService.getMenuActions(Menus.SessionActivityBar, contextKeyService)
				.flatMap(([, actions]) => actions).find(action => action.label === 'Board' || action.label === 'Canvas');
			assert.ok(action);
			return action;
		};
		await getAction().hideActions?.hide.run();
		const initial = getAction().hideActions?.isHidden;
		const session = harness.activeSession.get();
		harness.activeSession.set(undefined, undefined);
		harness.activeSession.set(session, undefined);
		const returned = getAction().hideActions?.isHidden;
		harness.canvases.set([canvas, { ...canvas, resource: URI.parse('agent-host-canvas:/session/second'), instanceId: 'second' }], undefined);
		const multiple = getAction().hideActions?.isHidden;
		harness.canvases.set([canvas], undefined);
		const single = getAction().hideActions?.isHidden;
		registration.dispose();
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const recreated = getAction().hideActions?.isHidden;

		assert.deepStrictEqual({ initial, returned, multiple, single, recreated }, {
			initial: true, returned: true, multiple: true, single: true, recreated: true,
		});
	});

	test('activity bar singleton command resolves the current owner and ignores stale availability', async () => {
		const harness = createHarness([]);
		const canvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/session/board'), instanceId: 'board',
			title: 'Board', source: URI.parse('https://example.com/board'),
		};
		harness.canvases.set([canvas], undefined);
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const command = CommandsRegistry.getCommand(AgentsWindowMenus.SessionActivityBarCanvas.id);
		assert.ok(command);
		const run = () => command.handler(upcastPartial<ServicesAccessor>({}));
		harness.enabled.set(false, undefined);
		await run();
		harness.enabled.set(true, undefined);
		harness.canvases.set([], undefined);
		await run();
		harness.canvases.set([canvas, { ...canvas, resource: URI.parse('agent-host-canvas:/session/second') }], undefined);
		await run();
		harness.activeChat.set(upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/peer'),
			canvases: constObservable([canvas]),
		}), undefined);
		await run();
		harness.activeSession.set(undefined, undefined);
		await run();

		assert.deepStrictEqual(harness.revealed.map(reference => ({
			chat: reference.chat.toString(), canvas: reference.canvas.toString(),
		})), [{ chat: 'agent-host-chat:/session/peer', canvas: canvas.resource.toString() }]);
	});

	test('refreshes on registry signals and targets the focused chat', async () => {
		const first: ISessionCanvasDefinition = {
			canvasId: 'first',
			extensionId: 'user:first',
			extensionSource: 'user',
			displayName: 'First',
			description: 'First canvas.',
			requiresInput: false,
		};
		const second: ISessionCanvasDefinition = {
			canvasId: 'second',
			extensionId: 'project:second',
			extensionSource: 'project',
			displayName: 'Second',
			description: 'Second canvas.',
			requiresInput: false,
		};
		const harness = createHarness([first]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.some(canvas => canvas.canvasId === 'first'));
		const callsBeforeRegistryChange = harness.listedChats.length;
		harness.setDefinitions([second]);

		// Membership-only updates without a registry signal must not trigger definition refreshes.
		harness.canvases.set([], undefined);
		await timeout(0);
		const callsAfterMembershipOnly = harness.listedChats.length - callsBeforeRegistryChange;

		const registryList = Event.toPromise(Event.once(harness.onDidListCanvases));
		harness.canvasDefinitionsChanged.fire();
		const registryChat = await registryList;
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.some(canvas => canvas.canvasId === 'second'));

		const peer = upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/peer'),
			canvases: observableValue<readonly ISessionCanvas[] | undefined>('peerCanvases', []),
		});
		const peerList = Event.toPromise(Event.once(harness.onDidListCanvases));
		harness.activeChat.set(peer, undefined);
		const listedPeer = await peerList;
		await harness.registryService.openCanvas(second);

		assert.deepStrictEqual({
			callsAfterMembershipOnly,
			afterRegistryChange: harness.listedChats.slice(callsBeforeRegistryChange, -1).map(resource => resource.toString()),
			registryChat: registryChat.toString(),
			available: harness.registryService.availableCanvases.get().map(canvas => canvas.canvasId),
			listedPeer: listedPeer.toString(),
			opened: harness.opened.map(entry => ({
				chat: entry.chat.toString(),
				canvasId: entry.canvas.canvasId,
				instanceId: entry.instanceId,
			})),
		}, {
			callsAfterMembershipOnly: 0,
			afterRegistryChange: ['agent-host-chat:/session/main'],
			registryChat: 'agent-host-chat:/session/main',
			available: ['second'],
			listedPeer: 'agent-host-chat:/session/peer',
			opened: [{
				chat: 'agent-host-chat:/session/peer',
				canvasId: 'second',
				instanceId: getSessionCanvasDefinitionInstanceId(second),
			}],
		});
	});

	test('contributes registered extension canvases to the Add Tab Canvas submenu', async () => {
		const definitions: ISessionCanvasDefinition[] = [
			{
				canvasId: 'main',
				extensionId: 'user:counter',
				extensionSource: 'user',
				extensionName: 'User Counter',
				displayName: 'Counter',
				description: 'A user counter.',
				requiresInput: false,
			},
			{
				canvasId: 'main',
				extensionId: 'project:counter',
				extensionSource: 'project',
				extensionName: 'Project Counter',
				displayName: 'Counter',
				description: 'A project counter.',
				requiresInput: false,
			},
			{
				canvasId: 'form',
				extensionId: 'project:form',
				extensionSource: 'project',
				displayName: 'Form',
				description: 'Requires opening input.',
				requiresInput: true,
			},
			{
				canvasId: 'browser',
				extensionId: 'github-app',
				extensionSource: 'unknown',
				displayName: 'Browser',
				description: 'Built-in browser.',
				requiresInput: false,
			},
		];
		const harness = createHarness(definitions);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 2);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const submenus = MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTab)
			.filter(isISubmenuItem)
			.filter(item => item.submenu === AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas);
		const items = MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith(`${OPEN_SESSION_CANVAS_COMMAND_ID}.`))
			.sort((firstItem, secondItem) => (firstItem.order ?? 0) - (secondItem.order ?? 0));

		await CommandsRegistry.getCommand(items[1].command.id)!.handler(upcastPartial<ServicesAccessor>({}));
		registration.dispose();

		assert.deepStrictEqual({
			submenuTitles: submenus.map(item => typeof item.title === 'string' ? item.title : item.title.value),
			titles: items.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value),
			groups: items.map(item => item.group),
			opened: harness.opened.map(entry => ({
				chat: entry.chat.toString(),
				extensionId: entry.canvas.extensionId,
				canvasId: entry.canvas.canvasId,
				instanceId: entry.instanceId,
			})),
		}, {
			submenuTitles: ['Canvas'],
			titles: ['Counter (Project Counter)', 'Counter (User Counter)'],
			groups: ['2_available', '2_available'],
			opened: [{
				chat: 'agent-host-chat:/session/main',
				extensionId: 'user:counter',
				canvasId: 'main',
				instanceId: getSessionCanvasDefinitionInstanceId(definitions[0]),
			}],
		});
	});

	test('lists the focused chat\'s running canvases as Running, open or not and not those of chats other windows show, and opens another one from Available', async () => {
		const definition: ISessionCanvasDefinition = {
			canvasId: 'timeline', extensionId: 'user:timeline', extensionSource: 'user',
			displayName: 'Timeline', description: 'A timeline.', requiresInput: false,
		};
		const harness = createHarness([definition]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const instance = (instanceId: string): ISessionCanvas => ({
			resource: URI.parse(`agent-host-canvas:/session/${instanceId}`), instanceId, title: 'Timeline',
			source: URI.parse(`https://example.com/${instanceId}`), extensionId: definition.extensionId, canvasId: definition.canvasId,
		});
		const first = instance(getSessionCanvasDefinitionInstanceId(definition));
		harness.canvases.set([first], undefined);
		// A chat window shows another chat, whose running canvas the canvas service presents there.
		const otherWindowChat = {
			owner: { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/other'), chat: URI.parse('agent-host-chat:/other/main') },
			canvases: constObservable([{ ...instance('other-window'), title: 'Other Window Canvas' }]),
		};
		const contextService = upcastPartial<ICanvasContextService>({
			contexts: derived(reader => [...harness.contextService.contexts.read(reader), otherWindowChat]),
		});
		store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, contextService));
		const getEntries = () => MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith(`${OPEN_SESSION_CANVAS_COMMAND_ID}.`) || item.command.id.startsWith(`${REOPEN_SESSION_CANVAS_COMMAND_ID}.`))
			.sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0));
		const titles = () => getEntries().map(item => `${item.group}:${typeof item.command.title === 'string' ? item.command.title : item.command.title.value}`);
		const run = (index: number) => CommandsRegistry.getCommand(getEntries()[index].command.id)!.handler(upcastPartial<ServicesAccessor>({}));
		const withOne = titles();
		await run(1);
		harness.canvases.set([first, instance(harness.opened[0].instanceId), { ...instance('reconnecting'), source: undefined }], undefined);
		const withTwo = titles();
		await run(0);

		assert.deepStrictEqual({
			withOne,
			opened: harness.opened.map(entry => entry.instanceId),
			withTwo,
			revealed: harness.revealed.map(reference => reference.canvas.toString()),
		}, {
			withOne: ['1_running:Timeline', '2_available:Timeline'],
			opened: [`${first.instanceId}-2`],
			withTwo: ['1_running:Timeline (1)', '1_running:Timeline (2)', '2_available:Timeline'],
			revealed: [first.resource.toString()],
		});
	});

	test('offers Discover entries in the Canvas submenu whenever the chat supports canvases', async () => {
		const harness = createHarness([]);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const discoverCommandIds = [CREATE_SESSION_CANVAS_COMMAND_ID, DISCOVER_SESSION_CANVASES_COMMAND_ID];
		const mainChatContext = createActivityBarContext();
		const getEntries = (menu: MenuId) => MenuRegistry.getMenuItems(menu)
			.filter(isIMenuItem)
			.filter(item => discoverCommandIds.includes(item.command.id) && mainChatContext.contextMatchesRules(item.when))
			.map(item => `${item.group}:${item.order}:${ThemeIcon.isThemeIcon(item.command.icon) ? item.command.icon.id : ''}:${typeof item.command.title === 'string' ? item.command.title : item.command.title.value}`);
		const snapshot = () => ({
			addTab: MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTab)
				.filter(isISubmenuItem)
				.filter(item => item.submenu === AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas).length,
			canvas: getEntries(AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas),
			activityBar: getEntries(AgentsWindowMenus.SessionActivityBarCanvas),
		});
		const withoutCanvasTypes = snapshot();
		harness.canvases.set([{
			resource: URI.parse('agent-host-canvas:/session/board'), instanceId: 'board',
			title: 'Board', source: URI.parse('https://example.com/board'),
		}], undefined);
		const withLiveCanvas = snapshot();
		harness.canvases.set([], undefined);
		harness.capabilities.set({ supportsCanvases: false, supportsMultipleChats: true }, undefined);
		const unsupported = snapshot();
		harness.capabilities.set({ supportsCanvases: true, supportsMultipleChats: true }, undefined);

		const executed: Array<{ id: string; args: unknown[] }> = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({
			executeCommand: async (id: string, ...args: unknown[]) => {
				executed.push({ id, args });
				return undefined;
			},
		}));
		instantiationService.stub(ICustomizationMarketplaceService, upcastPartial<ICustomizationMarketplaceService>({ sources: [CustomizationMarketplaceSources.PluginMarketplaces] }));
		const run = (id: string, marketplaceEnabled: boolean) => {
			instantiationService.stub(IConfigurationService, new TestConfigurationService({ [CustomizationMarketplaceConfiguration.MarketplaceEnabled]: marketplaceEnabled }));
			return instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(id)!.handler(accessor));
		};
		await run(CREATE_SESSION_CANVAS_COMMAND_ID, true);
		await run(DISCOVER_SESSION_CANVASES_COMMAND_ID, true);
		await run(DISCOVER_SESSION_CANVASES_COMMAND_ID, false);
		registration.dispose();

		const discoverEntries = ['3_discover:0:add:Create a Canvas...', '3_discover:1:search:Browse Canvases'];
		assert.deepStrictEqual({ withoutCanvasTypes, withLiveCanvas, unsupported, executed, disposed: snapshot() }, {
			withoutCanvasTypes: { addTab: 1, canvas: discoverEntries, activityBar: discoverEntries },
			withLiveCanvas: { addTab: 1, canvas: discoverEntries, activityBar: [] },
			unsupported: { addTab: 0, canvas: [], activityBar: [] },
			executed: [
				{ id: NEW_SESSION_ACTION_ID, args: [{ prompt: '/create-canvas ', prefillPrompt: true }] },
				{ id: AICustomizationManagementCommands.OpenEditor, args: [{ showDiscover: true, searchQuery: '@type:canvas' }] },
				{ id: AICustomizationManagementCommands.OpenEditor, args: [AICustomizationManagementSection.Canvases] },
			],
			disposed: { addTab: 0, canvas: [], activityBar: [] },
		});
	});

	test('keeps shown Add Tab canvas commands registered while the focused chat refreshes', async () => {
		const plan: ISessionCanvasDefinition = {
			canvasId: 'plan',
			extensionId: 'user:plan',
			extensionSource: 'user',
			displayName: 'Plan',
			description: 'A plan canvas.',
			requiresInput: false,
		};
		const board: ISessionCanvasDefinition = {
			canvasId: 'board',
			extensionId: 'project:board',
			extensionSource: 'project',
			displayName: 'Board',
			description: 'A board canvas.',
			requiresInput: false,
		};
		const harness = createHarness([plan]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const getCommandIds = () => MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas)
			.filter(isIMenuItem)
			.map(item => item.command.id)
			.filter(id => id.startsWith(`${OPEN_SESSION_CANVAS_COMMAND_ID}.`));
		// An open Add Tab menu runs the command id it was rendered with.
		const [shownCommandId] = getCommandIds();
		const listCallsBeforeRefresh = harness.listedChats.length;

		// Registry signals keep arriving while a listing request is still pending.
		harness.holdListing();
		const pendingList = Event.toPromise(Event.once(harness.onDidListCanvases));
		harness.canvasDefinitionsChanged.fire();
		await pendingList;
		harness.canvasDefinitionsChanged.fire();
		harness.canvasDefinitionsChanged.fire();
		const whileRefreshing = {
			commandIds: getCommandIds(),
			available: harness.registryService.availableCanvases.get().map(canvas => canvas.canvasId),
			listCalls: harness.listedChats.length - listCallsBeforeRefresh,
		};

		harness.releaseListing([plan, board]);
		await timeout(0);
		const commandIdsAfterRefresh = getCommandIds();
		await CommandsRegistry.getCommand(shownCommandId)?.handler(upcastPartial<ServicesAccessor>({}));
		registration.dispose();

		assert.deepStrictEqual({
			whileRefreshing,
			shownCommandKeptAfterRefresh: commandIdsAfterRefresh.includes(shownCommandId),
			commandsAfterRefresh: commandIdsAfterRefresh.length,
			listCalls: harness.listedChats.length - listCallsBeforeRefresh,
			opened: harness.opened.map(entry => entry.canvas.canvasId),
		}, {
			whileRefreshing: {
				commandIds: [shownCommandId],
				available: ['plan'],
				listCalls: 1,
			},
			shownCommandKeptAfterRefresh: true,
			commandsAfterRefresh: 2,
			listCalls: 2,
			opened: ['plan'],
		});
	});

	test('keeps Add Tab canvas commands through an unsettled registry and removes them after a stable empty listing', async () => {
		const plan: ISessionCanvasDefinition = {
			canvasId: 'plan',
			extensionId: 'user:plan',
			extensionSource: 'user',
			displayName: 'Plan',
			description: 'A plan canvas.',
			requiresInput: false,
		};
		const harness = createHarness([plan]);
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 1);
		const registration = store.add(registerSessionCanvasActions(harness.canvasService, harness.registryService, harness.contextService));
		const getCommandIds = () => MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas)
			.filter(isIMenuItem)
			.map(item => item.command.id)
			.filter(id => id.startsWith(`${OPEN_SESSION_CANVAS_COMMAND_ID}.`));
		const [shownCommandId] = getCommandIds();

		harness.setDefinitions(undefined);
		const unsettledList = Event.toPromise(Event.once(harness.onDidListCanvases));
		harness.canvasDefinitionsChanged.fire();
		await unsettledList;
		await timeout(0);
		const whileUnsettled = {
			commandIds: getCommandIds(),
			available: harness.registryService.availableCanvases.get().map(canvas => canvas.canvasId),
		};

		harness.setDefinitions([]);
		const stableList = Event.toPromise(Event.once(harness.onDidListCanvases));
		harness.canvasDefinitionsChanged.fire();
		await stableList;
		await waitForState(harness.registryService.availableCanvases, canvases => canvases.length === 0);
		const afterStableEmpty = getCommandIds();
		registration.dispose();

		assert.deepStrictEqual({ whileUnsettled, afterStableEmpty }, {
			whileUnsettled: {
				commandIds: [shownCommandId],
				available: ['plan'],
			},
			afterStableEmpty: [],
		});
	});
});
