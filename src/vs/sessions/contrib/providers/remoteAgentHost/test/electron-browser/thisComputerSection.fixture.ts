/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../../base/common/event.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostRemoteConnectionsSettingId, GitHubEnvironmentsEnabledSettingId, IMissionControlAvailabilityService, IMissionControlSharingService } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { IProductService } from '../../../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { INACTIVE_TUNNEL_MODE, IRemoteTunnelService, TunnelMode, TunnelStatus } from '../../../../../../platform/remoteTunnel/common/remoteTunnel.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureCondition } from '../../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { ThisComputerSection } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/electron-browser/thisComputerSection.js';
import { SegmentedThisComputerSection } from '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/electron-browser/segmentedThisComputerSection.js';
import { RemoteConnectionsOfferDevTunnelSettingId } from '../../../../../../workbench/contrib/chat/electron-browser/remoteConnectionsSharing.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../../../workbench/services/chat/common/chatEntitlementService.js';
import '../../../../../../workbench/browser/media/style.css';
import '../../../../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/media/remotesWidget.css';

interface IThisComputerFixtureState {
	/** The control arm shows the segmented control; the treatment arm describes each connection method. */
	readonly describeMethods?: boolean;
	readonly method: 'off' | 'devTunnel' | 'githubEnvironment';
	readonly starting?: boolean;
	readonly width?: number;
	readonly policyDisabled?: boolean;
	/** Whether the account has no GitHub Copilot plan. */
	readonly copilotRequired?: boolean;
	readonly failSharing?: boolean;
	/** Whether Dev Tunnel is offered next to GitHub Environment. */
	readonly offerDevTunnel?: boolean;
}

async function render({ container, disposableStore, theme }: ComponentFixtureContext, state: IThisComputerFixtureState): Promise<void> {
	container.style.width = `${state.width ?? 900}px`;
	container.classList.add('remotes-editor');
	container.style.height = 'auto';
	const github = state.method === 'githubEnvironment';
	const tunnelStatus: TunnelStatus = state.method !== 'devTunnel' ? { type: 'disconnected' }
		: state.starting ? { type: 'connecting' }
			: { type: 'connected', info: { tunnelName: 'dev-workstation', isAttached: false }, serviceInstallFailed: false };
	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IHoverService, HoverService);
			reg.definePartialInstance(ILayoutService, { getContainer: () => container });
			reg.definePartialInstance(IQuickInputService, {});
			// Shipped products configure Remote Tunnel Access, which offers Dev Tunnel.
			reg.defineInstance(IProductService, new class extends mock<IProductService>() {
				override readonly tunnelApplicationName = 'code-tunnel';
				override readonly tunnelApplicationConfig = { authenticationProviders: {}, editorWebUrl: '', extension: { extensionId: 'ms-vscode.remote-server', friendlyName: 'Remote Tunnels' } };
			}());
			if (state.failSharing) {
				const message = state.offerDevTunnel === false ? 'GitHub could not be reached.' : 'The tunnel service could not be reached.';
				reg.definePartialInstance(ICommandService, { executeCommand: async () => { throw new Error(message); } });
			}
			reg.defineInstance(IRemoteTunnelService, new class extends mock<IRemoteTunnelService>() {
				override readonly onDidChangeTunnelStatus = Event.None;
				override readonly onDidChangeMode = Event.None;
				override async getMode(): Promise<TunnelMode> { return INACTIVE_TUNNEL_MODE; }
				override async getTunnelStatus(): Promise<TunnelStatus> { return tunnelStatus; }
				override async getTunnelName(): Promise<string | undefined> { return 'dev-workstation'; }
				override async stopTunnel(): Promise<void> { }
			}());
			reg.definePartialInstance(IMissionControlAvailabilityService, { hostPolicy: observableValue('hostPolicy', undefined) });
			const entitlement = state.copilotRequired ? ChatEntitlement.Available : ChatEntitlement.Pro;
			reg.definePartialInstance(IChatEntitlementService, { entitlement, entitlementObs: observableValue('entitlement', entitlement) });
			reg.defineInstance(IMissionControlSharingService, new class extends mock<IMissionControlSharingService>() {
				override readonly state = observableValue<'disabled' | 'connecting' | 'enabled'>(this, !github ? 'disabled' : state.starting ? 'connecting' : 'enabled');
				override readonly enabled = observableValue<boolean>(this, github);
				override readonly environmentName = observableValue<string | undefined>(this, 'Developer Workstation (Code - OSS)');
				override readonly nextToDevTunnel = observableValue<boolean>(this, false);
			}());
			reg.defineInstance(IAgentHostService, new class extends mock<IAgentHostService>() {
				override async getMissionControlEnvironmentName() { return 'Developer Workstation (Code - OSS)'; }
			}());
		},
	});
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
	// Without Dev Tunnel offered, a switch shares this computer; it reads as off until the Dev Tunnel sharing state loads.
	const sharingSwitch = () => container.querySelector<HTMLElement>('.monaco-switch');
	const devTunnelSettled = () => state.offerDevTunnel !== false || !!sharingSwitch()?.offsetParent && sharingSwitch()!.getAttribute('aria-checked') === String(state.method !== 'off');
	if (!state.describeMethods) {
		disposableStore.add(instantiationService.createInstance(SegmentedThisComputerSection, container));
		await waitForFixtureCondition(() => !!container.querySelector('.remotes-segmented-this-computer-name')?.textContent && devTunnelSettled(), 'This computer should show its sharing name and connection methods before capture');
		return;
	}
	disposableStore.add(instantiationService.createInstance(ThisComputerSection, container));
	await waitForFixtureCondition(() => !!container.querySelector('.remotes-this-computer-name')?.textContent && devTunnelSettled(), 'This computer should show its sharing name and connection methods before capture');
	if (state.failSharing) {
		container.querySelector<HTMLElement>(state.offerDevTunnel === false ? '.monaco-switch' : '[data-sharing-method="devTunnel"]')!.click();
		await waitForFixtureCondition(() => !container.querySelector<HTMLElement>('.remotes-this-computer-failure')!.hidden, 'Unsuccessful sharing should show recovery guidance');
	}
}

export default defineThemedFixtureGroup({ path: 'sessions/remotes/' }, {
	Off: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { method: 'off' }),
	}),
	DevTunnels: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'devTunnel' }) }),
	GitHubEnvironments: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'githubEnvironment' }) }),
	GitHubEnvironmentsStarting: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'githubEnvironment', starting: true }) }),
	Narrow: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'githubEnvironment', width: 360 }) }),
	PolicyDisabled: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'off', policyDisabled: true }) }),
	CopilotRequired: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'off', copilotRequired: true }) }),
	DescribedOff: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { describeMethods: true, method: 'off' }),
	}),
	DescribedDevTunnel: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'devTunnel' }) }),
	DescribedGitHubEnvironment: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'githubEnvironment' }) }),
	DescribedGitHubEnvironmentStarting: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'githubEnvironment', starting: true }) }),
	DescribedNarrow: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { describeMethods: true, method: 'githubEnvironment', width: 360 }),
	}),
	DescribedPolicyDisabled: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'off', policyDisabled: true }) }),
	DescribedCopilotRequired: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'off', copilotRequired: true }) }),
	DescribedFailed: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { describeMethods: true, method: 'off', failSharing: true }),
	}),
	WithoutDevTunnelOff: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'off', offerDevTunnel: false }) }),
	WithoutDevTunnelGitHubEnvironment: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'githubEnvironment', offerDevTunnel: false }) }),
	WithoutDevTunnelSharingDevTunnel: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { method: 'devTunnel', offerDevTunnel: false }) }),
	DescribedWithoutDevTunnelOff: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { describeMethods: true, method: 'off', offerDevTunnel: false }),
	}),
	DescribedWithoutDevTunnelGitHubEnvironment: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'githubEnvironment', offerDevTunnel: false }) }),
	DescribedWithoutDevTunnelStarting: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'githubEnvironment', starting: true, offerDevTunnel: false }) }),
	DescribedWithoutDevTunnelFailed: defineComponentFixture({
		labels: { kind: 'screenshot' }, additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: context => render(context, { describeMethods: true, method: 'off', failSharing: true, offerDevTunnel: false }),
	}),
	DescribedWithoutDevTunnelNarrow: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'githubEnvironment', offerDevTunnel: false, width: 360 }) }),
	DescribedWithoutDevTunnelSharingDevTunnel: defineComponentFixture({ labels: { kind: 'screenshot' }, render: context => render(context, { describeMethods: true, method: 'devTunnel', offerDevTunnel: false }) }),
});
