/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';

export type CopilotCliPluginInstallSource =
	| { readonly kind: 'github'; readonly repository: string; readonly ref?: string; readonly sha?: string; readonly path?: string }
	| { readonly kind: 'url'; readonly url: string; readonly ref?: string; readonly sha?: string; readonly path?: string }
	| { readonly kind: 'local'; readonly path: string };

/** Computes the runtime's canonical identity for a direct installation. */
export async function getCopilotCliPluginSourceId(source: CopilotCliPluginInstallSource): Promise<string> {
	const descriptor = source.kind === 'local'
		? { source: source.kind, path: source.path }
		: {
			source: source.kind,
			...(source.kind === 'github' ? { repo: source.repository } : { url: source.url }),
			ref: source.ref ?? '',
			...(source.sha === undefined ? {} : { sha: source.sha }),
			path: source.path ?? '',
		};
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(descriptor)));
	return encodeHex(VSBuffer.wrap(new Uint8Array(digest)));
}

/** Identifies a plugin installation that the Copilot runtime owns. */
export interface ICopilotCliPluginInstallation {
	readonly name: string;
	readonly marketplace: string;
	readonly directSourceId?: string;
	readonly source?: CopilotCliPluginInstallSource;
}

/** A Copilot runtime plugin installation together with the installed content that the client has read. */
export interface ICopilotCliPluginContent {
	readonly installation: ICopilotCliPluginInstallation;
	/** Folder with the installed content, in the client's URI space. */
	readonly uri: URI;
	/** Display name from the plugin's manifest. */
	readonly label: string;
	readonly version?: string;
}
