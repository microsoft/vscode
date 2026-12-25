/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Returns whether the value is a full Git object ID: 40 hexadecimal characters
 * in a SHA-1 repository, or 64 in a SHA-256 repository.
 */
export function isGitObjectId(value: string): boolean {
	return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value);
}
