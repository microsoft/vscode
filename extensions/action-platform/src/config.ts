/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as vscode from 'vscode';

export const CONFIG_SECTION = 'actionPlatform';

export type TokenScope = 'read' | 'write' | 'release' | 'admin';

const SCOPE_ORDER: readonly TokenScope[] = ['read', 'write', 'release', 'admin'];

export function normalizeServerUrl(value: string): string | undefined {
	const trimmed = value.trim().replace(/\/+$/, '');

	if (!trimmed) {
		return undefined;
	}

	try {
		const url = new URL(trimmed);

		return url.protocol === 'https:' || url.protocol === 'http:' ? trimmed : undefined;
	} catch {
		return undefined;
	}
}

export function getServerUrl(): string | undefined {
	return normalizeServerUrl(vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>('serverUrl', ''));
}

export async function setServerUrl(value: string): Promise<void> {
	await vscode.workspace.getConfiguration(CONFIG_SECTION).update('serverUrl', value, vscode.ConfigurationTarget.Global);
}

export function getOrganization(): string | undefined {
	const value = vscode.workspace.getConfiguration(CONFIG_SECTION).get<string>('organization', '').trim();

	return value || undefined;
}

export function getTokenScopes(): TokenScope[] {
	const level = vscode.workspace.getConfiguration(CONFIG_SECTION).get<TokenScope>('tokenScope', 'write');
	const index = Math.max(0, SCOPE_ORDER.indexOf(level));

	return SCOPE_ORDER.slice(0, index + 1);
}
