/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, IReference } from '../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AgentHostClaudeDefaultPermissionModeSettingId, AgentHostCodexDefaultPermissionsPresetSettingId, IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AMBIENT_AGENT_HOST_AUTHORITY, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostConnectionsService } from '../../../../../../platform/agentHost/browser/agentHostConnectionsService.js';
import { agentHostAuthority, identityAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IRemoteAgentHostConnectionInfo, IRemoteAgentHostService } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AgentSubscriptionManager, IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { type ComponentToState, StateComponents } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { ResolveSessionConfigResult, SessionConfigCompletionsResult } from '../../../../../../platform/agentHost/common/state/protocol/commands.js';
import { SessionState, SessionSummary } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { INotification, NotificationType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { IStateSnapshot } from '../../../../../../platform/agentHost/common/state/sessionProtocol.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionListDelegate, IActionListItem } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../../platform/opener/test/common/nullOpenerService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IChatWidget, IChatWidgetViewModelChangeEvent } from '../../../browser/chat.js';
import { IChatViewModel } from '../../../common/model/chatViewModel.js';
import { IChatPhoneInputPresenter } from '../../../browser/widget/input/chatPhoneInputPresenter.js';
import { TestStorageService, TestWorkspaceTrustManagementService } from '../../../../../test/common/workbenchTestServices.js';
import { TestPathService } from '../../../../../test/browser/workbenchTestServices.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { AgentHostGenericConfigChips } from '../../../browser/agentSessions/agentHost/agentHostGenericConfigChips.js';
import { AgentHostChatInputPicker } from '../../../browser/agentSessions/agentHost/agentHostChatInputPicker.js';
import { AgentHostInitialSessionConfig, retrySessionConfigSubscriptionOnCreation } from '../../../browser/agentSessions/agentHost/agentHostSessionConfigSubscription.js';
import { IAgentHostNewSessionFolderService } from '../../../browser/agentSessions/agentHost/agentHostNewSessionFolderService.js';
import { IAgentHostSessionWorkingDirectoryResolver } from '../../../browser/agentSessions/agentHost/agentHostSessionWorkingDirectoryResolver.js';
import { IAgentHostUntitledProvisionalSessionService } from '../../../browser/agentSessions/agentHost/agentHostUntitledProvisionalSessionService.js';
import { testIWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';

function createSubscription<T>(): IAgentSubscription<T> {
	return {
		value: undefined,
		verifiedValue: undefined,
		onDidChange: Event.None,
		onWillApplyAction: Event.None,
		onDidApplyAction: Event.None,
	};
}

suite('AgentHostGenericConfigChips', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createChips(generic: boolean, { sessionResource = URI.parse('agent-host-copilotcli:/untitled-restoration'), configuration = new TestConfigurationService(), initialConfig, preparedConfig, trustService, property = 'mode' }: { sessionResource?: URI; configuration?: TestConfigurationService; initialConfig?: Record<string, unknown> | (() => Record<string, unknown>); preparedConfig?: ResolveSessionConfigResult; trustService?: IWorkspaceTrustManagementService; property?: string } = {}) {
		const requests: Parameters<IAgentHostService['resolveSessionConfig']>[0][] = [];
		const completionRequests: Parameters<IAgentHostService['sessionConfigCompletions']>[0][] = [];
		const answers: DeferredPromise<ResolveSessionConfigResult>[] = [];
		const acquired: string[] = [];
		const released: string[] = [];
		const provisionalRequests: Parameters<IAgentHostUntitledProvisionalSessionService['getOrCreate']>[] = [];
		const provisionalChanged = disposables.add(new Emitter<URI>());
		const sessionChanged = disposables.add(new Emitter<SessionState>());
		const sessionErrored = disposables.add(new Emitter<Error>());
		const folderChanged = disposables.add(new Emitter<URI>());
		let folder: URI | undefined;
		let provisionalBackend: URI | undefined;
		let sessionState: SessionState | Error | undefined;
		const subscriptions: { [K in StateComponents]?: IAgentSubscription<ComponentToState[K]> } = {
			[StateComponents.Session]: {
				get value() { return sessionState; },
				get verifiedValue() { return sessionState instanceof Error ? undefined : sessionState; },
				onDidChange: sessionChanged.event, onDidError: sessionErrored.event, onWillApplyAction: Event.None, onDidApplyAction: Event.None,
			},
		};
		const restarted = disposables.add(new Emitter<void>());
		const exited = disposables.add(new Emitter<number>());
		const agentHost = new class extends mock<IAgentHostService>() {
			override readonly initializeResult = constObservable(undefined);
			override readonly onAgentHostStart = restarted.event;
			override readonly onAgentHostExit = exited.event;
			override readonly onDidNotification = Event.None;
			override readonly resourceUris = identityAgentHostResourceUriMapper;
			override getSubscription<T extends StateComponents>(kind: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
				acquired.push(resource.toString());
				return { object: subscriptions[kind] ?? createSubscription<ComponentToState[T]>(), dispose: () => released.push(resource.toString()) };
			}
			override resolveSessionConfig(request: Parameters<IAgentHostService['resolveSessionConfig']>[0]): Promise<ResolveSessionConfigResult> {
				requests.push(request);
				const answer = new DeferredPromise<ResolveSessionConfigResult>();
				answers.push(answer);
				return answer.p;
			}
			override async sessionConfigCompletions(request: Parameters<IAgentHostService['sessionConfigCompletions']>[0]): Promise<SessionConfigCompletionsResult> {
				completionRequests.push(request);
				return { items: [] };
			}
		}();
		const remoteService = new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = Event.None;
			override readonly connections: readonly IRemoteAgentHostConnectionInfo[] = [];
		}();
		const connections = disposables.add(new AgentHostConnectionsService(agentHost, remoteService, new TestPathService(), upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })));
		const changed = disposables.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const widget = new class extends mock<IChatWidget>() {
			override readonly onDidChangeViewModel = changed.event;
			override readonly viewModel = new class extends mock<IChatViewModel>() {
				override readonly sessionResource = sessionResource;
			}();
		}();
		const instantiation = disposables.add(new TestInstantiationService());
		instantiation.set(IAgentHostConnectionsService, connections);
		instantiation.set(IAgentHostService, agentHost);
		instantiation.set(ILogService, new NullLogService());
		instantiation.stub(IAgentHostUntitledProvisionalSessionService, {
			onDidChange: provisionalChanged.event, get: () => provisionalBackend,
			getInitialSessionConfig: () => typeof initialConfig === 'function' ? initialConfig() : initialConfig,
			getPreparedSessionConfig: () => preparedConfig,
			getResolvedConfig: () => undefined,
			getOrCreate: async (...args) => { provisionalRequests.push(args); return undefined; },
		});
		instantiation.stub(IAgentHostSessionWorkingDirectoryResolver, { resolve: () => URI.file('/workspace') });
		instantiation.stub(IAgentHostNewSessionFolderService, { getFolder: () => folder, onDidChangeFolder: folderChanged.event });
		instantiation.stub(IWorkspaceContextService, { onDidChangeWorkspaceFolders: Event.None });
		instantiation.set(IWorkspaceTrustManagementService, trustService ?? disposables.add(new TestWorkspaceTrustManagementService(true, new ResourceSet([URI.file('/workspace')]))));
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.set(IConfigurationService, configuration);
		const actionWidget = new class extends mock<IActionWidgetService>() {
			override isVisible = false;
			private _onHide: (() => void) | undefined;
			override show<T>(_id: string, _supportsPreview: boolean, _items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				this.isVisible = true;
				this._onHide = delegate.onHide;
			}
			override hide(): void {
				this.isVisible = false;
				const onHide = this._onHide;
				this._onHide = undefined;
				onHide?.();
			}
		}();
		instantiation.set(IActionWidgetService, actionWidget);
		instantiation.set(IHoverService, NullHoverService);
		instantiation.stub(IOpenerService, {});
		instantiation.stub(IDialogService, {});
		instantiation.stub(IStorageService, {});
		instantiation.stub(IPreferencesService, {});
		instantiation.stub(IAgentHostEnablementService, {
			enabled: constObservable(true),
			managedSandboxEnforced: constObservable(false),
			managedSandboxAllowsBypass: constObservable(false),
		});
		instantiation.stub(IChatPhoneInputPresenter, { enabled: constObservable(false) });
		instantiation.stub(IWorkbenchEnvironmentService, { remoteAuthority: undefined });
		const chips = disposables.add(generic
			? instantiation.createInstance(AgentHostGenericConfigChips, widget)
			: instantiation.createInstance(AgentHostChatInputPicker, widget, property));
		return {
			chips, connections, requests, completionRequests, answers, acquired, released, provisionalRequests, sessionResource, restarted, exited, changed, actionWidget,
			setFolder: (target: URI) => {
				folder = target;
				folderChanged.fire(sessionResource);
			},
			setProvisional: (backend: URI) => {
				provisionalBackend = backend;
				provisionalChanged.fire(sessionResource);
			},
			setSessionState: (state: SessionState | Error) => {
				sessionState = state;
				if (state instanceof Error) {
					sessionErrored.fire(state);
				} else {
					sessionChanged.fire(state);
				}
			},
		};
	}

	for (const generic of [false, true]) {
		for (const pending of [false, true]) {
			test(`${generic ? 'generic' : 'dedicated'} chips discard ${pending ? 'pending' : 'resolved'} configuration when selecting an untrusted folder`, async () => {
				const property = generic ? 'choice' : 'branch';
				const result: ResolveSessionConfigResult = {
					schema: { type: 'object', properties: { [property]: { type: 'string', title: 'Branch', enum: ['main'], enumDynamic: true } } },
					values: { [property]: 'main' },
				};
				const rig = createChips(generic, { property });
				const container = dom.$('div');
				rig.chips.render(container);
				await timeout(0);
				if (!pending) {
					for (const answer of rig.answers) {
						await answer.complete(result);
						await timeout(0);
					}
				}
				const trigger = container.querySelector<HTMLElement>('[role="button"]');
				rig.setFolder(URI.file('/untrusted'));
				if (pending) {
					await rig.answers[0].complete(result);
				}
				await timeout(0);
				trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
				await timeout(0);

				assert.deepStrictEqual({
					controls: container.querySelectorAll('[role="button"]').length,
					slots: container.querySelectorAll('.agent-host-generic-chip-slot').length,
					untrustedRequests: rig.requests.filter(request => request.workingDirectory?.path === '/untrusted'),
					completions: rig.completionRequests,
				}, { controls: 0, slots: 0, untrustedRequests: [], completions: [] });
			});
		}

		test(`${generic ? 'generic' : 'dedicated'} started-session pickers keep their menu open on unrelated trust changes`, async () => {
			const foldersChanged = disposables.add(new Emitter<void>());
			const trustService = disposables.add(new class extends TestWorkspaceTrustManagementService {
				override readonly onDidChangeTrustedFolders = foldersChanged.event;
			}());
			const rig = createChips(generic, { sessionResource: URI.parse('agent-host-copilotcli:/started'), trustService });
			const property = generic ? 'choice' : 'mode';
			rig.setSessionState(new class extends mock<SessionState>() {
				override readonly provider = 'copilotcli';
				override readonly config = {
					schema: { type: 'object' as const, properties: { [property]: { type: 'string' as const, title: 'Mode', enum: ['interactive', 'plan'], sessionMutable: true } } },
					values: { [property]: 'interactive' },
				};
				override readonly chats = [];
			}());
			const container = dom.$('div');
			rig.chips.render(container);
			const trigger = container.querySelector<HTMLElement>('[role="button"]');
			assert.ok(trigger);
			trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
			await timeout(0);
			const before = rig.actionWidget.isVisible;
			foldersChanged.fire();
			await trustService.setWorkspaceTrust(false);
			assert.deepStrictEqual({ before, after: rig.actionWidget.isVisible }, { before: true, after: true });
		});

		test(`${generic ? 'generic' : 'dedicated'} chips defer initial configuration until the target folder is trusted`, async () => {
			const trustedFoldersChanged = disposables.add(new Emitter<void>());
			const trustService = disposables.add(new class extends TestWorkspaceTrustManagementService {
				override readonly onDidChangeTrustedFolders = trustedFoldersChanged.event;
			}());
			const rig = createChips(generic, { trustService });
			await timeout(0);
			const blocked = rig.requests.length;
			await trustService.setTrustedUris([URI.file('/workspace')]);
			trustedFoldersChanged.fire();
			await timeout(0);
			const resumed = rig.requests.length;
			for (const answer of rig.answers) {
				await answer.complete({ schema: { type: 'object', properties: {} }, values: {} });
			}
			assert.deepStrictEqual({ blocked, resumed }, { blocked: 0, resumed: 1 });
		});

		test(`${generic ? 'generic' : 'dedicated'} chips clear prepared controls when the first snapshot fails`, () => {
			const property = generic ? 'choice' : 'mode';
			const preparedConfig: ResolveSessionConfigResult = {
				schema: { type: 'object', properties: { [property]: { type: 'string', title: 'Mode', enum: ['interactive', 'autopilot'], enumLabels: ['Interactive', 'Autopilot'] } } },
				values: { [property]: 'autopilot' },
			};
			const rig = createChips(generic, { preparedConfig });
			const container = dom.$('div');
			rig.chips.render(container);
			rig.setProvisional(URI.parse('ahp-session:/failed-first-snapshot'));
			const snapshot = () => ({
				label: container.querySelector('.agent-host-chat-input-picker-label')?.textContent,
				busy: container.querySelector('[aria-busy="true"]') !== null,
			});
			const pending = snapshot();
			rig.setSessionState(new Error('Initial snapshot failed'));
			assert.deepStrictEqual({ pending, failed: snapshot() }, {
				pending: { label: 'Autopilot', busy: true },
				failed: { label: undefined, busy: false },
			});
		});

		test(`${generic ? 'generic' : 'dedicated'} chips render prepared defaults synchronously without another read`, async () => {
			const property = generic ? 'choice' : 'mode';
			const preparedConfig: ResolveSessionConfigResult = {
				schema: { type: 'object', properties: { [property]: { type: 'string', title: 'Mode', enum: ['interactive', 'autopilot'], enumLabels: ['Interactive', 'Autopilot'] } } },
				values: { [property]: 'autopilot' },
			};
			const rig = createChips(generic, { preparedConfig });
			const container = dom.$('div');
			rig.chips.render(container);
			const label = container.querySelector('.agent-host-chat-input-picker-label')?.textContent;
			await timeout(0);
			assert.deepStrictEqual({ label, requests: rig.requests }, { label: 'Autopilot', requests: [] });
		});

		test(`${generic ? 'generic' : 'dedicated'} prepared defaults never override hydrated host configuration`, async () => {
			const property = generic ? 'choice' : 'mode';
			const preparedConfig: ResolveSessionConfigResult = {
				schema: { type: 'object', properties: { [property]: { type: 'string', title: 'Mode', enum: ['interactive', 'autopilot'], enumLabels: ['Interactive', 'Autopilot'] } } },
				values: { [property]: 'interactive' },
			};
			const rig = createChips(generic, { preparedConfig });
			const container = dom.$('div');
			rig.chips.render(container);
			rig.setProvisional(URI.parse('ahp-session:/opaque-prepared'));
			const hydrating = container.textContent;
			rig.setSessionState(new class extends mock<SessionState>() {
				override readonly provider = 'copilotcli';
				override readonly config = { schema: preparedConfig.schema, values: { [property]: 'autopilot' } };
				override readonly chats = [];
			}());
			assert.deepStrictEqual({ hydrating, hydrated: container.textContent }, { hydrating: 'Interactive', hydrated: 'Autopilot' });
		});

		test(`${generic ? 'generic' : 'dedicated'} chips resolve the configured new-chat defaults`, async () => {
			const initialConfig = { mode: 'autopilot', autoApprove: 'autoApprove', isolation: 'folder' };
			const rig = createChips(generic, { initialConfig });
			await timeout(0);
			assert.deepStrictEqual(rig.requests.map(request => ({ ...request, workingDirectory: request.workingDirectory?.toString() })), [{
				provider: 'copilotcli',
				workingDirectory: URI.file('/workspace').toString(),
				config: initialConfig,
			}]);
			await rig.answers[0].complete({ schema: { type: 'object', properties: {} }, values: initialConfig });
		});

		for (const { provider, setting, property, value } of [
			{ provider: 'claude', setting: AgentHostClaudeDefaultPermissionModeSettingId, property: 'permissionMode', value: 'auto' },
			{ provider: 'codex', setting: AgentHostCodexDefaultPermissionsPresetSettingId, property: 'codex.permissionsPreset', value: 'auto-review' },
		]) {
			test(`${generic ? 'generic' : 'dedicated'} ${provider} chips refresh permission defaults only before provisional creation`, async () => {
				const configuration = new TestConfigurationService({ [setting]: 'default' });
				const rig = createChips(generic, {
					configuration, property,
					sessionResource: URI.parse(`agent-host-${provider}:/untitled-permission-default`),
					initialConfig: () => ({ [property]: configuration.getValue(setting) }),
				});
				await timeout(0);
				const changeDefault = async (mode: string) => {
					await configuration.setUserConfiguration(setting, mode);
					configuration.onDidChangeConfigurationEmitter.fire({
						source: ConfigurationTarget.USER,
						affectedKeys: new Set([setting]),
						change: { keys: [setting], overrides: [] },
						affectsConfiguration: key => key === setting,
					});
					await timeout(0);
				};
				await changeDefault(value);
				rig.setProvisional(URI.parse('ahp-session:/provisioned-permission-default'));
				await changeDefault('default');
				assert.deepStrictEqual(rig.requests.map(request => request.config?.[property]), ['default', value]);
			});
		}

		test(`${generic ? 'generic' : 'dedicated'} chips keep resolved configuration during provisional hydration`, async () => {
			const rig = createChips(generic);
			const property = generic ? 'choice' : 'mode';
			const result: ResolveSessionConfigResult = {
				schema: { type: 'object', properties: { [property]: { type: 'string', title: 'Mode', enum: ['interactive', 'autopilot'], enumLabels: ['Interactive', 'Autopilot'] } } },
				values: { [property]: 'autopilot' },
			};
			const container = dom.$('div');
			rig.chips.render(container);
			const snapshot = () => ({
				label: container.querySelector('.agent-host-chat-input-picker-label')?.textContent,
				busy: container.querySelector('[aria-busy="true"]') !== null,
			});
			await timeout(0);
			await rig.answers[0].complete(result);
			await timeout(0);
			if (generic) {
				await rig.answers[1].complete(result);
				await timeout(0);
			}
			const resolved = snapshot();
			rig.setProvisional(URI.parse('ahp-session:/opaque-provisional'));
			const hydrating = snapshot();
			rig.setSessionState(new class extends mock<SessionState>() {
				override readonly provider = 'copilotcli';
				override readonly config = result;
				override readonly chats = [];
			}());
			const hydrated = snapshot();
			rig.setSessionState(new Error('Session no longer available'));
			const failed = snapshot();
			assert.deepStrictEqual({ resolved, hydrating, hydrated, failed }, {
				resolved: { label: 'Autopilot', busy: false },
				hydrating: { label: 'Autopilot', busy: true },
				hydrated: { label: 'Autopilot', busy: false },
				failed: { label: undefined, busy: false },
			});
		});

		test(`${generic ? 'generic' : 'dedicated'} chips preserve a pending cold-start read and refresh a settled value on restart`, async () => {
			const rig = createChips(generic);
			await timeout(0);
			rig.restarted.fire();
			await timeout(0);
			const afterInitialStart = rig.requests.length;
			await rig.answers[0].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'interactive' } });
			await timeout(0);
			rig.restarted.fire();
			await timeout(0);
			const afterRestart = rig.requests.length;
			await rig.answers.at(-1)?.complete({ schema: { type: 'object', properties: {} }, values: { mode: 'plan' } });
			await timeout(0);
			rig.connections.registerSessionResource(URI.parse('ahp-session:/restored-after-start'), AMBIENT_AGENT_HOST_AUTHORITY, 'copilotcli');
			await timeout(0);
			assert.deepStrictEqual({ afterInitialStart, afterRestart, afterRestoration: rig.requests.length }, {
				afterInitialStart: 1, afterRestart: 2, afterRestoration: 2,
			});
		});

		test(`${generic ? 'generic' : 'dedicated'} chips invalidate a pending read when the host exits before restarting`, async () => {
			const rig = createChips(generic);
			await timeout(0);
			rig.exited.fire(0);
			rig.restarted.fire();
			await timeout(0);
			await rig.answers[0].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'stale' } });
			await rig.answers[1].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'plan' } });
			await timeout(0);
			assert.deepStrictEqual(rig.requests.map(request => request.provider), ['copilotcli', 'copilotcli']);
		});

		test(`${generic ? 'generic' : 'dedicated'} chips ignore 1780 unrelated restored identities and share pending reads`, async () => {
			const rig = createChips(generic);
			await timeout(0);
			for (let i = 0; i < 1780; i++) {
				rig.connections.registerSessionResource(URI.parse(`ahp-session:/restored-${i}`), AMBIENT_AGENT_HOST_AUTHORITY, 'copilotcli');
			}
			rig.changed.fire({ previousSessionResource: rig.sessionResource, currentSessionResource: rig.sessionResource });
			await timeout(0);
			const duringRestoration = rig.requests.length;
			await rig.answers[0].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'interactive' } });
			await timeout(0);
			rig.connections.registerSessionResource(URI.parse('ahp-session:/another-restored'), AMBIENT_AGENT_HOST_AUTHORITY, 'copilotcli');
			await timeout(0);
			assert.deepStrictEqual({
				duringRestoration,
				afterRestoration: rig.requests.length,
				providers: rig.requests.map(request => request.provider),
			}, {
				duringRestoration: 1, afterRestoration: 1, providers: ['copilotcli'],
			});
		});

		test(`${generic ? 'generic' : 'dedicated'} chips re-resolve identity changes and restart, and stop reading after disposal`, async () => {
			const rig = createChips(generic);
			await timeout(0);
			rig.connections.registerSessionResource(URI.parse('ahp-session:/untitled-restoration'), AMBIENT_AGENT_HOST_AUTHORITY, 'copilotcli');
			await timeout(0);
			await rig.answers[0].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'stale' } });
			await timeout(0);
			const afterOldIdentity = rig.requests.length;
			await rig.answers[1].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'current' } });
			await timeout(0);
			const afterNewIdentity = rig.requests.length;
			rig.restarted.fire();
			await timeout(0);
			const afterRestart = rig.requests.length;
			rig.chips.dispose();
			await rig.answers[2].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'disposed' } });
			rig.restarted.fire();
			rig.connections.registerSessionResource(URI.parse('ahp-session:/after-disposal'), AMBIENT_AGENT_HOST_AUTHORITY, 'copilotcli');
			await timeout(0);
			assert.deepStrictEqual({
				providers: rig.requests.map(request => request.provider),
				afterOldIdentity, afterNewIdentity, afterRestart,
				afterDisposal: rig.requests.length,
			}, {
				providers: ['copilotcli', 'copilotcli', 'copilotcli'],
				afterOldIdentity: 2, afterNewIdentity: 2,
				afterRestart: 3, afterDisposal: 3,
			});
		});
	}

	test('initial pickers coalesce trust-source notifications during the target trust check', async () => {
		const foldersChanged = disposables.add(new Emitter<void>());
		let trustChecks = 0;
		const trustService = disposables.add(new class extends TestWorkspaceTrustManagementService {
			override readonly onDidChangeTrustedFolders = foldersChanged.event;
			override async getUriTrustInfo(uri: URI) {
				if (++trustChecks <= 3) {
					foldersChanged.fire();
				}
				return { uri, trusted: true };
			}
		}());
		const rigs = [createChips(false, { trustService }), createChips(true, { trustService })];
		await timeout(0);
		for (const rig of rigs) {
			for (const answer of rig.answers) {
				await answer.complete({ schema: { type: 'object', properties: {} }, values: {} });
			}
		}
		assert.deepStrictEqual({ trustChecks, requests: rigs.map(rig => rig.requests.length) }, { trustChecks: 1, requests: [1, 1] });
	});

	for (const generic of [false, true]) {
		for (const provider of ['claude', 'codex']) {
			for (const untitled of [false, true]) {
				for (const initiallyBlocked of [false, true]) {
					test(`policy-disabled ${provider} ${generic ? 'generic' : 'dedicated'} config chips suspend provider access (untitled=${untitled}, cold=${initiallyBlocked})`, async () => {
						const setting = `chat.agentHost.${provider}Agent.enabled`;
						const configuration = new class extends TestConfigurationService {
							blocked = initiallyBlocked;
							override inspect<T>(key: string) {
								const value = super.inspect<T>(key);
								return { ...value, policyValue: key === setting && this.blocked ? value.value : undefined };
							}
						}({ [setting]: !initiallyBlocked });
						const sessionResource = URI.parse(`agent-host-${provider}:/${untitled ? 'untitled-' : ''}policy`);
						const rig = createChips(generic, { sessionResource, configuration });
						await timeout(0);
						const snapshot = () => ({ acquired: rig.acquired.length, released: rig.released.length, requests: rig.requests.length, provisionals: rig.provisionalRequests.length });
						const opened = snapshot();
						const setPolicy = async (blocked: boolean) => {
							configuration.blocked = blocked;
							await configuration.setUserConfiguration(setting, !blocked);
							configuration.onDidChangeConfigurationEmitter.fire({
								source: ConfigurationTarget.USER,
								affectedKeys: new Set([setting]),
								change: { keys: [setting], overrides: [] },
								affectsConfiguration: key => key === setting,
							});
						};
						await setPolicy(true);
						rig.changed.fire({ previousSessionResource: sessionResource, currentSessionResource: sessionResource });
						rig.restarted.fire();
						await timeout(0);
						const blocked = snapshot();
						for (const answer of rig.answers) {
							await answer.complete({ schema: { type: 'object', properties: {} }, values: {} });
						}
						await setPolicy(false);
						await timeout(0);
						assert.deepStrictEqual({ opened, blocked, recovered: snapshot() }, {
							opened: { acquired: !untitled && !initiallyBlocked ? 1 : 0, released: 0, requests: untitled && !initiallyBlocked ? 1 : 0, provisionals: untitled && !generic && !initiallyBlocked ? 1 : 0 },
							blocked: { acquired: !untitled && !initiallyBlocked ? 1 : 0, released: !untitled && !initiallyBlocked ? 1 : 0, requests: untitled && !initiallyBlocked ? 1 : 0, provisionals: untitled && !generic && !initiallyBlocked ? 1 : 0 },
							recovered: { acquired: untitled ? 0 : initiallyBlocked ? 1 : 2, released: !untitled && !initiallyBlocked ? 1 : 0, requests: untitled ? initiallyBlocked ? 1 : 2 : 0, provisionals: untitled && !generic ? initiallyBlocked ? 1 : 2 : 0 },
						});
					});
				}
			}
		}
	}

	for (const provider of ['copilotcli', 'codex', 'claude']) {
		for (const remote of [false, true]) {
			test(`peer selection subscribes only to its owning ${provider} session (${remote ? 'remote' : 'local'})`, () => {
				const acquired: string[] = [];
				const released: string[] = [];
				const configuration = new class extends TestConfigurationService {
					override inspect<T>(key: string) {
						const value = super.inspect<T>(key);
						return { ...value, policyValue: remote ? value.value : undefined };
					}
				}({ 'chat.agentHost.claudeAgent.enabled': false, 'chat.agentHost.codexAgent.enabled': false });
				disposables.add(configuration.onDidChangeConfigurationEmitter);
				const agentHost = new class extends mock<IAgentHostService>() {
					override readonly initializeResult = constObservable(undefined);
					override readonly onAgentHostStart = Event.None;
					override readonly onAgentHostExit = Event.None;
					override readonly onDidNotification = Event.None;
					override readonly resourceUris = identityAgentHostResourceUriMapper;
					override getSubscription<T extends StateComponents>(_kind: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
						acquired.push(resource.toString());
						return { object: createSubscription<ComponentToState[T]>(), dispose: () => released.push(resource.toString()) };
					}
				}();
				const remoteService = new class extends mock<IRemoteAgentHostService>() {
					override readonly onDidChangeConnections = Event.None;
					override readonly connections: readonly IRemoteAgentHostConnectionInfo[] = [{ address: 'host', name: 'Host', status: { kind: 'connected' } }];
					override getConnection() { return agentHost; }
					override getConnectionByAuthority() { return agentHost; }
				}();
				const connections = disposables.add(new AgentHostConnectionsService(agentHost, remoteService, new TestPathService(), upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })));
				const backend = URI.parse(`${provider}:/parent`);
				const resource = connections.getSessionResource(backend, remote ? 'host' : AMBIENT_AGENT_HOST_AUTHORITY)!;
				for (const fragment of ['', 'first-peer', 'second-peer']) {
					const widget = new class extends mock<IChatWidget>() {
						override readonly onDidChangeViewModel = Event.None;
						override readonly viewModel = new class extends mock<IChatViewModel>() {
							override readonly sessionResource = resource.with({ fragment });
						}();
					}();
					const provisional = new class extends mock<IAgentHostUntitledProvisionalSessionService>() {
						override readonly onDidChange = Event.None;
						override get() { return undefined; }
					}();
					const chips = disposables.add(new AgentHostGenericConfigChips(widget,
						disposables.add(new TestInstantiationService()), connections, provisional,
						new class extends mock<IAgentHostSessionWorkingDirectoryResolver>() { }(),
						new class extends mock<IWorkspaceContextService>() { }(),
						new class extends mock<IAgentHostNewSessionFolderService>() { }(),
						new NullLogService(),
						agentHost,
						configuration,
						disposables.add(new TestWorkspaceTrustManagementService()),
					));
					chips.dispose();
				}
				assert.deepStrictEqual({ acquired, released }, {
					acquired: [backend.toString(), backend.toString(), backend.toString()],
					released: [backend.toString(), backend.toString(), backend.toString()],
				});
			});
		}
	}

	test('moves its subscription when the provisional generation changes', () => {
		const sessionResource = URI.parse('agent-host-copilot:/untitled-test');
		const firstBackend = URI.parse('copilot:/first-generation');
		const secondBackend = URI.parse('copilot:/second-generation');
		const provisionalChanged = disposables.add(new Emitter<URI>());
		let currentBackend = firstBackend;
		const provisionalService = {
			onDidChange: provisionalChanged.event,
			get: () => currentBackend,
		} as Partial<IAgentHostUntitledProvisionalSessionService> as IAgentHostUntitledProvisionalSessionService;
		const acquired: string[] = [];
		const released: string[] = [];
		const agentHostService = new class extends mock<IAgentHostService>() {
			override readonly initializeResult = constObservable(undefined);
			declare readonly _serviceBrand: undefined;
			override readonly onDidNotification = Event.None;
			override readonly onAgentHostStart = Event.None;
			override readonly onAgentHostExit = Event.None;

			override getSubscription<T extends StateComponents>(_kind: T, resource: URI, _owner: string): IReference<IAgentSubscription<ComponentToState[T]>> {
				acquired.push(resource.toString());
				return {
					object: createSubscription<ComponentToState[T]>(),
					dispose: () => released.push(resource.toString()),
				};
			}
		}();
		const widget = {
			viewModel: { sessionResource },
			onDidChangeViewModel: Event.None,
		} as Partial<IChatWidget> as IChatWidget;
		const configuration = new TestConfigurationService();
		disposables.add(configuration.onDidChangeConfigurationEmitter);
		const chips = disposables.add(new AgentHostGenericConfigChips(
			widget,
			disposables.add(new TestInstantiationService()),
			new class extends mock<IAgentHostConnectionsService>() {
				override readonly onDidChangeSessionResolution = Event.None;
				override resolveSessionResourceIdentity() {
					return { connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: firstBackend };
				}
				override resolveSessionResource() {
					return { connection: agentHostService, connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: firstBackend };
				}
			}(),
			provisionalService,
			{} as IAgentHostSessionWorkingDirectoryResolver,
			{} as IWorkspaceContextService,
			{} as IAgentHostNewSessionFolderService,
			new NullLogService(),
			agentHostService,
			configuration,
			disposables.add(new TestWorkspaceTrustManagementService()),
		));

		currentBackend = secondBackend;
		provisionalChanged.fire(sessionResource);

		assert.deepStrictEqual({
			acquired,
			released,
		}, {
			acquired: [firstBackend.toString(), secondBackend.toString()],
			released: [firstBackend.toString()],
		});

		chips.dispose();
	});
});

suite('AgentHostInitialSessionConfig', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('retries skipped configuration reads rather than caching denied trust', async () => {
		const folder = URI.file('/workspace');
		const trustService = store.add(new TestWorkspaceTrustManagementService());
		const requests: Parameters<IAgentConnection['resolveSessionConfig']>[0][] = [];
		const result: ResolveSessionConfigResult = { schema: { type: 'object', properties: {} }, values: { mode: 'interactive' } };
		const connection = new class extends mock<IAgentConnection>() {
			override async resolveSessionConfig(request: Parameters<IAgentConnection['resolveSessionConfig']>[0]): Promise<ResolveSessionConfigResult> {
				requests.push(request);
				return result;
			}
		}();
		const resolver = store.add(new AgentHostInitialSessionConfig(error => { throw error; }, trustService));
		const resource = URI.parse('agent-host-copilotcli:/untitled-trust');
		const resolution = { connection, connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/opaque') };
		const blocked = { result: await resolver.resolve(resource, 'copilotcli', resolution, folder), requests: [...requests] };
		await trustService.setTrustedUris([folder]);
		const retried = await resolver.resolve(resource, 'copilotcli', resolution, folder);
		assert.deepStrictEqual({ blocked, retried, requests }, {
			blocked: { result: undefined, requests: [] },
			retried: result,
			requests: [{ provider: 'copilotcli', workingDirectory: folder }],
		});
	});

	test('shares equal defaults and discards results for superseded defaults', async () => {
		const configs: (Record<string, unknown> | undefined)[] = [];
		const answers: DeferredPromise<ResolveSessionConfigResult>[] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override resolveSessionConfig(request: Parameters<IAgentConnection['resolveSessionConfig']>[0]): Promise<ResolveSessionConfigResult> {
				configs.push(request.config);
				const answer = new DeferredPromise<ResolveSessionConfigResult>();
				answers.push(answer);
				return answer.p;
			}
		}();
		const resource = URI.parse('agent-host-copilotcli:/untitled-test');
		const resolution = { connection, connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/opaque') };
		const resolver = store.add(new AgentHostInitialSessionConfig(error => { throw error; }, store.add(new TestWorkspaceTrustManagementService())));
		const initial = resolver.resolve(resource, 'copilotcli', resolution, undefined, { mode: 'interactive' });
		const shared = resolver.resolve(resource, 'copilotcli', resolution, undefined, { mode: 'interactive' });
		await timeout(0);
		const updated = resolver.resolve(resource, 'copilotcli', resolution, undefined, { mode: 'autopilot' });
		await timeout(0);
		await answers[0].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'interactive' } });
		await answers[1].complete({ schema: { type: 'object', properties: {} }, values: { mode: 'autopilot' } });
		assert.deepStrictEqual({ shared: initial === shared, configs, stale: await initial, updated: (await updated)?.values }, {
			shared: true, configs: [{ mode: 'interactive' }, { mode: 'autopilot' }], stale: undefined, updated: { mode: 'autopilot' },
		});
	});

	test('shares reads, retries logged failures and invalidates changed owning connections and folders', async () => {
		const requests: string[] = [];
		const answers: DeferredPromise<ResolveSessionConfigResult>[] = [];
		const errors: unknown[] = [];
		const makeConnection = (name: string) => new class extends mock<IAgentConnection>() {
			override readonly initializeResult = constObservable(undefined);
			override resolveSessionConfig(): Promise<ResolveSessionConfigResult> {
				requests.push(name);
				const answer = new DeferredPromise<ResolveSessionConfigResult>();
				answers.push(answer);
				return answer.p;
			}
		}();
		const first = { connection: makeConnection('first'), connectionAuthority: 'opaque-host', backendSession: URI.parse('native-provider:/opaque') };
		const second = { ...first, connection: makeConnection('second') };
		const resource = URI.parse('remote-opaque-host-test-agent:/untitled-test');
		const folder = URI.file('/folder');
		const resolver = store.add(new AgentHostInitialSessionConfig(error => errors.push(error), store.add(new TestWorkspaceTrustManagementService(true, new ResourceSet([folder, URI.file('/new-folder')])))));
		const failing = resolver.resolve(resource, 'test-agent', first, folder);
		const shared = resolver.resolve(resource, 'test-agent', first, folder);
		await timeout(0);
		const failure = new Error('Unavailable');
		await answers[0].error(failure);
		await failing;
		const retry = resolver.resolve(resource, 'test-agent', first, folder);
		await timeout(0);
		const reconnected = resolver.resolve(resource, 'test-agent', second, folder);
		await timeout(0);
		await answers[1].complete({ schema: { type: 'object', properties: {} }, values: { stale: true } });
		const staleResult = await retry;
		await answers[2].complete({ schema: { type: 'object', properties: {} }, values: { current: true } });
		const currentResult = await reconnected;
		const changedFolder = resolver.resolve(resource, 'test-agent', second, URI.file('/new-folder'));
		await timeout(0);
		resolver.clear();
		await answers[3].complete({ schema: { type: 'object', properties: {} }, values: { stale: true } });
		assert.deepStrictEqual({
			shared: failing === shared, requests, errors, staleResult,
			currentResult: currentResult?.values, clearedResult: await changedFolder,
			currentValue: resolver.value,
		}, {
			shared: true, requests: ['first', 'first', 'second', 'second'], errors: [failure],
			staleResult: undefined, currentResult: { current: true }, clearedResult: undefined, currentValue: undefined,
		});
	});

	test('does not dispatch after disposal during target trust resolution', async () => {
		const trustCheck = new DeferredPromise<boolean>();
		const trustService = store.add(new class extends TestWorkspaceTrustManagementService {
			override async getUriTrustInfo(uri: URI) { return { uri, trusted: await trustCheck.p }; }
		}());
		const requests: Parameters<IAgentConnection['resolveSessionConfig']>[0][] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override async resolveSessionConfig(request: Parameters<IAgentConnection['resolveSessionConfig']>[0]): Promise<ResolveSessionConfigResult> {
				requests.push(request);
				return { schema: { type: 'object', properties: {} }, values: {} };
			}
		}();
		const resolver = store.add(new AgentHostInitialSessionConfig(error => { throw error; }, trustService));
		const pending = resolver.resolve(URI.parse('agent-host-copilotcli:/untitled-trust'), 'copilotcli', {
			connection, connectionAuthority: AMBIENT_AGENT_HOST_AUTHORITY, backendSession: URI.parse('ahp-session:/opaque'),
		}, URI.file('/workspace'));
		await timeout(0);
		resolver.dispose();
		await trustCheck.complete(true);
		assert.deepStrictEqual({ result: await pending, requests }, { result: undefined, requests: [] });
	});
});

suite('AgentHostGenericConfigChips - remote sessions', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const firstResource = URI.parse('remote-host-one-test-agent:/same-id');
	const secondResource = URI.parse('remote-host-two-test-agent:/same-id');
	const backendSession = URI.parse('ahp-session:/same-id');
	const workingDirectory = URI.file('/remote/workspace');

	function makeConfig(): ResolveSessionConfigResult {
		return {
			schema: {
				type: 'object', properties: {
					customChoice: { type: 'string', title: 'Custom Choice', enum: ['first', 'second'], enumLabels: ['First Option', 'Second Option'], sessionMutable: true },
					toggle: { type: 'boolean', title: 'Toggle', sessionMutable: true },
					mode: { type: 'string', title: 'Mode', enum: ['interactive', 'plan'], sessionMutable: true },
					autoApprove: { type: 'string', title: 'Approvals', enum: ['default', 'autoApprove'], sessionMutable: true },
					immutable: { type: 'string', title: 'Immutable', enum: ['first'], sessionMutable: false },
					unspecified: { type: 'boolean', title: 'Unspecified' },
					locked: { type: 'string', title: 'Locked', enum: ['first'], sessionMutable: true, readOnly: true },
					structured: { type: 'object', title: 'Structured', sessionMutable: true },
				}
			},
			values: { customChoice: 'first', toggle: false, locked: 'first' },
		};
	}

	function makeHost(config: ResolveSessionConfigResult) {
		const changed = store.add(new Emitter<SessionState>());
		let state = new class extends mock<SessionState>() {
			override readonly provider = 'test-agent';
			override readonly workingDirectories = [workingDirectory.toString()];
			override readonly config = config;
		}();
		const subscriptions: { [K in StateComponents]?: IAgentSubscription<ComponentToState[K]> } = {
			[StateComponents.Session]: {
				get value() { return state; },
				get verifiedValue() { return state; },
				onDidChange: changed.event, onWillApplyAction: Event.None, onDidApplyAction: Event.None,
			},
		};
		const connection = new class extends mock<IAgentConnection>() {
			override readonly initializeResult = constObservable(undefined);
			override readonly onDidNotification = Event.None;
			acquired = 0;
			released = 0;
			readonly dispatches: { channel: string; config: Record<string, unknown> }[] = [];
			readonly completionRequests: Parameters<IAgentConnection['sessionConfigCompletions']>[0][] = [];
			completionResult: Promise<SessionConfigCompletionsResult> = Promise.resolve({ items: [{ value: 'second', label: 'Dynamic Option' }] });

			override getSubscription<T extends StateComponents>(kind: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
				assert.strictEqual(resource.toString(), backendSession.toString());
				const subscription = subscriptions[kind];
				assert.ok(subscription);
				this.acquired++;
				return { object: subscription, dispose: () => this.released++ };
			}
			override dispatch(channel: string, action: Parameters<IAgentConnection['dispatch']>[1]): void {
				assert.strictEqual(action.type, ActionType.SessionConfigChanged);
				if (action.type === ActionType.SessionConfigChanged) {
					this.dispatches.push({ channel, config: action.config });
				}
			}
			override async sessionConfigCompletions(params: Parameters<IAgentConnection['sessionConfigCompletions']>[0]): Promise<SessionConfigCompletionsResult> {
				this.completionRequests.push(params);
				return this.completionResult;
			}
		}();
		return {
			connection, update: (config: ResolveSessionConfigResult) => {
				state = { ...state, config };
				changed.fire(state);
			}
		};
	}

	function setup(config = makeConfig(), connected = true, firstConnection?: IAgentConnection) {
		const host = makeHost(config);
		const secondHost = makeHost(makeConfig());
		const connectionsChanged = store.add(new Emitter<void>());
		const viewModelChanged = store.add(new Emitter<IChatWidgetViewModelChangeEvent>());
		const remoteConnections = new Map<string, IAgentConnection>();
		if (connected) {
			remoteConnections.set('host-one', firstConnection ?? host.connection);
		}
		remoteConnections.set('host-two', secondHost.connection);
		const ambient = new class extends mock<IAgentHostService>() {
			override readonly initializeResult = constObservable(undefined);
			override readonly onAgentHostStart = Event.None;
			override readonly onAgentHostExit = Event.None;
			override readonly resourceUris = identityAgentHostResourceUriMapper;
		}();
		const remoteService = new class extends mock<IRemoteAgentHostService>() {
			override readonly onDidChangeConnections = connectionsChanged.event;
			override get connections(): readonly IRemoteAgentHostConnectionInfo[] {
				return [...remoteConnections.keys()].map(address => ({ address, name: address, status: { kind: 'connected' } }));
			}
			override getConnection(address: string) { return remoteConnections.get(address); }
			override getConnectionByAuthority(authority: string) {
				return [...remoteConnections].find(([address]) => agentHostAuthority(address) === authority)?.[1];
			}
		}();
		const connectionsService = store.add(new AgentHostConnectionsService(ambient, remoteService, new TestPathService(), upcastPartial<ILabelService>({ registerFormatter: () => Disposable.None })));
		const registerPolicy = (address: string) => store.add(connectionsService.registerSessionResolutionPolicy(agentHostAuthority(address), {
			sessionSchemeAlias: { ui: 'test-agent', backend: 'ahp-session' },
		}));
		registerPolicy('host-one');
		registerPolicy('host-two');
		const widget = new class extends mock<IChatWidget>() {
			override readonly onDidChangeViewModel = viewModelChanged.event;
			override viewModel = new class extends mock<IChatViewModel>() {
				override readonly sessionResource = firstResource;
			}();
		}();
		const shown = store.add(new Emitter<void>());
		const actionWidget = new class extends mock<IActionWidgetService>() {
			override isVisible = false;
			showCount = 0;
			labels: (string | undefined)[] = [];
			select: (label: string) => Promise<void> = async () => { throw new Error('Picker is not open'); };
			onHide: (() => void) | undefined;
			override show<T>(_id: string, _preview: boolean, items: readonly IActionListItem<T>[], delegate: IActionListDelegate<T>): void {
				this.isVisible = true;
				this.showCount++;
				this.labels = items.map(item => item.label);
				this.onHide = delegate.onHide;
				this.select = async label => {
					const item = items.find(item => item.label === label)?.item;
					assert.ok(item);
					await delegate.onSelect(item);
				};
				shown.fire();
			}
			override hide(): void {
				this.isVisible = false;
				const onHide = this.onHide;
				this.onHide = undefined;
				onHide?.();
			}
		}();
		const refreshes: Parameters<IAgentHostUntitledProvisionalSessionService['refreshResolvedConfig']>[] = [];
		const warnings: string[] = [];
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.set(ILogService, new class extends NullLogService {
			override warn(message: string): void { warnings.push(message); }
		}());
		instantiationService.set(IAgentHostConnectionsService, connectionsService);
		instantiationService.set(IAgentHostService, ambient);
		instantiationService.set(IActionWidgetService, actionWidget);
		const configuration = new TestConfigurationService();
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiationService.set(IConfigurationService, configuration);
		instantiationService.set(IHoverService, NullHoverService);
		instantiationService.set(IOpenerService, NullOpenerService);
		instantiationService.set(IDialogService, new TestDialogService());
		instantiationService.set(IStorageService, store.add(new TestStorageService()));
		instantiationService.stub(IPreferencesService, {});
		instantiationService.stub(IAgentHostSessionWorkingDirectoryResolver, { resolve: () => undefined });
		instantiationService.stub(IWorkspaceContextService, { getWorkspace: () => (testIWorkspace({ id: 'test', folders: [] })) });
		instantiationService.set(IWorkspaceTrustManagementService, store.add(new TestWorkspaceTrustManagementService()));
		instantiationService.stub(IAgentHostNewSessionFolderService, { getFolder: () => undefined, getDefaultFolder: () => undefined });
		instantiationService.stub(IAgentHostUntitledProvisionalSessionService, {
			onDidChange: Event.None, get: () => undefined, getResolvedConfig: () => undefined,
			refreshResolvedConfig: async (...args) => { refreshes.push(args); },
		});
		instantiationService.stub(IAgentHostEnablementService, { managedSandboxEnforced: constObservable(false), managedSandboxAllowsBypass: constObservable(false) });
		instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority: undefined });
		instantiationService.stub(IChatPhoneInputPresenter, { enabled: constObservable(false) });
		const lane = store.add(instantiationService.createInstance(AgentHostGenericConfigChips, widget));
		const container = document.createElement('div');
		lane.render(container);
		function trigger(property: string): HTMLElement {
			const trigger = container.querySelector<HTMLElement>(`.agent-host-chat-input-picker-host-${property} [role="button"]`);
			assert.ok(trigger);
			return trigger;
		}
		return {
			host, secondHost, config, lane, container, widget, instantiationService, remoteConnections, connectionsChanged, actionWidget, refreshes, warnings,
			trigger,
			addHost: (address: string, connection: IAgentConnection) => {
				remoteConnections.set(address, connection);
				registerPolicy(address);
				connectionsChanged.fire();
			},
			open: async (property = 'customChoice') => {
				const opened = Event.toPromise(shown.event);
				trigger(property).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
				await opened;
			},
			switchSession: (sessionResource = secondResource) => {
				const previousSessionResource = widget.viewModel.sessionResource;
				widget.viewModel = new class extends mock<IChatViewModel>() { override readonly sessionResource = sessionResource; }();
				viewModelChanged.fire({ previousSessionResource, currentSessionResource: sessionResource });
			},
		};
	}

	test('renders only supported mutable generic properties and preserves read-only presentation', () => {
		const { container } = setup();
		assert.deepStrictEqual({
			chips: container.querySelectorAll('.agent-host-generic-chip-slot').length,
			buttons: [...container.querySelectorAll('[role="button"]')].map(element => element.getAttribute('aria-label')),
			readOnly: container.querySelectorAll('[aria-readonly="true"]').length,
		}, {
			chips: 3,
			buttons: ['Custom Choice: First Option', 'Toggle: Off'],
			readOnly: 1,
		});
	});

	test('hides the input request timeout picker without changing host configuration', () => {
		const config = makeConfig();
		config.schema.properties.inputRequestTimeout = { type: 'string', title: 'Question timeout', enum: ['5m', '4h', 'none'], default: '5m', sessionMutable: true };
		config.values.inputRequestTimeout = '4h';
		const originalConfig = structuredClone(config);
		const { container, host } = setup(config);

		assert.deepStrictEqual({
			timeout: container.querySelector('.agent-host-chat-input-picker-host-inputRequestTimeout'),
			buttons: [...container.querySelectorAll('[role="button"]')].map(element => element.getAttribute('aria-label')),
			config,
			writes: host.connection.dispatches,
		}, {
			timeout: null,
			buttons: ['Custom Choice: First Option', 'Toggle: Off'],
			config: originalConfig,
			writes: [],
		});
	});

	test('native approvals and host-owned reports do not create duplicate generic chips', () => {
		const config = makeConfig();
		delete config.schema.properties.autoApprove;
		config.schema.properties.approvalMode = { type: 'string', title: 'Native approvals', enum: ['manual', 'assisted', 'allow-all'], sessionMutable: true };
		config.schema.properties.effectiveApprovalMode = { type: 'string', title: 'Effective approvals', enum: ['manual', 'assisted', 'allow-all', 'unknown'], readOnly: true };
		config.schema.properties.target = { type: 'string', title: 'Target', enum: ['workspace', 'worktree'], sessionMutable: false };
		const { container } = setup(config);
		assert.deepStrictEqual({
			chips: container.querySelectorAll('.agent-host-generic-chip-slot').length,
			native: container.querySelector('.agent-host-chat-input-picker-host-approvalMode'),
			effective: container.querySelector('.agent-host-chat-input-picker-host-effectiveApprovalMode'),
			target: container.querySelector('.agent-host-chat-input-picker-host-target'),
		}, { chips: 3, native: null, effective: null, target: null });
	});

	test('malformed preferred VS approval schemas remain editable through generic fallback only', async () => {
		const config = makeConfig();
		config.schema.properties.autoApprove = { type: 'string', title: 'Custom approvals', enum: ['custom', 'other'], sessionMutable: true };
		config.schema.properties.approvalMode = { type: 'string', title: 'Native approvals', enum: ['manual', 'assisted', 'allow-all'], sessionMutable: true };
		config.values.autoApprove = 'custom';
		const rig = setup(config);
		await rig.open('autoApprove');
		await rig.actionWidget.select('other');
		assert.deepStrictEqual({
			fallback: rig.trigger('autoApprove').getAttribute('aria-label'),
			native: rig.container.querySelector('.agent-host-chat-input-picker-host-approvalMode'),
			writes: rig.host.connection.dispatches,
		}, {
			fallback: 'Custom approvals: custom', native: null,
			writes: [{ channel: backendSession.toString(), config: { autoApprove: 'other' } }],
		});
	});

	test('sends the raw selection to the owning session and refreshes with its advertised provider', async () => {
		const { open, actionWidget, host, secondHost, refreshes, config, trigger } = setup();
		await open();
		await actionWidget.select('Second Option');
		host.update({ ...config, values: { ...config.values, customChoice: 'second' } });
		assert.deepStrictEqual({
			writes: host.connection.dispatches,
			otherWrites: secondHost.connection.dispatches,
			refreshes: refreshes.map(([resource, provider, directory, values]) => [resource.toString(), provider, directory?.toString(), values]),
			label: trigger('customChoice').getAttribute('aria-label'),
		}, {
			writes: [{ channel: backendSession.toString(), config: { customChoice: 'second' } }],
			otherWrites: [],
			refreshes: [[firstResource.toString(), 'test-agent', workingDirectory.toString(), { customChoice: 'second', toggle: false, locked: 'first' }]],
			label: 'Custom Choice: Second Option',
		});
	});

	test('preserves boolean values when writing a generic property', async () => {
		const { open, actionWidget, host } = setup();
		await open('toggle');
		await actionWidget.select('On');
		assert.deepStrictEqual(host.connection.dispatches, [{ channel: backendSession.toString(), config: { toggle: true } }]);
	});

	test('routes a reopened picker to the second host even with the same backend session URI', async () => {
		const { switchSession, open, actionWidget, host, secondHost } = setup();
		switchSession();
		await open();
		await actionWidget.select('Second Option');
		assert.deepStrictEqual([host.connection.dispatches, secondHost.connection.dispatches], [
			[], [{ channel: backendSession.toString(), config: { customChoice: 'second' } }],
		]);
	});

	test('routes selections to a third, fourth and fifth host added after the picker was created', async () => {
		const { addHost, switchSession, open, actionWidget, host, secondHost, refreshes } = setup();
		const additionalHosts = ['host-three', 'host-four', 'host-five'].map(address => ({ address, ...makeHost(makeConfig()) }));
		for (const { address, connection } of additionalHosts) {
			addHost(address, connection);
			switchSession(URI.parse(`remote-${agentHostAuthority(address)}-test-agent:/same-id`));
			await open();
			await actionWidget.select('Second Option');
		}
		assert.deepStrictEqual({
			originalWrites: [host.connection.dispatches, secondHost.connection.dispatches],
			additionalWrites: additionalHosts.map(({ connection }) => connection.dispatches),
			refreshTargets: refreshes.map(([resource, provider]) => [resource.toString(), provider]),
		}, {
			originalWrites: [[], []],
			additionalWrites: additionalHosts.map(() => [{ channel: backendSession.toString(), config: { customChoice: 'second' } }]),
			refreshTargets: additionalHosts.map(({ address }) => [`remote-${agentHostAuthority(address)}-test-agent:/same-id`, 'test-agent']),
		});
	});

	test('waits for the remote connection and releases subscriptions when disconnected', () => {
		const { host, lane, container, remoteConnections, connectionsChanged } = setup(makeConfig(), false);
		assert.strictEqual(container.childElementCount, 0);
		remoteConnections.set('host-one', host.connection);
		connectionsChanged.fire();
		const connectedChips = container.childElementCount;
		remoteConnections.delete('host-one');
		connectionsChanged.fire();
		assert.deepStrictEqual({
			connectedChips, disconnectedChips: container.childElementCount,
			acquired: host.connection.acquired, released: host.connection.released,
		}, { connectedChips: 3, disconnectedChips: 0, acquired: 4, released: 4 });
		lane.dispose();
	});

	for (const notificationFirst of [false, true]) {
		test(`recovers a not-yet-created session when the creation notification arrives ${notificationFirst ? 'before' : 'after'} the subscription error`, async () => {
			const config = makeConfig();
			const notifications = store.add(new Emitter<INotification>());
			const initial = new DeferredPromise<IStateSnapshot>();
			store.add({ dispose: () => initial.cancel() });
			let subscribeCalls = 0;
			let seq = 0;
			const state = new class extends mock<SessionState>() {
				override readonly provider = 'test-agent';
				override readonly config = config;
			}();
			const manager = store.add(new AgentSubscriptionManager('test-client', () => ++seq, () => { }, async resource => {
				subscribeCalls++;
				return subscribeCalls === 1 ? initial.p : { resource: resource.toString(), state, fromSeq: 0 };
			}, () => { }));
			const connection = new class extends mock<IAgentConnection>() {
				override readonly initializeResult = constObservable(undefined);
				override readonly onDidNotification = notifications.event;
				override getSubscription<T extends StateComponents>(kind: T, resource: URI, owner: string): IReference<IAgentSubscription<ComponentToState[T]>> {
					return manager.getSubscription(kind, resource, owner);
				}
			}();
			const { container, widget, instantiationService } = setup(config, true, connection);
			const standalone = document.createElement('div');
			store.add(instantiationService.createInstance(AgentHostChatInputPicker, widget, 'customChoice')).render(standalone);
			const notify = () => notifications.fire({
				type: NotificationType.SessionAdded,
				channel: 'ahp-root://',
				summary: new class extends mock<SessionSummary>() { override readonly resource = backendSession.toString(); }(),
			});
			if (notificationFirst) {
				notify();
			}
			initial.error(new Error('Session has not been created yet'));
			await timeout(0);
			if (!notificationFirst) {
				notify();
			}
			await timeout(0);

			assert.deepStrictEqual({
				subscribeCalls,
				buttons: [...container.querySelectorAll('[role="button"]')].map(element => element.getAttribute('aria-label')),
				standaloneButton: standalone.querySelector('[role="button"]')?.getAttribute('aria-label'),
			}, {
				subscribeCalls: 2,
				buttons: ['Custom Choice: First Option', 'Toggle: Off'],
				standaloneButton: 'Custom Choice: First Option',
			});
		});
	}

	test('retries only once per matching creation notification and stops listening on disposal', async () => {
		const notifications = store.add(new Emitter<INotification>());
		const errors = store.add(new Emitter<Error>());
		const subscription: IAgentSubscription<SessionState> = {
			...createSubscription<SessionState>(),
			value: new Error('Session not available'),
			onDidError: errors.event,
		};
		const connection = new class extends mock<IAgentConnection>() {
			override readonly initializeResult = constObservable(undefined);
			override readonly onDidNotification = notifications.event;
		}();
		let retries = 0;
		const listener = store.add(retrySessionConfigSubscriptionOnCreation(connection, backendSession, subscription, () => retries++));
		const notify = (resource: string) => notifications.fire({
			type: NotificationType.SessionAdded,
			channel: 'ahp-root://',
			summary: new class extends mock<SessionSummary>() { override readonly resource = resource; }(),
		});
		errors.fire(new Error('Still unavailable'));
		notify('ahp-session:/unrelated');
		const unrelatedRetries = retries;
		notify(backendSession.toString());
		await timeout(0);
		errors.fire(new Error('Retry also failed'));
		await timeout(0);
		const failedRetryCount = retries;
		notify(backendSession.toString());
		listener.dispose();
		notify(backendSession.toString());
		await timeout(0);
		assert.deepStrictEqual({ unrelatedRetries, failedRetryCount, afterDisposal: retries }, {
			unrelatedRetries: 0, failedRetryCount: 1, afterDisposal: 1,
		});
	});

	test('keeps an open picker when another connection changes', async () => {
		const { open, actionWidget, connectionsChanged, host } = setup();
		await open();
		const acquired = host.connection.acquired;
		connectionsChanged.fire();
		assert.deepStrictEqual({ open: actionWidget.isVisible, acquired: host.connection.acquired }, { open: true, acquired });
	});

	for (const change of ['session', 'connection', 'readOnly', 'sessionMutable'] as const) {
		test(`rejects an obsolete selection after a ${change} change`, async () => {
			const { open, actionWidget, host, secondHost, config, switchSession, remoteConnections, connectionsChanged } = setup();
			await open();
			const select = actionWidget.select;
			if (change === 'session') {
				switchSession();
			} else if (change === 'connection') {
				remoteConnections.set('host-one', secondHost.connection);
				connectionsChanged.fire();
			} else {
				host.update({
					...config,
					schema: {
						...config.schema, properties: {
							...config.schema.properties,
							customChoice: { ...config.schema.properties.customChoice, [change]: change === 'readOnly' },
						}
					},
				});
			}
			await assert.rejects(select('Second Option'), isCancellationError);
			assert.deepStrictEqual([host.connection.dispatches, secondHost.connection.dispatches], [[], []]);
		});
	}

	test('requests dynamic options from the remote provider and current working directory', async () => {
		const config = makeConfig();
		config.schema.properties.customChoice = { ...config.schema.properties.customChoice, enumDynamic: true };
		const { open, host, actionWidget } = setup(config);
		await open();
		assert.deepStrictEqual({
			requests: host.connection.completionRequests.map(request => ({ ...request, workingDirectory: request.workingDirectory?.toString() })), labels: actionWidget.labels,
		}, {
			requests: [{ provider: 'test-agent', property: 'customChoice', query: undefined, workingDirectory: workingDirectory.toString(), config: { customChoice: 'first', toggle: false, locked: 'first' } }],
			labels: ['Dynamic Option'],
		});
	});

	test('uses schema options when a dynamic lookup fails', async () => {
		const config = makeConfig();
		config.schema.properties.customChoice.enumDynamic = true;
		const { open, host, actionWidget, warnings } = setup(config);
		const pending = new DeferredPromise<SessionConfigCompletionsResult>();
		store.add({ dispose: () => pending.cancel() });
		host.connection.completionResult = pending.p;
		const opened = open();
		pending.error(new Error('Provider unavailable'));
		await opened;
		await actionWidget.select('Second Option');

		assert.deepStrictEqual({
			labels: actionWidget.labels,
			writes: host.connection.dispatches,
			warnings,
		}, {
			labels: ['First Option', 'Second Option'],
			writes: [{ channel: backendSession.toString(), config: { customChoice: 'second' } }],
			warnings: ['[AgentHostChatInputPicker] Failed to load dynamic session configuration options; using schema options.'],
		});
	});

	for (const cancellation of ['provider cancellation', 'session switch'] as const) {
		test(`does not show schema options after ${cancellation}`, async () => {
			const config = makeConfig();
			config.schema.properties.customChoice.enumDynamic = true;
			const { trigger, host, actionWidget, switchSession, warnings } = setup(config);
			const pending = new DeferredPromise<SessionConfigCompletionsResult>();
			store.add({ dispose: () => pending.cancel() });
			host.connection.completionResult = pending.p;
			trigger('customChoice').click();
			if (cancellation === 'session switch') {
				switchSession();
			}
			pending.error(cancellation === 'provider cancellation' ? new CancellationError() : new Error('Provider unavailable'));
			await timeout(0);
			assert.deepStrictEqual({ shown: actionWidget.showCount, warnings }, { shown: 0, warnings: [] });
		});
	}

	test('does not show late completions after switching to a host with the same backend session URI', async () => {
		const config = makeConfig();
		config.schema.properties.customChoice.enumDynamic = true;
		const { trigger, host, switchSession, actionWidget } = setup(config);
		const pending = new DeferredPromise<SessionConfigCompletionsResult>();
		store.add({ dispose: () => pending.cancel() });
		host.connection.completionResult = pending.p;
		trigger('customChoice').click();
		switchSession();
		pending.complete({ items: [{ value: 'second', label: 'Obsolete Option' }] });
		await timeout(0);
		assert.strictEqual(actionWidget.showCount, 0);
	});

	test('does not open after the host makes a field read-only during a dynamic lookup', async () => {
		const config = makeConfig();
		config.schema.properties.customChoice.enumDynamic = true;
		const { trigger, host, actionWidget } = setup(config);
		const pending = new DeferredPromise<SessionConfigCompletionsResult>();
		store.add({ dispose: () => pending.cancel() });
		host.connection.completionResult = pending.p;
		trigger('customChoice').click();
		host.update({
			...config,
			schema: {
				...config.schema, properties: {
					...config.schema.properties,
					customChoice: { ...config.schema.properties.customChoice, readOnly: true },
				}
			},
		});
		pending.complete({ items: [{ value: 'second', label: 'Obsolete Option' }] });
		await timeout(0);
		assert.strictEqual(actionWidget.showCount, 0);
	});

});
