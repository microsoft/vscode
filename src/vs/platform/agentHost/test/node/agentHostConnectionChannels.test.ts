/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AgentHostChannelSubscription, agentHostStateChannelPolicy } from '../../common/agentHostChannel.js';
import { AgentHostChannelScheduler } from '../../common/agentHostChannelDelivery.js';
import { AgentHostTcpBudget } from '../../common/agentHostTcpConnection.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { TerminalClaimKind, TerminalLifecycleStatus } from '../../common/state/protocol/channels-terminal/state.js';
import { isJsonRpcNotification, type IStateSnapshot, type JsonRpcNotification } from '../../common/state/sessionProtocol.js';
import { parseProtocolMessage, type IProtocolTransport } from '../../common/state/sessionTransport.js';
import type { ChannelReceiveLimits } from '../../common/state/protocol/common/state.js';
import { AgentHostConnectionChannels, type IChannelBacklogChange, type IChannelBacklogThresholds } from '../../node/agentHostConnectionChannels.js';

suite('AgentHostConnectionChannels', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const channel = 'agenthost-terminal://test/backlog';
	const testThresholds: IChannelBacklogThresholds = { highBytes: 4000, lowBytes: 1500, highMessages: 1000, lowMessages: 1000 };

	interface ISetupOptions {
		/** Backlog thresholds, or `undefined` for the production defaults. */
		readonly thresholds: IChannelBacklogThresholds | undefined;
		readonly limits?: ChannelReceiveLimits;
		readonly messages?: number;
	}

	/** Serves a state channel to a client that withholds credit for actions until {@link release} is called. */
	function setup({ thresholds, limits = { windowBytes: 2048, maxFrameBytes: 1024 }, messages = 6 }: ISetupOptions) {
		const route: { toClient?: (message: JsonRpcNotification) => void; toHost?: (message: JsonRpcNotification) => void } = {};
		const transport = (deliver: () => ((message: JsonRpcNotification) => void) | undefined): IProtocolTransport => ({
			onMessage: Event.None,
			onClose: Event.None,
			dispose() { },
			send(message) {
				const parsed = parseProtocolMessage(JSON.stringify(message));
				if (isJsonRpcNotification(parsed)) {
					deliver()?.(parsed);
				}
			},
		});
		const channels = store.add(new AgentHostConnectionChannels(transport(() => route.toClient), new AgentHostTcpBudget(1), () => 0,
			new NullLogService(), NullTelemetryService, thresholds));
		const changes: IChannelBacklogChange[] = [];
		store.add(channels.onDidChangeBacklog(change => changes.push(change)));

		const credit = new DeferredPromise<void>();
		const clientErrors: string[] = [];
		const clientTransport = transport(() => route.toHost);
		const clientScheduler = store.add(new AgentHostChannelScheduler(clientTransport, error => clientErrors.push(error.message)));
		const client = store.add(new AgentHostChannelSubscription(channel, { clientReceive: limits, hostReceive: limits }, false, clientTransport,
			clientScheduler, agentHostStateChannelPolicy, message => message.method === 'action' ? credit.p : undefined, error => clientErrors.push(error.message)));
		route.toClient = message => clientScheduler.acceptMessage(message);
		route.toHost = message => channels.acceptMessage(message);

		let snapshot: IStateSnapshot = { resource: channel, state: {}, fromSeq: 0 };
		const subscribe = () => channels.respond({ jsonrpc: '2.0', id: 1, result: null }, [{ channel, flowControl: { clientReceive: limits, hostReceive: limits } }]);
		channels.serveState(channel, () => snapshot, () => { });
		subscribe();
		for (let serverSeq = 1; serverSeq <= messages; serverSeq++) {
			channels.send({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq, action: { type: ActionType.TerminalData, data: 'x'.repeat(600) } } });
		}
		const resubscribe = (next: IStateSnapshot) => {
			snapshot = next;
			subscribe();
		};
		return { channels, client, changes, clientErrors, resubscribe, release: () => credit.complete() };
	}

	test('reports a backlog when the peer withholds credit and again once it catches up', async () => {
		const { channels, changes, clientErrors, release } = setup({ thresholds: testThresholds });
		const whileWithheld = [...changes];

		const caughtUp = Event.toPromise(Event.filter(channels.onDidChangeBacklog, change => !change.backlogged));
		release();
		await caughtUp;

		assert.deepStrictEqual({ whileWithheld, changes, clientErrors }, {
			whileWithheld: [{ channel, backlogged: true }],
			changes: [{ channel, backlogged: true }, { channel, backlogged: false }],
			clientErrors: [],
		});
	});

	test('reports a backlog of many small messages before the send queue fills', async () => {
		// Frames smaller than one message keep queued terminal data from coalescing, so the
		// queued message count, not bytes, reaches its limit first.
		const { channels, changes, clientErrors, release } = setup({ thresholds: undefined, messages: 600 });
		const whileWithheld = [...changes];

		const caughtUp = Event.toPromise(Event.filter(channels.onDidChangeBacklog, change => !change.backlogged));
		release();
		await caughtUp;

		assert.deepStrictEqual({ whileWithheld, changes, clientErrors }, {
			whileWithheld: [{ channel, backlogged: true }],
			changes: [{ channel, backlogged: true }, { channel, backlogged: false }],
			clientErrors: [],
		});
	});

	test('reports that a backlogged channel caught up once a snapshot sent on resubscribe drains', async () => {
		const { client, changes, clientErrors, resubscribe, release } = setup({ thresholds: testThresholds });

		resubscribe({
			resource: channel,
			state: { title: 'y'.repeat(3000), content: [], lifecycle: { status: TerminalLifecycleStatus.Running }, claim: { kind: TerminalClaimKind.Client, clientId: 'client' } },
			fromSeq: 6,
		});
		const snapshot = client.nextSnapshot();
		release();
		await snapshot;
		await timeout(0);

		assert.deepStrictEqual({ changes, clientErrors }, { changes: [{ channel, backlogged: true }, { channel, backlogged: false }], clientErrors: [] });
	});

	test('reports that a backlogged channel caught up when it is removed', () => {
		const { channels, changes, clientErrors } = setup({ thresholds: testThresholds });

		channels.remove(channel);

		assert.deepStrictEqual({ changes, clientErrors }, { changes: [{ channel, backlogged: true }, { channel, backlogged: false }], clientErrors: [] });
	});

	test('does not report a new backlog for output sent while a removed channel reports that it caught up', () => {
		const { channels, changes, clientErrors } = setup({ thresholds: testThresholds });
		// Releasing a hold dispatches held output, which arrives while the channel is being removed.
		store.add(channels.onDidChangeBacklog(({ backlogged }) => {
			if (!backlogged) {
				for (let serverSeq = 7; serverSeq <= 12; serverSeq++) {
					channels.send({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq, action: { type: ActionType.TerminalData, data: 'x'.repeat(600) } } });
				}
			}
		}));

		channels.remove(channel);

		assert.deepStrictEqual({ changes, clientErrors }, { changes: [{ channel, backlogged: true }, { channel, backlogged: false }], clientErrors: [] });
	});
});
