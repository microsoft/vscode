/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/thisComputerSection.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { alert } from '../../../../../../base/browser/ui/aria/aria.js';
import { HoverStyle } from '../../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { IRadioOptionItem, Radio } from '../../../../../../base/browser/ui/radio/radio.js';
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
import { CLOSE_MODAL_EDITOR_COMMAND_ID } from '../../../../../browser/parts/editor/editorCommands.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { getDevTunnelsDetail, getGitHubEnvironmentsDetail, getOffDetail, getSharingEnabledLabel, GitHubEnvironmentsAvailability, IRemoteConnectionsFailure, RemoteConnectionsMethod, RemoteConnectionsSharing, RemoteConnectionsState } from '../../../../chat/electron-browser/remoteConnectionsSharing.js';
import { RemoteTunnelCommandIds } from '../../../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID } from '../../../common/sessionCommands.js';

const methodLabels: Record<RemoteConnectionsMethod, string> = {
	off: localize('thisComputer.off', "Off"),
	githubEnvironment: localize('thisComputer.githubEnvironment', "GitHub Environment"),
	devTunnel: localize('thisComputer.devTunnel', "Dev Tunnel"),
};

const previewLabel = localize('thisComputer.preview', "Preview");

const REMOTE_CONNECTION_SECURITY_DOCS_URL = 'https://code.visualstudio.com/docs/agents/run/security#_remote-connections-and-github-environments';

/** Matches the icons of the environment types in the table of other environments. */
const methodIcons: Record<RemoteConnectionsMethod, ThemeIcon> = {
	off: Codicon.circleSlash,
	githubEnvironment: Codicon.github,
	devTunnel: Codicon.globe,
};

const methodDescriptions: Record<RemoteConnectionsMethod, string> = {
	off: localize('thisComputer.offDescription', "Not shared with other devices"),
	githubEnvironment: localize('thisComputer.githubEnvironmentDescription', "VS Code, browser, and Copilot apps"),
	devTunnel: localize('thisComputer.devTunnelDescription', "VS Code and browser"),
};

/** The same explanations as the Remote Connections menu, so both surfaces describe each method alike. */
function getMethodTooltip(method: RemoteConnectionsMethod, availability: GitHubEnvironmentsAvailability): string {
	switch (method) {
		case 'off': return getOffDetail();
		case 'githubEnvironment': return getGitHubEnvironmentsDetail(availability);
		case 'devTunnel': return getDevTunnelsDetail();
	}
}

interface IOptionState {
	readonly icon?: ThemeIcon;
	readonly text: string;
	/** What this computer is doing now through the option. */
	readonly kind: 'none' | 'progress' | 'sharing';
}

const idleOptionState: IOptionState = { kind: 'none', text: '' };

/** Every state an option can show: stopping only ever shows in Off, and the other options start and share. */
function getOptionStates(method: RemoteConnectionsMethod): readonly IOptionState[] {
	return method === 'off'
		? [{ icon: ThemeIcon.modify(Codicon.loadingCompact, 'spin'), kind: 'progress', text: localize('thisComputer.optionStopping', "Stopping...") }]
		: [
			{ icon: ThemeIcon.modify(Codicon.loadingCompact, 'spin'), kind: 'progress', text: localize('thisComputer.optionStarting', "Starting...") },
			// Same antenna as the title bar's sharing toggle.
			{ icon: Codicon.radioTower, kind: 'sharing', text: localize('thisComputer.optionSharing', "Sharing") },
		];
}

/**
 * Shows how this computer is shared for remote connections above the table of other remote environments.
 * Choosing a method applies it immediately, and each option shows its own state, so the section never changes height.
 * This is the treatment arm of the `sessions.chat.remoteEnvironments.sharingMethodDescriptions` experiment;
 * `SegmentedThisComputerSection` is its control arm.
 */
export class ThisComputerSection extends Disposable {

	readonly domNode: HTMLElement;
	private readonly sharing: RemoteConnectionsSharing;
	private readonly nameGroup: HTMLElement;
	private readonly name: HTMLElement;
	private readonly rename: Action;
	private readonly radio: Radio;
	private readonly description: HTMLElement;
	private readonly policy: HTMLElement;
	private readonly status: HTMLElement;
	private readonly statusIcon: HTMLElement;
	private readonly statusText: HTMLElement;
	private readonly failureActions: HTMLElement;
	private readonly history: HTMLElement;
	private statusHover = '';
	private readonly descriptionText = localize('thisComputer.description', "Let your other devices use this computer's sessions, tools, and workspace.");
	private readonly policyText = localize('thisComputer.policyDisabled', "GitHub Environments is disabled by your organization. Contact your administrator.");
	private readonly securityLinkLabel = localize('thisComputer.securityLink', "remote connection security");
	// {0} is replaced by the link to the remote connection security docs.
	private readonly historyParts = localize('thisComputer.history', "GitHub Environment mirrors session activity to GitHub, and conversation content is not end-to-end encrypted. Review {0} before enabling access.", '\0').split('\0');
	private readonly historyText = this.historyParts.join(this.securityLinkLabel);
	private methods: readonly RemoteConnectionsMethod[] = [];
	private optionStateElements: HTMLElement[] = [];
	private optionStates: IOptionState[] = [];
	private shownMethod: RemoteConnectionsMethod = 'off';
	private itemsKey: string | undefined;
	private readonly devTunnelAvailable: boolean;
	/** The failure shown last, so a failure is announced only when it first shows. */
	private seenFailure: IRemoteConnectionsFailure | undefined;
	/** The status announced last; `undefined` until the first update, so opening the editor doesn't announce the current state. */
	private announcedStatus: string | undefined;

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
		const state = this._register(instantiationService.createInstance(RemoteConnectionsState));
		this.sharing = this._register(instantiationService.createInstance(RemoteConnectionsSharing, state, () => commandService.executeCommand(TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID), 'remotesEditor'));

		const titleId = generateUuid();
		this.domNode = dom.append(container, dom.$('section.remotes-this-computer', { 'aria-labelledby': titleId }));
		this._register(toDisposable(() => this.domNode.remove()));

		const header = dom.append(this.domNode, dom.$('.remotes-this-computer-header'));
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

		this.description = dom.append(this.domNode, dom.$('p.remotes-this-computer-description', { id: generateUuid() }, this.descriptionText));
		this.history = dom.append(this.domNode, dom.$('p.remotes-this-computer-description.remotes-this-computer-history', { id: generateUuid() }, this.historyParts[0]));
		this._register(instantiationService.createInstance(Link, this.history, {
			label: this.securityLinkLabel,
			href: REMOTE_CONNECTION_SECURITY_DOCS_URL,
		}, {}));
		this.history.append(this.historyParts[1] ?? '');

		// Choosing a method starts or stops sharing, so arrow keys only move focus.
		this.radio = this._register(new Radio({ items: [], arrowKeyBehavior: 'focus', className: 'segmented' }));
		this.radio.domNode.classList.add('multi-line', 'remotes-this-computer-options');
		this.radio.domNode.setAttribute('aria-labelledby', titleId);
		this.domNode.appendChild(this.radio.domNode);
		// Activating the selected option applies it again, so choosing a failed option again retries it, including Off after a failed stop.
		this._register(this.radio.onDidActivate(index => { void this.sharing.selectMethod(this.methods[index]); }));

		// A disabled option cannot be focused, so the policy reason and its next step stay outside the options.
		this.policy = dom.append(this.domNode, dom.$('p.remotes-this-computer-policy', { id: generateUuid() }));
		dom.append(this.policy, renderIcon(Codicon.briefcase)).setAttribute('aria-hidden', 'true');
		dom.append(this.policy, dom.$('span', undefined, `${this.policyText} `));
		this._register(instantiationService.createInstance(Link, this.policy, {
			label: localize('thisComputer.viewSetting', "View Setting"),
			href: '#',
			title: localize('thisComputer.viewManagedSetting', "View the Organization-Managed GitHub Environments Setting"),
		}, { opener: () => { void preferencesService.openSettings({ query: `@id:${GitHubEnvironmentsEnabledSettingId}` }); } }));

		// One line that always takes the same space, so starting, sharing and failing never move the content below.
		this.status = dom.append(this.domNode, dom.$('p.remotes-this-computer-status', { id: generateUuid() }));
		this.statusIcon = dom.append(this.status, dom.$('span.remotes-this-computer-status-icon', { 'aria-hidden': 'true' }));
		this.statusText = dom.append(this.status, dom.$('span.remotes-this-computer-status-text'));
		this._register(hoverService.setupDelayedHover(this.statusText, () => ({ content: this.statusHover, style: HoverStyle.Pointer })));
		// Choosing the failed option again retries it, so the line only links to the Dev Tunnel output, the one log dedicated to sharing.
		this.failureActions = dom.append(this.status, dom.$('span.remotes-this-computer-status-actions'));
		this._register(instantiationService.createInstance(Link, this.failureActions, {
			label: localize('thisComputer.showOutput', "Show Output"),
			href: '#',
		}, { opener: () => { void this.showTunnelOutput(); } }));

		this._register(this.sharing.onDidChange(() => this.update()));
		this.seenFailure = this.sharing.failure;
		this.update();
	}

	getAccessibilityContent(): string {
		const name = this.sharing.name;
		return [
			localize('thisComputer.title', "This computer"),
			...(name ? [localize('thisComputer.sharingName', "Sharing name: {0}", name)] : []),
			this.descriptionText,
			...(this.history.hidden ? [] : [this.historyText, localize('thisComputer.accessibleSecurityLink', "Remote connection security: {0}", REMOTE_CONNECTION_SECURITY_DOCS_URL)]),
			...this.methods.map((method, index) => method === this.shownMethod
				? localize('thisComputer.selectedOption', "{0} (selected)", this.getOptionLabel(method, this.optionStates[index]))
				: this.getOptionLabel(method, this.optionStates[index])),
			...(this.policy.hidden ? [] : [this.policyText]),
			...(this.statusHover ? [this.statusHover] : []),
		].join('\n');
	}

	private getOptionLabel(method: RemoteConnectionsMethod, state: IOptionState | undefined): string {
		let label = method === 'githubEnvironment'
			? localize('thisComputer.optionWithState', "{0}, {1}", methodLabels[method], previewLabel)
			: methodLabels[method];
		if (state && state.kind !== 'none') {
			label = localize('thisComputer.optionWithState', "{0}, {1}", label, state.text);
		}
		return localize('thisComputer.optionLabel', "{0}: {1}", label, methodDescriptions[method]);
	}

	private async showTunnelOutput(): Promise<void> {
		// The output opens in the workbench, behind the modal Remote Environments editor.
		await this.commandService.executeCommand(CLOSE_MODAL_EDITOR_COMMAND_ID);
		await this.commandService.executeCommand(RemoteTunnelCommandIds.showLog);
	}

	private update(): void {
		const state = this.sharing.getState();
		const active = this.sharing.activeMethod;
		// Shows the method chosen last, so the options do not snap back while choices are being applied.
		const pending = this.sharing.pendingMethod;
		const shown = this.shownMethod = pending ?? active;
		const availability = this.sharing.gitHubEnvironmentsAvailability;
		const methods: RemoteConnectionsMethod[] = ['off'];
		if (availability !== 'unavailable' || shown === 'githubEnvironment') {
			methods.push('githubEnvironment');
		}
		if (this.devTunnelAvailable || shown === 'devTunnel') {
			methods.push('devTunnel');
		}
		const itemsKey = `${methods.join(',')}:${availability}`;
		const hadFocus = itemsKey !== this.itemsKey && this.radio.optionElements.some(element => dom.isActiveElement(element));
		if (itemsKey !== this.itemsKey) {
			this.itemsKey = itemsKey;
			this.methods = methods;
			this.radio.setItems(methods.map(method => this.getItem(method, availability)));
			this.optionStateElements = this.radio.optionElements.map((element, index) => {
				const method = methods[index];
				element.dataset.sharingMethod = method;
				// Preview is part of what the option is, so it stays next to the label whatever the state.
				if (method === 'githubEnvironment') {
					dom.append(element, dom.$('span.remotes-this-computer-option-preview', undefined, previewLabel));
				}
				// Sits at the end of the title line, so the description below never gives way to the state. The spacer pushes
				// it to the end while it fits; when it wraps, the spacer stays behind and the state starts its own line.
				dom.append(element, dom.$('span.remotes-this-computer-option-spacer', { 'aria-hidden': 'true' }));
				// Every state the option can show is stacked in one cell and only the current one is visible, so the state keeps
				// its size, and when it wraps its line is reserved even while idle and the options never change height.
				const stateElement = dom.append(element, dom.$('span.remotes-this-computer-option-state'));
				for (const optionState of getOptionStates(method)) {
					dom.append(stateElement, dom.$('span.remotes-this-computer-option-state-variant', { 'data-kind': optionState.kind },
						dom.$('span.remotes-this-computer-option-indicator', undefined, ...(optionState.icon ? [renderIcon(optionState.icon)] : [])),
						dom.$('span', undefined, optionState.text)));
				}
				dom.append(element, dom.$('span.remotes-this-computer-option-detail', undefined, methodDescriptions[method]));
				return stateElement;
			});
		}

		// The failure hides while choices are being applied; the sharing service clears it once its choice takes effect later.
		const failure = pending ? undefined : this.sharing.failure;
		const changing = pending !== undefined && pending !== active;
		const starting = changing ? pending !== 'off' : active !== 'off' && state.isConnecting;

		// The chosen option names what this computer is doing in words, so it never relies on color alone.
		this.optionStates = methods.map((method): IOptionState => {
			const kind = method !== shown ? 'none' : changing && method === 'off' || starting ? 'progress' : method === 'off' ? 'none' : 'sharing';
			return getOptionStates(method).find(optionState => optionState.kind === kind) ?? idleOptionState;
		});
		for (const [index, stateElement] of this.optionStateElements.entries()) {
			const optionState = this.optionStates[index];
			stateElement.dataset.kind = optionState.kind;
			for (const variant of stateElement.children) {
				variant.classList.toggle('active', variant.getAttribute('data-kind') === optionState.kind);
			}
			this.radio.optionElements[index].setAttribute('aria-label', this.getOptionLabel(methods[index], optionState));
		}
		this.radio.setActiveItem(methods.indexOf(shown));
		if (hadFocus) {
			this.radio.focusActiveItem();
		}

		const name = this.sharing.name;
		this.nameGroup.hidden = !name;
		this.name.textContent = name ?? '';
		this.rename.enabled = !!name && !state.isConnecting;

		// Progress shows only in the chosen option, so this line holds what the options can't: how to connect, or what failed.
		let icon: ThemeIcon | undefined;
		let text = '';
		let hover: string | undefined;
		if (failure) {
			icon = Codicon.error;
			text = failure.method === 'off'
				? localize('thisComputer.stopFailed', "Sharing didn't stop.")
				: localize('thisComputer.startFailed', "{0} didn't start.", methodLabels[failure.method]);
			hover = `${text} ${failure.message}`;
		} else if (!changing && !starting && active !== 'off' && state.isSharing) {
			// Says what the title bar's Remote Connections toggle says, followed by how to connect from another device.
			const enabled = getSharingEnabledLabel(active === 'githubEnvironment', state.tunnelName);
			text = localize('thisComputer.sharingStatus', "{0}. {1}", enabled, active === 'githubEnvironment'
				? localize('thisComputer.connectGitHubEnvironment', "To connect, sign in to GitHub with the same account on another device and choose this computer.")
				// A Dev Tunnel can be shared with a GitHub or a Microsoft account, depending on how it was turned on.
				: localize('thisComputer.connectDevTunnel', "To connect, sign in with the same account on another device and choose this computer."));
		}
		dom.clearNode(this.statusIcon);
		if (icon) {
			this.statusIcon.appendChild(renderIcon(icon));
		}
		this.statusIcon.hidden = !icon;
		this.statusText.textContent = text;
		// Focusable while it has text, so keyboard users can reach the full explanation with Show Hover.
		if (text) {
			this.statusText.tabIndex = 0;
		} else {
			this.statusText.removeAttribute('tabindex');
		}
		this.statusHover = hover ?? text;
		this.status.classList.toggle('error', !!failure);
		this.failureActions.hidden = failure?.backend !== 'devTunnel';
		// Progress and stopping only show in the chosen option, which isn't announced when it changes without focus, so they are announced too.
		const progressMethod = changing ? pending : starting ? active : undefined;
		const announcement = text || (progressMethod === 'off'
			? localize('thisComputer.stopping', "Stopping sharing...")
			: progressMethod
				? localize('thisComputer.starting', "Starting sharing via {0}...", methodLabels[progressMethod])
				: active === 'off' ? localize('thisComputer.sharingOff', "Remote Connections: Off") : '');
		// Not a live region: the sharing service reports most failures in a notification, so only the others are announced here.
		if (failure && failure !== this.seenFailure && !failure.notified) {
			alert(this.statusHover);
		} else if (!failure && announcement && this.announcedStatus !== undefined && announcement !== this.announcedStatus) {
			alert(announcement);
		}
		this.seenFailure = failure;
		this.announcedStatus = failure ? '' : announcement;

		this.policy.hidden = availability !== 'policyDisabled';
		this.history.hidden = !methods.includes('githubEnvironment') || availability === 'policyDisabled' && shown !== 'githubEnvironment';
		const descriptions = [this.description, this.history, this.policy, this.status].filter(element => !element.hidden).map(element => element.id);
		this.radio.domNode.setAttribute('aria-describedby', descriptions.join(' '));
	}

	private getItem(method: RemoteConnectionsMethod, availability: GitHubEnvironmentsAvailability): IRadioOptionItem {
		return {
			text: `$(${methodIcons[method].id}) ${methodLabels[method]}`,
			tooltip: getMethodTooltip(method, availability),
			ariaLabel: this.getOptionLabel(method, undefined),
			disabled: method === 'githubEnvironment' && availability !== 'enabled',
		};
	}
}
