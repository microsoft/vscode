/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Wire contract between the `@vscode/agent-host` module, loaded inside a
 * Copilot SDK extension process, and the agent host that launched it.
 *
 * Newline-delimited JSON over a private local IPC handle. The first request on
 * a connection must be `hello`.
 */

/** Launch environment variable carrying {@link IAgentHostExtensionApiLaunchConfig} as JSON. Deleted when read. */
export const AGENT_HOST_EXTENSION_API_ENV = 'VSCODE_AGENT_HOST_API';

/** The module specifier extensions import. Subpaths are not resolved. */
export const AGENT_HOST_EXTENSION_API_SPECIFIER = '@vscode/agent-host';

export const AGENT_HOST_EXTENSION_API_VERSION = 1;

export interface IAgentHostExtensionApiLaunchConfig {
	readonly version: number;
	readonly handle: string;
	readonly credential: string;
}

export type AgentHostExtensionApiRequest =
	| { readonly id: number; readonly method: 'hello'; readonly params: { readonly version: number; readonly credential: string; readonly sessionId: string; readonly pid: number } }
	| { readonly id: number; readonly method: 'commands.list' }
	| { readonly id: number; readonly method: 'commands.execute'; readonly params: { readonly command: string; readonly args: readonly unknown[] } };

export interface IAgentHostExtensionApiHelloResult {
	readonly sessionUri: string;
}

export interface IAgentHostExtensionApiError {
	readonly name: string;
	readonly message: string;
}

export type AgentHostExtensionApiResponse =
	| { readonly id: number; readonly ok: true; readonly result: unknown }
	| { readonly id: number; readonly ok: false; readonly error: IAgentHostExtensionApiError };
