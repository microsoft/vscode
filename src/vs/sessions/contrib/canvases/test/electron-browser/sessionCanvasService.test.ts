/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, IReference, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, IReader, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, isISubmenuItem, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { CanvasesEnabledSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { IBrowserViewNetwork } from '../../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { EditorActivation } from '../../../../../platform/editor/common/editor.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IsAuxiliaryWindowContext, IsSessionsWindowContext, IsTopRightEditorGroupContext } from '../../../../../workbench/common/contextkeys.js';
import { IEditorIdentifier, ITextDiffEditorPane } from '../../../../../workbench/common/editor.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../../../../workbench/contrib/browserView/common/browserView.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { IChat, ISession, ISessionCanvas, ISessionCanvasDefinition, ISessionCapabilities } from '../../../../../workbench/services/sessions/common/session.js';
import { IChatDeletedEvent, ISessionsChangeEvent, ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionEditorWorkingSetOwner, SessionEditorWorkingSetService } from '../../../layout/common/sessionEditorWorkingSet.js';
import { ISessionCanvasRegistryService, WindowCanvasesAvailableContext } from '../../common/sessionCanvas.js';
import { SessionActiveChatResourceContext } from '../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { ContextKeyValue } from '../../../../../platform/contextkey/common/contextkey.js';
import { registerSessionCanvasActions, REOPEN_SESSION_CANVAS_COMMAND_ID } from '../../electron-browser/sessionCanvasActions.js';
import { CanvasInput, canPresentCanvasInGroup, ICanvasContext, ICanvasModelResolution } from '../../../../../workbench/contrib/canvases/common/canvas.js';
import { CanvasService } from '../../../../../workbench/contrib/canvases/electron-browser/canvasService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { SessionCanvasContextService } from '../../electron-browser/sessionCanvasService.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChatWindow, IChatWindowService } from '../../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ICustomViewService, ICustomViewDescriptor } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { IPinnedCanvas, IPinnedCanvasService, PINNED_CANVAS_PAGE_ID } from '../../../../../workbench/contrib/sessions/browser/pinnedCanvases.js';
import { focusedSessionHostServiceOf, ITestSessionWithChat, sessionHostServiceOf } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IFocusedSessionHostService, ISessionHost, ISessionHostService, SessionHostKind } from '../../../../../workbench/services/sessions/browser/sessionHost.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { getCanvasReferenceKey, ICanvas, ICanvasReference } from '../../../../../workbench/common/canvasReference.js';

suite('SessionCanvasService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const emptyRegistryService = upcastPartial<ISessionCanvasRegistryService>({
		owner: constObservable({ providerId: 'local-agent-host', session: URI.parse('agent-host-session:/session'), chat: URI.parse('agent-host-chat:/session/main') }),
		supportsCanvases: constObservable(false),
		availableCanvases: constObservable([]),
		openCanvas: async () => { },
	});

	/** Pins whose live canvases tests set directly, and the one the canvas page shows. */
	function createPinnedCanvases() {
		const pinned = observableValue<ReadonlyMap<string, { readonly reference: ICanvasReference; readonly canvas: ICanvas }>>('pinned', new Map());
		const shown = observableValue<ICanvasReference | undefined>('shown', undefined);
		const service = upcastPartial<IPinnedCanvasService>({
			entries: derived(reader => [...pinned.read(reader).values()].map(({ reference }) => upcastPartial<IPinnedCanvas>({
				identity: { ...reference, extensionId: 'user:preview', canvasId: 'preview', instanceId: 'preview' },
			}))),
			getTrackedCanvas: (reference: ICanvasReference, reader?: IReader) => pinned.read(reader).get(getCanvasReferenceKey(reference))?.canvas,
			isPinned: (reference: ICanvasReference, reader?: IReader) => pinned.read(reader).has(getCanvasReferenceKey(reference)),
			isShown: (reference: ICanvasReference, reader?: IReader) => {
				const current = shown.read(reader);
				return !!current && getCanvasReferenceKey(current) === getCanvasReferenceKey(reference);
			},
		});
		return {
			service,
			pin: (reference: ICanvasReference, canvas: ICanvas) => pinned.set(new Map([...pinned.get(), [getCanvasReferenceKey(reference), { reference, canvas }]]), undefined),
			unpin: (reference: ICanvasReference) => {
				const next = new Map(pinned.get());
				next.delete(getCanvasReferenceKey(reference));
				pinned.set(next, undefined);
			},
			show: (reference: ICanvasReference | undefined) => shown.set(reference, undefined),
		};
	}

	function createHarness(canvasesEnabled = true, initialCanvases?: readonly ISessionCanvas[]) {
		const sessionResource = URI.parse('agent-host-session:/session');
		const chatResource = URI.parse('agent-host-chat:/session/main');
		const canvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/preview'),
			instanceId: 'preview',
			title: 'Preview',
			source: URI.parse('https://example.test/preview'),
		};
		const canvases = observableValue<readonly ISessionCanvas[] | undefined>('canvases', initialCanvases ?? [canvas]);
		const canvasDefinitionsChanged = store.add(new Emitter<void>());
		const chat = upcastPartial<IChat>({ resource: chatResource, canvases, onDidChangeCanvasDefinitions: canvasDefinitionsChanged.event });
		const activeChat = observableValue<IChat>('activeChat', chat);
		const chats = observableValue<readonly IChat[]>('chats', [chat]);
		const capabilities = observableValue<ISessionCapabilities>('capabilities', { supportsCanvases: true, supportsMultipleChats: false });
		const isArchived = observableValue('isArchived', false);
		const session = upcastPartial<ITestSessionWithChat>({
			providerId: 'local-agent-host',
			resource: sessionResource,
			activeChat,
			chats,
			capabilities,
			isArchived,
		});
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', session);
		const activeCustomView = observableValue<ICustomViewDescriptor | undefined>('customView', undefined);
		const sessionChanges = store.add(new Emitter<ISessionsChangeEvent>());
		const chatDeleted = store.add(new Emitter<IChatDeletedEvent>());
		const draftDiscarded = store.add(new Emitter<ISession>());
		const draftReplaced = store.add(new Emitter<{ readonly from: ISession; readonly to: ISession }>());
		const definition: ISessionCanvasDefinition = {
			canvasId: 'preview',
			extensionId: 'user:preview',
			extensionSource: 'user',
			extensionName: 'Preview',
			displayName: 'Preview',
			description: 'Interactive preview.',
			requiresInput: false,
		};
		const definitionOpens: { canvas: Pick<ISessionCanvasDefinition, 'canvasId' | 'extensionId'>; instanceId: string }[] = [];
		const sessionsManagementService = upcastPartial<ISessionsManagementService>({
			onDidChangeSessions: sessionChanges.event,
			onDidDeleteChat: chatDeleted.event,
			onDidDiscardNewSession: draftDiscarded.event,
			onDidReplaceNewDraftSession: draftReplaced.event,
			listCanvases: async () => [definition],
			openCanvas: async (_session, _chat, canvas, instanceId) => { definitionOpens.push({ canvas, instanceId }); },
		});
		const opened: CanvasInput[] = [];
		const openOptions: unknown[] = [];
		const openSettled: Promise<void>[] = [];
		let openEditorHandler = (input: CanvasInput) => Promise.resolve<ITextDiffEditorPane | undefined>(upcastPartial<ITextDiffEditorPane>({ input }));
		let findEditorsHandler = (_resource: URI): readonly IEditorIdentifier[] => [];
		let closeEditorsHandler = () => Promise.resolve();
		let createBrowserModelHandler = (_url: string, _openSource: string | undefined) => Promise.reject<IBrowserViewModel>(new Error('Browser model creation was not configured'));
		let acquireNetworkHandler = (_network: IBrowserViewNetwork) => Promise.reject<IReference<IBrowserViewNetwork | undefined>>(new Error('Network acquisition was not configured'));
		const closeSettled: Promise<void>[] = [];
		let closeCount = 0;
		const editorService = new class extends mock<IEditorService>() {
			override readonly onDidEditorsChange = Event.None;
			override openEditor(...args: unknown[]): Promise<ITextDiffEditorPane | undefined> {
				const input = args[0] as CanvasInput;
				opened.push(input);
				openOptions.push(args[1]);
				const result = openEditorHandler(input);
				openSettled.push(result.then(() => undefined, () => undefined));
				return result;
			}
			override findEditors(...args: unknown[]): readonly IEditorIdentifier[] {
				return findEditorsHandler(args[0] as URI);
			}
			override closeEditors(): Promise<void> {
				closeCount++;
				const result = closeEditorsHandler();
				closeSettled.push(result.then(() => undefined, () => undefined));
				return result;
			}
		}();
		const entitlementService = upcastPartial<IChatEntitlementService>({
			sentiment: { hidden: false },
			onDidChangeSentiment: Event.None,
		});
		const configurationService = new TestConfigurationService({ [CanvasesEnabledSettingId]: canvasesEnabled });
		const editorWorkingSetService = new SessionEditorWorkingSetService();
		editorWorkingSetService.setCurrentOwner({ sessionResource, chatResource: undefined });
		const editorGroup = upcastPartial<IEditorGroup>({ id: 1, windowId: 1 });
		const editorGroupsService = upcastPartial<IEditorGroupsService>({
			activeGroup: editorGroup,
			mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ activeGroup: editorGroup, windowId: 1 }),
			getGroup: id => id === editorGroup.id ? editorGroup : undefined,
		});
		const pinnedCanvases = createPinnedCanvases();
		const chatModels = observableValue<readonly never[]>('chatModels', []);
		const contextService = store.add(new SessionCanvasContextService(
			sessionHostServiceOf(store, { mainWindowActiveSession: activeSession, gridShown: constObservable([]), windowSessions: constObservable([]) }),
			focusedSessionHostServiceOf(activeSession),
			sessionsManagementService,
			editorGroupsService,
			editorWorkingSetService,
			upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
			upcastPartial<IChatService>({ chatModels, getSession: () => undefined }),
			upcastPartial<ICustomViewService>({ activeCustomView }),
			pinnedCanvases.service,
			upcastPartial<IChatWindowService>({ getWindow: () => undefined, windows: constObservable([]) }),
		));
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IEditorGroupsService, editorGroupsService);
		const canvasService = store.add(new CanvasService(
			contextService,
			editorService,
			editorGroupsService,
			instantiationService,
			upcastPartial<IBrowserViewWorkbenchService>({
				createExternalBrowserView: (url, openSource) => createBrowserModelHandler(url, openSource),
				acquireNetwork: network => acquireNetworkHandler(network),
			}),
			entitlementService,
			configurationService,
			new NullLogService(),
			new TestNotificationService(),
			upcastPartial<IWorkspaceContextService>({}),
			upcastPartial<IUriIdentityService>({}),
		));
		const setCanvasesEnabled = async (enabled: boolean) => {
			await configurationService.setUserConfiguration(CanvasesEnabledSettingId, enabled);
			configurationService.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
				affectsConfiguration: key => key === CanvasesEnabledSettingId,
			}));
		};
		const setOpenEditorHandler = (handler: (input: CanvasInput) => Promise<ITextDiffEditorPane | undefined>) => openEditorHandler = handler;
		const setFindEditorsHandler = (handler: (resource: URI) => readonly IEditorIdentifier[]) => findEditorsHandler = handler;
		const setCloseEditorsHandler = (handler: () => Promise<void>) => closeEditorsHandler = handler;
		const setCreateBrowserModelHandler = (handler: (url: string, openSource: string | undefined) => Promise<IBrowserViewModel>) => createBrowserModelHandler = handler;
		const setAcquireNetworkHandler = (handler: (network: IBrowserViewNetwork) => Promise<IReference<IBrowserViewNetwork | undefined>>) => acquireNetworkHandler = handler;
		/** Opens the canvas page, a custom view like the real one, on a pin; `undefined` closes it. */
		const showPinnedCanvasPage = (reference: ICanvasReference | undefined) => transaction(tx => {
			activeCustomView.set(reference ? upcastPartial<ICustomViewDescriptor>({ id: PINNED_CANVAS_PAGE_ID }) : undefined, tx);
			pinnedCanvases.show(reference);
		});
		return { activeChat, activeCustomView, activeSession, canvas, canvasDefinitionsChanged, canvasService, canvases, capabilities, chat, chatDeleted, chatModels, chats, closeSettled, contextService, definition, definitionOpens, draftDiscarded, draftReplaced, editorWorkingSetService, isArchived, opened, openOptions, openSettled, pinnedCanvases, session, sessionChanges, get closeCount() { return closeCount; }, setAcquireNetworkHandler, setCanvasesEnabled, setCloseEditorsHandler, setCreateBrowserModelHandler, setFindEditorsHandler, setOpenEditorHandler, showPinnedCanvasPage };
	}

	function owner(session: ITestSessionWithChat, chatResource?: URI): ISessionEditorWorkingSetOwner {
		return { sessionResource: session.resource, chatResource };
	}

	/**
	 * Retains the open canvas's page on `network`, then makes its provider unavailable. The page's loads, which settle
	 * with `loadPage`, are logged in `events`.
	 */
	async function createRetainedPageAwaitingProvider(network: IBrowserViewNetwork | undefined, loadPage: () => Promise<void> = () => Promise.resolve()) {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const input = harness.opened[0];
		const events: string[] = [];
		harness.setCreateBrowserModelHandler(async () => upcastPartial<IBrowserViewModel>({
			network,
			onWillDispose: Event.None,
			loadURL: url => {
				events.push(`load ${url}`);
				return loadPage();
			},
			dispose: () => { },
		}));
		await harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);
		harness.canvases.set([{ ...harness.canvas, source: undefined }], undefined);
		return { harness, input, events };
	}

	test('automatically reveals a newly opened canvas', () => {
		const { openOptions } = createHarness();

		assert.deepStrictEqual(openOptions, [{ pinned: true, revealIfOpened: true, preserveFocus: false }]);
	});

	test('custom views defer new canvases until the session surface is visible again', () => {
		const harness = createHarness(true, []);
		harness.activeCustomView.set(upcastPartial<ICustomViewDescriptor>({ id: 'test.customView' }), undefined);
		harness.canvases.set([harness.canvas], undefined);
		const hiddenOpens = harness.opened.length;
		harness.activeCustomView.set(upcastPartial<ICustomViewDescriptor>({ id: 'test.otherCustomView' }), undefined);
		const switchedOpens = harness.opened.length;
		harness.activeCustomView.set(undefined, undefined);
		assert.deepStrictEqual({ hiddenOpens, switchedOpens, visibleOpens: harness.opened.length }, { hiddenOpens: 0, switchedOpens: 0, visibleOpens: 1 });
	});

	test('projects active-chat Canvas definitions through the shared context', async () => {
		const harness = createHarness();
		const context = harness.contextService.contexts.get()[0];
		assert.ok(context.definitionProvider);
		let changeCount = 0;
		store.add(context.definitionProvider.onDidChangeDefinitions(() => changeCount++));
		const definitions = await context.definitionProvider.listCanvases();
		assert.ok(definitions);
		await context.definitionProvider.openCanvas(definitions[0], 'preview-instance');
		const beforeChange = changeCount;
		harness.canvases.set([], undefined);
		const afterMembershipChange = changeCount - beforeChange;
		harness.canvasDefinitionsChanged.fire();
		const afterRegistrySignal = changeCount - beforeChange;

		assert.deepStrictEqual({
			frontendSessionResource: harness.contextService.getFrontendSessionResource(context.owner)?.toString(),
			definitions,
			definitionOpens: harness.definitionOpens,
			afterMembershipChange,
			afterRegistrySignal,
		}, {
			frontendSessionResource: harness.session.resource.toString(),
			definitions: [harness.definition],
			definitionOpens: [{ canvas: harness.definition, instanceId: 'preview-instance' }],
			afterMembershipChange: 0,
			afterRegistrySignal: 1,
		});
	});

	test('registers live canvas inputs for retention across Details-only layout collapse', async () => {
		const { editorWorkingSetService, opened, openSettled } = createHarness();
		await openSettled[0];
		const input = opened[0];
		const retainedWhileLive = editorWorkingSetService.shouldRetainEditor(input);
		input.dispose();

		assert.deepStrictEqual({
			retainedWhileLive,
			retainedAfterDispose: editorWorkingSetService.shouldRetainEditor(input),
		}, {
			retainedWhileLive: true,
			retainedAfterDispose: false,
		});
	});

	test('retains the same browser model across a working-set suspension and restore', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const original = harness.opened[0];
		const serializationId = original.serializationId;
		assert.ok(serializationId);
		let createCount = 0;
		let disposed = false;
		const onWillDispose = store.add(new Emitter<void>());
		const model = upcastPartial<IBrowserViewModel>({
			onWillDispose: onWillDispose.event,
			dispose: () => {
				if (!disposed) {
					disposed = true;
					onWillDispose.fire();
				}
			},
		});
		harness.setCreateBrowserModelHandler(async () => {
			createCount++;
			return model;
		});
		const firstResolution = await harness.canvasService.resolveCanvasModel(original.reference, harness.canvas.source!);

		const leaving = harness.editorWorkingSetService.beginRestore(owner(upcastPartial<ITestSessionWithChat>({
			resource: URI.parse('agent-host-session:/other'),
		})));
		assert.strictEqual(harness.editorWorkingSetService.beginApply(owner(upcastPartial<ITestSessionWithChat>({
			resource: URI.parse('agent-host-session:/other'),
		}))), true);
		original.dispose();
		leaving.dispose();
		harness.canvases.set([{ ...harness.canvas, instanceId: undefined, title: 'Canvas', source: undefined }], undefined);
		const returning = harness.editorWorkingSetService.beginRestore(owner(harness.session));
		const restored = harness.canvasService.restoreCanvasInput(serializationId);
		assert.ok(restored);
		const pending = {
			membershipPending: restored.membershipPending.get(),
			title: restored.getName(),
			source: restored.canvas.get()?.source,
		};
		harness.canvases.set([harness.canvas], undefined);
		harness.setCreateBrowserModelHandler(async () => {
			createCount++;
			throw new Error('Browser model should have been retained');
		});
		const restoredResolution = await harness.canvasService.resolveCanvasModel(restored.reference, harness.canvas.source!);

		assert.deepStrictEqual({
			sameModel: restoredResolution.model === firstResolution.model,
			createCount,
			disposed,
			pending,
			reused: [firstResolution.reused, restoredResolution.reused],
		}, {
			sameModel: true,
			createCount: 1,
			disposed: false,
			pending: { membershipPending: true, title: 'Preview', source: undefined },
			reused: [false, true],
		});
		returning.dispose();
	});

	test('disposes the retained browser model on user dismissal', async () => {
		const dismissed = createHarness();
		await dismissed.openSettled[0];
		await Promise.resolve();
		const dismissedInput = dismissed.opened[0];
		let dismissedModelDisposed = false;
		const dismissedWillDispose = store.add(new Emitter<void>());
		dismissed.setCreateBrowserModelHandler(async () => upcastPartial<IBrowserViewModel>({
			onWillDispose: dismissedWillDispose.event,
			dispose: () => {
				if (!dismissedModelDisposed) {
					dismissedModelDisposed = true;
					dismissedWillDispose.fire();
				}
			},
		}));
		await dismissed.canvasService.resolveCanvasModel(dismissedInput.reference, dismissed.canvas.source!);
		dismissedInput.dispose();
		let staleDismissedCreates = 0;
		dismissed.setCreateBrowserModelHandler(async () => {
			staleDismissedCreates++;
			return upcastPartial<IBrowserViewModel>({ onWillDispose: Event.None, dispose: () => { } });
		});
		await assert.rejects(dismissed.canvasService.resolveCanvasModel(dismissedInput.reference, dismissed.canvas.source!), CancellationError);

		assert.deepStrictEqual({
			dismissedModelDisposed,
			staleDismissedCreates,
		}, {
			dismissedModelDisposed: true,
			staleDismissedCreates: 0,
		});
	});

	test('loads a returning source into the retained page while a newer navigation is pending', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const input = harness.opened[0];
		const loads: string[] = [];
		const pendingNavigation = new DeferredPromise<void>();
		harness.setCreateBrowserModelHandler(async () => upcastPartial<IBrowserViewModel>({
			onWillDispose: Event.None,
			loadURL: url => {
				loads.push(url);
				return url.endsWith('/next') ? pendingNavigation.p : Promise.resolve();
			},
			dispose: () => { },
		}));
		const source = harness.canvas.source!;
		const nextSource = URI.parse('https://example.test/next');
		await harness.canvasService.resolveCanvasModel(input.reference, source);
		harness.canvases.set([{ ...harness.canvas, source: nextSource }], undefined);
		const toNext = harness.canvasService.resolveCanvasModel(input.reference, nextSource);
		harness.canvases.set([harness.canvas], undefined);
		const backToSource = await harness.canvasService.resolveCanvasModel(input.reference, source);
		pendingNavigation.complete();
		await assert.rejects(toNext, CancellationError);

		assert.deepStrictEqual({ loads, reused: backToSource.reused }, {
			loads: ['https://example.test/next', 'https://example.test/preview'],
			reused: false,
		});
	});

	test('keeps the browser model while its provider is unavailable and loads returning sources into it in place', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const input = harness.opened[0];
		let creates = 0;
		let disposed = false;
		const loads: string[] = [];
		const onWillDispose = store.add(new Emitter<void>());
		const model = upcastPartial<IBrowserViewModel>({
			onWillDispose: onWillDispose.event,
			loadURL: async url => { loads.push(url); },
			dispose: () => {
				if (!disposed) {
					disposed = true;
					onWillDispose.fire();
				}
			},
		});
		harness.setCreateBrowserModelHandler(async () => {
			creates++;
			return model;
		});
		const initial = await harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);
		harness.canvases.set([{ ...harness.canvas, source: undefined }], undefined);
		await assert.rejects(harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!), CancellationError);
		const disposedWhileUnavailable = disposed;
		harness.canvases.set([harness.canvas], undefined);
		const sameSource = await harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);
		const freshSource = URI.parse('http://127.0.0.1:54321/?token=fresh');
		harness.canvases.set([{ ...harness.canvas, source: freshSource }], undefined);
		const fresh = await harness.canvasService.resolveCanvasModel(input.reference, freshSource);
		const settled = await harness.canvasService.resolveCanvasModel(input.reference, freshSource);
		harness.canvases.set([], undefined);

		assert.deepStrictEqual({
			creates,
			disposedWhileUnavailable,
			loads,
			sameModel: [sameSource, fresh, settled].every(resolution => resolution.model === initial.model),
			reused: [initial.reused, sameSource.reused, fresh.reused, settled.reused],
			opened: harness.opened.length,
			disposedAfterRemoval: disposed,
		}, {
			creates: 1,
			disposedWhileUnavailable: false,
			loads: ['https://example.test/preview', 'http://127.0.0.1:54321/?token=fresh'],
			sameModel: true,
			reused: [false, false, false, true],
			opened: 1,
			disposedAfterRemoval: true,
		});
	});

	test('reloads a retained page through its network once and keeps a failed same-source reload cached', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const input = harness.opened[0];
		const events: string[] = [];
		const proxyReady = new DeferredPromise<void>();
		const pageLoaded = new DeferredPromise<void>();
		let fail = false;
		let creates = 0;
		const model = upcastPartial<IBrowserViewModel>({
			network: { authority: 'ssh-remote+host' },
			onWillDispose: Event.None,
			loadURL: async url => {
				events.push(`load ${url}`);
				if (fail) {
					throw new Error('load failed');
				}
				await pageLoaded.p;
			},
			dispose: () => { },
		});
		harness.setCreateBrowserModelHandler(async () => { creates++; return model; });
		harness.setAcquireNetworkHandler(async network => {
			events.push('acquire');
			await proxyReady.p;
			return { object: network, dispose: () => events.push('release') };
		});
		const source = harness.canvas.source!;
		await assert.rejects(harness.canvasService.resolveCanvasModel(input.reference, source, true), CancellationError);
		await harness.canvasService.resolveCanvasModel(input.reference, source);
		const first = harness.canvasService.resolveCanvasModel(input.reference, source, true);
		const duplicate = harness.canvasService.resolveCanvasModel(input.reference, source, true);
		const whileProxyStarts = [...events];
		proxyReady.complete();
		await timeout(0);
		const whileLoading = [...events];
		pageLoaded.complete();
		const resolutions = await Promise.all([first, duplicate]);
		fail = true;
		await assert.rejects(harness.canvasService.resolveCanvasModel(input.reference, source, true), /load failed/);
		const cached = await harness.canvasService.resolveCanvasModel(input.reference, source);

		assert.deepStrictEqual({
			creates, whileProxyStarts, whileLoading, events,
			sameModel: [...resolutions, cached].every(resolution => resolution.model === model),
			reused: [...resolutions, cached].map(resolution => resolution.reused),
		}, {
			creates: 1, whileProxyStarts: ['acquire'], whileLoading: ['acquire', 'load https://example.test/preview'],
			events: ['acquire', 'load https://example.test/preview', 'release', 'acquire', 'load https://example.test/preview', 'release'],
			sameModel: true, reused: [false, true, true],
		});
	});

	test('does not reload a stale retained source after its remote proxy becomes ready', async () => {
		const results: { transition: string; events: string[] }[] = [];
		for (const transition of ['membership', 'source', 'owner', 'dispose']) {
			const harness = createHarness();
			await harness.openSettled[0];
			await Promise.resolve();
			const input = harness.opened[0];
			const events: string[] = [];
			const proxyReady = new DeferredPromise<void>();
			harness.setCreateBrowserModelHandler(async () => upcastPartial<IBrowserViewModel>({
				network: { authority: 'ssh-remote+host' },
				onWillDispose: Event.None,
				loadURL: async () => { events.push('load'); },
				dispose: () => { },
			}));
			harness.setAcquireNetworkHandler(async network => {
				events.push('acquire');
				await proxyReady.p;
				return { object: network, dispose: () => events.push('release') };
			});
			const source = harness.canvas.source!;
			await harness.canvasService.resolveCanvasModel(input.reference, source);
			const reloading = harness.canvasService.resolveCanvasModel(input.reference, source, true);
			const rejected = assert.rejects(reloading, CancellationError);
			if (transition === 'membership') {
				harness.canvases.set(undefined, undefined);
			} else if (transition === 'source') {
				harness.canvases.set([{ ...harness.canvas, source: undefined }], undefined);
			} else if (transition === 'owner') {
				harness.activeSession.set(undefined, undefined);
			} else {
				harness.canvasService.dispose();
			}
			proxyReady.complete();
			await rejected;
			results.push({ transition, events });
		}

		assert.deepStrictEqual(results, ['membership', 'source', 'owner', 'dispose'].map(transition => ({ transition, events: ['acquire', 'release'] })));
	});

	test('reattaches the retained page without waiting for a manual reload that later fails', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const input = harness.opened[0];
		const loading = new DeferredPromise<void>();
		const model = upcastPartial<IBrowserViewModel>({
			onWillDispose: Event.None,
			loadURL: () => loading.p,
			dispose: () => { },
		});
		harness.setCreateBrowserModelHandler(async () => model);
		const source = harness.canvas.source!;
		await harness.canvasService.resolveCanvasModel(input.reference, source);
		const reloading = harness.canvasService.resolveCanvasModel(input.reference, source, true);
		const failed = assert.rejects(reloading, /load failed/);
		let reattached: ICanvasModelResolution | undefined;
		let reattachError: Error | undefined;
		const returning = harness.canvasService.resolveCanvasModel(input.reference, source).then(
			resolution => { reattached = resolution; },
			error => { reattachError = error; },
		);
		await timeout(0);
		const attachedBeforeFailure = reattached?.model === model;
		loading.error(new Error('load failed'));
		await Promise.all([returning, failed]);
		const cached = await harness.canvasService.resolveCanvasModel(input.reference, source);

		assert.deepStrictEqual({
			attachedBeforeFailure, sameModel: reattached?.model === model, reused: reattached?.reused,
			reattachError: reattachError?.message, cached: cached.model === model,
		}, { attachedBeforeFailure: true, sameModel: true, reused: true, reattachError: undefined, cached: true });
	});

	test('waits for the remote network proxy before loading a returning source into the retained page, and holds it until the load settles', async () => {
		const pageLoaded = new DeferredPromise<void>();
		const { harness, input, events } = await createRetainedPageAwaitingProvider({ authority: 'ssh-remote+host' }, () => pageLoaded.p);
		const proxyReady = new DeferredPromise<void>();
		harness.setAcquireNetworkHandler(async network => {
			events.push(`acquire ${network.authority}`);
			await proxyReady.p;
			return { object: network, dispose: () => events.push(`release ${network.authority}`) };
		});
		harness.canvases.set([harness.canvas], undefined);
		const returning = harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);
		await timeout(0);
		const whileProxyStarts = [...events];
		proxyReady.complete();
		await timeout(0);
		const whileLoading = [...events];
		pageLoaded.complete();
		const resolution = await returning;

		assert.deepStrictEqual({ whileProxyStarts, whileLoading, loaded: events, reused: resolution.reused }, {
			whileProxyStarts: ['acquire ssh-remote+host'],
			whileLoading: ['acquire ssh-remote+host', 'load https://example.test/preview'],
			loaded: ['acquire ssh-remote+host', 'load https://example.test/preview', 'release ssh-remote+host'],
			reused: false,
		});
	});

	test('does not load a returning source superseded while its remote network proxy starts, and releases its hold', async () => {
		const { harness, input, events } = await createRetainedPageAwaitingProvider({ authority: 'ssh-remote+host' });
		const proxiesReady = [new DeferredPromise<void>(), new DeferredPromise<void>()];
		let acquisitions = 0;
		harness.setAcquireNetworkHandler(async network => {
			const acquisition = acquisitions++;
			events.push(`acquire ${acquisition}`);
			await proxiesReady[acquisition].p;
			return { object: network, dispose: () => events.push(`release ${acquisition}`) };
		});
		harness.canvases.set([harness.canvas], undefined);
		const returning = harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);
		const freshSource = URI.parse('http://127.0.0.1:54321/?token=fresh');
		harness.canvases.set([{ ...harness.canvas, source: freshSource }], undefined);
		const fresh = harness.canvasService.resolveCanvasModel(input.reference, freshSource);
		proxiesReady[0].complete();
		await assert.rejects(returning, CancellationError);
		proxiesReady[1].complete();
		const freshResolution = await fresh;

		assert.deepStrictEqual({ events, reused: freshResolution.reused }, {
			events: ['acquire 0', 'acquire 1', 'release 0', 'load http://127.0.0.1:54321/?token=fresh', 'release 1'],
			reused: false,
		});
	});

	test('loads a returning source into a retained local page right away without acquiring a network', async () => {
		const { harness, input, events } = await createRetainedPageAwaitingProvider(undefined);
		harness.setAcquireNetworkHandler(async network => {
			events.push(`acquire ${network.authority}`);
			return { object: network, dispose: () => { } };
		});
		harness.canvases.set([harness.canvas], undefined);
		const returning = harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);
		const whenRequested = [...events];
		const resolution = await returning;

		assert.deepStrictEqual({ whenRequested, settled: events, reused: resolution.reused }, {
			whenRequested: ['load https://example.test/preview'],
			settled: ['load https://example.test/preview'],
			reused: false,
		});
	});

	test('does not reveal Canvases while the setting is disabled', () => {
		const { opened } = createHarness(false);

		assert.deepStrictEqual(opened, []);
	});

	test('focuses an open canvas and reopens it after dismissal', async () => {
		const { canvasService, opened, openOptions, openSettled } = createHarness();
		const original = opened[0];
		await openSettled[0];
		await Promise.resolve();

		await canvasService.revealCanvas(original.reference);
		const focusedInput = opened[1];
		original.dispose();
		const reopenableAfterDismiss = canvasService.reopenableCanvases.get().length;
		await canvasService.revealCanvas(original.reference);

		assert.deepStrictEqual({
			focusedExistingInput: focusedInput === original,
			reopenableAfterDismiss,
			reopenedWithNewInput: opened[2] !== original,
			openOptions,
		}, {
			focusedExistingInput: true,
			reopenableAfterDismiss: 1,
			reopenedWithNewInput: true,
			openOptions: [
				{ pinned: true, revealIfOpened: true, preserveFocus: false },
				{ pinned: true, revealIfOpened: true, preserveFocus: false },
				{ pinned: true, revealIfOpened: true, preserveFocus: false },
			],
		});
	});

	test('closes Canvases when the setting is disabled', async () => {
		const harness = createHarness();

		await harness.setCanvasesEnabled(false);

		assert.deepStrictEqual({ opened: harness.opened.length, closed: harness.closeCount }, { opened: 1, closed: 1 });
	});

	test('keeps a dismissal across disabling and re-enabling Canvases', async () => {
		const harness = createHarness();
		harness.opened[0].dispose();

		await harness.setCanvasesEnabled(false);
		const reopenableWhileDisabled = harness.canvasService.reopenableCanvases.get().length;
		await harness.setCanvasesEnabled(true);

		assert.deepStrictEqual({
			opened: harness.opened.length,
			reopenableWhileDisabled,
			reopenable: harness.canvasService.reopenableCanvases.get().map(target => target.canvas.instanceId),
		}, { opened: 1, reopenableWhileDisabled: 0, reopenable: ['preview'] });
	});

	test('reopens a dismissed canvas from the Add Tab action state', async () => {
		const { canvasService, opened, openOptions } = createHarness();
		const original = opened[0];
		const reopenableInitially = canvasService.reopenableCanvases.get();

		original.dispose();
		const reopenableAfterDismiss = canvasService.reopenableCanvases.get();
		await canvasService.reopenCanvas(reopenableAfterDismiss[0].reference);

		assert.deepStrictEqual({
			reopenableInitially: reopenableInitially.length,
			reopenableAfterDismiss: reopenableAfterDismiss.map(target => ({
				title: target.canvas.title,
				instanceId: target.canvas.instanceId,
			})),
			reopenableAfterOpen: canvasService.reopenableCanvases.get().length,
			openCount: opened.length,
			reopenedResource: opened[1].reference.canvas.toString(),
			reopenedWithNewInput: opened[1] !== original,
			openOptions: openOptions[1],
		}, {
			reopenableInitially: 0,
			reopenableAfterDismiss: [{ title: 'Preview', instanceId: 'preview' }],
			reopenableAfterOpen: 0,
			openCount: 2,
			reopenedResource: 'agent-host-canvas:/preview',
			reopenedWithNewInput: true,
			openOptions: { pinned: true, revealIfOpened: true, preserveFocus: false },
		});
	});

	test('ignores a disposed matching editor when opening resolves undefined', async () => {
		const { canvasService, opened, setFindEditorsHandler, setOpenEditorHandler } = createHarness();
		const disposedInput = opened[0];
		disposedInput.dispose();
		const reopenable = canvasService.reopenableCanvases.get()[0];
		setOpenEditorHandler(() => Promise.resolve(undefined));
		setFindEditorsHandler(() => [upcastPartial<IEditorIdentifier>({ editor: disposedInput, groupId: 1 })]);

		await assert.rejects(canvasService.reopenCanvas(reopenable.reference), /Canvas editor failed to open/);

		assert.deepStrictEqual({
			openCount: opened.length,
			reopenable: canvasService.reopenableCanvases.get().map(target => target.canvas.resource.toString()),
		}, {
			openCount: 2,
			reopenable: ['agent-host-canvas:/preview'],
		});
	});

	test('cleans up after close rejection so the same canvas can open again', async () => {
		const { canvas, canvasService, canvases, closeSettled, opened, setCloseEditorsHandler } = createHarness();
		const original = opened[0];
		setCloseEditorsHandler(() => Promise.reject(new Error('close failed')));

		canvases.set([], undefined);
		await closeSettled[closeSettled.length - 1];
		setCloseEditorsHandler(() => Promise.resolve());
		canvases.set([canvas], undefined);

		assert.deepStrictEqual({
			originalDisposed: original.isDisposed(),
			openCount: opened.length,
			openedWithNewInput: opened[1] !== original,
			reopenable: canvasService.reopenableCanvases.get().length,
		}, {
			originalDisposed: true,
			openCount: 2,
			openedWithNewInput: true,
			reopenable: 0,
		});
	});

	test('accepts an undefined result when the canvas editor is already open', async () => {
		const { canvasService, opened, setFindEditorsHandler, setOpenEditorHandler } = createHarness();
		opened[0].dispose();
		const reopenable = canvasService.reopenableCanvases.get()[0];
		let openedInput: CanvasInput | undefined;
		setOpenEditorHandler(input => {
			openedInput = input;
			return Promise.resolve(undefined);
		});
		setFindEditorsHandler(() => openedInput
			? [upcastPartial<IEditorIdentifier>({ editor: openedInput, groupId: 1 })]
			: []);

		await canvasService.reopenCanvas(reopenable.reference);

		assert.deepStrictEqual({
			openCount: opened.length,
			reopenable: canvasService.reopenableCanvases.get().length,
		}, {
			openCount: 2,
			reopenable: 0,
		});
	});

	test('restores dismissal when reopening fails after switching chats', async () => {
		const { activeChat, canvasService, chat, opened, openSettled, setOpenEditorHandler } = createHarness();
		await openSettled[0];
		await Promise.resolve();
		opened[0].dispose();
		const reopenable = canvasService.reopenableCanvases.get()[0];
		const failedOpen = new DeferredPromise<undefined>();
		setOpenEditorHandler(() => failedOpen.p);

		const reopenRejected = assert.rejects(canvasService.reopenCanvas(reopenable.reference), /open failed/);
		activeChat.set(upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/other'),
			canvases: observableValue<readonly ISessionCanvas[] | undefined>('otherCanvases', []),
		}), undefined);
		await failedOpen.error(new Error('open failed'));
		await reopenRejected;
		activeChat.set(chat, undefined);

		assert.deepStrictEqual({
			openCount: opened.length,
			reopenable: canvasService.reopenableCanvases.get().map(target => target.canvas.resource.toString()),
		}, {
			openCount: 2,
			reopenable: ['agent-host-canvas:/preview'],
		});
	});

	test('does not let an older failed open clear a newer presentation', async () => {
		const { canvas, canvasService, canvases, opened, setOpenEditorHandler } = createHarness();
		opened[0].dispose();
		const reopenable = canvasService.reopenableCanvases.get()[0];
		const failedOpen = new DeferredPromise<undefined>();
		setOpenEditorHandler(() => failedOpen.p);

		const reopenRejected = assert.rejects(canvasService.reopenCanvas(reopenable.reference), /open failed/);
		canvases.set([], undefined);
		setOpenEditorHandler(input => Promise.resolve(upcastPartial<ITextDiffEditorPane>({ input })));
		canvases.set([canvas], undefined);
		await failedOpen.error(new Error('open failed'));
		await reopenRejected;
		canvases.set([{ ...canvas, status: 'updated' }], undefined);

		assert.deepStrictEqual({
			openCount: opened.length,
			reopenable: canvasService.reopenableCanvases.get().length,
		}, {
			openCount: 3,
			reopenable: 0,
		});
	});

	test('offers an automatically failed canvas reveal for manual reopening', async () => {
		const { canvas, canvasService, canvases, opened, openSettled, setOpenEditorHandler } = createHarness();
		const failedCanvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/failed'),
			instanceId: 'failed',
			title: 'Failed Preview',
			source: URI.parse('https://example.test/failed'),
		};
		const failedOpen = new DeferredPromise<undefined>();
		setOpenEditorHandler(() => failedOpen.p);

		canvases.set([canvas, failedCanvas], undefined);
		await failedOpen.error(new Error('automatic open failed'));
		await openSettled.at(-1);
		await Promise.resolve();
		canvases.set([canvas, { ...failedCanvas, status: 'retry' }], undefined);

		assert.deepStrictEqual({
			openCount: opened.length,
			reopenable: canvasService.reopenableCanvases.get().map(target => target.canvas.resource.toString()),
		}, {
			openCount: 2,
			reopenable: ['agent-host-canvas:/failed'],
		});
	});

	test('contributes the chat\'s running canvases to the Add Tab Canvas submenu, with their tab open or closed', async () => {
		const canvases: ISessionCanvas[] = [
			{ resource: URI.parse('agent-host-canvas:/preview-editor'), instanceId: 'editor', title: 'Preview', source: URI.parse('https://example.test/editor') },
			{ resource: URI.parse('agent-host-canvas:/preview-sidebar'), instanceId: 'sidebar', title: 'Preview', source: URI.parse('https://example.test/sidebar') },
			{ resource: URI.parse('agent-host-canvas:/preview-editor-title'), instanceId: 'dashboard', title: 'Preview (editor)', source: URI.parse('https://example.test/editor-title') },
			{ resource: URI.parse('agent-host-canvas:/dashboard'), instanceId: 'dashboard', title: 'Dashboard', source: URI.parse('https://example.test/dashboard') },
			{ resource: URI.parse('agent-host-canvas:/logs-numbered'), instanceId: undefined, title: 'Logs', source: URI.parse('https://example.test/logs-numbered') },
			{ resource: URI.parse('agent-host-canvas:/logs-semantic'), instanceId: '1', title: 'Logs', source: URI.parse('https://example.test/logs-semantic') },
		];
		const { canvasService, canvases: canvasStates, chat, contextService, opened } = createHarness(true, canvases);
		const registration = store.add(registerSessionCanvasActions(canvasService, emptyRegistryService, contextService));
		const getItems = () => MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas)
			.filter(isIMenuItem)
			.filter(item => item.command.id.startsWith(`${REOPEN_SESSION_CANVAS_COMMAND_ID}.`))
			.sort((first, second) => (first.order ?? 0) - (second.order ?? 0));
		const getTitles = () => getItems().map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value);
		const titlesWhileOpen = getTitles();
		for (const input of [...opened]) {
			input.dispose();
		}
		const getSubmenus = () => MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEditorTabsBarAddTab)
			.filter(isISubmenuItem)
			.filter(item => item.submenu === AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas);
		const getListSubmenus = () => MenuRegistry.getMenuItems(AgentsWindowMenus.SessionsEmptyEditorGroupAddTab)
			.filter(isISubmenuItem)
			.filter(item => item.submenu === AgentsWindowMenus.SessionsEditorTabsBarAddTabCanvas);
		const getActivityBarSubmenus = () => MenuRegistry.getMenuItems(Menus.SessionActivityBar)
			.filter(isISubmenuItem)
			.filter(item => item.submenu === AgentsWindowMenus.SessionActivityBarCanvas)
			// Only the entry of the Session Activity Bar beside the chat, in the main window.
			.filter(item => item.when?.evaluate({
				getValue: <T extends ContextKeyValue>(key: string) => (key === SessionActiveChatResourceContext.key ? chat.resource.toString() : key !== IsAuxiliaryWindowContext.key && key !== WindowCanvasesAvailableContext.key) as T,
			}) ?? true);
		const items = getItems();
		const submenus = getSubmenus();
		const activityBarSubmenus = getActivityBarSubmenus();
		const initialCommandIds = items.map(item => item.command.id);
		const when = submenus[0].when?.serialize() ?? '';
		const activityBarWhen = activityBarSubmenus[0]?.when?.serialize() ?? '';
		const listSubmenus = getListSubmenus();
		const itemWhen = items[0].when?.serialize() ?? '';
		canvasStates.set(canvases.map((canvas, index) => index === 1 ? { ...canvas, title: 'Preview Updated' } : canvas), undefined);
		const refreshedItems = getItems();
		await CommandsRegistry.getCommand(items[1].command.id)!.handler(upcastPartial<ServicesAccessor>({}));
		const remainingItems = getItems();
		const remainingTitles = getTitles();
		const remainingCommandIds = remainingItems.map(item => item.command.id);
		const staleCommandsRegistered = initialCommandIds.map(id => CommandsRegistry.getCommand(id) !== undefined);
		registration.dispose();

		assert.deepStrictEqual({
			submenuTitles: submenus.map(item => typeof item.title === 'string' ? item.title : item.title.value),
			titlesWhileOpen,
			titles: items.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value),
			groups: items.map(item => item.group),
			requiresChat: when.includes(ChatContextKeys.enabled.key),
			requiresSessionsWindow: when.includes(IsSessionsWindowContext.key),
			excludesAuxiliaryWindow: when.includes(`!${IsAuxiliaryWindowContext.key}`),
			requiresRightPane: when.includes(IsTopRightEditorGroupContext.key),
			listSubmenuWhenMatchesAddTab: listSubmenus.length === 1 && listSubmenus[0].when?.serialize() === when,
			activityBarSubmenuTitles: activityBarSubmenus.map(item => typeof item.title === 'string' ? item.title : item.title.value),
			activityBarRequiresChat: activityBarWhen.includes(ChatContextKeys.enabled.key),
			activityBarRequiresRightPane: activityBarWhen.includes(IsTopRightEditorGroupContext.key),
			itemRequiresChat: itemWhen.includes(ChatContextKeys.enabled.key),
			itemRequiresRightPane: itemWhen.includes(IsTopRightEditorGroupContext.key),
			reopenedResource: opened.at(-1)?.reference.canvas.toString(),
			refreshedCommandIds: refreshedItems.map(item => item.command.id),
			refreshedTitles: refreshedItems.map(item => typeof item.command.title === 'string' ? item.command.title : item.command.title.value),
			remainingTitles,
			initialCommandsRegisteredAfterReopen: staleCommandsRegistered,
			itemsAfterDispose: getItems().length,
			submenusAfterDispose: getSubmenus().length,
			listSubmenusAfterDispose: getListSubmenus().length,
			activityBarSubmenusAfterDispose: getActivityBarSubmenus().length,
			remainingCommandsAfterDispose: remainingCommandIds.map(id => CommandsRegistry.getCommand(id) !== undefined),
		}, {
			submenuTitles: ['Canvas'],
			titlesWhileOpen: ['Preview (editor, 2)', 'Preview (sidebar)', 'Preview (editor)', 'Dashboard', 'Logs (1)', 'Logs (1, 2)'],
			titles: ['Preview (editor, 2)', 'Preview (sidebar)', 'Preview (editor)', 'Dashboard', 'Logs (1)', 'Logs (1, 2)'],
			groups: ['1_running', '1_running', '1_running', '1_running', '1_running', '1_running'],
			requiresChat: true,
			requiresSessionsWindow: true,
			excludesAuxiliaryWindow: true,
			requiresRightPane: true,
			listSubmenuWhenMatchesAddTab: true,
			activityBarSubmenuTitles: ['Canvas'],
			activityBarRequiresChat: true,
			activityBarRequiresRightPane: false,
			itemRequiresChat: true,
			itemRequiresRightPane: false,
			reopenedResource: 'agent-host-canvas:/preview-sidebar',
			refreshedCommandIds: initialCommandIds,
			refreshedTitles: ['Preview', 'Preview Updated', 'Preview (editor)', 'Dashboard', 'Logs (1)', 'Logs (1, 2)'],
			remainingTitles: ['Preview', 'Preview Updated', 'Preview (editor)', 'Dashboard', 'Logs (1)', 'Logs (1, 2)'],
			initialCommandsRegisteredAfterReopen: [true, true, true, true, true, true],
			itemsAfterDispose: 0,
			submenusAfterDispose: 0,
			listSubmenusAfterDispose: 0,
			activityBarSubmenusAfterDispose: 0,
			remainingCommandsAfterDispose: [false, false, false, false, false, false],
		});
	});

	test('forgets a dismissed canvas when the provider removes its membership', () => {
		const { canvas, canvases, opened } = createHarness();
		opened[0].dispose();

		canvases.set([], undefined);
		canvases.set([canvas], undefined);

		assert.strictEqual(opened.length, 2);
	});

	test('forgets dismissed canvases when the owning session disappears', () => {
		const { activeSession, opened, session, sessionChanges } = createHarness();
		opened[0].dispose();
		activeSession.set(undefined, undefined);

		sessionChanges.fire({ added: [], changed: [], removed: [session] });
		activeSession.set(session, undefined);

		assert.strictEqual(opened.length, 2);
	});

	for (const kind of ['discarded', 'replaced'] as const) {
		test(`releases canvas owners and closes inputs of ${kind} drafts`, async () => {
			const harness = createHarness();
			await Promise.all(harness.openSettled);
			const input = harness.opened[0];
			harness.setFindEditorsHandler(() => [{ editor: input, groupId: 1 }]);
			const removed: string[] = [];
			store.add(harness.contextService.onDidRemoveOwner(owner => removed.push(owner.session.toString())));
			if (kind === 'discarded') {
				harness.activeSession.set(undefined, undefined);
				harness.draftDiscarded.fire(harness.session);
			} else {
				harness.draftReplaced.fire({ from: harness.session, to: { ...harness.session, resource: URI.parse('agent-host-session:/replacement') } });
				harness.activeSession.set(undefined, undefined);
			}
			await Promise.all(harness.closeSettled);
			const removedOnDraftEvent = [...removed];
			harness.sessionChanges.fire({ added: [], changed: [], removed: [harness.session] });
			harness.activeSession.set(harness.session, undefined);
			assert.deepStrictEqual({
				removed,
				removedOnDraftEvent,
				closed: harness.closeCount,
				reopened: harness.opened.length,
				oldInputDisposed: input.isDisposed(),
			}, { removed: [harness.session.resource.toString()], removedOnDraftEvent: [harness.session.resource.toString()], closed: 1, reopened: 2, oldInputDisposed: true });
		});

		test(`forgets dismissed canvases of ${kind} drafts`, () => {
			const harness = createHarness();
			harness.opened[0].dispose();
			if (kind === 'discarded') {
				harness.activeSession.set(undefined, undefined);
				harness.draftDiscarded.fire(harness.session);
			} else {
				harness.draftReplaced.fire({ from: harness.session, to: { ...harness.session, resource: URI.parse('agent-host-session:/replacement') } });
				harness.activeSession.set(undefined, undefined);
			}
			harness.activeSession.set(harness.session, undefined);
			assert.strictEqual(harness.opened.length, 2);
		});

		test(`repeated ${kind} drafts do not retain canvas owners`, () => {
			const harness = createHarness(true, []);
			const removed: string[] = [];
			store.add(harness.contextService.onDidRemoveOwner(owner => removed.push(owner.session.toString())));
			for (let i = 0; i < 36; i++) {
				const chat = { ...harness.chat, resource: URI.parse(`agent-host-chat:/draft-${i}/main`) };
				const draft = {
					...harness.session,
					resource: URI.parse(`agent-host-session:/draft-${i}`),
					activeChat: constObservable(chat),
					chats: constObservable([chat]),
				};
				harness.activeSession.set(draft, undefined);
				if (kind === 'discarded') {
					harness.activeSession.set(undefined, undefined);
					harness.draftDiscarded.fire(draft);
				} else {
					harness.draftReplaced.fire({ from: draft, to: harness.session });
				}
				harness.activeSession.set(harness.session, undefined);
			}
			assert.deepStrictEqual({
				// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers -- Inspect retention without a test-only API.
				retainedOwners: harness.contextService['knownOwners'].size,
				removed: removed.length,
			}, { retainedOwners: 1, removed: 36 });
		});
	}

	test('keeps canvas state when a replacement reuses the draft resource', () => {
		const harness = createHarness();
		harness.opened[0].dispose();
		const removed: string[] = [];
		store.add(harness.contextService.onDidRemoveOwner(owner => removed.push(owner.session.toString())));
		harness.draftReplaced.fire({ from: harness.session, to: { ...harness.session } });
		harness.activeSession.set(undefined, undefined);
		harness.activeSession.set(harness.session, undefined);
		assert.deepStrictEqual({ removed, opened: harness.opened.length }, { removed: [], opened: 1 });
	});

	test('forgets dismissed canvases when the owning session is archived', () => {
		const { activeSession, isArchived, opened, session, sessionChanges } = createHarness();
		opened[0].dispose();
		activeSession.set(undefined, undefined);
		isArchived.set(true, undefined);
		sessionChanges.fire({ added: [], changed: [session], removed: [] });
		isArchived.set(false, undefined);
		activeSession.set(session, undefined);

		assert.strictEqual(opened.length, 2);
	});

	test('metadata and source changes do not reveal a dismissed canvas', () => {
		const { canvas, canvases, opened } = createHarness();
		opened[0].dispose();
		canvases.set([{ ...canvas, title: 'Updated', source: URI.parse('https://example.test/replacement') }], undefined);
		assert.strictEqual(opened.length, 1);
	});

	test('metadata and source changes do not repeatedly reveal an open canvas', () => {
		const { canvas, canvases, opened } = createHarness();
		canvases.set([{ ...canvas, title: 'Updated', source: URI.parse('https://example.test/replacement') }], undefined);
		assert.strictEqual(opened.length, 1);
	});

	test('recovers an open canvas source after its provider reconnects without reopening it', () => {
		const { canvas, canvases, opened } = createHarness();
		const input = opened[0];
		canvases.set([{ ...canvas, source: undefined }], undefined);
		const whileDisconnected = input.canvas.get()?.source;
		const recoveredSource = URI.parse('https://example.test/reconnected');
		canvases.set([{ ...canvas, source: recoveredSource }], undefined);

		assert.deepStrictEqual({
			opened: opened.length,
			sameInput: opened[0] === input,
			whileDisconnected,
			recoveredSource: input.canvas.get()?.source?.toString(),
		}, {
			opened: 1,
			sameInput: true,
			whileDisconnected: undefined,
			recoveredSource: recoveredSource.toString(),
		});
	});

	test('temporary membership and canvas hydration do not forget dismissal', () => {
		const { canvas, canvases, opened } = createHarness();
		opened[0].dispose();
		canvases.set(undefined, undefined);
		canvases.set([{ ...canvas, instanceId: undefined, source: undefined }], undefined);
		canvases.set([canvas], undefined);
		assert.strictEqual(opened.length, 1);
	});

	test('suspends an admitted canvas for a working-set restore without recording a dismissal', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		const original = harness.opened[0];
		const serializationId = original.serializationId;
		assert.ok(serializationId);

		const restore = harness.editorWorkingSetService.beginRestore(owner(upcastPartial<ITestSessionWithChat>({
			resource: URI.parse('agent-host-session:/other'),
		})));
		const disposedBeforeApply = original.isDisposed();
		assert.strictEqual(harness.editorWorkingSetService.beginApply(owner(upcastPartial<ITestSessionWithChat>({
			resource: URI.parse('agent-host-session:/other'),
		}))), true);
		original.dispose();

		assert.deepStrictEqual({
			disposedBeforeApply,
			originalDisposed: original.isDisposed(),
			reopenable: harness.canvasService.reopenableCanvases.get().length,
			wrongOwnerRestore: harness.canvasService.restoreCanvasInput(serializationId),
		}, {
			disposedBeforeApply: false,
			originalDisposed: true,
			reopenable: 0,
			wrongOwnerRestore: undefined,
		});
		restore.dispose();
	});

	test('defers a newly advertised canvas until its working-set restore settles', () => {
		const harness = createHarness(true, []);
		const restore = harness.editorWorkingSetService.beginRestore(owner(harness.session));
		harness.canvases.set([harness.canvas], undefined);
		const openedWhileRestoring = harness.opened.length;
		restore.dispose();

		assert.deepStrictEqual({
			openedWhileRestoring,
			openedAfterRestore: harness.opened.length,
		}, {
			openedWhileRestoring: 0,
			openedAfterRestore: 1,
		});
	});

	test('an explicit reveal upgrades an in-flight fallback open to a focused reveal', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const original = harness.opened[0];
		const reference = original.reference;
		const other = owner(upcastPartial<ITestSessionWithChat>({ resource: URI.parse('agent-host-session:/other') }));
		const leaving = harness.editorWorkingSetService.beginRestore(other);
		assert.strictEqual(harness.editorWorkingSetService.beginApply(other), true);
		original.dispose();
		leaving.dispose();

		const fallbackGate = new DeferredPromise<ITextDiffEditorPane | undefined>();
		let fallbackPending = true;
		harness.setOpenEditorHandler(input => {
			if (fallbackPending) {
				fallbackPending = false;
				return fallbackGate.p;
			}
			return Promise.resolve(upcastPartial<ITextDiffEditorPane>({ input }));
		});
		const returning = harness.editorWorkingSetService.beginRestore(owner(harness.session));
		assert.strictEqual(harness.editorWorkingSetService.beginApply(owner(harness.session)), true);
		returning.dispose();
		const reveal = harness.canvasService.revealCanvas(reference);
		fallbackGate.complete(upcastPartial<ITextDiffEditorPane>({ input: harness.opened.at(-1) }));
		await reveal;

		assert.deepStrictEqual(harness.openOptions.slice(1), [
			{ pinned: true, preserveFocus: true, inactive: true, activation: EditorActivation.PRESERVE },
			{ pinned: true, revealIfOpened: true, preserveFocus: false },
		]);
	});

	test('restores an admitted sibling-chat canvas with current metadata in a session-shared working set', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		const original = harness.opened[0];
		const serializationId = original.serializationId;
		assert.ok(serializationId);
		const otherSession = upcastPartial<ITestSessionWithChat>({ resource: URI.parse('agent-host-session:/other') });
		const leaving = harness.editorWorkingSetService.beginRestore(owner(otherSession));
		assert.strictEqual(harness.editorWorkingSetService.beginApply(owner(otherSession)), true);
		original.dispose();
		leaving.dispose();

		const peer = upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/peer'),
			canvases: observableValue<readonly ISessionCanvas[] | undefined>('peerCanvases', []),
		});
		harness.chats.set([harness.chat, peer], undefined);
		harness.activeChat.set(peer, undefined);
		const freshSource = URI.parse('https://example.test/fresh');
		harness.canvases.set([{ ...harness.canvas, source: freshSource }], undefined);

		const returning = harness.editorWorkingSetService.beginRestore(owner(harness.session));
		const restored = harness.canvasService.restoreCanvasInput(serializationId);

		assert.deepStrictEqual({
			restored: !!restored,
			chat: restored?.reference.chat.toString(),
			source: restored?.canvas.get()?.source?.toString(),
		}, {
			restored: true,
			chat: 'agent-host-chat:/session/main',
			source: freshSource.toString(),
		});
		returning.dispose();
	});

	test('rejects an admitted sibling-chat canvas after authoritative membership removal', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		const original = harness.opened[0];
		const serializationId = original.serializationId;
		assert.ok(serializationId);
		const otherSession = upcastPartial<ITestSessionWithChat>({ resource: URI.parse('agent-host-session:/other') });
		const leaving = harness.editorWorkingSetService.beginRestore(owner(otherSession));
		assert.strictEqual(harness.editorWorkingSetService.beginApply(owner(otherSession)), true);
		original.dispose();
		leaving.dispose();

		const peer = upcastPartial<IChat>({
			resource: URI.parse('agent-host-chat:/session/peer'),
			canvases: observableValue<readonly ISessionCanvas[] | undefined>('peerCanvases', []),
		});
		harness.chats.set([harness.chat, peer], undefined);
		harness.activeChat.set(peer, undefined);
		harness.canvases.set([], undefined);
		const returning = harness.editorWorkingSetService.beginRestore(owner(harness.session));

		assert.strictEqual(harness.canvasService.restoreCanvasInput(serializationId), undefined);
		returning.dispose();
	});

	test('invalidates admitted and dismissed canvases when their chat is deleted', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		const serializationId = harness.opened[0].serializationId;
		assert.ok(serializationId);
		harness.chatDeleted.fire({
			session: harness.session,
			sessionResource: harness.session.resource,
			chatResource: harness.chat.resource,
		});
		const restore = harness.editorWorkingSetService.beginRestore(owner(harness.session));
		const restoredAfterDelete = harness.canvasService.restoreCanvasInput(serializationId);
		restore.dispose();

		const dismissedHarness = createHarness();
		await dismissedHarness.openSettled[0];
		dismissedHarness.opened[0].dispose();
		const reopenableBeforeDelete = dismissedHarness.canvasService.reopenableCanvases.get().length;
		dismissedHarness.chatDeleted.fire({
			session: dismissedHarness.session,
			sessionResource: dismissedHarness.session.resource,
			chatResource: dismissedHarness.chat.resource,
		});
		assert.deepStrictEqual({
			reopenableBeforeDelete,
			reopenableAfterDelete: dismissedHarness.canvasService.reopenableCanvases.get().length,
			restoredAfterDelete,
		}, {
			reopenableBeforeDelete: 1,
			reopenableAfterDelete: 0,
			restoredAfterDelete: undefined,
		});
	});

	test('restricts presentation to the active conversation without closing inactive inputs', () => {
		const { activeSession, session, opened, canvasService } = createHarness();
		const input = opened[0];
		activeSession.set(undefined, undefined);
		const hidden = canvasService.isOwnerPresentable(input.reference);
		activeSession.set(session, undefined);
		assert.deepStrictEqual({ hidden, restored: canvasService.isOwnerPresentable(input.reference), disposed: input.isDisposed() }, { hidden: false, restored: true, disposed: false });
	});

	test('presents a pinned canvas of a hidden chat only on its page, never as an editor beside the active chat', async () => {
		const harness = createHarness(true, []);
		const pinnedCanvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/pinned'),
			instanceId: 'pinned',
			title: 'Pinned',
			source: URI.parse('https://example.test/pinned'),
		};
		const otherChat = upcastPartial<IChat>({ resource: URI.parse('agent-host-chat:/session/other'), canvases: observableValue('otherCanvases', [pinnedCanvas]) });
		harness.chats.set([harness.chat, otherChat], undefined);
		const reference: ICanvasReference = { providerId: harness.session.providerId, session: harness.session.resource, chat: otherChat.resource, canvas: pinnedCanvas.resource };
		let created = 0;
		let disposed = 0;
		harness.setCreateBrowserModelHandler(async () => {
			created++;
			return upcastPartial<IBrowserViewModel>({ onWillDispose: Event.None, dispose: () => disposed++ });
		});
		const presentability = () => ({
			ownerPresentable: harness.canvasService.isOwnerPresentable(reference),
			presentable: harness.canvasService.isPresentable(reference),
			tracked: harness.contextService.getTrackedCanvas(reference)?.title,
		});

		harness.pinnedCanvases.pin(reference, pinnedCanvas);
		const pinnedOnly = presentability();
		const rejectedWhileHidden = await harness.canvasService.resolveCanvasModel(reference, pinnedCanvas.source!).then(() => false, () => true);
		harness.showPinnedCanvasPage(reference);
		const shown = presentability();
		const first = await harness.canvasService.resolveCanvasModel(reference, pinnedCanvas.source!);
		const second = await harness.canvasService.resolveCanvasModel(reference, pinnedCanvas.source!);
		harness.showPinnedCanvasPage(undefined);
		const retainedWhileHidden = disposed;
		harness.pinnedCanvases.unpin(reference);

		assert.deepStrictEqual({
			pinnedOnly,
			rejectedWhileHidden,
			shown,
			reused: [first.reused, second.reused],
			created,
			retainedWhileHidden,
			disposedAfterUnpin: disposed,
			opened: harness.opened.length,
		}, {
			pinnedOnly: { ownerPresentable: false, presentable: false, tracked: 'Pinned' },
			rejectedWhileHidden: true,
			shown: { ownerPresentable: false, presentable: true, tracked: 'Pinned' },
			reused: [false, true],
			created: 1,
			retainedWhileHidden: 0,
			disposedAfterUnpin: 1,
			opened: 0,
		});
	});

	test('loads the new source of a pinned canvas that its page sees before the canvas service reconciles it', async () => {
		const harness = createHarness(true, []);
		const pinnedCanvas: ISessionCanvas = {
			resource: URI.parse('agent-host-canvas:/pinned'),
			instanceId: 'pinned',
			title: 'Pinned',
			source: URI.parse('https://example.test/pinned'),
		};
		const otherCanvases = observableValue<readonly ISessionCanvas[] | undefined>('otherCanvases', [pinnedCanvas]);
		const otherChat = upcastPartial<IChat>({ resource: URI.parse('agent-host-chat:/session/other'), canvases: otherCanvases });
		harness.chats.set([harness.chat, otherChat], undefined);
		const reference: ICanvasReference = { providerId: harness.session.providerId, session: harness.session.resource, chat: otherChat.resource, canvas: pinnedCanvas.resource };
		const models: string[] = [];
		harness.setCreateBrowserModelHandler(async url => {
			models.push(`create ${url}`);
			return upcastPartial<IBrowserViewModel>({
				onWillDispose: Event.None,
				loadURL: async next => { models.push(`navigate ${next}`); },
				dispose: () => models.push(`dispose ${url}`),
			});
		});
		harness.pinnedCanvases.pin(reference, pinnedCanvas);
		harness.showPinnedCanvasPage(reference);
		await harness.canvasService.resolveCanvasModel(reference, pinnedCanvas.source!);

		// The canvas restarts with a new source, and the page asks for it before the service reconciles the same update.
		const restarted: ISessionCanvas = { ...pinnedCanvas, source: URI.parse('https://example.test/pinned?restarted') };
		let resolution: Promise<ICanvasModelResolution> | undefined;
		transaction(tx => {
			otherCanvases.set([restarted], tx);
			harness.pinnedCanvases.pin(reference, restarted);
			resolution = harness.canvasService.resolveCanvasModel(reference, restarted.source!);
		});
		const result = await resolution!;

		assert.deepStrictEqual({ reused: result.reused, models }, {
			reused: false,
			// The retained page loads the new source in place.
			models: ['create https://example.test/pinned', 'navigate https://example.test/pinned?restarted'],
		});
	});

	test('keeps the model a pinned canvas page shows when the user closes its editor tab, and releases it once unpinned', async () => {
		const harness = createHarness();
		await harness.openSettled[0];
		await Promise.resolve();
		const input = harness.opened[0];
		const models: string[] = [];
		harness.setCreateBrowserModelHandler(async () => {
			models.push('create');
			return upcastPartial<IBrowserViewModel>({ onWillDispose: Event.None, dispose: () => models.push('dispose') });
		});
		harness.pinnedCanvases.pin(input.reference, harness.canvas);
		harness.showPinnedCanvasPage(input.reference);
		const shown = await harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!);

		input.dispose();
		const afterTabClose = {
			models: [...models],
			sameModel: (await harness.canvasService.resolveCanvasModel(input.reference, harness.canvas.source!)).model === shown.model,
			reopened: harness.opened.length,
		};
		harness.showPinnedCanvasPage(undefined);
		const whilePinned = [...models];
		harness.pinnedCanvases.unpin(input.reference);

		assert.deepStrictEqual({ afterTabClose, whilePinned, afterUnpin: models }, {
			afterTabClose: { models: ['create'], sameModel: true, reopened: 1 },
			whilePinned: ['create'],
			afterUnpin: ['create', 'dispose'],
		});
	});

	test('keeps an open canvas in its main-window group while an auxiliary window is active', () => {
		const input = upcastPartial<CanvasInput>({});
		const activeGroup = upcastPartial<IEditorGroup>({ id: 1, windowId: 1, contains: () => false });
		const canvasGroup = upcastPartial<IEditorGroup>({ id: 2, windowId: 1, contains: candidate => candidate === input });
		let activeWindowId = 1;
		const contextService = store.add(new SessionCanvasContextService(
			sessionHostServiceOf(store, { mainWindowActiveSession: constObservable(undefined), gridShown: constObservable([]), windowSessions: constObservable([]) }),
			focusedSessionHostServiceOf(constObservable(undefined)),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, onDidDeleteChat: Event.None, onDidDiscardNewSession: Event.None, onDidReplaceNewDraftSession: Event.None }),
			upcastPartial<IEditorGroupsService>({
				get activeGroup() { return upcastPartial<IEditorGroup>({ windowId: activeWindowId }); },
				mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ activeGroup, groups: [activeGroup, canvasGroup], windowId: 1 }),
			}),
			new SessionEditorWorkingSetService(),
			upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
			upcastPartial<IChatService>({ chatModels: constObservable([]), getSession: () => undefined }),
			upcastPartial<ICustomViewService>({ activeCustomView: constObservable(undefined) }),
			createPinnedCanvases().service,
			upcastPartial<IChatWindowService>({ getWindow: () => undefined, windows: constObservable([]) }),
		));
		const owner = { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/session'), chat: URI.parse('agent-host-chat:/session/main') };
		const mainWindow = contextService.getEditorGroup(owner, input, false)?.id;
		activeWindowId = 2;

		assert.deepStrictEqual({
			mainWindow,
			auxiliaryOpen: contextService.getEditorGroup(owner, input, false)?.id,
			auxiliaryNew: contextService.getEditorGroup(owner, upcastPartial<CanvasInput>({}), false)?.id,
			restore: contextService.getEditorGroup(owner, input, true)?.id,
		}, { mainWindow: undefined, auxiliaryOpen: 2, auxiliaryNew: 1, restore: 1 });
	});

	test('opens a canvas in the window that shows its chat, not in the window that has focus', () => {
		const input = upcastPartial<CanvasInput>({});
		const mainGroup = upcastPartial<IEditorGroup>({ id: 1, windowId: 1, contains: () => false });
		const chatWindowGroup = upcastPartial<IEditorGroup>({ id: 2, windowId: 2, contains: () => false });
		const chatWindowCanvasGroup = upcastPartial<IEditorGroup>({ id: 3, windowId: 2, contains: candidate => candidate === input });
		const otherChatWindowGroup = upcastPartial<IEditorGroup>({ id: 4, windowId: 3, contains: () => false });
		const chatWindows = new Map([
			[2, upcastPartial<IChatWindow>({ mainPart: upcastPartial<IChatWindow['mainPart']>({ activeGroup: chatWindowGroup, groups: [chatWindowGroup, chatWindowCanvasGroup] }) })],
			[3, upcastPartial<IChatWindow>({ mainPart: upcastPartial<IChatWindow['mainPart']>({ activeGroup: otherChatWindowGroup, groups: [otherChatWindowGroup] }) })],
		]);
		const owner = { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/session'), chat: URI.parse('agent-host-chat:/session/main') };
		const notShown = { ...owner, chat: URI.parse('agent-host-chat:/session/side') };
		// The chat window with id 2 shows the owner's chat.
		const chatWindowHost = upcastPartial<ISessionHost>({ kind: SessionHostKind.ChatWindow, parent: undefined, windowId: constObservable(2) });
		// Focus, and the active group, are in another chat window, then in the main window.
		let activeGroupWindowId = 3;
		const contextService = store.add(new SessionCanvasContextService(
			upcastPartial<ISessionHostService>({ getHostOfChat: chat => isEqual(chat, owner.chat) ? chatWindowHost : undefined }),
			focusedSessionHostServiceOf(constObservable(undefined)),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, onDidDeleteChat: Event.None, onDidDiscardNewSession: Event.None, onDidReplaceNewDraftSession: Event.None }),
			upcastPartial<IEditorGroupsService>({
				get activeGroup() { return upcastPartial<IEditorGroup>({ windowId: activeGroupWindowId }); },
				mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ activeGroup: mainGroup, groups: [mainGroup], windowId: 1 }),
			}),
			new SessionEditorWorkingSetService(),
			upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
			upcastPartial<IChatService>({ chatModels: constObservable([]), getSession: () => undefined }),
			upcastPartial<ICustomViewService>({ activeCustomView: constObservable(undefined) }),
			createPinnedCanvases().service,
			upcastPartial<IChatWindowService>({ getWindow: windowId => chatWindows.get(windowId), windows: constObservable([]) }),
		));
		const fromOtherChatWindow = { open: contextService.getEditorGroup(owner, input, false)?.id, new: contextService.getEditorGroup(owner, upcastPartial<CanvasInput>({}), false)?.id };
		activeGroupWindowId = 1;
		const fromMainWindow = contextService.getEditorGroup(owner, upcastPartial<CanvasInput>({}), false)?.id;
		activeGroupWindowId = 2;
		const ofChatNotShown = contextService.getEditorGroup(notShown, upcastPartial<CanvasInput>({}), false)?.id;

		assert.deepStrictEqual({ fromOtherChatWindow, fromMainWindow, ofChatNotShown }, { fromOtherChatWindow: { open: 3, new: 2 }, fromMainWindow: 2, ofChatNotShown: 1 });
	});

	test('a chat window presents the canvases of the chat it shows, in any of its groups, whichever session the main window shows; other windows and chats do not', () => {
		const chatWindowChat = URI.parse('agent-host-chat:/session/main');
		const chatWindows = new Map([
			[2, upcastPartial<IChatWindow>({ windowId: 2, chat: constObservable(chatWindowChat), chats: constObservable([chatWindowChat]) })],
		]);
		const contextService = store.add(new SessionCanvasContextService(
			sessionHostServiceOf(store, { mainWindowActiveSession: constObservable(undefined), gridShown: constObservable([]), windowSessions: constObservable([]) }),
			focusedSessionHostServiceOf(constObservable(undefined)),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, onDidDeleteChat: Event.None, onDidDiscardNewSession: Event.None, onDidReplaceNewDraftSession: Event.None, getSessionForChatResource: () => undefined }),
			upcastPartial<IEditorGroupsService>({}),
			new SessionEditorWorkingSetService(),
			upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
			upcastPartial<IChatService>({ chatModels: constObservable([]), getSession: () => undefined }),
			upcastPartial<ICustomViewService>({ activeCustomView: constObservable(undefined) }),
			createPinnedCanvases().service,
			upcastPartial<IChatWindowService>({ getWindow: windowId => chatWindows.get(windowId), windows: constObservable([...chatWindows.values()]) }),
		));
		const owner = { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/session'), chat: chatWindowChat };
		const otherChat = { ...owner, chat: URI.parse('agent-host-chat:/session/other') };
		const group = (windowId: number) => upcastPartial<IEditorGroup>({ windowId });

		assert.deepStrictEqual({
			ownChatInItsWindow: contextService.canPresentInGroup(owner, group(2)),
			otherChatInTheWindow: contextService.canPresentInGroup(otherChat, group(2)),
			inAnotherWindow: contextService.canPresentInGroup(owner, group(3)),
			ownChatOutsideWorkingSets: contextService.presentsOutsideWorkingSets(owner),
			otherChatOutsideWorkingSets: contextService.presentsOutsideWorkingSets(otherChat),
		}, { ownChatInItsWindow: true, otherChatInTheWindow: false, inAnotherWindow: false, ownChatOutsideWorkingSets: true, otherChatOutsideWorkingSets: false });
	});

	test('a chat window keeps presenting the canvases of its chat while another of its chats is active, until the chat leaves it', () => {
		const ownerChat = URI.parse('agent-host-chat:/session/main');
		const nestedChat = URI.parse('agent-host-chat:/session/nested');
		const activeChat = observableValue<URI>('activeChat', ownerChat);
		const windowChats = observableValue<readonly URI[]>('windowChats', [ownerChat]);
		const chatWindow = upcastPartial<IChatWindow>({ windowId: 2, chat: activeChat, chats: windowChats });
		const editorGroupsService = upcastPartial<IEditorGroupsService>({ mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ windowId: 1 }) });
		const contextService = store.add(new SessionCanvasContextService(
			sessionHostServiceOf(store, { mainWindowActiveSession: constObservable(undefined), gridShown: constObservable([]), windowSessions: constObservable([]) }),
			focusedSessionHostServiceOf(constObservable(undefined)),
			upcastPartial<ISessionsManagementService>({ onDidChangeSessions: Event.None, onDidDeleteChat: Event.None, onDidDiscardNewSession: Event.None, onDidReplaceNewDraftSession: Event.None, getSessionForChatResource: () => undefined }),
			editorGroupsService,
			new SessionEditorWorkingSetService(),
			upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
			upcastPartial<IChatService>({ chatModels: constObservable([]), getSession: () => undefined }),
			upcastPartial<ICustomViewService>({ activeCustomView: constObservable(undefined) }),
			createPinnedCanvases().service,
			upcastPartial<IChatWindowService>({ getWindow: windowId => windowId === 2 ? chatWindow : undefined, windows: constObservable([chatWindow]) }),
		));
		const owner = { providerId: 'local-agent-host', session: URI.parse('agent-host-session:/session'), chat: ownerChat };
		const canPresent = () => ({
			chatWindow: canPresentCanvasInGroup(owner, upcastPartial<IEditorGroup>({ windowId: 2 }), editorGroupsService, contextService),
			mainWindow: canPresentCanvasInGroup(owner, upcastPartial<IEditorGroup>({ windowId: 1 }), editorGroupsService, contextService),
		});

		// What a reader of the chat window's answer sees as it changes, so that canvases close where they no longer show.
		const observed: boolean[] = [];
		store.add(autorun(reader => observed.push(canPresentCanvasInGroup(owner, upcastPartial<IEditorGroup>({ windowId: 2 }), editorGroupsService, contextService, reader))));

		const ownerActive = canPresent();
		transaction(tx => {
			windowChats.set([ownerChat, nestedChat], tx);
			activeChat.set(nestedChat, tx);
		});
		const anotherChatActive = canPresent();
		windowChats.set([nestedChat], undefined);
		const ownerLeft = canPresent();

		assert.deepStrictEqual({ ownerActive, anotherChatActive, ownerLeft, observed }, {
			ownerActive: { chatWindow: true, mainWindow: true },
			anotherChatActive: { chatWindow: true, mainWindow: true },
			ownerLeft: { chatWindow: false, mainWindow: true },
			observed: [true, true, false],
		});
	});

	test('the canvases of the chat a chat window shows, and of the main window\'s chat, stay presentable and tracked while another window has focus', () => {
		const createSession = (name: string) => {
			const chat = upcastPartial<IChat>({ resource: URI.parse(`agent-host-chat:/${name}/main`), canvases: constObservable([]) });
			return upcastPartial<ITestSessionWithChat>({
				providerId: 'local-agent-host',
				resource: URI.parse(`agent-host-session:/${name}`),
				activeChat: constObservable(chat),
				chats: constObservable([chat]),
				capabilities: constObservable<ISessionCapabilities>({ supportsCanvases: true, supportsMultipleChats: false }),
			});
		};
		const mainWindowSession = createSession('main');
		const chatWindowSession = createSession('chatWindow');
		const otherSession = createSession('other');
		// The session of the window with focus: the chat window's, then another window's.
		const focusedSession = observableValue<ITestSessionWithChat | undefined>('activeSession', chatWindowSession);
		const contextService = store.add(new SessionCanvasContextService(
			sessionHostServiceOf(store, { mainWindowActiveSession: constObservable<ITestSessionWithChat | undefined>(mainWindowSession), gridShown: constObservable([]), windowSessions: constObservable([chatWindowSession]) }),
			focusedSessionHostServiceOf(focusedSession),
			upcastPartial<ISessionsManagementService>({
				onDidChangeSessions: Event.None,
				onDidDeleteChat: Event.None,
				onDidDiscardNewSession: Event.None,
				onDidReplaceNewDraftSession: Event.None,
				getSessionForChatResource: () => undefined,
				getSession: resource => [mainWindowSession, chatWindowSession, otherSession].find(session => session.resource.toString() === resource.toString()),
			}),
			upcastPartial<IEditorGroupsService>({}),
			new SessionEditorWorkingSetService(),
			upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
			upcastPartial<IChatService>({ chatModels: constObservable([]), getSession: () => undefined }),
			upcastPartial<ICustomViewService>({ activeCustomView: constObservable(undefined) }),
			createPinnedCanvases().service,
			upcastPartial<IChatWindowService>({ getWindow: () => undefined, windows: constObservable([upcastPartial<IChatWindow>({ chat: constObservable(chatWindowSession.activeChat.get().resource), chats: constObservable([chatWindowSession.activeChat.get().resource]) })]) }),
		));
		const ownerOf = (session: ITestSessionWithChat) => ({ providerId: session.providerId, session: session.resource, chat: session.activeChat.get().resource });
		const presentable = () => ({
			chatWindow: { visible: contextService.isOwnerVisible(ownerOf(chatWindowSession)), context: !!contextService.getContext(ownerOf(chatWindowSession)) },
			mainWindow: { visible: contextService.isOwnerVisible(ownerOf(mainWindowSession)), context: !!contextService.getContext(ownerOf(mainWindowSession)) },
			other: { visible: contextService.isOwnerVisible(ownerOf(otherSession)), context: !!contextService.getContext(ownerOf(otherSession)) },
		});
		const contexts = () => contextService.contexts.get().map(context => ({ chat: context.owner.chat.toString(), background: context.background }));
		const chatWindowFocused = { ...presentable(), contexts: contexts() };
		focusedSession.set(otherSession, undefined);
		const otherWindowFocused = { ...presentable(), contexts: contexts() };

		const expected = { chatWindow: { visible: true, context: true }, mainWindow: { visible: true, context: true }, other: { visible: false, context: false } };
		assert.deepStrictEqual({ chatWindowFocused, otherWindowFocused }, {
			chatWindowFocused: { ...expected, contexts: [{ chat: 'agent-host-chat:/chatWindow/main', background: false }, { chat: 'agent-host-chat:/main/main', background: true }] },
			otherWindowFocused: { ...expected, contexts: [{ chat: 'agent-host-chat:/other/main', background: false }, { chat: 'agent-host-chat:/main/main', background: true }] },
		});
	});
	suite('chat window chats', () => {
		const createFixture = (focusedInWindow: boolean) => {
			const observations = { count: 0, dropped: [] as string[] };
			const createChat = (name: string) => {
				let held = 0;
				return upcastPartial<IChat>({
					resource: URI.parse(`agent-host-chat:/session/${name}`),
					canvases: constObservable([]),
					observeCanvases: () => {
						observations.count++;
						held++;
						return toDisposable(() => {
							observations.count--;
							if (--held === 0) {
								observations.dropped.push(name);
							}
						});
					},
				});
			};
			const chatA = createChat('a');
			const chatB = createChat('b');
			const createSession = (name: string, chat: IChat, chats: IObservable<readonly IChat[]> = constObservable([chat])) => upcastPartial<ITestSessionWithChat>({
				providerId: 'local-agent-host',
				resource: URI.parse(`agent-host-session:/${name}`),
				activeChat: constObservable(chat),
				chats,
				capabilities: constObservable<ISessionCapabilities>({ supportsCanvases: true, supportsMultipleChats: true }),
			});
			// The chats belong to different sessions, as the chats of one chat window may.
			const session = createSession('session', chatA);
			const sessionBChats = observableValue<readonly IChat[]>('sessionBChats', [chatB]);
			const sessionB = createSession('sessionB', chatB, sessionBChats);
			const windowHost = upcastPartial<ISessionHost>({ kind: SessionHostKind.ChatWindow, parent: undefined, windowId: constObservable(2), session: constObservable(session), chat: constObservable(chatA) });
			const chatWindowGroup = upcastPartial<IEditorGroup>({ id: 2, windowId: 2, contains: () => false });
			const windowChats = observableValue<readonly URI[]>('windowChats', [chatA.resource]);
			const chatWindow = upcastPartial<IChatWindow>({
				windowId: 2,
				chat: constObservable(chatA.resource),
				chats: windowChats,
				mainPart: upcastPartial<IChatWindow['mainPart']>({ activeGroup: chatWindowGroup, groups: [chatWindowGroup] }),
			});
			const contextService = store.add(new SessionCanvasContextService(
				upcastPartial<ISessionHostService>({
					getHostOfChat: chat => isEqual(chat, chatA.resource) ? windowHost : undefined,
					getHostOfWindow: windowId => windowId === 2 ? windowHost : undefined,
				}),
				// Focus is elsewhere, in a window that shows no session.
				focusedInWindow ? upcastPartial<IFocusedSessionHostService>({ focusedHost: constObservable(windowHost) }) : focusedSessionHostServiceOf(constObservable(undefined)),
				upcastPartial<ISessionsManagementService>({
					getSessionForChatResource: resource => isEqual(resource, chatA.resource) ? { session, chat: chatA } : isEqual(resource, chatB.resource) ? { session: sessionB, chat: sessionBChats.get()[0] } : undefined,
					onDidChangeSessions: Event.None,
					onDidDeleteChat: Event.None,
					onDidDiscardNewSession: Event.None,
					onDidReplaceNewDraftSession: Event.None,
				}),
				upcastPartial<IEditorGroupsService>({
					activeGroup: upcastPartial<IEditorGroup>({ windowId: 1 }),
					mainPart: upcastPartial<IEditorGroupsService['mainPart']>({ activeGroup: upcastPartial<IEditorGroup>({ id: 1, windowId: 1 }), windowId: 1 }),
				}),
				new SessionEditorWorkingSetService(),
				upcastPartial<IAgentWorkbenchLayoutService>({ suppressEditorPartAutoVisibility: () => Disposable.None }),
				upcastPartial<IChatService>({ chatModels: constObservable([]), getSession: () => undefined }),
				upcastPartial<ICustomViewService>({ activeCustomView: constObservable(undefined) }),
				createPinnedCanvases().service,
				upcastPartial<IChatWindowService>({ getWindow: windowId => windowId === 2 ? chatWindow : undefined, windows: constObservable([chatWindow]) }),
			));
			const ownerOf = (chat: IChat) => ({ providerId: session.providerId, session: (chat === chatA ? session : sessionB).resource, chat: chat.resource });
			const snapshot = () => ({
				contexts: contextService.contexts.get().map(context => ({ chat: context.owner.chat.path, background: context.background })),
				visible: [chatA, chatB].map(chat => contextService.isOwnerVisible(ownerOf(chat))),
				group: [chatA, chatB].map(chat => contextService.getEditorGroup(ownerOf(chat), upcastPartial<CanvasInput>({}), false)?.id),
			});
			return { contextService, snapshot, windowChats, sessionBChats, chatA, chatB, observations, ownerOf };
		};
		const setup = (focusedInWindow: boolean) => {
			const fixture = createFixture(focusedInWindow);
			// Another chat joins the window while it is not the active chat.
			fixture.windowChats.set([fixture.chatA.resource, fixture.chatB.resource], undefined);
			return fixture.snapshot();
		};

		test('a chat window contributes a context for each of its chats, whichever session owns them, and opens in its own group', () => {
			assert.deepStrictEqual(setup(false), {
				contexts: [{ chat: '/session/a', background: true }, { chat: '/session/b', background: true }],
				visible: [true, true],
				group: [2, 2],
			});
		});

		test('a focused chat window restores its canvases without taking focus', () => {
			assert.deepStrictEqual(setup(true).contexts, [{ chat: '/session/a', background: true }, { chat: '/session/b', background: true }]);
		});

		test('a restored canvas of a chat in a chat window opens in that window, not the main window', () => {
			const { contextService, windowChats, chatA, chatB, ownerOf } = createFixture(false);
			windowChats.set([chatA.resource, chatB.resource], undefined);
			assert.deepStrictEqual([chatA, chatB].map(chat => contextService.getEditorGroup(ownerOf(chat), upcastPartial<CanvasInput>({}), true)?.id), [2, 2]);
		});

		test('canvases of every chat a chat window shows are observed, and released when the chat leaves', () => {
			const { windowChats, observations, chatA, chatB } = createFixture(false);
			const initial = observations.count;
			windowChats.set([chatA.resource, chatB.resource], undefined);
			const joined = observations.count;
			windowChats.set([chatA.resource], undefined);
			assert.deepStrictEqual({ initial, joined, left: observations.count }, { initial: 1, joined: 2, left: 1 });
		});

		test('a chat joining or leaving a window never drops the observation of an unchanged chat', () => {
			const { windowChats, observations, chatA, chatB } = createFixture(false);
			windowChats.set([chatA.resource, chatB.resource], undefined);
			windowChats.set([chatA.resource], undefined);
			assert.deepStrictEqual(observations.dropped, ['b']);
		});

		test('an inactive chat replaced under the same resource contributes its new canvases', () => {
			const { contextService, windowChats, sessionBChats, chatA, chatB } = createFixture(false);
			windowChats.set([chatA.resource, chatB.resource], undefined);
			// The context is observed before the replacement, as in a running window.
			let observed: ICanvasContext | undefined;
			store.add(autorun(reader => {
				observed = contextService.contexts.read(reader).find(context => context.owner.chat.path === '/session/b');
			}));
			const replacementCanvases = constObservable<readonly ICanvas[]>([]);
			sessionBChats.set([upcastPartial<IChat>({ resource: chatB.resource, canvases: replacementCanvases })], undefined);
			assert.strictEqual(observed?.canvases, replacementCanvases);
		});

		test('contexts does not re-emit on unrelated session or chat model changes, but emits on real context changes', () => {
			const harness = createHarness();
			let notifications = 0;
			let latest: readonly ICanvasContext[] = [];
			store.add(autorun(reader => {
				latest = harness.contextService.contexts.read(reader);
				notifications++;
			}));
			const initialNotifications = notifications;
			const initialProvider = latest[0]?.definitionProvider;

			// Unrelated session and chat-model updates leave the resolved context unchanged.
			harness.sessionChanges.fire({ added: [], removed: [], changed: [] });
			harness.sessionChanges.fire({ added: [], removed: [], changed: [harness.session] });
			harness.chatModels.set([], undefined);
			assert.strictEqual(notifications, initialNotifications);
			assert.strictEqual(latest[0]?.definitionProvider, initialProvider);

			// Replacing the chat object under the same resource updates the context and its definition provider.
			const replacementChat = upcastPartial<IChat>({ resource: harness.chat.resource, canvases: harness.canvases });
			harness.activeChat.set(replacementChat, undefined);
			assert.strictEqual(notifications, initialNotifications + 1);
			assert.notStrictEqual(latest[0]?.definitionProvider, initialProvider);

			// Disabling canvas capability updates the context; subsequent unrelated session events stay deduplicated.
			harness.capabilities.set({ supportsCanvases: false, supportsMultipleChats: false }, undefined);
			assert.strictEqual(notifications, initialNotifications + 2);
			assert.strictEqual(latest[0]?.definitionProvider, undefined);
			harness.sessionChanges.fire({ added: [], removed: [], changed: [harness.session] });
			assert.strictEqual(notifications, initialNotifications + 2);
		});
	});

});
