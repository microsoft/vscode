/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { type IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { withCustomizationEnablement, type CustomizationDisabledReason } from '../../../../platform/agentHost/common/customizationEnablement.js';
import { isNativeAgentHost } from '../../../../platform/agentHost/common/meta/agentHostSessionUrisMeta.js';
import { type McpServerSource } from '../../../../platform/agentHost/common/meta/mcpCustomizationMeta.js';
import { ActionType } from '../../../../platform/agentHost/common/state/sessionActions.js';
import { StateComponents } from '../../../../platform/agentHost/common/state/sessionState.js';
import { CustomizationEnablementKind, McpServerStatus, type CustomizationEnablement, type McpServerCustomization, type McpServerState, type TextRange } from '../../../../platform/agentHost/common/state/protocol/state.js';
import type { IMcpServerConfiguration } from '../../../../platform/mcp/common/mcpPlatformTypes.js';

/** A tool reported by an agent-host MCP server's `tools/list`. */
export type AgentHostMcpTool = {
	readonly name: string;
	readonly title?: string;
	readonly description?: string;
	readonly annotations?: { readonly title?: string };
};

/**
 * A rich view of a single MCP server exposed by an agent host session.
 * Encapsulates the dispatch plumbing so consumers can present and toggle
 * servers without depending on the low-level protocol action surface.
 */
export interface IAgentHostMcpServer {
	readonly id: string;
	readonly name: string;
	/** Optional Connector catalog name for presentation only. */
	readonly displayName?: string;
	/**
	 * Canonical Copilot Connector that owns this server. Connector-owned servers authenticate with the
	 * session's GitHub credential, so they are authorized through Copilot Connectors, not an MCP token.
	 */
	readonly connectorName?: string;
	readonly source?: McpServerSource;
	/**
	 * Plugin the host reports as the source of this server's configuration. Unlike
	 * {@link isPluginProvided}, the plugin may be one the client never published,
	 * such as a plugin bundled with the agent.
	 */
	readonly sourcePluginName?: string;
	/**
	 * Definition held by the agent host's own MCP server configuration, for a server configured there
	 * (for example with MCP: Add Server > Add to Current Agent Session) rather than in a file.
	 */
	readonly hostConfiguration?: IMcpServerConfiguration;
	/**
	 * VS Code setting the host declares as controlling whether it includes this server. Present only when
	 * the providing host says so; never inferred from the server's name.
	 */
	readonly controllingSettingId?: string;
	readonly enabled: boolean;
	readonly enablement?: readonly CustomizationEnablement[];
	readonly isPluginProvided?: boolean;
	/** Raw id of the plugin customization that declares this server, when it is published as a plugin child. */
	readonly pluginId?: string;
	readonly isClientBundled?: boolean;
	readonly owningPluginClientId?: string;
	readonly disabledReason?: CustomizationDisabledReason;
	/** The containing plugin's effective activation is unresolved until the session starts. */
	readonly waitingForSessionStart?: boolean;
	readonly status: McpServerStatus;
	/**
	 * True while the server is `AuthRequired` but VS Code is silently authenticating it (or has done so
	 * and is waiting for the host to pick up the token). Clients show progress instead of a sign-in prompt.
	 */
	readonly authenticating?: boolean;
	readonly state: McpServerState;
	readonly sourceUri?: URI;
	readonly sourceRange?: TextRange;
	readonly logOutputChannelId?: string;
	/**
	 * Skills this server serves in the session while it is effectively enabled. `id` is the server
	 * customization's raw id, which identifies the server's skill bundle in the Skills list.
	 */
	readonly skillBundle?: { readonly id: string; readonly count: number };
	/** Starts or restarts the server. Providers that cannot control lifecycle may no-op. */
	start(): Promise<void>;
	/** Stops the server. Providers that cannot control lifecycle may no-op. */
	stop(): Promise<void>;
	/** Continues a blocking startup in the background when the host supports it. */
	background?(): Promise<void>;
	/**
	 * Lists the server's tools with MCP `tools/list` over its AHP `mcp://` channel, following
	 * `nextCursor` pagination. Present only while the server advertises a channel and the host
	 * connection can route MCP requests.
	 */
	listTools?(): Promise<readonly AgentHostMcpTool[]>;
	/** Sets session enablement and resolves after the host confirms the change. */
	setEnabled(enabled: boolean): Promise<void>;
}

/** Changes session intent using a host-space customization snapshot only for standard AHP peers. */
export async function setSessionMcpServerEnabled(connection: IAgentConnection | undefined, session: URI | undefined, server: McpServerCustomization, enabled: boolean): Promise<void> {
	if (!connection || !session) {
		throw new Error(localize('mcpEnablementUnavailable', "Connect to this session's host to change MCP server enablement."));
	}
	if (connection.setSessionMcpServerEnabled) {
		return connection.setSessionMcpServerEnabled(session, server.id, enabled);
	}
	const initialize = connection.initializeResult.get();
	const root = connection.rootState.value;
	if (!initialize || isNativeAgentHost(initialize, root instanceof Error ? undefined : root)) {
		throw new Error(localize('mcpScopedEnablementUnavailable', "This Agent Host connection does not support session-only MCP server changes."));
	}
	// Standard AHP peers publish fully resolved decisions and accept a complete replacement.
	const subscription = connection.getSubscription(StateComponents.Session, session, 'mcpServerEnablement');
	try {
		const result = await connection.dispatchConfirmed(session.toString(), subscription.object, {
			type: ActionType.SessionCustomizationToggled,
			id: server.id,
			enablement: withCustomizationEnablement(server.enablement, CustomizationEnablementKind.Session, { kind: CustomizationEnablementKind.Session, enabled }),
		}, CancellationToken.None);
		if (result.rejectionReason) {
			throw new Error(result.rejectionReason);
		}
	} finally {
		subscription.dispose();
	}
}

