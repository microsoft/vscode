/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { AgentHostChannelSubscription, agentHostStateChannelPolicy } from '../../common/agentHostChannel.js';
import { AgentHostChannelScheduler } from '../../common/agentHostChannelDelivery.js';
import { AgentHostTcpBudget } from '../../common/agentHostTcpConnection.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { isJsonRpcNotification, type JsonRpcNotification } from '../../common/state/sessionProtocol.js';
import { parseProtocolMessage, type IProtocolTransport } from '../../common/state/sessionTransport.js';
import { AgentHostConnectionChannels, type IChannelBacklogChange } from '../../node/agentHostConnectionChannels.js';

suite('AgentHostConnectionChannels', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const channel = 'agenthost-terminal://test/backlog';
	const limits = { windowBytes: 2048, maxFrameBytes: 1024 };

	/** Serves a state channel to a client that withholds credit until {@link release} is called. */
	function setup() {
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
			new NullLogService(), NullTelemetryService, { highBytes: 4000, lowBytes: 1500 }));
		const changes: IChannelBacklogChange[] = [];
		store.add(channels.onDidChangeBacklog(change => changes.push(change)));

		const credit = new DeferredPromise<void>();
		const clientErrors: string[] = [];
		const clientTransport = transport(() => route.toHost);
		const clientScheduler = store.add(new AgentHostChannelScheduler(clientTransport, error => clientErrors.push(error.message)));
		store.add(new AgentHostChannelSubscription(channel, { clientReceive: limits, hostReceive: limits }, false, clientTransport,
			clientScheduler, agentHostStateChannelPolicy, message => message.method === 'action' ? credit.p : undefined, error => clientErrors.push(error.message)));
		route.toClient = message => clientScheduler.acceptMessage(message);
		route.toHost = message => channels.acceptMessage(message);

		channels.serveState(channel, () => ({ resource: channel, state: {}, fromSeq: 0 }), () => { });
		channels.respond({ jsonrpc: '2.0', id: 1, result: null }, [{ channel, flowControl: { clientReceive: limits, hostReceive: limits } }]);
		for (let serverSeq = 1; serverSeq <= 6; serverSeq++) {
			channels.send({ jsonrpc: '2.0', method: 'action', params: { channel, serverSeq, action: { type: ActionType.TerminalData, data: String(serverSeq).repeat(600) } } });
		}
		return { channels, changes, clientErrors, release: () => credit.complete() };
	}

	test('reports a backlog when the peer withholds credit and again once it catches up', async () => {
		const { channels, changes, clientErrors, release } = setup();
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

	test('reports that a backlogged channel caught up when it is removed', () => {
		const { channels, changes, clientErrors } = setup();

		channels.remove(channel);

		assert.deepStrictEqual({ changes, clientErrors }, { changes: [{ channel, backlogged: true }, { channel, backlogged: false }], clientErrors: [] });
	});
});
