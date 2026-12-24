/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/segmentedThisComputerSection.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { IManagedHover } from '../../../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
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
import { GITHUB_ENVIRONMENTS_DOCS_URL, GitHubEnvironmentsEnabledSettingId } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../../platform/opener/browser/link.js';
import { getDevTunnelsDetail, getGitHubEnvironmentsDetail, getOffDetail, getSharingSwitchDetail, GitHubEnvironmentsAvailability, RemoteConnectionsMethod, RemoteConnectionsSharing, RemoteConnectionsState, setUpCopilot } from '../../../../chat/electron-browser/remoteConnectionsSharing.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID } from '../../../common/sessionCommands.js';

function getMethodLabel(method: Exclude<RemoteConnectionsMethod, 'off'>): string {
	return method === 'devTunnel'
		? localize('segmentedThisComputer.devTunnels', "Dev Tunnels")
		: localize('segmentedThisComputer.githubEnvironments', "GitHub Environments");
}

/**
 * Shows how this computer is shared for remote connections and lets the user change
 * the connection method or its sharing name, above the table of other remote environments.
 * When only GitHub environments are offered, a switch turns sharing on and off instead.
 * This is the control arm of the `sessions.chat.remoteEnvironments.sharingMethodDescriptions` experiment; choosing a method applies it immediately.
 */
export class SegmentedThisComputerSection extends Disposable {

	readonly domNode: HTMLElement;
	private readonly sharing: RemoteConnectionsSharing;
	private readonly nameGroup: HTMLElement;
	private readonly name: HTMLElement;
	private readonly nameHover: IManagedHover;
	private readonly rename: Action;
	private readonly radio: Radio;
	private readonly methodLabel: HTMLElement;
	private readonly sharingSwitch: Switch;
	private readonly status: HTMLElement;
	private readonly policy: HTMLElement;
	private policyIcon: HTMLElement;
	private readonly policyMessage: HTMLElement;
	private readonly policyLink: Link;
	/** The availability the notice below the options explains, so its icon and link are only replaced when it changes. */
	private policyAvailability: GitHubEnvironmentsAvailability | undefined;
	private readonly allowLabel = localize('segmentedThisComputer.allowConnectionsHere', "Allow Connections Here");
	private readonly shareLabel = localize('segmentedThisComputer.accessFromOtherDevices', "Access from your other devices");
	private readonly policyText = localize('segmentedThisComputer.policyDisabled', "GitHub Environments is disabled by your organization. Contact your administrator.");
	private readonly requireSSOPolicyText = localize('segmentedThisComputer.requireSSOUnsatisfied', "GitHub Environments requires an account in an organization approved by your administrator.");
	private readonly copilotRequiredText = localize('segmentedThisComputer.copilotRequired', "GitHub Environments requires GitHub Copilot. Use Dev Tunnels instead, or set up Copilot.");
	private readonly descriptionText = localize('segmentedThisComputer.description', "Local sessions run directly here. Sharing lets you use this computer's agents and folders from your other devices. Files and tools stay here.");
	private methods: readonly RemoteConnectionsMethod[] = [];
	private itemsKey: string | undefined;
	/** Whether a switch turns sharing on and off in place of the options. */
	private usesSwitch = false;
	/** Explains the switch in its hover and to screen readers, as the options' details do. */
	private switchDetail = '';
	/** Whether the section is shown, as environment details can replace it. */
	private visible = false;

	constructor(
		container: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService commandService: ICommandService,
		@IHoverService hoverService: IHoverService,
		@IPreferencesService preferencesService: IPreferencesService,
	) {
		super();
		const state = this._register(instantiationService.createInstance(RemoteConnectionsState));
		this.sharing = this._register(instantiationService.createInstance(RemoteConnectionsSharing, state, () => commandService.executeCommand(TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID), 'remotesEditor'));

		const titleId = generateUuid();
		this.domNode = dom.append(container, dom.$('section.remotes-segmented-this-computer', { 'aria-labelledby': titleId }));
		this._register(toDisposable(() => this.domNode.remove()));

		const header = dom.append(this.domNode, dom.$('.remotes-segmented-this-computer-header'));
		dom.append(header, renderIcon(Codicon.deviceDesktop)).setAttribute('aria-hidden', 'true');
		dom.append(header, dom.$('h2.remotes-segmented-this-computer-title', { id: titleId }, localize('segmentedThisComputer.title', "This computer")));
		this.nameGroup = dom.append(header, dom.$('.remotes-segmented-this-computer-name-group'));
		dom.append(this.nameGroup, dom.$('span.remotes-segmented-this-computer-name-label', undefined, localize('segmentedThisComputer.sharingName', "Sharing name:")));
		this.name = dom.append(this.nameGroup, dom.$('span.remotes-segmented-this-computer-name'));
		this.nameHover = this._register(hoverService.setupManagedHover(getDefaultHoverDelegate('element'), this.name, ''));
		this.rename = this._register(new Action('remotes.thisComputer.rename', localize('segmentedThisComputer.rename', "Rename Sharing Name"), ThemeIcon.asClassName(Codicon.edit), false, () => this.sharing.rename()));
		const toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, dom.append(this.nameGroup, dom.$('.remotes-segmented-this-computer-actions')), {
			ariaLabel: localize('segmentedThisComputer.actions', "This Computer Actions"),
		}));
		toolbar.setActions([this.rename]);

		const controls = dom.append(this.domNode, dom.$('.remotes-segmented-this-computer-controls'));
		const methodLabelId = generateUuid();
		this.methodLabel = dom.append(controls, dom.$('.remotes-segmented-this-computer-method-label', { id: methodLabelId }, this.allowLabel));
		// Choosing a method starts or stops sharing, so arrow keys only move focus.
		this.radio = this._register(new Radio({ items: [], arrowKeyBehavior: 'focus' }));
		this.radio.domNode.setAttribute('aria-labelledby', methodLabelId);
		controls.appendChild(this.radio.domNode);
		this._register(this.radio.onDidSelect(index => { void this.sharing.selectMethod(this.methods[index]); }));
		// Takes the place of the options when only GitHub environments are offered. Like the options, it explains the method in its hover.
		this.sharingSwitch = this._register(new Switch({ ariaLabel: this.shareLabel, title: this.shareLabel }));
		this.sharingSwitch.domNode.setAttribute('aria-labelledby', methodLabelId);
		controls.appendChild(this.sharingSwitch.domNode);
		this._register(this.sharingSwitch.onChange(checked => { void this.sharing.selectMethod(checked ? 'githubEnvironment' : 'off'); }));
		this.status = dom.append(controls, dom.$('p.remotes-segmented-this-computer-status', { role: 'status' }));

		// A disabled option cannot be focused, so the reason GitHub Environments cannot be chosen and its next step stay outside the options.
		this.policy = dom.append(this.domNode, dom.$('p.remotes-segmented-this-computer-policy', { id: generateUuid() }));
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

		const description = dom.append(this.domNode, dom.$('p.remotes-segmented-this-computer-description', undefined, `${this.descriptionText} `));
		this._register(instantiationService.createInstance(Link, description, {
			label: localize('segmentedThisComputer.learnMore', "Learn More"),
			href: GITHUB_ENVIRONMENTS_DOCS_URL,
		}, {}));

		this._register(this.sharing.onDidChange(() => this.update()));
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
			localize('segmentedThisComputer.title', "This computer"),
			...(name ? [localize('segmentedThisComputer.accessibleName', "Sharing name: {0}", name)] : []),
			this.status.textContent ?? '',
			...(this.usesSwitch ? [this.switchDetail] : []),
			...(this.policy.hidden ? [] : [this.getPolicyText()]),
			this.descriptionText,
			localize('segmentedThisComputer.accessibleLearnMore', "Learn More: {0}", GITHUB_ENVIRONMENTS_DOCS_URL),
		].join('\n');
	}

	private update(): void {
		if (this.visible) {
			// Logged in every experiment arm as the section shows, before the arms render it differently.
			this.sharing.logOfferDevTunnelExperimentTrigger();
		}
		const state = this.sharing.getState();
		const active = this.sharing.activeMethod;
		// Shows the method chosen last, so the control does not snap back while choices are being applied.
		const pending = this.sharing.pendingMethod;
		const shown = pending ?? active;
		const availability = this.sharing.gitHubEnvironmentsAvailability;
		const usesSwitch = this.sharing.usesSharingSwitch();
		const methods: RemoteConnectionsMethod[] = [];
		if (!usesSwitch) {
			methods.push('off');
			if (availability !== 'unavailable' || shown === 'githubEnvironment') {
				methods.push('githubEnvironment');
			}
			methods.push('devTunnel');
		}
		const hostPolicy = this.sharing.gitHubEnvironmentsHostPolicy;
		const itemsKey = usesSwitch ? 'switch' : `${methods.join(',')}:${availability}:${hostPolicy ?? ''}`;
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
			this.methodLabel.textContent = usesSwitch ? this.shareLabel : this.allowLabel;
			dom.setVisibility(!usesSwitch, this.radio.domNode);
			dom.setVisibility(usesSwitch, this.sharingSwitch.domNode);
			if (!usesSwitch) {
				this.radio.setItems(methods.map(method => this.getItem(method, availability)));
			}
		}
		if (usesSwitch) {
			this.sharingSwitch.checked = shown !== 'off';
			this.switchDetail = getSharingSwitchDetail(shown);
			this.sharingSwitch.setAriaLabel(this.shareLabel, this.switchDetail);
			this.sharingSwitch.domNode.setAttribute('aria-description', this.switchDetail);
			if (focused) {
				this.sharingSwitch.domNode.focus();
			}
		} else {
			this.radio.setActiveItem(methods.indexOf(shown));
			if (focused) {
				this.focusMethod(focused, availability);
			}
		}
		const notice = availability === 'policyDisabled' || availability === 'copilotRequired' ? availability : undefined;
		this.policyMessage.textContent = `${this.getPolicyText()} `;
		this.policy.hidden = !notice;
		if (notice && notice !== this.policyAvailability) {
			const icon = renderIcon(notice === 'copilotRequired' ? Codicon.copilot : Codicon.briefcase);
			icon.setAttribute('aria-hidden', 'true');
			this.policyIcon.replaceWith(icon);
			this.policyIcon = icon;
			this.policyLink.link = notice === 'copilotRequired'
				? {
					label: localize('segmentedThisComputer.setUpCopilot', "Set Up Copilot"),
					href: '#',
					title: localize('segmentedThisComputer.setUpCopilotTitle', "Set Up GitHub Copilot to Use GitHub Environments"),
				}
				: {
					label: localize('segmentedThisComputer.viewSetting', "View Setting"),
					href: '#',
					title: localize('segmentedThisComputer.viewManagedSetting', "View the Organization-Managed GitHub Environments Setting"),
				};
		}
		this.policyAvailability = notice;
		if (notice) {
			this.radio.domNode.setAttribute('aria-describedby', this.policy.id);
		} else {
			this.radio.domNode.removeAttribute('aria-describedby');
		}

		const name = this.sharing.name;
		this.nameGroup.hidden = !name;
		this.name.textContent = name ?? '';
		this.nameHover.update(name ?? '');
		this.rename.enabled = !!name && !state.isConnecting;

		this.status.textContent = pending && pending !== active
			? pending === 'off'
				? localize('segmentedThisComputer.stopping', "Turning off remote connections...")
				: localize('segmentedThisComputer.starting', "Remote connections are starting via {0}...", getMethodLabel(pending))
			: active === 'off'
				? localize('segmentedThisComputer.statusOff', "Remote connections are off.")
				: state.isConnecting
					? localize('segmentedThisComputer.starting', "Remote connections are starting via {0}...", getMethodLabel(active))
					: this.sharing.sharesGitHubEnvironmentNextToDevTunnel
						? localize('segmentedThisComputer.statusOnNextToDevTunnel', "Remote connections are on via {0}. This computer is also shared as a GitHub environment for GitHub Mobile.", getMethodLabel(active))
						: localize('segmentedThisComputer.statusOn', "Remote connections are on via {0}.", getMethodLabel(active));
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
		const { text, detail } = method === 'off'
			? { text: localize('segmentedThisComputer.methodOff', "Off"), detail: getOffDetail() }
			: method === 'devTunnel'
				? { text: getMethodLabel(method), detail: getDevTunnelsDetail() }
				: { text: getMethodLabel(method), detail: getGitHubEnvironmentsDetail(availability, this.sharing.gitHubEnvironmentsHostPolicy) };
		return {
			text,
			tooltip: detail,
			// The accessible name would otherwise default to the tooltip and hide the visible label.
			ariaLabel: localize('segmentedThisComputer.methodAriaLabel', "{0}: {1}", text, detail),
			disabled: method === 'githubEnvironment' && availability !== 'enabled',
		};
	}
}
