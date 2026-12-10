/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IWindowStackFrame, IWindowStacksHost, WindowStacks } from '../../electron-main/windowStacks.js';

interface ITestWindow {
	readonly id: number;
	readonly agents?: boolean;
}

/**
 * Records what the stacks do to the windows, and keeps each window's frame: windows start at `x = y = id * 10`.
 */
class TestHost implements IWindowStacksHost<ITestWindow> {

	readonly log: string[] = [];
	private readonly frames = new Map<number, IWindowStackFrame>();

	getFrame(window: ITestWindow): IWindowStackFrame {
		return this.frames.get(window.id) ?? { bounds: { x: window.id * 10, y: window.id * 10, width: 800, height: 600 }, maximized: false, fullScreen: false };
	}

	show(window: ITestWindow, frame: IWindowStackFrame | undefined, focus: boolean): void {
		if (frame) {
			this.frames.set(window.id, frame);
		}

		const bounds = this.getFrame(window).bounds;
		this.log.push(`show ${window.id} at ${bounds.x},${bounds.y}${focus ? ' focus' : ''}`);
	}

	hide(window: ITestWindow): void {
		this.log.push(`hide ${window.id}`);
	}

	describe(window: ITestWindow) {
		return { kind: window.agents ? 'agents' as const : 'editor' as const, label: `w${window.id}` };
	}
}

suite('WindowStacks', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const agents: ITestWindow = { id: 1, agents: true };
	const a: ITestWindow = { id: 2 };
	const b: ITestWindow = { id: 3 };
	const c: ITestWindow = { id: 4 };

	function createStacks(): { stacks: WindowStacks<ITestWindow>; host: TestHost } {
		const host = new TestHost();
		return { stacks: store.add(new WindowStacks(host)), host };
	}

	/** Which windows each stack's bar lists, the shown one marked with `*`, and where the Agents window is, if open. */
	function describeStack(stacks: WindowStacks<ITestWindow>, window: ITestWindow): string {
		const stack = stacks.getStack(window, stacks.isStacked(agents) ? agents : undefined);
		if (!stack) {
			return 'none';
		}

		const windows = stack.windows.map(entry => `${entry.label}${entry.active ? '*' : ''}`).join(' ');
		const agentsEntry = stack.agents ? `agents${stack.agents.active ? '*' : ''}${stack.agents.inStack ? '' : ' (elsewhere)'}` : 'no agents';

		return `${agentsEntry} | ${windows}`;
	}

	test('a window that opens joins the stack and hides the window that showed, which shows again in its frame when selected', () => {
		const { stacks, host } = createStacks();

		stacks.add(agents, undefined);
		stacks.add(a, agents);
		const stackAfterAdd = describeStack(stacks, agents);

		stacks.reveal(agents, true);

		assert.deepStrictEqual({
			stackAfterAdd,
			stackAfterReveal: describeStack(stacks, a),
			hidden: [stacks.isHidden(agents), stacks.isHidden(a)],
			log: host.log
		}, {
			stackAfterAdd: 'agents | w2*',
			stackAfterReveal: 'agents* | w2',
			hidden: [false, true],
			log: ['hide 1', 'show 1 at 20,20 focus', 'hide 2']
		});
	});

	test('closing the window that shows shows the window that showed before it, in its frame, unless quitting', () => {
		const { stacks, host } = createStacks();

		stacks.add(a, undefined);
		stacks.add(b, a);
		stacks.add(c, b);
		stacks.reveal(a); // c showed before a
		host.log.length = 0;

		stacks.willClose(a);
		stacks.remove(a, true);
		const afterClose = describeStack(stacks, b);

		stacks.willClose(c);
		stacks.remove(c, false);

		assert.deepStrictEqual({ afterClose, afterQuit: describeStack(stacks, b), log: host.log }, {
			afterClose: 'no agents | w3 w4*',
			afterQuit: 'no agents | w3',
			log: ['show 4 at 40,40 focus']
		});
	});

	test('a window moved into a new window leaves the next window showing in place, and can move back before another window', () => {
		const { stacks, host } = createStacks();

		stacks.add(agents, undefined);
		stacks.add(a, agents);
		stacks.add(b, a);
		host.log.length = 0;

		stacks.moveToNewStack(b);
		const afterMoveOut = [describeStack(stacks, a), describeStack(stacks, b)];

		stacks.moveToStack(b, a, 0);

		assert.deepStrictEqual({ afterMoveOut, afterMoveBack: describeStack(stacks, a), log: host.log }, {
			afterMoveOut: ['agents | w2*', 'agents (elsewhere) | w3*'],
			afterMoveBack: 'agents | w3* w2',
			log: [
				'show 2 at 30,30', // a takes the frame of the stack, which was b's
				'show 3 at 60,60 focus', // b moves beside it
				'show 3 at 30,30 focus', // and back into the frame of the stack
				'hide 2'
			]
		});
	});

	test('the Agents window moves into the stack it is selected in', () => {
		const { stacks } = createStacks();

		stacks.add(agents, undefined);
		stacks.add(a, agents);
		stacks.moveToNewStack(a);
		stacks.moveToStack(agents, a);

		assert.deepStrictEqual(describeStack(stacks, a), 'agents* | w2');
	});

	test('moving a window within its stack only reorders the bar', () => {
		const { stacks, host } = createStacks();

		stacks.add(a, undefined);
		stacks.add(b, a);
		stacks.add(c, b);
		host.log.length = 0;

		stacks.moveToStack(c, a, 0);

		assert.deepStrictEqual({ stack: describeStack(stacks, a), log: host.log }, { stack: 'no agents | w4* w2 w3', log: [] });
	});

	test('turning stacks off shows every window apart from the others', () => {
		const { stacks, host } = createStacks();

		stacks.add(a, undefined);
		stacks.add(b, a);
		stacks.add(c, b);
		host.log.length = 0;

		stacks.unstackAll();

		assert.deepStrictEqual({ stacked: [a, b, c].map(window => stacks.isStacked(window)), log: host.log }, {
			stacked: [false, false, false],
			log: ['show 2 at 70,70', 'show 3 at 100,100'] // apart from c, which showed at 40,40
		});
	});
});
