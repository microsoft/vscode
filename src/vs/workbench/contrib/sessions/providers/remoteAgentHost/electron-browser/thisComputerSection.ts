/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/thisComputerSection.css';
import * as dom from '../../../../../../base/browser/dom.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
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
import { GITHUB_ENVIRONMENTS_DOCS_URL, GitHubEnvironmentsEnabledSettingId } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../../platform/opener/browser/link.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { CLOSE_MODAL_EDITOR_COMMAND_ID } from '../../../../../browser/parts/editor/editorCommands.js';
import { showWindowLogActionId } from '../../../../../services/log/common/logConstants.js';
import { IPreferencesService } from '../../../../../services/preferences/common/preferences.js';
import { GitHubEnvironmentsAvailability, RemoteConnectionsMethod, RemoteConnectionsSharing, RemoteConnectionsState } from '../../../../chat/electron-browser/remoteConnectionsSharing.js';
import { RemoteTunnelCommandIds } from '../../../../remoteTunnel/electron-browser/remoteTunnel.contribution.js';
import { TOGGLE_REMOTE_CONNECTIONS_COMMAND_ID } from '../../../common/sessionCommands.js';

const methodLabels: Record<RemoteConnectionsMethod, string> = {
	off: localize('thisComputer.off', "Off"),
	githubEnvironment: localize('thisComputer.githubEnvironment', "GitHub Environment"),
	devTunnel: localize('thisComputer.devTunnel', "Dev Tunnel"),
};

const methodDescriptions: Record<RemoteConnectionsMethod, string> = {
	off: localize('thisComputer.offDescription', "Only this computer"),
	githubEnvironment: localize('thisComputer.githubEnvironmentDescription', "VS Code, browser, and Copilot apps"),
	devTunnel: localize('thisComputer.devTunnelDescription', "VS Code and browser"),
};

function getOptionLabel(method: RemoteConnectionsMethod): string {
	return method === 'githubEnvironment'
		? localize('thisComputer.previewOptionLabel', "{0}, Preview: {1}", methodLabels[method], methodDescriptions[method])
		: localize('thisComputer.optionLabel', "{0}: {1}", methodLabels[method], methodDescriptions[method]);
}

interface ISharingFailure {
	readonly method: RemoteConnectionsMethod;
	/** The connection method whose log explains the failure. */
	readonly logMethod: Exclude<RemoteConnectionsMethod, 'off'>;
	readonly message: string;
	/** The method that was active when the failure was reported. */
	readonly activeMethod: RemoteConnectionsMethod;
}

/**
 * Shows how this computer is shared for remote connections, with a short description of each connection method,
 * above the table of other remote environments. Choosing a method applies it immediately.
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
	private readonly policy: HTMLElement;
	private readonly status: HTMLElement;
	private readonly statusIcon: HTMLElement;
	private readonly statusText: HTMLElement;
	private readonly failure: HTMLElement;
	private readonly failureTitle: HTMLElement;
	private readonly failureDetail: HTMLElement;
	private readonly history: HTMLElement;
	private readonly connectLabel = localize('thisComputer.connectFromOtherDevices', "Connect from other devices");
	private readonly policyText = localize('thisComputer.policyDisabled', "GitHub Environments is disabled by your organization. Contact your administrator.");
	private readonly historyText = localize('thisComputer.history', "With GitHub Environment, GitHub stores session actions for history.");
	private methods: readonly RemoteConnectionsMethod[] = [];
	private shownMethod: RemoteConnectionsMethod = 'off';
	private itemsKey: string | undefined;
	private lastFailure: ISharingFailure | undefined;
	private selections = 0;

	constructor(
		container: HTMLElement,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IHoverService hoverService: IHoverService,
		@IPreferencesService preferencesService: IPreferencesService,
	) {
		super();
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
		dom.append(this.domNode, dom.$('.remotes-this-computer-label', { id: labelId }, this.connectLabel));
		// Choosing a method starts or stops sharing, so arrow keys only move focus.
		this.radio = this._register(new Radio({ items: [], arrowKeyBehavior: 'focus' }));
		this.radio.domNode.classList.add('remotes-this-computer-options');
		this.radio.domNode.setAttribute('aria-labelledby', labelId);
		this.domNode.appendChild(this.radio.domNode);
		this._register(this.radio.onDidSelect(index => { void this.selectMethod(this.methods[index]); }));

		// A disabled option cannot be focused, so the policy reason and its next step stay outside the options.
		this.policy = dom.append(this.domNode, dom.$('p.remotes-this-computer-policy', { id: generateUuid() }));
		dom.append(this.policy, renderIcon(Codicon.briefcase)).setAttribute('aria-hidden', 'true');
		dom.append(this.policy, dom.$('span', undefined, `${this.policyText} `));
		this._register(instantiationService.createInstance(Link, this.policy, {
			label: localize('thisComputer.viewSetting', "View Setting"),
			href: '#',
			title: localize('thisComputer.viewManagedSetting', "View the Organization-Managed GitHub Environments Setting"),
		}, { opener: () => { void preferencesService.openSettings({ query: `@id:${GitHubEnvironmentsEnabledSettingId}` }); } }));

		// Stays rendered while empty, so screen readers announce later changes.
		this.status = dom.append(this.domNode, dom.$('p.remotes-this-computer-status', { role: 'status' }));
		this.statusIcon = dom.append(this.status, dom.$('span.remotes-this-computer-status-icon', { 'aria-hidden': 'true' }));
		this.statusText = dom.append(this.status, dom.$('span.remotes-this-computer-status-text'));

		// Not a live region: the sharing service also reports the error in a notification.
		this.failure = dom.append(this.domNode, dom.$('.remotes-this-computer-failure', { id: generateUuid() }));
		const failureTitle = dom.append(this.failure, dom.$('p.remotes-this-computer-failure-title'));
		dom.append(failureTitle, renderIcon(Codicon.error)).setAttribute('aria-hidden', 'true');
		this.failureTitle = dom.append(failureTitle, dom.$('span'));
		this.failureDetail = dom.append(this.failure, dom.$('p.remotes-this-computer-failure-detail'));
		const failureActions = dom.append(this.failure, dom.$('.remotes-this-computer-failure-actions'));
		const retry = this._register(new Button(failureActions, { ...defaultButtonStyles, secondary: true }));
		retry.label = localize('thisComputer.tryAgain', "Try Again");
		this._register(retry.onDidClick(() => {
			if (this.lastFailure) {
				void this.selectMethod(this.lastFailure.method, true);
				// The failure and its actions hide while the choice is applied again.
				this.radio.focusActiveItem();
			}
		}));
		this._register(instantiationService.createInstance(Link, failureActions, {
			label: localize('thisComputer.openSharingLog', "Open Sharing Log"),
			href: '#',
		}, { opener: () => { void this.openSharingLog(); } }));

		const note = dom.append(this.domNode, dom.$('p.remotes-this-computer-note'));
		this.history = dom.append(note, dom.$('span.remotes-this-computer-history'));
		dom.append(this.history, renderIcon(Codicon.info)).setAttribute('aria-hidden', 'true');
		dom.append(this.history, dom.$('span', undefined, `${this.historyText} `));
		this._register(instantiationService.createInstance(Link, note, {
			label: localize('thisComputer.learnMore', "Learn More"),
			href: GITHUB_ENVIRONMENTS_DOCS_URL,
		}, {}));

		this._register(this.sharing.onDidChange(() => this.update()));
		this.update();
	}

	getAccessibilityContent(): string {
		const name = this.sharing.name;
		return [
			localize('thisComputer.title', "This computer"),
			...(name ? [localize('thisComputer.sharingName', "Sharing name: {0}", name)] : []),
			this.connectLabel,
			...this.methods.map(method => method === this.shownMethod
				? localize('thisComputer.selectedOption', "{0} (selected)", getOptionLabel(method))
				: getOptionLabel(method)),
			...(this.policy.hidden ? [] : [this.policyText]),
			...(this.statusText.textContent ? [this.statusText.textContent] : []),
			...(this.failure.hidden ? [] : [this.failureTitle.textContent ?? '', this.failureDetail.textContent ?? '']),
			...(this.history.hidden ? [] : [this.historyText]),
			localize('thisComputer.accessibleLearnMore', "Learn More: {0}", GITHUB_ENVIRONMENTS_DOCS_URL),
		].join('\n');
	}

	private async selectMethod(method: RemoteConnectionsMethod, retry = false): Promise<void> {
		const selection = ++this.selections;
		this.lastFailure = undefined;
		this.update();
		const feedback = await this.sharing.selectMethod(method, retry);
		if (this._store.isDisposed || selection !== this.selections) {
			return;
		}
		this.lastFailure = feedback?.error ? {
			method,
			logMethod: feedback.backend ?? (this.sharing.usesGitHubEnvironment ? 'githubEnvironment' : 'devTunnel'),
			message: feedback.error,
			activeMethod: this.sharing.activeMethod,
		} : undefined;
		this.update();
	}

	private async openSharingLog(): Promise<void> {
		const method = this.lastFailure?.logMethod ?? (this.sharing.usesGitHubEnvironment ? 'githubEnvironment' : 'devTunnel');
		// The log opens in the workbench, behind the modal Remote Environments editor.
		await this.commandService.executeCommand(CLOSE_MODAL_EDITOR_COMMAND_ID);
		await this.commandService.executeCommand(method === 'devTunnel' ? RemoteTunnelCommandIds.showLog : showWindowLogActionId);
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
		methods.push('devTunnel');
		const itemsKey = `${methods.join(',')}:${availability}`;
		const hadFocus = itemsKey !== this.itemsKey && this.radio.optionElements.some(element => dom.isActiveElement(element));
		if (itemsKey !== this.itemsKey) {
			this.itemsKey = itemsKey;
			this.methods = methods;
			this.radio.setItems(methods.map(method => this.getItem(method, availability)));
			for (const [index, element] of this.radio.optionElements.entries()) {
				const method = methods[index];
				element.dataset.sharingMethod = method;
				if (method === 'githubEnvironment') {
					dom.append(element, dom.$('span.remotes-this-computer-preview', undefined, localize('thisComputer.preview', "Preview")));
				}
				dom.append(element, dom.$('span.remotes-this-computer-option-description', undefined, methodDescriptions[method]));
			}
		}
		this.radio.setActiveItem(methods.indexOf(shown));
		if (hadFocus) {
			this.radio.focusActiveItem();
		}

		const name = this.sharing.name;
		this.nameGroup.hidden = !name;
		this.name.textContent = name ?? '';
		this.rename.enabled = !!name && !state.isConnecting;

		const starting = (method: RemoteConnectionsMethod) => localize('thisComputer.starting', "Starting sharing via {0}...", methodLabels[method]);
		let icon: ThemeIcon | undefined;
		let text = '';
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
		}
		dom.clearNode(this.statusIcon);
		if (icon) {
			this.statusIcon.appendChild(renderIcon(icon));
		}
		this.statusText.textContent = text;
		this.status.classList.toggle('has-text', !!text);
		this.status.classList.toggle('sharing', icon === Codicon.radioTower);

		// A failure no longer applies once its choice takes effect later, for example after choosing it in the Remote Connections menu.
		// A failed stop can already show Off when it is reported, so only a later change clears it.
		if (this.lastFailure && !pending && active === this.lastFailure.method && active !== this.lastFailure.activeMethod) {
			this.lastFailure = undefined;
		}
		const failure = this.lastFailure;
		this.failure.hidden = !failure;
		this.failureTitle.textContent = !failure ? ''
			: failure.method === 'off' ? localize('thisComputer.stopFailed', "Sharing didn't stop.")
				: localize('thisComputer.startFailed', "Sharing via {0} didn't start.", methodLabels[failure.method]);
		this.failureDetail.textContent = failure?.message ?? '';

		this.policy.hidden = availability !== 'policyDisabled';
		const descriptions = [this.policy, this.failure].filter(element => !element.hidden).map(element => element.id);
		if (descriptions.length) {
			this.radio.domNode.setAttribute('aria-describedby', descriptions.join(' '));
		} else {
			this.radio.domNode.removeAttribute('aria-describedby');
		}
		this.history.hidden = !methods.includes('githubEnvironment') || availability === 'policyDisabled' && shown !== 'githubEnvironment';
	}

	private getItem(method: RemoteConnectionsMethod, availability: GitHubEnvironmentsAvailability): IRadioOptionItem {
		return {
			text: methodLabels[method],
			ariaLabel: getOptionLabel(method),
			disabled: method === 'githubEnvironment' && availability !== 'enabled',
		};
	}
}
