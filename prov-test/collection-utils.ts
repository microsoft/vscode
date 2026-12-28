/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function first<T>(values: readonly T[]): T | undefined {
	return values[0];
}

export function last<T>(values: readonly T[]): T | undefined {
	return values[values.length - 1];
}
