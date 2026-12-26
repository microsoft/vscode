/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, rejects, strictEqual } from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import type { ITerminalLogService } from '../../../../../../platform/terminal/common/terminal.js';
import { RichExecuteStrategy } from '../../browser/executeStrategy/richExecuteStrategy.js';
import { TerminalChatAgentToolsSettingId } from '../../common/terminalChatAgentToolsConfiguration.js';
import type { ITerminalInstance } from '../../../../terminal/browser/terminal.js';
import type { ICommandDetectionCapability } from '../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { PromptInputState } from '../../../../../../platform/terminal/common/capabilities/commandDetection/promptInputModel.js';

function createLogService(): ITerminalLogService {
	return new class extends NullLogService { readonly _logBrand = undefined; };
}

suite('RichExecuteStrategy', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('passes separate command line metadata when running a wrapped command', async () => {
		const onCommandFinishedEmitter = new Emitter<{ getOutput(): string; exitCode: number }>();
		let actualCommandLine: string | undefined;
		let actualCommandId: string | undefined;
		let actualCommandLineForMetadata: string | undefined;

		const marker = {
			line: 0,
			dispose: () => { },
			onDispose: Event.None,
		};
		const xterm = {
			raw: {
				registerMarker: () => marker,
				buffer: {
					active: {},
					alternate: {},
					onBufferChange: () => toDisposable(() => { }),
				},
				getContentsAsText: () => '',
			}
		};
		const instance = {
			xtermReadyPromise: Promise.resolve(xterm),
			onData: Event.None,
			onDisposed: Event.None,
			onExit: Event.None,
			runCommand: (commandLine: string, _shouldExecute: boolean, commandId?: string, _forceBracketedPasteMode?: boolean, commandLineForMetadata?: string) => {
				actualCommandLine = commandLine;
				actualCommandId = commandId;
				actualCommandLineForMetadata = commandLineForMetadata;
				queueMicrotask(() => onCommandFinishedEmitter.fire({ getOutput: () => 'output', exitCode: 0 }));
			},
		} as unknown as ITerminalInstance;
		const commandDetection = {
			onCommandFinished: onCommandFinishedEmitter.event,
			promptInputModel: { state: PromptInputState.Input, value: '' },
		} as unknown as ICommandDetectionCapability;
		const strategy = store.add(new RichExecuteStrategy(
			instance,
			commandDetection,
			false,
			new TestConfigurationService(),
			createLogService(),
		));

		await strategy.execute('sandbox:echo hello', CancellationToken.None, 'tool-command-id', 'echo hello');

		strictEqual(actualCommandLine, 'sandbox:echo hello');
		strictEqual(actualCommandId, 'tool-command-id');
		strictEqual(actualCommandLineForMetadata, 'echo hello');
	});

	test('completes when terminal process exits without shell integration sequences', async () => {
		const onCommandFinishedEmitter = new Emitter<{ getOutput(): string; exitCode: number }>();
		const onExitEmitter = new Emitter<number | undefined>();

		const marker = {
			line: 0,
			dispose: () => { },
			onDispose: Event.None,
		};
		const xterm = {
			raw: {
				registerMarker: () => marker,
				buffer: {
					active: {},
					alternate: {},
					onBufferChange: () => toDisposable(() => { }),
				},
				getContentsAsText: () => 'some output',
			}
		};
		const instance = {
			xtermReadyPromise: Promise.resolve(xterm),
			onData: Event.None,
			onDisposed: Event.None,
			onExit: onExitEmitter.event,
			runCommand: () => {
				// Simulate process exiting without firing onCommandFinished
				queueMicrotask(() => onExitEmitter.fire(1));
			},
		} as unknown as ITerminalInstance;
		const commandDetection = {
			onCommandFinished: onCommandFinishedEmitter.event,
			promptInputModel: { state: PromptInputState.Input, value: '' },
		} as unknown as ICommandDetectionCapability;
		const strategy = store.add(new RichExecuteStrategy(
			instance,
			commandDetection,
			false,
			new TestConfigurationService(),
			createLogService(),
		));

		const result = await strategy.execute('exit 1', CancellationToken.None);

		strictEqual(result.exitCode, 1);
	});

	test('handles ITerminalLaunchError on process exit', async () => {
		const onCommandFinishedEmitter = new Emitter<{ getOutput(): string; exitCode: number }>();
		const onExitEmitter = new Emitter<number | { message: string; code?: number } | undefined>();

		const marker = {
			line: 0,
			dispose: () => { },
			onDispose: Event.None,
		};
		const xterm = {
			raw: {
				registerMarker: () => marker,
				buffer: {
					active: {},
					alternate: {},
					onBufferChange: () => toDisposable(() => { }),
				},
				getContentsAsText: () => '',
			}
		};
		const instance = {
			xtermReadyPromise: Promise.resolve(xterm),
			onData: Event.None,
			onDisposed: Event.None,
			onExit: onExitEmitter.event,
			runCommand: () => {
				queueMicrotask(() => onExitEmitter.fire({ message: 'Failed to launch', code: 127 }));
			},
		} as unknown as ITerminalInstance;
		const commandDetection = {
			onCommandFinished: onCommandFinishedEmitter.event,
			promptInputModel: { state: PromptInputState.Input, value: '' },
		} as unknown as ICommandDetectionCapability;
		const strategy = store.add(new RichExecuteStrategy(
			instance,
			commandDetection,
			false,
			new TestConfigurationService(),
			createLogService(),
		));

		const result = await strategy.execute('bad-command', CancellationToken.None);

		strictEqual(result.exitCode, 127);
	});

	test('returns immediately with captured exit code when pty has already exited before execute()', async () => {
		// Simulates the scenario where the shell process from a previous command
		// has already died, so onExit has already fired and Event.toPromise(onExit)
		// would never resolve. The strategy must short-circuit using the
		// instance's already-captured exitCode.
		const onCommandFinishedEmitter = new Emitter<{ getOutput(): string; exitCode: number }>();
		const onExitEmitter = new Emitter<number | undefined>();
		const instance = {
			xtermReadyPromise: Promise.resolve({}),
			onData: Event.None,
			onDisposed: Event.None,
			onExit: onExitEmitter.event,
			isDisposed: false,
			exitCode: 1,
			runCommand: () => { throw new Error('runCommand should not be called when pty already exited'); },
		} as unknown as ITerminalInstance;
		const commandDetection = {
			onCommandFinished: onCommandFinishedEmitter.event,
		} as unknown as ICommandDetectionCapability;
		const strategy = store.add(new RichExecuteStrategy(
			instance,
			commandDetection,
			false,
			new TestConfigurationService(),
			createLogService(),
		));

		const result = await strategy.execute('Rscript /app/ars.R', CancellationToken.None);

		strictEqual(result.exitCode, 1);
		strictEqual(result.output, undefined);
		strictEqual(result.additionalInformation, 'Command exited with code 1');
	});

	test('throws "The terminal was closed" when instance is already disposed before execute()', async () => {
		const onCommandFinishedEmitter = new Emitter<{ getOutput(): string; exitCode: number }>();
		const instance = {
			xtermReadyPromise: Promise.resolve({}),
			onData: Event.None,
			onDisposed: Event.None,
			onExit: Event.None,
			isDisposed: true,
			exitCode: undefined,
			runCommand: () => { throw new Error('runCommand should not be called when terminal is disposed'); },
		} as unknown as ITerminalInstance;
		const commandDetection = {
			onCommandFinished: onCommandFinishedEmitter.event,
		} as unknown as ICommandDetectionCapability;
		const strategy = store.add(new RichExecuteStrategy(
			instance,
			commandDetection,
			false,
			new TestConfigurationService(),
			createLogService(),
		));

		await rejects(
			() => strategy.execute('echo hello', CancellationToken.None),
			/The terminal was closed/
		);
	});

	test('only sends Ctrl+C for a still-executing command or input Ctrl+U cannot clear and reports the result of the command it ran', async () => {
		// Like the real `runCommand`, the fake sends ETX (Ctrl+C) before the command unless told to skip
		// it or the prompt is empty. ETX ends the current prompt or still-executing command, whose
		// finished event carries its marker and exit code 130, and the command then runs at a new prompt.
		// Without ETX the command runs at the current prompt, finishing with the marker that
		// `executingCommandObject` already reported from the command start (B) sequence on. Like bash,
		// Ctrl+U only removes the input before the cursor. A slow response to Ctrl+U or Ctrl+C only
		// arrives while `runCommand` waits to send the command, after the strategy stopped waiting for
		// it, and a slow command ID setup delays sending the command past the idle interval.
		const bash = { shellLaunchConfig: { executable: '/bin/bash' }, os: OperatingSystem.Linux };
		const pwshWindows = { shellLaunchConfig: { executable: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' }, os: OperatingSystem.Windows };
		const scenarios: Record<string, { shell: Partial<Pick<ITerminalInstance, 'shellLaunchConfig' | 'os'>>; promptValue: string; cursorIndex?: number; isCtrlUResponseSlow?: boolean; isSigIntResponseSlow?: boolean; isCommandIdSetupSlow?: boolean; isExecuting: boolean }> = {
			bashCleanPrompt: { shell: bash, promptValue: '', isExecuting: false },
			bashPendingInput: { shell: bash, promptValue: 'git sta', isExecuting: false },
			bashPendingInputCursorInMiddle: { shell: bash, promptValue: 'printf STALE', cursorIndex: 7, isExecuting: false },
			bashPendingInputSlowCtrlUResponse: { shell: bash, promptValue: 'git sta', isCtrlUResponseSlow: true, isExecuting: false },
			pwshWindowsPendingInput: { shell: pwshWindows, promptValue: 'git sta', isExecuting: false },
			pwshWindowsPendingInputSlowCommandIdSetup: { shell: pwshWindows, promptValue: 'git sta', isCommandIdSetupSlow: true, isExecuting: false },
			pwshWindowsPendingInputSlowSigIntResponse: { shell: pwshWindows, promptValue: 'git sta', isSigIntResponseSlow: true, isCommandIdSetupSlow: true, isExecuting: false },
			bashStillExecuting: { shell: bash, promptValue: 'sleep 100', isExecuting: true },
		};
		const resultsByScenario: Record<string, { sentTexts: string[]; exitCode: number | undefined; output: string | undefined }> = {};
		for (const [name, { shell, promptValue, cursorIndex, isCtrlUResponseSlow, isSigIntResponseSlow, isCommandIdSetupSlow, isExecuting }] of Object.entries(scenarios)) {
			const sentTexts: string[] = [];
			const onCommandFinishedEmitter = new Emitter<{ marker: object; exitCode: number; getOutput(): string }>();
			const onCommandStartedEmitter = new Emitter<{ marker: object }>();
			const onDataEmitter = new Emitter<string>();
			const onDidExecuteTextEmitter = new Emitter<void>();
			const onDidChangeInputEmitter = new Emitter<{ value: string }>();
			let currentMarker = {};
			const pendingResponses: (() => void)[] = [];
			const promptInputModel = { state: isExecuting ? PromptInputState.Execute : PromptInputState.Input, value: promptValue, onDidChangeInput: onDidChangeInputEmitter.event };
			const respondToCtrlU = () => {
				promptInputModel.value = promptValue.substring(cursorIndex ?? promptValue.length);
				onDidChangeInputEmitter.fire({ value: promptInputModel.value });
			};
			const respondToSigInt = () => {
				onCommandFinishedEmitter.fire({ marker: currentMarker, exitCode: 130, getOutput: () => '^C' });
				onDataEmitter.fire('\x1b]633;D;130\x07');
				onDataEmitter.fire('\x1b]633;A\x07');
				currentMarker = {};
				promptInputModel.value = '';
				onCommandStartedEmitter.fire({ marker: currentMarker });
			};
			const marker = {
				line: 0,
				dispose: () => { },
				onDispose: Event.None,
			};
			const xterm = {
				raw: {
					registerMarker: () => marker,
					buffer: {
						active: {},
						alternate: {},
						onBufferChange: () => toDisposable(() => { }),
					},
					getContentsAsText: () => '',
				}
			};
			const instance = {
				xtermReadyPromise: Promise.resolve(xterm),
				onData: onDataEmitter.event,
				onDisposed: Event.None,
				onExit: Event.None,
				onDidExecuteText: onDidExecuteTextEmitter.event,
				sendText: async (text: string) => {
					sentTexts.push(text);
					if (text === '\x15') {
						if (isCtrlUResponseSlow) {
							pendingResponses.push(respondToCtrlU);
						} else {
							queueMicrotask(respondToCtrlU);
						}
					} else if (text === '\x03') {
						if (isSigIntResponseSlow) {
							pendingResponses.push(respondToSigInt);
						} else {
							respondToSigInt();
						}
					}
				},
				runCommand: async (commandLine: string, _shouldExecute: boolean, _commandId?: string, _forceBracketedPasteMode?: boolean, _commandLineForMetadata?: string, skipInterrupt?: boolean) => {
					for (const respond of pendingResponses.splice(0)) {
						respond();
					}
					if (isCommandIdSetupSlow) {
						await timeout(20);
					}
					if (!skipInterrupt && promptInputModel.value.length > 0) {
						sentTexts.push('\x03');
						respondToSigInt();
					}
					sentTexts.push(commandLine);
					onDidExecuteTextEmitter.fire();
					queueMicrotask(() => {
						onCommandFinishedEmitter.fire({ marker: currentMarker, exitCode: 0, getOutput: () => 'hello' });
						onDataEmitter.fire('\x1b]633;D;0\x07');
						onDataEmitter.fire('\x1b]633;A\x07');
					});
				},
				...shell,
			} as unknown as ITerminalInstance;
			const commandDetection = {
				onCommandFinished: onCommandFinishedEmitter.event,
				onCommandStarted: onCommandStartedEmitter.event,
				get executingCommandObject() { return { marker: currentMarker }; },
				promptInputModel,
			} as unknown as ICommandDetectionCapability;
			const strategy = store.add(new RichExecuteStrategy(
				instance,
				commandDetection,
				true,
				new TestConfigurationService({ [TerminalChatAgentToolsSettingId.IdlePollInterval]: 1 }),
				createLogService(),
			));

			const result = await strategy.execute('echo hello', CancellationToken.None);
			resultsByScenario[name] = { sentTexts, exitCode: result.exitCode, output: result.output };
		}

		deepStrictEqual(resultsByScenario, {
			bashCleanPrompt: { sentTexts: ['echo hello'], exitCode: 0, output: 'hello' },
			bashPendingInput: { sentTexts: ['\x15', 'echo hello'], exitCode: 0, output: 'hello' },
			bashPendingInputCursorInMiddle: { sentTexts: ['\x15', '\x03', 'echo hello'], exitCode: 0, output: 'hello' },
			bashPendingInputSlowCtrlUResponse: { sentTexts: ['\x15', '\x03', 'echo hello'], exitCode: 0, output: 'hello' },
			pwshWindowsPendingInput: { sentTexts: ['\x03', 'echo hello'], exitCode: 0, output: 'hello' },
			pwshWindowsPendingInputSlowCommandIdSetup: { sentTexts: ['\x03', 'echo hello'], exitCode: 0, output: 'hello' },
			pwshWindowsPendingInputSlowSigIntResponse: { sentTexts: ['\x03', 'echo hello'], exitCode: 0, output: 'hello' },
			bashStillExecuting: { sentTexts: ['\x03', 'echo hello'], exitCode: 0, output: 'hello' },
		});
	});
});
