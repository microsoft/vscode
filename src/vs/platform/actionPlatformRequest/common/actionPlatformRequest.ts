/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const ACTION_PLATFORM_REQUEST_CHANNEL = 'actionPlatformRequest';

export const enum ActionPlatformRequestCommand {
	Request = 'request',
	DeviceName = 'deviceName',
	CliCredentials = 'cliCredentials',
	CliKeyringToken = 'cliKeyringToken',
	GitStatus = 'gitStatus',
	GitClone = 'gitClone',
	GitPull = 'gitPull',
	DetectTools = 'detectTools',
	TaskGit = 'taskGit',
	RunCommand = 'runCommand',
	AgentSpawn = 'agentSpawn',
	AgentWrite = 'agentWrite',
	AgentSignal = 'agentSignal',
	CliResolution = 'cliResolution',
	CliInstall = 'cliInstall',
}

export type ActionPlatformKeyringResult =
	| { readonly kind: 'token'; readonly token: string }
	| { readonly kind: 'notFound' }
	| { readonly kind: 'unsupported' };

export const CLI_RESOLUTION_EVENT = 'cliResolution';

export const ACTION_PLATFORM_REQUEST_TIMEOUT = 30_000;
export const ACTION_PLATFORM_RESPONSE_LIMIT = 1024 * 1024;

export interface IActionPlatformRequest {
	readonly method: string;
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body?: string;
	readonly timeoutMs?: number;
}

export interface IActionPlatformResponse {
	readonly status: number;
	readonly headers: Record<string, string>;
	readonly body: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isAllowedActionPlatformUrl(value: string): boolean {
	let url: URL;

	try {
		url = new URL(value);
	} catch {
		return false;
	}

	if (url.protocol === 'https:') {
		return true;
	}

	return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
}
