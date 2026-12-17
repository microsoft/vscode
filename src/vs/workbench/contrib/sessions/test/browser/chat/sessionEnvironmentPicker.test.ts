/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { IAction, toAction } from '../../../../../../base/common/actions.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ActionListItemKind, IActionListItemHover } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IMenuService, MenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { IExtensionRemoteAgentHostsService } from '../../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { getEntryAddress, IRemoteAgentHostEntry, IRemoteAgentHostService, NullRemoteAgentHostService, readWebSocketRemoteAgentHostEntries, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId, RemoteAgentHostsSettingId } from '../../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { MockContextKeyService, MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IAgentHostSessionsProvider, LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../common/agentHostSessionsProvider.js';
import { ISessionWorkspace, SessionTypeAuthRequirement } from '../../../../../services/sessions/common/session.js';
import { ISessionsProvider } from '../../../common/sessionsProvider.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import { OPEN_REMOTES_EDITOR_COMMAND_ID } from '../../../common/sessionCommands.js';
import { getDefaultSessionCreationEnvironment, getEnvironmentWorkspaceProvider, getPickedSessionCreationEnvironment, getRemoteSessionCreationEnvironment, getSessionCreationEnvironments, ISessionCreationEnvironment, SessionEnvironmentPicker } from '../../../browser/chat/sessionEnvironmentPicker.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../common/chatConstants.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';

suite('SessionEnvironmentPicker', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const folder = URI.file('/project');
	const workspace = upcastPartial<ISessionWorkspace>({ uri: folder });
	const local: ISessionCreationEnvironment = { id: 'local', kind: 'local', label: 'This Computer', icon: Codicon.deviceDesktop, providerIds: [LOCAL_AGENT_HOST_PROVIDER_ID] };
	const cloud: ISessionCreationEnvironment = { id: 'cloud', kind: 'cloud', label: 'Cloud', icon: Codicon.cloud, providerIds: ['cloud'] };

	function provider(id: string, environment: string, options: Partial<ISessionsProvider> = {}): ISessionsProvider {
		return upcastPartial<ISessionsProvider>({
			id, environment: { id: environment, label: environment }, label: id, icon: Codicon.remote,
			sessionTypes: [{ id: 'test', label: 'Test', icon: Codicon.remote, authRequirement: SessionTypeAuthRequirement.GitHub }],
			resolveWorkspace: () => workspace,
			getSessionTypes: () => [],
			...options,
		});
	}

	test('defaults local folders to This Computer even when Cloud resolves the recent workspace first', () => {
		const remote: ISessionCreationEnvironment = { id: 'remote', kind: 'remote', label: 'Remote', icon: Codicon.remote, providerIds: ['remote'] };
		const container: ISessionCreationEnvironment = { ...local, id: 'container:local', kind: 'container' };
		const environments = [cloud, local, remote, container];
		assert.deepStrictEqual([
			getDefaultSessionCreationEnvironment(environments, folder, 'cloud')?.id,
			getDefaultSessionCreationEnvironment(environments, undefined, undefined)?.id,
			getDefaultSessionCreationEnvironment(environments, URI.parse('vscode-agent-host://host/project'), 'remote')?.id,
			getDefaultSessionCreationEnvironment(environments, URI.parse('github:/owner/repo'), 'cloud')?.id,
			getDefaultSessionCreationEnvironment(environments, folder, LOCAL_AGENT_HOST_PROVIDER_ID, true)?.id,
			getDefaultSessionCreationEnvironment([cloud], folder, 'cloud')?.id,
		], ['local', 'local', 'remote', 'cloud', 'container:local', 'cloud']);
	});

	test('groups logical local and cloud destinations and excludes hidden hosts, Dev Containers and internal backends', () => {
		const providers = [
			provider(LOCAL_AGENT_HOST_PROVIDER_ID, 'local'),
			provider('another-local', 'local'),
			provider('cloud', 'cloud'),
			upcastPartial<IAgentHostSessionsProvider>({
				...provider('agenthost-remote-visible', 'remote'),
				connectionStatus: constObservable(RemoteAgentHostConnectionStatus.connected),
			}),
			upcastPartial<IAgentHostSessionsProvider>({
				...provider('agenthost-remote-hidden', 'remote'),
				connectionStatus: constObservable(RemoteAgentHostConnectionStatus.disconnected),
				isVisibleInEnvironmentPicker: constObservable(false),
			}),
			upcastPartial<IAgentHostSessionsProvider>({
				...provider('agenthost-devcontainer', 'remote'),
				connectionStatus: constObservable(RemoteAgentHostConnectionStatus.connected),
				devContainerSourceWorkspace: folder,
			}),
			provider('agenthost-remote-backend', 'cloud', { supportsWorkspaceSelection: false }),
		];
		assert.deepStrictEqual(getSessionCreationEnvironments(providers).map(({ id, kind, providerIds, description }) => ({ id, kind, providerIds, description })), [
			{ id: 'local', kind: 'local', providerIds: [LOCAL_AGENT_HOST_PROVIDER_ID, 'another-local'], description: undefined },
			{ id: 'cloud', kind: 'cloud', providerIds: ['cloud'], description: undefined },
			{ id: 'agenthost-remote-visible', kind: 'remote', providerIds: ['agenthost-remote-visible'], description: 'Connected' },
		]);
	});

	test('sorts remote environments naturally by label after local and cloud', () => {
		const remotes = ['agents-10', 'agents-2', 'agents-wsl', 'agents-1', 'agents-linux', 'agents-2'].map((label, index) => upcastPartial<IAgentHostSessionsProvider>({
			...provider(`agenthost-remote-${index}`, 'remote'), label,
			connectionStatus: constObservable(RemoteAgentHostConnectionStatus.connected),
		}));
		const providers = [remotes[0], provider('cloud', 'cloud'), remotes[1], provider(LOCAL_AGENT_HOST_PROVIDER_ID, 'local'), ...remotes.slice(2)];
		assert.deepStrictEqual(getSessionCreationEnvironments(providers).map(({ id, label }) => ({ id, label })), [
			{ id: 'local', label: 'This Computer' },
			{ id: 'cloud', label: 'Cloud' },
			{ id: 'agenthost-remote-3', label: 'agents-1' },
			{ id: 'agenthost-remote-1', label: 'agents-2' },
			{ id: 'agenthost-remote-5', label: 'agents-2' },
			{ id: 'agenthost-remote-0', label: 'agents-10' },
			{ id: 'agenthost-remote-4', label: 'agents-linux' },
			{ id: 'agenthost-remote-2', label: 'agents-wsl' },
		]);
	});

	test('preserves the checked workspace provider across provider registration order', () => {
		assert.deepStrictEqual([
			getDefaultSessionCreationEnvironment([cloud], folder, 'cloud', false, undefined, true)?.id,
			getDefaultSessionCreationEnvironment([cloud, local], folder, 'cloud', false, undefined, true)?.id,
			getDefaultSessionCreationEnvironment([local, cloud], folder, 'cloud', false, undefined, true)?.id,
			getDefaultSessionCreationEnvironment([local, cloud], folder, LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, true)?.id,
			getDefaultSessionCreationEnvironment([local], folder, 'cloud', false, undefined, true)?.id,
		], ['cloud', 'cloud', 'cloud', 'local', 'local']);
	});

	test('Cloud requires a supported session type, not merely a resolvable local folder', () => {
		const localProvider = provider(LOCAL_AGENT_HOST_PROVIDER_ID, 'local');
		const cloudProvider = provider('cloud', 'cloud');
		const supportedCloud = provider('cloud', 'cloud', {
			getSessionTypes: () => [{ id: 'cloud-agent', label: 'Cloud', icon: Codicon.cloud, authRequirement: SessionTypeAuthRequirement.GitHub }],
		});

		assert.deepStrictEqual([
			getEnvironmentWorkspaceProvider(local, [localProvider, cloudProvider], folder)?.id,
			getEnvironmentWorkspaceProvider(cloud, [localProvider, cloudProvider], folder)?.id,
			getEnvironmentWorkspaceProvider(cloud, [localProvider, supportedCloud], folder)?.id,
		], [LOCAL_AGENT_HOST_PROVIDER_ID, undefined, 'cloud']);
	});

	test('hides Cloud creation without disabling its workspace browse contributions', () => {
		const cloudProvider = provider('cloud', 'cloud', { sessionTypes: [] });
		assert.deepStrictEqual({
			environments: getSessionCreationEnvironments([cloudProvider]),
			workspace: cloudProvider.resolveWorkspace(folder),
			workspaceSelection: cloudProvider.supportsWorkspaceSelection !== false,
		}, { environments: [], workspace, workspaceSelection: true });
	});

	test('connection descriptions use the shared connection status labels', () => {
		const states = [
			RemoteAgentHostConnectionStatus.connected, RemoteAgentHostConnectionStatus.connecting,
			RemoteAgentHostConnectionStatus.disconnected, RemoteAgentHostConnectionStatus.reconnecting,
			RemoteAgentHostConnectionStatus.incompatible('Update required', ['1']),
		];
		const providers = states.map((connectionStatus, index) => upcastPartial<IAgentHostSessionsProvider>({
			...provider(`agenthost-remote-${index}`, 'remote'), connectionStatus: constObservable(connectionStatus),
		}));
		assert.deepStrictEqual(getSessionCreationEnvironments(providers).map(environment => environment.description), [
			'Connected', 'Connecting', 'Disconnected', 'Reconnecting', 'Update required',
		]);
	});

	test('keeps worktree-capable providers in This Computer without separate isolation environments', () => {
		const providers = [
			provider(LOCAL_AGENT_HOST_PROVIDER_ID, 'local', { setIsolationMode: async () => { } }),
			provider('folder-only', 'local'),
			provider('cloud', 'cloud'),
		];
		assert.deepStrictEqual(getSessionCreationEnvironments(providers).map(({ id, label, providerIds }) => ({ id, label, providerIds })), [
			{ id: 'local', label: 'This Computer', providerIds: [LOCAL_AGENT_HOST_PROVIDER_ID, 'folder-only'] },
			{ id: 'cloud', label: 'Cloud', providerIds: ['cloud'] },
		]);
	});

	test('an explicitly selected host never resolves through another host or an unavailable provider', () => {
		const remote: ISessionCreationEnvironment = { id: 'remote', kind: 'remote', label: 'Remote', icon: Codicon.remote, providerIds: ['agenthost-remote-selected'] };
		const selected = upcastPartial<IAgentHostSessionsProvider>({
			...provider('agenthost-remote-selected', 'remote'),
			isVisibleInEnvironmentPicker: constObservable(false),
		});
		assert.strictEqual(getEnvironmentWorkspaceProvider(remote, [selected, provider('agenthost-remote-other', 'remote')], folder), undefined);
	});

	test('a hidden but available remote stays resolvable for a selected draft without returning to the picker', () => {
		const selected = upcastPartial<IAgentHostSessionsProvider>({
			...provider('agenthost-selected', 'remote'),
			connectionStatus: constObservable(RemoteAgentHostConnectionStatus.connected),
			isAvailableInEnvironmentPicker: constObservable(true),
			isVisibleInEnvironmentPicker: constObservable(false),
		});
		const environment = getRemoteSessionCreationEnvironment(selected)!;
		assert.deepStrictEqual({
			picker: getSessionCreationEnvironments([selected]),
			selected: environment.id,
			resolved: getEnvironmentWorkspaceProvider(environment, [selected], folder)?.id,
		}, { picker: [], selected: selected.id, resolved: selected.id });
	});

	test('a draft keeps its picked environment while one of its providers is registered, even unlisted, and drops it once all are gone', () => {
		const picked: ISessionCreationEnvironment = { id: 'agenthost-jobs', kind: 'remote', label: 'Jobs', icon: Codicon.remote, providerIds: ['agenthost-jobs'], description: 'Connected' };
		const listed: ISessionCreationEnvironment = { ...picked, description: 'Disconnected' };
		const jobs = provider('agenthost-jobs', 'remote');
		assert.deepStrictEqual([
			getPickedSessionCreationEnvironment(picked, [local, listed], [jobs]),
			getPickedSessionCreationEnvironment(picked, [local], [jobs]),
			getPickedSessionCreationEnvironment(picked, [local], [provider(LOCAL_AGENT_HOST_PROVIDER_ID, 'local')]),
		], [listed, picked, undefined]);
	});

	for (const containerRequested of [false, true]) {
		test(`restored hidden remote retains its destination without adding it to the picker (container: ${containerRequested})`, () => {
			const remote = upcastPartial<IAgentHostSessionsProvider>({
				...provider('agenthost-hidden', 'remote'), connectionStatus: constObservable(RemoteAgentHostConnectionStatus.connected),
				isVisibleInEnvironmentPicker: constObservable(false), isAvailableInEnvironmentPicker: constObservable(true),
			});
			const environments = getSessionCreationEnvironments([provider(LOCAL_AGENT_HOST_PROVIDER_ID, 'local'), remote]);
			const selected = getDefaultSessionCreationEnvironment(environments, URI.parse('vscode-agent-host://host/project'), remote.id, containerRequested, remote);
			assert.deepStrictEqual({
				selected: selected && { id: selected.id, kind: selected.kind, label: selected.label, providers: selected.providerIds },
				picker: environments.map(environment => environment.id),
				resolved: selected && getEnvironmentWorkspaceProvider(selected, [remote], folder)?.id,
			}, {
				selected: { id: containerRequested ? `container:${remote.id}` : remote.id, kind: containerRequested ? 'container' : 'remote', label: containerRequested ? 'Dev Container for Folder' : remote.label, providers: [remote.id] },
				picker: ['local'], resolved: remote.id,
			});
		});
	}

	test('renders before repository controls, updates its accessible name, and selects through the action widget', async () => {
		const instantiation = store.add(new TestInstantiationService());
		let hide: (() => void) | undefined;
		let accept: ((index: number) => void) | undefined;
		let labels: (string | undefined)[] = [];
		let hovers: IActionListItemHover['content'][] = [];
		let ariaLabels: (string | undefined)[] = [];
		const selected = observableValue<ISessionCreationEnvironment | undefined>('environment', local);
		const tooltipLabels: string[] = [];
		instantiation.stub(IActionWidgetService, upcastPartial<IActionWidgetService>({
			isVisible: false,
			hide: () => hide?.(),
			show: (...args: Parameters<IActionWidgetService['show']>) => {
				const [, , items, delegate, , , , accessibilityProvider] = args;
				labels = items.map(item => item.label);
				hovers = items.map(item => item.hover?.content);
				ariaLabels = items.map(item => accessibilityProvider?.getAriaLabel?.(item)?.toString());
				hide = () => delegate.onHide();
				accept = index => delegate.onSelect(items[index].item!);
			},
		}));
		instantiation.stub(IMenuService, { getMenuActions: () => [] });
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		instantiation.stub(IKeybindingService, new class extends MockKeybindingService {
			override appendKeybinding(label: string): string {
				tooltipLabels.push(label);
				return `${label} (Ctrl+K Ctrl+E)`;
			}
		}());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(ICommandService, {});
		const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: false });
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(ISessionsProvidersService, { getProvider: () => undefined });
		instantiation.stub(IRemoteAgentHostService, new NullRemoteAgentHostService());
		instantiation.stub(IMissionControlEnvironmentService, { enabled: false, hosts: constObservable([]) });
		instantiation.stub(IExtensionRemoteAgentHostsService, { hosts: constObservable([]) });
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		const picker = store.add(instantiation.createInstance(SessionEnvironmentPicker, constObservable([local, cloud]), selected, async environment => selected.set(environment, undefined), () => [], () => undefined));
		const container = dom.$('div');
		dom.append(container, dom.$('span', undefined, 'Repository'));
		store.add(picker.render(container, {
			focusCommand: { id: 'sessions.focusEnvironmentPicker', when: ContextKeyExpr.true(), enabled: constObservable(true) },
		}));
		const trigger = container.querySelector<HTMLElement>('[role="button"]')!;
		picker.showPicker();
		accept?.(1);
		await Promise.resolve();
		assert.deepStrictEqual({
			order: container.textContent,
			labels,
			hovers,
			ariaLabels,
			selected: selected.get()?.id,
			ariaLabel: trigger.getAttribute('aria-label'),
			expanded: trigger.getAttribute('aria-expanded'),
			toolbar: !!trigger.closest('.monaco-toolbar'),
			tooltipLabels,
		}, {
			order: 'CloudRepository', labels: ['This Computer', 'Cloud'],
			hovers: ['Run this session directly on this computer', 'Run this session in the cloud on GitHub'],
			ariaLabels: ['This Computer, Run this session directly on this computer', 'Cloud, Run this session in the cloud on GitHub'],
			selected: 'cloud', ariaLabel: 'Environment where the agent runs: Cloud', expanded: 'false', toolbar: true,
			tooltipLabels: ['Environment where the agent runs: This Computer', 'Environment where the agent runs: Cloud'],
		});
	});

	test('shows the selected remote\'s connection status while it is not connected', () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(IActionWidgetService, upcastPartial<IActionWidgetService>({ isVisible: false, hide: () => { } }));
		instantiation.stub(IMenuService, { getMenuActions: () => [] });
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(ICommandService, {});
		const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: false });
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.stub(IConfigurationService, configuration);
		const connection = observableValue<RemoteAgentHostConnectionStatus>('connection', RemoteAgentHostConnectionStatus.connected);
		const host = upcastPartial<IAgentHostSessionsProvider>({ ...provider('agenthost-remote', 'remote'), label: 'Build Box', connectionStatus: connection });
		instantiation.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>(id: string) => (id === host.id ? host : undefined) as T | undefined });
		instantiation.stub(IRemoteAgentHostService, new NullRemoteAgentHostService());
		instantiation.stub(IMissionControlEnvironmentService, { enabled: false, hosts: constObservable([]) });
		instantiation.stub(IExtensionRemoteAgentHostsService, { hosts: constObservable([]) });
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		const remote: ISessionCreationEnvironment = { id: host.id, kind: 'remote', label: 'Build Box', icon: Codicon.remote, providerIds: [host.id] };
		const picker = store.add(instantiation.createInstance(SessionEnvironmentPicker, constObservable([local, remote]), constObservable(remote), async () => { }, () => [], () => undefined));
		const container = dom.$('div');
		store.add(picker.render(container));
		const trigger = container.querySelector<HTMLElement>('[role="button"]')!;
		const shown = [RemoteAgentHostConnectionStatus.connected, RemoteAgentHostConnectionStatus.reconnecting, RemoteAgentHostConnectionStatus.disconnected, RemoteAgentHostConnectionStatus.connected].map(status => {
			connection.set(status, undefined);
			return { icon: [...trigger.querySelector('.codicon')!.classList].filter(name => name.startsWith('codicon-')).join(' '), ariaLabel: trigger.getAttribute('aria-label'), text: trigger.textContent };
		});
		assert.deepStrictEqual(shown, [
			{ icon: 'codicon-remote', ariaLabel: 'Environment where the agent runs: Build Box', text: 'Build Box' },
			{ icon: 'codicon-loading codicon-modifier-spin', ariaLabel: 'Environment where the agent runs: Build Box (Reconnecting)', text: 'Build Box' },
			{ icon: 'codicon-debug-disconnect', ariaLabel: 'Environment where the agent runs: Build Box (Disconnected)', text: 'Build Box' },
			{ icon: 'codicon-remote', ariaLabel: 'Environment where the agent runs: Build Box', text: 'Build Box' },
		]);
	});

	test('shows an environment\'s detail below it and in its accessible name', () => {
		const instantiation = store.add(new TestInstantiationService());
		let items: readonly { readonly detail?: string; readonly label?: string }[] = [];
		let ariaLabels: (string | undefined)[] = [];
		instantiation.stub(IActionWidgetService, upcastPartial<IActionWidgetService>({
			isVisible: false,
			hide: () => { },
			show: (...args: Parameters<IActionWidgetService['show']>) => {
				const [, , shown, , , , , accessibilityProvider] = args;
				items = shown;
				ariaLabels = shown.map(item => accessibilityProvider?.getAriaLabel?.(item)?.toString());
			},
		}));
		instantiation.stub(IMenuService, { getMenuActions: () => [] });
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(ICommandService, {});
		const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: false });
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.stub(IConfigurationService, configuration);
		instantiation.stub(ISessionsProvidersService, { getProvider: () => undefined });
		instantiation.stub(IRemoteAgentHostService, new NullRemoteAgentHostService());
		instantiation.stub(IMissionControlEnvironmentService, { enabled: false, hosts: constObservable([]) });
		instantiation.stub(IExtensionRemoteAgentHostsService, { hosts: constObservable([]) });
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		const picker = store.add(instantiation.createInstance(SessionEnvironmentPicker, constObservable([local, cloud]), observableValue<ISessionCreationEnvironment | undefined>('environment', local), async () => { }, () => [], environment => environment === cloud ? 'Uses only one folder' : undefined));
		store.add(picker.render(dom.$('div')));
		picker.showPicker();
		assert.deepStrictEqual({ details: items.map(item => item.detail), ariaLabels }, {
			details: [undefined, 'Uses only one folder'],
			ariaLabels: ['This Computer, Run this session directly on this computer', 'Cloud, Uses only one folder, Run this session in the cloud on GitHub'],
		});
	});

	test('describes every entry kind in its hover and accessible name', () => {
		const instantiation = store.add(new TestInstantiationService());
		const configuration = new TestConfigurationService({
			[RemoteAgentHostsEnabledSettingId]: true, [ENVIRONMENT_PICKER_SETTING]: true, [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: true,
		});
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.stub(IConfigurationService, configuration);
		const entries: readonly IRemoteAgentHostEntry[] = [
			{ name: 'build-box', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:remote', hostName: 'remote' } },
			{ name: 'laptop', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'remote', clusterId: 'test' } },
			{ name: 'Ubuntu', connection: { type: RemoteAgentHostEntryType.WSL, address: 'wsl:Ubuntu', distro: 'Ubuntu' } },
			{ name: 'desktop', connection: { type: RemoteAgentHostEntryType.CloudSandbox, address: 'cloudsandbox:remote', environmentId: 'remote', environmentKind: 'user-local' } },
			{ name: 'my_host*', connection: { type: RemoteAgentHostEntryType.WebSocket, address: 'ws://localhost:3000' } },
			{ name: 'Jobs', connection: { type: RemoteAgentHostEntryType.Extension, address: '127.0.0.1:8445', extensionId: 'publisher.jobs', extensionDisplayName: 'Job_runner' } },
		];
		const providers = entries.map((entry, index) => upcastPartial<IAgentHostSessionsProvider>({
			...provider(`agenthost-remote-${index}`, 'remote'), label: entry.name, remoteAddress: getEntryAddress(entry),
			connectionStatus: constObservable(RemoteAgentHostConnectionStatus.disconnected),
		}));
		instantiation.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>(id: string) => providers.find(provider => provider.id === id) as T | undefined });
		// Mission Control and extensions describe the hosts the service is not dialing: a GitHub Environment and an extension's host the user disconnected.
		instantiation.stub(IRemoteAgentHostService, { configuredEntries: entries.filter(entry => entry.connection.type !== RemoteAgentHostEntryType.CloudSandbox && entry.connection.type !== RemoteAgentHostEntryType.Extension) });
		instantiation.stub(IMissionControlEnvironmentService, { enabled: true, accountKey: 'account', hosts: constObservable([{ id: 'remote', name: 'desktop', kind: 'user-local', status: 'online' }]) });
		instantiation.stub(IExtensionRemoteAgentHostsService, { hosts: constObservable([{ name: 'Jobs', address: '127.0.0.1:8445', extensionId: 'publisher.jobs', extensionDisplayName: 'Job_runner' }]) });
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
		instantiation.stub(ITelemetryService, new TestExperimentTriggerTelemetryService());
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		instantiation.stub(ICommandService, {});
		const menuActions = [
			instantiation.createInstance(MenuItemAction, { id: 'test.ssh', title: 'SSH...', tooltip: 'Connect over *SSH*' }, undefined, undefined, undefined, undefined),
			instantiation.createInstance(MenuItemAction, { id: 'test.other', title: 'Other...' }, undefined, undefined, undefined, undefined),
		];
		instantiation.stub(IMenuService, { getMenuActions: () => [['navigation', menuActions]] });
		let described: { hover: IActionListItemHover['content']; aria: string | undefined }[] = [];
		instantiation.stub(IActionWidgetService, upcastPartial<IActionWidgetService>({
			isVisible: false,
			hide: () => { },
			show: (...args: Parameters<IActionWidgetService['show']>) => {
				const [, , items, , , , , accessibilityProvider] = args;
				described = items.filter(item => item.kind === ActionListItemKind.Action)
					.map(item => ({ hover: item.hover?.content, aria: accessibilityProvider?.getAriaLabel?.(item)?.toString() }));
			},
		}));
		const container: ISessionCreationEnvironment = { id: 'container:local', kind: 'container', label: 'Dev Container for Folder', icon: Codicon.remote, providerIds: [LOCAL_AGENT_HOST_PROVIDER_ID] };
		const picker = store.add(instantiation.createInstance(SessionEnvironmentPicker, constObservable([local, cloud, ...getSessionCreationEnvironments(providers), container]), observableValue<ISessionCreationEnvironment | undefined>(store, local), async () => { }, () => [], () => undefined));
		store.add(picker.render(dom.$('div')));
		picker.showPicker();
		const remote = (name: string, hover: string, escaped = hover) => ({ hover: escaped, aria: `${name}, Disconnected, ${hover}` });
		assert.deepStrictEqual(described, [
			{ hover: 'Run this session directly on this computer', aria: 'This Computer, Run this session directly on this computer' },
			{ hover: 'Run this session in the cloud on GitHub', aria: 'Cloud, Run this session in the cloud on GitHub' },
			remote('build-box', 'Run this session on build-box over SSH'),
			remote('desktop', 'Run this session on desktop, shared through GitHub Environments'),
			remote('Jobs', 'Run this session on Jobs, registered by the Job_runner extension', 'Run this session on Jobs, registered by the Job\\_runner extension'),
			remote('laptop', 'Run this session on laptop through a dev tunnel'),
			remote('my_host*', 'Run this session on my_host*', 'Run this session on my\\_host\\*'),
			remote('Ubuntu', 'Run this session on Ubuntu in WSL'),
			{ hover: 'Run this session in a dev container for the selected folder', aria: 'Dev Container for Folder, Run this session in a dev container for the selected folder' },
			{ hover: 'Connect over \\*SSH\\*', aria: 'SSH..., Connect over *SSH*' },
			{ hover: undefined, aria: 'Other...' },
			{ hover: 'Add, connect, and manage remote environments', aria: 'Manage Remote Environments..., Add, connect, and manage remote environments' },
		]);
	});

	test('a window that cannot open the Remote Environments editor, such as an editor window, offers no Manage Remote Environments and keeps each remote\'s own actions', () => {
		const instantiation = store.add(new TestInstantiationService());
		const configuration = new TestConfigurationService({ [RemoteAgentHostsEnabledSettingId]: true, [ENVIRONMENT_PICKER_SETTING]: true, [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: true });
		store.add(configuration.onDidChangeConfigurationEmitter);
		instantiation.stub(IConfigurationService, configuration);
		const entry: IRemoteAgentHostEntry = { name: 'SSH', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:remote', hostName: 'remote' } };
		const remote = upcastPartial<IAgentHostSessionsProvider>({ ...provider('agenthost-remote-0', 'remote'), label: entry.name, remoteAddress: getEntryAddress(entry), connectionStatus: constObservable(RemoteAgentHostConnectionStatus.disconnected) });
		instantiation.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>(id: string) => (id === remote.id ? remote : undefined) as T | undefined });
		instantiation.stub(IRemoteAgentHostService, { configuredEntries: [entry] });
		instantiation.stub(IMissionControlEnvironmentService, { enabled: false, accountKey: undefined, hosts: constObservable([]) });
		instantiation.stub(IExtensionRemoteAgentHostsService, { hosts: constObservable([]) });
		instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: false }); // An editor window, which has no Remote Environments editor
		const telemetry = new TestExperimentTriggerTelemetryService();
		instantiation.stub(ITelemetryService, telemetry);
		instantiation.stub(IContextKeyService, new MockContextKeyService());
		instantiation.stub(IHoverService, NullHoverService);
		instantiation.stub(IKeybindingService, new MockKeybindingService());
		instantiation.stub(ICommandService, {});
		instantiation.stub(IMenuService, { getMenuActions: () => [] });
		let shown: { label: string | undefined; submenu: string[] | undefined }[] = [];
		instantiation.stub(IActionWidgetService, upcastPartial<IActionWidgetService>({
			isVisible: false,
			hide: () => { },
			show: (...args: Parameters<IActionWidgetService['show']>) => {
				shown = args[2].filter(item => item.kind === ActionListItemKind.Action).map(item => ({ label: item.label, submenu: item.submenuActions?.map(action => action.label) }));
			},
		}));
		const environments = getSessionCreationEnvironments([remote]);
		const picker = store.add(instantiation.createInstance(SessionEnvironmentPicker, constObservable([local, ...environments]), observableValue<ISessionCreationEnvironment | undefined>(store, local), async () => { }, environment => environment.id === local.id ? [] : [toAction({ id: 'manage.ssh', label: 'Manage SSH', run: () => { } })], () => undefined));
		store.add(picker.render(dom.$('div')));
		picker.showPicker();

		assert.deepStrictEqual({ shown, triggers: [...telemetry.triggers] }, {
			shown: [{ label: 'This Computer', submenu: [] }, { label: 'SSH', submenu: ['Manage SSH'] }],
			triggers: [],
		});
	});

	for (const { remotesEnabled, environmentPickerEnabled } of [false, true].flatMap(remotesEnabled => [false, true].map(environmentPickerEnabled => ({ remotesEnabled, environmentPickerEnabled })))) {
		for (const manageEnabled of [undefined, false, true]) {
			test(`Manage visibility follows all gates (remotes: ${remotesEnabled}, picker: ${environmentPickerEnabled}, manage: ${manageEnabled})`, async () => {
				const instantiation = store.add(new TestInstantiationService());
				const configuration = new TestConfigurationService({
					[RemoteAgentHostsEnabledSettingId]: remotesEnabled,
					[ENVIRONMENT_PICKER_SETTING]: environmentPickerEnabled,
					...(manageEnabled === undefined ? {} : { [ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: manageEnabled }),
					[RemoteAgentHostsSettingId]: [
						{ name: 'WebSocket', address: 'ws://localhost:3000' },
						{ name: 'Secure WebSocket', address: 'wss://host.example.com:3000' },
					],
				});
				store.add(configuration.onDidChangeConfigurationEmitter);
				instantiation.stub(IConfigurationService, configuration);
				const entries: readonly IRemoteAgentHostEntry[] = [
					{ name: 'SSH', connection: { type: RemoteAgentHostEntryType.SSH, address: 'ssh:remote', hostName: 'remote' } },
					{ name: 'Tunnel', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'remote', clusterId: 'test' } },
					{ name: 'WSL', connection: { type: RemoteAgentHostEntryType.WSL, address: 'wsl:Ubuntu', distro: 'Ubuntu' } },
					{ name: 'Environment', connection: { type: RemoteAgentHostEntryType.CloudSandbox, address: 'cloudsandbox:remote', environmentId: 'remote', environmentKind: 'user-local' } },
					{ name: 'Dev Container', connection: { type: RemoteAgentHostEntryType.DevContainer, address: 'devcontainer:remote', hostPath: '/project' } },
					...readWebSocketRemoteAgentHostEntries(configuration),
				];
				const providers: ISessionsProvider[] = entries.map((entry, index) => upcastPartial<IAgentHostSessionsProvider>({
					...provider(`agenthost-remote-${index}`, 'remote'),
					label: entry.name,
					remoteAddress: getEntryAddress(entry),
					connectionStatus: constObservable(index % 2 ? RemoteAgentHostConnectionStatus.connected : RemoteAgentHostConnectionStatus.disconnected),
				}));
				providers.push(upcastPartial<IAgentHostSessionsProvider>({
					...provider('agenthost-remote-unknown', 'remote'), label: 'Unknown',
					remoteAddress: 'unknown:remote', connectionStatus: constObservable(RemoteAgentHostConnectionStatus.disconnected),
				}));
				const otherEnvironments = [
					{ id: 'managed', kind: 'managed-sandbox', label: 'Managed Sandbox' },
					{ id: 'future', kind: 'future-kind', label: 'Future Environment' },
				];
				for (const host of otherEnvironments) {
					providers.push(upcastPartial<IAgentHostSessionsProvider>({
						...provider(`agenthost-${host.id}`, 'remote'), label: host.label,
						remoteAddress: `cloudsandbox:${host.id}`, connectionStatus: constObservable(RemoteAgentHostConnectionStatus.disconnected),
					}));
				}
				const hosts = observableValue<readonly IMissionControlHost[]>(store, [
					{ id: 'remote', name: 'Environment', kind: 'user-local', status: 'online' },
					...otherEnvironments.map(host => ({ ...host, name: host.label, status: 'online' })),
				]);
				const inventory = { enabled: true, accountKey: 'account' as string | undefined };
				instantiation.stub(IMissionControlEnvironmentService, {
					hosts,
					get enabled() { return inventory.enabled; },
					get accountKey() { return inventory.accountKey; },
				});
				instantiation.stub(ISessionsProvidersService, { getProvider: <T extends ISessionsProvider>(id: string) => providers.find(provider => provider.id === id) as T | undefined });
				// A WebSocket host the user disconnected isn't dialed, so only its settings entry describes it.
				let configuredEntries = entries.filter(entry => entry.connection.type !== RemoteAgentHostEntryType.CloudSandbox && entry.name !== 'Secure WebSocket');
				instantiation.stub(IRemoteAgentHostService, { get configuredEntries() { return configuredEntries; } });
				instantiation.stub(IExtensionRemoteAgentHostsService, { hosts: constObservable([]) });
				instantiation.stub(IWorkbenchEnvironmentService, { isSessionsWindow: true });
				const telemetry = new TestExperimentTriggerTelemetryService();
				instantiation.stub(ITelemetryService, telemetry);
				instantiation.stub(IContextKeyService, new MockContextKeyService());
				instantiation.stub(IHoverService, NullHoverService);
				instantiation.stub(IKeybindingService, new MockKeybindingService());
				const calls: string[] = [];
				instantiation.stub(ICommandService, {
					executeCommand: async (id, ...args) => {
						calls.push(`command:${id}:${args.join(',')}`);
						return undefined;
					},
				});
				const connectionAction = instantiation.createInstance(MenuItemAction, { id: 'test.connect', title: 'Connect via SSH...', icon: Codicon.remote }, undefined, undefined, undefined, undefined);
				instantiation.stub(IMenuService, { getMenuActions: () => [['navigation', [connectionAction]]] });
				let accept: ((index: number) => void) | undefined;
				let hide: (() => void) | undefined;
				let menu: { label: string | undefined; separator: boolean }[] = [];
				let submenus: (readonly string[] | undefined)[] = [];
				let unknownActions: readonly IAction[] | undefined;
				let hideDefaultKeybindingTooltip: boolean | undefined;
				instantiation.stub(IActionWidgetService, upcastPartial<IActionWidgetService>({
					isVisible: false,
					hide: () => { calls.push('hide'); hide?.(); },
					show: (...args: Parameters<IActionWidgetService['show']>) => {
						const [, , items, delegate, , , , , options] = args;
						hideDefaultKeybindingTooltip = options?.hideDefaultKeybindingTooltip;
						menu = items.map(item => ({ label: item.label, separator: item.kind === ActionListItemKind.Separator }));
						submenus = items.filter(item => item.kind === ActionListItemKind.Action).map(item => item.submenuActions?.map(action => action.label));
						unknownActions = items.find(item => item.label === 'Unknown')?.submenuActions;
						hide = () => delegate.onHide();
						accept = index => delegate.onSelect(items[index].item!);
					},
				}));
				const selected = observableValue<ISessionCreationEnvironment | undefined>(store, local);
				const remoteEnvironments = getSessionCreationEnvironments(providers);
				const picker = store.add(instantiation.createInstance(SessionEnvironmentPicker, constObservable([local, ...remoteEnvironments]), selected, async environment => {
					calls.push(`select:${environment.id}`);
					selected.set(environment, undefined);
				}, environment => environment.kind === 'remote' ? [toAction({
					id: `manage.${environment.id}`, label: `Manage ${environment.label}`, run: () => { calls.push(`manage:${environment.label}`); },
				})] : [], () => undefined));
				const container = dom.$('div');
				store.add(picker.render(container));
				const trigger = container.querySelector<HTMLElement>('[role="button"]')!;
				assert.deepStrictEqual(telemetry.triggers, []);
				trigger.click();
				const showManage = remotesEnabled && environmentPickerEnabled && manageEnabled === true;
				await unknownActions?.[0].run();
				if (showManage) {
					accept!(menu.length - 1);
					await Promise.resolve();
				}
				assert.deepStrictEqual({
					menu, hideDefaultKeybindingTooltip, remoteSubmenus: submenus.slice(1, providers.length + 1), calls, selected: selected.get()?.id, expanded: trigger.getAttribute('aria-expanded'), triggers: telemetry.triggers,
				}, {
					menu: [
						{ label: 'This Computer', separator: false },
						...['Dev Container', 'Environment', 'Future Environment', 'Managed Sandbox', 'Secure WebSocket', 'SSH', 'Tunnel', 'Unknown', 'WebSocket', 'WSL'].map(label => ({ label, separator: false })),
						{ label: '', separator: true },
						{ label: 'Connect via SSH...', separator: false },
						...(showManage ? [{ label: '', separator: true }, { label: 'Manage Remote Environments...', separator: false }] : []),
					],
					hideDefaultKeybindingTooltip: true,
					remoteSubmenus: [
						['Manage Dev Container'],
						showManage ? undefined : ['Manage Environment'],
						['Manage Future Environment'], ['Manage Managed Sandbox'],
						showManage ? undefined : ['Manage Secure WebSocket'],
						showManage ? undefined : ['Manage SSH'],
						showManage ? undefined : ['Manage Tunnel'],
						['Manage Unknown'],
						showManage ? undefined : ['Manage WebSocket'],
						showManage && isWindows ? undefined : ['Manage WSL'],
					],
					calls: ['manage:Unknown', ...(showManage ? ['hide', `command:${OPEN_REMOTES_EDITOR_COMMAND_ID}:`] : [])],
					selected: 'local', expanded: showManage ? 'false' : 'true',
					triggers: remotesEnabled && environmentPickerEnabled ? [`config.${ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING}`] : [],
				});
				hide?.();
				configuredEntries = [...entries];
				await configuration.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, !manageEnabled);
				trigger.click();
				const submenuFor = (label: string) => submenus[menu.findIndex(item => item.label === label)];
				assert.deepStrictEqual({
					visibleAfterSettingChange: menu.some(item => item.label === 'Manage Remote Environments...'),
					sshSubmenu: submenuFor('SSH'), environmentSubmenu: submenuFor('Environment'), websocketSubmenu: submenuFor('WebSocket'),
					triggers: telemetry.triggers,
				}, {
					visibleAfterSettingChange: remotesEnabled && environmentPickerEnabled && !manageEnabled,
					sshSubmenu: remotesEnabled && environmentPickerEnabled && !manageEnabled ? undefined : ['Manage SSH'],
					environmentSubmenu: remotesEnabled && environmentPickerEnabled && !manageEnabled ? undefined : ['Manage Environment'],
					websocketSubmenu: remotesEnabled && environmentPickerEnabled && !manageEnabled ? undefined : ['Manage WebSocket'],
					triggers: remotesEnabled && environmentPickerEnabled ? [`config.${ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING}`] : [],
				});
				if (showManage) {
					await configuration.setUserConfiguration(ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, true);
					const environmentSubmenu = () => {
						hide?.();
						trigger.click();
						return submenuFor('Environment');
					};
					await configuration.setUserConfiguration(ENVIRONMENT_PICKER_SETTING, false);
					const pickerDisabled = environmentSubmenu();
					const manageWithoutPicker = menu.some(item => item.label === 'Manage Remote Environments...');
					await configuration.setUserConfiguration(ENVIRONMENT_PICKER_SETTING, true);
					const pickerReenabled = environmentSubmenu();
					hosts.set(hosts.get().map(host => ({ ...host, status: 'offline' })), undefined);
					const offline = environmentSubmenu();
					accept!(menu.findIndex(item => item.label === 'Environment'));
					await Promise.resolve();
					const selectedEnvironment = selected.get()?.id;
					inventory.enabled = false;
					const disabled = environmentSubmenu();
					inventory.enabled = true;
					inventory.accountKey = undefined;
					const signedOut = environmentSubmenu();
					inventory.accountKey = 'other-account';
					hosts.set([], undefined);
					const withdrawn = environmentSubmenu();
					assert.deepStrictEqual({ pickerDisabled, manageWithoutPicker, pickerReenabled, offline, selectedEnvironment, disabled, signedOut, withdrawn }, {
						pickerDisabled: ['Manage Environment'], manageWithoutPicker: false, pickerReenabled: undefined,
						offline: undefined, selectedEnvironment: providers.find(provider => provider.label === 'Environment')?.id,
						disabled: ['Manage Environment'], signedOut: ['Manage Environment'], withdrawn: ['Manage Environment'],
					});
				}
			});
		}
	}
});
