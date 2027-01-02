/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { BrowserViewUri } from '../../../../../platform/browserView/common/browserViewUri.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BrowserViewCommandId, BrowserViewEvent, BrowserViewPresentation, BrowserViewStorageScope, browserZoomDefaultIndex, IBrowserViewCreateOptions, IBrowserViewInfo, IBrowserViewNetwork, IBrowserViewWindowConfiguration, serializeBrowserViewInfo } from '../../../../../platform/browserView/common/browserView.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ITunnelProxyInfo } from '../../../../../platform/tunnel/common/tunnelProxy.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { IAgentNetworkFilterService } from '../../../../../platform/networkFilter/common/networkFilterService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { INativeWorkbenchEnvironmentService } from '../../../../services/environment/electron-browser/environmentService.js';
import { ICopilotHomeService } from '../../../../../platform/environment/common/copilotHome.js';
import { TestCopilotHomeService } from '../../../../../platform/environment/test/common/testCopilotHomeService.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorOptions, IResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { reviveBrowserEditorViewState } from '../../common/browserEditorInput.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { IBrowserViewNetworkResolver, IBrowserViewWorkbenchService } from '../../common/browserView.js';
import { IBrowserZoomService } from '../../common/browserZoomService.js';
import { BrowserColorSchemeSettingId, BrowserViewWorkbenchService } from '../../electron-browser/browserViewWorkbenchService.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { TestColorTheme, TestThemeService } from '../../../../../platform/theme/test/common/testThemeService.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IEditorGroup, IEditorGroupsService, IEditorPart, IModalEditorPart } from '../../../../services/editor/common/editorGroupsService.js';
import { ACTIVE_GROUP, IEditorService, PreferredGroup, SIDE_GROUP, USE_MODAL_EDITOR_SETTING } from '../../../../services/editor/common/editorService.js';
import { IUnattendedRestartService } from '../../../../services/lifecycle/common/unattendedRestart.js';
import { IChatWidget, IChatWidgetService } from '../../../chat/browser/chat.js';
import '../../electron-browser/features/browserTabManagementFeatures.js';

suite('BrowserViewWorkbenchService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Statuses of connected hosts that can, or cannot, proxy browsers. */
	function hostStatuses(proxySupported: Record<string, boolean>): Pick<IBrowserViewNetworkResolver, 'getNetworkStatus' | 'onDidChangeNetworkStatus'> {
		return {
			getNetworkStatus: ({ authority }) => ({ label: authority, connected: proxySupported[authority] !== undefined, proxySupported: proxySupported[authority] }),
			onDidChangeNetworkStatus: Event.None,
		};
	}

	function proxiesOf(config: IBrowserViewWindowConfiguration | undefined) {
		return Object.fromEntries(Object.entries(config?.remoteNetworks ?? {}).map(([authority, network]) => [authority, network.proxy]));
	}

	function createService(remoteAuthority?: string, editorGroupsService?: IEditorGroupsService) {
		const disposables = store.add(new DisposableStore());
		const events = store.add(new Emitter<BrowserViewEvent>());
		const creationOptions: IBrowserViewCreateOptions[] = [];
		const loadedUrls: Array<{ id: string; url: string }> = [];
		const windowConfigurations: IBrowserViewWindowConfiguration[] = [];
		// When set, window configuration updates wait for it, like a slow main process.
		const publishing: { value: Promise<void> | undefined } = { value: undefined };
		// When set, creation waits for them before its creation event and before its reply.
		const creation: { beforeCreated?: Promise<void>; beforeReply?: Promise<void> } = {};
		const destroyed: string[] = [];
		class Source {
			onDynamicBrowserViewEvent(): Event<BrowserViewEvent> { return events.event; }
			async updateWindowConfiguration(_windowId: number, config: IBrowserViewWindowConfiguration): Promise<void> {
				windowConfigurations.push(config);
				await publishing.value;
			}
			async destroyBrowserView(id: string): Promise<void> {
				destroyed.push(id);
			}
			async setBrowserZoomIndex(): Promise<void> { }
			async getOrCreateBrowserView(id: string, options: IBrowserViewCreateOptions): Promise<IBrowserViewInfo> {
				creationOptions.push(options);
				const view = info(id, options.presentation ?? BrowserViewPresentation.Listed);
				if (typeof options.session !== 'string') {
					view.state.session = options.session;
				}
				const [serialized, screenshot] = serializeBrowserViewInfo(view);
				await creation.beforeCreated;
				events.fire([{ type: 'created', windowId: 1, data: { info: serialized, initialUrl: options.initialUrl } }, [screenshot]]);
				await creation.beforeReply;
				return view;
			}
			async loadURL(id: string, url: string): Promise<void> {
				loadedUrls.push({ id, url });
			}
		}
		const channel = ProxyChannel.fromService(new Source(), disposables);
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		instantiationService.stub(IWorkspaceTrustManagementService, 'getTrustedUris', () => []);
		instantiationService.stub(IMainProcessService, upcastPartial<IMainProcessService>({
			getChannel: () => ({
				call: (command, args) => channel.call(undefined, command, args),
				listen: (event, args) => channel.listen(undefined, event, args),
			}),
		}));
		instantiationService.stub(INativeWorkbenchEnvironmentService, upcastPartial<INativeWorkbenchEnvironmentService>({
			userHome: URI.file('/home/test'),
			remoteAuthority,
		}));
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(URI.file('/home/test')));
		instantiationService.stub(IWorkspaceTrustEnablementService, upcastPartial<IWorkspaceTrustEnablementService>({
			isWorkspaceTrustEnabled: () => false,
		}));
		instantiationService.stub(IBrowserZoomService, upcastPartial<IBrowserZoomService>({
			getEffectiveZoomIndex: () => browserZoomDefaultIndex,
			onDidChangeZoom: Event.None,
		}));
		instantiationService.stub(IAgentNetworkFilterService, upcastPartial<IAgentNetworkFilterService>({
			isEnabled: () => false,
			onDidChange: Event.None,
		}));
		const configurationService = new TestConfigurationService({ workbench: { browser: { enableRemoteProxy: true } } });
		instantiationService.stub(IConfigurationService, configurationService);
		if (editorGroupsService) {
			instantiationService.stub(IEditorGroupsService, editorGroupsService);
		}
		const service = store.add(instantiationService.createInstance(BrowserViewWorkbenchService));
		instantiationService.stub(IBrowserViewWorkbenchService, service);
		const workspaceTrustService = instantiationService.get(IWorkspaceTrustManagementService);
		const unattendedRestartService = instantiationService.get(IUnattendedRestartService);
		return { service, events, creationOptions, loadedUrls, windowConfigurations, configurationService, workspaceTrustService, publishing, unattendedRestartService, instantiationService, creation, destroyed };
	}

	function info(id: string, presentation = BrowserViewPresentation.Listed): IBrowserViewInfo {
		return {
			id, host: { windowId: 1 }, owner: { type: 'user' }, presentation,
			state: {
				url: '', title: '', canGoBack: false, canGoForward: false,
				loading: false, focused: false, visible: false, isDevToolsOpen: false,
				lastScreenshot: undefined, lastFavicon: undefined, lastError: undefined, certificateError: undefined,
				session: { scope: BrowserViewStorageScope.Global }, storageKeys: {},
				permissions: { origins: {} }, browserZoomIndex: browserZoomDefaultIndex,
				elementSelectionState: { active: false, options: {} },
				isAreaSelectionActive: false, device: undefined, colorScheme: undefined, audiences: [],
			}
		};
	}

	test('publishes the window color scheme and whether the theme is dark', async () => {
		const { windowConfigurations, configurationService, instantiationService } = createService();
		const themeService = instantiationService.get(IThemeService);
		assert.ok(themeService instanceof TestThemeService);
		themeService.setTheme(new TestColorTheme({}, ColorScheme.HIGH_CONTRAST_LIGHT));
		themeService.setTheme(new TestColorTheme({}, ColorScheme.HIGH_CONTRAST_DARK));
		for (const scheme of ['theme', 'light', 'unknown']) {
			await configurationService.setUserConfiguration(BrowserColorSchemeSettingId, scheme);
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set([BrowserColorSchemeSettingId]),
				change: { keys: [BrowserColorSchemeSettingId], overrides: [] },
				affectsConfiguration: key => key === BrowserColorSchemeSettingId,
			});
		}

		assert.deepStrictEqual(windowConfigurations.map(config => `${config.colorScheme}:${config.isDarkColorTheme}`), ['system:true', 'system:false', 'system:true', 'theme:true', 'light:true', 'system:true']);
	});

	test('without a configured placement, opens in the active group of the window the open was requested from, not of the window that appears to have focus', async () => {
		const group = (id: number) => upcastPartial<IEditorGroup>({ id, editors: [] });
		const focusedWindowGroup = group(1);
		const sourceWindowGroup = group(2);
		const explicitGroup = group(3);
		const { service } = createService(undefined, upcastPartial<IEditorGroupsService>({
			activeGroup: focusedWindowGroup,
			// The editor parts of a window, by an element of it.
			getPart: (container: unknown) => upcastPartial<IEditorPart>({ activeGroup: container === mainWindow.document.body ? sourceWindowGroup : focusedWindowGroup }),
		}));
		const id = (preferred: PreferredGroup | undefined) => typeof preferred === 'object' ? (preferred as IEditorGroup).id : preferred;

		assert.deepStrictEqual({
			fromSourceWindow: id(await service.getPreferredGroup(undefined, mainWindow.vscodeWindowId)),
			activeFromSourceWindow: id(await service.getPreferredGroup(ACTIVE_GROUP, mainWindow.vscodeWindowId)),
			unknownWindow: id(await service.getPreferredGroup(undefined, -1)),
			withoutSource: id(await service.getPreferredGroup(undefined)),
			explicit: id(await service.getPreferredGroup(explicitGroup, mainWindow.vscodeWindowId)),
		}, {
			fromSourceWindow: 2,
			activeFromSourceWindow: 2,
			unknownWindow: undefined,
			withoutSource: undefined,
			explicit: 3,
		});
	});

	test('does not open in a locked active group of the window the open was requested from, but in an unlocked group of its part, or a new one, or, for a part other than the main part of its window, in that main part', async () => {
		const group = (id: number, isLocked: boolean) => upcastPartial<IEditorGroup>({ id, isLocked, editors: [] });
		const locked = group(1, true);
		const unlocked = group(2, false);
		const created = group(3, false);
		const addedBeside: number[] = [];
		// `isWindowMainPart`: the part of the locked group is the main part of its window, else another part of it, such as one that holds terminals
		const makeService = (groups: IEditorGroup[], isWindowMainPart = true, windowMainPartGroups = [group(4, false)]) => {
			const windowMainPart: IEditorPart = upcastPartial<IEditorPart>({
				activeGroup: windowMainPartGroups[0],
				getGroups: () => windowMainPartGroups,
				addGroup: (location: IEditorGroup | number) => { addedBeside.push((location as IEditorGroup).id); return created; },
			});
			const part = upcastPartial<IEditorPart>({
				activeGroup: locked,
				getGroups: () => groups,
				addGroup: (location: IEditorGroup | number) => { addedBeside.push((location as IEditorGroup).id); return created; },
			});
			return createService(undefined, upcastPartial<IEditorGroupsService>({
				activeGroup: group(9, false),
				parts: isWindowMainPart ? [part] : [windowMainPart, part],
				mainPart: isWindowMainPart ? part : windowMainPart,
				getPart: (candidate: IEditorGroup) => windowMainPartGroups.includes(candidate) ? windowMainPart : part,
			})).service;
		};
		const id = (preferred: PreferredGroup | undefined) => typeof preferred === 'object' ? (preferred as IEditorGroup).id : preferred;

		assert.deepStrictEqual({
			withUnlockedGroup: id(await makeService([locked, unlocked]).getPreferredGroup(undefined, mainWindow.vscodeWindowId)),
			onlyLockedGroups: id(await makeService([locked]).getPreferredGroup(undefined, mainWindow.vscodeWindowId)),
			onlyLockedGroupsOfAnotherPart: id(await makeService([locked], false).getPreferredGroup(undefined, mainWindow.vscodeWindowId)),
			onlyLockedGroupsOfAnotherPartAndInTheMainPart: id(await makeService([locked], false, [group(5, true)]).getPreferredGroup(undefined, mainWindow.vscodeWindowId)),
			addedBeside,
		}, {
			withUnlockedGroup: 2,
			onlyLockedGroups: 3,
			// Not split, such as a part that holds terminals: the main part of the window takes it
			onlyLockedGroupsOfAnotherPart: 4,
			// Nor in a locked group of that main part: a new group beside it
			onlyLockedGroupsOfAnotherPartAndInTheMainPart: 3,
			addedBeside: [1, 5],
		});
	});

	test('does not open in a group of the window the open was requested from that shows only a view with its own title, such as a chat, but in the main part of that window', async () => {
		const windowMainPartGroup = upcastPartial<IEditorGroup>({ id: 2, isLocked: false, editors: [] });
		const chatGroup = upcastPartial<IEditorGroup>({ id: 1, isLocked: false, count: 1, editors: [], windowId: mainWindow.vscodeWindowId, activeEditorPane: upcastPartial<IEditorGroup['activeEditorPane'] & object>({ providesTitle: true }) });
		const windowMainPart = upcastPartial<IEditorPart>({ windowId: mainWindow.vscodeWindowId, groups: [windowMainPartGroup], activeGroup: windowMainPartGroup });
		const { service } = createService(undefined, upcastPartial<IEditorGroupsService>({
			activeGroup: chatGroup,
			parts: [windowMainPart],
			mainPart: windowMainPart,
			getPart: () => upcastPartial<IEditorPart>({ activeGroup: chatGroup }),
		}));

		const preferred = await service.getPreferredGroup(undefined, mainWindow.vscodeWindowId);

		assert.strictEqual(typeof preferred === 'object' ? (preferred as IEditorGroup).id : preferred, 2);
	});

	test('opening to the side while a group that shows only a view with its own title, such as a chat, is active adds the side group beside the main part of its window, not beside the chat', async () => {
		const windowMainPartGroup = upcastPartial<IEditorGroup>({ id: 2, isLocked: false, editors: [] });
		const chatGroup = upcastPartial<IEditorGroup>({ id: 1, isLocked: false, count: 1, editors: [], windowId: mainWindow.vscodeWindowId, activeEditorPane: upcastPartial<IEditorGroup['activeEditorPane'] & object>({ providesTitle: true }) });
		const windowMainPart = upcastPartial<IEditorPart>({ windowId: mainWindow.vscodeWindowId, groups: [windowMainPartGroup], activeGroup: windowMainPartGroup });
		const addedBeside: number[] = [];
		const { service } = createService(undefined, upcastPartial<IEditorGroupsService>({
			activeGroup: chatGroup,
			groups: [windowMainPartGroup, chatGroup],
			parts: [windowMainPart],
			mainPart: windowMainPart,
			addGroup: (location: IEditorGroup | number) => {
				addedBeside.push(typeof location === 'number' ? location : location.id);
				return upcastPartial<IEditorGroup>({ id: 3, lock: () => { } });
			},
		}));

		const preferred = await service.getPreferredGroup(SIDE_GROUP);

		assert.deepStrictEqual({ preferred: typeof preferred === 'object' ? (preferred as IEditorGroup).id : preferred, addedBeside }, { preferred: 3, addedBeside: [2] });
	});

	for (const stage of ['preferred group', 'group finder']) {
		test(`rechecks open handlers after awaiting the ${stage}`, async () => {
			const resolving = new DeferredPromise<void>();
			const resume = new DeferredPromise<boolean>();
			const group = upcastPartial<IEditorGroup>({ id: 1 });
			const { service, events, instantiationService } = createService(undefined, upcastPartial<IEditorGroupsService>({
				activeGroup: group,
				getModalEditorPart: () => stage === 'group finder' ? upcastPartial<IModalEditorPart>({
					groups: [],
					close: () => {
						void resolving.complete();
						return resume.p;
					},
				}) : undefined,
			}));
			events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			service.getPreferredGroup = async () => {
				if (stage === 'preferred group') {
					void resolving.complete();
					await resume.p;
				}
				return group;
			};
			let active = true;
			const decisions: boolean[] = [];
			store.add(service.registerOpenHandler({
				shouldOpenEditor: () => {
					decisions.push(active);
					return active;
				},
			}));
			let opened = false;
			instantiationService.stub(IEditorService, 'openEditor', async () => { opened = true; return undefined; });
			const input = store.add(await service.createBrowserView({ owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Global } }, {}));
			await resolving.p;
			active = false;
			await resume.complete(true);
			await timeout(0);

			assert.deepStrictEqual({ decisions, opened, disposed: input.isDisposed() }, {
				decisions: [true, false], opened: false, disposed: false,
			});
		});
	}

	for (const modalMode of ['some', 'off', 'all']) {
		test(`automatically opens agent pages in their chat widget's window with modal editors ${modalMode}`, async () => {
			const focusedGroup = upcastPartial<IEditorGroup>({ id: 1, editors: [] });
			const owningGroup = upcastPartial<IEditorGroup>({ id: 2, editors: [] });
			const mainGroup = upcastPartial<IEditorGroup>({ id: 3, editors: [] });
			const { service, events, configurationService, instantiationService } = createService(undefined, upcastPartial<IEditorGroupsService>({
				activeGroup: focusedGroup,
				getModalEditorPart: () => undefined,
				mainPart: upcastPartial<IEditorPart>({ activeGroup: mainGroup }),
				getPart: () => upcastPartial<IEditorPart>({ activeGroup: owningGroup }),
			}));
			await configurationService.setUserConfiguration(USE_MODAL_EDITOR_SETTING, modalMode);
			events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			instantiationService.stub(IChatWidgetService, 'getWidgetBySessionResource', () => upcastPartial<IChatWidget>({ domNode: mainWindow.document.body }));
			const opened = new DeferredPromise<PreferredGroup | undefined>();
			instantiationService.stub(IEditorService, 'openEditor', async (_editor: EditorInput, _options?: IEditorOptions, group?: PreferredGroup) => {
				await opened.complete(group);
				return undefined;
			});

			store.add(await service.createBrowserView({
				owner: { type: 'agent', sessionId: 'chat:/owner' },
				session: { scope: BrowserViewStorageScope.Global },
			}, {}));
			assert.strictEqual(await opened.p, modalMode === 'all' ? mainGroup : owningGroup);
		});
	}

	test('pins agent pages opened in the background for a chat that is not shown', async () => {
		const group = upcastPartial<IEditorGroup>({ id: 1, editors: [] });
		const { service, events, instantiationService } = createService(undefined, upcastPartial<IEditorGroupsService>({
			activeGroup: group,
			getModalEditorPart: () => undefined,
			mainPart: upcastPartial<IEditorPart>({ activeGroup: group }),
			getPart: () => upcastPartial<IEditorPart>({ activeGroup: group }),
		}));
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		// A detached node, like the widget of a chat that is not shown.
		instantiationService.stub(IChatWidgetService, 'getWidgetBySessionResource', () => upcastPartial<IChatWidget>({ domNode: mainWindow.document.createElement('div') }));
		const opened = new DeferredPromise<IEditorOptions | undefined>();
		instantiationService.stub(IEditorService, 'openEditor', async (_editor: EditorInput, options?: IEditorOptions) => {
			await opened.complete(options);
			return undefined;
		});

		store.add(await service.createBrowserView({
			owner: { type: 'agent', sessionId: 'chat:/owner' },
			session: { scope: BrowserViewStorageScope.Global },
		}, { background: true }));
		const options = await opened.p;

		assert.deepStrictEqual({ inactive: options?.inactive, pinned: options?.pinned }, { inactive: true, pinned: true });
	});

	for (const { name, savedUrl, requestedUrl } of [
		{ name: 'uses the requested URL', savedUrl: 'http://localhost:3000/previous', requestedUrl: 'http://localhost:3000/requested' },
		{ name: 'normalizes the requested URL', savedUrl: 'http://localhost:3000/requested', requestedUrl: 'localhost:3000/requested' },
	]) {
		test(`${name} when the open command reuses an unresolved restored tab`, async () => {
			const { service, events, creationOptions, instantiationService } = createService();
			events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			const input = store.add(service.getOrCreateLazy({
				id: 'restored', url: savedUrl,
			}));
			let openedExisting = false;
			instantiationService.stub(IEditorService, 'openEditor', async (editor: EditorInput) => {
				openedExisting = editor === input;
				await input.resolve();
				return undefined;
			});

			await instantiationService.invokeFunction(CommandsRegistry.getCommand(BrowserViewCommandId.Open)!.handler, {
				url: requestedUrl,
				reuseUrlFilter: 'http://localhost:3000/**',
			});

			assert.deepStrictEqual({
				openedExisting,
				createdUrls: creationOptions.map(options => options.initialUrl),
				url: input.model?.url,
			}, {
				openedExisting: true,
				createdUrls: ['http://localhost:3000/requested'],
				url: 'http://localhost:3000/requested',
			});
		});
	}

	test('preserves restored metadata on early disposal without overriding fresh native state', async () => {
		const { service, events } = createService();
		const results = [];
		for (const fresh of [false, true]) {
			const id = `restored-${fresh}`;
			const input = store.add(service.getOrCreateLazy({
				id, url: 'https://saved.example/', title: 'Saved title', favicon: 'saved-icon',
			}));
			const view = info(id);
			if (fresh) {
				view.state.title = 'Fresh title';
				view.state.lastFavicon = 'fresh-icon';
			}
			const [serialized, screenshot] = serializeBrowserViewInfo(view);
			events.fire([{ type: 'created', windowId: 1, data: { info: serialized, initialUrl: 'https://new.example/' } }, [screenshot]]);
			input.dispose();
			const { url, title, favicon } = input.serialize();
			results.push({ url, title, favicon });
		}
		await Promise.resolve();
		assert.deepStrictEqual(results, [
			{ url: 'https://new.example/', title: 'Saved title', favicon: 'saved-icon' },
			{ url: 'https://new.example/', title: 'Fresh title', favicon: 'fresh-icon' },
		]);
	});

	test('delivers close to later consumers and retains a replacement with the same ID', async () => {
		const { service, events } = createService();
		const [serialized, screenshot] = serializeBrowserViewInfo(info('page'));
		const create = () => events.fire([{ type: 'created', windowId: 1, data: { info: serialized } }, [screenshot]]);
		create();
		const input = store.add(service.getKnownBrowserViews().get('page')!);
		const received: string[] = [];
		store.add(input.model!.onDidClose(() => {
			received.push('closed');
			create();
		}));
		events.fire([{ type: 'changed', windowId: 1, id: 'page', event: 'onDidClose', data: undefined }, []]);
		const replacement = service.getKnownBrowserViews().get('page');
		if (replacement) {
			store.add(replacement);
		}
		await Promise.resolve();
		events.fire([{ type: 'changed', windowId: 1, id: 'page', event: 'onDidChangeTitle', data: { title: 'Replacement' } }, []]);
		assert.deepStrictEqual({
			received, oldDisposed: input.isDisposed(), replacementTitle: replacement?.model?.title,
		}, {
			received: ['closed'], oldDisposed: true, replacementTitle: 'Replacement',
		});
		replacement?.dispose();
		await Promise.resolve();
	});

	suite('closing a view during its creation', () => {
		function setup() {
			const context = createService();
			context.events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			const created = new DeferredPromise<void>();
			const replied = new DeferredPromise<void>();
			context.creation.beforeCreated = created.p;
			context.creation.beforeReply = replied.p;
			const closed = store.add(context.service.getOrCreateLazy({ id: 'page', url: 'http://page/' }));
			const resolved = closed.resolve();
			return { ...context, closed, resolved, created, replied };
		}

		test('destroys the view instead of resurrecting the closed input', async () => {
			const { service, destroyed, closed, resolved, created, replied } = setup();
			await timeout(0);
			closed.dispose();
			created.complete();
			replied.complete();
			await assert.rejects(resolved);
			assert.deepStrictEqual({ known: [...service.getKnownBrowserViews().keys()], destroyed }, { known: [], destroyed: ['page'] });
		});

		test('keeps the view for a replacement with the same ID opened before the reply', async () => {
			const { service, destroyed, closed, resolved, created, replied } = setup();
			await timeout(0);
			closed.dispose();
			const replacement = store.add(service.getOrCreateLazy({ id: 'page' }));
			created.complete();
			replied.complete();
			await assert.rejects(resolved);
			assert.deepStrictEqual({ hasModel: !!replacement.model, destroyed }, { hasModel: true, destroyed: [] });
		});

		test('hands the view to an unresolved replacement opened after the suppressed creation event', async () => {
			const { service, destroyed, closed, resolved, created, replied } = setup();
			await timeout(0);
			closed.dispose();
			created.complete();
			await timeout(0);
			const replacement = store.add(service.getOrCreateLazy({ id: 'page' }));
			const hadModel = !!replacement.model;
			replied.complete();
			await assert.rejects(resolved);
			replacement.dispose();
			await timeout(0);
			assert.deepStrictEqual({ hadModel, destroyed }, { hadModel: false, destroyed: ['page'] });
		});
	});

	test('attaches an unlisted view before starting its initial navigation', async () => {
		const { service, loadedUrls } = createService();
		let beforeAttachment: typeof loadedUrls | undefined;
		const model = store.add(await service.createExternalBrowserView('https://example.test/preview', 'canvas', undefined, () => {
			beforeAttachment = [...loadedUrls];
		}));
		assert.deepStrictEqual({ beforeAttachment, afterAttachment: loadedUrls }, {
			beforeAttachment: [], afterAttachment: [{ id: model.id, url: 'https://example.test/preview' }],
		});
	});

	test('keeps unlisted views out of workbench discovery across hydration and creation events', async () => {
		const { service, events, creationOptions, loadedUrls } = createService();
		const restored = info('restored-external', BrowserViewPresentation.Unlisted);
		const [restoredSerialized, restoredScreenshot] = serializeBrowserViewInfo(restored);
		events.fire([{ type: 'snapshot', windowId: 1, views: [restoredSerialized] }, [restoredScreenshot]]);

		const externalModel = store.add(await service.createExternalBrowserView('https://example.test/preview', 'canvas'));
		const externalRequests: string[] = [];
		store.add(externalModel.onDidRequestOpenExternal(url => externalRequests.push(url)));
		events.fire([{ type: 'changed', windowId: 1, id: externalModel.id, event: 'onDidRequestOpenExternal', data: 'http://localhost:3000/details' }, []]);
		const [childSerialized, childScreenshot] = serializeBrowserViewInfo(info('external-child', BrowserViewPresentation.Unlisted));
		events.fire([{ type: 'created', windowId: 1, data: { info: childSerialized } }, [childScreenshot]]);
		const [listedSerialized, listedScreenshot] = serializeBrowserViewInfo(info('listed-page'));
		events.fire([{ type: 'created', windowId: 1, data: { info: listedSerialized } }, [listedScreenshot]]);
		const listedInput = service.getKnownBrowserViews().get('listed-page');
		assert.ok(listedInput);

		store.add(toDisposable(() => listedInput.dispose()));
		assert.deepStrictEqual({
			creationPresentations: creationOptions.map(options => options.presentation),
			creationUrls: creationOptions.map(options => options.initialUrl),
			openSources: creationOptions.map(options => options.openSource),
			loadedUrls,
			externalRequests,
			knownIds: [...service.getKnownBrowserViews().keys()],
		}, {
			creationPresentations: [BrowserViewPresentation.Unlisted],
			creationUrls: [undefined],
			openSources: ['canvas'],
			loadedUrls: [{ id: externalModel.id, url: 'https://example.test/preview' }],
			externalRequests: ['http://localhost:3000/details'],
			knownIds: ['listed-page'],
		});
	});

	test('blocks unattended restarts while a page is live', async () => {
		const { service, events, unattendedRestartService } = createService();
		const results: (readonly string[])[] = [];
		const check = async () => results.push((await unattendedRestartService.canRestartUnattended()).blockers);

		const restored = store.add(service.getOrCreateLazy({ id: 'restored', url: 'https://saved.example/' }));
		await check();

		const [serialized, screenshot] = serializeBrowserViewInfo(info('page'));
		events.fire([{ type: 'created', windowId: 1, data: { info: serialized } }, [screenshot]]);
		const page = store.add(service.getKnownBrowserViews().get('page')!);
		await check();
		page.dispose();
		await check();

		const canvas = await service.createExternalBrowserView('https://example.test/canvas', 'canvas');
		await check();
		canvas.dispose();
		await check();

		restored.dispose();
		await Promise.resolve();
		assert.deepStrictEqual(results, [[], ['browser.livePage'], [], ['browser.livePage'], []]);
	});

	test('cleans event lifetimes when embedded canvas models are repeatedly disposed', async () => {
		const { service } = createService();
		const closed: string[] = [];
		for (let index = 0; index < 3; index++) {
			const model = await service.createExternalBrowserView(`https://example.test/canvas-${index}`);
			store.add(model.onWillDispose(() => closed.push(model.id)));
			model.dispose();
			await Promise.resolve();
		}
		assert.deepStrictEqual({ closed: closed.length, listed: service.getKnownBrowserViews().size }, { closed: 3, listed: 0 });
	});

	function registerProxyProvider(service: BrowserViewWorkbenchService, calls: string[]): ITunnelProxyInfo {
		const proxyInfo: ITunnelProxyInfo = { url: 'https://127.0.0.1:1', host: '127.0.0.1', port: 1, credentials: { username: 'u', password: 'p' }, certFingerprint: 'f' };
		store.add(service.registerNetworkProxyProvider({
			acquire: async authority => { calls.push(`acquire ${authority}`); return proxyInfo; },
			release: authority => { calls.push(`release ${authority}`); },
		}));
		return proxyInfo;
	}

	test('binds views to their resolved network and storage partition, and uses the local network for hosts that cannot proxy', async () => {
		const { service, events, creationOptions, windowConfigurations } = createService('ssh-remote+other');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		const proxyCalls: string[] = [];
		const proxyInfo = registerProxyProvider(service, proxyCalls);
		let next: { readonly network: IBrowserViewNetwork; readonly storageAffinity?: string } = { network: { authority: 'capable' }, storageAffinity: 'repo' };
		store.add(service.registerNetworkResolver({ resolveNetwork: () => next.network, resolveStorageAffinity: () => next.storageAffinity, ...hostStatuses({ capable: true, legacy: false }) }));

		const remote = store.add(service.getOrCreateLazy({ id: 'remote', url: 'http://remote/' }));
		next = { network: { authority: 'capable' } };
		const workspaceless = store.add(service.getOrCreateLazy({ id: 'workspaceless', url: 'http://workspaceless/' }));
		next = { network: { authority: 'legacy' }, storageAffinity: 'repo' };
		const fallback = store.add(service.getOrCreateLazy({ id: 'fallback', url: 'http://fallback/' }));
		const local = store.add(service.getOrCreateLazy({ id: 'local', session: {} }));
		const [remoteModel, , fallbackModel] = await Promise.all([remote.resolve(), workspaceless.resolve(), fallback.resolve(), local.resolve()]);
		const automationHold = await service.acquireNetwork({ authority: 'legacy' });
		const networkProxies = proxiesOf(windowConfigurations.at(-1));
		remote.dispose();
		workspaceless.dispose();
		automationHold.dispose();
		await Promise.resolve();

		assert.deepStrictEqual({
			sessions: Object.fromEntries(creationOptions.map(options => [options.initialUrl ?? 'none', options.session])),
			savedSessions: [remote, fallback, local].map(input => input.serialize().session),
			modelNetworks: [remoteModel.network, fallbackModel.network],
			automationNetwork: automationHold.object,
			networkProxies,
			proxyCalls,
		}, {
			sessions: {
				// The window's own workspace storage belongs to its own network; others use a partition of it, or in-memory storage.
				'http://remote/': { scope: BrowserViewStorageScope.Workspace, affinity: 'repo', network: { authority: 'capable' } },
				'http://workspaceless/': { scope: BrowserViewStorageScope.Ephemeral, network: { authority: 'capable' } },
				'http://fallback/': { scope: BrowserViewStorageScope.Workspace },
				'none': { scope: BrowserViewStorageScope.Workspace },
			},
			// Views save the complete session they were opened for, even when they cannot use it.
			savedSessions: [
				{ scope: BrowserViewStorageScope.Workspace, affinity: 'repo', network: { authority: 'capable' } },
				{ scope: BrowserViewStorageScope.Workspace, affinity: 'repo', network: { authority: 'legacy' } },
				{ scope: BrowserViewStorageScope.Workspace },
			],
			modelNetworks: [{ authority: 'capable' }, undefined],
			automationNetwork: undefined,
			networkProxies: { capable: proxyInfo },
			proxyCalls: ['acquire capable', 'release capable'],
		});
	});

	test('uses configured storage only when the saved session has no scope', async () => {
		const { service, events, creationOptions, configurationService } = createService('ssh-remote+other');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		store.add(service.registerNetworkResolver({ resolveNetwork: () => undefined, ...hostStatuses({ capable: true }) }));
		registerProxyProvider(service, []);
		await configurationService.setUserConfiguration('workbench.browser.dataStorage', BrowserViewStorageScope.Global);

		const savedSession = { scope: BrowserViewStorageScope.Workspace, affinity: 'repo', network: { authority: 'capable' } } as const;
		const restored = store.add(service.getOrCreateLazy({ id: 'restored', url: 'http://restored/', session: savedSession }));
		const requested = store.add(service.getOrCreateLazy({ id: 'requested', url: 'http://requested/', session: { affinity: 'repo', network: { authority: 'capable' } } }));
		await Promise.all([restored.resolve(), requested.resolve()]);
		restored.dispose();

		assert.deepStrictEqual({
			sessions: Object.fromEntries(creationOptions.map(options => [options.initialUrl ?? 'none', options.session])),
			savedSessions: [restored, requested].map(input => input.serialize().session),
		}, {
			sessions: {
				'http://restored/': savedSession,
				'http://requested/': { scope: BrowserViewStorageScope.Global },
			},
			savedSessions: [
				savedSession,
				{ scope: BrowserViewStorageScope.Global },
			],
		});
	});

	test('fails tabs saved on another remote in windows without a network resolver', async () => {
		const { service, events, creationOptions } = createService('ssh-remote+here');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		registerProxyProvider(service, []);
		const input = store.add(service.getOrCreateLazy({ id: 'saved', session: { scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh-remote+elsewhere' } } }));
		const outcome = await input.resolve().then(() => 'created', (error: Error) => error.message);

		assert.deepStrictEqual({ outcome, created: creationOptions.length }, {
			outcome: 'This page was opened for another remote (ssh-remote+elsewhere). Open it again from a window connected to that remote.',
			created: 0,
		});
	});

	test('waits for a host to report whether it can proxy browsers', async () => {
		const { service, events, creationOptions } = createService();
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		registerProxyProvider(service, []);
		const onDidChangeNetworkStatus = store.add(new Emitter<void>());
		let proxySupported: boolean | undefined = undefined;
		store.add(service.registerNetworkResolver({
			resolveNetwork: () => ({ authority: 'host' }),
			getNetworkStatus: ({ authority }) => ({ label: authority, connected: true, proxySupported }),
			onDidChangeNetworkStatus: onDidChangeNetworkStatus.event,
		}));

		const input = store.add(service.getOrCreateLazy({ id: 'page', url: 'http://page/' }));
		const model = input.resolve();
		await timeout(0);
		const createdBeforeReport = creationOptions.length;
		proxySupported = false;
		onDidChangeNetworkStatus.fire();
		await model;

		assert.deepStrictEqual({ createdBeforeReport, session: creationOptions[0].session, saved: input.serialize().session }, {
			createdBeforeReport: 0,
			// A host that cannot proxy browsers leaves the view on the local network, without changing the saved request.
			session: { scope: BrowserViewStorageScope.Workspace },
			saved: { scope: BrowserViewStorageScope.Workspace, network: { authority: 'host' } },
		});
	});

	test('embedded views require their owner\'s network instead of falling back to the local network', async () => {
		const embed = async (proxySupported: boolean, enableRemoteProxy: boolean) => {
			const { service, events, creationOptions, configurationService } = createService();
			events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			const proxyCalls: string[] = [];
			registerProxyProvider(service, proxyCalls);
			store.add(service.registerNetworkResolver({ resolveNetwork: () => ({ authority: 'host' }), ...hostStatuses({ host: proxySupported }) }));
			await configurationService.setUserConfiguration('workbench.browser.enableRemoteProxy', enableRemoteProxy);
			const outcome = await service.createExternalBrowserView('http://127.0.0.1:3000/', 'canvas', { type: 'agent', sessionId: 'chat' }).then(model => {
				model.dispose();
				return 'created';
			}, (error: Error) => error.message);
			return { outcome, sessions: creationOptions.map(options => options.session), proxyCalls };
		};

		assert.deepStrictEqual({
			supported: await embed(true, true),
			proxyDisabled: await embed(true, false),
			hostUnsupported: await embed(false, true),
		}, {
			supported: { outcome: 'created', sessions: [{ scope: BrowserViewStorageScope.Ephemeral, network: { authority: 'host' } }], proxyCalls: ['acquire host', 'release host'] },
			proxyDisabled: { outcome: 'The required remote network is unavailable.', sessions: [], proxyCalls: [] },
			hostUnsupported: { outcome: 'The required remote network is unavailable.', sessions: [], proxyCalls: [] },
		});
	});

	test('embedded views use the network their owner had when requested, and fail for unknown owners', async () => {
		const { service, events, creationOptions, publishing } = createService();
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		registerProxyProvider(service, []);
		let ownerNetwork: IBrowserViewNetwork | null | undefined = { authority: 'host' };
		store.add(service.registerNetworkResolver({ resolveNetwork: () => ownerNetwork, ...hostStatuses({ host: true }) }));

		// The owner goes away while the window configuration is still being published.
		const published = new DeferredPromise<void>();
		publishing.value = published.p;
		const created = service.createExternalBrowserView('http://127.0.0.1:3000/', 'canvas', { type: 'agent', sessionId: 'chat' });
		ownerNetwork = null;
		published.complete();
		(await created).dispose();
		publishing.value = undefined;
		const unknownOwner = await service.createExternalBrowserView('http://127.0.0.1:3000/', 'canvas', { type: 'agent', sessionId: 'gone' })
			.then(() => 'created', (error: Error) => error.message);

		assert.deepStrictEqual({ sessions: creationOptions.map(options => options.session), unknownOwner }, {
			sessions: [{ scope: BrowserViewStorageScope.Ephemeral, network: { authority: 'host' } }],
			unknownOwner: 'The required remote network is unavailable.',
		});
	});

	test('applies current restrictions without changing the saved session request', async () => {
		const requested = { scope: BrowserViewStorageScope.Workspace, affinity: 'repo', network: { authority: 'host' } } as const;
		for (const scenario of [
			{ remote: 'host', trusted: true, proxy: true, expected: { scope: BrowserViewStorageScope.Workspace, network: requested.network } },
			{ remote: 'other', trusted: true, proxy: false, expected: { scope: BrowserViewStorageScope.Workspace } },
			{ remote: 'other', trusted: false, proxy: true, expected: { scope: BrowserViewStorageScope.Ephemeral, network: requested.network } },
		]) {
			const { service, events, creationOptions, configurationService, workspaceTrustService } = createService(scenario.remote);
			events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			store.add(service.registerNetworkResolver({ resolveNetwork: () => undefined, ...hostStatuses({ host: true }) }));
			registerProxyProvider(service, []);
			await workspaceTrustService.setWorkspaceTrust(scenario.trusted);
			await configurationService.setUserConfiguration('workbench.browser.enableRemoteProxy', scenario.proxy);

			const input = store.add(service.getOrCreateLazy({ id: 'restored', session: requested }));
			await input.resolve();

			assert.deepStrictEqual({
				actual: creationOptions[0].session,
				saved: input.serialize().session,
			}, {
				actual: scenario.expected,
				saved: requested,
			});
		}
	});

	test('uses the window remote network with the window workspace storage for remote workspace views', async () => {
		const { service, events, creationOptions } = createService('ssh-remote+host');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		const proxyCalls: string[] = [];
		registerProxyProvider(service, proxyCalls);

		const input = store.add(service.getOrCreateLazy({ id: 'page', url: 'http://localhost:3000/' }));
		await input.resolve();
		// Pages created on the network outside the workbench (e.g. by Playwright) need the proxy even without open tabs.
		const agentNetwork = service.resolveNetwork({ type: 'agent', sessionId: 'chat' });
		const hold = await service.acquireNetwork(agentNetwork!);
		input.dispose();
		await Promise.resolve();
		const callsWhileHeld = [...proxyCalls];
		hold.dispose();

		assert.deepStrictEqual({
			session: creationOptions[0].session,
			agentNetwork,
			callsWhileHeld,
			proxyCalls,
		}, {
			session: { scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh-remote+host' } },
			agentNetwork: { authority: 'ssh-remote+host' },
			callsWhileHeld: ['acquire ssh-remote+host'],
			proxyCalls: ['acquire ssh-remote+host', 'release ssh-remote+host'],
		});
	});

	test('opens local files of a remote workspace in an isolated session on the local network', async () => {
		const { service, events, creationOptions } = createService('ssh-remote+host');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		registerProxyProvider(service, []);

		const local = store.add(service.getOrCreateLazy({ id: 'local', associatedResource: URI.file('/Users/me/index.html') }));
		const remote = store.add(service.getOrCreateLazy({ id: 'remote', associatedResource: URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path: '/home/index.html' }) }));
		await local.resolve();
		await remote.resolve();

		assert.deepStrictEqual(creationOptions.map(options => options.session), [
			{ scope: BrowserViewStorageScope.Ephemeral },
			{ scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh-remote+host' } },
		]);
	});

	test('opens local files through the open file action on the local network without an associated resource and restores their session', async () => {
		const { service, events, creationOptions, instantiationService } = createService('ssh-remote+host');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		registerProxyProvider(service, []);
		instantiationService.stub(IEditorService, 'openEditor', async (editor: IResourceEditorInput) => {
			const id = BrowserViewUri.getId(editor.resource);
			assert.ok(id);
			const input = store.add(service.getOrCreateLazy({ id, ...reviveBrowserEditorViewState(editor.options?.viewState) }));
			await input.resolve();
			const restored = store.add(service.getOrCreateLazy({ ...input.serialize(), id: 'restored' }));
			await restored.resolve();
			return undefined;
		});

		await instantiationService.invokeFunction(CommandsRegistry.getCommand(BrowserViewCommandId.OpenFile)!.handler, URI.file('/Users/me/index.html'));

		assert.deepStrictEqual(creationOptions.map(options => ({
			session: options.session,
			associatedResource: options.associatedResource,
			initialUrl: options.initialUrl,
		})), Array(2).fill({
			session: { scope: BrowserViewStorageScope.Ephemeral },
			associatedResource: undefined,
			initialUrl: 'file:///Users/me/index.html',
		}));
	});

	function proxy(port: number): ITunnelProxyInfo {
		return { url: `https://127.0.0.1:${port}`, host: '127.0.0.1', port, credentials: { username: 'u', password: `p${port}` }, certFingerprint: `f${port}` };
	}

	test('does not create a view closed while its shared network proxy starts', async () => {
		const { service, events, creationOptions } = createService('ssh-remote+host');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		const started = new DeferredPromise<ITunnelProxyInfo>();
		store.add(service.registerNetworkProxyProvider({ acquire: () => started.p, release: () => { } }));

		const kept = store.add(service.getOrCreateLazy({ id: 'kept', url: 'http://kept/' }));
		const closed = store.add(service.getOrCreateLazy({ id: 'closed', url: 'http://closed/' }));
		const keptModel = kept.resolve();
		const closedModel = closed.resolve();
		await timeout(0);
		closed.dispose();
		started.complete(proxy(1));
		await keptModel;
		await assert.rejects(closedModel);

		assert.deepStrictEqual({
			created: creationOptions.map(options => options.initialUrl),
			known: [...service.getKnownBrowserViews().keys()],
		}, {
			created: ['http://kept/'],
			known: ['kept'],
		});
	});

	test('uses the proxy of a provider that replaced the one starting it', async () => {
		const results: Record<string, unknown> = {};
		// The retired provider is replaced while it acquires (finishing after its replacement, or failing) or while its proxy is published.
		for (const phase of ['acquired', 'failed', 'published'] as const) {
			const { service, events, creationOptions, windowConfigurations, publishing } = createService('ssh-remote+host');
			events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
			const acquired = new DeferredPromise<ITunnelProxyInfo>();
			const published = new DeferredPromise<void>();
			if (phase === 'published') {
				void acquired.complete(proxy(1));
				publishing.value = published.p;
			}
			store.add(service.registerNetworkProxyProvider({ acquire: () => acquired.p, release: () => { } }));

			const input = store.add(service.getOrCreateLazy({ id: 'page', url: 'http://page/' }));
			const model = input.resolve();
			await timeout(0);
			publishing.value = undefined;
			const replacement = new DeferredPromise<ITunnelProxyInfo>();
			store.add(service.registerNetworkProxyProvider({ acquire: () => replacement.p, release: () => { } }));
			if (phase === 'failed') {
				void acquired.error(new Error('extension host exited'));
			} else if (phase === 'published') {
				void published.complete();
			}
			await timeout(0);
			const createdBeforeReplacement = creationOptions.length;
			void replacement.complete(proxy(2));
			if (phase === 'acquired') {
				await timeout(0);
				void acquired.complete(proxy(1));
			}
			await model;
			results[phase] = { createdBeforeReplacement, networkProxies: proxiesOf(windowConfigurations.at(-1)) };
		}

		const expected = { createdBeforeReplacement: 0, networkProxies: { 'ssh-remote+host': proxy(2) } };
		assert.deepStrictEqual(results, { acquired: expected, failed: expected, published: expected });
	});

	test('does not keep a view whose creation failed to start its proxy', async () => {
		const { service, events } = createService('ssh-remote+host');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		store.add(service.registerNetworkProxyProvider({ acquire: async () => { throw new Error('extension host exited'); }, release: () => { } }));

		await assert.rejects(service.createBrowserView({ owner: { type: 'user' }, session: { scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh-remote+host' } }, initialUrl: 'http://page/' }));

		assert.deepStrictEqual([...service.getKnownBrowserViews().keys()], []);
	});

	test('restarts the proxy of restored views after it failed to start', async () => {
		const { service, events, windowConfigurations } = createService('ssh-remote+host');
		store.add(service.registerNetworkProxyProvider({ acquire: async () => { throw new Error('extension host exited'); }, release: () => { } }));
		// A view that survived a window reload keeps needing its network.
		const restored = info('restored');
		restored.state.session = { scope: BrowserViewStorageScope.Workspace, network: { authority: 'ssh-remote+host' } };
		const [serialized, screenshot] = serializeBrowserViewInfo(restored);
		events.fire([{ type: 'snapshot', windowId: 1, views: [serialized] }, [screenshot]]);
		store.add(service.getKnownBrowserViews().get('restored')!);
		await timeout(0);
		store.add(service.registerNetworkProxyProvider({ acquire: async () => proxy(2), release: () => { } }));
		await timeout(0);

		assert.deepStrictEqual(proxiesOf(windowConfigurations.at(-1)), { 'ssh-remote+host': proxy(2) });
	});

	test('releases a proxy whose last view closed while it was published', async () => {
		const { service, events, windowConfigurations, publishing } = createService('ssh-remote+host');
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		const calls: string[] = [];
		registerProxyProvider(service, calls);

		const input = store.add(service.getOrCreateLazy({ id: 'page', url: 'http://page/' }));
		const model = input.resolve();
		const published = new DeferredPromise<void>();
		publishing.value = published.p;
		await timeout(0);
		input.dispose();
		publishing.value = undefined;
		published.complete();
		await assert.rejects(model);

		assert.deepStrictEqual({ calls, networkProxies: proxiesOf(windowConfigurations.at(-1)) }, {
			calls: ['acquire ssh-remote+host', 'release ssh-remote+host'],
			networkProxies: {},
		});
	});

	test('publishes the trusted roots of each remote with its network', async () => {
		const { service, events, windowConfigurations, instantiationService } = createService('ssh-remote+host');
		instantiationService.stub(IWorkspaceTrustManagementService, 'getTrustedUris', () => [
			URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+host', path: '/repo' }),
			URI.file('/local'),
		]);
		events.fire([{ type: 'snapshot', windowId: 1, views: [] }, []]);
		store.add(service.registerNetworkProxyProvider({ acquire: async () => proxy(1), release: () => { } }));
		const input = store.add(service.getOrCreateLazy({ id: 'page', url: 'http://page/' }));
		await input.resolve();

		const { remoteNetworks, trustedLocalFileRoots, trustAllLocalFiles } = windowConfigurations.at(-1)!;
		assert.deepStrictEqual({ remoteNetworks, trustedLocalFileRoots, trustAllLocalFiles }, {
			remoteNetworks: { 'ssh-remote+host': { proxy: proxy(1), scheme: 'vscode-remote', trustedRoots: ['/repo'], trustAllFiles: true, caseSensitive: true } },
			trustedLocalFileRoots: [URI.file('/home/test/.copilot').fsPath, instantiationService.get(IWorkspaceContextService).getWorkspace().folders[0].uri.fsPath, URI.file('/local').fsPath],
			trustAllLocalFiles: true,
		});
	});
});
