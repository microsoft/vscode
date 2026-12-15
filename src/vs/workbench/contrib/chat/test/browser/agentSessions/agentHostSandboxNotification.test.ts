/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { stub, restore } from 'sinon';
import { h } from '../../../../../../base/browser/dom.js';
import { renderMarkdown } from '../../../../../../base/browser/markdownRenderer.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { isMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { Disposable, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { agentHostConnectionKinds } from '../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { agentHostAuthority, identityAgentHostResourceUriMapper, type IAgentHostResourceUriMapper } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostConnectionsService, IAgentHostSessionResolution } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentConnection, IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { withAgentSandboxCertificate, type IAgentSandboxCertificateStatus } from '../../../../../../platform/agentHost/common/meta/agentSandboxCertificate.js';
import { agentSandboxDiagnosticsMetaKey, agentSandboxLocalNetworkRequiredMetaKey } from '../../../../../../platform/agentHost/common/meta/agentSandboxDiagnostics.js';
import { withSessionSandboxPolicy } from '../../../../../../platform/agentHost/common/meta/agentSandboxPolicyMeta.js';
import { withChatSandboxState, withSessionSandboxState } from '../../../../../../platform/agentHost/common/meta/agentSandboxStateMeta.js';
import { AgentHostSandboxConfigKey, AgentHostSandboxKey } from '../../../../../../platform/agentHost/common/sandboxConfigSchema.js';
import { assignHostSandboxProfile, readHostSandboxProfile } from '../../../../../../platform/agentHost/common/sandboxProfiles.js';
import { TestSandboxProfilesHost } from '../../../../../../platform/agentHost/test/common/sandboxProfilesTestUtils.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { InitializeResult } from '../../../../../../platform/agentHost/common/state/protocol/common/commands.js';
import { createSessionState, ROOT_STATE_URI, SessionState, SessionStatus, StateComponents, type ChatState, type ComponentToState, type RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { Context } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { readSandboxProfiles, writeSandboxProfiles } from '../../../../../../platform/sandbox/common/sandboxProfiles.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { ISandboxDependencyInstallOptions, ITerminalSandboxService } from '../../../../../../platform/sandbox/common/terminalSandboxService.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import type { IAgentSandboxRequirementsReport, IAgentSandboxRequirementsVerification } from '../../../../../../platform/agentHost/common/agent.js';
import { ITerminalInstance, ITerminalService, type ICreateTerminalOptions } from '../../../../terminal/browser/terminal.js';
import { IAgentHostTerminalCreateOptions, IAgentHostTerminalService } from '../../../../terminal/browser/agentHostTerminalService.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { AgentHostSandboxNotification } from '../../../browser/agentSessions/agentHost/agentHostSandboxNotification.js';
import { IAgentHostSandboxRepairService } from '../../../browser/agentSessions/agentHost/agentHostSandboxRepairService.js';
import { TerminalAgentHostSandboxRepairService } from '../../../browser/agentSessions/agentHost/terminalAgentHostSandboxRepairService.js';
import { CustomizationType, McpServerStatus } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { InstallTrustedCAAction, ManageTrustedCAAction, RemoveTrustedCAAction, RotateTrustedCAAction } from '../../../browser/actions/chatDeveloperActions.js';
import { IPickOptions, IQuickInputService, IQuickPickItem, QuickPickInput } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IChatWidget, IChatWidgetService } from '../../../browser/chat.js';
import { ChatInputNotificationActionKind, ChatInputNotificationSeverity, IChatInputNotification, IChatInputNotificationService } from '../../../browser/widget/input/chatInputNotificationService.js';
import { ChatInputNotificationWidget } from '../../../browser/widget/input/chatInputNotificationWidget.js';
import { ChatProvidersConfigKey } from '../../../../../../platform/agentHost/common/agentHostChatProviders.js';

suite('AgentHostSandboxNotification', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.parse('vscode-chat-session://remote-provider/session-a');
	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let resolution: IAgentHostSessionResolution | undefined;
	let dispatched: Parameters<IAgentConnection['dispatch']>[];
	let localHost: IAgentHostService;
	let remoteAuthority: string | undefined;
	let focusedWidget: IChatWidget | undefined;
	let liveWidgets: IChatWidget[];
	let focusedSessionChanged: Emitter<void>;
	let sentimentChanged: Emitter<void>;
	let hiddenAI: boolean;
	let confirmation: Promise<{ confirmed: boolean }> | undefined;
	let confirmations: Parameters<IDialogService['confirm']>[0][];
	let installationErrors: string[];
	let installationInformation: string[];
	let warnings: string[];
	let sandboxCommands: (readonly string[])[];
	let sandboxCommandExitCode: number | undefined;
	let sandboxTerminals: string[];
	/** Each step that brings a terminal to the user, as `<step>:<title>`. */
	let terminalReveals: string[];
	let agentHostTerminalConnections: IAgentConnection[];
	let agentHostTerminalCwds: (string | undefined)[];
	/** Whether each install command was given the agent host's report of when its command finishes. */
	let hostCompletionSignals: boolean[];
	const hostCommandFinished: Event<number | undefined> = Event.None;
	const managedSandboxEnforced = observableValue('managedSandboxEnforced', false);
	const managedSandboxAllowsBypass = observableValue('managedSandboxAllowsBypass', false);

	setup(() => {
		managedSandboxEnforced.set(false, undefined);
		managedSandboxAllowsBypass.set(false, undefined);
		focusedWidget = undefined;
		liveWidgets = [];
		hiddenAI = false;
		confirmation = undefined;
		confirmations = [];
		installationErrors = [];
		installationInformation = [];
		warnings = [];
		focusedSessionChanged = store.add(new Emitter<void>());
		sentimentChanged = store.add(new Emitter<void>());
		configurationService = new TestConfigurationService();
		instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IConfigurationService, configurationService);
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
		instantiationService.stub(IProductService, { applicationName: 'code' });
		instantiationService.stub(IDialogService, {
			confirm: async options => {
				confirmations.push(options);
				return confirmation ?? { confirmed: true };
			},
			error: async (message, detail) => { installationErrors.push(`${message}: ${detail}`); },
			info: async message => { installationInformation.push(message); },
			warn: async (_message, detail) => { warnings.push(detail ?? ''); },
		});
		instantiationService.stub(IProgressService, { withProgress: async (_options, task) => task({ report: () => { } }) });
		instantiationService.stub(IChatWidgetService, {
			get lastFocusedWidget() { return focusedWidget; },
			getWidgetByInputUri: uri => liveWidgets.find(w => w.input.inputUri.toString() === uri.toString()),
			onDidChangeFocusedSession: focusedSessionChanged.event,
			onDidChangeWidgetVisibility: Event.None,
		});
		instantiationService.stub(IChatEntitlementService, {
			get sentiment() { return { hidden: hiddenAI }; },
			onDidChangeSentiment: sentimentChanged.event,
		});
		dispatched = [];
		localHost = new class extends mock<IAgentHostService>() {
			override readonly initializeResult = constObservable(undefined);
			override dispatch(...args: Parameters<IAgentConnection['dispatch']>): void {
				dispatched.push(args);
			}
		};
		remoteAuthority = undefined;
		instantiationService.stub(IAgentHostService, localHost);
		instantiationService.stub(IWorkbenchEnvironmentService, { get remoteAuthority() { return remoteAuthority; } });
		resolution = {
			connectionAuthority: 'custom-host',
			backendSession: URI.parse('custom-host://opaque/session'),
			connection: new class extends mock<IAgentConnection>() {
				override readonly rootState = store.add(new TestSandboxProfilesHost()).rootState;
				override readonly initializeResult = constObservable(undefined);
				override dispatch(...args: Parameters<IAgentConnection['dispatch']>): void {
					dispatched.push(args);
				}
				override getSubscriptionUnmanaged(): undefined {
					return undefined;
				}
			},
		};
		instantiationService.stub(IAgentHostConnectionsService, new class extends mock<IAgentHostConnectionsService>() {
			override readonly connections = [];
			override resolveSessionResource(sessionResource: URI): IAgentHostSessionResolution | undefined {
				return sessionResource.toString() === resource.toString() ? resolution : undefined;
			}
			override resolveSessionResourceIdentity(sessionResource: URI) {
				return sessionResource.toString() === resource.toString()
					? resolution ?? { connectionAuthority: 'custom-host', backendSession: URI.parse('custom-host://opaque/session') }
					: undefined;
			}
		});
		instantiationService.stub(IAgentHostEnablementService, new class extends mock<IAgentHostEnablementService>() {
			override readonly managedSandboxEnforced = managedSandboxEnforced;
			override readonly managedSandboxAllowsBypass = managedSandboxAllowsBypass;
		});
		instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
			override async createTerminal() { return testTerminal('integrated'); }
			override setActiveInstance(instance: ITerminalInstance) { terminalReveals.push(`active:${instance.title}`); }
			override async revealTerminal(instance: ITerminalInstance) { terminalReveals.push(`reveal:${instance.title}`); }
		});
		instantiationService.stub(IAgentHostTerminalService, new class extends mock<IAgentHostTerminalService>() {
			override async createTerminal(connection: IAgentConnection, options?: IAgentHostTerminalCreateOptions) {
				agentHostTerminalConnections.push(connection);
				agentHostTerminalCwds.push(options?.cwd?.toString());
				return testTerminal('agent host');
			}
			override onDidFinishCommand(instance: ITerminalInstance) {
				return instance.title === 'agent host' ? hostCommandFinished : undefined;
			}
		});
		sandboxCommands = [];
		sandboxCommandExitCode = 0;
		sandboxTerminals = [];
		terminalReveals = [];
		agentHostTerminalCwds = [];
		agentHostTerminalConnections = [];
		hostCompletionSignals = [];
		instantiationService.stub(ITerminalSandboxService, new class extends mock<ITerminalSandboxService>() {
			override async runSandboxCommand(argv: readonly string[], sessionResource: URI | undefined, _token: CancellationToken, options: ISandboxDependencyInstallOptions) {
				// A chat prompt for the password would fail on a session whose last response has completed.
				assert.strictEqual(sessionResource, undefined);
				sandboxCommands.push(argv);
				const terminal = await options.createTerminal() as ITerminalInstance;
				sandboxTerminals.push(terminal.title);
				hostCompletionSignals.push(options.onDidFinishCommand?.(terminal) === hostCommandFinished);
				if (lastNotificationService) {
					notificationsDuringInstall.push(...snapshotWarning(lastNotificationService));
				}
				return { exitCode: sandboxCommandExitCode };
			}
		});
	});
	teardown(() => restore());

	function testTerminal(title: string): ITerminalInstance {
		return upcastPartial<ITerminalInstance>({ title, isDisposed: false, focus: () => { terminalReveals.push(`focus:${title}`); } });
	}

	let lastNotificationService: NotificationService | undefined;
	let notificationsDuringInstall: ReturnType<typeof snapshotWarning> = [];
	setup(() => {
		lastNotificationService = undefined;
		notificationsDuringInstall = [];
	});

	function createNotification(resource: URI, subscription: TestSubscription, service: IChatInputNotificationService, repairService?: IAgentHostSandboxRepairService): AgentHostSandboxNotification {
		if (service instanceof NotificationService) {
			lastNotificationService = service;
		}
		instantiationService.stub(IChatInputNotificationService, service);
		// Created here so it uses the terminal services each test stubs before creating the notification.
		instantiationService.stub(IAgentHostSandboxRepairService, repairService ?? instantiationService.createInstance(TerminalAgentHostSandboxRepairService));
		return store.add(instantiationService.createInstance(AgentHostSandboxNotification, resource, subscription));
	}

	class TestSubscription extends Disposable implements IAgentSubscription<SessionState> {
		private readonly _onDidChange = this._register(new Emitter<SessionState>());
		private readonly _onDidError = this._register(new Emitter<Error>());
		readonly onDidChange = this._onDidChange.event;
		readonly onDidError = this._onDidError.event;
		readonly onWillApplyAction = Event.None;
		readonly onDidApplyAction = Event.None;
		value: SessionState | Error | undefined;
		get verifiedValue(): SessionState {
			assert.ok(this.value && !(this.value instanceof Error));
			return this.value;
		}
		setValue(reasons?: readonly string[], managed?: boolean, allowBypass?: boolean, failClosed?: boolean): void {
			this.value = createSessionState({
				resource: 'custom-host://opaque/session',
				provider: 'custom-provider',
				title: 'Session',
				status: SessionStatus.Idle,
				createdAt: '2026-09-25T00:00:00.000Z',
				modifiedAt: '2026-09-25T00:00:00.000Z',
				_meta: withSessionSandboxPolicy({ [agentSandboxDiagnosticsMetaKey]: reasons }, managed === undefined ? undefined : { enabled: managed, allowBypass, failClosed }),
			});
			this._onDidChange.fire(this.value);
		}
		setError(): void {
			this.value = new Error('Disconnected');
			this._onDidError.fire(this.value);
		}
		setCustomizations(customizations: SessionState['customizations']): void {
			this.value = { ...this.verifiedValue, customizations };
			this._onDidChange.fire(this.value);
		}
		setCertificate(certificate: IAgentSandboxCertificateStatus | undefined, chat = 'conversation://opaque/certificate?revision%3D3#entry'): void {
			this.value = {
				...this.verifiedValue,
				defaultChat: this.verifiedValue.defaultChat ?? chat,
				_meta: withAgentSandboxCertificate(this.verifiedValue._meta, chat, certificate),
			};
			this._onDidChange.fire(this.value);
		}
		setLocalNetworkRequired(required: boolean, managed = false): void {
			this.value = {
				...this.verifiedValue,
				_meta: withSessionSandboxPolicy({
					...this.verifiedValue._meta,
					[agentSandboxLocalNetworkRequiredMetaKey]: required,
				}, managed ? { enabled: true, allowLocalNetwork: false } : undefined),
			};
			this._onDidChange.fire(this.value);
		}
		setSandboxConfig(value?: string, confirmedEnabled?: boolean, readOnly = false): void {
			this.value = {
				...this.verifiedValue,
				config: {
					schema: { type: 'object', properties: { [SessionConfigKey.SandboxEnabled]: { title: 'Sandboxing', type: 'string', enum: ['on', 'off'], sessionMutable: true, readOnly } } },
					values: value === undefined ? {} : { [SessionConfigKey.SandboxEnabled]: value },
				},
				_meta: withSessionSandboxState(this.verifiedValue._meta, confirmedEnabled === undefined ? undefined : { enabled: confirmedEnabled }),
			};
			this._onDidChange.fire(this.verifiedValue);
		}
	}

	class NotificationService extends mock<IChatInputNotificationService>() {
		readonly notifications = new Map<string, IChatInputNotification>();
		updates = 0;
		override setNotification(notification: IChatInputNotification): void {
			this.updates++;
			this.notifications.set(notification.id, notification);
		}
		override deleteNotification(id: string): void {
			this.notifications.delete(id);
		}
		override dismissNotification(id: string): void {
			this.notifications.get(id)?.onDismiss?.();
			this.notifications.delete(id);
		}
	}

	test('MCP startup failures and retries do not notify chat', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		const service = new NotificationService();
		createNotification(URI.parse('agent-host-copilotcli:///session-a'), subscription, service);
		const server = { type: CustomizationType.McpServer, id: 'server', uri: 'custom://source', name: 'example' } as const;
		for (const message of ['Package not found', 'Package not found on retry']) {
			subscription.setCustomizations([{ ...server, state: { kind: McpServerStatus.Starting } }]);
			subscription.setCustomizations([{ ...server, state: { kind: McpServerStatus.Error, error: { errorType: 'mcp-server-failed', message } } }]);
			assert.strictEqual(service.notifications.size, 0);
		}
	});

	suite('sandbox certificate', () => {
		const certificate: IAgentSandboxCertificateStatus = {
			scopeId: 'host-runtime', state: 'notInstalled', canInstall: true, requiresRotation: false,
		};
		const id = `agentHost.sandboxCertificate.${resource.toString()}`;
		const inputUri = URI.parse('test-input:/certificate');

		function focus(sessionResource: URI | undefined, uri = inputUri): void {
			if (sessionResource) {
				const widget = upcastPartial<IChatWidget>({
					visible: true,
					input: upcastPartial<IChatWidget['input']>({ inputUri: uri }),
					viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource }),
				});
				const index = liveWidgets.findIndex(w => w.input.inputUri.toString() === uri.toString());
				if (index >= 0) {
					liveWidgets[index] = widget;
				} else {
					liveWidgets.push(widget);
				}
				focusedWidget = widget;
			} else {
				focusedWidget = undefined;
			}
			focusedSessionChanged.fire();
		}

		function closeWidget(uri: URI): void {
			liveWidgets = liveWidgets.filter(w => w.input.inputUri.toString() !== uri.toString());
			if (focusedWidget?.input.inputUri.toString() === uri.toString()) {
				focusedWidget = undefined;
				focusedSessionChanged.fire();
			}
		}

		function enableInstallation(install: (chat: string, scopeId: string) => Promise<void>, supported = true, local = true): void {
			assert.ok(resolution);
			const connection = new class extends mock<IAgentHostService>() {
				override readonly initializeResult = constObservable(upcastPartial<InitializeResult>({ _meta: { 'vscode.sandboxCertificate.install': supported } }));
				override readonly sandboxCertificateInstallationSupported = constObservable(supported);
				override installSandboxCertificate = install;
				override getSubscriptionUnmanaged(): undefined { return undefined; }
			};
			resolution = {
				...resolution,
				connectionAuthority: local ? 'local' : 'custom-host',
				connection,
			};
			if (local) {
				localHost = connection;
				instantiationService.stub(IAgentHostService, localHost);
			}
		}

		function installCommand(service: NotificationService) {
			const action = service.notifications.get(id)?.actions[0];
			assert.ok(action?.kind === ChatInputNotificationActionKind.Command);
			const command = CommandsRegistry.getCommand(action.commandId);
			assert.ok(command);
			return command;
		}

		function hasInstallButton(service: NotificationService): boolean {
			return service.notifications.get(id)?.actions.some(action => action.kind === ChatInputNotificationActionKind.Command && action.label === 'Install') ?? false;
		}

		function runDeveloperCommand(service: NotificationService): Promise<void> {
			instantiationService.stub(IChatInputNotificationService, service);
			return instantiationService.invokeFunction(accessor => new InstallTrustedCAAction().run(accessor));
		}

		async function runChatInstallation(service: NotificationService): Promise<void> {
			await AgentHostSandboxNotification.tryRunCertificateOperation(resource, service, 'install');
		}

		function enableHostInstallation(install: NonNullable<IAgentHostService['manageHostSandboxCertificate']>): void {
			localHost = new class extends mock<IAgentHostService>() {
				override readonly initializeResult = constObservable(undefined);
				override manageHostSandboxCertificate = install;
			};
			instantiationService.stub(IAgentHostService, localHost);
		}

		function enableRemoval(remove: (chat: string, scopeId: string) => Promise<void>, supported = true): void {
			assert.ok(resolution);
			resolution = {
				...resolution,
				connection: new class extends mock<IAgentConnection>() {
					override readonly initializeResult = constObservable(undefined);
					override readonly sandboxCertificateRemovalSupported = constObservable(supported);
					override readonly sandboxCertificateInstallationSupported = constObservable(true);
					override removeSandboxCertificate = remove;
					override installSandboxCertificate = async () => { assert.fail('Removal must not install'); };
					override getSubscriptionUnmanaged(): undefined { return undefined; }
				},
			};
		}

		async function runRemovalCommand(service: NotificationService): Promise<void> {
			await AgentHostSandboxNotification.tryRunCertificateOperation(resource, service, 'remove');
		}

		function enableRotation(rotate: (chat: string, scopeId: string) => Promise<void>, supported = true): void {
			assert.ok(resolution);
			resolution = {
				...resolution,
				connection: new class extends mock<IAgentConnection>() {
					override readonly initializeResult = constObservable(undefined);
					override readonly sandboxCertificateRotationSupported = constObservable(supported);
					override readonly sandboxCertificateInstallationSupported = constObservable(true);
					override rotateSandboxCertificate = rotate;
					override installSandboxCertificate = async () => { assert.fail('Rotation must not invoke installation'); };
					override getSubscriptionUnmanaged(): undefined { return undefined; }
				},
			};
		}

		async function runRotationCommand(service: NotificationService): Promise<void> {
			await AgentHostSandboxNotification.tryRunCertificateOperation(resource, service, 'rotate');
		}

		class CertificateQuickInputService extends mock<IQuickInputService>() {
			labels: (string | undefined)[] = [];
			title: string | undefined;
			selected: string | undefined;
			onPick: (() => void) | undefined;

			override async pick<T extends IQuickPickItem>(items: QuickPickInput<T>[], options?: IPickOptions<T>): Promise<T | undefined> {
				this.labels = items.map(item => item.label);
				this.title = options?.title;
				this.onPick?.();
				return items.find((item): item is T => item.type !== 'separator' && item.label === this.selected);
			}
		}

		const hostOperations = [
			{ operation: 'install', label: 'Install', Action: InstallTrustedCAAction, confirmation: 'Install the sandbox certificate?', success: 'The sandbox certificate is trusted on this computer. Running tools may need to restart.', failure: 'Could not install the sandbox certificate' },
			{ operation: 'rotate', label: 'Rotate', Action: RotateTrustedCAAction, confirmation: 'Rotate the sandbox certificate?', success: 'The sandbox certificate was rotated and trusted on this computer. Running tools may need to restart.', failure: 'Could not rotate the sandbox certificate' },
			{ operation: 'remove', label: 'Remove', Action: RemoveTrustedCAAction, confirmation: 'Remove sandbox certificate trust?', success: 'The sandbox certificate was removed from OS trust on this computer. The stored certificate authority was kept.', failure: 'Could not remove sandbox certificate trust' },
		] as const;

		for (const operation of hostOperations) {
			for (const target of ['no chat', 'unrelated chat', 'local chat with sandboxing off', 'remote chat', 'disconnected remote', 'hidden remote chat'] as const) {
				test(`Manage Trusted CA ${operation.operation} targets this computer with ${target}, without a certificate controller`, async () => {
					const calls: [string, string][] = [];
					enableHostInstallation(async (provider, selected) => { calls.push([provider, selected]); });
					await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, 'off');
					if (target === 'unrelated chat') {
						focus(URI.parse('test-session:/unrelated'));
					} else if (target !== 'no chat') {
						focus(resource);
						if (target === 'local chat with sandboxing off') {
							assert.ok(resolution);
							resolution = { ...resolution, connectionAuthority: 'local', connection: localHost };
						} else if (target === 'disconnected remote') {
							resolution = undefined;
						} else if (target === 'hidden remote chat') {
							assert.ok(focusedWidget);
							focusedWidget = upcastPartial<IChatWidget>({ ...focusedWidget, visible: false });
						}
					}
					const picker = new CertificateQuickInputService();
					picker.selected = operation.label;
					instantiationService.stub(IQuickInputService, picker);
					await instantiationService.invokeFunction(accessor => new ManageTrustedCAAction().run(accessor));
					assert.deepStrictEqual({
						calls,
						confirmation: confirmations.map(value => value.message),
						sandbox: configurationService.getValue(AgentSandboxSettingId.AgentSandboxEnabled),
						information: installationInformation,
						errors: installationErrors,
						dispatched,
					}, {
						calls: [['copilotcli', operation.operation]],
						confirmation: [operation.confirmation],
						sandbox: 'off',
						information: [operation.success],
						errors: [],
						dispatched: [],
					});
				});
			}

			test(`${operation.label} never uses the ambient remote host in a remote window`, async () => {
				enableHostInstallation(async () => { assert.fail('Must not operate on a remote host'); });
				remoteAuthority = 'ssh-remote+host';
				await instantiationService.invokeFunction(accessor => new operation.Action().run(accessor));
				assert.deepStrictEqual({ information: installationInformation, confirmations, errors: installationErrors }, {
					information: ['Local sandbox certificate management is unavailable in this window. Open a local desktop window of VS Code on the computer whose certificate you want to manage.'],
					confirmations: [],
					errors: [],
				});
			});

			test(`${operation.label} respects cancellation without a chat`, async () => {
				enableHostInstallation(async () => { assert.fail('Must not mutate after cancellation'); });
				confirmation = Promise.resolve({ confirmed: false });
				await instantiationService.invokeFunction(accessor => new operation.Action().run(accessor));
				assert.deepStrictEqual({ confirmations: confirmations.length, information: installationInformation, errors: installationErrors }, {
					confirmations: 1, information: [], errors: [],
				});
			});

			test(`${operation.label} reports authorization failures without reporting success`, async () => {
				enableHostInstallation(async () => { throw new Error('OS authorization denied'); });
				await instantiationService.invokeFunction(accessor => new operation.Action().run(accessor));
				assert.deepStrictEqual({ information: installationInformation, errors: installationErrors }, {
					information: [], errors: [`${operation.failure}: OS authorization denied`],
				});
			});
		}

		test('local installation reports an unavailable management method instead of creating a chat', async () => {
			await runDeveloperCommand(new NotificationService());
			assert.deepStrictEqual({ information: installationInformation, confirmations, dispatched }, {
				information: ['Local sandbox certificate management is unavailable in this window. Open a local desktop window of VS Code on the computer whose certificate you want to manage.'],
				confirmations: [],
				dispatched: [],
			});
		});

		test('local installation respects cancellation', async () => {
			enableHostInstallation(async () => { assert.fail('Must not install after cancellation'); });
			confirmation = Promise.resolve({ confirmed: false });
			await runDeveloperCommand(new NotificationService());
			assert.deepStrictEqual({ confirmations: confirmations.length, information: installationInformation, errors: installationErrors }, {
				confirmations: 1, information: [], errors: [],
			});
		});

		test('local installation reports OS authorization failures without reporting success', async () => {
			enableHostInstallation(async () => { throw new Error('OS authorization denied'); });
			await runDeveloperCommand(new NotificationService());
			assert.deepStrictEqual({ information: installationInformation, errors: installationErrors }, {
				information: [], errors: ['Could not install the sandbox certificate: OS authorization denied'],
			});
		});

		for (const timing of ['before', 'during'] as const) {
			test(`local installation respects AI hiding ${timing} confirmation`, async () => {
				enableHostInstallation(async () => { assert.fail('Must not install with AI hidden'); });
				hiddenAI = timing === 'before';
				const pending = new DeferredPromise<{ confirmed: boolean }>();
				confirmation = pending.p;
				const installing = runDeveloperCommand(new NotificationService());
				hiddenAI = true;
				await pending.complete({ confirmed: true });
				await installing;
				assert.deepStrictEqual({
					confirmations: confirmations.length,
					information: installationInformation,
					errors: installationErrors,
				}, {
					confirmations: timing === 'before' ? 0 : 1,
					information: timing === 'before' ? ['Sandbox certificate management is unavailable while AI features are disabled.'] : [],
					errors: timing === 'during' ? ['Could not install the sandbox certificate: Sandbox certificate management is unavailable while AI features are disabled.'] : [],
				});
			});
		}

		test('local installation shares a pending confirmation across command invocations', async () => {
			let calls = 0;
			enableHostInstallation(async () => { calls++; });
			const pending = new DeferredPromise<{ confirmed: boolean }>();
			confirmation = pending.p;
			const service = new NotificationService();
			const first = runDeveloperCommand(service);
			const second = runDeveloperCommand(service);
			await pending.complete({ confirmed: true });
			await Promise.all([first, second]);
			assert.deepStrictEqual({ calls, confirmations: confirmations.length, errors: installationErrors }, {
				calls: 1, confirmations: 1, errors: [],
			});
		});

		test('a different local certificate operation reports the pending operation without changing trust', async () => {
			const calls: string[] = [];
			enableHostInstallation(async (_provider, operation) => { calls.push(operation); });
			const pending = new DeferredPromise<{ confirmed: boolean }>();
			confirmation = pending.p;
			const installing = runDeveloperCommand(new NotificationService());
			await instantiationService.invokeFunction(accessor => new RotateTrustedCAAction().run(accessor));
			await instantiationService.invokeFunction(accessor => new RemoveTrustedCAAction().run(accessor));
			await pending.complete({ confirmed: true });
			await installing;
			assert.deepStrictEqual({ calls, confirmations: confirmations.length, information: installationInformation }, {
				calls: ['install'],
				confirmations: 1,
				information: [
					'A sandbox certificate operation is already in progress on this computer. Wait for it to finish, then try again.',
					'A sandbox certificate operation is already in progress on this computer. Wait for it to finish, then try again.',
					'The sandbox certificate is trusted on this computer. Running tools may need to restart.',
				],
			});
		});

		test('local certificate commands never read the focused chat or agent host connections', async () => {
			instantiationService.stub(IChatWidgetService, {
				get lastFocusedWidget(): IChatWidget | undefined { return assert.fail('Must not read chat focus'); },
			});
			instantiationService.stub(IAgentHostConnectionsService, new class extends mock<IAgentHostConnectionsService>() {
				override resolveSessionResource(): never { assert.fail('Must not resolve a chat host'); }
				override resolveSessionResourceIdentity(): never { assert.fail('Must not resolve a chat host'); }
			});
			const calls: string[] = [];
			enableHostInstallation(async (_provider, operation) => { calls.push(operation); });
			for (const operation of hostOperations) {
				await instantiationService.invokeFunction(accessor => new operation.Action().run(accessor));
			}
			assert.deepStrictEqual(calls, ['install', 'rotate', 'remove']);
		});

		test('Manage Trusted CA is the only CA Command Palette entry and respects agent-host enablement', () => {
			const actions = [new ManageTrustedCAAction(), new InstallTrustedCAAction(), new RotateTrustedCAAction(), new RemoveTrustedCAAction()];
			const context = new Context(0, null);
			context.setValue('chatIsEnabled', false);
			context.setValue('agentHostEnabled', true);
			const enabled = actions[0].desc.precondition?.evaluate(context);
			context.setValue('agentHostEnabled', false);
			assert.deepStrictEqual({
				palette: actions.filter(action => action.desc.f1).map(action => ({ id: action.desc.id, title: action.desc.title, category: action.desc.category })),
				enabled, disabled: actions[0].desc.precondition?.evaluate(context),
			}, {
				palette: [{
					id: 'workbench.action.chat.manageTrustedCA',
					title: { value: 'Manage Trusted CA', original: 'Manage Trusted CA' },
					category: { value: 'Sandbox', original: 'Sandbox' },
				}],
				enabled: true, disabled: false,
			});
		});

		for (const selected of ['Install', 'Rotate', 'Remove', undefined]) {
			test(`Manage Trusted CA routes ${selected ?? 'cancellation'} locally despite a change in chat focus`, async () => {
				store.add(registerAction2(ManageTrustedCAAction));
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				const chat = 'conversation://opaque/a%2Fb?revision%3D3#entry';
				subscription.setCertificate({ ...certificate, state: selected === 'Install' ? 'notInstalled' : 'installed' }, chat);
				const service = new NotificationService();
				const calls: [string, string][] = [];
				enableHostInstallation(async (provider, operation) => { calls.push([provider, operation]); });
				const picker = new CertificateQuickInputService();
				picker.selected = selected;
				picker.onPick = () => focus(URI.parse('test-session:/other'));
				instantiationService.stub(IQuickInputService, picker);
				focus(resource);
				createNotification(resource, subscription, service);
				const command = CommandsRegistry.getCommand('workbench.action.chat.manageTrustedCA');
				assert.ok(command);
				await instantiationService.invokeFunction(command.handler);
				assert.deepStrictEqual({
					title: picker.title, labels: picker.labels, calls,
					confirmations: confirmations.length, errors: installationErrors,
				}, {
					title: 'Manage Trusted CA', labels: ['Install', 'Rotate', 'Remove'],
					calls: selected ? [['copilotcli', selected.toLowerCase()]] : [],
					confirmations: selected ? 1 : 0, errors: [],
				});
			});
		}

		for (const change of ['disconnect', 'dispose'] as const) {
			test(`Manage Trusted CA remains local after remote chat ${change} during the picker`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate({ ...certificate, state: 'installed' });
				const service = new NotificationService();
				enableRotation(async () => { assert.fail('Target no longer available'); });
				const calls: [string, string][] = [];
				enableHostInstallation(async (provider, operation) => { calls.push([provider, operation]); });
				focus(resource);
				const controller = createNotification(resource, subscription, service);
				const picker = new CertificateQuickInputService();
				picker.selected = 'Rotate';
				picker.onPick = () => {
					if (change === 'disconnect') {
						resolution = undefined;
					} else {
						controller.dispose();
					}
				};
				instantiationService.stub(IQuickInputService, picker);
				await instantiationService.invokeFunction(accessor => new ManageTrustedCAAction().run(accessor));
				assert.deepStrictEqual({ calls, information: installationInformation, confirmations: confirmations.map(value => value.message), errors: installationErrors }, {
					calls: [['copilotcli', 'rotate']],
					information: ['The sandbox certificate was rotated and trusted on this computer. Running tools may need to restart.'],
					confirmations: ['Rotate the sandbox certificate?'], errors: [],
				});
			});
		}

		test('chat certificate rotation confirms replacement and shows progress without an idle missing notice', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			const calls: [string, string][] = [];
			let progress: IChatInputNotification['message'] | undefined;
			enableRotation(async (chat, scopeId) => {
				calls.push([chat.toString(), scopeId]);
				const notice = service.notifications.get(id);
				progress = notice?.progress ? notice.message : undefined;
				subscription.setCertificate({ ...certificate, state: 'installed' });
			});
			focus(resource);
			createNotification(resource, subscription, service);
			const idleNotices = service.notifications.size;
			await runRotationCommand(service);
			const detail = confirmations[0]?.detail;
			assert.ok(typeof detail === 'string');
			assert.deepStrictEqual({
				calls, progress, idleNotices, remaining: service.notifications.size,
				host: confirmations[0]?.message.includes('custom-host'),
				replacement: detail.includes('Replaces the shared sandbox CA and private key and trusts the new CA.'),
				restart: detail.includes('tools may need to restart'),
				information: installationInformation, errors: installationErrors,
			}, {
				calls: [['conversation://opaque/certificate?revision%3D3#entry', 'host-runtime']],
				progress: 'Rotating sandbox certificate', idleNotices: 0, remaining: 0,
				host: true, replacement: true, restart: true,
				information: ['The sandbox certificate was rotated and trusted. Running sandboxed tools may need to restart.'], errors: [],
			});
		});

		test('Rotate Trusted CA is named and gated consistently with other CA commands', () => {
			const context = new Context(0, null);
			context.setValue('chatIsEnabled', false);
			context.setValue('agentHostEnabled', true);
			const { title, category, precondition, f1 } = new RotateTrustedCAAction().desc;
			const enabled = precondition?.evaluate(context);
			context.setValue('agentHostEnabled', false);
			assert.deepStrictEqual({ title, category, f1, enabled, disabled: precondition?.evaluate(context) }, {
				title: { value: 'Rotate Trusted CA', original: 'Rotate Trusted CA' },
				category: { value: 'Sandbox', original: 'Sandbox' }, f1: false, enabled: true, disabled: false,
			});
		});

		for (const outcome of ['cancel', 'stale scope', 'disposed'] as const) {
			test(`rotation rejects ${outcome} during confirmation and shares its busy guard`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate({ ...certificate, state: 'installed' });
				const service = new NotificationService();
				enableRotation(async () => { assert.fail('Must not mutate'); });
				const pending = new DeferredPromise<{ confirmed: boolean }>();
				confirmation = pending.p;
				focus(resource);
				const controller = createNotification(resource, subscription, service);
				const rotating = runRotationCommand(service);
				await runRotationCommand(service);
				await runChatInstallation(service);
				await runRemovalCommand(service);
				if (outcome === 'stale scope') {
					subscription.setCertificate({ ...certificate, state: 'installed', scopeId: 'replacement' });
				} else if (outcome === 'disposed') {
					controller.dispose();
				}
				pending.complete({ confirmed: outcome !== 'cancel' });
				await rotating;
				assert.deepStrictEqual({
					confirmations: confirmations.length, information: installationInformation,
					errors: installationErrors.length, stale: installationErrors[0]?.includes('target changed'),
				}, {
					confirmations: 1, information: [], errors: outcome === 'stale scope' ? 1 : 0,
					stale: outcome === 'stale scope' ? true : undefined,
				});
			});
		}

		for (const unavailable of ['unsupported host', 'hidden AI', 'sandbox disabled', 'not installed'] as const) {
			test(`rotation cannot bypass ${unavailable}`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate({ ...certificate, state: unavailable === 'not installed' ? 'notInstalled' : 'installed' });
				const service = new NotificationService();
				enableRotation(async () => { assert.fail('Must not rotate'); }, unavailable !== 'unsupported host');
				hiddenAI = unavailable === 'hidden AI';
				if (unavailable === 'sandbox disabled') {
					subscription.setSandboxConfig('off', false);
				}
				focus(resource);
				createNotification(resource, subscription, service);
				await runRotationCommand(service);
				assert.deepStrictEqual({ confirmations: confirmations.length, rejected: installationErrors[0]?.includes('rotation is no longer available') }, {
					confirmations: 0, rejected: true,
				});
			});
		}

		test('rotation failures are explicit and can be retried', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			let calls = 0;
			enableRotation(async () => { calls++; throw new Error('OS authorization denied'); });
			focus(resource);
			createNotification(resource, subscription, service);
			await runRotationCommand(service);
			await runRotationCommand(service);
			assert.deepStrictEqual({ calls, information: installationInformation, errors: installationErrors, notices: service.notifications.size }, {
				calls: 2, information: [], notices: 0,
				errors: Array(2).fill('Could not rotate the sandbox certificate: OS authorization denied'),
			});
		});

		test('Remove Trusted CA is registered, confirms the host and retained CA, and shows progress and completion', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			const calls: [string, string][] = [];
			let progress: IChatInputNotification['message'] | undefined;
			enableRemoval(async (chat, scopeId) => {
				calls.push([chat.toString(), scopeId]);
				progress = service.notifications.get(id)?.progress ? service.notifications.get(id)?.message : undefined;
				subscription.setCertificate(certificate);
			});
			focus(resource);
			createNotification(resource, subscription, service);
			await runRemovalCommand(service);
			const detail = confirmations[0]?.detail;
			assert.ok(typeof detail === 'string');
			assert.deepStrictEqual({
				calls, progress, host: confirmations[0]?.message.includes('custom-host'),
				retention: detail.includes('keeps its certificate and private key'),
				impact: detail.includes('Tools relying on OS trust may stop working.'),
				information: installationInformation, errors: installationErrors, installOffered: hasInstallButton(service),
			}, {
				calls: [['conversation://opaque/certificate?revision%3D3#entry', 'host-runtime']],
				progress: 'Removing sandbox certificate trust', host: true, retention: true, impact: true,
				information: ['The sandbox certificate was removed from OS trust. The stored certificate authority was kept.'],
				errors: [], installOffered: false,
			});
		});

		test('Remove Trusted CA is named and gated consistently with Install Trusted CA', () => {
			const context = new Context(0, null);
			context.setValue('chatIsEnabled', false);
			context.setValue('agentHostEnabled', true);
			const { title, category, precondition, f1 } = new RemoveTrustedCAAction().desc;
			const enabled = precondition?.evaluate(context);
			context.setValue('agentHostEnabled', false);
			assert.deepStrictEqual({ title, category, f1, enabled, disabled: precondition?.evaluate(context) }, {
				title: { value: 'Remove Trusted CA', original: 'Remove Trusted CA' },
				category: { value: 'Sandbox', original: 'Sandbox' },
				f1: false, enabled: true, disabled: false,
			});
		});

		test('cancelling removal does not mutate the CA', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			enableRemoval(async () => { assert.fail('Cancelled'); });
			confirmation = Promise.resolve({ confirmed: false });
			focus(resource);
			createNotification(resource, subscription, service);
			await runRemovalCommand(service);
			assert.deepStrictEqual({ confirmations: confirmations.length, information: installationInformation, errors: installationErrors, notices: service.notifications.size }, {
				confirmations: 1, information: [], errors: [], notices: 0,
			});
		});

		test('removal and installation share a busy guard throughout OS authorization', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<void>();
			let calls = 0;
			enableRemoval(async () => {
				calls++;
				started.complete();
				await pending.p;
				subscription.setCertificate(certificate);
			});
			focus(resource);
			createNotification(resource, subscription, service);
			const removing = runRemovalCommand(service);
			await started.p;
			await runChatInstallation(service);
			await runRemovalCommand(service);
			pending.complete();
			await removing;
			assert.deepStrictEqual({ calls, confirmations: confirmations.length, information: installationInformation.length, errors: installationErrors }, {
				calls: 1, confirmations: 1, information: 1, errors: [],
			});
		});

		for (const unavailable of ['unsupported host', 'hidden AI', 'missing status'] as const) {
			test(`removal does not bypass ${unavailable} or fall back to installation`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate(unavailable === 'missing status' ? undefined : { ...certificate, state: 'installed' });
				const service = new NotificationService();
				enableRemoval(async () => { assert.fail('Unavailable'); }, unavailable !== 'unsupported host');
				hiddenAI = unavailable === 'hidden AI';
				focus(resource);
				createNotification(resource, subscription, service);
				await runRemovalCommand(service);
				assert.deepStrictEqual({ confirmations: confirmations.length, rejected: installationErrors[0]?.includes('removal is no longer available') }, {
					confirmations: 0, rejected: true,
				});
			});
		}

		test('removal revalidates the runtime after confirmation', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			enableRemoval(async () => { assert.fail('Stale target'); });
			const pending = new DeferredPromise<{ confirmed: boolean }>();
			confirmation = pending.p;
			focus(resource);
			createNotification(resource, subscription, service);
			const removing = runRemovalCommand(service);
			subscription.setCertificate({ ...certificate, state: 'installed', scopeId: 'replacement' });
			pending.complete({ confirmed: true });
			await removing;
			assert.deepStrictEqual({ confirmations: confirmations.length, rejected: installationErrors[0]?.includes('target changed'), information: installationInformation }, {
				confirmations: 1, rejected: true, information: [],
			});
		});

		test('removal failures are explicit and can be retried', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			let calls = 0;
			enableRemoval(async () => { calls++; throw new Error('OS authorization denied'); });
			focus(resource);
			createNotification(resource, subscription, service);
			await runRemovalCommand(service);
			await runRemovalCommand(service);
			assert.deepStrictEqual({ calls, information: installationInformation, errors: installationErrors, notices: service.notifications.size }, {
				calls: 2, information: [],
				errors: Array(2).fill('Could not remove sandbox certificate trust: OS authorization denied'), notices: 0,
			});
		});

		(isWeb ? test.skip : test)('Install confirms the target host, displays progress and responds to the trusted status', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			const calls: [string, string][] = [];
			let progress: boolean | undefined;
			let buttonWhileInstalling: boolean | undefined;
			enableInstallation(async (chat, scopeId) => {
				calls.push([chat.toString(), scopeId]);
				progress = !!service.notifications.get(id)?.progress;
				buttonWhileInstalling = hasInstallButton(service);
				subscription.setCertificate({ ...certificate, state: 'installed' });
			});
			focus(resource);
			createNotification(resource, subscription, service);
			await instantiationService.invokeFunction(installCommand(service).handler);
			assert.deepStrictEqual({
				calls, progress, buttonWhileInstalling, targetNamed: confirmations[0]?.message.includes('This Computer'),
				trustExplained: typeof confirmations[0]?.detail === 'string' && confirmations[0].detail.includes('OS trust store'),
				remaining: service.notifications.size, installationErrors,
			}, {
				calls: [['conversation://opaque/certificate?revision%3D3#entry', 'host-runtime']], progress: true, buttonWhileInstalling: false,
				targetNamed: true, trustExplained: true, remaining: 0, installationErrors: [],
			});
		});

		(isWeb ? test.skip : test)('cancelling the confirmation never sends an installation request', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			let calls = 0;
			enableInstallation(async () => { calls++; });
			confirmation = Promise.resolve({ confirmed: false });
			focus(resource);
			createNotification(resource, subscription, service);
			await instantiationService.invokeFunction(installCommand(service).handler);
			assert.deepStrictEqual({ calls, errors: installationErrors, hasInstallButton: hasInstallButton(service) }, { calls: 0, errors: [], hasInstallButton: true });
		});

		(isWeb ? test.skip : test)('duplicate clicks share confirmation and a changed runtime is rejected afterward', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			let calls = 0;
			enableInstallation(async () => { calls++; });
			const pending = new DeferredPromise<{ confirmed: boolean }>();
			confirmation = pending.p;
			focus(resource);
			createNotification(resource, subscription, service);
			const command = installCommand(service);
			const installing = instantiationService.invokeFunction(command.handler);
			await instantiationService.invokeFunction(command.handler);
			subscription.setCertificate({ ...certificate, scopeId: 'replacement-runtime' });
			await pending.complete({ confirmed: true });
			await installing;
			assert.deepStrictEqual({ calls, confirmations: confirmations.length, rejected: installationErrors[0]?.includes('target changed') }, { calls: 0, confirmations: 1, rejected: true });
		});

		(isWeb ? test.skip : test)('installation failures are visible and the action is available to retry', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			enableInstallation(async () => { throw new Error('OS authorization denied'); });
			focus(resource);
			createNotification(resource, subscription, service);
			await instantiationService.invokeFunction(installCommand(service).handler);
			assert.deepStrictEqual({
				errors: installationErrors, hasInstallButton: hasInstallButton(service), progress: service.notifications.get(id)?.progress,
			}, {
				errors: ['Could not install the sandbox certificate: OS authorization denied'], hasInstallButton: true, progress: undefined,
			});
		});

		test('a host without the capability keeps the informational notice but has no Install action', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			enableInstallation(async () => { assert.fail('must not install'); }, false);
			focus(resource);
			createNotification(resource, subscription, service);
			assert.deepStrictEqual({ hasInstallButton: hasInstallButton(service), actions: service.notifications.get(id)?.actions }, { hasInstallButton: false, actions: [] });
		});

		test('transcript guidance wraps below the reply with the action aligned to the description', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			enableRefresh(async () => { });
			focus(resource);
			createNotification(resource, subscription, service);
			const widget = renderWarning(service, [], inputUri, 'transcript');
			const row = document.createElement('div');
			row.className = 'interactive-item-container';
			row.append(widget.domNode);
			document.body.append(row);
			try {
				for (const width of [680, 300, 680]) {
					row.style.width = `${width}px`;
					const text = row.querySelector('.chat-input-notification-description')!.getBoundingClientRect();
					const action = row.querySelector('.monaco-button')!.getBoundingClientRect();
					assert.ok(text.height > 0 && action.top >= text.bottom && action.left === text.left && action.right <= row.getBoundingClientRect().right);
				}
			} finally {
				row.remove();
			}
		});

		const remoteGuidance = 'Install the sandbox certificate authority (CA) on the remote agent host so developer tools can connect securely through a proxy that adds credentials to outgoing requests without exposing them to agent tools. On the host, run code agent sandbox ca create, then code agent sandbox ca trust. Learn more.';

		function enableRefresh(refresh: (chat: string, scopeId: string) => Promise<void>) {
			assert.ok(resolution);
			const supported = observableValue('refreshSupported', true);
			resolution = {
				...resolution,
				connection: new class extends mock<IAgentConnection>() {
					override readonly sandboxCertificateRefreshSupported = supported;
					override refreshSandboxCertificate = refresh;
					override getSubscriptionUnmanaged(): undefined { return undefined; }
				},
			};
			return supported;
		}

		for (const result of ['installed', 'notInstalled', 'error'] as const) {
			test(`remote certificate refresh shows progress and handles ${result} without changing trust`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				const chat = 'conversation://tenant/a%2Fb?revision%3D2#entry';
				subscription.setCertificate(certificate, chat);
				const service = new NotificationService();
				const pending = new DeferredPromise<void>();
				const calls: [string, string][] = [];
				enableRefresh(async (chat, scopeId) => {
					calls.push([chat, scopeId]);
					await pending.p;
					subscription.setCertificate({ ...certificate, state: result, canInstall: result !== 'error' }, chat);
					if (result === 'error') {
						throw new Error('Check failed');
					}
				});
				focus(resource);
				createNotification(resource, subscription, service);
				const action = service.notifications.get(id)?.actions[0];
				assert.ok(action?.kind === ChatInputNotificationActionKind.Command);
				const command = CommandsRegistry.getCommand(action.commandId);
				assert.ok(command);
				const refreshing = instantiationService.invokeFunction(command.handler);
				const progress = service.notifications.get(id);
				await instantiationService.invokeFunction(command.handler);
				await pending.complete();
				await refreshing;
				const remaining = service.notifications.get(id);
				assert.deepStrictEqual({
					label: action.label, calls,
					progress: { message: progress?.message, shown: !!progress?.progress, actions: progress?.actions },
					remaining: remaining && { message: remaining.message, actions: remaining.actions.map(action => action.label), progress: remaining.progress },
					confirmations, errors: installationErrors, dispatched,
				}, {
					label: 'Refresh', calls: [[chat, 'host-runtime']],
					progress: { message: 'Checking sandbox certificate status', shown: true, actions: [] },
					remaining: result === 'installed' ? undefined : {
						message: result === 'error' ? 'Sandbox certificate status is unavailable' : 'Sandbox trusted CA is not installed (optional)',
						actions: ['Refresh'], progress: undefined,
					},
					confirmations: [], errors: result === 'error' ? ['Could not refresh sandbox certificate status: Check failed'] : [], dispatched: [],
				});
			});
		}

		test('remote certificate refresh retries errors and tracks changes to the host capability', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'error', canInstall: false });
			const service = new NotificationService();
			let calls = 0;
			const supported = enableRefresh(async () => {
				calls++;
				subscription.setCertificate(certificate);
			});
			focus(resource);
			createNotification(resource, subscription, service);
			const command = installCommand(service);
			await instantiationService.invokeFunction(command.handler);
			supported.set(false, undefined);
			const withoutSupport = service.notifications.get(id)?.actions;
			supported.set(true, undefined);
			assert.deepStrictEqual({ calls, withoutSupport, actions: service.notifications.get(id)?.actions.map(action => action.label), errors: installationErrors }, {
				calls: 1, withoutSupport: [], actions: ['Refresh'], errors: [],
			});
		});

		for (const change of ['disconnect', 'hidden AI', 'disabled sandbox', 'unsupported host', 'disposed'] as const) {
			test(`a stale remote certificate Refresh action does not run after ${change}`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate(certificate);
				const service = new NotificationService();
				let calls = 0;
				const supported = enableRefresh(async () => { calls++; });
				focus(resource);
				const controller = createNotification(resource, subscription, service);
				const command = installCommand(service);
				switch (change) {
					case 'disconnect': resolution = undefined; subscription.setError(); break;
					case 'hidden AI': hiddenAI = true; sentimentChanged.fire(); break;
					case 'disabled sandbox': subscription.setSandboxConfig('off', false); break;
					case 'unsupported host': supported.set(false, undefined); break;
					case 'disposed': controller.dispose(); break;
				}
				await instantiationService.invokeFunction(command.handler);
				assert.deepStrictEqual({ calls, errors: installationErrors.length, confirmations }, {
					calls: 0, errors: change === 'disposed' ? 0 : 1, confirmations: [],
				});
			});
		}

		for (const key of ['Enter', ' '] as const) {
			test(`renders an accessible remote certificate Refresh button activated by ${key === ' ' ? 'Space' : key}`, async () => {
				instantiationService.stub(IProductService, { applicationName: 'code-insiders' });
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate(certificate);
				const service = new NotificationService();
				let calls = 0;
				enableRefresh(async () => { calls++; });
				focus(resource);
				createNotification(resource, subscription, service);
				const commands: Parameters<ICommandService['executeCommand']>[] = [];
				const composer = renderWarning(service, commands, inputUri);
				assert.strictEqual(composer.domNode.querySelector('.chat-input-notification-actions'), null);
				const widget = renderWarning(service, commands, inputUri, 'transcript');
				const button = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-actions .monaco-button');
				assert.ok(button);
				const description = widget.domNode.querySelector('.chat-input-notification-description');
				assert.ok(description);
				assert.deepStrictEqual([...description.querySelectorAll('code')].map(code => code.textContent), ['code-insiders agent sandbox ca create', 'code-insiders agent sandbox ca trust']);
				const keyboard = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
				Object.defineProperty(keyboard, 'keyCode', { get: () => key === 'Enter' ? 13 : 32 });
				button.dispatchEvent(keyboard);
				assert.strictEqual(commands.length, 1);
				const command = CommandsRegistry.getCommand(commands[0][0]);
				assert.ok(command);
				await instantiationService.invokeFunction(command.handler);
				assert.deepStrictEqual({
					label: button.textContent, role: button.getAttribute('role'), tabIndex: button.tabIndex,
					ariaLabel: button.ariaLabel, calls, confirmations,
				}, { label: 'Refresh', role: 'button', tabIndex: 0, ariaLabel: 'Sandbox trusted CA is not installed (optional) Refresh', calls: 1, confirmations: [] });
			});
		}

		(isWeb ? test : test.skip)('web windows provide manual guidance and reject chat installation even through the default host service', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			enableInstallation(async () => { assert.fail('Must not install from a web window'); });
			focus(resource);
			createNotification(resource, subscription, service);
			await runChatInstallation(service);
			const notice = service.notifications.get(id);
			assert.ok(notice && isMarkdownString(notice.description));
			const rendered = store.add(renderMarkdown(notice.description));
			assert.deepStrictEqual({
				description: rendered.element.textContent,
				actions: notice.actions,
				confirmations,
				rejected: installationErrors[0]?.includes('remote agent host'),
			}, { description: remoteGuidance, actions: [], confirmations: [], rejected: true });
		});

		for (const target of ['remote connection', 'remote window'] as const) {
			for (const supported of [true, false]) {
				test(`${target} shows manual certificate guidance without an Install action when capability is ${supported}`, () => {
					const subscription = store.add(new TestSubscription());
					subscription.setValue();
					subscription.setCertificate({ ...certificate, detail: '[Install](command:evil)' });
					const service = new NotificationService();
					enableInstallation(async () => { assert.fail('Must not install remotely'); }, supported, target === 'remote window');
					remoteAuthority = target === 'remote window' ? 'ssh-remote+host' : undefined;
					focus(resource);
					createNotification(resource, subscription, service);
					const notice = service.notifications.get(id);
					assert.ok(notice && isMarkdownString(notice.description));
					const openedLinks: string[] = [];
					const rendered = store.add(renderMarkdown(notice.description, { actionHandler: url => openedLinks.push(url) }));
					rendered.element.querySelector('a')?.click();
					assert.deepStrictEqual({
						message: notice.message,
						description: rendered.element.textContent,
						actions: notice.actions,
						dismissible: notice.dismissible,
						openedLinks,
						dispatched,
					}, {
						message: 'Sandbox trusted CA is not installed (optional)',
						description: remoteGuidance,
						actions: [],
						dismissible: true,
						openedLinks: ['https://aka.ms/vscode-sandboxing-certtrust'],
						dispatched: [],
					});
				});
			}
		}

		test('refreshes certificate guidance when locality changes without a scope or capability change', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			enableInstallation(async () => { assert.fail('Must not install'); }, false);
			focus(resource);
			createNotification(resource, subscription, service);
			const localDescription = service.notifications.get(id)?.description;
			remoteAuthority = 'ssh-remote+host';
			subscription.setCertificate(certificate);
			const remoteDescription = service.notifications.get(id)?.description;
			assert.ok(isMarkdownString(remoteDescription));
			const rendered = store.add(renderMarkdown(remoteDescription));
			remoteAuthority = undefined;
			subscription.setCertificate(certificate);
			assert.deepStrictEqual({
				updates: service.updates,
				remote: rendered.element.textContent,
				local: service.notifications.get(id)?.description,
				actions: service.notifications.get(id)?.actions,
			}, { updates: 3, remote: remoteGuidance, local: localDescription, actions: [] });
		});

		for (const timing of ['before confirmation', 'during confirmation'] as const) {
			(isWeb ? test.skip : test)(`a stale Install action cannot target a remote connection ${timing}`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate(certificate);
				const service = new NotificationService();
				enableInstallation(async () => { assert.fail('Must not install after the target changes'); });
				focus(resource);
				createNotification(resource, subscription, service);
				const command = installCommand(service);
				const pending = new DeferredPromise<{ confirmed: boolean }>();
				confirmation = pending.p;
				const installing = timing === 'during confirmation' ? instantiationService.invokeFunction(command.handler) : undefined;
				enableInstallation(async () => { assert.fail('Must not install remotely'); }, true, false);
				focus(resource);
				await pending.complete({ confirmed: true });
				if (timing === 'during confirmation') {
					await installing;
				} else {
					await instantiationService.invokeFunction(command.handler);
				}
				assert.deepStrictEqual({
					confirmations: confirmations.length,
					errors: installationErrors,
					actions: service.notifications.get(id)?.actions,
				}, {
					confirmations: timing === 'during confirmation' ? 1 : 0,
					errors: ['Could not install the sandbox certificate: Install the sandbox certificate on the remote agent host. Open a local desktop window of VS Code on that computer and run Sandbox: Manage Trusted CA from the Command Palette.'],
					actions: [],
				});
			});
		}

		for (const outcome of ['installed', 'cancelled', 'failed'] as const) {
			(isWeb ? test.skip : test)(`renders an accessible Install button and handles ${outcome} installation`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate({ ...certificate, detail: '[untrusted](command:evil)' });
				instantiationService.stub(ILogService, new NullLogService());
				const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatInputNotificationService)?.[1];
				assert.ok(descriptor);
				const service = store.add(instantiationService.createInstance<IChatInputNotificationService & IDisposable>(descriptor));
				let calls = 0;
				enableInstallation(async () => {
					calls++;
					if (outcome === 'failed') {
						throw new Error('OS authorization denied');
					}
					subscription.setCertificate({ ...certificate, state: 'installed' });
				});
				confirmation = Promise.resolve({ confirmed: outcome !== 'cancelled' });
				focus(resource);
				createNotification(resource, subscription, service);
				const notification = service.getActiveNotification();
				assert.ok(notification && isMarkdownString(notification.description));
				let installing: Promise<void> | undefined;
				const widgetInstantiationService = store.add(workbenchInstantiationService(undefined, store));
				widgetInstantiationService.stub(IChatInputNotificationService, service);
				widgetInstantiationService.stub(ICommandService, {
					executeCommand: async commandId => {
						const command = CommandsRegistry.getCommand(commandId);
						assert.ok(command);
						installing = Promise.resolve(instantiationService.invokeFunction(command.handler));
						await installing;
						return undefined;
					},
				});
				const widget = store.add(widgetInstantiationService.createInstance(ChatInputNotificationWidget, {
					inputUri,
					hostVisible: constObservable(true),
					modelTargetChatSessionType: constObservable('agent-host-copilot'),
					sessionResource: constObservable(resource),
					placement: 'transcript',
				}));
				const descriptionElement = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-description');
				assert.ok(descriptionElement);
				const button = widget.domNode.querySelector<HTMLElement>('.chat-input-notification-actions .monaco-button');
				assert.ok(button);
				const renderedButton = { label: button.textContent, role: button.getAttribute('role'), tabIndex: button.tabIndex, ariaLabel: button.ariaLabel };
				const actions = widget.domNode.querySelectorAll('.chat-input-notification-actions .monaco-button').length;
				if (outcome === 'installed') {
					const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
					// StandardKeyboardEvent reads keyCode; define it explicitly rather than relying on the legacy constructor option.
					Object.defineProperty(enterEvent, 'keyCode', { get: () => 13 });
					button.dispatchEvent(enterEvent);
				} else {
					button.click();
				}
				assert.ok(installing);
				const pending = service.getActiveNotification()?.id;
				await installing;
				await Promise.resolve();
				assert.deepStrictEqual({
					renderedButton, calls, confirmations: confirmations.length,
					description: descriptionElement.textContent,
					descriptionLinks: Array.from(descriptionElement.querySelectorAll('a'), link => link.textContent),
					descriptionEnding: descriptionElement.textContent?.trimEnd().endsWith('Learn more.'),
					untrustedContent: descriptionElement.textContent?.includes('untrusted'),
					keepOpen: notification.actions[0].keepOpen,
					actions, pending,
					remaining: service.getActiveNotification()?.id,
					errors: installationErrors,
				}, {
					renderedButton: { label: 'Install', role: 'button', tabIndex: 0, ariaLabel: 'Sandbox trusted CA is not installed (optional) Install' },
					calls: outcome === 'cancelled' ? 0 : 1, confirmations: 1,
					description: 'Install the sandbox certificate authority (CA) so developer tools can connect securely through a proxy that adds credentials to outgoing requests without exposing them to agent tools. You can install it later from the Command Palette with Sandbox: Manage Trusted CA. Learn more.',
					descriptionLinks: ['Learn more'], descriptionEnding: true, untrustedContent: false,
					keepOpen: true,
					actions: 1, pending: id,
					remaining: outcome === 'installed' ? undefined : id,
					errors: outcome === 'failed' ? ['Could not install the sandbox certificate: OS authorization denied'] : [],
				});
			});
		}

		test('Developer command installs locally even when a remote chat notification has been dismissed', async () => {
			store.add(registerAction2(InstallTrustedCAAction));
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			const calls: [string, string][] = [];
			enableHostInstallation(async (provider, operation) => { calls.push([provider, operation]); });
			let progress: boolean | undefined;
			enableInstallation(async (chat, scopeId) => {
				calls.push([chat.toString(), scopeId]);
				progress = !!service.notifications.get(id)?.progress;
				subscription.setCertificate({ ...certificate, state: 'installed' });
			}, true, false);
			focus(resource);
			createNotification(resource, subscription, service);
			service.dismissNotification(id);
			instantiationService.stub(IChatInputNotificationService, service);
			const command = CommandsRegistry.getCommand('workbench.action.chat.installTrustedCA');
			assert.ok(command);
			await instantiationService.invokeFunction(command.handler);
			assert.deepStrictEqual({ calls, progress, confirmations: confirmations.length, remaining: service.notifications.size }, {
				calls: [['copilotcli', 'install']], progress: undefined, confirmations: 1, remaining: 0,
			});
			assert.deepStrictEqual(installationInformation, ['The sandbox certificate is trusted on this computer. Running tools may need to restart.']);
		});

		test('chat installation reports an already trusted CA without confirming or mutating', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const service = new NotificationService();
			enableInstallation(async () => { assert.fail('Already installed'); });
			focus(resource);
			createNotification(resource, subscription, service);
			await runChatInstallation(service);
			assert.deepStrictEqual({ confirmations, installationInformation, installationErrors }, {
				confirmations: [], installationInformation: ['The sandbox certificate is already trusted for this chat.'], installationErrors: [],
			});
		});

		test('Developer command is available for agent-host-only chat and hidden when agent-host AI is disabled', () => {
			const context = new Context(0, null);
			context.setValue('chatIsEnabled', false);
			context.setValue('agentHostEnabled', true);
			const action = new InstallTrustedCAAction();
			const enabled = action.desc.precondition?.evaluate(context);
			context.setValue('agentHostEnabled', false);
			assert.deepStrictEqual({ enabled, disabled: action.desc.precondition?.evaluate(context) }, { enabled: true, disabled: false });
		});

		test('uses Sandbox: Install Trusted CA as the Command Palette title', () => {
			const { category, title } = new InstallTrustedCAAction().desc;
			assert.deepStrictEqual({ category, title }, {
				category: { value: 'Sandbox', original: 'Sandbox' },
				title: { value: 'Install Trusted CA', original: 'Install Trusted CA' },
			});
		});

		(isWeb ? test.skip : test)('offers Install for an incompatible CA and explains replacement and tool restarts', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, requiresRotation: true });
			const service = new NotificationService();
			let calls = 0;
			enableInstallation(async () => { calls++; });
			focus(resource);
			createNotification(resource, subscription, service);
			await instantiationService.invokeFunction(installCommand(service).handler);
			const detail = confirmations[0]?.detail;
			assert.deepStrictEqual({
				calls,
				replacement: typeof detail === 'string' && detail.includes('replacing it if needed'),
				restart: typeof detail === 'string' && detail.includes('Running tools may need to restart'),
			}, { calls: 1, replacement: true, restart: true });
		});

		for (const fails of [false, true]) {
			(isWeb ? test.skip : test)(`Install shows progress for an installed incompatible CA until ${fails ? 'failure' : 'completion'}, but stays hidden while idle`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate({ ...certificate, state: 'installed', requiresRotation: true });
				const service = new NotificationService();
				const started = new DeferredPromise<void>();
				const authorization = new DeferredPromise<void>();
				enableInstallation(async () => {
					await started.complete();
					await authorization.p;
					if (fails) {
						throw new Error('OS authorization denied');
					}
					subscription.setCertificate({ ...certificate, state: 'installed' });
				});
				focus(resource);
				createNotification(resource, subscription, service);
				const idleNotices = service.notifications.size;

				const installing = runChatInstallation(service);
				await started.p;
				const notice = service.notifications.get(id);
				const pending = {
					message: notice?.message,
					progress: !!notice?.progress,
					installButton: hasInstallButton(service),
					inputUri: notice?.inputUri,
				};
				await authorization.complete();
				await installing;

				assert.deepStrictEqual({ idleNotices, pending, remaining: service.notifications.size, errors: installationErrors }, {
					idleNotices: 0,
					pending: { message: 'Installing sandbox certificate', progress: true, installButton: false, inputUri },
					remaining: 0,
					errors: fails ? ['Could not install the sandbox certificate: OS authorization denied'] : [],
				});
			});
		}

		(isWeb ? test.skip : test)('uses connection-level installation support when the local AHP handshake omits it', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			let calls = 0;
			assert.ok(resolution);
			localHost = new class extends mock<IAgentHostService>() {
				override readonly initializeResult = constObservable(upcastPartial<InitializeResult>({}));
				override readonly sandboxCertificateInstallationSupported = constObservable(true);
				override installSandboxCertificate = async () => { calls++; };
				override getSubscriptionUnmanaged(): undefined { return undefined; }
			};
			instantiationService.stub(IAgentHostService, localHost);
			resolution = {
				...resolution,
				connectionAuthority: 'local',
				connection: localHost,
			};
			focus(resource);
			createNotification(resource, subscription, service);
			await instantiationService.invokeFunction(installCommand(service).handler);
			assert.strictEqual(calls, 1);
		});

		(isWeb ? test.skip : test)('chat installation shares the pending confirmation with the Install button', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			let calls = 0;
			enableInstallation(async () => { calls++; });
			const pending = new DeferredPromise<{ confirmed: boolean }>();
			confirmation = pending.p;
			focus(resource);
			createNotification(resource, subscription, service);
			const installing = instantiationService.invokeFunction(installCommand(service).handler);
			await runChatInstallation(service);
			await pending.complete({ confirmed: true });
			await installing;
			assert.deepStrictEqual({ calls, confirmations: confirmations.length }, { calls: 1, confirmations: 1 });
		});

		for (const Action of [RotateTrustedCAAction, RemoveTrustedCAAction]) {
			for (const target of ['no focused chat', 'non-agent-host chat', 'missing connection', 'missing controller', 'disposed controller'] as const) {
				test(`${new Action().desc.id} reports unavailable local management with ${target}`, async () => {
					const service = new NotificationService();
					if (target === 'non-agent-host chat') {
						focus(URI.parse('test-session:/unrelated'));
					} else if (target === 'missing controller') {
						focus(resource);
					} else if (target === 'missing connection' || target === 'disposed controller') {
						const subscription = store.add(new TestSubscription());
						subscription.setValue();
						subscription.setCertificate({ ...certificate, state: 'installed' });
						focus(resource);
						const controller = createNotification(resource, subscription, service);
						if (target === 'disposed controller') {
							controller.dispose();
						} else {
							resolution = undefined;
						}
					}
					instantiationService.stub(IChatInputNotificationService, service);
					await instantiationService.invokeFunction(accessor => new Action().run(accessor));
					assert.deepStrictEqual({ information: installationInformation, errors: installationErrors, confirmations, dispatched }, {
						information: ['Local sandbox certificate management is unavailable in this window. Open a local desktop window of VS Code on the computer whose certificate you want to manage.'], errors: [], confirmations: [], dispatched: [],
					});
				});
			}
		}

		for (const unavailable of ['unsupported host', 'hidden AI', 'sandbox disabled'] as const) {
			test(`chat installation cannot bypass ${unavailable}`, async () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate(certificate);
				const service = new NotificationService();
				enableInstallation(async () => { assert.fail('Must not install'); }, unavailable !== 'unsupported host');
				hiddenAI = unavailable === 'hidden AI';
				if (unavailable === 'sandbox disabled') {
					subscription.setSandboxConfig('off', false);
				}
				focus(resource);
				createNotification(resource, subscription, service);
				await runChatInstallation(service);
				assert.deepStrictEqual({ confirmations: confirmations.length, rejected: installationErrors[0]?.includes('no longer available') }, { confirmations: 0, rejected: true });
			});
		}

		(isWeb ? test.skip : test)('closing the chat during confirmation prevents installation', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			let calls = 0;
			enableInstallation(async () => { calls++; });
			const pending = new DeferredPromise<{ confirmed: boolean }>();
			confirmation = pending.p;
			focus(resource);
			const notification = createNotification(resource, subscription, service);
			const installing = instantiationService.invokeFunction(installCommand(service).handler);
			notification.dispose();
			await pending.complete({ confirmed: true });
			await installing;
			assert.deepStrictEqual({ calls, remaining: service.notifications.size, errors: installationErrors }, { calls: 0, remaining: 0, errors: [] });
		});

		test('explains the certificate purpose and links to trust guidance when the asynchronous status arrives', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			const service = new NotificationService();
			enableInstallation(async () => { assert.fail('Must not install'); }, false);
			focus(resource);
			createNotification(resource, subscription, service);
			const before = service.notifications.size;
			subscription.setCertificate({ ...certificate, detail: '[Install](command:evil)' });
			const notice = service.notifications.get(id);
			assert.ok(notice);
			const { onDismiss, onDidShow, mute, description, ...body } = notice;
			assert.deepStrictEqual([typeof onDidShow, mute?.tooltip], ['function', 'Don\'t Show Again']);
			assert.ok(isMarkdownString(description));
			const openedLinks: string[] = [];
			const rendered = store.add(renderMarkdown(description, { actionHandler: url => openedLinks.push(url) }));
			const links = [...rendered.element.querySelectorAll('a')];
			links[0]?.click();
			assert.deepStrictEqual({ before, body: { ...body, description: rendered.element.textContent }, links: links.map(link => link.textContent), openedLinks, dismissible: typeof onDismiss, dispatched }, {
				before: 0,
				body: {
					id, inputUri, placement: 'transcript',
					severity: ChatInputNotificationSeverity.Info,
					message: 'Sandbox trusted CA is not installed (optional)',
					description: isWeb ? remoteGuidance : 'Install the sandbox certificate authority (CA) so developer tools can connect securely through a proxy that adds credentials to outgoing requests without exposing them to agent tools. You can install it later from the Command Palette with Sandbox: Manage Trusted CA. Learn more.',
					actions: [], dismissible: true, autoDismissOnMessage: false, sessionResources: [resource],
				},
				links: ['Learn more'],
				openedLinks: ['https://aka.ms/vscode-sandboxing-certtrust'],
				dismissible: 'function',
				dispatched: [],
			});
		});

		for (const status of ['installed', 'notRequired', 'unsupported', 'error'] as const) {
			test(`hides ${status} status without interpreting it as missing`, () => {
				const subscription = store.add(new TestSubscription());
				subscription.setValue();
				subscription.setCertificate({ ...certificate, state: status });
				const service = new NotificationService();
				focus(resource);
				createNotification(resource, subscription, service);
				assert.strictEqual(service.notifications.size, 0);
			});
		}

		test('removes the notice for unavailable installation, sandboxing off, hidden AI and disconnects', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			const service = new NotificationService();
			focus(resource);
			createNotification(resource, subscription, service);
			const sizes: number[] = [];
			const sample = () => sizes.push(service.notifications.size);
			subscription.setCertificate(certificate);
			sample();
			subscription.setCertificate({ ...certificate, canInstall: false });
			sample();
			subscription.setCertificate(certificate);
			hiddenAI = true;
			sentimentChanged.fire();
			sample();
			hiddenAI = false;
			sentimentChanged.fire();
			sample();
			subscription.setSandboxConfig('off', false);
			sample();
			subscription.setSandboxConfig('on', true);
			sample();
			subscription.setError();
			sample();
			assert.deepStrictEqual(sizes, [1, 0, 0, 1, 0, 1, 0]);
		});

		test('does not republish identical status and clears it when installed or removed', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			focus(resource);
			createNotification(resource, subscription, service);
			subscription.setCertificate({ ...certificate });
			const updates = service.updates;
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const installed = service.notifications.size;
			subscription.setCertificate(certificate);
			subscription.setCertificate(undefined);
			assert.deepStrictEqual({ updates, installed, removed: service.notifications.size }, { updates: 1, installed: 0, removed: 0 });
		});

		test('reads only the selected opaque chat and not a peer certificate', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(undefined);
			subscription.setCertificate(certificate, 'conversation://opaque/unrelated-peer');
			const service = new NotificationService();
			focus(resource);
			createNotification(resource, subscription, service);
			const before = service.notifications.size;
			subscription.setCertificate(certificate);
			assert.deepStrictEqual([before, service.notifications.size], [0, 1]);
		});

		test('keeps dependency warnings higher priority and their dismissals independent', () => {
			enableInstallation(async () => { assert.fail('Rendering must not install'); });
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Install bubblewrap.']);
			subscription.setCertificate(certificate);
			instantiationService.stub(ILogService, new NullLogService());
			const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatInputNotificationService)?.[1];
			assert.ok(descriptor);
			const service = store.add(instantiationService.createInstance<IChatInputNotificationService & IDisposable>(descriptor));
			focus(resource);
			createNotification(resource, subscription, service);
			const widgetInstantiationService = store.add(workbenchInstantiationService(undefined, store));
			widgetInstantiationService.stub(IChatInputNotificationService, service);
			const widget = store.add(widgetInstantiationService.createInstance(ChatInputNotificationWidget, {
				inputUri,
				hostVisible: constObservable(true),
				modelTargetChatSessionType: constObservable('agent-host-copilot'),
				sessionResource: constObservable(resource),
			}));
			const warningRendered = widget.domNode.textContent?.includes('Sandboxing might not work as expected');
			const warning = service.getActiveNotification();
			assert.ok(warning);
			service.dismissNotification(warning.id);
			const info = service.getActiveNotification();
			assert.ok(info);
			assert.strictEqual(widget.domNode.textContent?.includes('Sandbox trusted CA is not installed (optional)'), false);
			const transcriptWidget = store.add(widgetInstantiationService.createInstance(ChatInputNotificationWidget, {
				placement: 'transcript', inputUri, sessionResource: constObservable(resource),
			}));
			const certificateRendered = transcriptWidget.domNode.textContent?.includes('Sandbox trusted CA is not installed (optional)');
			const installButton = transcriptWidget.domNode.querySelector<HTMLElement>('.chat-input-notification-actions .monaco-button');
			const renderedButton = { label: installButton?.textContent, tabIndex: installButton?.tabIndex };
			service.dismissNotification(info.id);
			subscription.setCertificate(certificate);
			assert.deepStrictEqual({
				warning: warning.severity, info: info.severity, id: info.id, remaining: service.getActiveNotification(), warningRendered, certificateRendered, renderedButton, dispatched,
			}, {
				warning: ChatInputNotificationSeverity.Warning, info: ChatInputNotificationSeverity.Info, id, remaining: undefined, warningRendered: true, certificateRendered: true, renderedButton: { label: isWeb ? undefined : 'Install', tabIndex: isWeb ? undefined : 0 }, dispatched: [],
			});
		});

		test('shows the selected peer chat using its advertised URI', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate({ ...certificate, state: 'installed' });
			const peer = 'conversation://other-host/peer?version%3D2#entry';
			const peerResource = resource.with({ fragment: peer });
			subscription.value = {
				...subscription.verifiedValue,
				chats: [{ resource: peer, title: 'Peer', status: SessionStatus.Idle, modifiedAt: '2026-10-15T00:00:00.000Z' }],
			};
			subscription.setCertificate(certificate, peer);
			const service = new NotificationService();
			instantiationService.stub(IAgentHostConnectionsService, { resolveSessionResource: () => resolution });
			focus(peerResource);
			createNotification(peerResource, subscription, service);
			assert.deepStrictEqual([...service.notifications.values()].map(n => n.sessionResources), [[peerResource]]);
		});

		test('clearing or dismissing the certificate leaves a dependency warning intact', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Install bubblewrap.']);
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			focus(resource);
			createNotification(resource, subscription, service);
			subscription.setCertificate(undefined);
			const afterClear = [...service.notifications.keys()];
			subscription.setCertificate(certificate);
			service.dismissNotification(id);
			assert.deepStrictEqual([afterClear, [...service.notifications.keys()]], Array(2).fill([`agentHost.sandboxUnsupported.${resource.toString()}`]));
		});

		function missingCertificate() {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			focus(resource);
			return subscription;
		}

		async function muteCertificate(service: NotificationService) {
			const mute = service.notifications.get(id)?.mute;
			assert.ok(mute);
			const command = CommandsRegistry.getCommand(mute.commandId);
			assert.ok(command);
			await instantiationService.invokeFunction(command.handler, ...mute.commandArgs ?? []);
		}

		test('only the first rendered transcript owns the reminder for this host in the window', () => {
			const subscription = missingCertificate();
			const service = new NotificationService();
			const other = resource.with({ path: '/session-b' });
			instantiationService.stub(IAgentHostConnectionsService, { resolveSessionResource: () => resolution });
			createNotification(other, subscription, service);
			focus(other);
			focus(resource);
			createNotification(resource, subscription, service);
			renderWarning(service, [], inputUri, 'transcript');
			focus(other);
			subscription.setCertificate({ ...certificate, scopeId: 'restarted' });
			const repeated = service.notifications.size;
			focus(resource);
			const original = service.notifications.has(id);
			focus(other);
			const nextWindow = new NotificationService();
			createNotification(other, subscription, nextWindow);
			assert.ok(resolution);
			resolution = { ...resolution, connectionAuthority: 'another-host' };
			subscription.setCertificate(certificate);
			assert.deepStrictEqual({ repeated, original, nextWindow: nextWindow.notifications.size, otherHost: service.notifications.size }, {
				repeated: 0, original: true, nextWindow: 1, otherHost: 1,
			});
		});

		test('reopening the owning transcript retains the reminder after its previous widget closes', () => {
			const subscription = missingCertificate();
			const service = new NotificationService();
			const other = resource.with({ path: '/session-b' });
			const duplicateInput = URI.parse('test-input:/certificate-duplicate');
			const reopenedInput = URI.parse('test-input:/certificate-reopened');
			const thirdInput = URI.parse('test-input:/certificate-third');
			instantiationService.stub(IAgentHostConnectionsService, { resolveSessionResource: () => resolution });
			createNotification(resource, subscription, service);
			createNotification(other, subscription, service);
			renderWarning(service, [], inputUri, 'transcript');

			// A second live view of the same chat does not steal the reminder while the original widget is open.
			focus(resource, duplicateInput);
			const duplicateLiveView = service.notifications.size;

			// Closing the original widget lets a replacement widget for the same chat retain the reminder.
			closeWidget(inputUri);
			closeWidget(duplicateInput);
			focus(resource, reopenedInput);
			const reopened = service.notifications.size;
			renderWarning(service, [], reopenedInput, 'transcript');

			// Once the reopened widget renders, another live view of the same chat and other chats stay suppressed.
			focus(resource, thirdInput);
			const secondLiveView = service.notifications.size;
			focus(other, URI.parse('test-input:/other-session'));
			const otherChat = service.notifications.size;

			assert.deepStrictEqual({ duplicateLiveView, reopened, secondLiveView, otherChat }, {
				duplicateLiveView: 0, reopened: 1, secondLiveView: 0, otherChat: 0,
			});
		});

		test('muting a WebSocket host with a query token stays machine-local and out of Settings Sync', async () => {
			assert.ok(resolution);
			resolution = { ...resolution, connectionAuthority: agentHostAuthority('wss://example.invalid/agent?token=secret-token') };
			const storage = store.add(new InMemoryStorageService());
			instantiationService.stub(IStorageService, storage);
			const subscription = missingCertificate();
			const first = new NotificationService();
			createNotification(resource, subscription, first);
			await muteCertificate(first);
			subscription.setCertificate({ ...certificate, scopeId: 'restarted' });
			const reloaded = new NotificationService();
			createNotification(resource, subscription, reloaded);
			assert.deepStrictEqual({
				muted: first.notifications.size,
				reloaded: reloaded.notifications.size,
				syncedKeys: storage.keys(StorageScope.PROFILE, StorageTarget.USER),
				machineKeys: storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE).length,
			}, {
				muted: 0,
				reloaded: 0,
				syncedKeys: [],
				machineKeys: 1,
			});
		});

		for (const host of ['local', 'editor remote', 'remote'] as const) {
			test(`muting a ${host} host updates open windows and survives a new runtime only in this profile`, async () => {
				assert.ok(resolution);
				resolution = { ...resolution, connectionAuthority: host === 'remote' ? 'custom-host' : 'local' };
				remoteAuthority = host === 'editor remote' ? 'ssh-remote+one' : undefined;
				const storage = store.add(new InMemoryStorageService());
				instantiationService.stub(IStorageService, storage);
				const subscription = missingCertificate();
				const open = () => {
					const service = new NotificationService();
					createNotification(resource, subscription, service);
					return service;
				};
				const first = open();
				const second = open();
				await muteCertificate(first);
				const windows = [first.notifications.size, second.notifications.size];
				subscription.setCertificate({ ...certificate, scopeId: 'restarted' });
				const reloaded = open().notifications.size;
				const original = resolution;
				resolution = { ...resolution, connectionAuthority: 'local' };
				remoteAuthority = 'ssh-remote+two';
				const otherHost = open().notifications.size;
				resolution = original;
				remoteAuthority = host === 'editor remote' ? 'ssh-remote+one' : undefined;
				instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
				assert.deepStrictEqual({
					windows,
					reloaded,
					otherHost,
					otherProfile: open().notifications.size,
					stored: storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE).length,
					synced: storage.keys(StorageScope.PROFILE, StorageTarget.USER).length,
				}, {
					windows: [0, 0], reloaded: 0, otherHost: 1, otherProfile: 1, stored: 1, synced: 0,
				});
			});
		}

		for (const operation of ['install', 'rotate', 'remove'] as const) {
			(isWeb ? test.skip : test)(`a muted host still shows ${operation} progress`, async () => {
				const subscription = missingCertificate();
				const service = new NotificationService();
				let progress: IChatInputNotification | undefined;
				const run = async () => { progress = service.notifications.get(id); };
				const enable = operation === 'install' ? enableInstallation : operation === 'rotate' ? enableRotation : enableRemoval;
				enable(run);
				createNotification(resource, subscription, service);
				await muteCertificate(service);
				if (operation !== 'install') {
					subscription.setCertificate({ ...certificate, state: 'installed' });
				}
				await AgentHostSandboxNotification.tryRunCertificateOperation(resource, service, operation);
				assert.deepStrictEqual([progress?.progress, progress?.mute, service.notifications.size, installationErrors], [{}, undefined, 0, []]);
			});
		}

		for (const key of ['Enter', ' '] as const) {
			test(`activates Don't Show Again in the transcript with ${key === ' ' ? 'Space' : key}`, async () => {
				const service = new NotificationService();
				createNotification(resource, missingCertificate(), service);
				const commands: Parameters<ICommandService['executeCommand']>[] = [];
				const widget = renderWarning(service, commands, inputUri, 'transcript');
				const button = widget.domNode.querySelector<HTMLElement>(`[aria-label="Don't Show Again"]`);
				assert.ok(button);
				document.body.appendChild(widget.domNode);
				try {
					button.focus();
					assert.strictEqual(document.activeElement === button, true);
					button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', keyCode: 9, bubbles: true }));
					for (const type of ['keydown', 'keyup']) {
						const event = new KeyboardEvent(type, { key, bubbles: true, cancelable: true });
						Object.defineProperty(event, 'keyCode', { get: () => key === 'Enter' ? 13 : 32 });
						button.dispatchEvent(event);
					}
					await timeout(0);
					const mute = service.notifications.get(id)?.mute;
					assert.deepStrictEqual(commands, [[mute?.commandId, 'custom-host']]);
				} finally {
					widget.domNode.remove();
				}
			});
		}

		test('a muted host still shows certificate errors and refresh progress without mute controls', async () => {
			const subscription = missingCertificate();
			const service = new NotificationService();
			const pending = new DeferredPromise<void>();
			enableRefresh(() => pending.p);
			createNotification(resource, subscription, service);
			await muteCertificate(service);
			subscription.setCertificate({ ...certificate, state: 'error', canInstall: false });
			const error = service.notifications.get(id);
			const refreshing = instantiationService.invokeFunction(installCommand(service).handler);
			const progress = service.notifications.get(id);
			subscription.setCertificate(certificate);
			await pending.complete();
			await refreshing;
			assert.deepStrictEqual([error?.message, error?.mute, progress?.progress, progress?.mute, service.notifications.size], [
				'Sandbox certificate status is unavailable', undefined, {}, undefined, 0,
			]);
		});

		test('shows only in the focused input and preserves host-scoped dismissal across sessions', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const other = resource.with({ path: '/session-b' });
			const otherInput = URI.parse('test-input:/other');
			const service = new NotificationService();
			instantiationService.stub(IAgentHostConnectionsService, { resolveSessionResource: () => resolution });
			createNotification(resource, subscription, service);
			createNotification(other, subscription, service);
			focus(resource);
			const first = [...service.notifications.values()].map(n => n.inputUri);
			focus(other, otherInput);
			const second = [...service.notifications.values()].map(n => n.inputUri);
			service.dismissNotification(`agentHost.sandboxCertificate.${other.toString()}`);
			focus(resource);
			const dismissed = service.notifications.size;
			subscription.setCertificate({ ...certificate, scopeId: 'replacement-runtime' });
			const newRuntime = service.notifications.size;
			focus(undefined);
			assert.deepStrictEqual({ first, second, dismissed, newRuntime, unfocused: service.notifications.size }, {
				first: [inputUri], second: [otherInput], dismissed: 0, newRuntime: 1, unfocused: 0,
			});
		});

		test('disposal removes the notice and reopening retains dismissal until a new window', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue();
			subscription.setCertificate(certificate);
			const service = new NotificationService();
			focus(resource);
			const notification = createNotification(resource, subscription, service);
			service.dismissNotification(id);
			notification.dispose();
			createNotification(resource, subscription, service);
			const reopened = service.notifications.size;
			const newWindow = new NotificationService();
			const other = createNotification(resource, subscription, newWindow);
			const shown = newWindow.notifications.size;
			other.dispose();
			subscription.setCertificate(certificate);
			assert.deepStrictEqual([reopened, shown, newWindow.notifications.size], [0, 1, 0]);
		});
	});

	test('enables the user setting after confirmation when the host uses Default', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		subscription.setLocalNetworkRequired(true);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const notification = [...service.notifications.values()][0];
		const message = notification.message;
		assert.ok(isMarkdownString(message));
		const invoked: { command: string; args: (string | null)[] }[] = [];
		const rendered = store.add(renderMarkdown(message, {
			actionHandler: url => {
				const uri = URI.parse(url);
				invoked.push({ command: uri.path, args: JSON.parse(decodeURIComponent(uri.query)) });
			},
		}));
		const links = [...rendered.element.querySelectorAll('a')];
		links[0].click();
		const [{ command, args }] = invoked;
		assert.ok(command.startsWith('_chat.enableLocalNetwork.'));
		const write = stub(configurationService, 'updateValue').resolves();
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(command)!.handler, ...args);

		assert.deepStrictEqual({
			severity: notification.severity,
			description: notification.description,
			text: rendered.element.textContent?.replace(/\u00a0/g, ' '),
			links: links.map(link => link.textContent),
			trust: message.isTrusted,
			writes: write.args,
			dismissible: notification.dismissible,
			autoDismissOnMessage: notification.autoDismissOnMessage,
			sessionResources: notification.sessionResources,
			dispatched,
		}, {
			severity: ChatInputNotificationSeverity.Info,
			description: undefined,
			text: 'Sandboxing requires local network access on this agent host. Enable Local Network Access',
			links: ['Enable Local Network Access'],
			trust: { enabledCommands: [command] },
			writes: [[AgentSandboxSettingId.AgentSandboxAllowLocalNetwork, true, ConfigurationTarget.USER]],
			dismissible: true,
			autoDismissOnMessage: false,
			sessionResources: [resource],
			dispatched: [[ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [AgentHostSandboxConfigKey.Sandbox]: { [AgentHostSandboxKey.AllowLocalNetwork]: true } } }]],
		});
	});

	test('offers local network Settings for a host without profile support only after its root state loads', () => {
		const host = store.add(new TestSandboxProfilesHost(false));
		assert.ok(resolution);
		resolution = { ...resolution, connection: host };
		const root = host.rootState.value;
		let loaded = false;
		stub(host.rootState, 'value').get(() => loaded ? root : undefined);
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		subscription.setLocalNetworkRequired(true);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const getLinks = () => {
			const message = [...service.notifications.values()][0].message;
			assert.ok(isMarkdownString(message));
			const clicked: string[] = [];
			const rendered = store.add(renderMarkdown(message, { actionHandler: url => clicked.push(url) }));
			rendered.element.querySelectorAll('a').forEach(link => link.click());
			return clicked.map(url => {
				const uri = URI.parse(url);
				return [uri.path, JSON.parse(decodeURIComponent(uri.query))];
			});
		};
		assert.deepStrictEqual(getLinks(), []);
		loaded = true;
		subscription.setLocalNetworkRequired(true);
		assert.deepStrictEqual(getLinks(), [['workbench.action.openSettings', [`@id:${AgentSandboxSettingId.AgentSandboxAllowLocalNetwork}`]]]);
	});

	async function verifyLocalNetworkProfileGrant(saved: boolean) {
		const host = store.add(new TestSandboxProfilesHost());
		assert.ok(resolution);
		resolution = { ...resolution, connection: host };
		await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxProfilesEnabled, true);
		const key = AgentSandboxSettingId.AgentSandboxAllowLocalNetwork;
		const profile = { id: 'strict', name: 'Strict', settings: { [AgentSandboxSettingId.AgentSandboxAllowNetwork]: false } };
		assignHostSandboxProfile(host, profile);
		const storage = store.add(new InMemoryStorageService());
		instantiationService.stub(IStorageService, storage);
		// This machine's copy has a change the host's copy doesn't have yet.
		const local = { ...profile, settings: { ...profile.settings, [AgentSandboxSettingId.AgentSandboxAllowDevToolAccess]: true } };
		if (saved) {
			writeSandboxProfiles(storage, [local]);
		}
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		subscription.setLocalNetworkRequired(true);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const message = [...service.notifications.values()][0].message;
		assert.ok(isMarkdownString(message) && typeof message.isTrusted === 'object');
		const command = CommandsRegistry.getCommand(message.isTrusted.enabledCommands[0])!;
		const write = stub(configurationService, 'updateValue').resolves();
		const run = async () => instantiationService.invokeFunction(command.handler, profile.id);
		confirmation = Promise.resolve({ confirmed: false });
		await run();
		assert.strictEqual(readHostSandboxProfile(host)?.sandbox.allowLocalNetwork, undefined);
		confirmation = Promise.resolve({ confirmed: true });
		await run();
		const hostProfile = readHostSandboxProfile(host);
		// A saved profile is sent whole, so the host also catches up with this machine's other change.
		assert.deepStrictEqual({ host: hostProfile?.sandbox, hasUpdatedAt: typeof hostProfile?.updatedAt === 'number', library: readSandboxProfiles(storage), writes: write.args }, {
			host: saved ? { allowNetwork: false, allowDevToolAccess: true, allowLocalNetwork: true } : { allowNetwork: false, allowLocalNetwork: true },
			hasUpdatedAt: true,
			library: saved ? [{ ...local, settings: { ...local.settings, [key]: true }, updatedAt: hostProfile?.updatedAt }] : [],
			writes: [],
		});
		const pending = new DeferredPromise<{ confirmed: boolean }>();
		confirmation = pending.p;
		assignHostSandboxProfile(host, profile);
		const stale = run();
		assignHostSandboxProfile(host, undefined);
		await pending.complete({ confirmed: true });
		await assert.rejects(stale, /configuration changed/);
		assert.strictEqual(write.called, false);
	}

	test('enables local network in a saved assigned profile without changing user settings', () => verifyLocalNetworkProfileGrant(true));
	test('enables local network in a host-only profile without importing it or changing user settings', () => verifyLocalNetworkProfileGrant(false));

	test('clears local network guidance when the host resolves it or disconnects', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const snapshots = [service.notifications.size];
		subscription.setLocalNetworkRequired(true);
		snapshots.push(service.notifications.size);
		subscription.setLocalNetworkRequired(false);
		snapshots.push(service.notifications.size);
		subscription.setLocalNetworkRequired(true);
		snapshots.push(service.notifications.size);
		subscription.setError();
		snapshots.push(service.notifications.size);

		assert.deepStrictEqual(snapshots, [0, 1, 0, 1, 0]);
	});

	test('does not republish unchanged local network guidance and retains dismissal on recreation', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		subscription.setLocalNetworkRequired(true);
		const service = new NotificationService();
		const notification = createNotification(resource, subscription, service);
		subscription.setLocalNetworkRequired(true);
		service.dismissNotification([...service.notifications.keys()][0]);
		notification.dispose();
		createNotification(resource, subscription, service);

		assert.deepStrictEqual({ updates: service.updates, notifications: service.notifications.size }, { updates: 1, notifications: 0 });
	});

	test('explains managed local network denial without offering to disable sandboxing', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		subscription.setLocalNetworkRequired(true);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		subscription.setLocalNetworkRequired(true, true);
		const notification = [...service.notifications.values()][0];
		assert.ok(isMarkdownString(notification.message));
		const rendered = store.add(renderMarkdown(notification.message));

		assert.deepStrictEqual({
			severity: notification.severity,
			text: rendered.element.textContent?.replace(/\u00a0/g, ' '),
			links: [...rendered.element.querySelectorAll('a')].map(link => link.textContent),
		}, {
			severity: ChatInputNotificationSeverity.Info,
			text: 'Your organization blocks local network access on this agent host. Contact your administrator.',
			links: [],
		});
	});

	test('dependency warnings take precedence over local network guidance', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		subscription.setLocalNetworkRequired(true);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const notification = [...service.notifications.values()][0];
		assert.deepStrictEqual({
			severity: notification.severity,
			description: notification.description,
			actions: notification.actions.map(action => action.label),
		}, {
			severity: ChatInputNotificationSeverity.Warning,
			description: 'Missing dependencies.',
			actions: ['Troubleshooting Guide', 'Disable Sandboxing'],
		});
	});

	function renderWarning(service: NotificationService, commands: Parameters<ICommandService['executeCommand']>[] = [], inputUri?: URI, placement?: 'transcript'): ChatInputNotificationWidget {
		const widgetInstantiationService = store.add(workbenchInstantiationService(undefined, store));
		widgetInstantiationService.stub(IChatInputNotificationService, {
			onDidChange: Event.None,
			getActiveNotification: filter => [...service.notifications.values()].find(notification => !filter || filter(notification)),
			announceRendered: () => { },
			dismissNotification: id => service.dismissNotification(id),
		});
		widgetInstantiationService.stub(ICommandService, {
			executeCommand: async (...args) => {
				commands.push(args);
				return undefined;
			},
		});
		return store.add(widgetInstantiationService.createInstance(ChatInputNotificationWidget, {
			placement, inputUri,
			hostVisible: constObservable(true),
			modelTargetChatSessionType: constObservable('agent-host-copilot'),
			sessionResource: constObservable(resource),
		}));
	}

	for (const [name, reason] of [
		['bare URL', 'Bubblewrap cannot start sandboxed commands. See https://docs.github.com/en/copilot/concepts/about-cloud-and-local-sandboxes'],
		['host markup', '[not a command](command:evil) <b>literal</b>\nSecond line &nbsp; stays literal.'],
		['oversized reason', `${'Missing sandbox dependencies. '.repeat(4_000)}See https://example.com/help`],
	]) {
		test(`keeps diagnostic text and guidance actions independent for ${name}`, async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([reason, 'Second capability must not be shown.']);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			const commands: Parameters<ICommandService['executeCommand']>[] = [];
			const widget = renderWarning(service, commands);
			const description = widget.domNode.querySelector('.chat-input-notification-description');
			const buttons = [...widget.domNode.querySelectorAll<HTMLElement>('.chat-input-notification-actions .monaco-button')];
			for (const button of buttons) {
				button.click();
			}
			await Promise.resolve();
			await Promise.resolve();
			assert.deepStrictEqual({
				text: description?.textContent,
				markup: description?.querySelectorAll('a, b').length,
				buttons: buttons.map(button => ({ label: button.textContent, role: button.getAttribute('role'), tabIndex: button.tabIndex, filled: button.classList.contains('filled') })),
				commands,
				remaining: service.notifications.size,
			}, {
				text: reason,
				markup: 0,
				buttons: [
					{ label: 'Troubleshooting Guide', role: 'button', tabIndex: 0, filled: true },
					{ label: 'Disable Sandboxing', role: 'button', tabIndex: 0, filled: true },
				],
				commands: [
					['vscode.open', 'https://aka.ms/vscode-sandboxing-troubleshoot'],
					[getDisableCommand(service)],
				],
				remaining: 1,
			});
		});
	}

	test('shows only the first diagnostic in a dismissible session-scoped warning', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Install bubblewrap.', '[not a command](command:evil)']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);

		assert.deepStrictEqual([...service.notifications.values()].map(({ onDismiss, description, actions, ...notification }) => ({
			...notification,
			description,
			actions: actions.map(action => action.label),
			hasDismissHandler: typeof onDismiss === 'function',
		})), [{
			id: `agentHost.sandboxUnsupported.${resource.toString()}`,
			severity: ChatInputNotificationSeverity.Warning,
			message: 'Sandboxing might not work as expected',
			description: 'Install bubblewrap.',
			actions: ['Troubleshooting Guide', 'Disable Sandboxing'],
			dismissible: true,
			hasDismissHandler: true,
			autoDismissOnMessage: false,
			sessionResources: [resource],
		}]);
	});

	function snapshotWarning(service: NotificationService) {
		return [...service.notifications.values()].map(notification => ({
			message: notification.message,
			description: typeof notification.description === 'string' || notification.description === undefined ? notification.description : notification.description.value,
			actions: notification.actions.map(action => action.label),
		}));
	}

	const unavailableReason = 'The sandbox failed to start because its required Linux namespaces are unavailable.';
	const mayNotWork = {
		message: 'Sandboxing might not work as expected',
		description: unavailableReason,
		actions: ['Troubleshooting Guide', 'Disable Sandboxing'],
	};
	const requiredUnavailable = {
		message: 'Sandboxing is required by your organization but isn\'t available on this machine',
		description: `Terminal commands can't run until this machine meets the sandbox requirements or your admin changes the policy. ${unavailableReason}`,
		actions: ['Troubleshooting Guide'],
	};

	for (const scenario of [
		{ name: 'is not managed', managed: undefined, allowBypass: undefined, failClosed: undefined, expected: mayNotWork },
		{ name: 'is managed with bypass allowed', managed: true, allowBypass: true, failClosed: undefined, expected: mayNotWork },
		{ name: 'has an undetermined fail-closed policy', managed: true, allowBypass: false, failClosed: true, expected: mayNotWork },
		{ name: 'is required by the organization without bypass', managed: true, allowBypass: false, failClosed: undefined, expected: requiredUnavailable },
	]) {
		test(`explains unavailable sandboxing when it ${scenario.name}`, () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason], scenario.managed, scenario.allowBypass, scenario.failClosed);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			assert.deepStrictEqual(snapshotWarning(service), [scenario.expected]);
		});
	}

	test('updates the required-by-organization explanation when the policy changes', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue([unavailableReason]);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const snapshots = [snapshotWarning(service)];
		subscription.setValue([unavailableReason], true);
		snapshots.push(snapshotWarning(service));
		subscription.setValue([unavailableReason], true, true);
		snapshots.push(snapshotWarning(service));
		assert.deepStrictEqual(snapshots, [[mayNotWork], [requiredUnavailable], [mayNotWork]]);
	});

	test('uses local renderer policy to explain required sandboxing on the local desktop host', () => {
		assert.ok(resolution);
		resolution = { ...resolution, connection: localHost };
		const subscription = store.add(new TestSubscription());
		subscription.setValue([unavailableReason]);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const snapshots = [snapshotWarning(service)];
		managedSandboxEnforced.set(true, undefined);
		snapshots.push(snapshotWarning(service));
		managedSandboxAllowsBypass.set(true, undefined);
		snapshots.push(snapshotWarning(service));
		assert.deepStrictEqual(snapshots, [[mayNotWork], [isWeb ? mayNotWork : requiredUnavailable], [mayNotWork]]);
	});

	test('does not treat the legacy setting policy as an organization requirement', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue([unavailableReason]);
		const service = new NotificationService();
		stub(configurationService, 'inspect').returns({
			policyValue: AgentSandboxEnabledValue.On,
		});
		createNotification(resource, subscription, service);
		assert.deepStrictEqual(snapshotWarning(service), [{ ...mayNotWork, actions: ['Troubleshooting Guide'] }]);
	});

	test('updates and removes the notice as host diagnostics change', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue();
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const snapshots = [service.notifications.size];
		subscription.setValue(['Install bubblewrap.']);
		snapshots.push(service.notifications.size);
		subscription.setValue();
		snapshots.push(service.notifications.size);
		assert.deepStrictEqual(snapshots, [0, 1, 0]);
	});

	test('deduplicated reasons do not republish the warning', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Install iptables.', 'Install iptables.', 'Install bubblewrap.']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		subscription.setValue(['Install iptables.', 'Install bubblewrap.', 'Install iptables.', 'Install iptables.']);
		assert.strictEqual(service.updates, 1);
	});

	function getDisableCommand(service: NotificationService): string {
		return [...service.notifications.values()][0].actions
			.filter(action => action.kind === ChatInputNotificationActionKind.Command)
			.filter(action => action.label === 'Disable Sandboxing')
			.map(action => action.commandId)[0];
	}

	test('disable action updates the sandbox setting to off and is removed on disposal', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		const service = new NotificationService();
		const update = stub(configurationService, 'updateValue').resolves();
		const notification = createNotification(resource, subscription, service);
		const commandId = getDisableCommand(service);
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(commandId)!.handler);
		notification.dispose();
		assert.deepStrictEqual({
			writes: update.args,
			command: CommandsRegistry.getCommand(commandId),
		}, {
			writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
			command: undefined,
		});
	});

	test('updates actions when host policy changes and rechecks policy before changing settings', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.'], false);
		const service = new NotificationService();
		const update = stub(configurationService, 'updateValue').resolves();
		createNotification(resource, subscription, service);
		const command = CommandsRegistry.getCommand(getDisableCommand(service))!;
		subscription.setValue(['Missing dependencies.'], true);
		await assert.rejects(async () => instantiationService.invokeFunction(command.handler), /required by your organization/);
		assert.deepStrictEqual({
			command: getDisableCommand(service),
			writes: update.args,
			updates: service.updates,
		}, { command: undefined, writes: [], updates: 2 });
	});

	for (const { value, confirmedEnabled } of [
		{ value: 'on', confirmedEnabled: undefined },
		{ value: undefined, confirmedEnabled: true },
	]) {
		test(`disables session sandboxing when settings are already off (value=${value}, applied=${confirmedEnabled})`, async () => {
			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off);
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Missing dependencies.']);
			subscription.setSandboxConfig(value, confirmedEnabled);
			const service = new NotificationService();
			const update = stub(configurationService, 'updateValue').resolves();
			createNotification(resource, subscription, service);
			const command = CommandsRegistry.getCommand(getDisableCommand(service))!;
			await instantiationService.invokeFunction(command.handler);
			assert.deepStrictEqual({ dispatched, writes: update.args }, {
				dispatched: [['custom-host://opaque/session', {
					type: ActionType.SessionConfigChanged,
					config: { [SessionConfigKey.SandboxEnabled]: AgentSandboxEnabledValue.Off },
				}]],
				writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
			});
		});
	}

	test('turns off the sandboxing of the default chat through its session, never writing the default chat itself', async () => {
		await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off);
		const chat = 'ahp-chat://default/opaque';
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		subscription.setSandboxConfig('off', false);
		// The session's sandboxing is off; the chat turned its own on and the host applied it.
		const session = subscription.verifiedValue;
		subscription.value = {
			...session,
			defaultChat: chat,
			config: { ...session.config!, schema: { ...session.config!.schema, properties: { [SessionConfigKey.SandboxEnabled]: { ...session.config!.schema.properties[SessionConfigKey.SandboxEnabled], chatMutable: true } } } },
			_meta: withChatSandboxState(session._meta, chat, { enabled: true }),
		};
		const chatState: ChatState = { resource: chat, title: 'Session', status: SessionStatus.Idle, modifiedAt: '2026-09-25T00:00:00.000Z', turns: [], config: { values: { [SessionConfigKey.SandboxEnabled]: AgentSandboxEnabledValue.On } } };
		resolution = {
			...resolution!,
			connection: new class extends mock<IAgentConnection>() {
				override readonly initializeResult = constObservable(undefined);
				// A host that applies session writes to its default chat.
				override readonly rootState = (() => {
					// A host whose chats may use their own agents applies session writes to its default chat.
					const value: RootState = { agents: [], config: { schema: { type: 'object', properties: { [ChatProvidersConfigKey.Enabled]: { type: 'boolean', title: 'Multiple Chat Providers' } } }, values: { [ChatProvidersConfigKey.Enabled]: true } } };
					return { value, verifiedValue: value, onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None };
				})();
				override dispatch(...args: Parameters<IAgentConnection['dispatch']>): void {
					dispatched.push(args);
				}
				override getSubscriptionUnmanaged<T extends StateComponents>(_kind: T, uri: URI): IAgentSubscription<ComponentToState[T]> | undefined {
					const value = (uri.toString() === chat ? chatState : undefined) as ComponentToState[T] | undefined;
					return { value, verifiedValue: value, onDidChange: Event.None, onWillApplyAction: Event.None, onDidApplyAction: Event.None };
				}
			},
		};
		const service = new NotificationService();
		stub(configurationService, 'updateValue').resolves();
		createNotification(resource, subscription, service);
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(getDisableCommand(service))!.handler);

		// The session's config is its default chat's: the host applies the session write to that chat.
		assert.deepStrictEqual(dispatched, [[resolution!.backendSession.toString(), { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.SandboxEnabled]: AgentSandboxEnabledValue.Off } }]]);
	});

	test('does not send a redundant session update when sandboxing is already off', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		subscription.setSandboxConfig('off', false);
		const service = new NotificationService();
		const update = stub(configurationService, 'updateValue').resolves();
		createNotification(resource, subscription, service);
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(getDisableCommand(service))!.handler);
		assert.deepStrictEqual({ dispatched, writes: update.args }, {
			dispatched: [],
			writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
		});
	});

	for (const readOnly of [false, true]) {
		test(`reports unavailable session updates without changing settings (readOnly=${readOnly})`, async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Missing dependencies.']);
			subscription.setSandboxConfig('on', true, readOnly);
			if (!readOnly) {
				resolution = undefined;
			}
			const service = new NotificationService();
			const update = stub(configurationService, 'updateValue').resolves();
			createNotification(resource, subscription, service);
			await assert.rejects(async () => instantiationService.invokeFunction(CommandsRegistry.getCommand(getDisableCommand(service))!.handler),
				readOnly ? /cannot be changed/ : /connection or configuration is unavailable/);
			assert.deepStrictEqual({ dispatched, writes: update.args }, { dispatched: [], writes: [] });
		});
	}

	test('uses renderer policy only for the local desktop ambient host and honors explicit host policy', () => {
		assert.ok(resolution);
		resolution = { ...resolution, connection: localHost };
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const initial = !!getDisableCommand(service);
		managedSandboxEnforced.set(true, undefined);
		const managed = !!getDisableCommand(service);
		subscription.setValue(['Missing dependencies.'], false);
		assert.deepStrictEqual([initial, managed, !!getDisableCommand(service)], [true, isWeb, true]);
	});

	for (const scenario of [
		{ name: 'remote host', ambient: false, remoteAuthority: undefined },
		{ name: 'remote workbench ambient host', ambient: true, remoteAuthority: 'ssh-remote+test' },
	]) {
		test(`does not apply renderer policy to a ${scenario.name} without host metadata`, async () => {
			assert.ok(resolution);
			if (scenario.ambient) {
				resolution = { ...resolution, connection: localHost };
			}
			remoteAuthority = scenario.remoteAuthority;
			managedSandboxEnforced.set(true, undefined);
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Missing dependencies.']);
			subscription.setSandboxConfig('on', true);
			const service = new NotificationService();
			const update = stub(configurationService, 'updateValue').resolves();
			createNotification(resource, subscription, service);
			await instantiationService.invokeFunction(CommandsRegistry.getCommand(getDisableCommand(service))!.handler);
			assert.deepStrictEqual({ dispatched, writes: update.args }, {
				dispatched: [['custom-host://opaque/session', { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.SandboxEnabled]: 'off' } }]],
				writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
			});
		});
	}

	for (const scenario of [
		{ name: 'bypass is disallowed', allowBypass: false, value: 'on', confirmed: true },
		{ name: 'bypass has been revoked', allowBypass: false, value: 'off', confirmed: false },
	]) {
		test(`blocks a managed disable when ${scenario.name}`, async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Missing dependencies.'], false);
			const service = new NotificationService();
			const update = stub(configurationService, 'updateValue').resolves();
			createNotification(resource, subscription, service);
			const command = CommandsRegistry.getCommand(getDisableCommand(service))!;
			subscription.setValue(['Missing dependencies.'], true, scenario.allowBypass);
			subscription.setSandboxConfig(scenario.value, scenario.confirmed);
			await assert.rejects(async () => instantiationService.invokeFunction(command.handler), /required by your organization/);
			assert.deepStrictEqual({ hasLink: !!getDisableCommand(service), dispatched, writes: update.args }, {
				hasLink: false, dispatched: [], writes: [],
			});
		});
	}

	test('permits requesting a managed session bypass before runtime confirmation', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.'], true, true);
		subscription.setSandboxConfig('on', true);
		const service = new NotificationService();
		const update = stub(configurationService, 'updateValue').resolves();
		createNotification(resource, subscription, service);
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(getDisableCommand(service))!.handler);
		assert.deepStrictEqual({ dispatched, writes: update.args }, {
			dispatched: [['custom-host://opaque/session', { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.SandboxEnabled]: 'off' } }]],
			writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
		});
	});

	test('permits saving Off after an approved managed session opt-out', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.'], true, true);
		subscription.setSandboxConfig('off', false);
		const service = new NotificationService();
		const update = stub(configurationService, 'updateValue').resolves();
		createNotification(resource, subscription, service);
		const command = CommandsRegistry.getCommand(getDisableCommand(service))!;
		await instantiationService.invokeFunction(command.handler);
		assert.deepStrictEqual({ dispatched, writes: update.args }, {
			dispatched: [],
			writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
		});
	});

	test('allows a fail-closed policy retry for the runtime to decide', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.'], true, false, true);
		subscription.setSandboxConfig('on', true);
		const service = new NotificationService();
		const update = stub(configurationService, 'updateValue').resolves();
		createNotification(resource, subscription, service);
		await instantiationService.invokeFunction(CommandsRegistry.getCommand(getDisableCommand(service))!.handler);
		assert.deepStrictEqual({ dispatched, writes: update.args }, {
			dispatched: [['custom-host://opaque/session', { type: ActionType.SessionConfigChanged, config: { [SessionConfigKey.SandboxEnabled]: 'off' } }]],
			writes: [[AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.Off]],
		});
	});

	test('local bypass permission unlocks session opt-out', () => {
		assert.ok(resolution);
		resolution = { ...resolution, connection: localHost };
		managedSandboxEnforced.set(true, undefined);
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		const initial = !!getDisableCommand(service);
		managedSandboxAllowsBypass.set(true, undefined);
		const allowed = !!getDisableCommand(service);
		subscription.setSandboxConfig('off', false);
		const confirmed = !!getDisableCommand(service);
		managedSandboxAllowsBypass.set(false, undefined);
		assert.deepStrictEqual([initial, allowed, confirmed, !!getDisableCommand(service)], [isWeb, true, true, isWeb]);
	});

	test('surfaces configuration update failures', async () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		const service = new NotificationService();
		stub(configurationService, 'updateValue').rejects(new Error('Settings are read-only'));
		createNotification(resource, subscription, service);
		const command = CommandsRegistry.getCommand(getDisableCommand(service))!;
		await assert.rejects(async () => instantiationService.invokeFunction(command.handler), /Settings are read-only/);
	});

	test('hides the disable link for a policy-controlled setting', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Missing dependencies.']);
		const service = new NotificationService();
		stub(configurationService, 'inspect').returns({
			policyValue: AgentSandboxEnabledValue.On,
		});
		createNotification(resource, subscription, service);
		assert.strictEqual(getDisableCommand(service), undefined);
	});

	test('disposal removes only this session notification and stops tracking', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Unsupported.']);
		const service = new NotificationService();
		const notification = createNotification(resource, subscription, service);
		const otherResource = URI.parse('vscode-chat-session://another-host/session-b');
		createNotification(otherResource, subscription, service);
		notification.dispose();
		subscription.setValue(['Still unsupported.']);
		assert.deepStrictEqual([...service.notifications.values()].map(value => value.sessionResources), [[otherResource]]);
	});

	test('unrelated session updates do not republish the notice', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Unsupported.']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		subscription.setValue(['Unsupported.']);
		assert.strictEqual(service.updates, 1);
	});

	test('dismissed warnings stay hidden when diagnostics change, sandboxing toggles, or the connection recovers', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Install bubblewrap.']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		service.dismissNotification(`agentHost.sandboxUnsupported.${resource.toString()}`);
		subscription.setValue(['Install bubblewrap.']);
		subscription.setValue(['Bubblewrap cannot create a namespace.']);
		subscription.setValue();
		subscription.setValue(['Install bubblewrap.']);
		subscription.setError();
		subscription.setValue(['Install bubblewrap.']);
		assert.deepStrictEqual({
			remaining: service.notifications.size,
			updates: service.updates,
		}, {
			remaining: 0,
			updates: 1,
		});
	});

	test('dismissal survives reopening a chat without suppressing other sessions', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Unsupported.']);
		const service = new NotificationService();
		const notification = createNotification(resource, subscription, service);
		service.dismissNotification(`agentHost.sandboxUnsupported.${resource.toString()}`);
		notification.dispose();
		createNotification(resource, subscription, service);
		const otherResource = URI.parse('vscode-chat-session://remote-provider/session-b');
		createNotification(otherResource, subscription, service);
		assert.deepStrictEqual([...service.notifications.values()].map(notification => notification.sessionResources), [[otherResource]]);
	});

	test('a new window notification service can show a previously dismissed session', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Unsupported.']);
		const service = new NotificationService();
		const notification = createNotification(resource, subscription, service);
		service.dismissNotification(`agentHost.sandboxUnsupported.${resource.toString()}`);
		notification.dispose();
		const reloadedService = new NotificationService();
		createNotification(resource, subscription, reloadedService);
		assert.deepStrictEqual([...reloadedService.notifications.values()].map(notification => notification.sessionResources), [[resource]]);
	});

	test('clears the notice on subscription failure and restores it after reconnect', () => {
		const subscription = store.add(new TestSubscription());
		subscription.setValue(['Unsupported.']);
		const service = new NotificationService();
		createNotification(resource, subscription, service);
		subscription.setError();
		const afterError = service.notifications.size;
		subscription.setValue(['Unsupported.']);
		assert.deepStrictEqual([afterError, service.notifications.size], [0, 1]);
	});

	suite('repair', () => {
		const missingSlirp: IAgentSandboxRequirementsReport = {
			requirements: [{ id: 'slirp4netns', label: 'slirp4netns', kind: 'package', status: 'missing', fix: 'install', package: 'slirp4netns' }],
			install: { packageManager: 'apt', packages: ['slirp4netns'], argv: ['sudo', 'sh', '-c', 'apt-get install -y slirp4netns'] },
		};
		const installed: IAgentSandboxRequirementsReport = {
			requirements: [{ id: 'slirp4netns', label: 'slirp4netns', kind: 'package', status: 'ok', fix: 'none' }],
		};
		let checks: number;
		let reports: IAgentSandboxRequirementsReport[];
		let verification: IAgentSandboxRequirementsVerification;
		let restarts: number;
		let remoteSupported: ISettableObservable<boolean>;
		let localResourceUris: IAgentHostResourceUriMapper;

		setup(async () => {
			assert.ok(resolution);
			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxRepairEnabled, true);
			localResourceUris = identityAgentHostResourceUriMapper;
			checks = 0;
			reports = [missingSlirp, installed];
			verification = { passed: true, restartRequired: true, checks: [{ id: 'bwrap', passed: true }] };
			restarts = 0;
			const supported = remoteSupported = observableValue('sandboxRequirementsSupported', true);
			const initializeResult = observableValue<InitializeResult | undefined>('initializeResult', upcastPartial<InitializeResult>({}));
			localHost = new class extends mock<IAgentHostService>() {
				override readonly initializeResult = initializeResult;
				override readonly sandboxRequirementsSupported = supported;
				override get resourceUris() { return localResourceUris; }
				override async checkSandboxRequirements() {
					checks++;
					return reports.shift() ?? installed;
				}
				override async verifySandboxRequirements() { return verification; }
				override async restartAgentHost() {
					restarts++;
					// The restarted host answers a new handshake.
					initializeResult.set(upcastPartial<InitializeResult>({}), undefined);
				}
			};
			instantiationService.stub(IAgentHostService, localHost);
			resolution = { ...resolution, connection: localHost };
		});

		test('is offered whenever the session agent host supports the requirement checks', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			const supported = snapshotWarning(service)[0].actions;
			remoteSupported.set(false, undefined);
			assert.deepStrictEqual([supported, snapshotWarning(service)[0].actions], [
				['Repair', 'Troubleshooting Guide', 'Disable Sandboxing'],
				['Troubleshooting Guide', 'Disable Sandboxing'],
			]);
		});

		test('a long managed sandbox warning leaves room for chat and keeps its actions visible across resizes', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue(['Missing sandbox dependency: slirp4netns. '.repeat(15)], true, false);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			const widget = renderWarning(service);
			const { root: pane, slot } = h('.monaco-workbench', [
				h('.interactive-session', [h('.interactive-input-part', [h('.chat-input-notification-container@slot')])]),
			]);
			pane.style.cssText = 'height: 636px; --vscode-fontSize-label1: 12px; --vscode-fontSize-label2: 11px; --vscode-spacing-size120: 12px; --vscode-spacing-size80: 8px;';
			widget.attachTo(slot);
			mainWindow.document.body.append(pane);
			const nextFrame = () => new Promise<void>(resolve => mainWindow.requestAnimationFrame(() => resolve()));
			try {
				const description = pane.querySelector<HTMLElement>('.chat-input-notification-description')!;
				const buttons = [...pane.querySelectorAll<HTMLElement>('.chat-input-notification-action-button')];
				assert.deepStrictEqual(buttons.map(button => button.textContent), ['Repair', 'Troubleshooting Guide']);
				for (const width of [247, 950, 247]) {
					pane.style.width = `${width}px`;
					await nextFrame();
					await nextFrame();
					const bounds = widget.domNode.getBoundingClientRect();
					assert.ok(bounds.height < pane.clientHeight / 2, `Warning takes ${bounds.height}px at ${width}px wide`);
					assert.deepStrictEqual({
						scrolls: description.scrollHeight > description.clientHeight,
						focusable: description.tabIndex === 0,
						actionsVisible: buttons.every(button => {
							const rect = button.getBoundingClientRect();
							return button.tabIndex === 0 && rect.height > 0 && rect.bottom <= bounds.bottom && rect.right <= bounds.right;
						}),
					}, { scrolls: width === 247, focusable: width === 247, actionsVisible: true });
				}
			} finally {
				pane.remove();
			}
		});

		test('is offered while the repair setting is unset', async () => {
			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxRepairEnabled, undefined);
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			assert.deepStrictEqual(snapshotWarning(service)[0].actions, ['Repair', 'Troubleshooting Guide', 'Disable Sandboxing']);
		});

		test('is not offered while the repair setting is off, even when the agent host supports it', async () => {
			await configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxRepairEnabled, false);
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			assert.deepStrictEqual({ warning: snapshotWarning(service), checks }, { warning: [mayNotWork], checks: 0 });
		});

		test('is not offered in a window that cannot show the terminal it runs in', () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service, { _serviceBrand: undefined, createCommandRunner: () => undefined });
			assert.deepStrictEqual({ warning: snapshotWarning(service), checks }, { warning: [mayNotWork], checks: 0 });
		});

		async function invokeAction(service: NotificationService, label: string): Promise<void> {
			const commandId = [...service.notifications.values()][0]?.actions
				.filter(action => action.kind === ChatInputNotificationActionKind.Command)
				.find(action => action.label === label)?.commandId;
			assert.ok(commandId, `No '${label}' action`);
			await instantiationService.invokeFunction(CommandsRegistry.getCommand(commandId)!.handler);
		}

		for (const kind of agentHostConnectionKinds) {
			test(`installs through an agent host terminal started in the session folder on a separately connected host and explains a manual restart (${kind.name})`, async () => {
				const supported = observableValue('otherSandboxRequirementsSupported', true);
				const otherHost = new class extends mock<IAgentConnection>() {
					override readonly initializeResult = constObservable(undefined);
					override readonly sandboxRequirementsSupported = supported;
					override readonly resourceUris = kind.resourceUris;
					override getSubscriptionUnmanaged(): undefined { return undefined; }
					override async checkSandboxRequirements() {
						checks++;
						return reports.shift() ?? installed;
					}
					override async verifySandboxRequirements() { return verification; }
				};
				resolution = { ...resolution!, connectionAuthority: 'ubuntu', connection: otherHost };
				const subscription = store.add(new TestSubscription());
				subscription.setValue([unavailableReason]);
				subscription.value = { ...subscription.verifiedValue, workingDirectories: ['file:///home/dev/project'] };
				const service = new NotificationService();
				createNotification(resource, subscription, service);
				await invokeAction(service, 'Repair');
				await invokeAction(service, 'Install');
				assert.deepStrictEqual({
					checks, commands: sandboxCommands, terminals: sandboxTerminals,
					terminalOnOtherHost: agentHostTerminalConnections.length === 1 && agentHostTerminalConnections[0] === otherHost,
					terminalCwds: agentHostTerminalCwds,
					hostCompletionSignals,
					notification: snapshotWarning(service), dialogs: [...confirmations, ...installationInformation, ...installationErrors],
				}, {
					checks: 2,
					commands: [missingSlirp.install!.argv],
					terminals: ['agent host'],
					terminalOnOtherHost: true,
					terminalCwds: [kind.toClient(URI.parse('file:///home/dev/project')).toString()],
					hostCompletionSignals: [true],
					notification: [{ message: 'All the dependencies are installed now', description: 'Restart the agent host on ubuntu to use them, then reconnect.', actions: [] }],
					dialogs: [],
				});
			});

			(isWeb ? test.skip : test)(`starts the integrated terminal for the window's own agent host in the session folder (${kind.name})`, async () => {
				const integratedCwds: (string | undefined)[] = [];
				instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
					override async createTerminal(options?: ICreateTerminalOptions) {
						integratedCwds.push(options?.cwd?.toString());
						return testTerminal('integrated');
					}
					override setActiveInstance() { }
					override async revealTerminal() { }
				});
				localResourceUris = kind.resourceUris;
				const subscription = store.add(new TestSubscription());
				subscription.setValue([unavailableReason]);
				subscription.value = { ...subscription.verifiedValue, workingDirectories: ['file:///home/dev/project.worktrees/fix'] };
				const service = new NotificationService();
				createNotification(resource, subscription, service);
				await invokeAction(service, 'Repair');
				await invokeAction(service, 'Install');
				assert.deepStrictEqual({ integratedCwds, agentHostTerminals: agentHostTerminalConnections.length }, {
					integratedCwds: [kind.toClient(URI.parse('file:///home/dev/project.worktrees/fix')).toString()],
					agentHostTerminals: 0,
				});
			});
		}

		test('shows each step in the notification, restarts the named remote host, and closes once it is back', async () => {
			let hostRestarts = 0;
			const initializeResult = observableValue<InitializeResult | undefined>('remoteInitializeResult', upcastPartial<InitializeResult>({}));
			const otherHost = new class extends mock<IAgentConnection>() {
				override readonly initializeResult = initializeResult;
				override readonly sandboxRequirementsSupported = constObservable(true);
				override readonly agentHostRestartSupported = constObservable(true);
				override getSubscriptionUnmanaged(): undefined { return undefined; }
				override async checkSandboxRequirements() { return reports.shift() ?? installed; }
				override async verifySandboxRequirements() { return verification; }
				override async requestAgentHostRestart() { hostRestarts++; }
			};
			resolution = { ...resolution!, connectionAuthority: 'ubuntu', connection: otherHost };
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			const missing = snapshotWarning(service);
			await invokeAction(service, 'Repair');
			const review = snapshotWarning(service);
			const commandsBeforeInstall = sandboxCommands.length;
			await invokeAction(service, 'Install');
			const afterRepair = snapshotWarning(service);
			const restartsBeforeClick = hostRestarts;
			const restarting = invokeAction(service, 'Restart Remote Agent Host');
			await timeout(0);
			const whileRestarting = snapshotWarning(service);
			initializeResult.set(upcastPartial<InitializeResult>({}), undefined);
			await restarting;
			const afterRestart = snapshotWarning(service);
			// The host may report the settled reasons again before its new state arrives.
			subscription.setValue([unavailableReason]);
			assert.deepStrictEqual({
				missing, review, commandsBeforeInstall, installing: notificationsDuringInstall, afterRepair, restartsBeforeClick, whileRestarting, hostRestarts, afterRestart,
				afterStaleState: snapshotWarning(service), restarts, dialogs: [...confirmations, ...installationInformation, ...installationErrors],
			}, {
				missing: [{
					message: 'Sandboxing isn\'t set up on ubuntu',
					description: 'Terminal commands can\'t run in the sandbox until this is fixed. Repair checks what\'s missing and shows you each change before it makes it.',
					actions: ['Repair', 'Troubleshooting Guide', 'Disable Sandboxing'],
				}],
				review: [{
					message: 'Sandboxing needs these packages: slirp4netns',
					description: 'Install runs this command in a terminal on ubuntu. Enter your password there if asked.\n```sh\nsudo sh -c \'apt-get install -y slirp4netns\'\n```\n',
					actions: ['Install', 'Cancel'],
				}],
				commandsBeforeInstall: 0,
				installing: [{ message: 'Installing slirp4netns', description: 'The install runs in a terminal. Enter your password there if asked, and select Check Again if the install finishes but this does not update.', actions: ['Check Again'] }],
				afterRepair: [{
					message: 'All the dependencies are installed. Restart the remote agent host ubuntu to put the changes into effect.',
					description: 'Restarting stops the chats running on ubuntu.',
					actions: ['Restart Remote Agent Host'],
				}],
				restartsBeforeClick: 0,
				whileRestarting: [{ message: 'Restarting the remote agent host ubuntu', description: undefined, actions: [] }],
				hostRestarts: 1,
				afterRestart: [],
				afterStaleState: [],
				restarts: 0,
				dialogs: [],
			});
		});

		test('runs nothing when the reviewed install is cancelled', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			const missing = snapshotWarning(service);
			await invokeAction(service, 'Repair');
			await invokeAction(service, 'Cancel');
			assert.deepStrictEqual({ commands: sandboxCommands, notification: snapshotWarning(service) }, { commands: [], notification: missing });
		});

		(isWeb ? test.skip : test)('shows and focuses the install terminal for its password prompt', async () => {
			const waiting = new DeferredPromise<void>();
			instantiationService.stub(ITerminalSandboxService, new class extends mock<ITerminalSandboxService>() {
				override async runSandboxCommand(_argv: readonly string[], _sessionResource: URI | undefined, token: CancellationToken, options: ISandboxDependencyInstallOptions) {
					await options.createTerminal();
					waiting.complete();
					await new Promise<void>(resolve => {
						const listener = token.onCancellationRequested(() => {
							listener.dispose();
							resolve();
						});
					});
					return { exitCode: undefined };
				}
			});
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			await invokeAction(service, 'Repair');
			const beforeInstall = [...terminalReveals];
			const installing = invokeAction(service, 'Install');
			await waiting.p;
			const onInstall = terminalReveals.splice(0);
			const installingActions = snapshotWarning(service).map(notification => notification.actions);
			await invokeAction(service, 'Check Again');
			await installing;
			assert.deepStrictEqual({ beforeInstall, onInstall, installingActions }, {
				beforeInstall: [],
				onInstall: ['active:integrated', 'reveal:integrated', 'focus:integrated'],
				installingActions: [['Check Again']],
			});
		});

		(isWeb ? test.skip : test)('Check Again stops waiting for a terminal that cannot report completion', async () => {
			const waiting = new DeferredPromise<void>();
			instantiationService.stub(ITerminalSandboxService, new class extends mock<ITerminalSandboxService>() {
				override async runSandboxCommand(_argv: readonly string[], _sessionResource: URI | undefined, token: CancellationToken) {
					waiting.complete();
					await new Promise<void>(resolve => {
						const listener = token.onCancellationRequested(() => {
							listener.dispose();
							resolve();
						});
					});
					return { exitCode: undefined };
				}
			});
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			await invokeAction(service, 'Repair');
			const installing = invokeAction(service, 'Install');
			await waiting.p;
			await invokeAction(service, 'Check Again');
			await installing;
			assert.deepStrictEqual({ checks, notification: snapshotWarning(service).map(notification => notification.actions) }, {
				checks: 2,
				notification: [['Restart Local Agent Host']],
			});
		});

		test('rechecks when the exit code is unknown and reports packages that are still missing', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			let verified = 0;
			localHost.verifySandboxRequirements = async () => { verified++; return verification; };
			sandboxCommandExitCode = undefined;
			reports = [missingSlirp, missingSlirp];
			await invokeAction(service, 'Repair');
			await invokeAction(service, 'Install');
			assert.deepStrictEqual({ checks, notification: snapshotWarning(service), verified }, {
				checks: 2,
				notification: [{
					message: 'Could not repair sandboxing',
					description: 'These packages are still missing: slirp4netns. Check the terminal for details.',
					actions: ['Try Again', 'Troubleshooting Guide'],
				}],
				verified: 0,
			});
		});

		(isWeb ? test.skip : test)('does not reuse a terminal whose command may still be running when trying again', async () => {
			let terminalsCreated = 0;
			instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
				override async createTerminal() {
					terminalsCreated++;
					return testTerminal('integrated');
				}
				override setActiveInstance() { }
				override async revealTerminal() { }
			});
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			sandboxCommandExitCode = undefined;
			reports = [missingSlirp, missingSlirp, missingSlirp];
			await invokeAction(service, 'Repair');
			await invokeAction(service, 'Install');
			await invokeAction(service, 'Try Again');
			await invokeAction(service, 'Install');
			assert.deepStrictEqual({ commands: sandboxCommands.length, terminalsCreated }, { commands: 2, terminalsCreated: 2 });
		});

		test('does not show the notification again when a pending check finishes after disposal', async () => {
			const check = new DeferredPromise<IAgentSandboxRequirementsReport>();
			localHost.checkSandboxRequirements = () => { checks++; return check.p; };
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			const notification = createNotification(resource, subscription, service);
			const repair = invokeAction(service, 'Repair');
			notification.dispose();
			await check.complete(missingSlirp);
			await repair;
			assert.deepStrictEqual({ notifications: snapshotWarning(service), checks, commands: sandboxCommands }, { notifications: [], checks: 1, commands: [] });
		});

		(isWeb ? test.skip : test)('stops waiting for a restarting host and does not show the notification again after disposal', async () => {
			// The host never answers a new handshake, so only disposal can end the wait before its two-minute timeout.
			localHost.restartAgentHost = async () => { restarts++; };
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			const notification = createNotification(resource, subscription, service);
			await invokeAction(service, 'Repair');
			await invokeAction(service, 'Install');
			const restarting = invokeAction(service, 'Restart Local Agent Host');
			await timeout(0);
			notification.dispose();
			await restarting;
			assert.deepStrictEqual({ notifications: snapshotWarning(service), restarts }, { notifications: [], restarts: 1 });
		});

		(isWeb ? test.skip : test)('installs in an integrated terminal and restarts the local host from the notification', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			await invokeAction(service, 'Repair');
			await invokeAction(service, 'Install');
			const afterRepair = snapshotWarning(service);
			await invokeAction(service, 'Restart Local Agent Host');
			assert.deepStrictEqual({
				checks, commands: sandboxCommands, terminals: sandboxTerminals, afterRepair, restarts, afterRestart: snapshotWarning(service), dialogs: [...confirmations, ...installationErrors],
			}, {
				checks: 2,
				commands: [missingSlirp.install!.argv],
				terminals: ['integrated'],
				afterRepair: [{
					message: 'All the dependencies are installed. Restart the local agent host to put the changes into effect.',
					description: 'Restarting stops the chats running in this window.',
					actions: ['Restart Local Agent Host'],
				}],
				restarts: 1,
				afterRestart: [],
				dialogs: [],
			});
		});

		(isWeb ? test.skip : test)('stops without verifying when the install command fails or a manual fix remains', async () => {
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			let verified = 0;
			localHost.verifySandboxRequirements = async () => { verified++; return verification; };

			sandboxCommandExitCode = 100;
			await invokeAction(service, 'Repair');
			await invokeAction(service, 'Install');
			const installFailed = snapshotWarning(service);
			reports = [{
				requirements: [{ id: 'namespaces', label: 'unprivileged user and network namespaces', kind: 'capability', status: 'blocked', fix: 'manual', detail: 'Blocked by AppArmor.' }],
			}];
			await invokeAction(service, 'Try Again');

			assert.deepStrictEqual({ installFailed, manual: snapshotWarning(service), verified, restarts }, {
				installFailed: [{ message: 'Could not repair sandboxing', description: 'The install command exited with code 100. Check the terminal for details.', actions: ['Try Again', 'Troubleshooting Guide'] }],
				manual: [{
					message: 'Some sandbox requirements need a manual change on the agent host\'s machine',
					description: 'unprivileged user and network namespaces: Blocked by AppArmor.',
					actions: ['Try Again', 'Troubleshooting Guide'],
				}],
				verified: 0,
				restarts: 0,
			});
		});

		(isWeb ? test.skip : test)('installs packages and safe host changes in one terminal, then asks separately before lowering security', async () => {
			let terminalsCreated = 0;
			instantiationService.stub(ITerminalService, new class extends mock<ITerminalService>() {
				override async createTerminal() {
					terminalsCreated++;
					return testTerminal('integrated');
				}
				override setActiveInstance() { }
				override async revealTerminal() { }
			});
			const conntrack = { argv: ['sudo', 'sh', '-c', 'modprobe nf_conntrack'], lowersSecurity: false };
			const apparmor = { argv: ['sudo', 'sh', '-c', 'sysctl -w kernel.apparmor_restrict_unprivileged_userns=0'], lowersSecurity: true };
			const conntrackRow = { id: 'nf_conntrack', label: 'nf_conntrack kernel module', kind: 'capability', status: 'missing', fix: 'manual', fixCommand: conntrack };
			const namespacesRow = { id: 'namespaces', label: 'unprivileged user and network namespaces', kind: 'capability', status: 'blocked', fix: 'manual', detail: 'Blocked by AppArmor.', fixCommand: apparmor };
			reports = [
				{ requirements: [...missingSlirp.requirements, conntrackRow, namespacesRow], install: missingSlirp.install },
				{ requirements: [...installed.requirements, namespacesRow] },
				installed,
			];
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			await invokeAction(service, 'Repair');
			const review = snapshotWarning(service);
			await invokeAction(service, 'Install');
			const commandsBeforeConsent = [...sandboxCommands];
			const security = snapshotWarning(service);
			await invokeAction(service, 'Change Setting');
			assert.deepStrictEqual({
				review, commandsBeforeConsent, security, commands: sandboxCommands, terminalsCreated, checks,
				afterRepair: snapshotWarning(service).map(notification => notification.actions),
			}, {
				review: [{
					message: 'Sandboxing needs these packages: slirp4netns, and these host changes: nf_conntrack kernel module',
					description: 'Install runs these commands in a terminal on this machine. Enter your password there if asked.\n```sh\nsudo sh -c \'apt-get install -y slirp4netns\'\nsudo sh -c \'modprobe nf_conntrack\'\n```\n',
					actions: ['Install', 'Cancel'],
				}],
				commandsBeforeConsent: [missingSlirp.install!.argv, conntrack.argv],
				security: [{
					message: 'Sandboxing needs a security setting changed: unprivileged user and network namespaces',
					description: 'Blocked by AppArmor\\.\n\nThis lowers a security setting for every program on this machine. Change Setting runs this in a terminal. Enter your password there if asked.\n```sh\nsudo sh -c \'sysctl -w kernel.apparmor_restrict_unprivileged_userns=0\'\n```\n',
					actions: ['Change Setting', 'Cancel'],
				}],
				commands: [missingSlirp.install!.argv, conntrack.argv, apparmor.argv],
				terminalsCreated: 1,
				checks: 3,
				afterRepair: [['Restart Local Agent Host']],
			});
		});

		test('reports a host change that did not take effect instead of offering it again', async () => {
			const apparmor = { argv: ['sudo', 'sh', '-c', 'sysctl -w kernel.apparmor_restrict_unprivileged_userns=0'], lowersSecurity: true };
			const blocked: IAgentSandboxRequirementsReport = {
				requirements: [{ id: 'namespaces', label: 'unprivileged user and network namespaces', kind: 'capability', status: 'blocked', fix: 'manual', detail: 'Blocked by AppArmor.', fixCommand: apparmor }],
			};
			reports = [blocked, blocked];
			const subscription = store.add(new TestSubscription());
			subscription.setValue([unavailableReason]);
			const service = new NotificationService();
			createNotification(resource, subscription, service);
			await invokeAction(service, 'Repair');
			const security = snapshotWarning(service).map(notification => notification.actions);
			await invokeAction(service, 'Change Setting');
			assert.deepStrictEqual({ security, commands: sandboxCommands, notification: snapshotWarning(service) }, {
				security: [['Change Setting', 'Cancel']],
				commands: [apparmor.argv],
				notification: [{
					message: 'Some sandbox requirements need a manual change on the agent host\'s machine',
					description: 'unprivileged user and network namespaces: Blocked by AppArmor.',
					actions: ['Try Again', 'Troubleshooting Guide'],
				}],
			});
		});
	});
});
