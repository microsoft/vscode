/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Terminal, TerminalDataWriteEvent, TerminalExecutedCommand } from 'vscode';
import { mock } from '../../../../util/common/test/simpleMock';
import { Emitter } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { getBufferForTerminal, getLastCommandForTerminal, installTerminalBufferListeners } from '../terminalBufferListener';

const vscodeWindow = vi.hoisted(() => ({} as Record<string, unknown>));

vi.mock('vscode', async importOriginal => ({
	...await importOriginal<typeof import('vscode')>(),
	window: vscodeWindow,
}));

describe('terminalBufferListener', () => {
	const store = new DisposableStore();
	let onDidCloseTerminal: Emitter<Terminal>;
	let onDidExecuteTerminalCommand: Emitter<TerminalExecutedCommand>;
	let onDidWriteTerminalData: Emitter<TerminalDataWriteEvent>;

	beforeEach(() => {
		onDidCloseTerminal = store.add(new Emitter<Terminal>());
		onDidExecuteTerminalCommand = store.add(new Emitter<TerminalExecutedCommand>());
		onDidWriteTerminalData = store.add(new Emitter<TerminalDataWriteEvent>());
		vscodeWindow.onDidChangeTerminalState = store.add(new Emitter<Terminal>()).event;
		vscodeWindow.onDidCloseTerminal = onDidCloseTerminal.event;
		vscodeWindow.onDidExecuteTerminalCommand = onDidExecuteTerminalCommand.event;
		vscodeWindow.onDidWriteTerminalData = onDidWriteTerminalData.event;
		for (const listener of installTerminalBufferListeners()) {
			store.add(listener);
		}
	});

	afterEach(() => store.clear());

	test('forgets the data and the commands of a closed terminal', () => {
		const createTerminal = (name: string) => {
			const terminal = new class extends mock<Terminal>() {
				override readonly name = name;
			};
			onDidWriteTerminalData.fire({ terminal, data: name });
			onDidExecuteTerminalCommand.fire({ terminal, commandLine: name, cwd: undefined, exitCode: 0, output: name });
			return terminal;
		};
		const closed = createTerminal('closed');
		const open = createTerminal('open');
		const getState = () => [closed, open].map(terminal => [getBufferForTerminal(terminal), getLastCommandForTerminal(terminal)?.commandLine]);
		const before = getState();

		onDidCloseTerminal.fire(closed);

		expect({ before, after: getState() }).toEqual({
			before: [['closed', 'closed'], ['open', 'open']],
			after: [['', undefined], ['open', 'open']],
		});
	});
});
