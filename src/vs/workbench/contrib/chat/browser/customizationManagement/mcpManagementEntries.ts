/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { derived, IObservable } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import type { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ExtensionIdentifier } from '../../../../../platform/extensions/common/extensions.js';
import { LocalMcpServerScope } from '../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { MCP_PLUGIN_COLLECTION_ID_PREFIX } from '../../../mcp/common/discovery/pluginMcpDiscovery.js';
import type { IMcpServer, IMcpService, IWorkbenchMcpServer, McpCollectionDefinition } from '../../../mcp/common/mcpTypes.js';
import { getMcpServerDisplayLabel } from '../agentSessions/agentHost/agentHostCustomizationService.js';
import type { IConnectedCopilotConnectorMcpServer } from '../aiCustomization/copilotConnectorsService.js';
import { ActiveSessionMcpServerMatcher, getRuntimeServerMatchKeys, getUniqueMcpMatchKeys, type AgentHostMcpServer } from '../aiCustomization/mcpServerCount.js';
import { customizationSearchMatchesAny } from '../../common/aiCustomizationSearch.js';
import type { ICustomizationManagementBinding, ICustomizationManagementMcpServer } from '../../common/customizationManagement/customizationManagementProvider.js';
import type { ICustomizationMarketplaceInstallationSnapshot, IRecordedCustomizationMarketplaceResource } from '../../common/customizationMarketplaceInstallService.js';
import type { ContributionEnablementState } from '../../common/enablement.js';

export interface IMcpServerItemEntry {
	readonly type: 'server-item';
	readonly server: IWorkbenchMcpServer;
	readonly activeSessionServer?: AgentHostMcpServer;
	readonly localServer?: IMcpServer;
	readonly localEnablement?: IObservable<ContributionEnablementState>;
	readonly marketplace?: boolean;
	readonly marketplaceRecord?: IRecordedCustomizationMarketplaceResource;
}

export interface IMcpSessionServerItemEntry {
	readonly type: 'session-server-item';
	readonly server: AgentHostMcpServer;
	/** The catalog name of the server's installation, when it differs from the configuration key. */
	readonly label?: string;
}

export interface IMcpBuiltinItemEntry {
	readonly type: 'builtin-item';
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly collectionId?: string;
	readonly extensionId?: ExtensionIdentifier;
	readonly activeSessionServer?: AgentHostMcpServer;
	readonly localServer?: IMcpServer;
}

export interface IMcpConnectorItemEntry {
	readonly type: 'connector-item';
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly activeSessionServer?: AgentHostMcpServer;
	readonly localServer?: IMcpServer;
	readonly connector: IConnectedCopilotConnectorMcpServer;
}

export interface IMcpProviderItemEntry {
	readonly type: 'provider-item';
	readonly id: string;
	readonly name: string;
	readonly label: string;
	readonly description: string;
	readonly marketplaceRecord?: IRecordedCustomizationMarketplaceResource;
	readonly activeSessionServer?: undefined;
	readonly localServer?: undefined;
}

export type IMcpInstalledEntry = (IMcpServerItemEntry | IMcpSessionServerItemEntry | IMcpBuiltinItemEntry | IMcpConnectorItemEntry | IMcpProviderItemEntry) & {
	readonly management?: { readonly binding: ICustomizationManagementBinding; readonly server: ICustomizationManagementMcpServer };
};

const copilotExtensionIds = ['github.copilot', 'github.copilot-chat'];

export function isCopilotExtension(id: ExtensionIdentifier): boolean {
	return copilotExtensionIds.some(copilotId => ExtensionIdentifier.equals(id, copilotId));
}

export function isMcpServerCollectionVisible(collectionId: string, hiddenCollectionIds: readonly string[] | undefined): boolean {
	return !hiddenCollectionIds?.includes(collectionId);
}

export function getActiveSessionServer(entry: IMcpInstalledEntry): AgentHostMcpServer | undefined {
	return entry.type === 'session-server-item' ? entry.server : entry.activeSessionServer;
}

export function getMcpRowKey(entry: IMcpInstalledEntry): string {
	switch (entry.type) {
		case 'server-item': return `server:${entry.server.id}:${entry.marketplace ? 1 : 0}`;
		case 'session-server-item': return `session:${entry.server.id}`;
		case 'builtin-item': return `builtin:${entry.id}`;
		case 'connector-item': return `connector:${entry.id}`;
		case 'provider-item': return `provider:${entry.id}`;
	}
}

export function getMcpEntryLabel(entry: IMcpInstalledEntry): string {
	return entry.type === 'server-item' ? entry.server.label
		: entry.type === 'session-server-item' ? entry.label ?? getMcpServerDisplayLabel(entry.server)
			: entry.label;
}

export function getMcpEntrySourceUri(entry: IMcpInstalledEntry): URI | undefined {
	switch (entry.type) {
		case 'server-item':
			return entry.server.local?.mcpResource;
		case 'session-server-item':
			return entry.server.sourceUri;
		case 'connector-item':
			return entry.activeSessionServer?.sourceUri;
		case 'builtin-item':
			// A client-bundled server's host-reported file is in the internal bundle, not its own configuration.
			return (entry.activeSessionServer?.isClientBundled ? undefined : entry.activeSessionServer?.sourceUri)
				?? entry.localServer?.readDefinitions().get().server?.presentation?.origin?.uri
				?? entry.localServer?.collection?.presentation?.origin;
		case 'provider-item':
			return entry.management?.server.origin.uri;
	}
}

export function getWorkbenchServerMatchKeys(server: IWorkbenchMcpServer): string[] {
	return getUniqueMcpMatchKeys([server.id, server.name, server.label]);
}

export function getProviderMcpInstallation(entry: IMcpInstalledEntry, inventory: ICustomizationMarketplaceInstallationSnapshot): IRecordedCustomizationMarketplaceResource | undefined {
	if (!inventory.installations.length || entry.type === 'connector-item' || (entry.type === 'builtin-item' && (entry.extensionId || entry.collectionId?.startsWith(MCP_PLUGIN_COLLECTION_ID_PREFIX)))) {
		return undefined;
	}
	const host = getActiveSessionServer(entry);
	const localSource = !host || entry.type === 'session-server-item' || entry.type === 'provider-item'
		? undefined
		: getMcpEntrySourceUri({ ...entry, activeSessionServer: undefined });
	const hostMatchesRow = host && !host.isClientBundled && !host.isPluginProvided && !host.connectorName && !host.hostConfiguration
		&& (!host.source || host.source === 'user')
		&& (entry.type === 'session-server-item' || (localSource && isEqual(localSource, host.sourceUri)));
	const matches = inventory.installations.filter(installation => {
		const target = installation.state.target;
		return installation.installationId && installation.state.kind === 'installed' && target.kind === 'mcp' && (
			entry.type === 'provider-item' ? installation.installationId === entry.id :
				hostMatchesRow && target.id === host.id && (target.name === undefined || target.name === host.name)
		);
	});
	return matches.length === 1 ? matches[0] : undefined;
}

export function createBuiltinEntry(server: IMcpServer, activeSessionServer?: AgentHostMcpServer, extensionId?: ExtensionIdentifier): IMcpBuiltinItemEntry {
	return {
		type: 'builtin-item',
		id: `builtin-${server.definition.id}`,
		label: server.definition.label,
		description: '',
		collectionId: server.collection.id,
		extensionId,
		activeSessionServer,
		localServer: server,
	};
}

export function createBuiltinActiveSessionMcpEntries(servers: readonly AgentHostMcpServer[], installations?: ICustomizationMarketplaceInstallationSnapshot, query = ''): readonly IMcpSessionServerItemEntry[] {
	return servers.map((server): IMcpSessionServerItemEntry => {
		const label = server.displayName === undefined ? installations?.findByTarget({ kind: 'mcp', id: server.id })?.resource.displayName : undefined;
		return label && label !== server.name ? { type: 'session-server-item', server, label } : { type: 'session-server-item', server };
	}).filter(entry => customizationSearchMatchesAny(query, [entry.server.name, entry.server.displayName, entry.label]));
}

export function createProviderMcpEntries(installations: readonly IRecordedCustomizationMarketplaceResource[], existingMatchKeys: readonly string[], query: string): readonly IMcpProviderItemEntry[] {
	const ids = new Set<string>();
	const targets = new Set<string>();
	const occupied = new Set(existingMatchKeys.map(key => key.toLowerCase()));
	const result: IMcpProviderItemEntry[] = [];
	for (const installation of installations) {
		const target = installation.state.target;
		if (!installation.installationId || installation.state.kind !== 'installed' || target.kind !== 'mcp') {
			continue;
		}
		const matchKeys = getUniqueMcpMatchKeys([target.id, target.name]);
		const targetKey = target.id ?? target.name;
		if (!targetKey || ids.has(installation.installationId) || targets.has(targetKey) || matchKeys.some(key => occupied.has(key.toLowerCase()))) {
			continue;
		}
		const resource = installation.resource;
		const name = target.name ?? target.id!;
		if (!customizationSearchMatchesAny(query, [name, resource.displayName, resource.description])) {
			continue;
		}
		ids.add(installation.installationId);
		targets.add(targetKey);
		result.push({ type: 'provider-item', id: installation.installationId, name, label: resource.displayName, description: resource.description, marketplaceRecord: installation });
	}
	return result;
}

export function matchesMcpManagementEntry(entry: IMcpInstalledEntry, query: string): boolean {
	switch (entry.type) {
		case 'server-item': return customizationSearchMatchesAny(query, [entry.server.label, entry.server.description]);
		case 'session-server-item': return customizationSearchMatchesAny(query, [entry.server.name, entry.server.displayName, entry.label]);
		case 'connector-item': return customizationSearchMatchesAny(query, [entry.label, entry.connector.connector.description, entry.connector.serverName]);
		case 'provider-item': return customizationSearchMatchesAny(query, [entry.label, entry.name, entry.description]);
		case 'builtin-item': return customizationSearchMatchesAny(query, [entry.label]);
	}
}

function canMergeHostServer(server: AgentHostMcpServer, localSource: URI | undefined): boolean {
	return server.isClientBundled === true || (localSource !== undefined && isEqual(server.sourceUri, localSource));
}

export function collectMcpManagementEntries(
	localServers: readonly IWorkbenchMcpServer[],
	runtimeServers: readonly IMcpServer[],
	hostServers: readonly AgentHostMcpServer[],
	collections: readonly McpCollectionDefinition[],
	connectors: readonly IConnectedCopilotConnectorMcpServer[],
	installations: ICustomizationMarketplaceInstallationSnapshot,
	enablementModel: IMcpService['enablementModel'],
	hiddenCollectionIds: readonly string[] | undefined,
): readonly IMcpInstalledEntry[] {
	const matcher = new ActiveSessionMcpServerMatcher(hostServers);
	const runtimeById = new Map(runtimeServers.map(server => [server.definition.id, server]));
	const localIds = new Set(localServers.map(server => server.id));
	const builtinServers = runtimeServers.filter(server => !localIds.has(server.definition.id) && isMcpServerCollectionVisible(server.collection.id, hiddenCollectionIds));
	const byScope = (workspace: boolean) => localServers.filter(server => (server.local?.scope === LocalMcpServerScope.Workspace) === workspace);
	const entries: IMcpInstalledEntry[] = [...byScope(true), ...byScope(false)].map((server): IMcpServerItemEntry => {
		const localServer = runtimeById.get(server.id);
		const canMatchSessionByName = localServer !== undefined || !localServers.some(other => other.id !== server.id && other.name === server.name);
		return {
			type: 'server-item',
			server,
			marketplaceRecord: installations.findByTarget({ kind: 'mcp', id: server.id }),
			activeSessionServer: matcher.take(canMatchSessionByName ? getWorkbenchServerMatchKeys(server) : [server.id],
				host => canMergeHostServer(host, server.local?.mcpResource)),
			localServer,
			localEnablement: derived(entry => enablementModel.readEnabled(server.id, entry)),
		};
	});
	const collectionSources = new Map(collections.map(collection => [collection.id, collection.source]));
	const pluginEntries: IMcpBuiltinItemEntry[] = [];
	const extensionEntries: IMcpBuiltinItemEntry[] = [];
	const builtinEntries: IMcpBuiltinItemEntry[] = [];
	for (const server of builtinServers) {
		const source = collectionSources.get(server.collection.id);
		const localEntry = createBuiltinEntry(server, undefined, source instanceof ExtensionIdentifier ? source : undefined);
		const localSource = getMcpEntrySourceUri(localEntry);
		const entry = { ...localEntry, activeSessionServer: matcher.take(getRuntimeServerMatchKeys(server), host => canMergeHostServer(host, localSource)) };
		if (server.collection.id.startsWith(MCP_PLUGIN_COLLECTION_ID_PREFIX)) {
			pluginEntries.push({ ...entry, extensionId: undefined });
		} else if (entry.extensionId && !isCopilotExtension(entry.extensionId)) {
			extensionEntries.push(entry);
		} else {
			builtinEntries.push(entry);
		}
	}
	entries.push(...pluginEntries, ...extensionEntries, ...builtinEntries);
	const regularMatchKeys = new Set([...localServers.flatMap(getWorkbenchServerMatchKeys), ...builtinServers.flatMap(getRuntimeServerMatchKeys)].map(key => key.toLowerCase()));
	for (const connector of connectors) {
		if (!regularMatchKeys.has(connector.serverName.toLowerCase())) {
			entries.push({
				type: 'connector-item',
				id: `copilot-connector:${connector.id}`,
				label: connector.connector.displayName,
				description: localize('mcpServerFromConnector', "Connector"),
				activeSessionServer: matcher.takeConnector([connector.serverName], [connector.connector.name, connector.connector.displayName]),
				connector,
			});
		}
	}
	entries.push(...createBuiltinActiveSessionMcpEntries(matcher.unmatched(''), installations));
	const represented = new Set(entries.map(entry => getProviderMcpInstallation(entry, installations)?.installationId));
	entries.push(...createProviderMcpEntries(installations.installations.filter(installation => !represented.has(installation.installationId)), [], ''));
	return entries;
}
