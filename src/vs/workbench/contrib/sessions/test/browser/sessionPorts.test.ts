/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { autorun, constObservable, IReader, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CHAT_SUBAGENT_RESOURCE_QUERY_PARAM } from '../../../../../platform/agentHost/common/agentHostSessionIdentity.js';
import { IChatWidget, IChatWidgetService } from '../../../chat/browser/chat.js';
import { FocusedChatSessionPortsService, SessionPortsService } from '../../browser/sessionPorts/sessionPortsService.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsProvider, parseSessionPort, SessionPortOperationResult, SessionPortsState } from '../../common/sessionPorts.js';

class TestSessionPorts implements ISessionPorts {
	readonly state = observableValue<SessionPortsState>(this, { kind: 'loading' });
	readonly busy = constObservable(false);

	constructor(readonly id: string, private readonly _calls: string[]) { }

	refresh(): void {
		this._calls.push(`refresh ${this.id}`);
	}

	forwardPort(): Promise<SessionPortOperationResult<ISessionPortItem>> {
		throw new Error('Not implemented');
	}

	stopForwardingPort(): Promise<SessionPortOperationResult<void>> {
		throw new Error('Not implemented');
	}
}

/** A provider that knows the ports of the sessions in its map. */
function testProvider(portsBySession: ReadonlyMap<URI, ISessionPorts>): ISessionPortsProvider {
	const byResource = new Map([...portsBySession].map(([resource, ports]) => [resource.toString(), ports]));
	return { getPorts: (resource: URI, _reader: IReader) => byResource.get(resource.toString()) };
}

suite('SessionPortsService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the ports once each time a session opens, from the first provider that has them', () => {
		const calls: string[] = [];
		const machineA = new TestSessionPorts('machine-a', calls);
		const machineB = new TestSessionPorts('machine-b', calls);
		const [first, second, third] = ['first', 'second', 'third'].map(name => URI.from({ scheme: 'test-session', path: `/${name}` }));
		const current = observableValue<URI | undefined>('current', undefined);
		const service = store.add(new SessionPortsService(current));
		const preferred = service.registerProvider(testProvider(new Map([[first, machineA], [second, machineA]])));
		store.add(service.registerProvider(testProvider(new Map([[first, machineB], [third, machineB]]))));
		const step = (resource: URI | undefined) => {
			current.set(resource, undefined);
			return { calls: calls.splice(0), current: service.current.get()?.id };
		};

		const noSession = step(undefined);
		const opened = step(first);
		const unchanged = step(URI.parse(first.toString()));
		const sameMachine = step(second);
		const otherMachine = step(third);
		const reopened = step(first);
		preferred.dispose();
		const fallback = { calls: calls.splice(0), current: service.current.get()?.id };
		const noPorts = step(second);
		const closed = step(undefined);

		assert.deepStrictEqual({ noSession, opened, unchanged, sameMachine, otherMachine, reopened, fallback, noPorts, closed }, {
			noSession: { calls: [], current: undefined },
			opened: { calls: ['refresh machine-a'], current: 'machine-a' },
			unchanged: { calls: [], current: 'machine-a' },
			sameMachine: { calls: ['refresh machine-a'], current: 'machine-a' },
			otherMachine: { calls: ['refresh machine-b'], current: 'machine-b' },
			reopened: { calls: ['refresh machine-a'], current: 'machine-a' },
			fallback: { calls: ['refresh machine-b'], current: 'machine-b' },
			noPorts: { calls: [], current: undefined },
			closed: { calls: [], current: undefined },
		});
	});

	test('in an editor window, follows the session of the chat that last had focus', () => {
		const calls: string[] = [];
		const sandbox = new TestSessionPorts('sandbox', calls);
		const [sandboxChat, localChat] = ['sandbox-chat', 'local-chat'].map(name => URI.from({ scheme: 'test-session', path: `/${name}` }));
		const focusedSessionChanged = store.add(new Emitter<void>());
		let focused: URI | undefined;
		const chatWidgetService = upcastPartial<IChatWidgetService>({
			get lastFocusedWidget() {
				const sessionResource = focused;
				return sessionResource && upcastPartial<IChatWidget>({ viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource }) });
			},
			onDidChangeFocusedSession: focusedSessionChanged.event,
		});
		const service = store.add(new FocusedChatSessionPortsService(chatWidgetService));
		store.add(service.registerProvider(testProvider(new Map([[sandboxChat, sandbox]]))));
		const focus = (resource: URI | undefined) => {
			focused = resource;
			focusedSessionChanged.fire();
			return { calls: calls.splice(0), current: service.current.get()?.id };
		};

		const initial = { calls: calls.splice(0), current: service.current.get()?.id };
		const opened = focus(sandboxChat);
		const sameSession = focus(URI.parse(sandboxChat.toString()));
		const subagent = focus(sandboxChat.with({ query: `${CHAT_SUBAGENT_RESOURCE_QUERY_PARAM}=${encodeURIComponent('test-subagent:/child')}` }));
		const otherChat = focus(localChat);
		const back = focus(sandboxChat);
		const removed = focus(undefined);

		assert.deepStrictEqual({ initial, opened, sameSession, subagent, otherChat, back, removed }, {
			initial: { calls: [], current: undefined },
			opened: { calls: ['refresh sandbox'], current: 'sandbox' },
			sameSession: { calls: [], current: 'sandbox' },
			subagent: { calls: [], current: 'sandbox' },
			otherChat: { calls: [], current: undefined },
			back: { calls: ['refresh sandbox'], current: 'sandbox' },
			removed: { calls: [], current: undefined },
		});
	});

	test('exposes the current session resource independently of shared machine ports', () => {
		const current = observableValue<URI | undefined>('current', undefined);
		const service = store.add(new SessionPortsService(current));
		const first = URI.from({ scheme: 'test-session', path: '/first' });
		const second = URI.from({ scheme: 'test-session', path: '/second' });
		const observed: (string | undefined)[] = [];
		store.add(autorun(reader => observed.push(service.currentSessionResource.read(reader)?.toString())));

		current.set(first, undefined);
		current.set(second, undefined);

		assert.deepStrictEqual(observed, [undefined, first.toString(), second.toString()]);
	});

	test('parses a port that can be forwarded', () => {
		const values = ['3030', ' 80 ', '1', '65535', '0', '65536', '-1', '30.5', '1e3', '080x', ''];
		assert.deepStrictEqual(values.map(value => parseSessionPort(value)), [3030, 80, 1, 65535, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
	});
});
