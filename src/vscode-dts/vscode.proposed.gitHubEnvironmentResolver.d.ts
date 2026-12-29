/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

declare module 'vscode' {
	export namespace workspace {
		/**
		 * Connects this window to the editor server of its GitHub Environment. This can take until the
		 * owner of the environment approves the access.
		 *
		 * @param authority The `ghenv+<hex id>` authority of this window. Any other authority is rejected.
		 */
		export function resolveGitHubEnvironment(authority: string, token: CancellationToken): Thenable<ManagedResolvedAuthority>;
	}
}
