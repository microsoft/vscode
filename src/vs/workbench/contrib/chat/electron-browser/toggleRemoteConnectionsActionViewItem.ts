/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/tunnelHost.css';
import * as dom from '../../../../base/browser/dom.js';
import { IManagedHover, IManagedHoverContent } from '../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { renderLabelWithIcons } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { BaseActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Action, IAction, IActionRunner, toAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ActionWidgetDropdownActionViewItem } from '../../../../platform/actions/browser/actionWidgetDropdownActionViewItem.js';
import { IActionListOptions } from '../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetDropdownAction } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { GitHubEnvironmentsEnabledSettingId, IMissionControlSharingService } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IRemoteTunnelService } from '../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { RemoteTunnelCommandIds } from '../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { IPreferencesService } from '../../../services/preferences/common/preferences.js';
import { getDevTunnelsDetail, getGitHubEnvironmentsDetail, getOffDetail, getSharingSwitchDetail, IRemoteTunnelAccessState, RemoteConnectionsCompactMenuSettingId, RemoteConnectionsMethod, RemoteConnectionsSharing, RemoteConnectionsShowConnectedDevicesSettingId, RemoteConnectionsState, setUpCopilot, TUNNEL_ACCESS_DOCS_URL } from './remoteConnectionsSharing.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { getManagedSupportUrl, IManagedSettingsService } from '../../../../platform/policy/common/copilotManagedSettings.js';
import { logSettingExperimentTrigger, logUnconfiguredSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { getOrganizationSupportActionLabel, getOrganizationSupportActionTooltip, openOrganizationSupport } from '../../../services/policies/common/organizationSupport.js';

export interface IRemoteConnectionsActionViewItemOptions {
	/** Adds a separate menu entry after the connection methods, e.g. to manage remote environments. */
	readonly getManagementAction?: () => IAction | undefined;
}

function getConnectedDevicesLabel(count: number): string {
	return count === 1
		? localize('remoteConnections.oneDeviceConnected', "1 device connected")
		: localize('remoteConnections.devicesConnected', "{0} devices connected", count);
}

class RemoteConnectionsDropdownActionViewItem extends ActionWidgetDropdownActionViewItem {
	private _badge: HTMLElement | undefined;
	private _badgeCount = 0;
	/** Fires as the menu opens and closes. */
	readonly onDidChangeMenuVisibility = this.onDidChangeDropdownVisibility;

	protected override renderLabel(element: HTMLElement) {
		element.classList.add('tunnel-host-toggle');
		const icon = dom.append(element, dom.$('span.tunnel-host-icon', { 'aria-hidden': 'true' }));
		icon.append(...renderLabelWithIcons(`$(${Codicon.radioTower.id})`));
		// The accessible name carries the count, see `RemoteConnectionsActionViewItem._updateDropdownState`.
		this._badge = dom.append(element, dom.$('span.tunnel-host-badge', { 'aria-hidden': 'true' }));
		this._renderBadge();
		return super.renderLabel(element);
	}

	/** Shows the number of connected devices on the icon; `0` hides it. */
	setBadgeCount(count: number): void {
		this._badgeCount = count;
		this._renderBadge();
	}

	private _renderBadge(): void {
		if (this._badge) {
			this._badge.textContent = this._badgeCount > 0 ? String(this._badgeCount) : '';
			this._badge.classList.toggle('hidden', this._badgeCount === 0);
		}
	}

	protected override setAriaLabelAttributes(element: HTMLElement): void {
		super.setAriaLabelAttributes(element);
		element.setAttribute('aria-label', this.action.tooltip || this.action.label);
	}
}

export class RemoteConnectionsActionViewItem extends BaseActionViewItem {

	private readonly _primaryAction: ToggleRemoteConnectionsActionViewItem;
	private readonly _dropdown: RemoteConnectionsDropdownActionViewItem;
	private readonly _sharing: RemoteConnectionsSharing;
	private readonly _onDidChangeConnectionMethods = this._register(new Emitter<void>());
	/** The support URL behind the policy footer of the last opened menu, if it showed that footer. */
	private _policyFooterSupportUrl: { readonly url: string | undefined } | undefined;

	constructor(
		action: IAction,
		private readonly _isChatInput: boolean,
		private readonly _options: IRemoteConnectionsActionViewItemOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@IPreferencesService private readonly _preferencesService: IPreferencesService,
		@IManagedSettingsService private readonly _managedSettingsService: IManagedSettingsService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
		@ICommandService private readonly _commandService: ICommandService,
	) {
		super(undefined, action);

		this._primaryAction = this._register(instantiationService.createInstance(ToggleRemoteConnectionsActionViewItem, action));
		this._sharing = this._register(instantiationService.createInstance(RemoteConnectionsSharing, this._primaryAction, async () => this.action.run(this._context), this._isChatInput ? 'chatInput' : 'titleBar'));
		const dropdownAction = this._register(new Action('remoteConnections.selectMethod', localize('remoteConnections.label', "Remote Connections")));
		this._dropdown = this._register(instantiationService.createInstance(RemoteConnectionsDropdownActionViewItem,
			dropdownAction,
			{
				actionProvider: { getActions: () => this._getConnectionMethods(), onDidChangeActions: this._onDidChangeConnectionMethods.event },
				listOptionsProvider: { getListOptions: () => this._getListOptions() },
			},
		));
		this._register(this._primaryAction.onDidChangeState(() => this._updateDropdownState()));
		const remoteDeviceCount = this._agentHostService.remoteDeviceCount;
		if (remoteDeviceCount) {
			this._register(autorun(reader => {
				remoteDeviceCount.read(reader);
				this._updateDropdownState();
			}));
		}
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(RemoteConnectionsShowConnectedDevicesSettingId)) {
				this._updateDropdownState();
			}
		}));
		// The policy footer's link is resolved when the menu opens, so it closes rather than going stale.
		this._register(this._managedSettingsService.onDidChangeManagedSettings(() => {
			if (this._policyFooterSupportUrl && getManagedSupportUrl(this._managedSettingsService) !== this._policyFooterSupportUrl.url) {
				this._dropdown.hide();
			}
		}));
		// The offered methods and the rename target are also resolved when the menu opens, e.g. while the Dev Tunnel state loads.
		const openMenu = this._register(new MutableDisposable());
		const getOffer = () => `${this._sharing.usesSharingSwitch()}:${this._sharing.nameMethod}`;
		const getShownMethod = () => this._sharing.pendingMethod ?? this._sharing.activeMethod;
		this._register(this._dropdown.onDidChangeMenuVisibility(visible => {
			if (!visible) {
				openMenu.clear();
				return;
			}
			const availability = this._sharing.gitHubEnvironmentsAvailability;
			const offer = getOffer();
			let shownMethod = getShownMethod();
			openMenu.value = this._sharing.onDidChange(() => {
				if (this._sharing.gitHubEnvironmentsAvailability !== availability) {
					// Every experiment arm closes the menu, so the arms can only differ once it opens again.
					this._dropdown.hide();
					return;
				}
				// Logged in every experiment arm, as the arms keep or close the open menu.
				this._sharing.logOfferDevTunnelExperimentTrigger();
				if (getOffer() !== offer) {
					this._dropdown.hide();
					return;
				}
				// The open menu follows the state a choice leads to, e.g. when sign-in is canceled or an active Dev Tunnel finishes loading.
				const method = getShownMethod();
				if (method !== shownMethod) {
					shownMethod = method;
					this._onDidChangeConnectionMethods.fire();
				}
			});
		}));
	}

	override set actionRunner(actionRunner: IActionRunner) {
		super.actionRunner = actionRunner;
		this._primaryAction.actionRunner = actionRunner;
		this._dropdown.actionRunner = actionRunner;
	}

	override get actionRunner(): IActionRunner {
		return super.actionRunner;
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context);
		this._primaryAction.setActionContext(context);
		this._dropdown.setActionContext(context);
	}

	override render(container: HTMLElement): void {
		const dropdown = this._dropdown;
		dropdown.render(container);
		this.element = dropdown.element;
		this._updateDropdownState();
		this._updateTabStops();
	}

	override focus(_fromRight?: boolean): void {
		this._dropdown.focus();
	}

	override blur(): void {
		this._primaryAction.blur();
		this._dropdown.blur();
		this._updateTabStops();
	}

	override setFocusable(focusable: boolean): void {
		this._dropdown.setFocusable(focusable);
		this._updateTabStops();
	}

	protected override updateEnabled(): void {
		this._dropdown.action.enabled = this.isEnabled();
		this._updateTabStops();
	}

	private _updateTabStops(): void {
		if (this._isChatInput) {
			// Chat input controls keep a Tab stop independently of toolbar focus.
			this._primaryAction.setFocusable(this.isEnabled());
			this._dropdown.setFocusable(this.isEnabled());
		}
	}

	private _updateDropdownState(): void {
		const dropdown = this._dropdown;
		const state = this._primaryAction.getState();
		dropdown.action.enabled = this.isEnabled();
		const label = state.isSharing || state.isConnecting
			? this._primaryAction.getAriaLabel()
			: localize('remoteConnections.offLabel', "Remote Connections: Off");
		const devices = this._getConnectedDeviceCount();
		dropdown.action.tooltip = devices > 0
			? localize('remoteConnections.labelWithDevices', "{0} ({1})", label, getConnectedDevicesLabel(devices))
			: label;
		dropdown.setBadgeCount(devices);
		dropdown.element?.classList.toggle('sharing', state.isSharing);
		dropdown.element?.classList.toggle('connecting', state.isConnecting);
	}

	/** Other devices connected while this computer is shared, `0` when not shared. */
	private _getConnectedDeviceCount(): number {
		// Read in every experiment arm, so that the trigger below is too.
		const count = this._agentHostService.remoteDeviceCount?.get() ?? 0;
		if (!this._primaryAction.getState().isSharing || count === 0) {
			return 0;
		}
		logUnconfiguredSettingExperimentTrigger(this._telemetryService, this._configurationService, RemoteConnectionsShowConnectedDevicesSettingId);
		return this._configurationService.getValue<boolean>(RemoteConnectionsShowConnectedDevicesSettingId) === true ? count : 0;
	}

	private _getListOptions(): IActionListOptions {
		const options: IActionListOptions = {
			minWidth: 300,
			maxWidth: 320,
			wrapDetails: !this._isCompactMenu(),
			...this._getNameHeader(),
			widgetClassName: 'remote-connections-picker',
			hideDefaultKeybindingTooltip: true,
		};
		const availability = this._sharing.gitHubEnvironmentsAvailability;
		if (availability === 'copilotRequired') {
			this._policyFooterSupportUrl = undefined;
			const label = localize('remoteConnections.setUpCopilot', "Set Up Copilot");
			return {
				...options,
				footerText: localize('remoteConnections.copilotRequiredFooter', "GitHub Environments requires GitHub Copilot. {0}", label),
				footerAction: toAction({
					id: 'remoteConnections.setUpCopilot',
					label,
					tooltip: localize('remoteConnections.setUpCopilotTooltip', "Set Up GitHub Copilot to Use GitHub Environments"),
					run: async () => {
						this._dropdown.hide();
						await setUpCopilot(this._commandService);
					},
				}),
			};
		}
		if (availability !== 'policyDisabled') {
			this._policyFooterSupportUrl = undefined;
			return options;
		}
		const supportUrl = getManagedSupportUrl(this._managedSettingsService);
		this._policyFooterSupportUrl = { url: supportUrl };
		const label = supportUrl ? getOrganizationSupportActionLabel() : localize('remoteConnections.viewSetting', "View Setting");
		const requireSSOUnsatisfied = this._sharing.gitHubEnvironmentsHostPolicy === 'requireSSOUnsatisfied';
		return {
			...options,
			footerText: requireSSOUnsatisfied
				? localize('remoteConnections.requireSSOFooter', "GitHub Environments requires an account in an organization approved by your administrator. {0}", label)
				: supportUrl
					? localize('remoteConnections.policyFooterWithSupport', "GitHub Environments is disabled by your organization. {0}", label)
					: localize('remoteConnections.policyFooter', "GitHub Environments is disabled by your organization. Contact your administrator. {0}", label),
			footerAction: supportUrl
				? toAction({
					id: 'remoteConnections.organizationSupport',
					label,
					tooltip: getOrganizationSupportActionTooltip(supportUrl),
					run: async () => {
						this._dropdown.hide();
						await openOrganizationSupport(this._openerService, supportUrl);
					},
				})
				: toAction({
					id: 'remoteConnections.viewSetting',
					label,
					tooltip: localize('remoteConnections.viewManagedSetting', "View the Organization-Managed GitHub Environments Setting"),
					run: async () => {
						this._dropdown.hide();
						await this._preferencesService.openSettings({ query: `@id:${GitHubEnvironmentsEnabledSettingId}` });
					},
				}),
		};
	}

	/** Shows the name this computer is shared under above the connection methods, linked to rename it. */
	private _getNameHeader(): Pick<IActionListOptions, 'headerIcon' | 'headerText' | 'headerAction'> {
		const state = this._sharing.getState();
		const nameMethod = this._sharing.nameMethod;
		const name = this._sharing.name;
		const headerText = name
			// The sharing switch keeps the menu open while sharing starts or stops, so its header doesn't depend on that.
			? this._sharing.usesSharingSwitch()
				? localize('remoteConnections.sharingName', "Sharing name: {0}", name)
				: state.isSharing
					? nameMethod === 'githubEnvironment'
						? localize('remoteConnections.registeredEnvironment', "Registered as GitHub environment: {0}", name)
						: localize('remoteConnections.sharedTunnel', "Shared as Dev Tunnel: {0}", name)
					: state.isConnecting
						? localize('remoteConnections.connectingName', "Connecting as: {0}", name)
						: localize('remoteConnections.name', "Will be shared as: {0}", name)
			: this._sharing.namesLoaded
				? localize('remoteConnections.nameUnavailable', "Remote name unavailable.")
				: localize('remoteConnections.loadingName', "Loading remote name...");
		return {
			headerIcon: Codicon.deviceDesktop,
			headerText,
			headerAction: name ? toAction({
				id: 'remoteConnections.rename',
				label: name,
				tooltip: localize('remoteConnections.rename', "Rename Remote Environment"),
				enabled: this.isEnabled() && !state.isConnecting,
				run: () => this._rename(nameMethod),
			}) : undefined,
		};
	}

	private async _rename(nameMethod: Exclude<RemoteConnectionsMethod, 'off'>): Promise<void> {
		if (!this.isEnabled() || this._sharing.getState().isConnecting || nameMethod !== this._sharing.nameMethod) {
			return;
		}
		this._dropdown.hide();
		await this._sharing.rename();
	}

	private _isCompactMenu(): boolean {
		return this._configurationService.getValue<boolean>(RemoteConnectionsCompactMenuSettingId) === true;
	}

	private _getConnectionMethods(): IActionWidgetDropdownAction[] {
		// The menu is opening, in every experiment arm, before the arms render it differently.
		logSettingExperimentTrigger(this._telemetryService, RemoteConnectionsCompactMenuSettingId);
		this._sharing.logOfferDevTunnelExperimentTrigger();
		const compact = this._isCompactMenu();
		const sharingSwitch = this._sharing.usesSharingSwitch();
		const methods = sharingSwitch ? [this._getSharingSwitch()] : this._getMethodChoices(compact);
		const management = this._options.getManagementAction?.();
		if (management) {
			// Uncategorized entries sort last, so the connection methods need their own category to stay first.
			for (const method of methods) {
				method.category = { label: 'methods', order: 0 };
			}
			methods.push({
				...toAction({
					id: management.id,
					label: management.label,
					tooltip: management.tooltip,
					enabled: management.enabled,
					run: () => management.run(),
				}),
				...(compact
					? { hover: management.tooltip ? { content: management.tooltip } : undefined, ariaDescription: management.tooltip || undefined }
					: { labelIcon: Codicon.settingsGear }),
				// Keeps the label aligned with the checkable connection methods.
				...(sharingSwitch ? {} : { icon: Codicon.blank }),
				category: { label: 'management', order: 1 },
			});
		}
		return methods;
	}

	/** A switch that shares this computer as a GitHub environment, see {@link RemoteConnectionsSharing.usesSharingSwitch}. */
	private _getSharingSwitch(): IActionWidgetDropdownAction {
		// Shows the state the last choice leads to, also from another surface, while it is being applied.
		const shown = this._sharing.pendingMethod ?? this._sharing.activeMethod;
		const label = localize('remoteConnections.accessFromYourDevices', "Access from Your Devices");
		const detail = getSharingSwitchDetail(shown);
		return {
			// Not checkable, so the row reads as a menu item holding a switch rather than as a checkbox.
			...toAction({ id: 'remoteConnections.sharing', label, run: () => { } }),
			standaloneToggle: {
				label,
				checked: shown !== 'off',
				onChange: checked => this._selectConnectionMethod(checked ? 'githubEnvironment' : 'off'),
			},
			// The switch shares the row with the label, so the explanation is a hover and the accessible description.
			hover: { content: detail },
			ariaDescription: detail,
		};
	}

	private _getMethodChoices(compact: boolean): IActionWidgetDropdownAction[] {
		// The compact menu moves each method's explanation from a second line to a hover and the accessible description.
		const explain = (explanation: string): Pick<IActionWidgetDropdownAction, 'detail' | 'hover' | 'ariaDescription'> => compact
			? { hover: { content: explanation }, ariaDescription: explanation }
			: { detail: explanation };
		const environments = this._sharing.gitHubEnvironmentsAvailability;
		// Checks the method chosen last, also in another surface, while choices are being applied.
		const active = this._sharing.pendingMethod ?? this._sharing.activeMethod;
		const methods: IActionWidgetDropdownAction[] = [
			{
				...toAction({
					id: 'remoteConnections.off',
					label: localize('remoteConnections.off', "Off"),
					checked: active === 'off',
					run: () => this._selectConnectionMethod('off'),
				}),
				labelIcon: compact ? undefined : Codicon.circleSlash,
				...explain(getOffDetail()),
			},
		];
		if (environments !== 'unavailable') {
			methods.push({
				...toAction({
					id: 'remoteConnections.githubEnvironment',
					label: compact
						? localize('remoteConnections.githubEnvironmentMethod', "GitHub Environment")
						: localize('remoteConnections.githubEnvironment', "GitHub Environments"),
					enabled: environments === 'enabled',
					checked: active === 'githubEnvironment',
					run: () => this._selectConnectionMethod('githubEnvironment'),
				}),
				labelIcon: environments === 'policyDisabled' ? Codicon.briefcase : environments === 'copilotRequired' ? Codicon.copilot : compact ? undefined : Codicon.github,
				...explain(getGitHubEnvironmentsDetail(environments, this._sharing.gitHubEnvironmentsHostPolicy)),
			});
		}
		methods.push({
			...toAction({
				id: 'remoteConnections.devTunnel',
				label: compact
					? localize('remoteConnections.devTunnelMethod', "Dev Tunnel")
					: localize('remoteConnections.devTunnel', "Dev Tunnels"),
				checked: active === 'devTunnel',
				run: () => this._selectConnectionMethod('devTunnel'),
			}),
			labelIcon: compact ? undefined : Codicon.radioTower,
			...explain(getDevTunnelsDetail()),
		});
		return methods;
	}

	private async _selectConnectionMethod(method: RemoteConnectionsMethod): Promise<void> {
		if (!this.isEnabled()) {
			return;
		}
		await this._sharing.selectMethod(method);
	}
}

export class ToggleRemoteConnectionsActionViewItem extends BaseActionViewItem {

	private readonly _onDidChangeState = this._register(new Emitter<void>());
	readonly onDidChangeState = this._onDidChangeState.event;
	private _iconElement: HTMLElement | undefined;
	private _hover: IManagedHover | undefined;
	private readonly _state: RemoteConnectionsState;

	constructor(
		action: IAction,
		@IRemoteTunnelService remoteTunnelService: IRemoteTunnelService,
		@IHoverService private readonly _hoverService: IHoverService,
		@IProductService private readonly _productService: IProductService,
		@IConfigurationService configurationService: IConfigurationService,
		@IMissionControlSharingService missionControlSharingService: IMissionControlSharingService,
	) {
		super(undefined, action);

		this._state = this._register(new RemoteConnectionsState(remoteTunnelService, configurationService, missionControlSharingService));
		this._register(this._state.onDidChangeState(() => this._updateState()));
	}

	override render(container: HTMLElement): void {
		super.render(container);

		if (!this.element) {
			return;
		}

		this.element.classList.add('tunnel-host-toggle');
		this.element.tabIndex = 0;
		this.element.role = 'button';

		this._iconElement = dom.append(this.element, dom.$('span.tunnel-host-icon'));
		this._iconElement.append(...renderLabelWithIcons(`$(${Codicon.radioTower.id})`));

		const hoverDelegate = getDefaultHoverDelegate('element');
		this._hover = this._register(this._hoverService.setupManagedHover(
			hoverDelegate, this.element, this._getHoverContent()
		));

		this._updateState();
	}

	private _updateState(): void {
		const state = this.getState();
		this._onDidChangeState.fire();
		if (!this.element) {
			return;
		}

		this.element.classList.toggle('sharing', state.isSharing);
		this.element.classList.toggle('connecting', state.isConnecting);
		this._hover?.update(this._getHoverContent());
		this.element.setAttribute('aria-label', this.getAriaLabel());
		this.element.setAttribute('aria-pressed', String(state.isSharing));

	}

	private _usesMissionControl(): boolean {
		return this._state.usesGitHubEnvironment;
	}

	getState(): IRemoteTunnelAccessState {
		return this._state.getState();
	}

	get isDevTunnelStateLoaded(): boolean {
		return this._state.isDevTunnelStateLoaded;
	}

	private _getHoverContent(): IManagedHoverContent {
		if (this._usesMissionControl()) {
			return localize('missionControlSharing.hover', "{0}\n\n{1}",
				this.getAriaLabel(),
				getGitHubEnvironmentsDetail('enabled'),
			);
		}
		const lines: string[] = [];
		const state = this.getState();

		if (state.isConnecting) {
			lines.push(localize('tunnelHost.hover.connecting', "Establishing tunnel connection..."));
		} else if (state.isSharing) {
			lines.push(state.tunnelName
				? localize('tunnelHost.hover.sharing', "Remote Tunnel Access is enabled via tunnel '{0}'", state.tunnelName)
				: localize('tunnelHost.hover.enabled', "Remote Tunnel Access is enabled"));
		} else {
			const agentsUrl = this._productService.webUrl ? `${this._productService.webUrl.replace(/\/$/, '')}/agents` : undefined;
			lines.push(agentsUrl
				? localize('tunnelHost.hover.idle', "Allow connections from your other machines and {0}", `[${agentsUrl.replace(/https?:\/\//, '')}](${agentsUrl})`)
				: localize('tunnelHost.hover.idle.noWebUrl', "Allow connections from your other machines"));
		}

		lines.push(localize('tunnelHost.hover.method', "Connection method: Dev Tunnels"));
		lines.push(`[${localize('tunnelHost.hover.showOutput', "Show Output")}](command:${RemoteTunnelCommandIds.showLog}) | [${localize('tunnelHost.hover.renameTunnel', "Rename Tunnel")}](command:${RemoteTunnelCommandIds.rename}) | [${localize('tunnelHost.hover.learnMore', "Learn More")}](${TUNNEL_ACCESS_DOCS_URL})`);

		const md = new MarkdownString(lines.join('\n\n'), { isTrusted: { enabledCommands: [RemoteTunnelCommandIds.showLog, RemoteTunnelCommandIds.rename] } });
		return { markdown: md, markdownNotSupportedFallback: lines[0] };
	}

	getAriaLabel(): string {
		const state = this.getState();
		if (this._usesMissionControl()) {
			return state.isConnecting
				? localize('missionControlSharing.connecting', "Registering GitHub environment...")
				: state.isSharing
					? localize('missionControlSharing.enabled', "Remote Connections via GitHub environment are enabled")
					: localize('missionControlSharing.disabled', "Allow Remote Connections via GitHub environment");
		}
		if (state.isConnecting) {
			return localize('tunnelHost.hover.connecting', "Establishing tunnel connection...");
		}
		if (state.isSharing) {
			return state.tunnelName
				? localize('tunnelHost.ariaLabel.remoteTunnelAccess', "Remote Tunnel Access is enabled via tunnel '{0}'", state.tunnelName)
				: localize('tunnelHost.hover.enabled', "Remote Tunnel Access is enabled");
		}
		const agentsUrl = this._productService.webUrl ? `${this._productService.webUrl.replace(/\/$/, '')}/agents` : undefined;
		return agentsUrl
			? localize('tunnelHost.hover.idle.ariaLabel', "Allow connections from your other machines and {0}", agentsUrl.replace(/https?:\/\//, ''))
			: localize('tunnelHost.hover.idle.ariaLabel.noWebUrl', "Allow connections from your other machines");
	}
}
