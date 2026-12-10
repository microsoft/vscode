/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

/**
 * Where a remote host's agents should run: a dedicated (standalone) agent
 * host process, or inside a remote VS Code editor window.
 */
export type RemoteAgentHostLocationPreference = 'dedicated' | 'editor';

/** Narrow an unknown value to a valid {@link RemoteAgentHostLocationPreference}. */
export function isRemoteAgentHostLocationPreference(value: unknown): value is RemoteAgentHostLocationPreference {
	return value === 'dedicated' || value === 'editor';
}

export const IRemoteAgentHostLocationPreferenceService = createDecorator<IRemoteAgentHostLocationPreferenceService>('remoteAgentHostLocationPreferenceService');

/** A change to the preferred agent run location of one host. */
export interface IRemoteAgentHostLocationPreferenceChange {
	readonly hostKey: string;
	/** The preference before the change. `undefined` when the host had none, such as when a first choice is recorded while connecting. */
	readonly previous: RemoteAgentHostLocationPreference | undefined;
}

/**
 * Tracks the user's preferred agent run location per remote host, keyed by a
 * stable host key (e.g. `ssh:<alias>` or `tunnel:<tunnelId>`). Setting a
 * preference only persists it; it does not itself connect, disconnect, or
 * migrate any running session. Agents window listeners reconnect live hosts
 * when their preference changes.
 */
export interface IRemoteAgentHostLocationPreferenceService {
	readonly _serviceBrand: undefined;

	/**
	 * Fires when the preference of a host changes, including changes made in
	 * another window. Does not fire when a preference is set to its current
	 * value.
	 */
	readonly onDidChangePreference: Event<IRemoteAgentHostLocationPreferenceChange>;

	/** Get the stored preference for `hostKey`, or `undefined` if none is set. */
	getPreference(hostKey: string): RemoteAgentHostLocationPreference | undefined;

	/** Store the preference for `hostKey`. */
	setPreference(hostKey: string, preference: RemoteAgentHostLocationPreference): void;

	/** Fires with the host key whose {@link isEditorBound} state changed, including changes made in another window. */
	readonly onDidChangeEditorBound: Event<string>;

	/**
	 * Whether `hostKey` serves only the agent host of the remote VS Code
	 * window that shares it, such as a Dev Tunnel shared from VS Code without
	 * the tunnel service. Its agents always run in that window, so a
	 * preference has no effect and should not be offered. Learned on each
	 * connection; `false` until the host has been connected.
	 */
	isEditorBound(hostKey: string): boolean;

	/** Record whether `hostKey` is {@link isEditorBound editor-bound}. */
	setEditorBound(hostKey: string, editorBound: boolean): void;
}
