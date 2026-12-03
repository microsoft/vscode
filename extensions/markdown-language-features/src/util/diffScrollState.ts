/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** Publishes a synchronized preview line to persisted webview state and the extension host. */
export function notifyDiffScrollLine<TState extends { line?: number }>(
	line: number,
	state: TState,
	setState: (state: TState) => void,
	postRevealLine: (line: number) => void,
): void {
	state.line = line;
	setState(state);
	postRevealLine(line);
}
