/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AccessibleViewType } from '../../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { agentHostAuthority } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { AgentHostRemoteConnectionsSettingId, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { RemoteAgentHostConnectionStatus, RemoteAgentHostsEnabledSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ISSHRemoteAgentHostService } from '../../../../../../platform/agentHost/common/sshRemoteAgentHost.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { isIMenuItem, MenuId, MenuRegistry } from '../../../../../../platform/actions/common/actions.js';
import { ContextKeyValue } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../../../platform/editor/common/editor.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IInputOptions, IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { CONFIGURATION_KEY_HOST_NAME, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { EditorInputCapabilities, IVisibleEditorPane } from '../../../../../../workbench/common/editor.js';
import { AICustomizationManagementEditorInput } from '../../../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { ModelsManagementEditorInput } from '../../../../../../workbench/contrib/chat/browser/chatManagement/chatManagementEditorInput.js';
import { ChatContextKeys } from '../../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IChatEntitlementService } from '../../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../../../workbench/services/editor/common/editorService.js';
import { showWindowLogActionId } from '../../../../../../workbench/services/log/common/logConstants.js';
import { IPreferencesService } from '../../../../../../workbench/services/preferences/common/preferences.js';
import { TestEditorGroupView, workbenchInstantiationService } from '../../../../../../workbench/test/browser/workbenchTestServices.js';
import { TestProductService } from '../../../../../../workbench/test/common/workbenchTestServices.js';
import { OPEN_REMOTES_EDITOR_COMMAND_ID, CONNECT_REMOTE_COMMAND_ID, TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID } from '../../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IsPhoneLayoutContext } from '../../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import { RemotesEditorInput } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remotesEditorInput.js';
import { ICustomizationRemote, IRemotesModel, IRemoteTroubleshootingInfo, RemoteKind, RemotesModel } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remotesModel.js';
import { RemotesEditor } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/electron-browser/remotesEditor.js';
import { RemoteConnectionsOfferDevTunnelSettingId } from '../../../../../../workbench/contrib/chat/electron-browser/remoteConnectionsSharing.js';
import { RemoteTunnelCommandIds } from '../../../../../../workbench/contrib/remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING, REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING } from '../../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { AgentsWindowMenus } from '../../../../../browser/agentsWindowMenus.js';
import '../../electron-browser/remotes.contribution.js';

class TestRemotesModel extends Disposable implements IRemotesModel {
	readonly onDidChangeTroubleshootingInfo = Event.None;
	readonly environmentsEnabled = observableValue(this, false);
	readonly canCreateDevContainer = observableValue(this, false);
	readonly tunnelAuthenticationRequired = observableValue<'github' | 'microsoft' | undefined>(this, undefined);
	async signInToTunnels(): Promise<void> { }
	readonly remotes = observableValue<readonly ICustomizationRemote[]>(this, [
		{ id: 'ssh:build', kind: 'ssh', name: 'Build server', detail: 'build.example.com', canRemove: true, availability: 'online', connectionStatus: RemoteAgentHostConnectionStatus.connected },
	]);
	readonly refreshTokens: CancellationToken[] = [];
	pendingRefresh: DeferredPromise<readonly RemoteKind[]> | undefined;
	disposed = false;

	async refresh(token: CancellationToken): Promise<readonly RemoteKind[]> {
		this.refreshTokens.push(token);
		return this.pendingRefresh?.p ?? [];
	}

	async setConnected(_id: string, _connected: boolean): Promise<void> { }
	async rename(): Promise<void> { }
	async copyAddress(): Promise<void> { }
	getPreferredAgentLocation(): undefined { return undefined; }
	async changePreferredAgentLocation(): Promise<undefined> { return undefined; }
	async updateServer(): Promise<void> { }
	async setSharedAsGitHubEnvironment(): Promise<void> { }
	async deleteTunnel(): Promise<void> { }
	async deleteSSHHost(): Promise<void> { }
	async createDevContainer(): Promise<void> { }
	async deleteDevContainer(): Promise<void> { }
	async remove(): Promise<void> { }
	setHidden(): void { }
	async getTroubleshootingInfo(): Promise<IRemoteTroubleshootingInfo> { return {}; }
	async forgetSSHHostKey(): Promise<void> { }
	async restartWSLDistribution(): Promise<void> { }
	async showConnectionLog(): Promise<void> { }

	override dispose(): void {
		this.disposed = true;
		super.dispose();
	}
}

class TestRemoteTunnelService extends mock<IRemoteTunnelService>() {
	name = 'my-workstation';
	private readonly onDidChangeStatusEmitter = new Emitter<TunnelStatus>();
	override readonly onDidChangeTunnelStatus = this.onDidChangeStatusEmitter.event;
	override readonly onDidChangeMode = Event.None;
	override async getMode(): Promise<TunnelMode> { return INACTIVE_TUNNEL_MODE; }
	private status: TunnelStatus = { type: 'disconnected' };
	override async getTunnelStatus(): Promise<TunnelStatus> { return this.status; }
	override async getTunnelName(): Promise<string | undefined> { return this.name; }
	override async stopTunnel(): Promise<void> { }
	fireStatus(status: TunnelStatus): void {
		this.status = status;
		this.onDidChangeStatusEmitter.fire(status);
	}
	dispose(): void { this.onDidChangeStatusEmitter.dispose(); }
}

suite('RemotesEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createEditor(initialSettings: Record<string, unknown> = {}) {
		const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true, [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: true, [ENVIRONMENT_PICKER_SETTING]: true, ...initialSettings });
		configuration.updateValue = async (key, value) => configuration.setUserConfiguration(key, value);
		store.add(configuration.onDidChangeConfigurationEmitter);
		const instantiation = workbenchInstantiationService({ configurationService: () => configuration }, store);
		const telemetry = new TestExperimentTriggerTelemetryService();
		instantiation.stub(ITelemetryService, telemetry);
		instantiation.stub(ISSHRemoteAgentHostService, {});
		instantiation.stub(IPreferencesService, {});
		// Shipped products configure Remote Tunnel Access; builds from source don't.
		instantiation.stub(IProductService, {
			...TestProductService,
			tunnelApplicationName: 'code-tunnel',
			tunnelApplicationConfig: { authenticationProviders: {}, editorWebUrl: '', extension: { extensionId: 'ms-vscode.remote-server', friendlyName: 'Remote Tunnels' } },
		});
		const tunnel = store.add(new TestRemoteTunnelService());
		instantiation.stub(IRemoteTunnelService, tunnel);
		const sharing = new class extends mock<IMissionControlSharingService>() {
			override readonly state = observableValue<'disabled' | 'connecting' | 'enabled'>(this, 'disabled');
			override readonly enabled = observableValue<boolean>(this, false);
			override readonly environmentName = observableValue<string | undefined>(this, undefined);
			override readonly nextToDevTunnel = observableValue<boolean>(this, false);
			readonly enabledCalls: boolean[] = [];
			override async setEnabled(enabled: boolean): Promise<void> {
				this.enabledCalls.push(enabled);
				this.enabled.set(enabled, undefined);
				this.state.set(enabled ? 'enabled' : 'disabled', undefined);
			}
		}();
		instantiation.stub(IMissionControlAvailabilityService, { hostPolicy: observableValue('hostPolicy', undefined) });
		instantiation.stub(IMissionControlSharingService, sharing);
		instantiation.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
			override async getMissionControlEnvironmentName() { return 'My Workstation (Code - OSS)'; }
		}());
		const model = store.add(new TestRemotesModel());
		instantiation.stubInstance(RemotesModel, model);
		const editor = store.add(instantiation.createInstance(RemotesEditor, new TestEditorGroupView(1)));
		const container = dom.append(document.body, dom.$('div'));
		store.add(toDisposable(() => container.remove()));
		editor.create(container);
		editor.layout(new dom.Dimension(900, 600));
		const input = store.add(new RemotesEditorInput());
		return { editor, model, container, input, configuration, instantiation, tunnel, telemetry, sharing };
	}

	test('uses an independent singleton input that requires a modal', () => {
		const first = store.add(RemotesEditorInput.getOrCreate());
		const same = RemotesEditorInput.getOrCreate();
		first.dispose();
		const second = store.add(RemotesEditorInput.getOrCreate());
		assert.deepStrictEqual({
			name: first.getName(),
			type: first.typeId,
			resource: first.resource,
			singleton: !!(first.capabilities & EditorInputCapabilities.Singleton),
			modal: !!(first.capabilities & EditorInputCapabilities.RequiresModal),
			options: first.getModalEditorOptions(),
			reused: same === first,
			recreated: second !== first,
			matches: first.matches(second),
		}, {
			name: 'Remote Environments', type: 'sessions.input.remotes', resource: undefined,
			singleton: true, modal: true, options: { compactHeader: true, canMoveToEditorArea: false },
			reused: true, recreated: true, matches: true,
		});
	});

	test('uses the same modal contract as Customizations and Language Models', () => {
		const remotes = store.add(new RemotesEditorInput());
		const customizations = store.add(new AICustomizationManagementEditorInput());
		const models = store.add(new ModelsManagementEditorInput());
		assert.deepStrictEqual({
			requiresModal: [remotes, customizations, models].map(input => input.hasCapability(EditorInputCapabilities.RequiresModal)),
			compactOptions: remotes.getModalEditorOptions(),
		}, {
			requiresModal: [true, true, true],
			compactOptions: customizations.getModalEditorOptions(),
		});
	});

	test('accessibility help describes focused settings and connection failures rather than removed type groups', async () => {
		const { editor, instantiation, input } = createEditor();
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const isVisibleEditor = (pane: RemotesEditor): pane is RemotesEditor & IVisibleEditorPane => pane.input !== undefined;
		assert.ok(isVisibleEditor(editor));
		instantiation.stub(IEditorService, { activeEditorPane: editor });
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'remotes' && implementation.type === AccessibleViewType.Help)!;
		const content = store.add(help.getProvider(instantiation)!).provideContent();
		assert.deepStrictEqual({
			runBehavior: content.includes('Configure Agent Run Behavior'),
			runBehaviorExplained: ['tasks you want to leave running', 'when available', 'If a Dev Tunnel is shared', 'Existing sessions are not moved'].every(explanation => content.includes(explanation)),
			removalActions: ['Remove Environment', 'Forget SSH Connection', 'Delete Dev Tunnel'].every(label => content.includes(label)),
			connectionFailures: ['a notification shows the error', 'Connect action shows a warning', 'select Connect to try again'].every(explanation => content.includes(explanation)),
			oldGroupSettings: content.includes('The Dev Tunnels group has an Open Dev Tunnels Settings action.'),
		}, { runBehavior: true, runBehaviorExplained: true, removalActions: true, connectionFailures: true, oldGroupSettings: false });
	});

	test('offers the open command in the Command Palette, Sessions overflow and Automations view options only with management, Environment picker, AI and remote gates', () => {
		const menuIds = [MenuId.CommandPalette, Menus.SidebarSessionsHeader, AgentsWindowMenus.AutomationsMoreActions];
		const items = menuIds.map(menu => MenuRegistry.getMenuItems(menu).filter(isIMenuItem).filter(item => item.command.id === OPEN_REMOTES_EDITOR_COMMAND_ID));
		const enabled: Record<string, boolean> = {
			[ChatContextKeys.enabled.key]: true,
			[`config.${RemoteAgentHostsEnabledSettingId}`]: true,
			[`config.${ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING}`]: true,
			[`config.${ENVIRONMENT_PICKER_SETTING}`]: true,
		};
		const scenarios = [
			enabled,
			...Object.keys(enabled).map(key => ({ ...enabled, [key]: false })),
			{ ...enabled, [IsPhoneLayoutContext.key]: true },
			{},
		];
		assert.deepStrictEqual({
			counts: items.map(entries => entries.length),
			titles: items.map(entries => {
				const title = entries[0]?.command.title;
				return typeof title === 'string' ? title : title?.value;
			}),
			groups: items.slice(1).map(entries => entries[0]?.group),
			visibility: scenarios.map(values => items.map(entries => entries[0]?.when?.evaluate({
				getValue: <T extends ContextKeyValue>(key: string) => values[key] as T | undefined,
			}))),
		}, {
			counts: [1, 1, 1],
			titles: ['Manage Remote Environments', 'Manage Remote Environments', 'Manage Remote Environments'],
			groups: ['2_manage', '4_manage'],
			visibility: [[true, true, true], [false, false, false], [false, false, false], [false, false, false], [false, false, false], [true, false, true], [false, false, false]],
		});
	});

	suite('This Computer with sharing method descriptions (treatment arm)', () => {
		const createDescribedEditor = (settings: Record<string, unknown> = {}) => createEditor({
			[REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING]: true,
			[GitHubEnvironmentsEnabledSettingId]: true,
			...settings,
		});
		const options = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.remotes-this-computer-options > .monaco-button')];
		const option = (container: HTMLElement, method: string) => container.querySelector<HTMLElement>(`.remotes-this-computer-options > [data-sharing-method="${method}"]`)!;
		const invitation = 'Share this computer to use its agents and folders from your other devices.';
		/** Records what screen readers are alerted to from now on. */
		const recordAlerts = () => {
			const host = dom.append(document.body, dom.$('div'));
			setARIAContainer(host);
			store.add(toDisposable(() => {
				// Later alerts must not go to the removed container.
				setARIAContainer(document.body);
				host.remove();
			}));
			return () => [...host.querySelectorAll('.monaco-alert')].map(region => region.textContent).filter(text => !!text);
		};
		const read = (container: HTMLElement) => {
			const failure = container.querySelector<HTMLElement>('.remotes-this-computer-failure')!;
			return {
				selected: options(container).find(button => button.getAttribute('aria-checked') === 'true')?.dataset.sharingMethod,
				status: container.querySelector('.remotes-this-computer-status')?.textContent,
				failure: failure.hidden ? undefined : [...failure.querySelectorAll('p')].map(paragraph => paragraph.textContent),
			};
		};

		test('describes each connection method and applies the chosen one right away', async () => {
			const { editor, container, input, instantiation, tunnel } = createDescribedEditor();
			const release = new DeferredPromise<void>();
			const commands: string[] = [];
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					commands.push(id);
					await release.p;
					tunnel.fireStatus({ type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false });
					return undefined;
				},
			});
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			container.style.width = '900px';
			const section = container.querySelector<HTMLElement>('.remotes-this-computer')!;
			const off = option(container, 'off');
			off.focus();
			off.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true, cancelable: true }));
			const before = {
				...read(container),
				name: section.querySelector('.remotes-this-computer-name')?.textContent,
				label: section.querySelector('.remotes-this-computer-label')?.textContent,
				labelsOptions: section.querySelector('.remotes-this-computer-options')?.getAttribute('aria-labelledby') === section.querySelector('.remotes-this-computer-label')?.id,
				options: options(container).map(button => [...button.children].map(child => child.textContent)),
				optionNames: options(container).map(button => button.getAttribute('aria-label')),
				arrowKeyFocus: dom.getActiveElement()?.getAttribute('data-sharing-method'),
				commands: commands.length,
			};
			const heights = [section.offsetHeight];
			option(container, 'devTunnel').click();
			await timeout(0);
			const starting = read(container);
			heights.push(section.offsetHeight);
			await release.complete();
			await timeout(0);
			heights.push(section.offsetHeight);
			assert.deepStrictEqual({ before, starting, after: read(container), steadyHeight: heights.every(height => height === heights[0]), commands, accessible: editor.getAccessibilityContent().split('\n\n')[0] }, {
				before: {
					selected: 'off', status: invitation, failure: undefined, name: 'my-workstation',
					label: 'Access from your other devices', labelsOptions: true,
					options: [['Off', 'Only this computer'], ['GitHub Environment', 'VS Code, browser, and Copilot apps'], ['Dev Tunnel', 'VS Code and browser']],
					optionNames: ['Off: Only this computer', 'GitHub Environment: VS Code, browser, and Copilot apps', 'Dev Tunnel: VS Code and browser'],
					arrowKeyFocus: 'githubEnvironment',
					commands: 0,
				},
				starting: { selected: 'devTunnel', status: 'Starting sharing via Dev Tunnel...', failure: undefined },
				after: { selected: 'devTunnel', status: 'Sharing as my-workstation. On another device, sign in with the same account and choose my-workstation.', failure: undefined },
				steadyHeight: true,
				commands: [TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID],
				accessible: [
					'This computer',
					'Sharing name: my-workstation',
					'Access from your other devices',
					'Off: Only this computer',
					'GitHub Environment: VS Code, browser, and Copilot apps',
					'Dev Tunnel: VS Code and browser (selected)',
					'Sharing as my-workstation. On another device, sign in with the same account and choose my-workstation.',
				].join('\n'),
			});
		});

		test('a failed change shows its error below the options with Try Again and Open Sharing Log', async () => {
			const { editor, container, input, instantiation, tunnel } = createDescribedEditor();
			const errors: unknown[] = [];
			const commands: string[] = [];
			let fail = true;
			instantiation.stub(INotificationService, 'error', (error: unknown) => { errors.push(error); });
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					commands.push(id);
					if (id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID) {
						if (fail) {
							throw new Error('Connection failed');
						}
						tunnel.fireStatus({ type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false });
					}
					return undefined;
				},
			});
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const emptyStatusTop = container.querySelector<HTMLElement>('.remotes-this-computer-status')!.getBoundingClientRect().top;
			const alerts = recordAlerts();
			option(container, 'devTunnel').click();
			await timeout(0);
			const failureElement = container.querySelector<HTMLElement>('.remotes-this-computer-failure')!;
			const failed = {
				...read(container),
				inPlaceOfStatus: Math.abs(failureElement.getBoundingClientRect().top - emptyStatusTop) < 1,
				describesOptions: container.querySelector('.remotes-this-computer-options')?.getAttribute('aria-describedby')?.split(' ').includes(failureElement.id),
				accessible: editor.getAccessibilityContent().includes('Sharing via Dev Tunnel didn\'t start.\nConnection failed'),
				// The notification reports the failure.
				alerts: alerts(),
			};
			const retry = failureElement.querySelector<HTMLElement>('.monaco-button')!;
			retry.click();
			await timeout(0);
			const retried = { ...read(container), focused: dom.getActiveElement()?.getAttribute('data-sharing-method') };
			failureElement.querySelector<HTMLElement>('.monaco-link')!.click();
			await timeout(0);
			fail = false;
			retry.click();
			await timeout(0);
			assert.deepStrictEqual({ failed, retried, recovered: read(container), commands, errors: errors.length }, {
				failed: { selected: 'off', status: '', failure: ['Sharing via Dev Tunnel didn\'t start.', 'Connection failed'], inPlaceOfStatus: true, describesOptions: true, accessible: true, alerts: [] },
				retried: { selected: 'off', status: '', failure: ['Sharing via Dev Tunnel didn\'t start.', 'Connection failed'], focused: 'devTunnel' },
				recovered: { selected: 'devTunnel', status: 'Sharing as my-workstation. On another device, sign in with the same account and choose my-workstation.', failure: undefined },
				commands: [TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID, TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID, 'workbench.action.closeModalEditor', RemoteTunnelCommandIds.showLog, TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID],
				errors: 2,
			});
		});

		for (const method of ['devTunnel', 'githubEnvironment'] as const) {
			test(`a ${method} start that completes without sharing shows and announces a failure`, async () => {
				const { editor, container, input, instantiation } = createDescribedEditor();
				instantiation.stub(ICommandService, {}, 'executeCommand', async () => undefined);
				await editor.setInput(input, undefined, {}, CancellationToken.None);
				await timeout(0);
				const alerts = recordAlerts();
				option(container, method).click();
				await timeout(0);
				const label = method === 'devTunnel' ? 'Dev Tunnel' : 'GitHub Environment';
				assert.deepStrictEqual({ ...read(container), alerts: alerts() }, {
					selected: 'off', status: '',
					failure: [`Sharing via ${label} didn't start.`, 'See the sharing log for details.'],
					alerts: [`Sharing via ${label} didn't start. See the sharing log for details.`],
				});
			});
		}

		test('a failed stop keeps its failure after reopening, opens the log of the connection method it stopped, and choosing Off again retries the withdrawal', async () => {
			const { editor, container, input, instantiation, sharing } = createDescribedEditor({ [AgentHostRemoteConnectionsSettingId]: 'githubEnvironment' });
			const commands: string[] = [];
			instantiation.stub(INotificationService, 'error', () => { });
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					commands.push(id);
					if (id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID) {
						// Withdrawing reports the environment as stopped before it fails.
						sharing.state.set('disabled', undefined);
						throw new Error('Withdrawal failed');
					}
					return undefined;
				},
			});
			sharing.state.set('enabled', undefined);
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'off').click();
			await timeout(0);
			const failed = read(container);
			// Open Sharing Log closes the modal editor.
			container.querySelector<HTMLElement>('.remotes-this-computer-failure .monaco-link')!.click();
			await timeout(0);
			editor.clearInput();
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const reopened = read(container);
			option(container, 'off').click();
			await timeout(0);
			assert.deepStrictEqual({ failed, reopened, retried: read(container), commands, withdrawals: sharing.enabledCalls }, {
				failed: { selected: 'off', status: '', failure: ['Sharing didn\'t stop.', 'Withdrawal failed'] },
				reopened: { selected: 'off', status: '', failure: ['Sharing didn\'t stop.', 'Withdrawal failed'] },
				retried: { selected: 'off', status: invitation, failure: undefined },
				commands: [TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID, 'workbench.action.closeModalEditor', showWindowLogActionId],
				withdrawals: [false],
			});
		});

		test('a Dev Tunnel that doesn\'t stop while switching to GitHub Environment opens the Dev Tunnel log and is stopped again by Try Again', async () => {
			const { editor, container, input, instantiation, tunnel, sharing } = createDescribedEditor();
			const commands: string[] = [];
			let stops = 0;
			instantiation.stub(INotificationService, 'error', () => { });
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					commands.push(id);
					if (id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID) {
						sharing.state.set('enabled', undefined);
					}
					return undefined;
				},
			});
			tunnel.stopTunnel = async () => {
				if (++stops === 1) {
					throw new Error('The tunnel did not stop');
				}
			};
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'githubEnvironment').click();
			await timeout(0);
			const failed = read(container);
			container.querySelector<HTMLElement>('.remotes-this-computer-failure .monaco-link')!.click();
			await timeout(0);
			container.querySelector<HTMLElement>('.remotes-this-computer-failure .monaco-button')!.click();
			await timeout(0);
			assert.deepStrictEqual({ failed, retried: read(container), stops, commands }, {
				failed: { selected: 'off', status: '', failure: ['Sharing via GitHub Environment didn\'t start.', 'The tunnel did not stop'] },
				retried: { selected: 'githubEnvironment', status: 'Sharing as My Workstation (Code - OSS). On another device, sign in with the same GitHub account and choose My Workstation (Code - OSS).', failure: undefined },
				stops: 2,
				commands: ['workbench.action.closeModalEditor', RemoteTunnelCommandIds.showLog, TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID],
			});
		});

		test('a Dev Tunnel that doesn\'t stop when sharing the configured GitHub Environment opens the Dev Tunnel log', async () => {
			const { editor, container, input, instantiation } = createDescribedEditor({ [AgentHostRemoteConnectionsSettingId]: 'githubEnvironment' });
			const commands: string[] = [];
			instantiation.stub(ICommandService, {}, 'executeCommand', async (id: string) => {
				commands.push(id);
				return id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID ? { failureReason: 'stopDevTunnel' } : undefined;
			});
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'githubEnvironment').click();
			await timeout(0);
			const failed = read(container);
			container.querySelector<HTMLElement>('.remotes-this-computer-failure .monaco-link')!.click();
			await timeout(0);
			assert.deepStrictEqual({ failed, commands }, {
				failed: { selected: 'off', status: '', failure: ['Sharing via GitHub Environment didn\'t start.', 'Couldn\'t change sharing. Check your settings and try again.'] },
				commands: [TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID, 'workbench.action.closeModalEditor', RemoteTunnelCommandIds.showLog],
			});
		});

		test('a connection method that can\'t be saved keeps the Dev Tunnel sharing', async () => {
			const { editor, container, input, instantiation, tunnel, configuration } = createDescribedEditor();
			let stops = 0;
			instantiation.stub(INotificationService, 'error', () => { });
			configuration.updateValue = async () => { throw new Error('Unable to write settings'); };
			tunnel.stopTunnel = async () => { stops++; };
			tunnel.fireStatus({ type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false });
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'githubEnvironment').click();
			await timeout(0);
			assert.deepStrictEqual({ ...read(container), stops }, {
				selected: 'devTunnel',
				status: 'Sharing as my-workstation. On another device, sign in with the same account and choose my-workstation.',
				failure: ['Sharing via GitHub Environment didn\'t start.', 'Unable to write settings'],
				stops: 0,
			});
		});

		test('choosing Off retries a failed withdrawal even when newer choices were queued meanwhile', async () => {
			const { editor, container, input, instantiation, sharing } = createDescribedEditor({ [AgentHostRemoteConnectionsSettingId]: 'githubEnvironment' });
			const release = new DeferredPromise<void>();
			instantiation.stub(INotificationService, 'error', () => { });
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					if (id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID) {
						// Withdrawing reports the environment as stopped before it fails.
						sharing.state.set('disabled', undefined);
						await release.p;
						throw new Error('Withdrawal failed');
					}
					return undefined;
				},
			});
			sharing.state.set('enabled', undefined);
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'off').click();
			await timeout(0);
			// Dev Tunnel is skipped, because Off is chosen again before it is applied.
			option(container, 'devTunnel').click();
			option(container, 'off').click();
			await release.complete();
			await timeout(0);
			assert.deepStrictEqual({ ...read(container), withdrawals: sharing.enabledCalls }, { selected: 'off', status: invitation, failure: undefined, withdrawals: [false] });
		});

		test('choosing Off while a Dev Tunnel shares also retries a failed GitHub Environment withdrawal', async () => {
			const { editor, container, input, instantiation, sharing, tunnel } = createDescribedEditor({ [AgentHostRemoteConnectionsSettingId]: 'githubEnvironment' });
			let toggles = 0;
			instantiation.stub(INotificationService, 'error', () => { });
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					if (id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID) {
						switch (++toggles) {
							case 1:
								// Withdrawing reports the environment as stopped before it fails.
								sharing.state.set('disabled', undefined);
								throw new Error('Withdrawal failed');
							case 2:
								tunnel.fireStatus({ type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false });
								break;
							default:
								tunnel.fireStatus({ type: 'disconnected' });
						}
					}
					return undefined;
				},
			});
			sharing.state.set('enabled', undefined);
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'off').click();
			await timeout(0);
			option(container, 'devTunnel').click();
			await timeout(0);
			const tunnelShared = read(container);
			option(container, 'off').click();
			await timeout(0);
			assert.deepStrictEqual({ tunnelShared, stopped: read(container), withdrawals: sharing.enabledCalls }, {
				tunnelShared: { selected: 'devTunnel', status: 'Sharing as my-workstation. On another device, sign in with the same account and choose my-workstation.', failure: undefined },
				stopped: { selected: 'off', status: invitation, failure: undefined },
				withdrawals: [false],
			});
		});

		test('a canceled sign-in keeps sharing off without a failure', async () => {
			const { editor, container, input, instantiation, configuration } = createDescribedEditor();
			instantiation.stub(ICommandService, {}, 'executeCommand', async () => 'canceled');
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			option(container, 'devTunnel').click();
			await timeout(0);
			assert.deepStrictEqual({ ...read(container), name: configuration.getValue(CONFIGURATION_KEY_HOST_NAME) }, { selected: 'off', status: invitation, failure: undefined, name: undefined });
		});

		test('the pencil renames the sharing name', async () => {
			const { editor, container, input, instantiation, tunnel, configuration } = createDescribedEditor();
			const prompts: (IInputOptions | undefined)[] = [];
			configuration.updateValue = async (key, value) => {
				await configuration.setUserConfiguration(key, value);
				if (key === CONFIGURATION_KEY_HOST_NAME && typeof value === 'string') {
					tunnel.name = value;
				}
			};
			instantiation.stub(IQuickInputService, {
				input: async options => {
					prompts.push(options);
					return 'renamed-computer';
				}
			});
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const actions = container.querySelector<HTMLElement>('.remotes-this-computer-actions')!;
			const labels = [...actions.querySelectorAll('.action-label')].map(action => action.getAttribute('aria-label'));
			actions.querySelector<HTMLElement>('.action-label')!.click();
			await timeout(0);
			assert.deepStrictEqual({
				labels,
				prompt: prompts.map(prompt => ({ title: prompt?.title, value: prompt?.value })),
				name: container.querySelector('.remotes-this-computer-name')?.textContent,
			}, {
				labels: ['Rename Sharing Name'],
				prompt: [{ title: 'Rename Tunnel', value: 'my-workstation' }],
				name: 'renamed-computer',
			});
		});

		test('explains a policy-disabled GitHub Environments option and offers the managed setting', async () => {
			const { editor, container, input, instantiation, configuration } = createDescribedEditor();
			await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
			const inspect = configuration.inspect.bind(configuration);
			configuration.inspect = <T>(key: string) => key === GitHubEnvironmentsEnabledSettingId ? { ...inspect<T>(key), policyValue: false as T } : inspect<T>(key);
			const opened: unknown[] = [];
			instantiation.stub(IPreferencesService, { openSettings: async (options: unknown) => { opened.push(options); return undefined; } });
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const policy = container.querySelector<HTMLElement>('.remotes-this-computer-policy')!;
			const link = policy.querySelector<HTMLElement>('.monaco-link')!;
			link.focus();
			link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			assert.deepStrictEqual({
				visible: !policy.hidden,
				text: policy.textContent,
				describesOptions: container.querySelector('.remotes-this-computer-options')?.getAttribute('aria-describedby') === policy.id,
				githubDisabled: option(container, 'githubEnvironment').getAttribute('aria-disabled'),
				opened,
				accessible: editor.getAccessibilityContent().includes('GitHub Environments is disabled by your organization. Contact your administrator.'),
			}, {
				visible: true,
				text: 'GitHub Environments is disabled by your organization. Contact your administrator. View Setting',
				describesOptions: true,
				githubDisabled: 'true',
				opened: [{ query: `@id:${GitHubEnvironmentsEnabledSettingId}` }],
				accessible: true,
			});
		});

		test('offers Dev Tunnel only when the product configures Remote Tunnel Access, and invites sharing only with a method to choose', async () => {
			const render = async (settings: Record<string, unknown>) => {
				const { editor, container, input, instantiation } = createDescribedEditor(settings);
				instantiation.stub(IProductService, { ...TestProductService, tunnelApplicationConfig: undefined });
				await editor.setInput(input, undefined, {}, CancellationToken.None);
				await timeout(0);
				return { options: options(container).map(button => button.dataset.sharingMethod), status: read(container).status };
			};
			assert.deepStrictEqual([await render({}), await render({ [GitHubEnvironmentsEnabledSettingId]: false })], [
				{ options: ['off', 'githubEnvironment'], status: invitation },
				{ options: ['off'], status: '' },
			]);
		});

		test('keeps the connection methods on one row when wide and stacks them when narrow', async () => {
			const { editor, container, input } = createDescribedEditor();
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const observe = (width: number) => {
				container.style.width = `${width}px`;
				editor.layout(new dom.Dimension(width, 600));
				const section = container.querySelector<HTMLElement>('.remotes-this-computer')!.getBoundingClientRect();
				const bounds = options(container).map(button => button.getBoundingClientRect());
				return {
					oneRow: bounds.every(rect => Math.abs(rect.top - bounds[0].top) < 1),
					stacked: bounds.every((rect, index) => index === 0 || rect.top >= bounds[index - 1].bottom && Math.abs(rect.left - bounds[0].left) < 1),
					fits: bounds.every(rect => rect.left >= section.left - 1 && rect.right <= section.right + 1),
				};
			};
			assert.deepStrictEqual([900, 360].map(observe), [
				{ oneRow: true, stacked: false, fits: true },
				{ oneRow: false, stacked: true, fits: true },
			]);
		});
	});

	suite('segmented This Computer (sharing method descriptions control arm)', () => {
		const createControlEditor = () => createEditor({ [REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING]: false });

		test('shows how this computer is shared and turns on the chosen connection method', async () => {
			const { editor, container, input, instantiation, tunnel, configuration } = createControlEditor();
			await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, true);
			const commands: string[] = [];
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					commands.push(id);
					tunnel.fireStatus({ type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false });
					return undefined;
				},
			});
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const section = container.querySelector<HTMLElement>('.remotes-segmented-this-computer')!;
			const options = () => [...section.querySelectorAll<HTMLElement>('.monaco-custom-radio > .monaco-button')];
			const read = () => ({
				name: section.querySelector('.remotes-segmented-this-computer-name')?.textContent,
				options: options().map(button => button.getAttribute('aria-checked') === 'true' ? `${button.textContent} (selected)` : button.textContent),
				status: section.querySelector('.remotes-segmented-this-computer-status')?.textContent,
			});
			const before = read();
			options()[2].click();
			await timeout(0);
			assert.deepStrictEqual({ before, after: read(), commands, describedSection: !!container.querySelector('.remotes-this-computer'), accessible: editor.getAccessibilityContent().split('\n\n')[0], optionNames: options().map(button => button.getAttribute('aria-label')) }, {
				before: { name: 'my-workstation', options: ['Off (selected)', 'GitHub Environments', 'Dev Tunnels'], status: 'Remote connections are off.' },
				after: { name: 'my-workstation', options: ['Off', 'GitHub Environments', 'Dev Tunnels (selected)'], status: 'Remote connections are on via Dev Tunnels.' },
				commands: [TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID],
				describedSection: false,
				accessible: 'This computer\nSharing name: my-workstation\nRemote connections are on via Dev Tunnels.\nLocal sessions run directly here. Sharing lets you use this computer\'s agents and folders from your other devices. Files and tools stay here.\nLearn More: https://aka.ms/vscode-agent-environments',
				optionNames: [
					'Off: Sharing through this app is off. Agent tasks keep running on this computer.',
					'GitHub Environments: Connect from VS Code, the browser-based Agents window, or supported Copilot clients. Make this computer discoverable through your GitHub account.',
					'Dev Tunnels: Connect from VS Code or the browser-based Agents window.',
				],
			});
		});

		test('applies a method chosen while another is still being applied', async () => {
			const { editor, container, input, instantiation, tunnel } = createControlEditor();
			const connected: TunnelStatus = { type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false };
			let sharing = false;
			let release = new DeferredPromise<void>();
			const commands: string[] = [];
			instantiation.stub(ICommandService, {
				executeCommand: async (id: string) => {
					commands.push(id);
					await release.p;
					sharing = !sharing;
					tunnel.fireStatus(sharing ? connected : { type: 'disconnected' });
					return undefined;
				},
			});
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const section = container.querySelector<HTMLElement>('.remotes-segmented-this-computer')!;
			const options = () => [...section.querySelectorAll<HTMLElement>('.monaco-custom-radio > .monaco-button')];
			const option = (label: string) => options().find(button => button.textContent === label)!;
			const selected = () => options().find(button => button.getAttribute('aria-checked') === 'true')?.textContent;
			const status = () => section.querySelector('.remotes-segmented-this-computer-status')?.textContent;
			option('Dev Tunnels').click();
			await timeout(0);
			await release.complete();
			release = new DeferredPromise<void>();
			await timeout(0);
			const on = { selected: selected(), status: status() };
			option('Off').click();
			await timeout(0);
			// Choose Dev Tunnels again before turning it off has finished.
			option('Dev Tunnels').click();
			await timeout(0);
			const pending = { selected: selected(), commands: commands.length };
			await release.complete();
			release = new DeferredPromise<void>();
			await timeout(0);
			await release.complete();
			await timeout(0);
			assert.deepStrictEqual({ on, pending, final: { selected: selected(), status: status(), commands: commands.length } }, {
				on: { selected: 'Dev Tunnels', status: 'Remote connections are on via Dev Tunnels.' },
				pending: { selected: 'Dev Tunnels', commands: 2 },
				final: { selected: 'Dev Tunnels', status: 'Remote connections are on via Dev Tunnels.', commands: 3 },
			});
		});

		test('explains a policy-disabled GitHub Environments option and offers the managed setting', async () => {
			const { editor, container, input, instantiation, configuration } = createControlEditor();
			await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, false);
			const inspect = configuration.inspect.bind(configuration);
			configuration.inspect = <T>(key: string) => key === GitHubEnvironmentsEnabledSettingId ? { ...inspect<T>(key), policyValue: false as T } : inspect<T>(key);
			const opened: unknown[] = [];
			instantiation.stub(IPreferencesService, { openSettings: async (options: unknown) => { opened.push(options); return undefined; } });
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const section = container.querySelector<HTMLElement>('.remotes-segmented-this-computer')!;
			const policy = section.querySelector<HTMLElement>('.remotes-segmented-this-computer-policy')!;
			const radio = section.querySelector<HTMLElement>('.monaco-custom-radio')!;
			const github = [...radio.querySelectorAll<HTMLElement>('.monaco-button')].find(button => button.textContent === 'GitHub Environments')!;
			const link = policy.querySelector<HTMLElement>('.monaco-link')!;
			link.focus();
			link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
			assert.deepStrictEqual({
				visible: !policy.hidden,
				text: policy.textContent,
				describes: radio.getAttribute('aria-describedby') === policy.id,
				githubDisabled: github.getAttribute('aria-disabled'),
				linkFocusable: link.tabIndex,
				opened,
				accessible: editor.getAccessibilityContent().includes('GitHub Environments is disabled by your organization. Contact your administrator.'),
			}, {
				visible: true,
				text: 'GitHub Environments is disabled by your organization. Contact your administrator. View Setting',
				describes: true,
				githubDisabled: 'true',
				linkFocusable: 0,
				opened: [{ query: `@id:${GitHubEnvironmentsEnabledSettingId}` }],
				accessible: true,
			});
		});

		test('switches between the segmented control and the described methods when the setting changes', async () => {
			const { editor, container, input, configuration, instantiation } = createControlEditor();
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const isVisibleEditor = (pane: RemotesEditor): pane is RemotesEditor & IVisibleEditorPane => pane.input !== undefined;
			assert.ok(isVisibleEditor(editor));
			instantiation.stub(IEditorService, { activeEditorPane: editor });
			const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'remotes' && implementation.type === AccessibleViewType.Help)!;
			const read = () => {
				const content = store.add(help.getProvider(instantiation)!).provideContent();
				return {
					segmented: container.querySelectorAll('.remotes-segmented-this-computer').length,
					described: container.querySelectorAll('.remotes-this-computer').length,
					help: { allowConnections: content.includes('Allow Connections Here'), accessFromOtherDevices: content.includes('Access from your other devices'), encryption: content.includes('encrypted') },
				};
			};
			const setDescribeMethods = async (enabled: boolean) => {
				await configuration.setUserConfiguration(REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING, enabled);
				configuration.onDidChangeConfigurationEmitter.fire({
					source: ConfigurationTarget.USER, affectedKeys: new Set([REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING]),
					change: { keys: [REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING], overrides: [] },
					affectsConfiguration: key => key === REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING,
				});
				await timeout(0);
			};
			const control = read();
			await setDescribeMethods(true);
			const treatment = read();
			await setDescribeMethods(false);
			assert.deepStrictEqual({ control, treatment, restored: read() }, {
				control: { segmented: 1, described: 0, help: { allowConnections: true, accessFromOtherDevices: false, encryption: false } },
				treatment: { segmented: 0, described: 1, help: { allowConnections: false, accessFromOtherDevices: true, encryption: false } },
				restored: { segmented: 1, described: 0, help: { allowConnections: true, accessFromOtherDevices: false, encryption: false } },
			});
		});
	});

	test('logs the sharing method descriptions experiment trigger in every arm once the editor shows its content', async () => {
		const describeMethods = `config.${REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING}`;
		const open = async (settings: Record<string, unknown>) => {
			const { editor, input, instantiation, telemetry } = createEditor(settings);
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			const editorTriggers = [...telemetry.triggers];
			const isVisibleEditor = (pane: RemotesEditor): pane is RemotesEditor & IVisibleEditorPane => pane.input !== undefined;
			assert.ok(isVisibleEditor(editor));
			instantiation.stub(IEditorService, { activeEditorPane: editor });
			const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'remotes' && implementation.type === AccessibleViewType.Help)!;
			store.add(help.getProvider(instantiation)!).provideContent();
			return { editor: editorTriggers, withHelp: telemetry.triggers };
		};
		assert.deepStrictEqual({
			segmented: await open({ [REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING]: false }),
			described: await open({ [REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING]: true }),
			editorDisabled: (await open({ [RemoteAgentHostsEnabledSettingId]: false })).editor,
		}, {
			segmented: { editor: [describeMethods], withHelp: [describeMethods] },
			described: { editor: [describeMethods], withHelp: [describeMethods] },
			editorDisabled: [],
		});
	});

	for (const describeMethods of [false, true]) {
		test(`shares through a switch while only GitHub environments are offered, which a shared Dev Tunnel turns on, and keeps focus as the methods return (described: ${describeMethods})`, async () => {
			const { editor, container, input, instantiation, tunnel, telemetry, configuration, sharing } = createEditor({
				[REMOTE_ENVIRONMENTS_SHARING_METHOD_DESCRIPTIONS_SETTING]: describeMethods,
				[GitHubEnvironmentsEnabledSettingId]: true,
				[RemoteConnectionsOfferDevTunnelSettingId]: false,
			});
			instantiation.stub(ICommandService, {}, 'executeCommand', async (id: string) => {
				if (id === TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID) {
					sharing.state.set('enabled', undefined);
				}
				return undefined;
			});
			// Assigned by the experiment rather than set by the user.
			const inspect = configuration.inspect.bind(configuration);
			configuration.inspect = <T>(key: string) => key === RemoteConnectionsOfferDevTunnelSettingId ? { ...inspect<T>(key), userValue: undefined, userLocalValue: undefined } : inspect<T>(key);
			tunnel.fireStatus({ type: 'connected', info: { tunnelName: 'my-workstation', isAttached: false }, serviceInstallFailed: false });
			// The editor pane is still hidden.
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			await timeout(0);
			const sharingSwitch = container.querySelector<HTMLElement>(describeMethods ? '.remotes-this-computer-switch .monaco-switch' : '.remotes-segmented-this-computer .monaco-switch')!;
			const radio = container.querySelector<HTMLElement>('.monaco-custom-radio')!;
			const options = () => [...radio.querySelectorAll<HTMLElement>('.monaco-button')];
			const segmentedMethods: Record<string, string> = { 'Off': 'off', 'GitHub Environments': 'githubEnvironment', 'Dev Tunnels': 'devTunnel' };
			const method = (button: HTMLElement | undefined) => button && (button.dataset.sharingMethod ?? segmentedMethods[button.textContent ?? '']);
			const switchShown = describeMethods ? container.querySelector<HTMLElement>('.remotes-this-computer-switch')! : sharingSwitch;
			const switchLabel = container.querySelector<HTMLElement>(`[id="${sharingSwitch.getAttribute('aria-labelledby')}"]`)!;
			// The segmented section explains the switch only in its hover and to screen readers, as it does its options.
			const switchDescription = describeMethods ? container.querySelector<HTMLElement>('.remotes-this-computer-switch-description')! : undefined;
			const read = () => radio.style.display === 'none' ? {
				switch: sharingSwitch.getAttribute('aria-checked'),
				label: switchLabel.textContent,
				description: switchDescription ? switchDescription.hidden ? undefined : switchDescription.textContent : sharingSwitch.getAttribute('aria-description'),
				focused: dom.isActiveElement(sharingSwitch),
				triggered: telemetry.triggers.includes(`config.${RemoteConnectionsOfferDevTunnelSettingId}`),
			} : {
				switchShown: switchShown.style.display !== 'none',
				descriptionShown: !!switchDescription && !switchDescription.hidden && switchShown.style.display !== 'none',
				options: options().map(method).join(', '),
				focused: method(options().find(button => dom.isActiveElement(button))),
			};
			const sharedDevTunnel = read();
			sharingSwitch.focus();
			// Another window stops sharing through the Dev Tunnel.
			tunnel.fireStatus({ type: 'disconnected' });
			const stopped = read();
			const stoppedStatus = container.querySelector('.remotes-this-computer-status')?.textContent;
			editor.setVisible(true);
			const shown = read();
			sharingSwitch.click();
			await timeout(0);
			const sharingEnvironment = { ...read(), accessible: editor.getAccessibilityContent().split('\n\n')[0].split('\n').slice(2, 4) };
			await configuration.setUserConfiguration(RemoteConnectionsOfferDevTunnelSettingId, true);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([RemoteConnectionsOfferDevTunnelSettingId]),
				change: { keys: [RemoteConnectionsOfferDevTunnelSettingId], overrides: [] },
				affectsConfiguration: key => key === RemoteConnectionsOfferDevTunnelSettingId,
			});
			const githubDetail = 'Share as a GitHub environment. Connect from VS Code, the browser-based Agents window, or supported Copilot clients.';
			const devTunnelDetail = 'Shared through a Dev Tunnel. Turning this off stops it. Turning it on again shares as a GitHub environment.';
			const label = 'Access from your other devices';
			assert.deepStrictEqual({ sharedDevTunnel, stopped, stoppedStatus, shown, sharingEnvironment, methods: read() }, {
				sharedDevTunnel: { switch: 'true', label, description: devTunnelDetail, focused: false, triggered: false },
				stopped: { switch: 'false', label, description: githubDetail, focused: true, triggered: false },
				// Only the described section has a status line.
				stoppedStatus: describeMethods ? 'Turn on to use this computer\'s agents and folders from your other devices.' : undefined,
				shown: { switch: 'false', label, description: githubDetail, focused: true, triggered: true },
				sharingEnvironment: {
					switch: 'true', label, description: githubDetail, focused: true, triggered: true,
					accessible: [describeMethods ? 'Access from your other devices: On' : 'Remote connections are on via GitHub Environments.', githubDetail],
				},
				methods: { switchShown: false, descriptionShown: false, options: 'off, githubEnvironment, devTunnel', focused: 'githubEnvironment' },
			});
		});
	}

	test('shows This Computer above Other environments', async () => {
		const { editor, container, input } = createEditor();
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const read = () => ({
			hidden: container.querySelector<HTMLElement>('.remotes-editor-this-computer')?.hidden,
			sections: container.querySelectorAll('.remotes-editor-this-computer > section').length,
			heading: container.querySelector<HTMLElement>('.remotes-heading:not([hidden])')?.textContent,
			region: container.querySelector('.remotes-widget[role="region"]')?.getAttribute('aria-labelledby') === container.querySelector('.remotes-heading-title')?.id,
			accessible: editor.getAccessibilityContent().startsWith('This computer'),
			accessibleHeading: editor.getAccessibilityContent().includes('\n\nOther environments\n'),
		});
		const opened = read();
		editor.clearInput();
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const shown = { hidden: false, sections: 1, heading: 'Other environments', region: true, accessible: true, accessibleHeading: true };
		assert.deepStrictEqual({ opened, reopened: read() }, { opened: shown, reopened: shown });
	});

	test('loads only while visible and cancels discovery when hidden or cleared', async () => {
		const { editor, model, container, input } = createEditor();
		model.pendingRefresh = new DeferredPromise<readonly RemoteKind[]>();
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		const hiddenRefreshes = model.refreshTokens.length;
		editor.setVisible(true);
		editor.focus();
		const focused = dom.getActiveElement()?.getAttribute('aria-label');
		editor.setVisible(false);
		const canceledWhenHidden = model.refreshTokens[0].isCancellationRequested;
		editor.setVisible(true);
		editor.clearInput();
		await model.pendingRefresh.complete([]);
		await timeout(0);
		assert.deepStrictEqual({
			hiddenRefreshes, focused, canceledWhenHidden,
			canceledWhenCleared: model.refreshTokens[1].isCancellationRequested,
			disposed: model.disposed,
			widgets: container.querySelectorAll('.remotes-widget, .remotes-editor-this-computer > section').length,
			customizationEditors: container.querySelectorAll('.ai-customization-management-editor').length,
		}, {
			hiddenRefreshes: 0, focused: 'Search environments', canceledWhenHidden: true,
			canceledWhenCleared: true, disposed: true, widgets: 0, customizationEditors: 0,
		});
	});

	test('disposes the widget when remote hosts are disabled', async () => {
		const { editor, model, container, input, configuration } = createEditor();
		container.style.height = '600px';
		await editor.setInput(input, undefined, {}, CancellationToken.None);
		editor.setVisible(true);
		await configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false);
		configuration.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([RemoteAgentHostsEnabledSettingId]),
			change: { keys: [RemoteAgentHostsEnabledSettingId], overrides: [] },
			affectsConfiguration: key => key === RemoteAgentHostsEnabledSettingId,
		});
		const message = container.querySelector<HTMLElement>('.remotes-editor-disabled')!;
		assert.deepStrictEqual({
			disposed: model.disposed,
			widgets: container.querySelectorAll('.remotes-widget').length,
			disabled: !message.hidden,
			inView: message.getBoundingClientRect().bottom <= container.getBoundingClientRect().bottom,
			text: editor.getAccessibilityContent(),
		}, { disposed: true, widgets: 0, disabled: true, inView: true, text: 'Remote agent hosts are disabled.' });
	});

	for (const setting of [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING]) {
		test(`disposes an open management widget when ${setting} is disabled`, async () => {
			const { editor, model, container, input, configuration } = createEditor();
			model.pendingRefresh = new DeferredPromise<readonly RemoteKind[]>();
			await editor.setInput(input, undefined, {}, CancellationToken.None);
			editor.setVisible(true);
			await configuration.setUserConfiguration(setting, false);
			configuration.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER, affectedKeys: new Set([setting]),
				change: { keys: [setting], overrides: [] },
				affectsConfiguration: key => key === setting,
			});
			await model.pendingRefresh.complete([]);
			assert.deepStrictEqual({
				disposed: model.disposed, canceled: model.refreshTokens[0].isCancellationRequested,
				widgets: container.querySelectorAll('.remotes-widget').length, message: editor.getAccessibilityContent(),
			}, { disposed: true, canceled: true, widgets: 0, message: setting === ENVIRONMENT_PICKER_SETTING ? 'The environment picker is disabled.' : 'Remote Environments management is disabled.' });
		});
	}

	test('Manage uses shared modal sizing and routes through the editor service without constructing the Customizations editor', async () => {
		const { instantiation, configuration } = createEditor();
		instantiation.stub(IChatEntitlementService, { sentiment: { hidden: false } });
		const opened: { type: string; options: IEditorOptions | undefined }[] = [];
		instantiation.stub(IEditorService, 'openEditor', async (input: RemotesEditorInput, options?: IEditorOptions) => {
			assert.ok(input instanceof RemotesEditorInput);
			store.add(input);
			opened.push({ type: input.typeId, options });
			return undefined;
		});
		const command = CommandsRegistry.getCommand(OPEN_REMOTES_EDITOR_COMMAND_ID)!;
		await instantiation.invokeFunction(accessor => command.handler(accessor));
		await configuration.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, false);
		await assert.rejects(async () => instantiation.invokeFunction(accessor => command.handler(accessor)), /management is disabled/);
		await configuration.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, true);
		await configuration.setUserConfiguration(ENVIRONMENT_PICKER_SETTING, false);
		await assert.rejects(async () => instantiation.invokeFunction(accessor => command.handler(accessor)), /environment picker is disabled/i);
		await configuration.setUserConfiguration(ENVIRONMENT_PICKER_SETTING, true);
		await configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, false);
		await assert.rejects(async () => instantiation.invokeFunction(accessor => command.handler(accessor)), /disabled/);
		await configuration.setUserConfiguration(RemoteAgentHostsEnabledSettingId, true);
		instantiation.stub(IChatEntitlementService, { sentiment: { hidden: true } });
		await assert.rejects(async () => instantiation.invokeFunction(accessor => command.handler(accessor)), /disabled/);
		assert.deepStrictEqual(opened, [{ type: 'sessions.input.remotes', options: { pinned: true } }]);
	});

	test('Connect discovers whether a Dev Tunnel needs a sign-in and discovers again after signing in, but connects other remotes and tunnels whose discovery failed as before', async () => {
		const instantiation = workbenchInstantiationService(undefined, store);
		const command = CommandsRegistry.getCommand(CONNECT_REMOTE_COMMAND_ID)!;
		const tunnel: ICustomizationRemote = { id: 'tunnel:abc', kind: 'tunnel', name: 'Workstation', detail: 'abc (usw2)', canRemove: true, availability: 'pending', connectionStatus: RemoteAgentHostConnectionStatus.disconnected };
		const ssh: ICustomizationRemote = { id: 'ssh:build', kind: 'ssh', name: 'Build server', detail: 'build.example.com', canRemove: true, availability: 'unknown', connectionStatus: RemoteAgentHostConnectionStatus.disconnected };
		const connect = async (id: string, discovery: 'signedOut' | 'failed') => {
			const calls: string[] = [];
			const model = store.add(new class extends TestRemotesModel {
				signedIn = false;
				override async refresh(_token: CancellationToken, _progress?: unknown, kinds?: readonly RemoteKind[]): Promise<readonly RemoteKind[]> {
					calls.push(`refresh ${kinds?.join(', ') ?? 'all'}`);
					// A signed-out window learns that tunnels need a sign-in only from discovery; a network failure reports no sign-in.
					const requiresTunnelSignIn = discovery === 'signedOut' && !this.signedIn;
					this.remotes.set([{ ...tunnel, availability: 'unknown', ...(requiresTunnelSignIn ? { requiresTunnelSignIn } : {}) }, ssh], undefined);
					return this.signedIn ? [] : ['tunnel'];
				}
				override async signInToTunnels(): Promise<void> {
					calls.push('signIn');
					this.signedIn = true;
				}
				override async setConnected(id: string, connected: boolean): Promise<void> {
					calls.push(`setConnected ${id} ${connected}${this.remotes.get().find(remote => remote.id === id)?.requiresTunnelSignIn ? ' while signed out' : ''}`);
				}
			}());
			model.remotes.set([tunnel, ssh], undefined);
			instantiation.stubInstance(RemotesModel, model);
			const found = await instantiation.invokeFunction(accessor => command.handler(accessor, `agenthost-${agentHostAuthority(id)}`));
			return { found, calls, disposed: model.disposed };
		};
		assert.deepStrictEqual({
			signedOutTunnel: await connect('tunnel:abc', 'signedOut'),
			tunnelDiscoveryFailed: await connect('tunnel:abc', 'failed'),
			ssh: await connect('ssh:build', 'signedOut'),
		}, {
			signedOutTunnel: { found: true, calls: ['refresh tunnel', 'signIn', 'refresh tunnel', 'setConnected tunnel:abc true'], disposed: true },
			tunnelDiscoveryFailed: { found: true, calls: ['refresh tunnel', 'setConnected tunnel:abc true'], disposed: true },
			ssh: { found: true, calls: ['setConnected ssh:build true'], disposed: true },
		});
	});
});
