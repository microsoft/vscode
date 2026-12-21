/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, expect, suite, test, vi } from 'vitest';
import type { Terminal, TerminalDataWriteEvent, TerminalExecutedCommand } from 'vscode';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { getBufferForTerminal, getLastCommandForTerminal, installTerminalBufferListeners } from '../../vscode/terminalBufferListener';

const mockWindow = vi.hoisted(() => ({}));
vi.mock('vscode', () => ({ window: mockWindow }));

function createTerminal(name: string): Terminal {
	return { name } as Terminal;
}

suite('terminalBufferListener', () => {
	let store: DisposableStore;
	let writeData: Emitter<TerminalDataWriteEvent>;
	let executeCommand: Emitter<TerminalExecutedCommand>;
	let closeTerminal: Emitter<Terminal>;

	beforeEach(() => {
		store = new DisposableStore();
		writeData = store.add(new Emitter<TerminalDataWriteEvent>());
		executeCommand = store.add(new Emitter<TerminalExecutedCommand>());
		closeTerminal = store.add(new Emitter<Terminal>());
		Object.assign(mockWindow, {
			onDidChangeTerminalState: Event.None,
			onDidWriteTerminalData: writeData.event,
			onDidExecuteTerminalCommand: executeCommand.event,
			onDidCloseTerminal: closeTerminal.event,
		});
		installTerminalBufferListeners().forEach(listener => store.add(listener));
	});

	afterEach(() => store.dispose());

	function runCommand(terminal: Terminal, commandLine: string): void {
		const output = `${commandLine} output`;
		writeData.fire({ terminal, data: output });
		executeCommand.fire({ terminal, commandLine, cwd: undefined, exitCode: 0, output });
	}

	function readStored(terminal: Terminal) {
		return { buffer: getBufferForTerminal(terminal), lastCommand: getLastCommandForTerminal(terminal)?.commandLine };
	}

	test('drops the data and commands of a closed terminal and keeps those of open ones', () => {
		const closed = createTerminal('closed');
		const open = createTerminal('open');
		runCommand(closed, 'first');
		runCommand(closed, 'second');
		runCommand(open, 'third');
		expect(readStored(closed)).toEqual({ buffer: 'first outputsecond output', lastCommand: 'second' });

		closeTerminal.fire(closed);

		expect(readStored(closed)).toEqual({ buffer: '', lastCommand: undefined });
		expect(readStored(open)).toEqual({ buffer: 'third output', lastCommand: 'third' });
	});
});
