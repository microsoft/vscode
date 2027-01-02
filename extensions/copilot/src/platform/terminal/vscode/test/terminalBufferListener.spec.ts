/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, test, vi } from 'vitest';
import { window, type Terminal, type TerminalDataWriteEvent, type TerminalExecutedCommand } from 'vscode';
import { mock } from '../../../../util/common/test/simpleMock';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../util/common/test/testUtils';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { getBufferForTerminal, getLastCommandForTerminal, installTerminalBufferListeners } from '../terminalBufferListener';

vi.mock('vscode', () => ({ window: {} }));

describe('terminalBufferListener', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('forgets the data and the commands of a closed terminal', () => {
		const onDidCloseTerminal = store.add(new Emitter<Terminal>());
		const onDidExecuteTerminalCommand = store.add(new Emitter<TerminalExecutedCommand>());
		const onDidWriteTerminalData = store.add(new Emitter<TerminalDataWriteEvent>());
		Object.assign(window, {
			onDidChangeTerminalState: Event.None,
			onDidCloseTerminal: onDidCloseTerminal.event,
			onDidExecuteTerminalCommand: onDidExecuteTerminalCommand.event,
			onDidWriteTerminalData: onDidWriteTerminalData.event,
		});
		for (const listener of installTerminalBufferListeners()) {
			store.add(listener);
		}
		const createTerminal = (name: string) => {
			const terminal = new (mock<Terminal>())();
			onDidWriteTerminalData.fire({ terminal, data: name });
			onDidExecuteTerminalCommand.fire({ terminal, commandLine: name, cwd: undefined, exitCode: 0, output: name });
			return terminal;
		};
		const closed = createTerminal('closed');
		const open = createTerminal('open');

		onDidCloseTerminal.fire(closed);

		expect([closed, open].map(terminal => [getBufferForTerminal(terminal), getLastCommandForTerminal(terminal)?.commandLine])).toEqual([
			['', undefined],
			['open', 'open'],
		]);
	});
});
