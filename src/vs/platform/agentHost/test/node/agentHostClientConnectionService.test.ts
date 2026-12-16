/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IAgentHostMcpAuthenticationRequest } from '../../common/agentHostExtensionProtocol.js';
import { AuthenticateTargetKind } from '../../common/state/sessionProtocol.js';
import { McpAuthRequiredReason } from '../../common/state/protocol/channels-session/state.js';
import { AgentHostClientConnectionKind } from '../../common/agentHostTelemetry.js';
import { AgentHostClientConnectionService, type IAgentHostConnectedClient } from '../../node/agentHostClientConnectionService.js';

suite('AgentHostClientConnectionService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reports locality from registered sources and drops it when a source is removed', () => {
		const service = store.add(new AgentHostClientConnectionService());
		const withoutSources = service.isLocalClient('local');
		for (const local of [false, true]) {
			const registration = store.add(service.registerSource({
				hasSeenClient: () => true,
				isClientConnected: () => true,
				isLocalClient: clientId => local && clientId === 'local',
				usesLegacyChatUris: () => false,
				getConnectedClientTransportCounts: () => new Map(),
				requestWorkspaceTrust: async () => false,
				requestMcpAuthentication: async () => false,
			}));
			if (local) {
				const withLocalSource = service.isLocalClient('local');
				const otherClient = service.isLocalClient('other');
				registration.dispose();
				assert.deepStrictEqual({ withoutSources, withLocalSource, otherClient, afterRemoval: service.isLocalClient('local') }, {
					withoutSources: false, withLocalSource: true, otherClient: false, afterRemoval: false,
				});
			}
		}
	});

	test('counts a remote device once when a client reports its machine on only some of its transports', () => {
		const service = store.add(new AgentHostClientConnectionService());
		const source = (clients: IAgentHostConnectedClient[]) => service.registerSource({
			hasSeenClient: () => true,
			isClientConnected: () => true,
			isLocalClient: () => false,
			usesLegacyChatUris: () => false,
			getConnectedClientTransportCounts: () => new Map(),
			getConnectedClients: () => clients,
			requestWorkspaceTrust: async () => false,
			requestMcpAuthentication: async () => false,
		});
		store.add(source([
			{ clientId: 'editor', connectionKind: AgentHostClientConnectionKind.DevTunnel, machineId: 'laptop' },
			{ clientId: 'agents', connectionKind: AgentHostClientConnectionKind.MissionControl, machineId: 'laptop' },
		]));
		store.add(source([
			{ clientId: 'editor', connectionKind: AgentHostClientConnectionKind.DevTunnel },
			{ clientId: 'remote-window', connectionKind: AgentHostClientConnectionKind.SSH },
			{ clientId: 'phone', connectionKind: AgentHostClientConnectionKind.MissionControl },
		]));
		assert.strictEqual(service.getRemoteDeviceCount(), 2);
	});

	test('requests MCP authentication from sources in order until successful', async () => {
		const service = store.add(new AgentHostClientConnectionService());
		const request: IAgentHostMcpAuthenticationRequest = {
			serverName: 'example',
			target: { kind: AuthenticateTargetKind.McpServer, session: 'ahp-session:/example', customizationId: 'example-mcp' },
			auth: { reason: McpAuthRequiredReason.Required, resource: { resource: 'https://mcp.example.com', authorization_servers: [] } },
		};
		const calls: { source: number; request: IAgentHostMcpAuthenticationRequest }[] = [];
		const withoutSources = await service.requestMcpAuthentication(request);
		for (const source of [0, 1, 2]) {
			store.add(service.registerSource({
				hasSeenClient: () => false,
				isClientConnected: () => false,
				isLocalClient: () => false,
				usesLegacyChatUris: () => false,
				getConnectedClientTransportCounts: () => new Map(),
				requestWorkspaceTrust: async () => false,
				requestMcpAuthentication: async request => {
					calls.push({ source, request });
					return source === 1;
				},
			}));
		}
		assert.deepStrictEqual({ withoutSources, authenticated: await service.requestMcpAuthentication(request), calls }, {
			withoutSources: false, authenticated: true, calls: [{ source: 0, request }, { source: 1, request }],
		});
	});
});
