/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, rejects, strictEqual } from 'assert';
import { SerializeAddon } from '@xterm/addon-serialize';
import pkg from '@xterm/headless';
import { createSandbox } from 'sinon';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { isLinux } from '../../../../base/common/platform.js';
import { findExecutable } from '../../../../base/node/processes.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IProductService } from '../../../product/common/productService.js';
import { PtyService, XtermSerializer } from '../../node/ptyService.js';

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

	function createOverlappingTerminals() {
		const service = store.add(new PtyService(new NullLogService(), upcastPartial<IProductService>({}), { graceTime: 60000, shortGraceTime: 6000, scrollback: 100 }, 0));
		// Stand in for terminals 2 and 3 revived as 1 and 2 after a pty host restart.
		const ptys: Map<number, { workspaceId: string; terminalSessionId: string; isPendingRevival: boolean; attach(): Promise<void>; shutdown(): void }> = Reflect.get(service, '_ptys');
		const mappings: Map<string, number> = Reflect.get(service, '_revivedPtyIdMap');
		for (const id of [1, 2]) {
			ptys.set(id, { workspaceId: 'workspace', terminalSessionId: 'session-' + id, isPendingRevival: true, attach: async () => { }, shutdown: () => { } });
			mappings.set('workspace-' + (id + 1), id);
		}
		return { service, ptys };
	}

	test('a crash before saving the new editor ID reconnects to the surviving shell', async () => {
		const { service, ptys } = createOverlappingTerminals();
		const restore = () => service.resolveTerminalEditor('workspace', 3, 'session-2');
		deepStrictEqual(await restore(), { id: 2, isRevived: true });
		await service.attachToProcess(2);
		ptys.get(2)!.isPendingRevival = false;
		deepStrictEqual(await restore(), { id: 2, isRevived: false });
		deepStrictEqual(await service.resolveTerminalEditor('workspace', 3), { id: 2, isRevived: false });
	});

	test('a partially restored editor keeps its current ID on a second reload', async () => {
		const { service, ptys } = createOverlappingTerminals();
		await service.attachToProcess(2);
		ptys.get(2)!.isPendingRevival = false;
		// The newly saved editor and the unopened editor both refer to numeric ID 2.
		deepStrictEqual(await service.resolveTerminalEditor('workspace', 2, 'session-2'), { id: 2, isRevived: false });
		deepStrictEqual(await service.resolveTerminalEditor('workspace', 2, 'session-1'), { id: 1, isRevived: true });
		deepStrictEqual(await service.resolveTerminalEditor('workspace', 2), { id: 1, isRevived: true });
	});

	test('a missing session or another workspace cannot fall back to a reused ID', async () => {
		const { service } = createOverlappingTerminals();
		strictEqual(await service.resolveTerminalEditor('workspace', 2, 'expired'), undefined);
		strictEqual(await service.resolveTerminalEditor('other', 2, 'session-2'), undefined);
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
