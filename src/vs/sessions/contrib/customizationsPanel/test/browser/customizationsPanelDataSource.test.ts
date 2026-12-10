/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { equals } from '../../../../../base/common/objects.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { readRuntimePluginEnablement, withRuntimePluginEnablement } from '../../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';
import { CustomizationType, McpServerStatus, type Customization } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ICustomizationMarketplaceResource } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IAgentHostCustomizationService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { IAgentHostToolSetEnablementService, IToolEnablementState } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../../../workbench/contrib/chat/browser/aiCustomization/copilotConnectorsService.js';
import { ICustomizationHarnessService, IHarnessDescriptor } from '../../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { createCustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService, IRecordedCustomizationMarketplaceResource } from '../../../../../workbench/contrib/chat/common/customizationMarketplaceInstallService.js';
import { IAICustomizationWorkspaceService } from '../../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { IAgentPlugin, IAgentPluginService } from '../../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import { ContributionEnablementState } from '../../../../../workbench/contrib/chat/common/enablement.js';
import { IToolData, IToolSet, ILanguageModelToolsService } from '../../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { IExtensionsWorkbenchService, IExtension, ExtensionState } from '../../../../../workbench/contrib/extensions/common/extensions.js';
import { IMcpRegistry } from '../../../../../workbench/contrib/mcp/common/mcpRegistryTypes.js';
import { IMcpService, IMcpWorkbenchService } from '../../../../../workbench/contrib/mcp/common/mcpTypes.js';
import { IAgentHostMcpServer } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { CustomizationsPanelDataSource } from '../../browser/customizationsPanelDataSource.js';
import { getCustomizationsPanelRows } from '../../common/customizationsPanelModel.js';

const EMPTY_TOOL_ENABLEMENT_STATE: IToolEnablementState = { toolSets: new Map(), tools: new Map() };

suite('CustomizationsPanelDataSource', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createDataSource(sessionType: string, toolSets: readonly IToolSet[] = [], extensions: readonly IExtension[] = [], hostServers: readonly IAgentHostMcpServer[] = [], connectors?: Partial<ICopilotConnectorsService>, onDidChangeCustomizations: Event<void> = Event.None, customizationService?: Partial<IAgentHostCustomizationService>, installations: readonly IRecordedCustomizationMarketplaceResource[] = []) {
		const services = store.add(new TestInstantiationService());
		const localPlugin = upcastPartial<IAgentPlugin>({
			uri: URI.parse('file:///local-plugin'),
			label: 'Local plugin',
			enablement: observableValue('pluginEnablement', ContributionEnablementState.EnabledProfile),
		});
		services.stub(ICustomizationHarnessService, {
			activeSessionResource: observableValue('activeSessionResource', URI.from({ scheme: sessionType, path: '/session' })),
			getActiveDescriptor: () => upcastPartial<IHarnessDescriptor>({ hiddenMcpServerCollectionIds: [] }),
		});
		services.stub(IAgentHostCustomizationService, {
			onDidChangeCustomizations,
			getCustomizations: () => [],
			getMcpServers: () => hostServers,
			getWorkingDirectories: () => [],
			getClientWorkingDirectoryUris: () => [],
			...customizationService,
		});
		services.stub(IAgentPluginService, { plugins: observableValue('plugins', [localPlugin]) });
		services.stub(IMcpService, { servers: observableValue('mcpServers', []) });
		services.stub(IMcpWorkbenchService, { onChange: Event.None, local: [] });
		services.stub(IMcpRegistry, { collections: observableValue('mcpCollections', []) });
		services.stub(ICustomizationMarketplaceInstallService, {
			installations: observableValue('installations', createCustomizationMarketplaceInstallationSnapshot(installations)),
		});
		services.stub(ILanguageModelToolsService, { toolSets: observableValue('toolSets', toolSets) });
		services.stub(IAgentHostToolSetEnablementService, { observe: () => observableValue('toolEnablement', EMPTY_TOOL_ENABLEMENT_STATE) });
		services.stub(IExtensionsWorkbenchService, { onChange: Event.None, local: [...extensions] });
		services.stub(IAICustomizationWorkspaceService, {});
		services.stub(IEditorService, {});
		services.stub(ILabelService, {});
		services.stub(INotificationService, {});
		services.stub(ICopilotConnectorsService, { onDidChange: Event.None, onDidChangeAccount: Event.None, connectors: [], ...connectors });
		services.stub(IConfigurationService, new TestConfigurationService({ [CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled]: true }));
		services.stub(ILogService, new NullLogService());

		return store.add(services.createInstance(CustomizationsPanelDataSource));
	}

	test('keeps an empty Agent Host inventory empty instead of falling back to local plugins', () => {
		const dataSource = createDataSource('agent-host-claude');
		assert.deepStrictEqual(dataSource.input.get(), {
			workspaceLabel: undefined,
			plugins: [],
			mcpServers: [],
			extensions: [],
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
		const source = createDataSource('agent-host-copilotcli', [], [], servers, {
			connectors: catalog,
			onDidChange: changed.event,
			getConnectors: async () => { loads++; return catalog; },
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
		const source = createDataSource('agent-host-copilotcli', [], [], servers, { getConnectors: async () => [] }, Event.None, undefined, [
			{ resource: resource('figma', 'Figma MCP Server'), state: { kind: 'installed', target: { kind: 'mcp', id: 'figma' } } },
			{ resource: resource('work', 'Work IQ catalog'), state: { kind: 'installed', target: { kind: 'mcp', id: 'work' } } },
			// A server configured by hand is recorded too, but it did not come from a catalog.
			{ resource: resource('microsoft/playwright-mcp', 'microsoft/playwright-mcp'), state: { kind: 'installed', target: { kind: 'mcp', id: 'playwright' } }, uncatalogued: true },
		]);
		assert.deepStrictEqual(source.input.get().mcpServers.map(server => `${server.name} · ${server.source}`), ['Figma MCP Server · Marketplace', 'Work IQ (Connector) · Marketplace', 'microsoft/playwright-mcp · User']);
	});

	test('keeps a failed server failed while the runtime retries it, so its row keeps showing it', () => {
		const changed = store.add(new Emitter<void>());
		const servers = [upcastPartial<IAgentHostMcpServer>({ id: 'work', name: 'work', enabled: true, status: McpServerStatus.Error })];
		const source = createDataSource('agent-host-copilotcli', [], [], servers, undefined, changed.event);
		const states: string[] = [];
		store.add(autorun(reader => states.push(...source.input.read(reader).mcpServers.map(server => server.state))));
		for (const status of [McpServerStatus.Starting, McpServerStatus.Error, McpServerStatus.Starting, McpServerStatus.Ready, McpServerStatus.Starting]) {
			servers[0] = { ...servers[0], status };
			changed.fire();
		}
		assert.deepStrictEqual(states, ['failed', 'failed', 'failed', 'failed', 'running', 'running']);
	});

	test('keeps a runtime plugin\'s sign-in server needing attention while other customizations change', async () => {
		const changed = store.add(new Emitter<void>());
		const meta = { provider: 'copilotcli', plugin: 'anarlog', globalEnabled: true, repositorySupported: false };
		let plugin = upcastPartial<Customization>({ id: 'anarlog', type: CustomizationType.Plugin, name: 'anarlog', uri: 'file:///anarlog', _meta: withRuntimePluginEnablement(undefined, meta) });
		const servers = [upcastPartial<IAgentHostMcpServer>({ id: 'anarlog-mcp', name: 'anarlog', enabled: true, status: McpServerStatus.AuthRequired, pluginId: 'anarlog' })];
		const resolutions: DeferredPromise<readonly Customization[]>[] = [];
		const source = createDataSource('agent-host-copilotcli', [], [], servers, undefined, changed.event, {
			getCustomizations: () => [plugin],
			canSetRuntimePluginEnablement: () => true,
			getClientPluginUri: () => undefined,
			resolveRuntimePluginEnablement: () => {
				const resolution = new DeferredPromise<readonly Customization[]>();
				resolutions.push(resolution);
				return resolution.p;
			},
		});
		const resolve = async (effectiveEnabled: boolean) => {
			resolutions.at(-1)!.complete([{ ...plugin, _meta: withRuntimePluginEnablement(undefined, { ...readRuntimePluginEnablement(plugin)!, effectiveEnabled }) }]);
			await timeout(0);
		};
		const states: { attention: boolean; pluginOn: boolean | 'mixed'; toggleable: boolean }[] = [];
		store.add(autorun(reader => {
			const row = getCustomizationsPanelRows(source.input.read(reader)).find(row => row.name === 'anarlog')!;
			const state = { attention: row.childAttention !== undefined, pluginOn: row.checked, toggleable: row.toggleable };
			if (!equals(states.at(-1), state)) {
				states.push(state);
			}
		}));

		await resolve(true);
		for (let i = 0; i < 2; i++) {
			changed.fire();
			await resolve(true);
		}
		plugin = { ...plugin, _meta: withRuntimePluginEnablement(undefined, { ...meta, globalEnabled: false }) };
		changed.fire();
		await resolve(false);
		assert.deepStrictEqual(states, [
			{ attention: false, pluginOn: false, toggleable: false },
			{ attention: true, pluginOn: true, toggleable: true },
			{ attention: false, pluginOn: false, toggleable: true },
		]);
	});

	test('shows extension tool sets only for Copilot CLI sessions and counts overlapping tools once', () => {
		const extensionId = new ExtensionIdentifier('publisher.extension');
		const toolSets = [
			upcastPartial<IToolSet>({
				id: 'extension:first',
				source: { type: 'extension', extensionId, label: 'Publisher' },
				getTools: () => [upcastPartial<IToolData>({ id: 'shared' })],
			}),
			upcastPartial<IToolSet>({
				id: 'extension:second',
				source: { type: 'extension', extensionId, label: 'Publisher' },
				getTools: () => [upcastPartial<IToolData>({ id: 'shared' }), upcastPartial<IToolData>({ id: 'unique' })],
			}),
		];
		const extension = upcastPartial<IExtension>({
			identifier: { id: extensionId.value },
			displayName: 'Extension',
			publisherDisplayName: 'Publisher',
			state: ExtensionState.Installed,
		});

		const claude = createDataSource('agent-host-claude', toolSets, [extension]);
		const copilotCli = createDataSource('agent-host-copilotcli', toolSets, [extension]);
		assert.deepStrictEqual({
			claude: claude.input.get().extensions,
			copilotCli: copilotCli.input.get().extensions.map(({ enabledTools, totalTools }) => ({ enabledTools, totalTools })),
		}, {
			claude: [],
			copilotCli: [{ enabledTools: 2, totalTools: 2 }],
		});
	});
});
