/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { timeout } from '../../../../base/common/async.js';
import { KeyChord, KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { OperatingSystem, OS } from '../../../../base/common/platform.js';
import Severity from '../../../../base/common/severity.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ICommandService } from '../../../commands/common/commands.js';
import { ContextKeyExpr, ContextKeyExpression, IContext, IContextKeyService, IContextKeyServiceTarget } from '../../../contextkey/common/contextkey.js';
import { KeybindingResolver, ResolutionResult, ResultKind } from '../../common/keybindingResolver.js';
import { ResolvedKeybindingItem } from '../../common/resolvedKeybindingItem.js';
import { createUSLayoutResolvedKeybinding, TestKeybindingService } from './keybindingsTestUtils.js';
import { INotification, INotificationService, IPromptChoice, IPromptOptions, IStatusMessageOptions, NoOpNotification } from '../../../notification/common/notification.js';

function createContext(ctx: any) {
	return {
		getValue: (key: string) => {
			return ctx[key];
		}
	};
}

suite('AbstractKeybindingService', () => {

	let createTestKeybindingService: (items: ResolvedKeybindingItem[], contextValue?: any) => TestKeybindingService = null!;
	let currentContextValue: IContext | null = null;
	let executeCommandCalls: { commandId: string; args: unknown[] }[] = null!;
	let showMessageCalls: { sev: Severity; message: any }[] = null!;
	let statusMessageCalls: string[] | null = null;
	let statusMessageCallsDisposed: string[] | null = null;


	teardown(() => {
		currentContextValue = null;
		executeCommandCalls = null!;
		showMessageCalls = null!;
		createTestKeybindingService = null!;
		statusMessageCalls = null;
		statusMessageCallsDisposed = null;
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		createTestKeybindingService = (items: ResolvedKeybindingItem[]): TestKeybindingService => {

			const contextKeyService: IContextKeyService = {
				_serviceBrand: undefined,
				onDidChangeContext: undefined!,
				bufferChangeEvents() { },
				createKey: undefined!,
				contextMatchesRules: (rules: ContextKeyExpression | null | undefined) => {
					if (!rules) {
						return true;
					}
					if (!currentContextValue) {
						return false;
					}
					return rules.evaluate(currentContextValue);
				},
				getContextKeyValue: undefined!,
				createScoped: undefined!,
				createOverlay: undefined!,
				getContext: (target: IContextKeyServiceTarget): any => {
					return currentContextValue;
				},
				updateParent: () => { }
			};

			const commandService: ICommandService = {
				_serviceBrand: undefined,
				onWillExecuteCommand: () => Disposable.None,
				onDidExecuteCommand: () => Disposable.None,
				executeCommand: (commandId: string, ...args: unknown[]): Promise<any> => {
					executeCommandCalls.push({
						commandId: commandId,
						args: args
					});
					return Promise.resolve(undefined);
				}
			};

			const notificationService: INotificationService = {
				_serviceBrand: undefined,
				onDidChangeFilter: undefined!,
				notify: (notification: INotification) => {
					showMessageCalls.push({ sev: notification.severity, message: notification.message });
					return new NoOpNotification();
				},
				info: (message: any) => {
					showMessageCalls.push({ sev: Severity.Info, message });
					return new NoOpNotification();
				},
				warn: (message: any) => {
					showMessageCalls.push({ sev: Severity.Warning, message });
					return new NoOpNotification();
				},
				error: (message: any) => {
					showMessageCalls.push({ sev: Severity.Error, message });
					return new NoOpNotification();
				},
				prompt(severity: Severity, message: string, choices: IPromptChoice[], options?: IPromptOptions) {
					throw new Error('not implemented');
				},
				status(message: string, options?: IStatusMessageOptions) {
					statusMessageCalls!.push(message);
					return {
						close: () => {
							statusMessageCallsDisposed!.push(message);
						}
					};
				},
				setFilter() {
					throw new Error('not implemented');
				},
				getFilter() {
					throw new Error('not implemented');
				},
				getFilters() {
					throw new Error('not implemented');
				},
				removeFilter() {
					throw new Error('not implemented');
				}
			};

			const resolver = new KeybindingResolver(items, [], () => { });

			return new TestKeybindingService(resolver, contextKeyService, commandService, notificationService);
		};
	});

	function kbItem(keybinding: number | number[], command: string | null, when?: ContextKeyExpression, repeat?: ContextKeyExpression): ResolvedKeybindingItem {
		return new ResolvedKeybindingItem(
			createUSLayoutResolvedKeybinding(keybinding, OS),
			command,
			null,
			when,
			true,
			null,
			false,
			false,
			repeat
		);
	}

	function toUsLabel(keybinding: number): string {
		return createUSLayoutResolvedKeybinding(keybinding, OS)!.getLabel()!;
	}

	suite('simple tests: single- and multi-chord keybindings are dispatched', () => {

		test('a single-chord keybinding is dispatched correctly; this test makes sure the dispatch in general works before we test empty-string/null command ID', () => {

			const key = KeyMod.CtrlCmd | KeyCode.KeyK;
			const kbService = createTestKeybindingService([
				kbItem(key, 'myCommand'),
			]);

			currentContextValue = createContext({});
			const shouldPreventDefault = kbService.testDispatch(key);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, ([{ commandId: 'myCommand', args: [null] }]));
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, []);
			assert.deepStrictEqual(statusMessageCallsDisposed, []);

			kbService.dispose();
		});

		test('a multi-chord keybinding is dispatched correctly', () => {

			const chord0 = KeyMod.CtrlCmd | KeyCode.KeyK;
			const chord1 = KeyMod.CtrlCmd | KeyCode.KeyI;
			const key = [chord0, chord1];
			const kbService = createTestKeybindingService([
				kbItem(key, 'myCommand'),
			]);

			currentContextValue = createContext({});

			let shouldPreventDefault = kbService.testDispatch(chord0);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));
			assert.deepStrictEqual(statusMessageCallsDisposed, []);

			shouldPreventDefault = kbService.testDispatch(chord1);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, ([{ commandId: 'myCommand', args: [null] }]));
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));
			assert.deepStrictEqual(statusMessageCallsDisposed, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));

			kbService.dispose();
		});
	});

	suite('keybindings with empty-string/null command ID', () => {

		test('a single-chord keybinding with an empty string command ID unbinds the keybinding (shouldPreventDefault = false)', () => {

			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, ''),
			]);

			// send Ctrl/Cmd + K
			currentContextValue = createContext({});
			const shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.deepStrictEqual(shouldPreventDefault, false);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, []);
			assert.deepStrictEqual(statusMessageCallsDisposed, []);

			kbService.dispose();
		});

		test('a single-chord keybinding with a null command ID unbinds the keybinding (shouldPreventDefault = false)', () => {

			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, null),
			]);

			// send Ctrl/Cmd + K
			currentContextValue = createContext({});
			const shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.deepStrictEqual(shouldPreventDefault, false);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, []);
			assert.deepStrictEqual(statusMessageCallsDisposed, []);

			kbService.dispose();
		});

		test('a multi-chord keybinding with an empty-string command ID keeps the keybinding (shouldPreventDefault = true)', () => {

			const chord0 = KeyMod.CtrlCmd | KeyCode.KeyK;
			const chord1 = KeyMod.CtrlCmd | KeyCode.KeyI;
			const key = [chord0, chord1];
			const kbService = createTestKeybindingService([
				kbItem(key, 'myCommand'),
				kbItem(key, ''),
			]);

			currentContextValue = createContext({});

			let shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));
			assert.deepStrictEqual(statusMessageCallsDisposed, []);

			shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyI);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`, `The key combination (${toUsLabel(chord0)}, ${toUsLabel(chord1)}) is not a command.`]));
			assert.deepStrictEqual(statusMessageCallsDisposed, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));

			kbService.dispose();
		});

		test('a multi-chord keybinding with a null command ID keeps the keybinding (shouldPreventDefault = true)', () => {

			const chord0 = KeyMod.CtrlCmd | KeyCode.KeyK;
			const chord1 = KeyMod.CtrlCmd | KeyCode.KeyI;
			const key = [chord0, chord1];
			const kbService = createTestKeybindingService([
				kbItem(key, 'myCommand'),
				kbItem(key, null),
			]);

			currentContextValue = createContext({});

			let shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));
			assert.deepStrictEqual(statusMessageCallsDisposed, []);

			shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyI);
			assert.deepStrictEqual(shouldPreventDefault, true);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`, `The key combination (${toUsLabel(chord0)}, ${toUsLabel(chord1)}) is not a command.`]));
			assert.deepStrictEqual(statusMessageCallsDisposed, ([`(${toUsLabel(chord0)}) was pressed. Waiting for second key of chord...`]));

			kbService.dispose();
		});

	});

	test('issue #16498: chord mode is quit for invalid chords', () => {

		const kbService = createTestKeybindingService([
			kbItem(KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyX), 'chordCommand'),
			kbItem(KeyCode.Backspace, 'simpleCommand'),
		]);

		// send Ctrl/Cmd + K
		let shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, []);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, [
			`(${toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK)}) was pressed. Waiting for second key of chord...`
		]);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		// send backspace
		shouldPreventDefault = kbService.testDispatch(KeyCode.Backspace);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, []);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, [
			`The key combination (${toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK)}, ${toUsLabel(KeyCode.Backspace)}) is not a command.`
		]);
		assert.deepStrictEqual(statusMessageCallsDisposed, [
			`(${toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK)}) was pressed. Waiting for second key of chord...`
		]);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		// send backspace
		shouldPreventDefault = kbService.testDispatch(KeyCode.Backspace);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, [{
			commandId: 'simpleCommand',
			args: [null]
		}]);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		kbService.dispose();
	});

	test('issue #16833: Keybinding service should not testDispatch on modifier keys', () => {

		const kbService = createTestKeybindingService([
			kbItem(KeyCode.Ctrl, 'nope'),
			kbItem(KeyCode.Meta, 'nope'),
			kbItem(KeyCode.Alt, 'nope'),
			kbItem(KeyCode.Shift, 'nope'),

			kbItem(KeyMod.CtrlCmd, 'nope'),
			kbItem(KeyMod.WinCtrl, 'nope'),
			kbItem(KeyMod.Alt, 'nope'),
			kbItem(KeyMod.Shift, 'nope'),
		]);

		function assertIsIgnored(keybinding: number): void {
			const shouldPreventDefault = kbService.testDispatch(keybinding);
			assert.strictEqual(shouldPreventDefault, false);
			assert.deepStrictEqual(executeCommandCalls, []);
			assert.deepStrictEqual(showMessageCalls, []);
			assert.deepStrictEqual(statusMessageCalls, []);
			assert.deepStrictEqual(statusMessageCallsDisposed, []);
			executeCommandCalls = [];
			showMessageCalls = [];
			statusMessageCalls = [];
			statusMessageCallsDisposed = [];
		}

		assertIsIgnored(KeyCode.Ctrl);
		assertIsIgnored(KeyCode.Meta);
		assertIsIgnored(KeyCode.Alt);
		assertIsIgnored(KeyCode.Shift);

		assertIsIgnored(KeyMod.CtrlCmd);
		assertIsIgnored(KeyMod.WinCtrl);
		assertIsIgnored(KeyMod.Alt);
		assertIsIgnored(KeyMod.Shift);

		kbService.dispose();
	});

	test('keybindings are not dispatched while an IME composition is in progress', () => {

		const kbService = createTestKeybindingService([
			kbItem(KeyCode.Enter, 'enterCommand'),
		]);

		// Enter commits the IME composition and belongs to the input method, not to the workbench.
		const shouldPreventDefaultWhileComposing = kbService.testDispatch(KeyCode.Enter, true);
		assert.deepStrictEqual(
			[shouldPreventDefaultWhileComposing, executeCommandCalls],
			[false, []]
		);

		// `softDispatch` must agree, otherwise callers that ask "will the workbench claim this key?"
		// prevent the default and then nobody handles the keystroke.
		assert.strictEqual(
			kbService.testSoftDispatch(KeyCode.Enter, true).kind,
			ResultKind.NoMatchingKb
		);

		// Once the composition has committed, the very same key runs the command as usual.
		const shouldPreventDefault = kbService.testDispatch(KeyCode.Enter, false);
		assert.deepStrictEqual(
			[shouldPreventDefault, executeCommandCalls],
			[true, [{ commandId: 'enterCommand', args: [null] }]]
		);
		assert.strictEqual(
			kbService.testSoftDispatch(KeyCode.Enter, false).kind,
			ResultKind.KbFound
		);

		kbService.dispose();
	});

	test('can trigger command that is sharing keybinding with chord', () => {

		const kbService = createTestKeybindingService([
			kbItem(KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyX), 'chordCommand'),
			kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'simpleCommand', ContextKeyExpr.has('key1')),
		]);


		// send Ctrl/Cmd + K
		currentContextValue = createContext({
			key1: true
		});
		let shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, [{
			commandId: 'simpleCommand',
			args: [null]
		}]);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		// send Ctrl/Cmd + K
		currentContextValue = createContext({});
		shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, []);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, [
			`(${toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK)}) was pressed. Waiting for second key of chord...`
		]);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		// send Ctrl/Cmd + X
		currentContextValue = createContext({});
		shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyX);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, [{
			commandId: 'chordCommand',
			args: [null]
		}]);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, [
			`(${toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK)}) was pressed. Waiting for second key of chord...`
		]);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		kbService.dispose();
	});

	test('cannot trigger chord if command is overwriting', () => {

		const kbService = createTestKeybindingService([
			kbItem(KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyX), 'chordCommand', ContextKeyExpr.has('key1')),
			kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'simpleCommand'),
		]);


		// send Ctrl/Cmd + K
		currentContextValue = createContext({});
		let shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, [{
			commandId: 'simpleCommand',
			args: [null]
		}]);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		// send Ctrl/Cmd + K
		currentContextValue = createContext({
			key1: true
		});
		shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
		assert.strictEqual(shouldPreventDefault, true);
		assert.deepStrictEqual(executeCommandCalls, [{
			commandId: 'simpleCommand',
			args: [null]
		}]);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		// send Ctrl/Cmd + X
		currentContextValue = createContext({
			key1: true
		});
		shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyX);
		assert.strictEqual(shouldPreventDefault, false);
		assert.deepStrictEqual(executeCommandCalls, []);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		kbService.dispose();
	});

	test('can have spying command', () => {

		const kbService = createTestKeybindingService([
			kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, '^simpleCommand'),
		]);

		// send Ctrl/Cmd + K
		currentContextValue = createContext({});
		const shouldPreventDefault = kbService.testDispatch(KeyMod.CtrlCmd | KeyCode.KeyK);
		assert.strictEqual(shouldPreventDefault, false);
		assert.deepStrictEqual(executeCommandCalls, [{
			commandId: 'simpleCommand',
			args: [null]
		}]);
		assert.deepStrictEqual(showMessageCalls, []);
		assert.deepStrictEqual(statusMessageCalls, []);
		assert.deepStrictEqual(statusMessageCallsDisposed, []);
		executeCommandCalls = [];
		showMessageCalls = [];
		statusMessageCalls = [];
		statusMessageCallsDisposed = [];

		kbService.dispose();
	});

	suite('keybindings that repeat, like tmux\'s `bind -r`', () => {

		const chord = KeyMod.CtrlCmd | KeyCode.KeyK;
		const repeat = ContextKeyExpr.not('suggestWidgetVisible');
		const userItem = (keybinding: number | number[], command: string) => new ResolvedKeybindingItem(createUSLayoutResolvedKeybinding(keybinding, OS), command, null, undefined, false, null, false);
		type Step = number | ((kbService: TestKeybindingService) => unknown);
		// Takes `steps`, keys to press or actions, with the keybindings of the Focus and Move commands of editor groups, Ctrl/Cmd+K
		// Ctrl/Cmd+arrow and Ctrl/Cmd+K arrow, and `overrides`, and returns the commands that ran.
		const press = async (steps: Step[], ...overrides: ResolvedKeybindingItem[]) => {
			const kbService = createTestKeybindingService([
				kbItem(KeyCode.LeftArrow, 'cursorLeft'),
				kbItem(KeyCode.RightArrow, 'cursorRight'),
				kbItem([chord, KeyMod.CtrlCmd | KeyCode.LeftArrow], 'focusLeft', undefined, repeat),
				kbItem([chord, KeyMod.CtrlCmd | KeyCode.RightArrow], 'focusRight', undefined, repeat),
				kbItem([chord, KeyCode.LeftArrow], 'moveLeft', undefined, repeat),
				kbItem([chord, KeyCode.RightArrow], 'moveRight', undefined, repeat),
				kbItem([chord, KeyCode.UpArrow], 'moveUp'),
				...overrides,
			]);
			currentContextValue ??= createContext({});
			for (const step of steps) {
				if (typeof step === 'number') {
					kbService.testDispatch(step);
				} else {
					await step(kbService);
				}
			}
			kbService.dispose();
			return executeCommandCalls.splice(0).map(call => call.commandId);
		};

		test('for a second, which each repeat restarts, the last chord alone runs a keybinding that repeats again, or another of the same chords before and modifiers, where this holds', async () => {
			// To the millisecond, without timers, which a busy renderer runs late.
			const at = (time: number) => (s: TestKeybindingService) => s.time = time;
			assert.deepStrictEqual({
				timing: await press([chord, KeyCode.RightArrow, KeyCode.LeftArrow, at(999), KeyCode.RightArrow, at(1998), KeyCode.LeftArrow, at(2998), KeyCode.RightArrow]),
				otherModifiers: await press([chord, KeyMod.CtrlCmd | KeyCode.RightArrow, KeyCode.LeftArrow]),
				doesNotRepeat: await press([chord, KeyCode.UpArrow, KeyCode.RightArrow]),
				doesNotHold: await press([chord, KeyCode.RightArrow, () => currentContextValue = createContext({ suggestWidgetVisible: true }), KeyCode.LeftArrow]),
			}, {
				timing: ['moveRight', 'moveLeft', 'moveRight', 'moveLeft', 'cursorRight'],
				otherModifiers: ['focusRight', 'cursorLeft'],
				doesNotRepeat: ['moveUp', 'cursorRight'],
				doesNotHold: ['moveRight', 'cursorLeft'],
			});
		});

		test('a keybinding of a user or an extension wins over a repeat, even one that starts a chord, and a keybinding that a user removed or added does not repeat', async () => {
			const extensionItem = new ResolvedKeybindingItem(createUSLayoutResolvedKeybinding(KeyMod.CtrlCmd | KeyCode.LeftArrow, OS), 'extensionCommand', null, undefined, true, 'publisher.extension', false);
			assert.deepStrictEqual({
				winners: await press(
					[chord, KeyCode.RightArrow, KeyCode.LeftArrow, KeyCode.KeyX, chord, KeyCode.RightArrow, KeyCode.RightArrow, chord, KeyMod.CtrlCmd | KeyCode.RightArrow, KeyMod.CtrlCmd | KeyCode.LeftArrow],
					userItem([KeyCode.LeftArrow, KeyCode.KeyX], 'userChord'), userItem(KeyCode.RightArrow, 'userRight'), extensionItem,
				),
				// A default that the user's keybinding of its alias's source gives it.
				alias: await press([chord, KeyCode.RightArrow, KeyCode.LeftArrow, KeyCode.KeyX], ...KeybindingResolver.applyAliases([], [userItem([KeyCode.LeftArrow, KeyCode.KeyX], 'source')], [{ command: 'alias', source: 'source', when: ContextKeyExpr.true() }]).overrides),
				userChords: await press([chord, KeyCode.RightArrow, KeyCode.LeftArrow, chord, KeyCode.DownArrow, KeyCode.RightArrow], userItem([chord, KeyCode.LeftArrow], '-moveLeft'), userItem([chord, KeyCode.DownArrow], 'moveDown')),
			}, {
				winners: ['moveRight', 'userChord', 'moveRight', 'userRight', 'focusRight', 'extensionCommand'],
				alias: ['moveRight', 'alias'],
				userChords: ['moveRight', 'cursorLeft', 'moveDown', 'cursorRight'],
			});
		});

		test('it starts when its keybinding is dispatched, before the command completes, soft dispatch resolves it as dispatch does, and any other dispatch ends it: a modifier that its keys do not hold, `shift shift`, a click, or a menu\'s key, which does not start it either', async () => {
			let soft: ResolutionResult | undefined;
			const ctrlCmd = KeyMod.CtrlCmd | (OS === OperatingSystem.Macintosh ? KeyCode.Meta : KeyCode.Ctrl);
			assert.deepStrictEqual({
				modifiers: await press([chord, KeyCode.RightArrow, KeyMod.Shift | KeyCode.Shift, KeyCode.LeftArrow, chord, KeyMod.CtrlCmd | KeyCode.RightArrow, ctrlCmd, KeyMod.CtrlCmd | KeyCode.LeftArrow]),
				shiftShift: await press([chord, KeyCode.RightArrow, s => s.testKeyUp(KeyCode.Shift), s => s.testKeyUp(KeyCode.Shift), KeyCode.RightArrow], kbItem(KeyChord(KeyMod.Shift | KeyCode.Shift, KeyMod.Shift | KeyCode.Shift), 'shiftShift')),
				// A click while the commands still wait, as for an extension to activate.
				click: await press([chord, KeyCode.RightArrow, KeyCode.LeftArrow, s => s.testCancelRepeat(), () => timeout(0), KeyCode.RightArrow]),
				menu: await press([chord, KeyCode.RightArrow, s => soft = s.testSoftDispatch(KeyCode.LeftArrow), KeyCode.LeftArrow, s => s.dispatchByUserSettingsLabel('left', null!), chord, s => s.dispatchByUserSettingsLabel('right', null!), KeyCode.LeftArrow]),
				soft: soft?.kind === ResultKind.KbFound && soft.commandId,
			}, {
				modifiers: ['moveRight', 'cursorLeft', 'focusRight', 'focusLeft'],
				shiftShift: ['moveRight', 'shiftShift', 'cursorRight'],
				click: ['moveRight', 'moveLeft', 'cursorRight'],
				menu: ['moveRight', 'moveLeft', 'cursorLeft', 'moveRight', 'cursorLeft'],
				soft: 'moveLeft',
			});
		});
	});
	suite('appendKeybinding', () => {
		test('appends keybinding label when command has a keybinding', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
			]);

			const result = kbService.appendKeybinding('My Label', 'myCommand');
			const expectedLabel = toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.strictEqual(result, `My Label (${expectedLabel})`);

			kbService.dispose();
		});

		test('returns only label when command has no keybinding', () => {
			const kbService = createTestKeybindingService([]);

			const result = kbService.appendKeybinding('My Label', 'myCommand');
			assert.strictEqual(result, 'My Label');

			kbService.dispose();
		});

		test('returns only label when commandId is null', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
			]);

			const result = kbService.appendKeybinding('My Label', null);
			assert.strictEqual(result, 'My Label');

			kbService.dispose();
		});

		test('returns only label when commandId is undefined', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
			]);

			const result = kbService.appendKeybinding('My Label', undefined);
			assert.strictEqual(result, 'My Label');

			kbService.dispose();
		});

		test('returns only label when commandId is empty string', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
			]);

			const result = kbService.appendKeybinding('My Label', '');
			assert.strictEqual(result, 'My Label');

			kbService.dispose();
		});

		test('appends keybinding for command with context when context matches', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand', ContextKeyExpr.has('key1')),
			]);

			currentContextValue = createContext({ key1: true });
			const result = kbService.appendKeybinding('My Label', 'myCommand');
			const expectedLabel = toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.strictEqual(result, `My Label (${expectedLabel})`);

			kbService.dispose();
		});

		test('returns only label when context does not match and enforceContextCheck is true', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand', ContextKeyExpr.has('key1')),
			]);

			currentContextValue = createContext({});
			const result = kbService.appendKeybinding('My Label', 'myCommand', undefined, true);
			assert.strictEqual(result, 'My Label');

			kbService.dispose();
		});

		test('appends keybinding when context does not match but enforceContextCheck is false', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand', ContextKeyExpr.has('key1')),
			]);

			currentContextValue = createContext({});
			const result = kbService.appendKeybinding('My Label', 'myCommand', undefined, false);
			const expectedLabel = toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.strictEqual(result, `My Label (${expectedLabel})`);

			kbService.dispose();
		});

		test('appends keybinding even when label is empty string', () => {
			const kbService = createTestKeybindingService([
				kbItem(KeyMod.CtrlCmd | KeyCode.KeyK, 'myCommand'),
			]);

			const result = kbService.appendKeybinding('', 'myCommand');
			const expectedLabel = toUsLabel(KeyMod.CtrlCmd | KeyCode.KeyK);
			assert.strictEqual(result, ` (${expectedLabel})`);

			kbService.dispose();
		});
	});
});
