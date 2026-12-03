/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Advertised on the initialize result when the host serves the sandbox requirement methods to this client. */
export const sandboxRequirementsCapability = 'vscode.sandboxRequirements';

export function supportsSandboxRequirements(source: { readonly _meta?: Record<string, unknown> } | undefined): boolean {
	return source?._meta?.[sandboxRequirementsCapability] === true;
}

/** Advertised when the host can restart itself for this client: it shuts down and its launcher starts it again. */
export const agentHostRestartCapability = 'vscode.agentHost.restart';

export function supportsAgentHostRestart(source: { readonly _meta?: Record<string, unknown> } | undefined): boolean {
	return source?._meta?.[agentHostRestartCapability] === true;
}
