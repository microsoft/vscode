/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IReader } from '../../../../../base/common/observable.js';
import { getCustomizationScopeEnablement, type CustomizationDisabledReason } from '../../../../../platform/agentHost/common/customizationEnablement.js';
import { isContributionEnabled } from '../../common/enablement.js';
import { McpServerStatus } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { customizationSearchMatchesAny } from '../../common/aiCustomizationSearch.js';
import { IAgentHostCustomizationService } from '../agentSessions/agentHost/agentHostCustomizationService.js';
import { IMcpServer } from '../../../mcp/common/mcpTypes.js';

export type AgentHostMcpServer = ReturnType<IAgentHostCustomizationService['getMcpServers']>[number];

export function getUniqueMcpMatchKeys(values: readonly (string | undefined)[]): string[] {
	const keys = new Set<string>();
	for (const value of values) {
		if (value) {
			keys.add(value);
		}
	}
	return [...keys];
}

export class ActiveSessionMcpServerMatcher {
	private readonly byKey = new Map<string, AgentHostMcpServer[]>();
	private readonly matchedIds = new Set<string>();

	constructor(private readonly servers: readonly AgentHostMcpServer[]) {
		for (const server of servers) {
			const separator = server.id.indexOf('/');
			const rawId = separator >= 0 ? server.id.slice(separator + 1) : server.id;
			for (const key of getUniqueMcpMatchKeys([rawId, server.name])) {
				let bucket = this.byKey.get(key);
				if (!bucket) {
					bucket = [];
					this.byKey.set(key, bucket);
				}
				bucket.push(server);
			}
		}
	}

	take(keys: readonly (string | undefined)[], canMatch?: (server: AgentHostMcpServer) => boolean): AgentHostMcpServer | undefined {
		for (const key of getUniqueMcpMatchKeys(keys)) {
			const matches = this.byKey.get(key)?.filter(server => !this.matchedIds.has(server.id) && (!canMatch || canMatch(server)));
			if (matches?.length === 1) {
				this.matchedIds.add(matches[0].id);
				return matches[0];
			}
		}
		return undefined;
	}

	takeConnector(keys: readonly (string | undefined)[], displayNames: readonly (string | undefined)[]): AgentHostMcpServer | undefined {
		const exactMatch = this.take(keys);
		if (exactMatch) {
			return exactMatch;
		}
		const names = new Set(getUniqueMcpMatchKeys(displayNames));
		const matches = this.servers.filter(server => !this.matchedIds.has(server.id) && server.displayName !== undefined && names.has(server.displayName));
		if (matches.length === 1) {
			this.matchedIds.add(matches[0].id);
			return matches[0];
		}
		return undefined;
	}

	unmatched(query: string): AgentHostMcpServer[] {
		return this.servers.filter(server => !this.matchedIds.has(server.id) && customizationSearchMatchesAny(query, [server.name, server.displayName]));
	}
}

export function getRuntimeServerMatchKeys(server: IMcpServer): string[] {
	return getUniqueMcpMatchKeys([server.definition.id, server.definition.label]);
}

export function isMcpServerInUse(primaryEnabled: boolean, activeSessionServer: AgentHostMcpServer | undefined): boolean {
	return primaryEnabled
		&& activeSessionServer?.enabled !== false
		&& activeSessionServer?.disabledReason?.source !== 'plugin';
}

export function getEffectiveMcpServerCount(
	localServers: readonly IMcpServer[],
	activeSessionServers: readonly AgentHostMcpServer[],
	reader: IReader | undefined,
	hiddenCollectionIds: readonly string[] | undefined,
): number {
	return getEffectiveMcpServerCounts(localServers, activeSessionServers, reader, hiddenCollectionIds).total;
}

export function getEffectiveMcpServerCounts(
	localServers: readonly IMcpServer[],
	activeSessionServers: readonly AgentHostMcpServer[],
	reader: IReader | undefined,
	hiddenCollectionIds: readonly string[] | undefined,
): { total: number; authRequired: number; authRequiredServers: readonly AgentHostMcpServer[] } {
	if (activeSessionServers.length === 0) {
		return {
			total: localServers.filter(server =>
				!hiddenCollectionIds?.includes(server.collection.id)
				&& isContributionEnabled(server.enablement.read(reader))
			).length, authRequired: 0, authRequiredServers: []
		};
	}

	const activeSessionMatcher = new ActiveSessionMcpServerMatcher(activeSessionServers);
	let count = 0;
	const authRequiredServers: AgentHostMcpServer[] = [];
	for (const localServer of localServers) {
		if (hiddenCollectionIds?.includes(localServer.collection.id)) {
			continue;
		}
		const activeSessionServer = activeSessionMatcher.take(getRuntimeServerMatchKeys(localServer));
		const primaryEnabled = activeSessionServer && isHostOwnedPluginMcpServer(activeSessionServer)
			? getCustomizationScopeEnablement(activeSessionServer).global
			: isContributionEnabled(localServer.enablement.read(reader));
		if (isMcpServerInUse(primaryEnabled, activeSessionServer)) {
			count++;
			if (activeSessionServer?.status === McpServerStatus.AuthRequired && !activeSessionServer.authenticating) {
				authRequiredServers.push(activeSessionServer);
			}
		}
	}
	for (const activeSessionServer of activeSessionMatcher.unmatched('')) {
		if (isMcpServerInUse(getCustomizationScopeEnablement(activeSessionServer).global, activeSessionServer)) {
			count++;
			if (activeSessionServer.status === McpServerStatus.AuthRequired && !activeSessionServer.authenticating) {
				authRequiredServers.push(activeSessionServer);
			}
		}
	}
	return { total: count, authRequired: authRequiredServers.length, authRequiredServers };
}

function isHostOwnedPluginMcpServer(server: {
	readonly isPluginProvided?: boolean;
	readonly isClientBundled?: boolean;
	readonly disabledReason?: CustomizationDisabledReason;
}): boolean {
	return server.isPluginProvided === true && !server.isClientBundled;
}
