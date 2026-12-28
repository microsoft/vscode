/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Action, toAction } from '../../../../../base/common/actions.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ActionWidgetService, IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { AgentHostRemoteConnectionsSettingId, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { RemoteConnectionsOfferDevTunnelSettingId } from '../../../../../workbench/contrib/chat/electron-browser/remoteConnectionsSharing.js';
import { RemoteConnectionsActionViewItem } from '../../../../../workbench/contrib/chat/electron-browser/toggleRemoteConnectionsActionViewItem.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../workbench/services/chat/common/chatEntitlementService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import '../../../../browser/media/style.css';

interface IRemoteConnectionsMenuFixtureState {
	readonly method: 'off' | 'devTunnel' | 'githubEnvironment';
	/** Whether Dev Tunnel is offered next to GitHub Environment. */
	readonly offerDevTunnel?: boolean;
	readonly policyDisabled?: boolean;
	/** Whether the account has no GitHub Copilot plan. */
	readonly copilotRequired?: boolean;
}

const tunnelName = 'dev-workstation';
const environmentName = 'Developer Workstation (Code - OSS)';

async function render({ container, disposableStore, theme }: ComponentFixtureContext, state: IRemoteConnectionsMenuFixtureState): Promise<void> {
	container.classList.add('monaco-workbench', 'agent-sessions-workbench');
	container.style.position = 'relative';
	container.style.width = '360px';
	container.style.height = state.policyDisabled || state.copilotRequired ? '400px' : '340px';
	container.style.backgroundColor = 'var(--vscode-editor-background)';

	const github = state.method === 'githubEnvironment';
	const tunnelStatus: TunnelStatus = state.method === 'devTunnel'
		? { type: 'connected', info: { tunnelName, isAttached: false }, serviceInstallFailed: false }
		: { type: 'disconnected' };
	const tunnelMode: TunnelMode = INACTIVE_TUNNEL_MODE;
	// The menu reads the shared name when it opens, so the fixture awaits these after the names are requested.
	const tunnelNameRequest = Promise.resolve<string | undefined>(tunnelName);
	const environmentNameRequest = Promise.resolve<string | undefined>(environmentName);
	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IHoverService, HoverService);
			reg.definePartialInstance(IQuickInputService, {});
			// Shipped products configure Remote Tunnel Access, which offers Dev Tunnel.
			reg.defineInstance(IProductService, new class extends mock<IProductService>() {
				override readonly quality = 'insider';
				override readonly tunnelApplicationName = 'code-tunnel';
				override readonly tunnelApplicationConfig = { authenticationProviders: {}, editorWebUrl: '', extension: { extensionId: 'ms-vscode.remote-server', friendlyName: 'Remote Tunnels' } };
			}());
			reg.defineInstance(IRemoteTunnelService, new class extends mock<IRemoteTunnelService>() {
				// Reports the current state to new listeners, so the Dev Tunnel state is known before the menu opens.
				override readonly onDidChangeTunnelStatus: Event<TunnelStatus> = listener => { listener(tunnelStatus); return Disposable.None; };
				override readonly onDidChangeMode: Event<TunnelMode> = listener => { listener(tunnelMode); return Disposable.None; };
				override async getMode(): Promise<TunnelMode> { return tunnelMode; }
				override async getTunnelStatus(): Promise<TunnelStatus> { return tunnelStatus; }
				override getTunnelName(): Promise<string | undefined> { return tunnelNameRequest; }
			}());
			reg.definePartialInstance(IMissionControlAvailabilityService, { hostPolicy: observableValue('hostPolicy', undefined) });
			const entitlement = state.copilotRequired ? ChatEntitlement.Available : ChatEntitlement.Pro;
			reg.definePartialInstance(IChatEntitlementService, { entitlement, entitlementObs: observableValue('entitlement', entitlement) });
			reg.defineInstance(IMissionControlSharingService, new class extends mock<IMissionControlSharingService>() {
				override readonly state = observableValue<'disabled' | 'connecting' | 'enabled'>(this, github ? 'enabled' : 'disabled');
				override readonly environmentName = observableValue<string | undefined>(this, undefined);
				override readonly nextToDevTunnel = observableValue<boolean>(this, false);
			}());
			reg.defineInstance(IAgentHostService, new class extends mock<IAgentHostService>() {
				override getMissionControlEnvironmentName(): Promise<string | undefined> { return environmentNameRequest; }
			}());
		},
	});
	instantiationService.set(ILayoutService, new class extends mock<ILayoutService>() {
		override readonly mainContainer = container;
		override readonly activeContainer = container;
		override readonly onDidLayoutContainer = Event.None;
		override getContainer() { return container; }
	}());
	instantiationService.set(IContextViewService, disposableStore.add(instantiationService.createInstance(ContextViewService)));
	instantiationService.set(IActionWidgetService, disposableStore.add(instantiationService.createInstance(ActionWidgetService)));

	const configuration = instantiationService.get(IConfigurationService) as TestConfigurationService;
	await configuration.setUserConfiguration(GitHubEnvironmentsEnabledSettingId, !state.policyDisabled);
	await configuration.setUserConfiguration(AgentHostRemoteConnectionsSettingId, github ? 'githubEnvironment' : 'devTunnel');
	if (state.offerDevTunnel === false) {
		await configuration.setUserConfiguration(RemoteConnectionsOfferDevTunnelSettingId, false);
	}
	if (state.policyDisabled) {
		const inspect = configuration.inspect.bind(configuration);
		configuration.inspect = <T>(key: string) => key === GitHubEnvironmentsEnabledSettingId
			? { ...inspect<T>(key), policyValue: false as T }
			: inspect<T>(key);
	}

	const action = disposableStore.add(new Action('fixture.toggleRemoteConnections', 'Allow Remote Connections'));
	const viewItem = disposableStore.add(instantiationService.createInstance(RemoteConnectionsActionViewItem, action, false, {
		getManagementAction: () => toAction({
			id: 'fixture.manageRemoteEnvironments',
			label: 'Manage Remote Environments...',
			run: () => { },
		}),
	}));
	await Promise.all([tunnelNameRequest, environmentNameRequest]);

	const titleBar = dom.append(container, dom.$('.fixture-title-bar'));
	titleBar.style.display = 'flex';
	titleBar.style.padding = 'var(--vscode-spacing-size40) var(--vscode-spacing-size80)';
	const actionBar = disposableStore.add(new ActionBar(titleBar, { actionViewItemProvider: candidate => candidate === action ? viewItem : undefined }));
	actionBar.push(action);

	const toggle = titleBar.querySelector<HTMLElement>('.tunnel-host-toggle');
	if (!toggle) {
		throw new Error('Expected the Remote Connections toggle');
	}
	toggle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
	await waitForFixtureCondition(() => {
		const text = container.querySelector('.remote-connections-picker')?.textContent ?? '';
		return text.includes(tunnelName) || text.includes(environmentName);
	}, 'The Remote Connections menu should open with the shared name');
}

export default defineThemedFixtureGroup({ path: 'sessions/remoteConnectionsMenu/' }, {
	Off: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'off' }) }),
	WithoutDevTunnelOff: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { method: 'off', offerDevTunnel: false }),
	}),
	WithoutDevTunnelGitHubEnvironment: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'githubEnvironment', offerDevTunnel: false }) }),
	WithoutDevTunnelSharingDevTunnel: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'devTunnel', offerDevTunnel: false }) }),
	WithoutDevTunnelPolicyDisabled: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'off', offerDevTunnel: false, policyDisabled: true }) }),
	CopilotRequired: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'off', copilotRequired: true }) }),
});
