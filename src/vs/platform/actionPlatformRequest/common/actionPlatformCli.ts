/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const ACTION_PLATFORM_CLI_SERVICE = 'action-platform';
export const ACTION_PLATFORM_SCOPES = ['read', 'write', 'release', 'admin'] as const;
export const ACTION_PLATFORM_DEFAULT_SCOPE = 'read,write,release,admin';

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RESERVED_PROFILES = new Set(['plugins', 'workspaces', 'hooks']);

export type ActionPlatformCliSource = 'env' | 'file' | 'keyring';

export interface IActionPlatformCliCredentials {
	readonly source: ActionPlatformCliSource;
	readonly server: string;
	readonly scope: string;
	readonly token?: string;
	readonly entry: string;
}

export interface ICliEnvironment {
	readonly AP_HOME?: string;
	readonly XDG_CONFIG_HOME?: string;
	readonly AP_PROFILE?: string;
	readonly AP_SERVER?: string;
	readonly AP_TOKEN?: string;
	readonly AP_SCOPE?: string;
}

export function parseTokenScope(value: string): string[] {
	const wanted = new Set(value.replace(/,/g, ' ').split(/\s+/).filter(Boolean));
	const unknown = [...wanted].filter(part => !(ACTION_PLATFORM_SCOPES as readonly string[]).includes(part)).sort();

	if (unknown.length) {
		throw new Error(`Unknown scope: ${unknown.join(', ')} (choose from ${ACTION_PLATFORM_SCOPES.join(', ')})`);
	}

	wanted.add('read');

	return ACTION_PLATFORM_SCOPES.filter(scope => wanted.has(scope));
}

export function cliProfile(env: ICliEnvironment): string | undefined {
	const name = (env.AP_PROFILE ?? '').trim();

	if (!name) {
		return '';
	}

	return PROFILE_NAME.test(name) && !RESERVED_PROFILES.has(name) ? name : undefined;
}

export function cliHome(env: ICliEnvironment, userHome: string, separator = '/'): string | undefined {
	const profile = cliProfile(env);

	if (profile === undefined) {
		return undefined;
	}

	const base = env.AP_HOME || env.XDG_CONFIG_HOME;
	const root = base ? joinPath(separator, base, 'action-platform') : joinPath(separator, userHome, '.action-platform');

	return profile ? joinPath(separator, root, profile) : root;
}

export function parseCliCredentialsFile(text: string, entry: string): IActionPlatformCliCredentials | undefined {
	let data: unknown;

	try {
		data = JSON.parse(text || '{}');
	} catch {
		return undefined;
	}

	if (typeof data !== 'object' || data === null) {
		return undefined;
	}

	const record = data as Record<string, unknown>;
	const server = typeof record.server === 'string' ? record.server.trim() : '';
	const scope = typeof record.scope === 'string' ? record.scope : '';
	const token = typeof record.token === 'string' && record.token.trim() ? record.token.trim() : undefined;

	if (!server) {
		return undefined;
	}

	return token ? { source: 'file', server, scope, token, entry } : { source: 'keyring', server, scope, entry };
}

export function cliCredentialsFromEnv(env: ICliEnvironment, entry: string): IActionPlatformCliCredentials | undefined {
	if (env.AP_PROFILE?.trim() || !env.AP_SERVER || !env.AP_TOKEN) {
		return undefined;
	}

	return { source: 'env', server: env.AP_SERVER, scope: env.AP_SCOPE ?? '', token: env.AP_TOKEN, entry };
}

export function looksLikeApiToken(token: string): boolean {
	return token.trim().split('.').length === 3;
}

function joinPath(separator: string, ...parts: string[]): string {
	return parts.map((part, index) => index === 0 ? part.replace(/[\\/]+$/, '') : part).join(separator);
}
