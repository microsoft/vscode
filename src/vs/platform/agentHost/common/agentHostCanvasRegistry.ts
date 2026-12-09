/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CanvasRegistryStatus, type CanvasRegistryState } from './state/protocol/channels-canvases/state.js';
import type { CanvasExtension } from './state/protocol/channels-canvas/state.js';

/**
 * Prefix of the extension id of every canvas the agent host itself serves, as opposed to one a provider declares natively.
 *
 * The rule that keeps the two namespaces apart: a host extension id is always `host:<sourceId>:<sourceLocalId>`, and a
 * provider-declared extension id never starts with `host:` (Copilot qualifies its ids as `user:`, `project:`, `session:`,
 * `plugin:` or `unknown:`). A canvas's owner is therefore decided by this prefix alone, so open and close can be routed to
 * the host or to the provider without a lookup, and a provider that declares an id with this prefix is ignored by
 * {@link mergeCanvasRegistry} instead of being allowed to shadow a host canvas.
 */
export const HOST_CANVAS_EXTENSION_PREFIX = 'host:';

/** Builds the registry-wide extension id of an extension that the canvas source `sourceId` declares as `localId`. */
export function qualifyHostCanvasExtensionId(sourceId: string, localId: string): string {
	return `${HOST_CANVAS_EXTENSION_PREFIX}${sourceId}:${localId}`;
}

/** Whether `extensionId` belongs to the host's canvas sources rather than to a provider. */
export function isHostCanvasExtensionId(extensionId: string | undefined): boolean {
	return extensionId?.startsWith(HOST_CANVAS_EXTENSION_PREFIX) === true;
}

/** Splits an id built by {@link qualifyHostCanvasExtensionId}; `undefined` when `extensionId` is not a host id. */
export function parseHostCanvasExtensionId(extensionId: string): { readonly sourceId: string; readonly localId: string } | undefined {
	if (!isHostCanvasExtensionId(extensionId)) {
		return undefined;
	}
	const rest = extensionId.slice(HOST_CANVAS_EXTENSION_PREFIX.length);
	const separator = rest.indexOf(':');
	return separator > 0 ? { sourceId: rest.slice(0, separator), localId: rest.slice(separator + 1) } : undefined;
}

/**
 * Combines what a chat's provider reports with the canvases the host serves into the registry clients see.
 *
 * Host canvases join only a ready provider registry, so a client that sees `uninitialized` still asks for the provider's
 * registry to materialize, and `loading` and `error` keep their meaning for the provider. Extensions the provider declares
 * under the host prefix are dropped (see {@link HOST_CANVAS_EXTENSION_PREFIX}).
 */
export function mergeCanvasRegistry(provider: CanvasRegistryState, hostExtensions: readonly CanvasExtension[]): CanvasRegistryState {
	if (provider.status !== CanvasRegistryStatus.Ready) {
		return provider;
	}
	const providerExtensions = provider.extensions.filter(extension => !isHostCanvasExtensionId(extension.id));
	if (hostExtensions.length === 0 && providerExtensions.length === provider.extensions.length) {
		return provider;
	}
	return { status: CanvasRegistryStatus.Ready, extensions: [...providerExtensions, ...hostExtensions] };
}
