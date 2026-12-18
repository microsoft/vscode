/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { Context } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { CALLSTACK_DOWN_ID, CALLSTACK_UP_ID, STEP_INTO_ID } from '../../browser/debugCommands.js';
import { CONTEXT_DEBUG_STATE, CONTEXT_IN_DEBUG_MODE, IDebugService, IStackFrame, IThread, IViewModel } from '../../common/debug.js';

suite('Debug - Call Stack Commands', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('Step Into leaves F11 available without a debugger but keeps it between steps', () => {
		const when = KeybindingsRegistry.getDefaultKeybindings().find(rule => rule.command === STEP_INTO_ID)?.when;
		assert.ok(when);

		const matches = (state: string, inDebugMode: boolean) => {
			const context = new Context(0, null);
			context.setValue(CONTEXT_DEBUG_STATE.key, state);
			context.setValue(CONTEXT_IN_DEBUG_MODE.key, inDebugMode);
			return when.evaluate(context);
		};

		assert.deepStrictEqual({
			unbound: when.evaluate(new Context(0, null)),
			inactive: matches('inactive', false),
			initializing: matches('initializing', true),
			stopped: matches('stopped', true),
			running: matches('running', true),
		}, { unbound: false, inactive: false, initializing: true, stopped: true, running: true });
	});

	test('Up and Down traverse deemphasized frames and skip label frames', async () => {
		const frames: IStackFrame[] = [];
		const thread = upcastPartial<IThread>({ getCallStack: () => frames });
		const createFrame = (frameId: number, presentationHint: IStackFrame['presentationHint']) => upcastPartial<IStackFrame>({
			frameId,
			presentationHint,
			thread
		});
		const top = createFrame(1, 'normal');
		const library = createFrame(2, 'subtle');
		const label = createFrame(3, 'label');
		const bottom = createFrame(4, 'normal');
		frames.push(top, library, label, bottom);

		let focusedStackFrame: IStackFrame | undefined = top;
		const focusedFrames: IStackFrame[] = [];
		const viewModel = upcastPartial<IViewModel>({
			get focusedStackFrame() { return focusedStackFrame; }
		});
		const debugService = upcastPartial<IDebugService>({
			getViewModel: () => viewModel,
			focusStackFrame: frame => {
				if (frame) {
					focusedFrames.push(frame);
					focusedStackFrame = frame;
				}
				return Promise.resolve();
			}
		});
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDebugService, debugService);

		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(CALLSTACK_DOWN_ID)!.handler(accessor));
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(CALLSTACK_DOWN_ID)!.handler(accessor));
		focusedStackFrame = bottom;
		await instantiationService.invokeFunction(accessor => CommandsRegistry.getCommand(CALLSTACK_UP_ID)!.handler(accessor));

		assert.deepStrictEqual(focusedFrames, [library, bottom, library]);
	});
});
