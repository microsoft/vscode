/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, rejects, strictEqual } from 'assert';
import { SerializeAddon } from '@xterm/addon-serialize';
import pkg from '@xterm/headless';
import { createSandbox } from 'sinon';
import { Emitter, Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { isLinux } from '../../../../base/common/platform.js';
import { findExecutable } from '../../../../base/node/processes.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { PersistentTerminalProcess, PtyService, XtermSerializer } from '../../node/ptyService.js';
import { TerminalProcess } from '../../node/terminalProcess.js';

suite('XtermSerializer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const sandbox = createSandbox();

	teardown(() => sandbox.restore());

	function createSerializer(rawReviveBuffer?: string) {
		const loadAddon = sandbox.spy(pkg.Terminal.prototype, 'loadAddon');
		const serializer = new XtermSerializer(80, 30, 100, '6', undefined, 'test-nonce', rawReviveBuffer, new NullLogService());
		const terminal: pkg.Terminal = loadAddon.firstCall.thisValue;
		store.add(toDisposable(() => terminal.dispose()));
		return { serializer, terminal };
	}

	test('releases each replay addon without changing the serialized screen', async () => {
		const { serializer, terminal } = createSerializer();
		const dispose = sandbox.spy(SerializeAddon.prototype, 'dispose');
		await new Promise<void>(resolve => terminal.write('replay-ready', resolve));
		const results = [];
		for (let index = 0; index < 3; index++) {
			const replay = await serializer.generateReplayEvent();
			results.push({ disposed: dispose.callCount, screen: replay.events[0].data });
		}
		deepStrictEqual(results, [
			{ disposed: 1, screen: 'replay-ready' },
			{ disposed: 2, screen: 'replay-ready' },
			{ disposed: 3, screen: 'replay-ready' }
		]);
	});

	test('releases each addon when serialization throws on repeated attempts', async () => {
		const { serializer } = createSerializer();
		const dispose = sandbox.spy(SerializeAddon.prototype, 'dispose');
		const failure = new Error('Serialization failed');
		sandbox.stub(SerializeAddon.prototype, 'serialize').throws(failure);
		const disposalCounts = [];
		for (let index = 0; index < 3; index++) {
			await rejects(serializer.generateReplayEvent(), error => error === failure);
			disposalCounts.push(dispose.callCount);
		}
		deepStrictEqual(disposalCounts, [1, 2, 3]);
	});

	test('releases the addon when reusing a saved screen', async () => {
		const { serializer } = createSerializer('saved screen');
		const dispose = sandbox.spy(SerializeAddon.prototype, 'dispose');
		const serialize = sandbox.spy(SerializeAddon.prototype, 'serialize');
		const replay = await serializer.generateReplayEvent(true, true);
		deepStrictEqual({ disposed: dispose.callCount, serialized: serialize.callCount, screen: replay.events[0].data }, { disposed: 1, serialized: 0, screen: 'saved screen' });
	});
});

suite('PersistentTerminalProcess', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const sandbox = createSandbox();
	teardown(() => sandbox.restore());

	test('a disconnected terminal drains to scrollback and hands output back to the new renderer in order', async () => {
		const data = store.add(new Emitter<string>());
		const acks: number[] = [];
		const process = upcastPartial<TerminalProcess>({
			onProcessData: data.event, onProcessReady: Event.None, onProcessExit: Event.None, onDidChangeProperty: Event.None,
			start: async () => undefined, resize: () => { }, getWindowsPty: () => undefined,
			clearUnacknowledgedChars: () => { }, acknowledgeDataEvent: count => acks.push(count)
		});
		const loadAddon = sandbox.spy(pkg.Terminal.prototype, 'loadAddon');
		const pty = store.add(new PersistentTerminalProcess(1, process, 'workspace', 'workspace', true, 80, 24, {
			env: {}, executableEnv: {}, options: {
				shellIntegration: { enabled: false, suggestEnabled: false, nonce: '' },
				windowsUseConptyDll: false, environmentVariableCollections: undefined, workspaceFolder: undefined, isScreenReaderOptimized: false
			}
		}, '6', { graceTime: 60000, shortGraceTime: 6000, scrollback: 100 }, new NullLogService(), undefined, undefined));
		const terminal: pkg.Terminal = loadAddon.firstCall.thisValue;
		store.add(toDisposable(() => terminal.dispose()));
		const events: string[] = [];
		store.add(pty.onProcessData(value => events.push(value)));
		store.add(pty.onProcessReplay(event => events.push(`replay: ${event.events.map(e => e.data).join('')}`)));
		const write = (value: string) => {
			data.fire(value);
			pty.resize(80, 24); // Flush the PTY's data buffer.
		};

		await pty.start(1);
		pty.releaseRemoteConnection(2);
		write('live ');
		pty.releaseRemoteConnection(1);
		write('offline');
		const acksBeforeParsing = [...acks];
		await new Promise<void>(resolve => terminal.write('', resolve));
		pty.acknowledgeDataEvent(11, 1);

		const reattached = pty.start(2);
		write('during replay');
		await reattached;
		pty.releaseRemoteConnection(1);
		write('live again');
		pty.acknowledgeDataEvent(12, 1);
		pty.acknowledgeDataEvent(13, 2);

		deepStrictEqual({ events, acksBeforeParsing, acks }, {
			events: ['live ', 'replay: live offline', 'during replay', 'live again'],
			acksBeforeParsing: [],
			acks: [7, 13]
		});
	});
});

suite('PtyService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('preserves the original drive path when wslpath is unavailable', async function () {
		if (!isLinux || await findExecutable('wslpath')) {
			this.skip();
		}
		const service = store.add(new PtyService(new NullLogService(), upcastPartial<IProductService>({}), { graceTime: 60000, shortGraceTime: 6000, scrollback: 100 }, 0));
		const original = 'c:/two words.txt';
		strictEqual(await service.getWslPath(original, 'win-to-unix'), original);
	});

	test('attachToProcess only attaches when the expected pid matches', async () => {
		const service = store.add(new PtyService(new NullLogService(), upcastPartial<IProductService>({}), { graceTime: 60000, shortGraceTime: 6000, scrollback: 100 }, 0));
		let attachCount = 0;
		// Stand in for a running persistent process to avoid spawning a pty
		const ptys: Map<number, { pid: number; attach(): Promise<void>; shutdown(): void }> = Reflect.get(service, '_ptys');
		ptys.set(1, { pid: 1234, attach: async () => { attachCount++; }, shutdown: () => { } });

		async function attach(pid?: number): Promise<string> {
			try {
				await service.attachToProcess(1, pid);
				return 'attached';
			} catch {
				return 'rejected';
			}
		}
		const results = { otherPid: await attach(4321), samePid: await attach(1234), noPid: await attach() };

		deepStrictEqual({ ...results, attachCount }, { otherPid: 'rejected', samePid: 'attached', noPid: 'attached', attachCount: 2 });
	});
});
