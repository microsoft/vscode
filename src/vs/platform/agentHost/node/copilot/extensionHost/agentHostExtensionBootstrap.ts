/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Launch wrapper for Copilot SDK extension processes started by VS Code's agent host.
 *
 * `argv[2]` is the SDK's own extension bootstrap. This wrapper makes exactly
 * `@vscode/agent-host` importable, loads that module so it takes its launch
 * credential out of the environment before any extension code runs, and then
 * hands over to the SDK bootstrap with the argv it would have had.
 *
 * This file is a standalone entry point: it must not import VS Code modules.
 */

import { registerHooks } from 'module';
import { pathToFileURL } from 'url';
import { AGENT_HOST_EXTENSION_API_SPECIFIER } from './agentHostExtensionApiProtocol.js';

const sdkBootstrapPath = process.argv[2];
if (!sdkBootstrapPath) {
	throw new Error('Missing Copilot SDK extension bootstrap path');
}
const apiUrl = new URL('./agentHostExtensionApi.js', import.meta.url).href;

registerHooks({
	resolve: (specifier, context, nextResolve) => {
		if (specifier === AGENT_HOST_EXTENSION_API_SPECIFIER) {
			return { url: apiUrl, format: 'module', shortCircuit: true };
		}
		if (specifier.startsWith(`${AGENT_HOST_EXTENSION_API_SPECIFIER}/`)) {
			const error = new Error(`Cannot find module '${specifier}'`) as NodeJS.ErrnoException;
			error.code = 'ERR_MODULE_NOT_FOUND';
			throw error;
		}
		return nextResolve(specifier, context);
	},
});

await import(apiUrl);
process.argv.splice(1, 2, sdkBootstrapPath);
await import(pathToFileURL(sdkBootstrapPath).href);
