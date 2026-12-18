/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CreateSessionOptions } from '@microsoft/copilot-sdk';
import { isObject, isStringArray } from '../../../../base/common/types.js';

type UserInputRequest = Parameters<NonNullable<NonNullable<CreateSessionOptions['interaction']>['onUserInputRequest']>>[0];

export type CopilotMcpSkillConsentRequest =
	| { readonly action: 'load' | 'execute'; readonly servers: readonly string[] }
	| { readonly action: 'cross-origin-read'; readonly servers: readonly string[]; readonly targetServerName: string; readonly uri: string };

/** Parses the runtime's consent prompt; malformed consent must not fall back to ordinary user input. */
export function parseCopilotMcpSkillConsentRequest(request: UserInputRequest): CopilotMcpSkillConsentRequest | 'invalid' | undefined {
	const heading = /^Allow this MCP skill (?<action>[^\r\n]+?) operation\?/.exec(request.question);
	if (!heading) {
		return undefined;
	}
	const action = heading.groups?.action;
	if (action !== 'load' && action !== 'execute' && action !== 'cross-origin-read') {
		return 'invalid';
	}
	const body = /^\n\n(?<origins>[\s\S]+?)\n\nOperation:\n(?<operation>[\s\S]+)$/.exec(request.question.slice(heading[0].length))?.groups;
	if (!body || !request.choices?.includes('Allow once') || !request.choices.includes('Decline')) {
		return 'invalid';
	}
	const servers = new Set<string>();
	for (const origin of body.origins.split('\n\n')) {
		const server = /^Server: (?<name>[^\r\n]+) \([^\r\n]+\)\nSkill: [^\r\n]+\nManifest: [^\r\n]+$/.exec(origin)?.groups?.name;
		if (!server?.trim()) {
			return 'invalid';
		}
		servers.add(server);
	}
	if (action !== 'cross-origin-read') {
		return { action, servers: [...servers] };
	}
	let operation: unknown;
	try {
		operation = JSON.parse(body.operation);
	} catch (error) {
		if (error instanceof SyntaxError) {
			return 'invalid';
		}
		throw error;
	}
	if (!isObject(operation)) {
		return 'invalid';
	}
	const { action: operationAction, sourceServerNames, targetServerName, uri } = operation as Record<string, unknown>;
	if (operationAction !== action || !isStringArray(sourceServerNames)
		|| typeof targetServerName !== 'string' || !targetServerName.trim()
		|| typeof uri !== 'string' || /[\s\p{Cc}\p{Bidi_Control}]/u.test(uri) || !URL.canParse(uri)
		|| [...servers, targetServerName].some(name => /[\p{Cc}\p{Bidi_Control}]/u.test(name))) {
		return 'invalid';
	}
	const sources = new Set(sourceServerNames);
	if (sources.size !== servers.size || [...servers].some(server => !sources.has(server))) {
		return 'invalid';
	}
	return { action, servers: [...servers], targetServerName, uri };
}
