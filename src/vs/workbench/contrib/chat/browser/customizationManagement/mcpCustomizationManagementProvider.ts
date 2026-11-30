/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cancelOnDispose, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { autorun, IObservable, observableFromEvent, observableSignalFromEvent, observableValue } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import type { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { McpResourceFormat } from '../../../../../platform/mcp/common/mcpWorkspaceConfiguration.js';
import { LocalMcpServerScope } from '../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { MCP_PLUGIN_COLLECTION_ID_PREFIX } from '../../../mcp/common/discovery/pluginMcpDiscovery.js';
import { IMcpRegistry } from '../../../mcp/common/mcpRegistryTypes.js';
import { IMcpService, IMcpWorkbenchService, IWorkbenchMcpServer, McpServerInstallState } from '../../../mcp/common/mcpTypes.js';
import type { CustomizationManagementMcpInventory, CustomizationManagementUninstallResult, ICustomizationManagementBinding, ICustomizationManagementMcpServer, ICustomizationManagementProvider } from '../../common/customizationManagement/customizationManagementProvider.js';
import { createCustomizationMarketplaceInstallationSnapshot, ICustomizationMarketplaceInstallService } from '../../common/customizationMarketplaceInstallService.js';
import { IAgentHostCustomizationService } from '../agentSessions/agentHost/agentHostCustomizationService.js';
import { ICopilotConnectorsService, type IConnectedCopilotConnectorMcpServer } from '../aiCustomization/copilotConnectorsService.js';
import { collectMcpManagementEntries, getActiveSessionServer, getMcpEntryLabel, getMcpEntrySourceUri, getMcpRowKey, getProviderMcpInstallation, type IMcpInstalledEntry } from './mcpManagementEntries.js';

type McpRemovalTarget =
	| { readonly kind: 'sdk'; readonly installationId: string }
	| { readonly kind: 'workbench'; readonly server: IWorkbenchMcpServer; readonly local: NonNullable<IWorkbenchMcpServer['local']> };

/** Keeps the existing detail and lifecycle presentation available until those operations migrate. */
class McpManagementServer implements ICustomizationManagementMcpServer {
	readonly label: string;
	readonly name: string;
	readonly description: string | undefined;
	readonly origin: ICustomizationManagementMcpServer['origin'];

	constructor(
		readonly id: string,
		readonly entry: IMcpInstalledEntry,
		readonly uninstall: ICustomizationManagementMcpServer['uninstall'],
		readonly removalTarget: McpRemovalTarget | undefined,
	) {
		this.label = getMcpEntryLabel(entry);
		this.name = entry.type === 'server-item' || entry.type === 'session-server-item' ? entry.server.name
			: entry.type === 'provider-item' ? entry.name
				: entry.type === 'connector-item' ? entry.connector.serverName : this.label;
		this.description = entry.type === 'server-item' ? entry.server.description : entry.type === 'session-server-item' ? undefined : entry.description;
		this.origin = getOrigin(entry);
	}
}

function getOrigin(entry: IMcpInstalledEntry): ICustomizationManagementMcpServer['origin'] {
	const uri = getMcpEntrySourceUri(entry);
	const host = getActiveSessionServer(entry);
	if (entry.type === 'connector-item' || host?.connectorName) {
		return { kind: 'connector', uri };
	}
	if (entry.type === 'builtin-item' && entry.extensionId) {
		return { kind: 'extension', label: entry.extensionId.value, uri };
	}
	if ((entry.type === 'builtin-item' && entry.collectionId?.startsWith(MCP_PLUGIN_COLLECTION_ID_PREFIX)) || host?.isPluginProvided) {
		return { kind: 'plugin', label: host?.sourcePluginName, uri };
	}
	if (entry.type === 'server-item') {
		return { kind: entry.server.local?.scope === LocalMcpServerScope.Workspace ? 'workspace' : 'user', uri };
	}
	if (host?.hostConfiguration) {
		return { kind: 'host', uri };
	}
	return {
		kind: host?.source === 'managed' ? 'organization' : host?.source ?? (entry.type === 'provider-item' ? 'user' : 'builtin'),
		uri,
	};
}

export function toMcpManagementEntry(binding: ICustomizationManagementBinding, server: ICustomizationManagementMcpServer): IMcpInstalledEntry {
	const management = { binding, server };
	return server instanceof McpManagementServer ? { ...server.entry, management } : {
		type: 'provider-item',
		id: server.id,
		name: server.name,
		label: server.label,
		description: server.description ?? '',
		management,
	};
}

export class McpCustomizationManagementProvider implements ICustomizationManagementProvider {
	constructor(
		private readonly host: { readonly sdkUninstall: boolean; readonly hiddenCollectionIds?: readonly string[]; readonly available?: IObservable<boolean> } | undefined,
		@IMcpWorkbenchService private readonly workbench: IMcpWorkbenchService,
		@IMcpService private readonly mcp: IMcpService,
		@IMcpRegistry private readonly registry: IMcpRegistry,
		@IAgentHostCustomizationService private readonly agentHost: IAgentHostCustomizationService,
		@ICustomizationMarketplaceInstallService private readonly marketplace: ICustomizationMarketplaceInstallService,
		@ICopilotConnectorsService private readonly connectors: ICopilotConnectorsService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) { }

	bind(sessionResource: URI): ICustomizationManagementBinding {
		const store = new DisposableStore();
		const lifetime = cancelOnDispose(store);
		const inventory = observableValue<CustomizationManagementMcpInventory>(this, { kind: 'loading' });
		const localChanged = observableSignalFromEvent(this, Event.any(this.workbench.onChange, this.workbench.onReset));
		const hostChanged = observableSignalFromEvent(this, this.agentHost.onDidChangeCustomizations);
		const connectorsChanged = observableSignalFromEvent(this, this.connectors.onDidChange);
		const connectorsEnabled = observableFromEvent(this, Event.filter(this.configuration.onDidChangeConfiguration, e => e.affectsConfiguration(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled)),
			() => this.configuration.getValue<boolean>(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled) === true);
		let nextId = 0;
		let ids = new Map<string, string>();
		let servers = new Map<string, McpManagementServer>();
		const unsupported = localize('mcpManagement.uninstallUnavailable', "This MCP server cannot be uninstalled from this customization target.");

		store.add(autorun(reader => {
			localChanged.read(reader);
			if (this.host) {
				hostChanged.read(reader);
			}
			const available = this.host?.available?.read(reader) !== false;
			const snapshot = this.marketplace.installations.read(reader);
			const installations = this.host && isEqual(snapshot.providerSession, sessionResource)
				? snapshot
				: createCustomizationMarketplaceInstallationSnapshot(snapshot.installations.filter(installation => !installation.installationId));
			const runtime = this.mcp.servers.read(reader);
			const collections = this.registry.collections.read(reader);
			let connectors: readonly IConnectedCopilotConnectorMcpServer[] = [];
			if (connectorsEnabled.read(reader)) {
				connectorsChanged.read(reader);
				connectors = this.connectors.connectedMcpServers;
			}
			if (!available) {
				ids.clear();
				servers.clear();
				inventory.set({ kind: 'unavailable', reason: localize('mcpManagement.hostUnavailable', "The Agent Host is unavailable.") }, undefined);
				return;
			}
			const currentIds = new Map<string, string>();
			const currentServers = new Map<string, McpManagementServer>();
			const entries = collectMcpManagementEntries(this.workbench.local, runtime, this.host ? this.agentHost.getMcpServers(sessionResource) : [],
				collections, connectors, installations, this.mcp.enablementModel, this.host?.hiddenCollectionIds);
			for (const entry of entries) {
				const installation = this.host ? getProviderMcpInstallation(entry, installations) : undefined;
				const local = entry.type === 'server-item' ? entry.server.local : undefined;
				const workbenchServer = entry.type === 'server-item' && local && entry.server.installState === McpServerInstallState.Installed
					&& (!this.host || local.format === undefined || local.format === McpResourceFormat.Vscode) ? entry.server : undefined;
				let removalTarget: McpRemovalTarget | undefined;
				if (installation?.installationId) {
					if (this.host?.sdkUninstall) {
						removalTarget = { kind: 'sdk', installationId: installation.installationId };
					}
				} else if (workbenchServer && local) {
					removalTarget = { kind: 'workbench', server: workbenchServer, local };
				}
				const reason = installation?.state.kind === 'installed' ? installation.state.uninstallUnavailableMessage : undefined;
				const key = JSON.stringify([getMcpRowKey(entry), removalTarget?.kind, installation?.installationId, local?.mcpResource.toString(), local?.name]);
				const id = ids.get(key) ?? String(++nextId);
				currentIds.set(key, id);
				currentServers.set(id, new McpManagementServer(id, entry,
					reason || !removalTarget ? { kind: 'unavailable', reason: reason ?? unsupported } : { kind: 'available' }, removalTarget));
			}
			ids = currentIds;
			servers = currentServers;
			inventory.set({ kind: 'ready', servers: [...servers.values()] }, undefined);
		}));

		return {
			mcp: {
				inventory,
				uninstall: async (id, token): Promise<CustomizationManagementUninstallResult> => {
					const entry = lifetime.isCancellationRequested ? undefined : servers.get(id);
					if (!entry) {
						return { kind: 'stale' };
					}
					if (entry.uninstall.kind === 'unavailable') {
						return { kind: 'unsupported', reason: entry.uninstall.reason };
					}
					if (token.isCancellationRequested) {
						throw new CancellationError();
					}
					const target = entry.removalTarget;
					if (target?.kind === 'workbench') {
						if (target.server.local !== target.local || !this.workbench.local.includes(target.server)) {
							return { kind: 'stale' };
						}
						await this.marketplace.uninstallWorkbenchMcpServer(target.server);
					} else if (target?.kind === 'sdk') {
						const operation = new DisposableStore();
						try {
							const cancellation = operation.add(new CancellationTokenSource(token));
							operation.add(lifetime.onCancellationRequested(() => cancellation.cancel()));
							operation.add(autorun(reader => {
								inventory.read(reader);
								if (servers.get(id)?.uninstall.kind !== 'available') {
									cancellation.cancel();
								}
							}));
							await this.marketplace.uninstallProviderInstallation(sessionResource, target.installationId, cancellation.token);
						} catch (error) {
							if (isCancellationError(error) && !token.isCancellationRequested) {
								const current = lifetime.isCancellationRequested ? undefined : servers.get(id);
								if (!current) {
									return { kind: 'stale' };
								}
								if (current.uninstall.kind === 'unavailable') {
									return { kind: 'unsupported', reason: current.uninstall.reason };
								}
							}
							throw error;
						} finally {
							operation.dispose();
						}
					} else {
						return { kind: 'unsupported', reason: unsupported };
					}
					return { kind: 'uninstalled' };
				},
			},
			dispose: () => store.dispose(),
		};
	}
}
