/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { URI } from '../../../../base/common/uri.js';
import { McpServerType } from '../../../mcp/common/mcpPlatformTypes.js';
import { AgentSession } from '../../common/agent.js';
import { AgentHostMcpServersConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import { withMcpServerSourceMeta } from '../../common/meta/mcpCustomizationMeta.js';
import { CustomizationType, McpServerStatus, type McpServerCustomization } from '../../common/state/protocol/state.js';
import type { IAgentConfigurationService } from '../agentConfigurationService.js';
import { type IAgentHostCustomizationEnablementService, type WorkingDirectoryState, targetForUnownedMcpServer } from '../agentHostCustomizationEnablementService.js';
import { buildMcpTopLevelCustomizationId } from '../shared/mcpCustomizationController.js';
import type { AcpMcpServer, IAcpAgentCapabilities } from './acpProtocol.js';

/** Projects the same host configuration and per-session enablement into ACP launch arguments and the UI. */
export class AcpMcpConfiguration {
	constructor(
		private readonly _configuration: IAgentConfigurationService,
		private readonly _enablement: IAgentHostCustomizationEnablementService,
	) { }

	private get _servers() {
		return this._configuration.getRootValue(platformRootSchema, AgentHostMcpServersConfigKey) ?? {};
	}

	/** Undefined means the host has not resolved the launch folder yet; never launch with a guessed tool set. */
	async forNewSession(owner: URI, capabilities: IAcpAgentCapabilities | null | undefined, directory: Exclude<WorkingDirectoryState, { kind: 'pending' }>): Promise<AcpMcpServer[] | undefined> {
		const names = Object.keys(this._servers);
		if (!names.length) {
			return this._enablement.getWorkingDirectoryState(owner.toString(), directory).kind === 'pending' ? undefined : [];
		}
		const session = owner.toString();
		await this._enablement.initializeSession(session);
		if (names.some(name => this._enablement.resolve(session, targetForUnownedMcpServer(name), directory).kind === 'pending')) {
			return undefined;
		}
		return this.forPeer(owner, capabilities, directory);
	}

	forPeer(owner: URI, capabilities: IAcpAgentCapabilities | null | undefined, creationDirectory?: Exclude<WorkingDirectoryState, { kind: 'pending' }>): AcpMcpServer[] {
		const servers: AcpMcpServer[] = [];
		for (const [name, config] of Object.entries(this._servers)) {
			const decision = this._enablement.resolve(owner.toString(), targetForUnownedMcpServer(name), creationDirectory);
			if (decision.kind !== 'resolved' || !decision.enabled || !config) {
				continue;
			}
			if (config.type === McpServerType.LOCAL && typeof config.command === 'string' && !config.sandbox && !config.sandboxEnabled && !config.cwd && !config.envFile) {
				const env = Object.entries(config.env ?? {});
				if (env.every(([, value]) => value !== null)) {
					servers.push({ name, command: config.command, args: config.args ?? [], env: env.map(([key, value]) => ({ name: key, value: String(value) })) });
				}
			} else if (config.type === McpServerType.REMOTE && typeof config.url === 'string' && !config.oauth) {
				const type = config.transport ?? 'http';
				if (capabilities?.mcpCapabilities?.[type]) {
					servers.push({ name, type, url: config.url, headers: Object.entries(config.headers ?? {}).map(([key, value]) => ({ name: key, value })) });
				}
			}
		}
		return servers;
	}

	customizations(provider: string, owner: URI, forwarded: readonly AcpMcpServer[]): McpServerCustomization[] {
		return Object.keys(this._servers).map(name => {
			const target = targetForUnownedMcpServer(name);
			const decision = this._enablement.resolve(owner.toString(), target);
			return {
				type: CustomizationType.McpServer,
				id: target.id,
				uri: buildMcpTopLevelCustomizationId(provider, AgentSession.id(owner), name),
				name,
				enablement: decision.kind === 'resolved' ? [...decision.enablement] : undefined,
				// ACP accepts the declaration, but doesn't signal when a server becomes ready.
				state: { kind: forwarded.some(server => server.name === name) ? McpServerStatus.Starting : McpServerStatus.Stopped },
				_meta: withMcpServerSourceMeta(undefined, 'user'),
			};
		});
	}
}
