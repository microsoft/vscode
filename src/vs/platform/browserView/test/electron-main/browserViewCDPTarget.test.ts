/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CDPTargetInfo, ICDPConnection } from '../../common/cdp/types.js';
import type { BrowserView } from '../../electron-main/browserView.js';
import type { BrowserViewDebugger } from '../../electron-main/browserViewDebugger.js';
import type { BrowserSession } from '../../electron-main/browserSession.js';
import { BrowserViewCDPTarget } from '../../electron-main/browserViewCDPTarget.js';

function targetInfo(targetId: string, type = 'page'): CDPTargetInfo {
	return { targetId, type, title: '', url: '', attached: false, canAccessOpener: false };
}

class TestSession extends Disposable implements ICDPConnection {
	private readonly closed = this._register(new Emitter<void>());
	readonly onClose = this.closed.event;
	readonly onEvent = Event.None;
	private isDisposed = false;

	constructor(readonly sessionId: string, readonly targetId: string) {
		super();
	}

	async sendCommand(): Promise<object> { return {}; }

	override dispose(): void {
		if (!this.isDisposed) {
			this.isDisposed = true;
			this.closed.fire();
		}
		super.dispose();
	}
}

suite('BrowserViewCDPTarget', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createTarget(attachToTarget?: (targetId: string) => Promise<ICDPConnection>) {
		const discovered = disposables.add(new Emitter<CDPTargetInfo>());
		const destroyed = disposables.add(new Emitter<string>());
		const knownTargets = new Map([
			['worker', targetInfo('worker', 'worker')],
			['iframe', targetInfo('iframe', 'iframe')],
		]);
		let sessionCount = 0;
		const debuggerInstance = new class extends mock<BrowserViewDebugger>() {
			override readonly targetId = 'page';
			override readonly onTargetDiscovered = discovered.event;
			override readonly onTargetDestroyed = destroyed.event;
			override readonly onTargetInfoChanged = Event.None;
			override get knownTargets() { return knownTargets; }
			override async attachToTarget(targetId: string): Promise<ICDPConnection> {
				if (attachToTarget) {
					return attachToTarget(targetId);
				}
				return disposables.add(new TestSession(`session-${++sessionCount}`, targetId));
			}
		};
		const view = new class extends mock<BrowserView>() {
			override readonly id = 'view';
			override readonly debugger = debuggerInstance;
			override readonly session = new class extends mock<BrowserSession>() {
				override readonly id = 'context';
			};
		};
		const page = disposables.add(new BrowserViewCDPTarget(view, targetInfo('page')));
		return { page, discovered, destroyed };
	}

	test('owns known and discovered sub-targets only on the page', () => {
		const { page, discovered } = createTarget();
		const added: string[] = [];
		disposables.add(page.onDidAddSubTarget(target => added.push(target.targetInfo.targetId)));
		discovered.fire(targetInfo('new-worker', 'worker'));
		discovered.fire(targetInfo('new-worker', 'worker'));
		assert.deepStrictEqual({
			targets: [...page.subTargets].map(target => [target.targetInfo.targetId, [...target.subTargets].length]),
			added,
		}, { targets: [['worker', 0], ['iframe', 0], ['new-worker', 0]], added: ['new-worker'] });
	});

	test('disposes sub-targets and their sessions before page sessions and closure', async () => {
		const { page } = createTarget();
		const closed: string[] = [];
		for (const target of [...page.subTargets, page]) {
			const id = target.targetInfo.targetId;
			const explicit = await target.attach();
			const auto = disposables.add(new TestSession(`auto-${id}`, id));
			target.notifySessionCreated(auto, false);
			disposables.add(explicit.onClose(() => closed.push(`${id}:explicit`)));
			disposables.add(auto.onClose(() => closed.push(`${id}:auto`)));
			disposables.add(target.onClose(() => closed.push(`${id}:target`)));
		}
		page.dispose();
		page.dispose();
		assert.deepStrictEqual({ closed, subTargets: [...page.subTargets], sessions: page.sessions.size }, {
			closed: [
				'worker:explicit', 'worker:auto', 'worker:target',
				'iframe:explicit', 'iframe:auto', 'iframe:target',
				'page:explicit', 'page:auto', 'page:target',
			],
			subTargets: [], sessions: 0,
		});
	});

	test('does not add sub-targets during or after disposal', () => {
		const { page, discovered } = createTarget();
		const added: string[] = [];
		disposables.add(page.onDidAddSubTarget(target => added.push(target.targetInfo.targetId)));
		disposables.add([...page.subTargets][0].onClose(() => discovered.fire(targetInfo('during', 'worker'))));
		page.dispose();
		discovered.fire(targetInfo('after', 'worker'));
		assert.deepStrictEqual({ added, subTargets: [...page.subTargets], watching: discovered.hasListeners() }, {
			added: [], subTargets: [], watching: false,
		});
	});

	test('removes a destroyed sub-target and permits rediscovery of its id', async () => {
		const { page, discovered, destroyed } = createTarget();
		const worker = [...page.subTargets][0];
		const session = await worker.attach();
		const closed: string[] = [];
		disposables.add(session.onClose(() => closed.push('session')));
		disposables.add(worker.onClose(() => closed.push('target')));
		destroyed.fire('worker');
		const remaining = [...page.subTargets].map(target => target.targetInfo.targetId);
		discovered.fire(targetInfo('worker', 'worker'));
		assert.deepStrictEqual({
			closed, remaining,
			restored: [...page.subTargets].map(target => target.targetInfo.targetId),
			replaced: [...page.subTargets].find(target => target.targetInfo.targetId === 'worker') !== worker,
		}, { closed: ['session', 'target'], remaining: ['iframe'], restored: ['iframe', 'worker'], replaced: true });
	});

	test('disposes a session that finishes attaching after the target is disposed', async () => {
		const pending = new DeferredPromise<ICDPConnection>();
		const { page } = createTarget(() => pending.p);
		const created: string[] = [];
		disposables.add(page.onSessionCreated(({ session }) => created.push(session.sessionId)));
		const attach = page.attach();
		page.dispose();
		const session = disposables.add(new TestSession('late', 'page'));
		let closed = false;
		disposables.add(session.onClose(() => closed = true));
		pending.complete(session);
		await assert.rejects(attach, /Target closed while attaching/);
		assert.deepStrictEqual({ closed, created, sessions: page.sessions.size }, { closed: true, created: [], sessions: 0 });
	});
});
