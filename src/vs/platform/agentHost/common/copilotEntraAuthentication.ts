/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotServiceKind } from '../../../base/common/defaultAccount.js';
import type { AuthenticateParams } from './agent.js';

export const copilotEntraClientId = 'aebc6443-996d-45c2-90f0-388ff96faa56';
/**
 * VS Code's GitHub OAuth app, the one the GitHub Authentication extension signs in with. A GitHub sign-in the runtime
 * manages uses this app. Exchanging a Microsoft Entra token for a GitHub token as this app needs no client secret.
 */
export const copilotGitHubClientId = '01ab8ac9400c4e429b23';
export const copilotEntraAuthorizationServer = 'https://login.microsoftonline.com/organizations';
export const copilotEntraDiscoveryResource = 'https://graph.microsoft.com';
export const copilotEntraEmuAudience = '12f6db80-0741-4a7e-b9c5-b85d737b3a31';
export const copilotEntraM365Audience = '42c8f7bd-c7a8-4ba9-bc1c-91edfb716247';

/** Resource identifiers corresponding to the packaged runtime's Entra audiences. Each names a service: it is compared, never fetched. */
export const copilotEntraResources: ReadonlyMap<string, string> = new Map([
	[copilotEntraEmuAudience, 'https://github.com/login/oauth/access_token'],
	[copilotEntraM365Audience, 'https://loki.delve.office.com/api/v1/llmapi'],
]);

/** Returns the Copilot service whose Entra resource is `resource`, or `undefined` for any other resource. */
export function copilotServiceForResource(resource: string): CopilotServiceKind | undefined {
	switch (resource) {
		case copilotEntraResources.get(copilotEntraEmuAudience): return 'github';
		case copilotEntraResources.get(copilotEntraM365Audience): return 'm365';
		default: return undefined;
	}
}

/**
 * Builds the authenticate request that tells the host "this Microsoft account has no credential for this Copilot service".
 *
 * The protocol has no message for this yet (microsoft/agent-host-protocol#769), so the request uses an empty token, which otherwise signs the account out.
 * The host reads it as "no credential" only when three things are true: the resource is a Copilot service, `accountId` names the host's Microsoft account,
 * and the host is waiting for that credential. The host then stops waiting and the account stays signed in.
 * The host rejects an empty token that names another account. Every other empty token signs the account out.
 *
 * Send this only to an agent host that runs the same build as the client. An older host reads it as a sign-out.
 *
 * @param accountId The `accountId` that this account's credentials carry in their authenticate requests.
 */
export function createCopilotEntraNoCredentialAnswer(resource: string, scopes: readonly string[] | undefined, accountId: string): AuthenticateParams {
	return { resource, scopes, token: '', accountId };
}

/** Whether a request has the form that {@link createCopilotEntraNoCredentialAnswer} builds. The host also checks the account and that it is waiting. */
export function isCopilotEntraNoCredentialAnswer(params: AuthenticateParams): params is AuthenticateParams & { readonly accountId: string } {
	return !params.token && !params.target && params.accountId !== undefined && copilotServiceForResource(params.resource) !== undefined;
}
