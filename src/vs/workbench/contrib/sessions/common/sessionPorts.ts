/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { ISessionPortItem } from '../../../services/sessions/common/sessionPorts.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';

/** The ID of the view that lists the forwarded ports of the current session. Each window registers it in its own container. */
export const SESSION_PORTS_VIEW_ID = 'workbench.view.sessionPorts';

/** The commands of the session Ports view. Row commands take the {@link ISessionPortItem} of their row. */
export const enum SessionPortsCommandId {
	Forward = 'sessions.ports.forward',
	Refresh = 'sessions.ports.refresh',
	OpenInBrowser = 'sessions.ports.openInBrowser',
	CopyAddress = 'sessions.ports.copyAddress',
	StopForwarding = 'sessions.ports.stopForwarding',
}

/** Whether the current session has ports that can be forwarded. */
export const SessionHasPortsContext = new RawContextKey<boolean>('sessionHasPorts', false, localize('sessionHasPorts', "Whether the current session has ports that can be forwarded."));

/** Whether the Ports view and its commands apply to the current session. */
export const SessionPortsAvailable = ContextKeyExpr.and(ChatContextKeys.enabled, SessionHasPortsContext);

/** The {@link SessionPortsViewState} of the current session, or empty without ports. */
export const SessionPortsStateContext = new RawContextKey<string>('sessionPortsState', '', localize('sessionPortsState', "The state of the forwarded ports of the current session."));

/** The values of {@link SessionPortsStateContext}. */
export const enum SessionPortsViewState {
	Loading = 'loading',
	Empty = 'empty',
	Loaded = 'loaded',
	Unavailable = 'unavailable',
	Error = 'error',
}

const MIN_PORT = 1;
const MAX_PORT = 65535;

/** Parses a TCP port that can be forwarded, or returns `undefined`. */
export function parseSessionPort(value: string): number | undefined {
	const trimmed = value.trim();
	if (!/^\d{1,5}$/.test(trimmed)) {
		return undefined;
	}
	const port = Number(trimmed);
	return port >= MIN_PORT && port <= MAX_PORT ? port : undefined;
}
