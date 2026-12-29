/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { restore, stub } from 'sinon';
import * as dom from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Action } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { equals } from '../../../../../base/common/objects.js';
import { Emitter } from '../../../../../base/common/event.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue, transaction } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationChangeEvent, IConfigurationOverrides, IConfigurationService, IConfigurationUpdateOverrides } from '../../../../../platform/configuration/common/configuration.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IListAccessibilityProvider } from '../../../../../base/browser/ui/list/listWidget.js';
import { IActionWidgetDropdownAction } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IActionViewItemService, NullActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { TestExperimentConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AgentHostRemoteConnectionsBackend, AgentHostRemoteConnectionsSettingId, GitHubEnvironmentSharingError, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService, isGitHubEnvironmentBackend } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { type GitHubEnvironmentsHostPolicyState } from '../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import { getConnectionDiagnosticError } from '../../../../../platform/agentHost/common/connectionDiagnostics.js';
import { FileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullHoverService } from '../../../../../platform/hover/test/browser/nullHoverService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IInputOptions, IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { CONFIGURATION_KEY_HOST_NAME, INACTIVE_TUNNEL_MODE, IRemoteTunnelService, type ActiveTunnelMode, type TunnelMode, type TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { RemoteConnectionsActionViewItem, ToggleRemoteConnectionsActionViewItem } from '../../electron-browser/toggleRemoteConnectionsActionViewItem.js';
import { getRemoteTunnelAccessState, RemoteConnectionsCompactMenuSettingId, RemoteConnectionsOfferDevTunnelSettingId, RemoteConnectionsSharing, RemoteConnectionsShowConnectedDevicesSettingId, RemoteConnectionsState } from '../../electron-browser/remoteConnectionsSharing.js';
import { executeToggleRemoteConnections, TUNNEL_HOST_SHARING_KEY, TunnelHostContribution } from '../../electron-browser/tunnelHost.contribution.js';
import { IRemoteTunnelStartOptions, promptToRenameRemoteTunnel, RemoteTunnelCommandIds } from '../../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { TestTelemetryService } from '../../../../../platform/telemetry/test/common/testTelemetryService.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { ActionListItemKind, ActionListWidget, IActionListItem, IActionListItemInlineToggle, IActionListOptions } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IPreferencesService } from '../../../../services/preferences/common/preferences.js';
import { IOpenerService, OpenOptions } from '../../../../../platform/opener/common/opener.js';
import { NullOpenerService } from '../../../../../platform/opener/test/common/nullOpenerService.js';
import { COPILOT_COMMUNICATION_SUPPORT_URL_KEY, IManagedSettingsService, NullManagedSettingsService } from '../../../../../platform/policy/common/copilotManagedSettings.js';
import { ManagedSettingValue } from '../../../../../base/common/policy.js';
import { URI } from '../../../../../base/common/uri.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';

class TestRemoteTunnelService extends mock<IRemoteTunnelService>() {
	stops = 0;
	name = 'test-tunnel';
	mode: TunnelMode = INACTIVE_TUNNEL_MODE;
	status: TunnelStatus = { type: 'disconnected' };
	private readonly _onDidChangeMode = new Emitter<TunnelMode>();
	override readonly onDidChangeMode = this._onDidChangeMode.event;
	private readonly _onDidChangeTunnelStatus = new Emitter<TunnelStatus>();
	override readonly onDidChangeTunnelStatus = this._onDidChangeTunnelStatus.event;
	private readonly _initialMode = new DeferredPromise<TunnelMode>();
	private readonly _initialStatus = new DeferredPromise<TunnelStatus>();
	private _deferInitialState = false;
	/** Returned by the next {@link getMode}, like a snapshot read just before another window changed the mode. */
	staleMode: TunnelMode | undefined;

	override getMode(): Promise<TunnelMode> {
		const stale = this.staleMode;
		this.staleMode = undefined;
		return this._deferInitialState ? this._initialMode.p : Promise.resolve(stale ?? this.mode);
	}

	override getTunnelStatus(): Promise<TunnelStatus> {
		return this._deferInitialState ? this._initialStatus.p : Promise.resolve(this.status);
	}

	override async getTunnelName(): Promise<string> {
		return this.name;
	}

	override async stopTunnel(): Promise<void> {
		this.stops++;
		this.fireMode(INACTIVE_TUNNEL_MODE);
		this.fireStatus({ type: 'disconnected' });
	}

	override async startTunnel(mode: ActiveTunnelMode): Promise<TunnelStatus> {
		this.fireMode(mode);
		return this.status;
	}

	override async promoteSecondaryTunnel(): Promise<TunnelMode> {
		if (this.mode.active && this.mode.secondary) {
			this.fireMode({ ...this.mode, secondary: false });
		}
		return this.mode;
	}

	deferInitialState(): void {
		this._deferInitialState = true;
	}

	completeInitialState(mode: TunnelMode, status: TunnelStatus): void {
		this._initialMode.complete(mode);
		this._initialStatus.complete(status);
	}

	fireMode(mode: TunnelMode): void {
		this.mode = mode;
		this._onDidChangeMode.fire(mode);
	}

	fireStatus(status: TunnelStatus): void {
		this.status = status;
		this._onDidChangeTunnelStatus.fire(status);
	}

	dispose(): void {
		this._onDidChangeMode.dispose();
		this._onDidChangeTunnelStatus.dispose();
	}
}

class TestMissionControlSharingService extends mock<IMissionControlSharingService>() {
	override readonly state = observableValue<'disabled' | 'connecting' | 'enabled'>(this, 'disabled');
	override readonly enabled = observableValue<boolean>(this, false);
	override readonly nextToDevTunnel = observableValue<boolean>(this, false);
	override readonly environmentName = observableValue<string | undefined>(this, undefined);
	readonly calls: boolean[] = [];

	override async setEnvironmentName(name: string): Promise<void> {
		this.environmentName.set(name.trim(), undefined);
	}

	override async setEnabled(enabled: boolean, options?: { readonly nextToDevTunnel?: boolean }): Promise<void> {
		this.calls.push(enabled);
		transaction(tx => {
			this.enabled.set(enabled, tx);
			this.nextToDevTunnel.set(enabled && !!options?.nextToDevTunnel, tx);
			this.state.set(enabled ? 'enabled' : 'disabled', tx);
		});
	}
}

class TestCommandService extends mock<ICommandService>() {
	readonly commands: Array<{ id: string; args: unknown[] }> = [];

	override executeCommand<R = unknown>(id: string, ...args: unknown[]): Promise<R | undefined> {
		this.commands.push({ id, args });
		return Promise.resolve<R | undefined>(undefined);
	}
}

class TestQuickInputService extends mock<IQuickInputService>() {
	result: string | undefined;
	options: IInputOptions | undefined;

	override async input(options?: IInputOptions): Promise<string | undefined> {
		this.options = options;
		return this.result;
	}
}

class TestConfigurationService extends mock<IConfigurationService>() {
	readonly updates: Array<{ key: string; value: unknown; target: ConfigurationTarget | undefined }> = [];

	override updateValue(key: string, value: unknown): Promise<void>;
	override updateValue(key: string, value: unknown, target: ConfigurationTarget): Promise<void>;
	override updateValue(key: string, value: unknown, overrides: IConfigurationOverrides | IConfigurationUpdateOverrides): Promise<void>;
	override updateValue(key: string, value: unknown, targetOrOverrides?: ConfigurationTarget | IConfigurationOverrides | IConfigurationUpdateOverrides): Promise<void> {
		this.updates.push({ key, value, target: typeof targetOrOverrides === 'number' ? targetOrOverrides : undefined });
		return Promise.resolve();
	}
}

class TestRemoteConnectionsConfigurationService extends TestExperimentConfigurationService {
	private readonly _unread = new Map<string, unknown>();

	override async updateValue(key: string, value: unknown): Promise<void> {
		await this.setUserConfiguration(key, value);
		this.onDidChangeConfigurationEmitter.fire(new class extends mock<IConfigurationChangeEvent>() {
			override affectsConfiguration(section: string) { return section === key; }
		});
	}

	/** Like another window changing a setting, which this window reads when it reloads its configuration. */
	writeElsewhere(key: string, value: unknown): void {
		this._unread.set(key, value);
	}

	override async reloadConfiguration<T>(): Promise<T> {
		const unread = [...this._unread];
		this._unread.clear();
		for (const [key, value] of unread) {
			await this.updateValue(key, value);
		}
		return super.reloadConfiguration<T>();
	}
}

suite('RemoteConnectionsActionViewItem', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => restore());

	function fixture(backend: AgentHostRemoteConnectionsBackend = 'devTunnel', options: { quality?: IProductService['quality']; isChatInput?: boolean; precedingAction?: boolean; managementAction?: Action; compactMenu?: boolean; showConnectedDevices?: boolean; offerDevTunnel?: boolean; userSettings?: Record<string, unknown>; deferTunnelState?: boolean } = { quality: 'insider' }) {
		const instantiation = store.add(new TestInstantiationService());
		const hostPolicy = observableValue<GitHubEnvironmentsHostPolicyState | undefined>('hostPolicy', undefined);
		instantiation.stub(IMissionControlAvailabilityService, { hostPolicy });
		const entitlement = observableValue('entitlement', ChatEntitlement.Unknown);
		instantiation.stub(IChatEntitlementService, new class extends mock<IChatEntitlementService>() {
			override readonly entitlementObs = entitlement;
			override get entitlement() { return entitlement.get(); }
		}());
		const openSettings = stub().resolves(undefined);
		instantiation.stub(IPreferencesService, { openSettings });
		const configuration = new TestRemoteConnectionsConfigurationService({ [AgentHostRemoteConnectionsSettingId]: backend, [GitHubEnvironmentsEnabledSettingId]: true, [RemoteConnectionsCompactMenuSettingId]: options.compactMenu ?? false, [RemoteConnectionsShowConnectedDevicesSettingId]: options.showConnectedDevices ?? false, [RemoteConnectionsOfferDevTunnelSettingId]: options.offerDevTunnel ?? true }, options.userSettings);
		store.add(configuration.onDidChangeConfigurationEmitter);
		const update = stub(configuration, 'updateValue').callThrough();
		const remoteTunnel = store.add(new TestRemoteTunnelService());
		if (options.deferTunnelState) {
			remoteTunnel.deferInitialState();
		}
		const sharing = new TestMissionControlSharingService();
		store.add(configuration.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AgentHostRemoteConnectionsSettingId)) {
				// Like the sharing service, which keeps a GitHub environment shared next to the Dev Tunnel as GitHub Environments become the method.
				if (sharing.nextToDevTunnel.get() && isGitHubEnvironmentBackend(configuration.getValue<AgentHostRemoteConnectionsBackend>(AgentHostRemoteConnectionsSettingId) ?? 'devTunnel')) {
					sharing.nextToDevTunnel.set(false, undefined);
				} else {
					void sharing.setEnabled(false);
				}
			}
		}));
		const notifications = new TestNotificationService();
		let menuActions: readonly IActionWidgetDropdownAction[] = [];
		let menuItems: { label: string | undefined; detail: string | undefined; badge: string | undefined; role: string | undefined }[] = [];
		let menuToggles: IActionListItemInlineToggle[] = [];
		let menuUpdates = 0;
		let hideMenu: (() => void) | undefined;
		let listOptions: IActionListOptions | undefined;
		let menuAccessibility: Partial<IListAccessibilityProvider<IActionListItem<unknown>>> | undefined;
		const setMenuItems = (items: readonly IActionListItem<unknown>[]) => {
			menuActions = items.flatMap(item => {
				const action = item.item as IActionWidgetDropdownAction | undefined;
				return action ? [action] : [];
			});
			menuItems = items.map(item => ({ label: item.label, detail: item.detail, badge: item.badge, role: menuAccessibility?.getRole?.(item) }));
			menuToggles = items.flatMap(item => item.standaloneToggle ? [item.standaloneToggle] : []);
		};
		const actionWidget = new class extends mock<IActionWidgetService>() {
			override show: IActionWidgetService['show'] = (_user, _supportsPreview, items, delegate, _anchor, _container, _actionBarActions, accessibilityProvider, options) => {
				listOptions = options;
				menuAccessibility = accessibilityProvider;
				setMenuItems(items);
				hideMenu = () => delegate.onHide(true);
			};
			override updateItems: IActionWidgetService['updateItems'] = items => {
				menuUpdates++;
				setMenuItems(items);
			};
			override hide(): void {
				const onHide = hideMenu;
				hideMenu = undefined;
				onHide?.();
			}
		};
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(IRemoteTunnelService, remoteTunnel);
		instantiation.stub(IMissionControlSharingService, sharing);
		instantiation.stub(IHoverService, NullHoverService);
		const quickInput = new TestQuickInputService();
		instantiation.stub(IQuickInputService, quickInput);
		const remoteDeviceCount = observableValue('remoteDeviceCount', 0);
		instantiation.stub(IAgentHostService, new class extends mock<IAgentHostService>() {
			override readonly remoteDeviceCount = remoteDeviceCount;
			override async getMissionControlEnvironmentName() { return 'Test Machine (VS Code Insiders)'; }
		}());
		instantiation.stub(IProductService, new class extends mock<IProductService>() {
			override readonly quality = options.quality;
		}());
		instantiation.stub(IActionWidgetService, actionWidget);
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		const telemetry = new TestTelemetryService();
		instantiation.stub(ITelemetryService, telemetry);
		instantiation.stub(INotificationService, notifications);
		instantiation.stub(IActionViewItemService, new NullActionViewItemService());
		instantiation.stub(ILogService, store.add(new NullLogService()));
		const managedSettings: Record<string, ManagedSettingValue> = {};
		const managedSettingsChange = store.add(new Emitter<void>());
		instantiation.stub(IManagedSettingsService, new class extends NullManagedSettingsService {
			override readonly onDidChangeManagedSettings = managedSettingsChange.event;
			override getManagedSettingValue(key: string) { return managedSettings[key]; }
		}());
		const opened: { target: string; openExternal: boolean | undefined }[] = [];
		instantiation.stub(IOpenerService, new class extends mock<IOpenerService>() {
			override async open(target: string | URI, options?: OpenOptions) { opened.push({ target: target.toString(), openExternal: options?.openExternal }); return true; }
		}());
		const commands = new TestCommandService();
		const executeCommand = stub(commands, 'executeCommand').callsFake(async id => {
			if (id === RemoteTunnelCommandIds.turnOn) {
				remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
			} else if (id === RemoteTunnelCommandIds.turnOff) {
				await remoteTunnel.stopTunnel();
			}
			return undefined;
		});
		instantiation.stub(ICommandService, commands);
		store.add(instantiation.createInstance(TunnelHostContribution));

		const run = stub().callsFake(() => instantiation.invokeFunction(accessor => executeToggleRemoteConnections(accessor)));
		// Unlike `Action`, which discards its callback's result, menu actions return the command's toggle result.
		const action = store.add(new class extends Action {
			override run(): Promise<void> {
				return run();
			}
		}('test.toggleRemoteConnections', 'Toggle Remote Connections', undefined, true));
		const viewItem = store.add(instantiation.createInstance(RemoteConnectionsActionViewItem, action, options.isChatInput ?? false, { getManagementAction: () => options.managementAction }));
		const container = dom.append(document.body, dom.$('div'));
		store.add(toDisposable(() => container.remove()));
		const actionBar = store.add(new ActionBar(container, { actionViewItemProvider: candidate => candidate === action ? viewItem : undefined }));
		if (options.precedingAction) {
			actionBar.push(store.add(new Action('test.preceding', 'Preceding Action')));
		}
		actionBar.push(action);
		const primary = container.querySelector<HTMLElement>('.tunnel-host-toggle');
		const dropdown = primary;
		assert.ok(primary);
		const openMenu = () => {
			assert.ok(dropdown);
			dropdown.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
			return menuActions;
		};

		const selectMethodEvents = () => telemetry.events.filter(event => event.name === 'remoteConnections.selectMethod').map(event => event.data);
		const experimentTriggers = () => telemetry.events.filter(event => event.name === 'experimentTrigger').map(event => event.data);

		return { configuration, update, remoteTunnel, sharing, hostPolicy, entitlement, quickInput, notifications, executeCommand, run, action, viewItem, container, primary, dropdown, remoteDeviceCount, openMenu, closeMenu: () => actionWidget.hide(), menuActions: () => menuActions, menuItems: () => menuItems, menuToggles: () => menuToggles, menuUpdates: () => menuUpdates, listOptions: () => listOptions, instantiation, openSettings, managedSettings, opened, fireManagedSettingsChange: () => managedSettingsChange.fire(), isMenuOpen: () => !!hideMenu, selectMethodEvents, experimentTriggers };
	}

	test('shows the number of connected devices only while sharing', async () => {
		const { primary, sharing, configuration, remoteDeviceCount } = fixture('githubEnvironment', { quality: 'insider', showConnectedDevices: true });
		const badge = primary.querySelector<HTMLElement>('.tunnel-host-badge')!;
		const snapshot = () => ({ badge: badge.classList.contains('hidden') ? undefined : badge.textContent, label: primary.getAttribute('aria-label') });
		const states: ReturnType<typeof snapshot>[] = [];
		remoteDeviceCount.set(2, undefined);
		states.push(snapshot());
		await sharing.setEnabled(true);
		states.push(snapshot());
		remoteDeviceCount.set(1, undefined);
		states.push(snapshot());
		remoteDeviceCount.set(0, undefined);
		states.push(snapshot());
		remoteDeviceCount.set(3, undefined);
		await configuration.updateValue(RemoteConnectionsShowConnectedDevicesSettingId, false);
		states.push(snapshot());
		assert.deepStrictEqual({ states, badgeHiddenFromScreenReaders: badge.getAttribute('aria-hidden') }, {
			states: [
				{ badge: undefined, label: 'Remote Connections: Off' },
				{ badge: '2', label: 'Remote Connections via GitHub environment are enabled (2 devices connected)' },
				{ badge: '1', label: 'Remote Connections via GitHub environment are enabled (1 device connected)' },
				{ badge: undefined, label: 'Remote Connections via GitHub environment are enabled' },
				{ badge: undefined, label: 'Remote Connections via GitHub environment are enabled' },
			],
			badgeHiddenFromScreenReaders: 'true',
		});
	});

	for (const arm of [{ assigned: false }, { assigned: true }, { assigned: false, userConfigured: true }]) {
		test(`logs the connected devices experiment trigger once devices connect while sharing (${JSON.stringify(arm)})`, async () => {
			const { primary, sharing, remoteDeviceCount, experimentTriggers } = fixture('githubEnvironment', {
				quality: 'insider',
				showConnectedDevices: arm.assigned,
				userSettings: arm.userConfigured ? { [RemoteConnectionsShowConnectedDevicesSettingId]: true } : undefined,
			});
			const triggers: number[] = [];
			remoteDeviceCount.set(2, undefined);
			triggers.push(experimentTriggers().length);
			remoteDeviceCount.set(0, undefined);
			await sharing.setEnabled(true);
			triggers.push(experimentTriggers().length);
			remoteDeviceCount.set(1, undefined);
			remoteDeviceCount.set(2, undefined);
			const badge = primary.querySelector<HTMLElement>('.tunnel-host-badge')!;
			assert.deepStrictEqual({ triggers, after: experimentTriggers(), badge: badge.classList.contains('hidden') ? undefined : badge.textContent }, {
				triggers: [0, 0],
				after: arm.userConfigured ? [] : [{ treatmentName: `config.${RemoteConnectionsShowConnectedDevicesSettingId}` }],
				badge: arm.assigned || arm.userConfigured ? '2' : undefined,
			});
		});
	}

	test('shows explanatory second lines for each sharing method', () => {
		const { openMenu, menuItems } = fixture();
		openMenu();
		assert.deepStrictEqual(menuItems(), [
			{ label: 'Off', detail: 'Sharing through this app is off. Agent tasks keep running on this computer.', badge: undefined, role: 'menuitemcheckbox' },
			{ label: 'GitHub Environments', detail: 'Connect from VS Code, the browser-based Agents window, or supported Copilot clients. Make this computer discoverable through your GitHub account.', badge: undefined, role: 'menuitemcheckbox' },
			{ label: 'Dev Tunnels', detail: 'Connect from VS Code or the browser-based Agents window.', badge: undefined, role: 'menuitemcheckbox' },
		]);
	});

	test('connection methods do not add extra hovers', () => {
		const { openMenu } = fixture();
		assert.deepStrictEqual(openMenu().map(action => ({ id: action.id, hover: action.hover })), [
			{ id: 'remoteConnections.off', hover: undefined },
			{ id: 'remoteConnections.githubEnvironment', hover: undefined },
			{ id: 'remoteConnections.devTunnel', hover: undefined },
		]);
	});

	test('disabled availability hides GitHub Environments and rejects a stale menu action', async () => {
		const { configuration, openMenu, closeMenu, update, sharing, notifications } = fixture();
		const notificationError = stub(notifications, 'error');
		const staleAction = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		closeMenu();
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		await staleAction.run();
		assert.deepStrictEqual({
			actions: openMenu().map(action => action.id),
			updates: update.getCalls().map(call => call.args),
			sharing: sharing.calls,
			message: notificationError.firstCall?.args[0],
		}, {
			actions: ['remoteConnections.off', 'remoteConnections.devTunnel'],
			updates: [[GitHubEnvironmentsEnabledSettingId, false]],
			sharing: [],
			message: new Error('Sharing through GitHub Environments is disabled by your settings or your organization.'),
		});
	});

	test('policy-disabled GitHub Environments remain discoverable with an explanation', async () => {
		const { configuration, openMenu } = fixture();
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		stub(configuration, 'inspect').callThrough().withArgs(GitHubEnvironmentsEnabledSettingId).returns({ value: false, policyValue: false });
		const action = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		assert.deepStrictEqual({ enabled: action.enabled, detail: action.detail, icon: action.labelIcon }, {
			enabled: false,
			detail: 'Disabled by your organization. Contact your administrator to enable GitHub Environments.',
			icon: Codicon.briefcase,
		});
	});

	test('an unmet SSO requirement explains the disabled choice and rejects a stale action', async () => {
		const { hostPolicy, openMenu, sharing, update } = fixture();
		const stale = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		hostPolicy.set('requireSSOUnsatisfied', undefined);
		const action = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		await stale.run();
		assert.deepStrictEqual({ enabled: action.enabled, detail: action.detail, updates: update.callCount, sharing: sharing.calls }, {
			enabled: false,
			detail: 'Requires an account in an organization approved by your administrator to enable GitHub Environments.',
			updates: 0,
			sharing: [],
		});
	});

	test('an account without GitHub Copilot sees GitHub Environments disabled with a setup action, unless already sharing', async () => {
		const { entitlement, openMenu, closeMenu, listOptions, executeCommand, sharing, notifications, selectMethodEvents } = fixture('githubEnvironment');
		const notify = stub(notifications, 'error');
		const stale = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		closeMenu();
		entitlement.set(ChatEntitlement.Available, undefined);
		const action = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		const options = listOptions();
		await options?.footerAction?.run();
		await stale.run();
		closeMenu();
		sharing.state.set('enabled', undefined);
		const sharingAction = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		assert.deepStrictEqual({
			action: { enabled: action.enabled, detail: action.detail, icon: action.labelIcon },
			footer: { text: options?.footerText, id: options?.footerAction?.id },
			commands: executeCommand.args.filter(([id]) => id === 'workbench.action.chat.triggerSetup'),
			errors: notify.args,
			sharing: sharing.calls,
			events: selectMethodEvents(),
			whileSharing: { enabled: sharingAction.enabled, footer: listOptions()?.footerText },
		}, {
			action: { enabled: false, detail: 'Requires GitHub Copilot. Set up Copilot to enable GitHub Environments, or use Dev Tunnels.', icon: Codicon.copilot },
			footer: { text: 'GitHub Environments requires GitHub Copilot. Set Up Copilot', id: 'remoteConnections.setUpCopilot' },
			commands: [['workbench.action.chat.triggerSetup', undefined, { disableChatViewReveal: true }]],
			errors: [[new Error('Sharing through GitHub Environments requires GitHub Copilot. Set up Copilot or use a Dev Tunnel.')]],
			sharing: [],
			events: [{ source: 'titleBar', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'off', result: 'disabled', gitHubEnvironments: 'copilotRequired' }],
			whileSharing: { enabled: true, footer: undefined },
		});
	});

	test('the policy explanation and setting are keyboard reachable without activating sharing', async () => {
		const { configuration, openMenu, listOptions, instantiation, openSettings, sharing } = fixture();
		await timeout(0);
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		stub(configuration, 'inspect').callThrough().withArgs(GitHubEnvironmentsEnabledSettingId).returns({ value: false, policyValue: false });
		const actions = openMenu();
		instantiation.set(IOpenerService, NullOpenerService);
		const widget = store.add(instantiation.createInstance(
			ActionListWidget<IActionWidgetDropdownAction>,
			'testRemoteConnections', false,
			actions.map(action => ({ kind: ActionListItemKind.Action, label: action.label, disabled: !action.enabled, item: action })),
			{ onHide: () => { }, onSelect: () => assert.fail('Policy help must not select a connection method') },
			undefined,
			listOptions(),
		));
		document.body.appendChild(widget.domNode);
		widget.domNode.appendChild(widget.footerContainer!);
		store.add(toDisposable(() => widget.domNode.remove()));
		widget.layout(320, 200);
		widget.focus();
		const list = widget.domNode.querySelector<HTMLElement>('.monaco-list')!;
		const link = widget.footerContainer!.querySelector<HTMLElement>('.monaco-link')!;
		const key = (target: HTMLElement, key: string, keyCode: number, shiftKey = false) => target.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, shiftKey, bubbles: true, cancelable: true }));
		key(list, 'Tab', 9);
		const tabFocus = document.activeElement === link;
		key(link, 'Tab', 9, true);
		const shiftTabFocus = document.activeElement === list;
		key(list, 'Tab', 9);
		key(link, 'Enter', 13);
		assert.deepStrictEqual({
			tabFocus, shiftTabFocus,
			describedBy: list.getAttribute('aria-describedby')?.split(' ').includes(widget.footerContainer!.id),
			header: listOptions()?.headerText,
			explanation: widget.footerContainer?.textContent,
			opened: openSettings.args,
			sharing: sharing.calls,
		}, {
			tabFocus: true, shiftTabFocus: true, describedBy: true,
			header: 'Will be shared as: test-tunnel',
			explanation: 'GitHub Environments is disabled by your organization. Contact your administrator. View Setting',
			opened: [[{ query: `@id:${GitHubEnvironmentsEnabledSettingId}` }]],
			sharing: [],
		});
	});

	test('the policy explanation offers the organization support page instead of the setting when one is configured', async () => {
		const { configuration, openMenu, listOptions, managedSettings, opened, openSettings, sharing } = fixture();
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		stub(configuration, 'inspect').callThrough().withArgs(GitHubEnvironmentsEnabledSettingId).returns({ value: false, policyValue: false });
		managedSettings[COPILOT_COMMUNICATION_SUPPORT_URL_KEY] = 'https://example.com/copilot-help';
		openMenu();
		const options = listOptions();
		await options?.footerAction?.run();
		assert.deepStrictEqual({
			footer: options?.footerText,
			action: { id: options?.footerAction?.id, tooltip: options?.footerAction?.tooltip },
			opened,
			openSettings: openSettings.callCount,
			sharing: sharing.calls,
		}, {
			footer: 'GitHub Environments is disabled by your organization. Contact Admin',
			action: { id: 'remoteConnections.organizationSupport', tooltip: 'Opens your organization\'s help page (example.com)' },
			opened: [{ target: 'https://example.com/copilot-help', openExternal: true }],
			openSettings: 0,
			sharing: [],
		});
	});

	test('closes the open policy menu when the organization support URL changes, but not for other managed settings', async () => {
		const { configuration, openMenu, managedSettings, fireManagedSettingsChange, isMenuOpen } = fixture();
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		stub(configuration, 'inspect').callThrough().withArgs(GitHubEnvironmentsEnabledSettingId).returns({ value: false, policyValue: false });
		openMenu();
		fireManagedSettingsChange();
		const afterUnrelatedChange = isMenuOpen();
		managedSettings[COPILOT_COMMUNICATION_SUPPORT_URL_KEY] = 'https://example.com/copilot-help';
		fireManagedSettingsChange();
		assert.deepStrictEqual({ afterUnrelatedChange, afterUrlChange: isMenuOpen() }, { afterUnrelatedChange: true, afterUrlChange: false });
	});

	test('shows distinct method icons, including for Off', () => {
		const { openMenu } = fixture();
		assert.deepStrictEqual(openMenu().map(action => ({ id: action.id, icon: action.labelIcon?.id })), [
			{ id: 'remoteConnections.off', icon: 'circle-slash' },
			{ id: 'remoteConnections.githubEnvironment', icon: 'github' },
			{ id: 'remoteConnections.devTunnel', icon: 'radio-tower' },
		]);
	});

	test('offers a separate management entry after the connection methods when provided', async () => {
		const manage = stub().resolves(undefined);
		const managementAction = store.add(new Action('test.manage', 'Manage Remote Environments...', undefined, true, manage));
		const { openMenu, menuItems, sharing, executeCommand } = fixture('devTunnel', { quality: 'insider', managementAction });
		const actions = openMenu();
		await actions.find(action => action.id === 'test.manage')!.run();
		assert.deepStrictEqual({
			items: menuItems().map(item => item.label),
			management: actions.filter(action => action.id === 'test.manage').map(action => ({ category: action.category?.label, icon: action.labelIcon?.id, checked: action.checked })),
			managed: manage.callCount,
			sharing: sharing.calls,
			commands: executeCommand.callCount,
		}, {
			items: ['Off', 'GitHub Environments', 'Dev Tunnels', '', 'Manage Remote Environments...'],
			management: [{ category: 'management', icon: Codicon.settingsGear.id, checked: undefined }],
			managed: 1,
			sharing: [],
			commands: 0,
		});
	});

	for (const compactMenu of [false, true]) {
		test(`logs the compact menu experiment trigger once when the menu opens (compact: ${compactMenu})`, () => {
			const { openMenu, closeMenu, experimentTriggers } = fixture('devTunnel', { quality: 'insider', compactMenu });
			const compactTriggers = () => experimentTriggers().filter(trigger => equals(trigger, { treatmentName: `config.${RemoteConnectionsCompactMenuSettingId}` }));
			const beforeOpen = compactTriggers();
			openMenu();
			closeMenu();
			openMenu();
			assert.deepStrictEqual({ beforeOpen, afterOpen: compactTriggers() }, {
				beforeOpen: [],
				afterOpen: [{ treatmentName: `config.${RemoteConnectionsCompactMenuSettingId}` }],
			});
		});
	}

	for (const arm of [{ offerDevTunnel: true }, { offerDevTunnel: false }, { offerDevTunnel: true, userValue: false }, { offerDevTunnel: false, isChatInput: true }]) {
		test(`offers a choice of methods including Dev Tunnels, or a switch where GitHub Environments can be chosen (${JSON.stringify(arm)})`, async () => {
			const open = async (scenario: 'off' | 'sharingDevTunnel' | 'switchedFromDevTunnel' | 'policyDisabled' | 'unavailable') => {
				const { openMenu, closeMenu, menuToggles, listOptions, remoteTunnel, configuration, experimentTriggers } = fixture('devTunnel', {
					quality: 'insider',
					isChatInput: arm.isChatInput,
					offerDevTunnel: arm.offerDevTunnel,
					userSettings: arm.userValue === undefined ? undefined : { [RemoteConnectionsOfferDevTunnelSettingId]: arm.userValue },
				});
				// Sharing through a Dev Tunnel reads as off until its state loads.
				await timeout(0);
				if (scenario === 'sharingDevTunnel' || scenario === 'switchedFromDevTunnel') {
					remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
				}
				if (scenario === 'switchedFromDevTunnel') {
					const githubEnvironment = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment');
					if (githubEnvironment) {
						await githubEnvironment.run();
					} else {
						// Turning the switch off stops the Dev Tunnel, turning it on again shares as a GitHub environment.
						await menuToggles()[0].onChange(false);
						closeMenu();
						openMenu();
						await menuToggles()[0].onChange(true);
					}
					closeMenu();
				} else if (scenario === 'policyDisabled') {
					await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
					stub(configuration, 'inspect').callThrough().withArgs(GitHubEnvironmentsEnabledSettingId).returns({ value: false, policyValue: false });
				} else if (scenario === 'unavailable') {
					await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
				}
				const methods = openMenu().map(action => action.id.replace('remoteConnections.', '')).join(', ');
				const toggles = menuToggles().map(toggle => toggle.checked ? ' [on]' : ' [off]').join('');
				const triggered = experimentTriggers().some(trigger => equals(trigger, { treatmentName: `config.${RemoteConnectionsOfferDevTunnelSettingId}` }));
				return `${methods}${toggles}${triggered ? ' (triggered)' : ''} | ${listOptions()?.headerText}`;
			};
			// The Chat input in editor windows isn't part of the experiment.
			const offered = arm.isChatInput || (arm.userValue ?? arm.offerDevTunnel);
			const trigger = arm.userValue === undefined && !arm.isChatInput ? ' (triggered)' : '';
			assert.deepStrictEqual({
				off: await open('off'),
				sharingDevTunnel: await open('sharingDevTunnel'),
				switchedFromDevTunnel: await open('switchedFromDevTunnel'),
				policyDisabled: await open('policyDisabled'),
				unavailable: await open('unavailable'),
			}, offered ? {
				off: `off, githubEnvironment, devTunnel${trigger} | Will be shared as: test-tunnel`,
				sharingDevTunnel: `off, githubEnvironment, devTunnel${trigger} | Shared as Dev Tunnel: tunnel`,
				switchedFromDevTunnel: `off, githubEnvironment, devTunnel${trigger} | Registered as GitHub environment: Test Machine (VS Code Insiders)`,
				policyDisabled: 'off, githubEnvironment, devTunnel | Will be shared as: test-tunnel',
				unavailable: 'off, devTunnel | Will be shared as: test-tunnel',
			} : {
				off: `sharing [off]${trigger} | Sharing name: Test Machine (VS Code Insiders)`,
				sharingDevTunnel: `sharing [on]${trigger} | Sharing name: tunnel`,
				switchedFromDevTunnel: `sharing [on]${trigger} | Sharing name: Test Machine (VS Code Insiders)`,
				policyDisabled: 'off, githubEnvironment, devTunnel | Will be shared as: test-tunnel',
				unavailable: 'off, devTunnel | Will be shared as: test-tunnel',
			});
		});
	}

	test('the sharing switch names a Dev Tunnel that shares this computer, stops it and shares as a GitHub environment while the menu stays open', async () => {
		const { openMenu, menuActions, menuItems, menuToggles, menuUpdates, isMenuOpen, remoteTunnel, sharing, selectMethodEvents } = fixture('devTunnel', { quality: 'insider', offerDevTunnel: false });
		await timeout(0);
		remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
		const row = () => {
			const action = menuActions()[0];
			return { item: menuItems()[0], checked: menuToggles()[0].checked, description: action.ariaDescription, hoverMatches: action.hover?.content === action.ariaDescription };
		};
		openMenu();
		const devTunnel = row();
		await menuToggles()[0].onChange(false);
		// Stopping the Dev Tunnel changes the sharing name, so the open menu closes.
		const devTunnelStopped = { open: isMenuOpen(), tunnel: remoteTunnel.status.type };
		openMenu();
		const off = row();
		await menuToggles()[0].onChange(true);
		const on = { ...row(), open: isMenuOpen(), updates: menuUpdates(), sharing: sharing.enabled.get() };
		await menuToggles()[0].onChange(false);
		const offAgain = { checked: row().checked, open: isMenuOpen(), updates: menuUpdates(), sharing: sharing.enabled.get() };
		assert.deepStrictEqual({ devTunnel, devTunnelStopped, off, on, offAgain, events: selectMethodEvents() }, {
			devTunnel: {
				item: { label: 'Access from Your Devices', detail: undefined, badge: undefined, role: 'menuitem' },
				checked: true,
				description: 'Shared through a Dev Tunnel. Turning this off stops it. Turning it on again shares as a GitHub environment.',
				hoverMatches: true,
			},
			devTunnelStopped: { open: false, tunnel: 'disconnected' },
			off: {
				item: { label: 'Access from Your Devices', detail: undefined, badge: undefined, role: 'menuitem' },
				checked: false,
				description: 'Share as a GitHub environment. Connect from VS Code, the browser-based Agents window, or supported Copilot clients.',
				hoverMatches: true,
			},
			on: {
				item: { label: 'Access from Your Devices', detail: undefined, badge: undefined, role: 'menuitem' },
				checked: true,
				description: 'Share as a GitHub environment. Connect from VS Code, the browser-based Agents window, or supported Copilot clients.',
				hoverMatches: true,
				open: true,
				updates: 1,
				sharing: true,
			},
			offAgain: { checked: false, open: true, updates: 2, sharing: false },
			events: [
				{ source: 'titleBar', method: 'off', previousMethod: 'devTunnel', activeMethod: 'off', result: 'applied', gitHubEnvironments: 'enabled' },
				{ source: 'titleBar', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'githubEnvironment', result: 'applied', gitHubEnvironments: 'enabled' },
				{ source: 'titleBar', method: 'off', previousMethod: 'githubEnvironment', activeMethod: 'off', result: 'applied', gitHubEnvironments: 'enabled' },
			],
		});
	});

	for (const offerDevTunnel of [true, false]) {
		test(`logs the experiment trigger as the menu opens and keeps it open as the Dev Tunnel state loads (offerDevTunnel: ${offerDevTunnel})`, async () => {
			const { openMenu, isMenuOpen, experimentTriggers } = fixture('devTunnel', { quality: 'insider', offerDevTunnel });
			const methods = openMenu().map(action => action.id.replace('remoteConnections.', '')).join(', ');
			const triggers = () => experimentTriggers().filter(trigger => equals(trigger, { treatmentName: `config.${RemoteConnectionsOfferDevTunnelSettingId}` })).length;
			const loading = { methods, triggers: triggers() };
			await timeout(0);
			assert.deepStrictEqual({ loading, loaded: { open: isMenuOpen(), triggers: triggers() } }, {
				loading: { methods: offerDevTunnel ? 'off, githubEnvironment, devTunnel' : 'sharing', triggers: 1 },
				loaded: { open: true, triggers: 1 },
			});
		});
	}

	test('checks a running Dev Tunnel that finishes loading while the method menu is open', async () => {
		const { openMenu, menuActions, menuUpdates, isMenuOpen, remoteTunnel } = fixture('devTunnel', { quality: 'insider', deferTunnelState: true });
		const checked = () => menuActions().filter(action => action.checked).map(action => action.id);
		openMenu();
		const loading = checked();
		remoteTunnel.completeInitialState(
			{ active: true, asService: false, session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' } },
			{ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false },
		);
		await timeout(0);
		assert.deepStrictEqual({ loading, loaded: checked(), open: isMenuOpen(), updates: menuUpdates() }, {
			loading: ['remoteConnections.off'],
			loaded: ['remoteConnections.devTunnel'],
			open: true,
			updates: 1,
		});
	});

	test('closes the menu without logging the experiment trigger when GitHub Environments is enabled while it is open', async () => {
		const { openMenu, isMenuOpen, configuration, experimentTriggers } = fixture('devTunnel', { quality: 'insider', offerDevTunnel: false });
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		await timeout(0);
		openMenu();
		const opened = isMenuOpen();
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, true);
		const triggers = experimentTriggers().filter(trigger => equals(trigger, { treatmentName: `config.${RemoteConnectionsOfferDevTunnelSettingId}` })).length;
		assert.deepStrictEqual({ opened, open: isMenuOpen(), triggers }, { opened: true, open: false, triggers: 0 });
	});

	test('the compact menu shows single-line choices with explanations on hover and as accessible descriptions when it next opens', async () => {
		const { configuration, openMenu, closeMenu, menuItems, listOptions } = fixture();
		openMenu();
		const control = { labels: menuItems().map(item => item.label), wrap: listOptions()?.wrapDetails };
		closeMenu();
		await configuration.updateValue(RemoteConnectionsCompactMenuSettingId, true);
		const actions = openMenu();
		assert.deepStrictEqual({
			control,
			items: menuItems(),
			methods: actions.map(action => ({ id: action.id, icon: action.labelIcon?.id, description: action.ariaDescription, hoverMatches: action.hover?.content === action.ariaDescription })),
			wrap: listOptions()?.wrapDetails,
		}, {
			control: { labels: ['Off', 'GitHub Environments', 'Dev Tunnels'], wrap: true },
			items: [
				{ label: 'Off', detail: undefined, badge: undefined, role: 'menuitemcheckbox' },
				{ label: 'GitHub Environment', detail: undefined, badge: undefined, role: 'menuitemcheckbox' },
				{ label: 'Dev Tunnel', detail: undefined, badge: undefined, role: 'menuitemcheckbox' },
			],
			methods: [
				{ id: 'remoteConnections.off', icon: undefined, description: 'Sharing through this app is off. Agent tasks keep running on this computer.', hoverMatches: true },
				{ id: 'remoteConnections.githubEnvironment', icon: undefined, description: 'Connect from VS Code, the browser-based Agents window, or supported Copilot clients. Make this computer discoverable through your GitHub account.', hoverMatches: true },
				{ id: 'remoteConnections.devTunnel', icon: undefined, description: 'Connect from VS Code or the browser-based Agents window.', hoverMatches: true },
			],
			wrap: false,
		});
	});

	test('the compact menu keeps the policy indicator and explains the restriction on hover', async () => {
		const { configuration, openMenu } = fixture('devTunnel', { quality: 'insider', compactMenu: true });
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		stub(configuration, 'inspect').callThrough().withArgs(GitHubEnvironmentsEnabledSettingId).returns({ value: false, policyValue: false });
		const action = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		assert.deepStrictEqual({ enabled: action.enabled, detail: action.detail, description: action.ariaDescription, hover: action.hover?.content, icon: action.labelIcon }, {
			enabled: false,
			detail: undefined,
			description: 'Disabled by your organization. Contact your administrator to enable GitHub Environments.',
			hover: 'Disabled by your organization. Contact your administrator to enable GitHub Environments.',
			icon: Codicon.briefcase,
		});
	});

	test('the compact menu describes the management entry on hover instead of showing its icon', () => {
		const managementAction = store.add(new Action('test.manage', 'Manage Remote Environments...', undefined, true, async () => { }));
		managementAction.tooltip = 'Add, connect, and manage remote environments';
		const { openMenu } = fixture('devTunnel', { quality: 'insider', managementAction, compactMenu: true });
		assert.deepStrictEqual(openMenu().filter(action => action.id === 'test.manage').map(action => ({ icon: action.labelIcon?.id, hover: action.hover?.content, description: action.ariaDescription })), [
			{ icon: undefined, hover: managementAction.tooltip, description: managementAction.tooltip },
		]);
	});

	test('keeps the single titlebar button in the toolbar roving tab order', () => {
		const { primary, dropdown, viewItem } = fixture('devTunnel', { quality: 'insider', precedingAction: true });
		assert.ok(dropdown);
		const tabStops = () => ({ primary: primary.tabIndex, dropdown: dropdown.tabIndex });
		const states = [tabStops()];
		viewItem.setFocusable(true);
		states.push(tabStops());
		viewItem.blur();
		states.push(tabStops());
		assert.deepStrictEqual(states, [
			{ primary: -1, dropdown: -1 },
			{ primary: 0, dropdown: 0 },
			{ primary: -1, dropdown: -1 },
		]);
	});

	for (const quality of ['insider', 'stable', 'exploration', undefined] as const) {
		test(`keeps chat controls tabbable after another toolbar action: ${quality ?? 'OSS'}`, () => {
			const { primary, dropdown, viewItem, action } = fixture('devTunnel', { quality, isChatInput: true, precedingAction: true });
			const tabStops = () => ({ primary: primary.tabIndex, dropdown: dropdown?.tabIndex });
			const states = [tabStops()];
			viewItem.focus();
			primary.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 39, bubbles: true }));
			viewItem.blur();
			states.push(tabStops());
			viewItem.setFocusable(false);
			states.push(tabStops());
			action.enabled = false;
			states.push(tabStops());
			action.enabled = true;
			states.push(tabStops());
			assert.deepStrictEqual(states, [
				{ primary: 0, dropdown: 0 },
				{ primary: 0, dropdown: 0 },
				{ primary: 0, dropdown: 0 },
				{ primary: -1, dropdown: -1 },
				{ primary: 0, dropdown: 0 },
			]);
		});

		test(`shows the dropdown on every quality: ${quality ?? 'OSS'}`, () => {
			const { container, primary, dropdown, viewItem, run, update } = fixture('devTunnel', { quality });
			viewItem.focus(true);
			const focusMatchesQuality = document.activeElement === dropdown;
			primary.click();
			viewItem.blur();
			viewItem.setFocusable(false);
			const disabledTabIndex = primary.tabIndex;
			viewItem.setFocusable(true);
			assert.deepStrictEqual({
				dropdownVisible: dropdown !== null,
				buttons: container.querySelectorAll('[role="button"]').length,
				focusMatchesQuality,
				disabledTabIndex,
				enabledTabIndex: primary.tabIndex,
				toggles: run.callCount,
				updates: update.callCount,
			}, {
				dropdownVisible: true,
				buttons: 1,
				focusMatchesQuality: true,
				disabledTabIndex: -1,
				enabledTabIndex: 0,
				toggles: 0,
				updates: 0,
			});
		});
	}

	for (const backend of ['devTunnel', 'githubEnvironment', 'missionControl'] as const) {
		test(`shows Off for disabled ${backend} without enabling sharing`, async () => {
			const { openMenu, update, run, sharing } = fixture(backend);
			const actions = openMenu();
			assert.deepStrictEqual({
				methods: actions.map(action => ({ label: action.label, checked: action.checked })),
				updates: update.callCount,
				toggles: run.callCount,
				sharing: sharing.calls,
			}, {
				methods: [
					{ label: 'Off', checked: true },
					{ label: 'GitHub Environments', checked: false },
					{ label: 'Dev Tunnels', checked: false },
				],
				updates: 0,
				toggles: 0,
				sharing: [],
			});
		});

		test(`selecting the current ${backend} method leaves sharing unchanged`, async () => {
			const { openMenu, update, sharing, remoteTunnel, run } = fixture(backend);
			if (backend === 'devTunnel') {
				remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
			} else {
				sharing.state.set('enabled', undefined);
			}
			await openMenu().find(action => action.checked)!.run();
			assert.deepStrictEqual({ updates: update.callCount, toggles: run.callCount, sharing: sharing.calls }, {
				updates: 0, toggles: 0, sharing: [],
			});
		});

		test(`selecting the remembered ${backend} method enables sharing`, async () => {
			const { openMenu, closeMenu, update, run, sharing, remoteTunnel } = fixture(backend);
			await openMenu().find(action => action.id === (backend === 'devTunnel' ? 'remoteConnections.devTunnel' : 'remoteConnections.githubEnvironment'))!.run();
			closeMenu();
			assert.deepStrictEqual({
				checked: openMenu().map(action => action.checked),
				updates: update.callCount,
				toggles: run.callCount,
				sharing: sharing.state.get(),
				tunnel: remoteTunnel.status.type,
			}, {
				checked: [false, backend !== 'devTunnel', backend === 'devTunnel'],
				updates: 0, toggles: 1,
				sharing: backend === 'devTunnel' ? 'disabled' : 'enabled',
				tunnel: backend === 'devTunnel' ? 'connected' : 'disconnected',
			});
		});

		for (const state of ['connecting', 'enabled'] as const) {
			test(`Off stops ${state} ${backend} sharing and the toggle restores the remembered method`, async () => {
				const { openMenu, closeMenu, configuration, update, run, sharing, remoteTunnel } = fixture(backend);
				if (backend === 'devTunnel') {
					remoteTunnel.fireStatus(state === 'connecting' ? { type: 'connecting' } : { type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
				} else {
					sharing.state.set(state, undefined);
				}
				const initialChecked = openMenu().map(action => action.checked);
				await openMenu().find(action => action.id === 'remoteConnections.off')!.run();
				closeMenu();
				const disabled = { checked: openMenu().map(action => action.checked), sharing: sharing.state.get(), tunnel: remoteTunnel.status.type };
				closeMenu();
				await run();
				assert.deepStrictEqual({
					initialChecked, disabled,
					restored: openMenu().map(action => action.checked),
					preference: configuration.getValue(AgentHostRemoteConnectionsSettingId),
					updates: update.callCount,
				}, {
					initialChecked: [false, backend !== 'devTunnel', backend === 'devTunnel'],
					disabled: { checked: [true, false, false], sharing: 'disabled', tunnel: 'disconnected' },
					restored: [false, backend !== 'devTunnel', backend === 'devTunnel'],
					preference: backend, updates: 0,
				});
			});
		}
	}

	test('writes selection to the user setting, switches sharing, and refreshes checkmarks on reopen', async () => {
		const { configuration, update, remoteTunnel, sharing, run, openMenu, closeMenu } = fixture();
		await timeout(0);
		remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
		await openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!.run();
		closeMenu();
		const methods = openMenu().map(action => ({ label: action.label, checked: action.checked }));
		assert.deepStrictEqual({
			updates: update.args,
			configuredMethod: configuration.getValue(AgentHostRemoteConnectionsSettingId),
			methods,
			state: remoteTunnel.status.type,
			sharing: sharing.calls,
			toggles: run.callCount,
		}, {
			updates: [[AgentHostRemoteConnectionsSettingId, 'githubEnvironment', ConfigurationTarget.USER]],
			configuredMethod: 'githubEnvironment',
			methods: [{ label: 'Off', checked: false }, { label: 'GitHub Environments', checked: true }, { label: 'Dev Tunnels', checked: false }],
			state: 'disconnected',
			sharing: [false, true],
			toggles: 1,
		});
	});

	test('selects and enables Dev Tunnels from GitHub Environments', async () => {
		const { openMenu, update, run, sharing, remoteTunnel } = fixture('githubEnvironment');
		sharing.state.set('enabled', undefined);
		await openMenu().find(action => action.id === 'remoteConnections.devTunnel')!.run();
		assert.deepStrictEqual({ updates: update.args, toggles: run.callCount, sharing: sharing.calls, tunnel: remoteTunnel.status.type }, {
			updates: [[AgentHostRemoteConnectionsSettingId, 'devTunnel', ConfigurationTarget.USER]], toggles: 1, sharing: [false], tunnel: 'connected',
		});
	});

	for (const method of ['off', 'devTunnel'] as const) {
		test(`choosing ${method} with a Dev Tunnel shared next to the GitHub environment ${method === 'off' ? 'stops both' : 'stops only the GitHub environment'}`, async () => {
			const { openMenu, closeMenu, update, run, sharing, remoteTunnel } = fixture('githubEnvironment');
			await timeout(0);
			await sharing.setEnabled(true);
			remoteTunnel.fireMode({ active: true, asService: false, secondary: true, session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' } });
			remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'laptop', isAttached: false }, serviceInstallFailed: false });
			// The GitHub environment, the first method, is still the one shown.
			const shown = openMenu().map(action => action.checked);
			closeMenu();
			await openMenu().find(action => action.id === `remoteConnections.${method}`)!.run();
			closeMenu();
			await timeout(0);
			assert.deepStrictEqual({
				shown,
				updates: update.args.map(args => args[1]),
				toggles: run.callCount,
				sharing: sharing.state.get(),
				tunnel: remoteTunnel.mode.active ? { secondary: !!remoteTunnel.mode.secondary } : 'off',
				checked: openMenu().map(action => action.checked),
			}, {
				shown: [false, true, false],
				updates: method === 'off' ? [] : ['devTunnel'],
				toggles: method === 'off' ? 1 : 0,
				sharing: 'disabled',
				tunnel: method === 'off' ? 'off' : { secondary: false },
				checked: method === 'off' ? [true, false, false] : [false, false, true],
			});
		});
	}

	test('applies GitHub Environments chosen while Dev Tunnels is still being saved as the connection method', async () => {
		const { openMenu, closeMenu, update, configuration, sharing, remoteTunnel, selectMethodEvents } = fixture('githubEnvironment');
		const saved = new DeferredPromise<void>();
		update.onFirstCall().callsFake(async (key: string, value: unknown) => {
			await saved.p;
			await TestRemoteConnectionsConfigurationService.prototype.updateValue.call(configuration, key, value);
		});
		const select = (method: string) => {
			const selected = openMenu().find(action => action.id === `remoteConnections.${method}`)!.run();
			closeMenu();
			return selected;
		};
		const devTunnel = select('devTunnel');
		await timeout(0);
		const selections = [devTunnel, select('githubEnvironment')];
		const pending = openMenu().map(action => action.checked);
		closeMenu();
		await saved.complete();
		await Promise.all(selections);
		assert.deepStrictEqual({
			pending,
			checked: openMenu().map(action => action.checked),
			preference: configuration.getValue(AgentHostRemoteConnectionsSettingId),
			sharing: sharing.state.get(),
			tunnel: remoteTunnel.status.type,
			events: selectMethodEvents(),
		}, {
			pending: [false, true, false],
			checked: [false, true, false],
			preference: 'githubEnvironment',
			sharing: 'enabled',
			tunnel: 'disconnected',
			events: [
				{ source: 'titleBar', method: 'devTunnel', previousMethod: 'off', activeMethod: 'devTunnel', result: 'applied', gitHubEnvironments: 'enabled' },
				{ source: 'titleBar', method: 'githubEnvironment', previousMethod: 'devTunnel', activeMethod: 'githubEnvironment', result: 'applied', gitHubEnvironments: 'enabled' },
			],
		});
	});

	test('skips a choice from another surface that a later choice supersedes while Dev Tunnels starts', async () => {
		const { openMenu, closeMenu, executeCommand, instantiation, run, configuration, sharing, remoteTunnel, selectMethodEvents } = fixture();
		const started = new DeferredPromise<void>();
		executeCommand.callsFake(async () => {
			remoteTunnel.fireStatus({ type: 'connecting' });
			await started.p;
			remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
			return undefined;
		});
		const state = store.add(instantiation.createInstance(RemoteConnectionsState));
		const editor = store.add(instantiation.createInstance(RemoteConnectionsSharing, state, () => run(), 'remotesEditor'));
		const select = (method: string) => {
			const selected = openMenu().find(action => action.id === `remoteConnections.${method}`)!.run();
			closeMenu();
			return selected;
		};
		const selections = [select('devTunnel')];
		await timeout(0);
		selections.push(editor.selectMethod('off'));
		await timeout(0);
		const pendingOff = openMenu().map(action => action.checked);
		closeMenu();
		selections.push(select('githubEnvironment'));
		const pending = { checked: openMenu().map(action => action.checked), editor: editor.pendingMethod };
		closeMenu();
		await started.complete();
		await Promise.all(selections);
		assert.deepStrictEqual({
			pendingOff,
			pending,
			final: {
				checked: openMenu().map(action => action.checked),
				editor: editor.pendingMethod,
				preference: configuration.getValue(AgentHostRemoteConnectionsSettingId),
				sharing: sharing.state.get(),
				tunnel: remoteTunnel.status.type,
			},
			commands: executeCommand.args.map(([id]) => id),
			events: selectMethodEvents(),
		}, {
			pendingOff: [true, false, false],
			pending: { checked: [false, true, false], editor: 'githubEnvironment' },
			final: { checked: [false, true, false], editor: undefined, preference: 'githubEnvironment', sharing: 'enabled', tunnel: 'disconnected' },
			commands: [RemoteTunnelCommandIds.turnOn],
			events: [
				{ source: 'titleBar', method: 'devTunnel', previousMethod: 'off', activeMethod: 'devTunnel', result: 'applied', gitHubEnvironments: 'enabled' },
				{ source: 'titleBar', method: 'githubEnvironment', previousMethod: 'devTunnel', activeMethod: 'githubEnvironment', result: 'applied', gitHubEnvironments: 'enabled' },
			],
		});
	});

	for (const method of ['githubEnvironment', 'devTunnel', 'off'] as const) {
		test(`choosing ${method} with a GitHub environment shared next to the Dev Tunnel`, async () => {
			const { instantiation, run, sharing, remoteTunnel, configuration, selectMethodEvents } = fixture();
			const state = store.add(instantiation.createInstance(RemoteConnectionsState));
			const editor = store.add(instantiation.createInstance(RemoteConnectionsSharing, state, () => run(), 'remotesEditor'));
			await editor.selectMethod('devTunnel');
			remoteTunnel.fireMode({ active: true, asService: false, session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' } });
			await sharing.setEnabled(true, { nextToDevTunnel: true });
			const before = editor.sharesGitHubEnvironmentNextToDevTunnel;
			await editor.selectMethod(method);
			await timeout(0);
			assert.deepStrictEqual({
				before,
				after: editor.sharesGitHubEnvironmentNextToDevTunnel,
				preference: configuration.getValue(AgentHostRemoteConnectionsSettingId),
				sharing: sharing.state.get(),
				tunnel: remoteTunnel.status.type,
				toggles: run.callCount,
				event: selectMethodEvents()[1],
			}, {
				before: true,
				after: method === 'devTunnel',
				preference: method === 'githubEnvironment' ? 'githubEnvironment' : 'devTunnel',
				sharing: method === 'off' ? 'disabled' : 'enabled',
				tunnel: method === 'devTunnel' ? 'connected' : 'disconnected',
				toggles: method === 'off' ? 2 : 1,
				event: {
					githubEnvironment: { source: 'remotesEditor', method, previousMethod: 'devTunnel', activeMethod: 'githubEnvironment', result: 'applied', gitHubEnvironments: 'enabled' },
					devTunnel: { source: 'remotesEditor', method, previousMethod: 'devTunnel', activeMethod: 'devTunnel', result: 'unchanged', gitHubEnvironments: 'enabled' },
					off: { source: 'remotesEditor', method, previousMethod: 'devTunnel', activeMethod: 'off', result: 'applied', gitHubEnvironments: 'enabled' },
				}[method],
			});
		});
	}

	test('reflects changes made directly to the setting in the toggle and method menu', async () => {
		const { configuration, primary, openMenu, closeMenu, sharing, run } = fixture();
		openMenu();
		closeMenu();
		await configuration.updateValue(AgentHostRemoteConnectionsSettingId, 'githubEnvironment');
		assert.deepStrictEqual({
			methods: openMenu().map(action => ({ label: action.label, checked: action.checked })),
			label: primary.getAttribute('aria-label'),
			pressed: primary.getAttribute('aria-pressed'),
			sharing: sharing.calls,
			toggles: run.callCount,
		}, {
			methods: [{ label: 'Off', checked: true }, { label: 'GitHub Environments', checked: false }, { label: 'Dev Tunnels', checked: false }],
			label: 'Remote Connections: Off',
			pressed: null,
			sharing: [false],
			toggles: 0,
		});
	});

	test('reports a failed preference update and retains the selected method', async () => {
		const { openMenu, closeMenu, update, notifications } = fixture();
		const error = new Error('Unable to save connection method');
		update.rejects(error);
		const notify = stub(notifications, 'error');
		await openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!.run();
		closeMenu();
		assert.deepStrictEqual({
			errors: notify.args,
			checked: openMenu().map(action => action.checked),
		}, { errors: [[error]], checked: [true, false, false] });
	});

	test('selecting Off while disabled does not enable sharing or change the preference', async () => {
		const { openMenu, update, run } = fixture('githubEnvironment');
		await openMenu().find(action => action.id === 'remoteConnections.off')!.run();
		assert.deepStrictEqual({ updates: update.callCount, toggles: run.callCount }, { updates: 0, toggles: 0 });
	});

	test('reports an enable failure and leaves Off selected', async () => {
		const { openMenu, closeMenu, sharing, notifications, selectMethodEvents } = fixture('githubEnvironment');
		const error = new Error('Unable to enable sharing');
		stub(sharing, 'setEnabled').rejects(error);
		const notify = stub(notifications, 'error');
		await openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!.run();
		closeMenu();
		assert.deepStrictEqual({ errors: notify.args, checked: openMenu().map(action => action.checked), events: selectMethodEvents() }, {
			errors: [['Failed to enable GitHub environment sharing: Unable to enable sharing']], checked: [true, false, false],
			events: [{ source: 'titleBar', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'off', result: 'failed', gitHubEnvironments: 'enabled', failureReason: 'unknown', errorCategory: 'unknown' }],
		});
	});

	test('logs why GitHub Environments choices did not enable sharing', async () => {
		const { openMenu, closeMenu, sharing, notifications, selectMethodEvents } = fixture('githubEnvironment');
		stub(notifications, 'error');
		const setEnabled = stub(sharing, 'setEnabled');
		setEnabled.onCall(0).rejects(new CancellationError());
		setEnabled.onCall(1).rejects(new GitHubEnvironmentSharingError('Service unavailable', 'connection', { diagnostic: getConnectionDiagnosticError(Object.assign(new Error('Service unavailable'), { status: 503 })) }));
		setEnabled.onCall(2).rejects(new GitHubEnvironmentSharingError('Access denied', 'fileSystemRoot', { fileErrorCode: FileSystemProviderErrorCode.NoPermissions }));
		setEnabled.onCall(3).rejects(new GitHubEnvironmentSharingError('Copilot required', 'copilotRequired', { diagnostic: getConnectionDiagnosticError(Object.assign(new Error('Registration failed'), { cause: Object.assign(new Error('Forbidden'), { status: 403, code: 'forbidden' }) })) }));
		setEnabled.onCall(4).rejects(new GitHubEnvironmentSharingError('Unavailable', 'connection', { diagnostic: getConnectionDiagnosticError(Object.assign(new Error('Unavailable'), { status: 503, code: 'some_new_code' })) }));
		for (let i = 0; i < 5; i++) {
			await openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!.run();
			closeMenu();
		}
		const event = { source: 'titleBar', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'off', gitHubEnvironments: 'enabled' };
		assert.deepStrictEqual(selectMethodEvents(), [
			{ ...event, result: 'applied', failureReason: 'canceled' },
			{ ...event, result: 'failed', failureReason: 'connection', errorCategory: 'httpServer', statusCode: 503 },
			{ ...event, result: 'failed', failureReason: 'fileSystemRoot', fileErrorCode: 'NoPermissions' },
			{ ...event, result: 'failed', failureReason: 'copilotRequired', errorCategory: 'authorization', statusCode: 403, missionControlErrorCode: 'forbidden' },
			{ ...event, result: 'failed', failureReason: 'connection', errorCategory: 'httpServer', statusCode: 503, missionControlErrorCode: 'other' },
		]);
	});

	test('logs only allowlisted values from a failed toggle result', async () => {
		const { instantiation, selectMethodEvents } = fixture('githubEnvironment');
		const toggle = stub();
		toggle.onCall(0).resolves({ failureReason: 'connection', errorCategory: 'httpServer', statusCode: 503, fileErrorCode: 'NoPermissions', missionControlErrorCode: 'service_unavailable', message: 'C:\\Users\\someone\\project' });
		toggle.onCall(1).resolves({ failureReason: 'C:\\Users\\someone', errorCategory: 'someone@example.com', errorCode: 12345, statusCode: 99999, fileErrorCode: 'Secret', missionControlErrorCode: 'someone@example.com' });
		const state = store.add(instantiation.createInstance(RemoteConnectionsState));
		const editor = store.add(instantiation.createInstance(RemoteConnectionsSharing, state, () => toggle(), 'remotesEditor'));
		await editor.selectMethod('githubEnvironment');
		await editor.selectMethod('githubEnvironment');
		const event = { source: 'remotesEditor', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'off', result: 'failed', gitHubEnvironments: 'enabled' };
		assert.deepStrictEqual(selectMethodEvents(), [
			{ ...event, failureReason: 'connection', errorCategory: 'httpServer', statusCode: 503, fileErrorCode: 'NoPermissions', missionControlErrorCode: 'service_unavailable' },
			{ ...event, failureReason: 'unknown', missionControlErrorCode: 'other' },
		]);
	});

	test('canceling Dev Tunnel enablement leaves Off selected and remembers the method', async () => {
		const { openMenu, closeMenu, executeCommand, configuration } = fixture('githubEnvironment');
		executeCommand.resolves(undefined);
		await openMenu().find(action => action.id === 'remoteConnections.devTunnel')!.run();
		closeMenu();
		assert.deepStrictEqual({
			checked: openMenu().map(action => action.checked),
			preference: configuration.getValue(AgentHostRemoteConnectionsSettingId),
		}, { checked: [true, false, false], preference: 'devTunnel' });
	});

	test('logs each connection method choice with its outcome and the resulting method', async () => {
		const { openMenu, closeMenu, selectMethodEvents } = fixture();
		await timeout(0);
		for (const id of ['remoteConnections.devTunnel', 'remoteConnections.devTunnel', 'remoteConnections.off', 'remoteConnections.off']) {
			await openMenu().find(action => action.id === id)!.run();
			closeMenu();
		}
		assert.deepStrictEqual(selectMethodEvents(), [
			{ source: 'titleBar', method: 'devTunnel', previousMethod: 'off', activeMethod: 'devTunnel', result: 'applied', gitHubEnvironments: 'enabled' },
			{ source: 'titleBar', method: 'devTunnel', previousMethod: 'devTunnel', activeMethod: 'devTunnel', result: 'unchanged', gitHubEnvironments: 'enabled' },
			{ source: 'titleBar', method: 'off', previousMethod: 'devTunnel', activeMethod: 'off', result: 'applied', gitHubEnvironments: 'enabled' },
			{ source: 'titleBar', method: 'off', previousMethod: 'off', activeMethod: 'off', result: 'unchanged', gitHubEnvironments: 'enabled' },
		]);
	});

	test('logs unsuccessful and disabled connection method choices from the chat input', async () => {
		const { openMenu, closeMenu, configuration, executeCommand, update, notifications, selectMethodEvents } = fixture('githubEnvironment', { isChatInput: true });
		stub(notifications, 'error');
		executeCommand.resolves(undefined);
		await openMenu().find(action => action.id === 'remoteConnections.devTunnel')!.run();
		closeMenu();
		update.withArgs(AgentHostRemoteConnectionsSettingId, 'githubEnvironment').rejects(new Error('Unable to save connection method'));
		const staleAction = openMenu().find(action => action.id === 'remoteConnections.githubEnvironment')!;
		await staleAction.run();
		closeMenu();
		await configuration.updateValue(GitHubEnvironmentsEnabledSettingId, false);
		await staleAction.run();
		assert.deepStrictEqual(selectMethodEvents(), [
			// The start completes without sharing.
			{ source: 'chatInput', method: 'devTunnel', previousMethod: 'off', activeMethod: 'off', result: 'failed', gitHubEnvironments: 'enabled', failureReason: 'devTunnel' },
			{ source: 'chatInput', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'off', result: 'failed', gitHubEnvironments: 'enabled', failureReason: 'settingsUpdate', errorCategory: 'unknown' },
			{ source: 'chatInput', method: 'githubEnvironment', previousMethod: 'off', activeMethod: 'off', result: 'disabled', gitHubEnvironments: 'unavailable' },
		]);
	});

	for (const method of ['devTunnel', 'off'] as const) {
		test(`logs the resulting method when the toolbar replaces the view item while ${method === 'off' ? 'disabling' : 'enabling'} sharing`, async () => {
			const { openMenu, viewItem, executeCommand, remoteTunnel, selectMethodEvents } = fixture();
			const connected: TunnelStatus = { type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false };
			await timeout(0);
			if (method === 'off') {
				remoteTunnel.fireStatus(connected);
			}
			executeCommand.callsFake(async () => {
				viewItem.dispose();
				if (method === 'off') {
					await remoteTunnel.stopTunnel();
				} else {
					remoteTunnel.fireStatus(connected);
				}
			});
			await openMenu().find(action => action.id === `remoteConnections.${method}`)!.run();
			assert.deepStrictEqual(selectMethodEvents(), [
				{ source: 'titleBar', method, previousMethod: method === 'off' ? 'devTunnel' : 'off', activeMethod: method, result: 'applied', gitHubEnvironments: 'enabled' },
			]);
		});
	}

	test('clicking the single button opens the picker without changing sharing', async () => {
		const { primary, openMenu, run, update } = fixture();
		primary.click();
		openMenu();
		assert.deepStrictEqual({ toggles: run.callCount, updates: update.callCount }, { toggles: 0, updates: 0 });
	});

	test('opens the single button with Enter and restores its focus without toggling sharing', () => {
		const { viewItem, primary, dropdown, run, menuActions, closeMenu } = fixture();
		assert.ok(dropdown);
		viewItem.focus();
		const focused = [document.activeElement === primary];
		dropdown.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const expanded = dropdown.getAttribute('aria-expanded');
		closeMenu();
		focused.push(document.activeElement === primary);
		viewItem.blur();
		viewItem.focus(true);
		focused.push(document.activeElement === dropdown);
		assert.deepStrictEqual({
			focused,
			expanded,
			collapsed: dropdown.getAttribute('aria-expanded'),
			label: dropdown.getAttribute('aria-label'),
			menuItems: menuActions().length,
			toggles: run.callCount,
		}, {
			focused: [true, true, true],
			expanded: 'true',
			collapsed: 'false',
			label: 'Remote Connections: Off',
			menuItems: 3,
			toggles: 0,
		});
	});

	test('uses a narrow wrapping picker and the host-owned environment name in its header', async () => {
		const { sharing, openMenu, closeMenu, listOptions } = fixture('githubEnvironment');
		await timeout(0);
		openMenu();
		const disabled = listOptions();
		closeMenu();
		sharing.state.set('enabled', undefined);
		openMenu();
		assert.deepStrictEqual({
			minWidth: disabled?.minWidth,
			maxWidth: disabled?.maxWidth,
			wrap: disabled?.wrapDetails,
			icon: disabled?.headerIcon?.id,
			footer: disabled?.footerText,
			disabled: disabled?.headerText,
			enabled: listOptions()?.headerText,
		}, {
			minWidth: 300, maxWidth: 320, wrap: true,
			icon: Codicon.deviceDesktop.id,
			footer: undefined,
			disabled: 'Will be shared as: Test Machine (VS Code Insiders)',
			enabled: 'Registered as GitHub environment: Test Machine (VS Code Insiders)',
		});
	});

	test('the header name opens a prefilled environment rename input and updates the displayed name', async () => {
		const { quickInput, sharing, openMenu, closeMenu, listOptions } = fixture('githubEnvironment');
		await timeout(0);
		quickInput.result = '  Renamed workstation  ';
		openMenu();
		const rename = listOptions()?.headerAction;
		await rename?.run();
		closeMenu();
		openMenu();
		assert.deepStrictEqual({
			title: quickInput.options?.title,
			value: quickInput.options?.value,
			empty: await quickInput.options?.validateInput?.('   '),
			control: await quickInput.options?.validateInput?.('bad\nname'),
			valid: await quickInput.options?.validateInput?.('Workstation'),
			name: sharing.environmentName.get(),
			header: listOptions()?.headerText,
			state: sharing.state.get(),
		}, {
			title: 'Change Sharing Name', value: 'Test Machine (VS Code Insiders)',
			empty: 'Enter a sharing name.',
			control: 'Enter a sharing name without control characters.',
			valid: undefined,
			name: 'Renamed workstation',
			header: 'Will be shared as: Renamed workstation',
			state: 'disabled',
		});
	});

	test('canceling rename leaves the environment unchanged', async () => {
		const { sharing, openMenu, listOptions } = fixture('githubEnvironment');
		await timeout(0);
		const rename = stub(sharing, 'setEnvironmentName');
		openMenu();
		await listOptions()?.headerAction?.run();
		assert.strictEqual(rename.callCount, 0);
	});

	test('the Dev Tunnel name link uses the existing validated tunnel rename input', async () => {
		const { quickInput, configuration, openMenu, listOptions } = fixture();
		await timeout(0);
		quickInput.result = 'renamed-tunnel';
		openMenu();
		await listOptions()?.headerAction?.run();
		assert.deepStrictEqual({ title: quickInput.options?.title, name: configuration.getValue(CONFIGURATION_KEY_HOST_NAME) }, {
			title: 'Rename Tunnel', name: 'renamed-tunnel',
		});
	});

	test('the name link renames the GitHub environment while Dev Tunnels are not offered', async () => {
		const { quickInput, sharing, configuration, openMenu, listOptions } = fixture('devTunnel', { quality: 'insider', offerDevTunnel: false });
		await timeout(0);
		quickInput.result = 'Renamed workstation';
		openMenu();
		await listOptions()?.headerAction?.run();
		assert.deepStrictEqual({ title: quickInput.options?.title, environment: sharing.environmentName.get(), tunnel: configuration.getValue(CONFIGURATION_KEY_HOST_NAME) }, {
			title: 'Change Sharing Name', environment: 'Renamed workstation', tunnel: undefined,
		});
	});

	test('a tunnel rename entered after Dev Tunnels stop being offered changes nothing', async () => {
		const { quickInput, remoteTunnel, configuration, openMenu, listOptions } = fixture('devTunnel', { quality: 'insider', offerDevTunnel: false });
		await timeout(0);
		remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
		stub(quickInput, 'input').callsFake(async () => {
			// Another window stops sharing through the Dev Tunnel while the prompt is open.
			remoteTunnel.fireStatus({ type: 'disconnected' });
			return 'renamed-tunnel';
		});
		openMenu();
		const header = listOptions()?.headerText;
		await listOptions()?.headerAction?.run();
		assert.deepStrictEqual({ header, tunnel: configuration.getValue(CONFIGURATION_KEY_HOST_NAME) }, {
			header: 'Sharing name: tunnel', tunnel: undefined,
		});
	});

	test('reports a failed environment rename', async () => {
		const { quickInput, sharing, notifications, openMenu, listOptions } = fixture('githubEnvironment');
		await timeout(0);
		const error = new Error('Unable to rename environment');
		stub(sharing, 'setEnvironmentName').rejects(error);
		const notify = stub(notifications, 'error');
		quickInput.result = 'New name';
		openMenu();
		await listOptions()?.headerAction?.run();
		assert.deepStrictEqual(notify.args, [[error]]);
	});

	test('uses the connected tunnel name instead of a stale intended name in the header', async () => {
		const { remoteTunnel, openMenu, listOptions } = fixture();
		await timeout(0);
		remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'assigned-tunnel', isAttached: true }, serviceInstallFailed: false });
		openMenu();
		assert.strictEqual(listOptions()?.headerText, 'Shared as Dev Tunnel: assigned-tunnel');
	});

	test('refreshes the intended tunnel name after a rename while sharing is off', async () => {
		const { remoteTunnel, configuration, openMenu, closeMenu, listOptions } = fixture();
		await timeout(0);
		openMenu();
		const before = listOptions()?.headerText;
		closeMenu();
		remoteTunnel.name = 'renamed-tunnel';
		await configuration.updateValue(CONFIGURATION_KEY_HOST_NAME, 'renamed-tunnel');
		await timeout(0);
		openMenu();
		assert.deepStrictEqual({ before, after: listOptions()?.headerText }, {
			before: 'Will be shared as: test-tunnel',
			after: 'Will be shared as: renamed-tunnel',
		});
	});

	test('reloads only the changed method name without accumulating subscriptions after tunnel renames', async () => {
		const { remoteTunnel, configuration, sharing, viewItem } = fixture('githubEnvironment');
		await timeout(0);
		const loadName = stub(remoteTunnel, 'getTunnelName').callThrough();
		sharing.environmentName.set('First environment name', undefined);
		await timeout(0);
		const initialEnvironmentChange = loadName.callCount;
		await configuration.updateValue(CONFIGURATION_KEY_HOST_NAME, 'first-tunnel');
		await configuration.updateValue(CONFIGURATION_KEY_HOST_NAME, 'second-tunnel');
		await timeout(0);
		const afterTunnelRenames = loadName.callCount;
		sharing.environmentName.set('Second environment name', undefined);
		await timeout(0);
		const afterEnvironmentChange = loadName.callCount;
		viewItem.dispose();
		sharing.environmentName.set('After disposal', undefined);
		await timeout(0);
		assert.deepStrictEqual({
			initialEnvironmentChange,
			afterTunnelRenames,
			afterEnvironmentChange,
			afterDisposal: loadName.callCount,
		}, {
			initialEnvironmentChange: 0,
			afterTunnelRenames: 2,
			afterEnvironmentChange: 2,
			afterDisposal: 2,
		});
	});

	test('a stale menu cannot enable sharing after the parent action is disabled', async () => {
		const { action, openMenu, run, update } = fixture();
		const actions = openMenu();
		action.enabled = false;
		await actions.find(action => action.id === 'remoteConnections.githubEnvironment')!.run();
		assert.deepStrictEqual({ updates: update.callCount, toggles: run.callCount }, { updates: 0, toggles: 0 });
	});
});

suite('ToggleRemoteConnectionsActionViewItem', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => restore());

	test('GitHub sharing hover keeps the description concise', () => {
		const viewItem = Object.assign(Object.create(ToggleRemoteConnectionsActionViewItem.prototype), {
			_usesMissionControl: () => true,
			getAriaLabel: () => 'Allow Remote Connections via GitHub environment',
		}) as { _getHoverContent(): string };
		assert.strictEqual(viewItem._getHoverContent(), 'Allow Remote Connections via GitHub environment\n\nConnect from VS Code, the browser-based Agents window, or supported Copilot clients. Make this computer discoverable through your GitHub account.');
	});

	function backendConfiguration(backend: AgentHostRemoteConnectionsBackend = 'devTunnel') {
		const configuration = new TestRemoteConnectionsConfigurationService({ [AgentHostRemoteConnectionsSettingId]: backend });
		store.add(configuration.onDidChangeConfigurationEmitter);
		return configuration;
	}

	function toggle(remoteTunnelService: IRemoteTunnelService, commandService: ICommandService, startOptions?: IRemoteTunnelStartOptions, backend: AgentHostRemoteConnectionsBackend = 'devTunnel', sharing = new TestMissionControlSharingService(), notificationService = new TestNotificationService(), logService = store.add(new NullLogService())) {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IRemoteTunnelService, remoteTunnelService);
		instantiation.stub(ICommandService, commandService);
		instantiation.stub(IConfigurationService, backendConfiguration(backend));
		instantiation.stub(IMissionControlSharingService, sharing);
		instantiation.stub(INotificationService, notificationService);
		instantiation.stub(ILogService, logService);
		return instantiation.invokeFunction(accessor => executeToggleRemoteConnections(accessor, startOptions));
	}

	test('derives unified access state from the authoritative remote tunnel state', () => {
		const activeMode: ActiveTunnelMode = {
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
		};

		assert.deepStrictEqual({
			disabled: getRemoteTunnelAccessState(INACTIVE_TUNNEL_MODE, { type: 'disconnected' }),
			connecting: getRemoteTunnelAccessState(activeMode, { type: 'connecting' }),
			connected: getRemoteTunnelAccessState(activeMode, {
				type: 'connected',
				info: { tunnelName: 'my-tunnel', isAttached: false },
				serviceInstallFailed: false,
			}),
			externallyHosted: getRemoteTunnelAccessState(INACTIVE_TUNNEL_MODE, {
				type: 'connected',
				info: { tunnelName: 'external-tunnel', isAttached: true },
				serviceInstallFailed: false,
			}),
		}, {
			disabled: { isSharing: false, isConnecting: false, tunnelName: undefined },
			connecting: { isSharing: false, isConnecting: true, tunnelName: undefined },
			connected: { isSharing: true, isConnecting: false, tunnelName: 'my-tunnel' },
			externallyHosted: { isSharing: true, isConnecting: false, tunnelName: 'external-tunnel' },
		});
	});

	test('keeps the toggle icon-only while loading and reconnecting a tunnel', async () => {
		const testDisposables = store.add(new DisposableStore());
		const remoteTunnelService = testDisposables.add(new TestRemoteTunnelService());
		const activeMode: ActiveTunnelMode = {
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
		};
		const connectedStatus: TunnelStatus = {
			type: 'connected',
			info: { tunnelName: 'my-tunnel', isAttached: false },
			serviceInstallFailed: false,
		};
		remoteTunnelService.deferInitialState();

		const action = testDisposables.add(new Action('test.toggleRemoteConnections', 'Toggle Remote Connections'));
		const viewItem = testDisposables.add(new ToggleRemoteConnectionsActionViewItem(
			action,
			remoteTunnelService,
			NullHoverService,
			new class extends mock<IProductService>() { }(),
			backendConfiguration(),
			new TestMissionControlSharingService(),
		));
		const container = document.createElement('div');
		viewItem.render(container);

		remoteTunnelService.fireMode(activeMode);
		remoteTunnelService.fireStatus(connectedStatus);
		remoteTunnelService.completeInitialState(INACTIVE_TUNNEL_MODE, { type: 'disconnected' });
		await timeout(0);

		assert.deepStrictEqual({
			sharing: container.classList.contains('sharing'),
			inlineText: container.textContent,
		}, {
			sharing: true,
			inlineText: '',
		});

		remoteTunnelService.fireStatus({ type: 'disconnected' });
		remoteTunnelService.fireStatus(connectedStatus);

		assert.deepStrictEqual({
			sharing: container.classList.contains('sharing'),
			pressed: container.getAttribute('aria-pressed'),
			inlineText: container.textContent,
		}, { sharing: true, pressed: 'true', inlineText: '' });
	});

	test('keeps an initially connected tunnel icon-only', async () => {
		const testDisposables = store.add(new DisposableStore());
		const remoteTunnelService = testDisposables.add(new TestRemoteTunnelService());
		remoteTunnelService.mode = {
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
		};
		remoteTunnelService.status = {
			type: 'connected',
			info: { tunnelName: 'my-tunnel', isAttached: false },
			serviceInstallFailed: false,
		};

		const action = testDisposables.add(new Action('test.toggleRemoteConnections', 'Toggle Remote Connections'));
		const viewItem = testDisposables.add(new ToggleRemoteConnectionsActionViewItem(
			action,
			remoteTunnelService,
			NullHoverService,
			new class extends mock<IProductService>() { }(),
			backendConfiguration(),
			new TestMissionControlSharingService(),
		));
		const container = document.createElement('div');
		viewItem.render(container);
		await timeout(0);

		assert.deepStrictEqual({
			sharing: container.classList.contains('sharing'),
			inlineText: container.textContent,
		}, {
			sharing: true,
			inlineText: '',
		});
	});

	test('executes the Remote Tunnel turn-on and turn-off commands', async () => {
		const activeMode: ActiveTunnelMode = {
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
		};
		const remoteTunnelService = new TestRemoteTunnelService();
		const commandService = new TestCommandService();

		await toggle(remoteTunnelService, commandService);
		remoteTunnelService.mode = activeMode;
		remoteTunnelService.status = {
			type: 'connected',
			info: { tunnelName: 'my-tunnel', isAttached: false },
			serviceInstallFailed: false,
		};
		await toggle(remoteTunnelService, commandService);

		assert.deepStrictEqual(commandService.commands, [
			{ id: 'workbench.remoteTunnel.actions.turnOn', args: [] },
			{ id: 'workbench.remoteTunnel.actions.turnOff', args: [] },
		]);
	});

	test('passes the Agents tunnel start constraints only when requested', async () => {
		const remoteTunnelService = new TestRemoteTunnelService();
		const commandService = new TestCommandService();

		await toggle(remoteTunnelService, commandService, {
			authenticationProviderId: 'github',
			showServiceOption: false,
		});

		assert.deepStrictEqual(commandService.commands, [{
			id: 'workbench.remoteTunnel.actions.turnOn',
			args: [{ authenticationProviderId: 'github', showServiceOption: false }],
		}]);
	});

	for (const backend of ['githubEnvironment', 'missionControl'] as const) {
		for (const operation of ['enable', 'disable', 'stop tunnel', 'cancel sign-in'] as const) {
			test(`reports ${backend} toggle failures but not sign-in cancellation (${operation})`, async () => {
				const remoteTunnel = store.add(new TestRemoteTunnelService());
				const commands = new TestCommandService();
				const sharing = new TestMissionControlSharingService();
				const error = operation === 'cancel sign-in' ? new CancellationError() : new TypeError('fetch failed');
				if (operation === 'disable') {
					sharing.state.set('enabled', undefined);
				}
				if (operation === 'stop tunnel') {
					stub(remoteTunnel, 'stopTunnel').rejects(error);
				} else {
					stub(sharing, 'setEnabled').rejects(error);
				}
				const notificationService = new TestNotificationService();
				const notify = stub(notificationService, 'error').callThrough();
				const logService = store.add(new NullLogService());
				const log = stub(logService, 'error');
				const result = await toggle(remoteTunnel, commands, undefined, backend, sharing, notificationService, logService);
				assert.deepStrictEqual({
					result,
					notifications: notify.args,
					logs: log.args,
					commands: commands.commands,
				}, {
					result: operation === 'cancel sign-in' ? 'canceled' : { failureReason: operation === 'stop tunnel' ? 'stopDevTunnel' : 'unknown', errorCategory: 'unknown' },
					notifications: operation === 'cancel sign-in' ? [] : [[operation === 'disable'
						? 'Failed to disable GitHub environment sharing: fetch failed'
						: 'Failed to enable GitHub environment sharing: fetch failed']],
					logs: operation === 'cancel sign-in' ? [] : [['Failed to toggle GitHub environment sharing', error]],
					commands: [],
				});
			});
		}

		test(`routes ${backend} enable, disable and cancellation without Dev Tunnel commands`, async () => {
			const remoteTunnel = store.add(new TestRemoteTunnelService());
			const commands = new TestCommandService();
			const sharing = new TestMissionControlSharingService();
			await toggle(remoteTunnel, commands, undefined, backend, sharing);
			await toggle(remoteTunnel, commands, undefined, backend, sharing);
			sharing.state.set('connecting', undefined);
			await toggle(remoteTunnel, commands, undefined, backend, sharing);
			assert.deepStrictEqual({ sharing: sharing.calls, tunnelStops: remoteTunnel.stops, commands: commands.commands }, {
				sharing: [true, false, false], tunnelStops: 1, commands: [],
			});
		});

		test(`renders ${backend} progress and sharing with matching accessible toggle state`, async () => {
			const remoteTunnel = store.add(new TestRemoteTunnelService());
			const sharing = new TestMissionControlSharingService();
			const configuration = backendConfiguration(backend);
			const action = store.add(new Action('test.toggleRemoteConnections', 'Toggle Remote Connections'));
			const viewItem = store.add(new ToggleRemoteConnectionsActionViewItem(
				action, remoteTunnel, NullHoverService, new class extends mock<IProductService>() { }(), configuration, sharing,
			));
			const container = document.createElement('div');
			viewItem.render(container);
			await timeout(0);
			const snapshots = (['disabled', 'connecting', 'enabled', 'disabled'] as const).map(state => {
				sharing.state.set(state, undefined);
				return {
					label: container.getAttribute('aria-label'),
					pressed: container.getAttribute('aria-pressed'),
					sharing: container.classList.contains('sharing'),
					connecting: container.classList.contains('connecting'),
					inlineText: container.textContent,
				};
			});
			assert.deepStrictEqual(snapshots, [
				{ label: 'Allow Remote Connections via GitHub environment', pressed: 'false', sharing: false, connecting: false, inlineText: '' },
				{ label: 'Registering GitHub environment...', pressed: 'false', sharing: false, connecting: true, inlineText: '' },
				{ label: 'Remote Connections via GitHub environment are enabled', pressed: 'true', sharing: true, connecting: false, inlineText: '' },
				{ label: 'Allow Remote Connections via GitHub environment', pressed: 'false', sharing: false, connecting: false, inlineText: '' },
			]);
		});

		test(`keeps restored ${backend} sharing icon-only`, async () => {
			const remoteTunnel = store.add(new TestRemoteTunnelService());
			const sharing = new TestMissionControlSharingService();
			sharing.state.set('enabled', undefined);
			const viewItem = store.add(new ToggleRemoteConnectionsActionViewItem(
				store.add(new Action('test.toggle', 'Toggle Remote Connections')), remoteTunnel, NullHoverService,
				new class extends mock<IProductService>() { }(), backendConfiguration(backend), sharing,
			));
			await timeout(0);
			const container = document.createElement('div');
			viewItem.render(container);
			assert.deepStrictEqual({
				pressed: container.getAttribute('aria-pressed'),
				inlineText: container.textContent,
			}, { pressed: 'true', inlineText: '' });
		});
	}

	test('derives the shared toggle context from the selected backend and stops sharing on a backend change', async () => {
		const remoteTunnel = store.add(new TestRemoteTunnelService());
		const configuration = backendConfiguration();
		const sharing = new TestMissionControlSharingService();
		const context = new MockContextKeyService();
		store.add(new TunnelHostContribution(
			context, remoteTunnel, new NullActionViewItemService(), configuration, sharing, store.add(new NullLogService()), new TestNotificationService(),
		));
		await timeout(0);
		remoteTunnel.fireStatus({ type: 'connected', info: { tunnelName: 'tunnel', isAttached: false }, serviceInstallFailed: false });
		const snapshots = [context.getContextKeyValue(TUNNEL_HOST_SHARING_KEY)];
		await configuration.updateValue(AgentHostRemoteConnectionsSettingId, 'githubEnvironment');
		snapshots.push(context.getContextKeyValue(TUNNEL_HOST_SHARING_KEY));
		sharing.state.set('connecting', undefined);
		snapshots.push(context.getContextKeyValue(TUNNEL_HOST_SHARING_KEY));
		sharing.state.set('enabled', undefined);
		snapshots.push(context.getContextKeyValue(TUNNEL_HOST_SHARING_KEY));
		assert.deepStrictEqual({ snapshots, stops: remoteTunnel.stops }, { snapshots: [true, false, false, true], stops: 1 });
	});

	test('stops a pending Dev Tunnel activation that completes after switching to GitHub environment', async () => {
		const remoteTunnel = store.add(new TestRemoteTunnelService());
		const configuration = backendConfiguration();
		const context = new MockContextKeyService();
		store.add(new TunnelHostContribution(
			context, remoteTunnel, new NullActionViewItemService(), configuration, new TestMissionControlSharingService(),
			store.add(new NullLogService()), new TestNotificationService(),
		));
		await timeout(0);
		await configuration.updateValue(AgentHostRemoteConnectionsSettingId, 'githubEnvironment');
		await timeout(0);
		remoteTunnel.fireMode({
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
		});
		await timeout(0);
		assert.deepStrictEqual({
			mode: remoteTunnel.mode, stops: remoteTunnel.stops, sharing: context.getContextKeyValue(TUNNEL_HOST_SHARING_KEY),
		}, { mode: INACTIVE_TUNNEL_MODE, stops: 2, sharing: false });
	});

	for (const backend of ['devTunnel', 'githubEnvironment', 'missionControl'] as const) {
		for (const deferred of [false, true]) {
			test(`enforces ${backend} for ${deferred ? 'delayed' : 'immediate'} startup tunnel restoration`, async () => {
				const remoteTunnel = store.add(new TestRemoteTunnelService());
				const activeMode: ActiveTunnelMode = {
					active: true,
					asService: false,
					session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
				};
				const status: TunnelStatus = { type: 'connecting' };
				remoteTunnel.mode = activeMode;
				remoteTunnel.status = status;
				if (deferred) {
					remoteTunnel.deferInitialState();
				}
				store.add(new TunnelHostContribution(
					new MockContextKeyService(), remoteTunnel, new NullActionViewItemService(), backendConfiguration(backend),
					new TestMissionControlSharingService(), store.add(new NullLogService()), new TestNotificationService(),
				));
				if (deferred) {
					remoteTunnel.completeInitialState(activeMode, status);
				}
				await timeout(0);
				assert.deepStrictEqual({ mode: remoteTunnel.mode, stops: remoteTunnel.stops }, {
					mode: backend === 'devTunnel' ? activeMode : INACTIVE_TUNNEL_MODE,
					stops: backend === 'devTunnel' ? 0 : 1,
				});
			});
		}
	}

	test('does not stop Dev Tunnel sharing when an active mode is observed with Dev Tunnel selected', async () => {
		const remoteTunnel = store.add(new TestRemoteTunnelService());
		store.add(new TunnelHostContribution(
			new MockContextKeyService(), remoteTunnel, new NullActionViewItemService(), backendConfiguration(),
			new TestMissionControlSharingService(), store.add(new NullLogService()), new TestNotificationService(),
		));
		await timeout(0);
		const activeMode: ActiveTunnelMode = {
			active: true,
			asService: false,
			session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
		};
		remoteTunnel.fireMode(activeMode);
		await timeout(0);
		assert.deepStrictEqual({ mode: remoteTunnel.mode, stops: remoteTunnel.stops }, { mode: activeMode, stops: 0 });
	});

	for (const change of ['GitHub environment turned off', 'GitHub environment registered again', 'Dev Tunnels chosen', 'Dev Tunnels chosen in another window, promoting the tunnel before this one reads the method', 'Dev Tunnels chosen in another window, read after its other changes', 'sharing turned off before this window applies Dev Tunnels', 'GitHub environment off at startup'] as const) {
		test(`a Dev Tunnel shared next to the GitHub environment and the ${change}`, async () => {
			const remoteTunnel = store.add(new TestRemoteTunnelService());
			const configuration = backendConfiguration('githubEnvironment');
			const sharing = new TestMissionControlSharingService();
			const secondary: ActiveTunnelMode = { active: true, asService: false, secondary: true, session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' } };
			if (change === 'GitHub environment off at startup') {
				remoteTunnel.mode = secondary;
			} else {
				await sharing.setEnabled(true);
			}
			store.add(new TunnelHostContribution(
				new MockContextKeyService(), remoteTunnel, new NullActionViewItemService(), configuration,
				sharing, store.add(new NullLogService()), new TestNotificationService(),
			));
			await timeout(0);
			if (change !== 'GitHub environment off at startup') {
				remoteTunnel.fireMode(secondary);
			}
			await timeout(0);
			if (change === 'GitHub environment turned off') {
				await sharing.setEnabled(false);
			} else if (change === 'GitHub environment registered again') {
				// Like after a rename, which withdraws and registers the environment again while sharing stays on.
				sharing.state.set('disabled', undefined);
				sharing.state.set('connecting', undefined);
				sharing.state.set('enabled', undefined);
			} else if (change === 'Dev Tunnels chosen') {
				// Choosing Dev Tunnels changes the method first, and that withdraws the GitHub environment.
				await configuration.updateValue(AgentHostRemoteConnectionsSettingId, 'devTunnel');
				await sharing.setEnabled(false);
			} else if (change === 'Dev Tunnels chosen in another window, promoting the tunnel before this one reads the method') {
				remoteTunnel.mode = { ...secondary, secondary: false };
				await configuration.updateValue(AgentHostRemoteConnectionsSettingId, 'devTunnel');
				await timeout(0);
				remoteTunnel.fireMode(remoteTunnel.mode);
				await sharing.setEnabled(false);
			} else if (change === 'Dev Tunnels chosen in another window, read after its other changes') {
				configuration.writeElsewhere(AgentHostRemoteConnectionsSettingId, 'devTunnel');
				remoteTunnel.fireMode({ ...secondary, secondary: false });
				await sharing.setEnabled(false);
			} else if (change === 'sharing turned off before this window applies Dev Tunnels') {
				// This window may have read the tunnel as shared next to the GitHub environment before another window turned sharing off.
				remoteTunnel.staleMode = secondary;
				await remoteTunnel.stopTunnel();
				await sharing.setEnabled(false);
				await configuration.updateValue(AgentHostRemoteConnectionsSettingId, 'devTunnel');
			}
			await timeout(0);
			assert.deepStrictEqual(remoteTunnel.mode.active ? { secondary: !!remoteTunnel.mode.secondary } : 'off', {
				'GitHub environment turned off': 'off',
				'GitHub environment registered again': { secondary: true },
				'Dev Tunnels chosen': { secondary: false },
				'Dev Tunnels chosen in another window, promoting the tunnel before this one reads the method': { secondary: false },
				'Dev Tunnels chosen in another window, read after its other changes': { secondary: false },
				'sharing turned off before this window applies Dev Tunnels': 'off',
				'GitHub environment off at startup': 'off',
			}[change]);
		});
	}

	for (const change of ['Dev Tunnel stopped', 'Dev Tunnel off at startup', 'Dev Tunnel restored late at startup', 'Dev Tunnel stopped after another window chose GitHub Environments'] as const) {
		test(`a GitHub environment shared next to the Dev Tunnel and the ${change}`, async () => {
			const remoteTunnel = store.add(new TestRemoteTunnelService());
			const configuration = backendConfiguration();
			const sharing = new TestMissionControlSharingService();
			await sharing.setEnabled(true, { nextToDevTunnel: true });
			const active: ActiveTunnelMode = { active: true, asService: false, session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' } };
			if (change === 'Dev Tunnel restored late at startup') {
				remoteTunnel.deferInitialState();
			} else if (change !== 'Dev Tunnel off at startup') {
				remoteTunnel.mode = active;
			}
			store.add(new TunnelHostContribution(
				new MockContextKeyService(), remoteTunnel, new NullActionViewItemService(), configuration,
				sharing, store.add(new NullLogService()), new TestNotificationService(),
			));
			await timeout(0);
			if (change === 'Dev Tunnel stopped') {
				await remoteTunnel.stopTunnel();
			} else if (change === 'Dev Tunnel restored late at startup') {
				remoteTunnel.completeInitialState(active, { type: 'connecting' });
			} else if (change === 'Dev Tunnel stopped after another window chose GitHub Environments') {
				// That window keeps the GitHub environment and stops the tunnel before this window reads the method.
				configuration.writeElsewhere(AgentHostRemoteConnectionsSettingId, 'githubEnvironment');
				await remoteTunnel.stopTunnel();
			}
			await timeout(0);
			assert.deepStrictEqual(sharing.calls, {
				'Dev Tunnel stopped': [true, false],
				'Dev Tunnel off at startup': [true, false],
				'Dev Tunnel restored late at startup': [true],
				'Dev Tunnel stopped after another window chose GitHub Environments': [true],
			}[change]);
		});
	}

	for (const disposed of [false, true]) {
		test(`ignores stale active initial tunnel state after ${disposed ? 'disposal' : 'a newer inactive mode'}`, async () => {
			const remoteTunnel = store.add(new TestRemoteTunnelService());
			remoteTunnel.deferInitialState();
			const contribution = store.add(new TunnelHostContribution(
				new MockContextKeyService(), remoteTunnel, new NullActionViewItemService(), backendConfiguration('missionControl'),
				new TestMissionControlSharingService(), store.add(new NullLogService()), new TestNotificationService(),
			));
			if (disposed) {
				contribution.dispose();
			} else {
				remoteTunnel.fireMode(INACTIVE_TUNNEL_MODE);
			}
			remoteTunnel.completeInitialState({
				active: true,
				asService: false,
				session: { providerId: 'github', sessionId: 'session', accountLabel: 'Account' },
			}, { type: 'connecting' });
			await timeout(0);
			assert.deepStrictEqual({ mode: remoteTunnel.mode, stops: remoteTunnel.stops }, { mode: INACTIVE_TUNNEL_MODE, stops: 0 });
		});
	}

	test('renames a tunnel through quick input and persists the hostname override', async () => {
		const quickInputService = new TestQuickInputService();
		const configurationService = new TestConfigurationService();
		quickInputService.result = 'renamed-tunnel';

		await promptToRenameRemoteTunnel(quickInputService, configurationService, 'old-tunnel');

		assert.deepStrictEqual({
			input: {
				title: quickInputService.options?.title,
				value: quickInputService.options?.value,
				placeHolder: quickInputService.options?.placeHolder,
			},
			updates: configurationService.updates,
		}, {
			input: {
				title: 'Rename Tunnel',
				value: 'old-tunnel',
				placeHolder: 'Leave blank to use this machine\'s host name.',
			},
			updates: [{ key: CONFIGURATION_KEY_HOST_NAME, value: 'renamed-tunnel', target: ConfigurationTarget.USER }],
		});
	});
});
