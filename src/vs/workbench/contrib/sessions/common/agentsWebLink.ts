/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { toRemoteAgentHostSessionType } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import { agentHostAuthority } from '../../../../platform/agentHost/common/agentHostUri.js';
import { cloudSandboxAddress, cloudSandboxTaskResource, getCloudSandboxTaskId } from '../../../../platform/agentHost/common/cloudSandboxAgentHost.js';

/** The query parameter of an Agents web link that names the session to open. */
const SESSION_QUERY_PARAMETER = 'session';
/** The query parameter of an Agents web link that names the GitHub environment whose agent host has the session. */
const ENVIRONMENT_QUERY_PARAMETER = 'environment';

/**
 * The link that opens a session in the Agents web app on vscode.dev, on the host of the given product quality.
 * Without an environment, the session resource must identify the session on every machine, as a cloud task's does.
 * With one, it is the session's resource on the agent host of that GitHub environment, such as this computer's.
 */
export function getAgentsWebSessionLink(sessionResource: URI, quality: string | undefined, environmentId?: string): string {
	const host = quality === 'stable' ? 'vscode.dev' : 'insiders.vscode.dev';
	const query = new URLSearchParams({ [SESSION_QUERY_PARAMETER]: sessionResource.toString() });
	if (environmentId !== undefined) {
		query.set(ENVIRONMENT_QUERY_PARAMETER, environmentId);
	}
	return `https://${host}/agents?${query.toString()}`;
}

/**
 * The session an Agents web page was opened for with {@link getAgentsWebSessionLink}, if any: a cloud task, or a session
 * of a GitHub environment's agent host as the Agents web app connects to it.
 */
export function parseAgentsWebSessionLink(search: string): URI | undefined {
	const params = new URLSearchParams(search);
	const value = params.get(SESSION_QUERY_PARAMETER);
	if (!value) {
		return undefined;
	}
	let resource: URI;
	try {
		resource = URI.parse(value, true);
	} catch {
		return undefined;
	}
	const environmentId = params.get(ENVIRONMENT_QUERY_PARAMETER);
	if (environmentId === null) {
		const taskId = getCloudSandboxTaskId(resource);
		return taskId !== undefined ? cloudSandboxTaskResource(taskId) : undefined;
	}
	if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(environmentId) || !/^\/[^/]+$/.test(resource.path) || resource.authority || resource.query || resource.fragment) {
		return undefined;
	}
	const scheme = toRemoteAgentHostSessionType(resource.scheme, agentHostAuthority(cloudSandboxAddress(environmentId)));
	return scheme ? URI.from({ scheme, path: resource.path }) : undefined;
}
