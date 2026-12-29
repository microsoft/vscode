/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * What an Agents web link opens: a place to scope the Agents web app to, and optionally one of its sessions.
 *
 * - `cloud`: Cloud, and optionally the cloud task with {@link taskId}.
 * - `env`: the agent host of the GitHub environment with {@link environmentId}, such as a computer shared as one.
 * - `tunnel`: the agent host of the dev tunnel named {@link tunnel}, which can also be the tunnel's ID.
 *
 * `sessionId` is the session's ID on its agent host, the path of its resource there, such as `ahp-session:/<id>`.
 */
export type AgentsWebLinkTarget =
	| { readonly kind: 'cloud'; readonly taskId?: string }
	| { readonly kind: 'env'; readonly environmentId: string; readonly sessionId?: string }
	| { readonly kind: 'tunnel'; readonly tunnel: string; readonly sessionId?: string };

/** The path of the Agents web app on vscode.dev, which agents.vscode.dev serves at its root instead. */
const AGENTS_PATH_PREFIX = '/agents';

/** Task and environment IDs. */
const ID_SEGMENT = /^[A-Za-z0-9][\w.-]*$/;
/** Tunnel names, which can have any letters, numbers, `_` and `-`, as the CLI allows, and tunnel IDs. */
const TUNNEL_SEGMENT = /^[\p{L}\p{M}\p{N}\p{Pc}-]+$/u;
/** Session IDs, which hosts mint opaquely: anything but `/`, control characters, `.` and `..`. */
const SESSION_SEGMENT = /^(?!\.{1,2}$)[^/\p{Cc}]+$/u;

/** The link that opens a target in the Agents web app on vscode.dev, on the host of the given product quality. */
export function getAgentsWebLink(target: AgentsWebLinkTarget, quality: string | undefined): string {
	const host = quality === 'stable' ? 'vscode.dev' : 'insiders.vscode.dev';
	const segments = target.kind === 'cloud' ? [target.taskId]
		: target.kind === 'env' ? [target.environmentId, target.sessionId]
			: [target.tunnel, target.sessionId];
	const path = [target.kind, ...segments.filter(segment => segment !== undefined)].map(encodeURIComponent).join('/');
	return `https://${host}${AGENTS_PATH_PREFIX}/${path}`;
}

/**
 * The target of an Agents web page opened with {@link getAgentsWebLink}, from its path: under `/agents` on vscode.dev,
 * or at the root of agents.vscode.dev.
 */
export function parseAgentsWebLink(pathname: string): AgentsWebLinkTarget | undefined {
	const path = pathname.startsWith(`${AGENTS_PATH_PREFIX}/`) ? pathname.slice(AGENTS_PATH_PREFIX.length) : pathname;
	const [empty, kind, ...encoded] = path.replace(/\/$/, '').split('/');
	if (empty !== '' || encoded.length > 2) {
		return undefined;
	}
	const segments: string[] = [];
	for (const [index, segment] of encoded.entries()) {
		let decoded: string;
		try {
			decoded = decodeURIComponent(segment);
		} catch {
			return undefined;
		}
		const pattern = index === 1 ? SESSION_SEGMENT : kind === 'tunnel' ? TUNNEL_SEGMENT : ID_SEGMENT;
		if (!pattern.test(decoded)) {
			return undefined;
		}
		segments.push(decoded);
	}
	const [first, second] = segments;
	const session = second !== undefined ? { sessionId: second } : {};
	switch (kind) {
		case 'cloud':
			return second !== undefined ? undefined : first !== undefined ? { kind, taskId: first } : { kind };
		case 'env':
			return first !== undefined ? { kind, environmentId: first, ...session } : undefined;
		case 'tunnel':
			return first !== undefined ? { kind, tunnel: first, ...session } : undefined;
		default:
			return undefined;
	}
}
