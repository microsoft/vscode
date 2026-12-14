/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** The client will submit the draft's final isolation with the first turn. */
const key = 'vscode.isolationPending';

export function hasPendingDraftIsolation(request: { readonly _meta?: Readonly<Record<string, unknown>> }): boolean {
	return request._meta?.[key] === true;
}

export function withPendingDraftIsolation(meta: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
	return { ...meta, [key]: true };
}
