/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Terminal, TerminalExecutedCommand } from 'vscode';

type Listener<T> = (e: T) => void;

const listeners = {
	onDidChangeTerminalState: [] as Listener<Terminal>[],
	onDidWriteTerminalData: [] as Listener<{ terminal: Terminal; data: string }>[],
	onDidExecuteTerminalCommand: [] as Listener<TerminalExecutedCommand>[],
	onDidCloseTerminal: [] as Listener<Terminal>[],
};

vi.mock('vscode', () => ({
	window: {
		activeTerminal: undefined,
		onDidChangeTerminalState: (listener: Listener<Terminal>) => {
			listeners.onDidChangeTerminalState.push(listener);
			return { dispose: () => { } };
		},
		onDidWriteTerminalData: (listener: Listener<{ terminal: Terminal; data: string }>) => {
			listeners.onDidWriteTerminalData.push(listener);
			return { dispose: () => { } };
		},
		onDidExecuteTerminalCommand: (listener: Listener<TerminalExecutedCommand>) => {
			listeners.onDidExecuteTerminalCommand.push(listener);
			return { dispose: () => { } };
		},
		onDidCloseTerminal: (listener: Listener<Terminal>) => {
			listeners.onDidCloseTerminal.push(listener);
			return { dispose: () => { } };
		},
	},
}));

import {
	getBufferForTerminal,
	getLastCommandForTerminal,
	installTerminalBufferListeners,
} from '../../vscode/terminalBufferListener';

describe('terminalBufferListener', () => {
	afterEach(() => {
		listeners.onDidChangeTerminalState.length = 0;
		listeners.onDidWriteTerminalData.length = 0;
		listeners.onDidExecuteTerminalCommand.length = 0;
		listeners.onDidCloseTerminal.length = 0;
	});

	it('clears both buffered data and executed commands when a terminal closes', () => {
		installTerminalBufferListeners();

		const terminal = {} as Terminal;
		const command = { terminal, commandLine: 'echo hi', output: 'hi\n' } as unknown as TerminalExecutedCommand;

		listeners.onDidWriteTerminalData.forEach(fn => fn({ terminal, data: 'hello' }));
		listeners.onDidExecuteTerminalCommand.forEach(fn => fn(command));

		expect(getBufferForTerminal(terminal)).toBe('hello');
		expect(getLastCommandForTerminal(terminal)).toBe(command);

		listeners.onDidCloseTerminal.forEach(fn => fn(terminal));

		expect(getBufferForTerminal(terminal)).toBe('');
		expect(getLastCommandForTerminal(terminal)).toBeUndefined();
	});
});
