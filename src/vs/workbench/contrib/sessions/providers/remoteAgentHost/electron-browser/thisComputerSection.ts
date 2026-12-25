/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/thisComputerSection.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { alert } from '../../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IRadioOptionItem, Radio } from '../../../../../../base/browser/ui/radio/radio.js';
import { Switch } from '../../../../../../base/browser/ui/toggle/switch.js';
import { Action } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { WorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { GitHubEnvironmentsEnabledSettingId } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../../platform/opener/browser/link.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { CLOSE_MODAL_EDITOR_COMMAND_ID } from '../../../../../browser/parts/editor/editorCommands.js';
import { showWindowLogActionId } from '../../../../../services/log/common/logConstants.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { getSharingSwitchDetail, GitHubEnvironmentsAvailability, IRemoteConnectionsFailure, RemoteConnectionsMethod, RemoteConnectionsSharing, RemoteConnectionsState, setUpCopilot } from '../../../../chat/electron-browser/remoteConnectionsSharing.js';
import { RemoteTunnelCommandIds } from '../../../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID } from '../../../common/sessionCommands.js';

const methodLabels: Record<RemoteConnectionsMethod, string> = {
	off: localize('thisComputer.off', "Off"),
	githubEnvironment: localize('thisComputer.githubEnvironment', "GitHub Environment"),
	devTunnel: localize('thisComputer.devTunnel', "Dev Tunnel"),
};

const methodDescriptions: Record<RemoteConnectionsMethod, string> = {
	off: localize('thisComputer.offDescription', "Only this computer"),
	githubEnvironment: localize('thisComputer.githubEnvironmentDescription', "Velocity, browser, and Copilot apps"),
	devTunnel: localize('thisComputer.devTunnelDescription', "Velocity and browser"),
};

function getOptionLabel(method: RemoteConnectionsMethod): string {
	return localize('thisComputer.optionLabel', "{0}: {1}", methodLabels[method], methodDescriptions[method]);
}

/**
 * Shows how this computer is shared for remote connections, with a short description of each connection method,
 * above the table of other remote environments. Choosing a method applies it immediately.
 * When only GitHub environments are offered, a switch turns sharing on and off instead.
 * This is the treatment arm of the `sessions.chat.remoteEnvironments.sharingMethodDescriptions` experiment;
 * `SegmentedThisComputerSection` is its control arm.
 */
export class ThisComputerSection extends Disposable {

	readonly domNode: HTMLElement;
	private readonly sharing: RemoteConnectionsSharing;
	private readonly nameGroup: HTMLElement;
	private readonly name: HTMLElement;
	private readonly rename: Action;
	private readonly radioLabel: HTMLElement;
	private readonly radio: Radio;
	private readonly switchRow: HTMLElement;
	private readonly sharingSwitch: Switch;
	private readonly switchDescription: HTMLElement;
	private readonly policy: HTMLElement;
	private policyIcon: HTMLElement;
	private readonly policyMessage: HTMLElement;
	private readonly policyLink: Link;
	/** The availability the notice below the options explains, so its icon and link are only replaced when it changes. */
	private policyAvailability: GitHubEnvironmentsAvailability | undefined;
	private readonly status: HTMLElement;
	private readonly statusIcon: HTMLElement;
	private readonly statusText: HTMLElement;
	private readonly failure: HTMLElement;
	private readonly failureTitle: HTMLElement;
	private readonly failureDetail: HTMLElement;
	private readonly devTunnelAvailable: boolean;
	private readonly shareLabel = localize('thisComputer.accessFromOtherDevices', "Access from your other devices");
	private readonly policyText = localize('thisComputer.policyDisabled', "GitHub Environments is disabled by your organization. Contact your administrator.");
	private readonly requireSSOPolicyText = localize('thisComputer.requireSSOUnsatisfied', "GitHub Environments requires an account in an organization approved by your administrator.");
	private readonly copilotRequiredText: string;
	private methods: readonly RemoteConnectionsMethod[] = [];
	private shownMethod: RemoteConnectionsMethod = 'off';
	private itemsKey: string | undefined;
	/** Whether a switch turns sharing on and off in place of the options. */
	private usesSwitch = false;
	/** Whether the section is shown, as environment details can replace it. */
	private visible = false;
	/** The failure shown last, so a failure is announced only when it first shows. */
	private seenFailure: IRemoteConnectionsFailure | undefined;

	constructor(
		container: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService hoverService: IHoverService,
		@IPreferencesService preferencesService: IPreferencesService,
		@IProductService productService: IProductService,
	) {
		super();
		// Remote Tunnel Access only registers its commands when the product configures it, which builds from source don't.
		this.devTunnelAvailable = !!productService.tunnelApplicationConfig && !!productService.tunnelApplicationName;
		this.copilotRequiredText = this.devTunnelAvailable
			? localize('thisComputer.copilotRequired', "GitHub Environments requires GitHub Copilot. Share through a Dev Tunnel instead, or set up Copilot.")
			: localize('thisComputer.copilotRequiredWithoutDevTunnel', "GitHub Environments requires GitHub Copilot.");
		const state = this._register(instantiationService.createInstance(RemoteConnectionsState));
		this.sharing = this._register(instantiationService.createInstance(RemoteConnectionsSharing, state, () => commandService.executeCommand(TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID), 'remotesEditor'));

		const titleId = generateUuid();
		this.domNode = dom.append(container, dom.$('section.remotes-this-computer', { 'aria-labelledby': titleId }));
		this._register(toDisposable(() => this.domNode.remove()));

		const header = dom.append(this.domNode, dom.$('.remotes-this-computer-header'));
		dom.append(header, renderIcon(Codicon.deviceDesktop)).setAttribute('aria-hidden', 'true');
		dom.append(header, dom.$('h2.remotes-this-computer-title', { id: titleId }, localize('thisComputer.title', "This computer")));
		this.nameGroup = dom.append(header, dom.$('.remotes-this-computer-name-group'));
		this.name = dom.append(this.nameGroup, dom.$('span.remotes-this-computer-name'));
		this._register(hoverService.setupDelayedHover(this.name, () => ({
			content: localize('thisComputer.sharingName', "Sharing name: {0}", this.sharing.name ?? ''),
			style: HoverStyle.Pointer,
		})));
		this.rename = this._register(new Action('remotes.thisComputer.rename', localize('thisComputer.rename', "Rename Sharing Name"), ThemeIcon.asClassName(Codicon.edit), false, () => this.sharing.rename()));
		const toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, dom.append(this.nameGroup, dom.$('.remotes-this-computer-actions')), {
			ariaLabel: localize('thisComputer.actions', "This Computer Actions"),
		}));
		toolbar.setActions([this.rename]);

		const labelId = generateUuid();
		this.radioLabel = dom.append(this.domNode, dom.$('.remotes-this-computer-label', { id: labelId }, this.shareLabel));
		// Choosing a method starts or stops sharing, so arrow keys only move focus.
		this.radio = this._register(new Radio({ items: [], arrowKeyBehavior: 'focus', className: 'segmented' }));
		// Each option has a label and a short description, so selection and keyboard focus look distinct.
		this.radio.domNode.classList.add('multi-line', 'remotes-this-computer-options');
		this.radio.domNode.setAttribute('aria-labelledby', labelId);
		this.domNode.appendChild(this.radio.domNode);
		// Activating the selected option applies it again, so choosing Off again retries a failed stop.
		this._register(this.radio.onDidActivate(index => { void this.sharing.selectMethod(this.methods[index]); }));

		// Takes the place of the options when only GitHub environments are offered.
		this.switchRow = dom.append(this.domNode, dom.$('.remotes-this-computer-switch'));
		const switchHeading = dom.append(this.switchRow, dom.$('.remotes-this-computer-switch-heading'));
		const switchLabel = dom.append(switchHeading, dom.$('.remotes-this-computer-switch-label', { id: generateUuid() }, this.shareLabel));
		// The description below explains the switch, so it has no hover.
		this.sharingSwitch = this._register(new Switch({ ariaLabel: this.shareLabel, title: false }));
		this.sharingSwitch.domNode.setAttribute('aria-labelledby', switchLabel.id);
		switchHeading.appendChild(this.sharingSwitch.domNode);
		this._register(this.sharingSwitch.onChange(checked => { void this.sharing.selectMethod(checked ? 'githubEnvironment' : 'off'); }));
		this.switchDescription = dom.append(this.switchRow, dom.$('p.remotes-this-computer-switch-description', { id: generateUuid() }));

		// A disabled option cannot be focused, so the reason GitHub Environments cannot be chosen and its next step stay outside the options.
		this.policy = dom.append(this.domNode, dom.$('p.remotes-this-computer-policy', { id: generateUuid() }));
		this.policyIcon = dom.append(this.policy, renderIcon(Codicon.briefcase));
		this.policyIcon.setAttribute('aria-hidden', 'true');
		this.policyMessage = dom.append(this.policy, dom.$('span'));
		this.policyLink = this._register(instantiationService.createInstance(Link, this.policy, { label: '', href: '#' }, {
			opener: () => {
				if (this.policyAvailability === 'copilotRequired') {
					void setUpCopilot(commandService);
				} else {
					void preferencesService.openSettings({ query: `@id:${GitHubEnvironmentsEnabledSettingId}` });
				}
			}
		}));

		// Stays rendered while empty, so screen readers announce later changes, and keeps its line so the content below doesn't move.
		this.status = dom.append(this.domNode, dom.$('p.remotes-this-computer-status', { role: 'status' }));
		this.statusIcon = dom.append(this.status, dom.$('span.remotes-this-computer-status-icon', { 'aria-hidden': 'true' }));
		this.statusText = dom.append(this.status, dom.$('span.remotes-this-computer-status-text'));

		// Not a live region: the sharing service reports most failures in a notification, and the others are announced when they appear.
		this.failure = dom.append(this.domNode, dom.$('.remotes-this-computer-failure', { id: generateUuid() }));
		const failureTitle = dom.append(this.failure, dom.$('p.remotes-this-computer-failure-title'));
		dom.append(failureTitle, renderIcon(Codicon.error)).setAttribute('aria-hidden', 'true');
		this.failureTitle = dom.append(failureTitle, dom.$('span'));
		this.failureDetail = dom.append(this.failure, dom.$('p.remotes-this-computer-failure-detail'));
		const failureActions = dom.append(this.failure, dom.$('.remotes-this-computer-failure-actions'));
		const retry = this._register(new Button(failureActions, { ...defaultButtonStyles, secondary: true }));
		retry.label = localize('thisComputer.tryAgain', "Try Again");
		this._register(retry.onDidClick(() => {
			const failure = this.sharing.failure;
			if (failure) {
				// Choosing the method again also retries a failed stop.
				void this.sharing.selectMethod(failure.method);
				// The failure and its actions hide while the choice is applied again.
				if (this.usesSwitch) {
					this.sharingSwitch.domNode.focus();
				} else {
					this.radio.focusActiveItem();
				}
			}
		}));
		this._register(instantiationService.createInstance(Link, failureActions, {
			label: localize('thisComputer.openSharingLog', "Open Sharing Log"),
			href: '#',
		}, { opener: () => { void this.openSharingLog(); } }));

		this._register(this.sharing.onDidChange(() => this.update()));
		this.seenFailure = this.sharing.failure;
		this.update();
	}

	/** Sets whether the section is shown, as environment details can replace it. */
	setVisible(visible: boolean): void {
		if (visible !== this.visible) {
			this.visible = visible;
			if (visible) {
				this.sharing.logOfferDevTunnelExperimentTrigger();
			}
		}
	}

	/** Whether a switch turns sharing on and off in place of the options. Logs the experiment trigger, as callers describe the section by it. */
	usesSharingSwitch(): boolean {
		this.sharing.logOfferDevTunnelExperimentTrigger();
		return this.usesSwitch;
	}

	getAccessibilityContent(): string {
		const name = this.sharing.name;
		return [
			localize('thisComputer.title', "This computer"),
			...(name ? [localize('thisComputer.sharingName', "Sharing name: {0}", name)] : []),
			...(this.usesSwitch
				? [
					this.sharingSwitch.checked
						? localize('thisComputer.shareOn', "{0}: On", this.shareLabel)
						: localize('thisComputer.shareOff', "{0}: Off", this.shareLabel),
					this.switchDescription.textContent ?? '',
				]
				: [
					this.shareLabel,
					...this.methods.map(method => method === this.shownMethod
						? localize('thisComputer.selectedOption', "{0} (selected)", getOptionLabel(method))
						: getOptionLabel(method)),
				]),
			...(this.policy.hidden ? [] : [this.getPolicyText()]),
			...(this.statusText.textContent ? [this.statusText.textContent] : []),
			...(this.failure.hidden ? [] : [this.failureTitle.textContent ?? '', this.failureDetail.textContent ?? '']),
		].join('\n');
	}

	private async openSharingLog(): Promise<void> {
		const method = this.sharing.failure?.backend ?? (this.sharing.usesGitHubEnvironment ? 'githubEnvironment' : 'devTunnel');
		// The log opens in the workbench, behind the modal Remote Environments editor.
		await this.commandService.executeCommand(CLOSE_MODAL_EDITOR_COMMAND_ID);
		await this.commandService.executeCommand(method === 'devTunnel' ? RemoteTunnelCommandIds.showLog : showWindowLogActionId);
	}

	private update(): void {
		if (this.visible) {
			// Logged in every experiment arm as the section shows, before the arms render it differently.
			this.sharing.logOfferDevTunnelExperimentTrigger();
		}
		const state = this.sharing.getState();
		const active = this.sharing.activeMethod;
		// Shows the method chosen last, so the options do not snap back while choices are being applied.
		const pending = this.sharing.pendingMethod;
		const shown = this.shownMethod = pending ?? active;
		const availability = this.sharing.gitHubEnvironmentsAvailability;
		const usesSwitch = this.sharing.usesSharingSwitch();
		const methods: RemoteConnectionsMethod[] = [];
		if (!usesSwitch) {
			methods.push('off');
			if (availability !== 'unavailable' || shown === 'githubEnvironment') {
				methods.push('githubEnvironment');
			}
			if (this.devTunnelAvailable || shown === 'devTunnel') {
				methods.push('devTunnel');
			}
		}
		const itemsKey = usesSwitch ? 'switch' : `${methods.join(',')}:${availability}`;
		// Recreated controls keep focus on the same option, or on the switch that replaces the options.
		const focused = itemsKey !== this.itemsKey
			? this.usesSwitch
				? dom.isActiveElement(this.sharingSwitch.domNode) ? shown : undefined
				: this.methods.find((_method, index) => dom.isActiveElement(this.radio.optionElements[index]))
			: undefined;
		if (itemsKey !== this.itemsKey) {
			this.itemsKey = itemsKey;
			this.methods = methods;
			this.usesSwitch = usesSwitch;
			dom.setVisibility(!usesSwitch, this.radioLabel, this.radio.domNode);
			dom.setVisibility(usesSwitch, this.switchRow);
			if (!usesSwitch) {
				this.radio.setItems(methods.map(method => this.getItem(method, availability)));
				for (const [index, element] of this.radio.optionElements.entries()) {
					const method = methods[index];
					element.dataset.sharingMethod = method;
					dom.append(element, dom.$('span.remotes-this-computer-option-description', undefined, methodDescriptions[method]));
				}
			}
		}
		if (usesSwitch) {
			this.sharingSwitch.checked = shown !== 'off';
			this.switchDescription.textContent = getSharingSwitchDetail(shown);
			if (focused) {
				this.sharingSwitch.domNode.focus();
			}
		} else {
			this.radio.setActiveItem(methods.indexOf(shown));
			if (focused) {
				this.focusMethod(focused, availability);
			}
		}

		const name = this.sharing.name;
		this.nameGroup.hidden = !name;
		this.name.textContent = name ?? '';
		this.rename.enabled = !!name && !state.isConnecting;

		// The failure hides while choices are being applied; the sharing service clears it once its choice takes effect later.
		const failure = pending ? undefined : this.sharing.failure;

		const starting = (method: RemoteConnectionsMethod) => localize('thisComputer.starting', "Starting sharing via {0}...", methodLabels[method]);
		let icon: ThemeIcon | undefined;
		let text = '';
		let invitation = false;
		if (pending && pending !== active) {
			icon = ThemeIcon.modify(Codicon.loading, 'spin');
			text = pending === 'off' ? localize('thisComputer.stopping', "Stopping sharing...") : starting(pending);
		} else if (active !== 'off' && state.isConnecting) {
			icon = ThemeIcon.modify(Codicon.loading, 'spin');
			text = starting(active);
		} else if (active !== 'off') {
			icon = Codicon.radioTower;
			// A Dev Tunnel can be shared with a GitHub or a Microsoft account, depending on how it was turned on.
			text = active === 'githubEnvironment'
				? name
					? localize('thisComputer.sharingGitHubEnvironment', "Sharing as {0}. On another device, sign in with the same GitHub account and choose {0}.", name)
					: localize('thisComputer.sharingGitHubEnvironmentUnnamed', "Sharing this computer. On another device, sign in with the same GitHub account and choose this computer.")
				: name
					? localize('thisComputer.sharingDevTunnel', "Sharing as {0}. On another device, sign in with the same account and choose {0}.", name)
					: localize('thisComputer.sharingDevTunnelUnnamed', "Sharing this computer. On another device, sign in with the same account and choose this computer.");
			if (this.sharing.sharesGitHubEnvironmentNextToDevTunnel) {
				text = localize('thisComputer.sharingNextToDevTunnel', "{0} Also shared as a GitHub environment for GitHub Mobile.", text);
			}
		} else if (!failure && (usesSwitch || methods.length > 1)) {
			invitation = true;
			text = usesSwitch
				? localize('thisComputer.switchInvitation', "Turn on to use this computer's agents and folders from your other devices.")
				: localize('thisComputer.invitation', "Share this computer to use its agents and folders from your other devices.");
		}
		dom.clearNode(this.statusIcon);
		if (icon) {
			this.statusIcon.appendChild(renderIcon(icon));
		}
		this.statusText.textContent = text;
		this.status.classList.toggle('sharing', icon === Codicon.radioTower);
		this.status.classList.toggle('invitation', invitation);

		this.failure.hidden = !failure;
		// The failure takes the place of an empty status, so it doesn't leave a blank line above it.
		this.status.classList.toggle('replaced', !text && !!failure);
		this.failureTitle.textContent = !failure ? ''
			: failure.method === 'off' ? localize('thisComputer.stopFailed', "Sharing didn't stop.")
				: localize('thisComputer.startFailed', "Sharing via {0} didn't start.", methodLabels[failure.method]);
		this.failureDetail.textContent = failure?.message ?? '';
		// The failure below the options is no live region, because the sharing service reports most failures in a notification.
		if (failure && failure !== this.seenFailure && !failure.notified) {
			alert(`${this.failureTitle.textContent} ${failure.message}`);
		}
		this.seenFailure = failure;

		const currentPolicyText = this.getPolicyText();
		this.policyMessage.textContent = `${currentPolicyText} `;
		const notice = availability === 'policyDisabled' || availability === 'copilotRequired' ? availability : undefined;
		this.policy.hidden = !notice;
		if (notice && notice !== this.policyAvailability) {
			const icon = renderIcon(notice === 'copilotRequired' ? Codicon.copilot : Codicon.briefcase);
			icon.setAttribute('aria-hidden', 'true');
			this.policyIcon.replaceWith(icon);
			this.policyIcon = icon;
			this.policyLink.link = notice === 'copilotRequired'
				? {
					label: localize('thisComputer.setUpCopilot', "Set Up Copilot"),
					href: '#',
					title: localize('thisComputer.setUpCopilotTitle', "Set Up GitHub Copilot to Use GitHub Environments"),
				}
				: {
					label: localize('thisComputer.viewSetting', "View Setting"),
					href: '#',
					title: localize('thisComputer.viewManagedSetting', "View the Organization-Managed GitHub Environments Setting"),
				};
		}
		this.policyAvailability = notice;
		const descriptions = [this.policy, this.failure].filter(element => !element.hidden).map(element => element.id);
		const control = usesSwitch ? this.sharingSwitch.domNode : this.radio.domNode;
		if (usesSwitch) {
			descriptions.unshift(this.switchDescription.id);
		}
		if (descriptions.length) {
			control.setAttribute('aria-describedby', descriptions.join(' '));
		} else {
			control.removeAttribute('aria-describedby');
		}
	}

	/** Focuses the option of a method, or the selected option if that method is no longer offered or is disabled. */
	private focusMethod(method: RemoteConnectionsMethod, availability: GitHubEnvironmentsAvailability): void {
		const index = this.methods.indexOf(method);
		if (index !== -1 && !this.getItem(method, availability).disabled) {
			this.radio.focusItem(index);
		} else {
			this.radio.focusActiveItem();
		}
	}

	private getPolicyText(): string {
		if (this.sharing.gitHubEnvironmentsAvailability === 'copilotRequired') {
			return this.copilotRequiredText;
		}
		return this.sharing.gitHubEnvironmentsHostPolicy === 'requireSSOUnsatisfied' ? this.requireSSOPolicyText : this.policyText;
	}

	private getItem(method: RemoteConnectionsMethod, availability: GitHubEnvironmentsAvailability): IRadioOptionItem {
		return {
			text: methodLabels[method],
			ariaLabel: getOptionLabel(method),
			disabled: method === 'githubEnvironment' && availability !== 'enabled',
		};
	}
}
