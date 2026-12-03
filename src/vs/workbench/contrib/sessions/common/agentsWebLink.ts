/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { cloudSandboxTaskResource, getCloudSandboxTaskId } from '../../../../platform/agentHost/common/cloudSandboxAgentHost.js';

/** The query parameter of an Agents web link that names the session to open. */
const SESSION_QUERY_PARAMETER = 'session';

/**
 * The link that opens a session in the Agents web app on vscode.dev, on the host of the given product quality.
 * The session resource must identify the session on every machine, as a cloud task's does.
 */
export function getAgentsWebSessionLink(sessionResource: URI, quality: string | undefined): string {
	const host = quality === 'stable' ? 'vscode.dev' : 'insiders.vscode.dev';
	const query = new URLSearchParams({ [SESSION_QUERY_PARAMETER]: sessionResource.toString() });
	return `https://${host}/agents?${query.toString()}`;
}

/** The session an Agents web page was opened for with {@link getAgentsWebSessionLink}, if any. Only cloud tasks are accepted. */
export function parseAgentsWebSessionLink(search: string): URI | undefined {
	const value = new URLSearchParams(search).get(SESSION_QUERY_PARAMETER);
	if (!value) {
		return undefined;
	}
	let taskId: string | undefined;
	try {
		taskId = getCloudSandboxTaskId(URI.parse(value, true));
	} catch {
		return undefined;
	}
	return taskId !== undefined ? cloudSandboxTaskResource(taskId) : undefined;
}
