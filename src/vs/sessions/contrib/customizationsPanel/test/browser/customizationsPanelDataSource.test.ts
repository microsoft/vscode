/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { CustomizationEnablementKind, McpServerStatus } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ICustomizationMarketplaceResource } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IAgentHostCustomizationService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../../../workbench/contrib/chat/browser/aiCustomization/copilotConnectorsService.js';
import { ICustomizationHarnessService, IHarnessDescriptor } from '../../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { createCustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService, IRecordedCustomizationMarketplaceResource } from '../../../../../workbench/contrib/chat/common/customizationMarketplaceInstallService.js';
import { IAICustomizationWorkspaceService } from '../../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { ContributionEnablementState } from '../../../../../workbench/contrib/chat/common/enablement.js';
import { IMcpRegistry } from '../../../../../workbench/contrib/mcp/common/mcpRegistryTypes.js';
import { IMcpServer, IMcpService, IMcpWorkbenchService, McpConnectionState } from '../../../../../workbench/contrib/mcp/common/mcpTypes.js';
import { IAgentHostMcpServer } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { CustomizationsPanelDataSource } from '../../browser/customizationsPanelDataSource.js';
import { getCustomizationsPanelRows } from '../../common/customizationsPanelModel.js';

suite('CustomizationsPanelDataSource', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createDataSource(options: {
		sessionType?: string;
		servers?: readonly IAgentHostMcpServer[];
		localServers?: readonly IMcpServer[];
		connectors?: Partial<ICopilotConnectorsService>;
		changed?: Event<void>;
		installations?: readonly IRecordedCustomizationMarketplaceResource[];
	} = {}) {
		const services = store.add(new TestInstantiationService());
		const session = observableValue('session', URI.from({ scheme: options.sessionType ?? 'agent-host-copilotcli', path: '/session' }));
		const errors: string[] = [];
		services.stub(ICustomizationHarnessService, {
			activeSessionResource: session,
			getActiveDescriptor: () => upcastPartial<IHarnessDescriptor>({ hiddenMcpServerCollectionIds: [] }),
		});
		services.stub(IAgentHostCustomizationService, {
			onDidChangeCustomizations: options.changed ?? Event.None,
			getMcpServers: () => options.servers ?? [],
		});
		services.stub(IMcpService, {
			servers: observableValue('mcpServers', options.localServers ?? []),
			enablementModel: {
				readEnabled: () => ContributionEnablementState.EnabledProfile,
				readProfileEnabled: () => true,
				remove: () => assert.fail('Must not remove profile enablement'),
				setEnabled: () => assert.fail('Must not change profile enablement'),
			},
		});
		services.stub(IMcpWorkbenchService, { onChange: Event.None, local: [] });
		services.stub(IMcpRegistry, { collections: observableValue('mcpCollections', []) });
		services.stub(ICustomizationMarketplaceInstallService, {
			installations: observableValue('installations', createCustomizationMarketplaceInstallationSnapshot(options.installations ?? [])),
		});
		services.stub(IAICustomizationWorkspaceService, {});
		services.stub(IEditorService, {});
		services.stub(INotificationService, { error: (error: Error) => errors.push(error.message) });
		services.stub(ICopilotConnectorsService, { onDidChange: Event.None, onDidChangeAccount: Event.None, connectors: [], ...options.connectors });
		services.stub(IConfigurationService, new TestConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true }));
		services.stub(ILogService, new NullLogService());
		const source = store.add(services.createInstance(CustomizationsPanelDataSource));
		return { source, session, errors };
	}

	test('keeps an empty Agent Host inventory empty without reading plugin or extension inventories', () => {
		const { source } = createDataSource({ sessionType: 'agent-host-claude' });
		assert.deepStrictEqual(source.input.get(), { sessionResource: 'agent-host-claude:/session', mcpServers: [] });
	});

	for (const sessionType of ['agent-host-copilotcli', 'agent-host-claude', 'agent-host-codex']) {
		test(`uses effective session state and the owning MCP session setter for ${sessionType}`, async () => {
			const calls: boolean[] = [];
			const { source } = createDataSource({
				sessionType,
				servers: [upcastPartial<IAgentHostMcpServer>({
					id: 'server', name: 'Server', enabled: false, status: McpServerStatus.Stopped,
					enablement: [{ kind: CustomizationEnablementKind.Session, enabled: false }, { kind: CustomizationEnablementKind.Global, enabled: true }],
					setEnabled: enabled => calls.push(enabled),
				})],
			});
			const row = getCustomizationsPanelRows(source.input.get())[0];
			await source.setEnabled(row, true);
			assert.deepStrictEqual({ enabled: row.enabled, title: row.toggleTitle, calls }, { enabled: false, title: 'Turn On for This Session', calls: [true] });
		});
	}

	test('keeps plugin MCPs flat, explains blocked and pending state, and rejects stale toggles', async () => {
		const changed = store.add(new Emitter<void>());
		const calls: boolean[] = [];
		const servers = [upcastPartial<IAgentHostMcpServer>({
			id: 'server', name: 'Server', sourcePluginName: 'Security', pluginId: 'plugin', enabled: true,
			status: McpServerStatus.AuthRequired, setEnabled: enabled => calls.push(enabled),
		})];
		const { source, session, errors } = createDataSource({ servers, changed: changed.event });
		const snapshots: { enabled: boolean; reason: string | undefined; attention: string | undefined }[] = [];
		store.add(autorun(reader => {
			const row = getCustomizationsPanelRows(source.input.read(reader))[0];
			snapshots.push({ enabled: row.enabled, reason: row.readOnlyReason, attention: row.attention });
		}));
		const initial = getCustomizationsPanelRows(source.input.get())[0];
		servers[0] = { ...servers[0], enabled: false, disabledReason: { source: 'plugin', plugin: { id: 'plugin', name: 'Security', uri: 'file:///security' } } };
		changed.fire();
		await source.setEnabled(initial, true);
		servers[0] = { ...servers[0], disabledReason: undefined, waitingForSessionStart: true };
		changed.fire();
		await source.setEnabled(initial, true);
		servers[0] = { ...servers[0], enabled: true, waitingForSessionStart: false };
		changed.fire();
		session.set(URI.parse('agent-host-copilotcli:/other'), undefined);
		await source.setEnabled(initial, false);
		assert.deepStrictEqual({ snapshots, calls, errors }, {
			snapshots: [
				{ enabled: true, reason: undefined, attention: 'signIn' },
				{ enabled: false, reason: 'Disabled because the Security plugin is off', attention: undefined },
				{ enabled: false, reason: 'Available when the session starts', attention: undefined },
				{ enabled: true, reason: undefined, attention: 'signIn' },
				{ enabled: true, reason: undefined, attention: 'signIn' },
			],
			calls: [],
			errors: ['Disabled because the Security plugin is off', 'Available when the session starts', 'This MCP server is no longer available in the selected session.'],
		});
	});

	test('Local servers are read-only rather than falling back to profile-wide writes', async () => {
		const { source, errors } = createDataSource({
			sessionType: 'local',
			localServers: [upcastPartial<IMcpServer>({
				definition: { id: 'local', label: 'Local' },
				collection: { id: 'collection', label: 'Collection', order: 0 },
				readDefinitions: () => observableValue('definitions', { server: undefined, collection: undefined }),
				enablement: observableValue('enabled', ContributionEnablementState.EnabledProfile),
				connectionState: observableValue('connection', { state: McpConnectionState.Kind.Stopped }),
				serverMetadata: observableValue('metadata', undefined),
			})],
		});
		const row = getCustomizationsPanelRows(source.input.get())[0];
		await source.setEnabled(row, false);
		assert.deepStrictEqual({ description: row.description, toggleable: row.toggleable, readOnlyReason: source.input.get().readOnlyReason, errors }, {
			description: 'Built-in',
			toggleable: false,
			readOnlyReason: 'This agent can\'t turn servers on or off per session',
			errors: ['This agent can\'t turn servers on or off per session'],
		});
	});

	test('updates connector artwork by catalog identity even for a server waiting for sign-in', () => {
		const changed = store.add(new Emitter<void>());
		const icon = URI.parse('https://example.org/work.png');
		const servers = [
			upcastPartial<IAgentHostMcpServer>({ id: 'opaque-id', name: 'runtime-name', connectorName: 'workiqmcp', displayName: 'Work IQ', enabled: true, status: McpServerStatus.AuthRequired }),
			upcastPartial<IAgentHostMcpServer>({ id: 'user-id', name: 'workiqmcp', enabled: true, status: McpServerStatus.Ready }),
		];
		const catalog: ICopilotConnector[] = [];
		let loads = 0;
		const { source } = createDataSource({
			servers,
			connectors: {
				connectors: catalog,
				onDidChange: changed.event,
				getConnectors: async () => { loads++; return catalog; },
			},
		});
		const snapshots: (string | undefined)[][] = [];
		store.add(autorun(reader => snapshots.push(source.input.read(reader).mcpServers.map(server => server.icon?.toString()))));
		catalog.push(upcastPartial<ICopilotConnector>({ name: 'workiqmcp', icon, connectionStatus: 'unknown' }));
		changed.fire();
		catalog.length = 0;
		changed.fire();
		assert.deepStrictEqual({ loads, snapshots }, { loads: 1, snapshots: [[undefined, undefined], [icon.toString(), undefined], [undefined, undefined]] });
	});

	test('names an installed server by its catalog name, and a connector by its connector name', () => {
		const servers = [
			upcastPartial<IAgentHostMcpServer>({ id: 'figma', name: 'com.figma.mcp/mcp', enabled: true, status: McpServerStatus.Ready, source: 'user' }),
			upcastPartial<IAgentHostMcpServer>({ id: 'work', name: 'workiqmcp', connectorName: 'workiqmcp', displayName: 'Work IQ', enabled: true, status: McpServerStatus.Ready }),
			upcastPartial<IAgentHostMcpServer>({ id: 'playwright', name: 'microsoft/playwright-mcp', enabled: true, status: McpServerStatus.Ready, source: 'user' }),
		];
		const resource = (identifier: string, displayName: string) => upcastPartial<ICustomizationMarketplaceResource>({ sourceId: 'catalog', identifier, displayName });
		const { source } = createDataSource({
			servers,
			connectors: { getConnectors: async () => [] },
			installations: [
				{ resource: resource('figma', 'Figma MCP Server'), state: { kind: 'installed', target: { kind: 'mcp', id: 'figma' } } },
				{ resource: resource('work', 'Work IQ catalog'), state: { kind: 'installed', target: { kind: 'mcp', id: 'work' } } },
				{ resource: resource('microsoft/playwright-mcp', 'microsoft/playwright-mcp'), state: { kind: 'installed', target: { kind: 'mcp', id: 'playwright' } }, uncatalogued: true },
			],
		});
		assert.deepStrictEqual(source.input.get().mcpServers.map(server => `${server.name} · ${server.source}`), ['Figma MCP Server · Marketplace', 'Work IQ (Connector) · Marketplace', 'microsoft/playwright-mcp · User']);
	});

	test('keeps a failed server failed while the runtime retries it', () => {
		const changed = store.add(new Emitter<void>());
		const servers = [upcastPartial<IAgentHostMcpServer>({ id: 'work', name: 'work', enabled: true, status: McpServerStatus.Error })];
		const { source } = createDataSource({ servers, changed: changed.event });
		const states: string[] = [];
		store.add(autorun(reader => states.push(...source.input.read(reader).mcpServers.map(server => server.state))));
		for (const status of [McpServerStatus.Starting, McpServerStatus.Error, McpServerStatus.Starting, McpServerStatus.Ready, McpServerStatus.Starting]) {
			servers[0] = { ...servers[0], status };
			changed.fire();
		}
		assert.deepStrictEqual(states, ['failed', 'failed', 'failed', 'failed', 'running', 'running']);
	});
});
