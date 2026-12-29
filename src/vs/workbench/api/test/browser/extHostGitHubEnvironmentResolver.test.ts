/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { observableValue } from '../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IAgentHostConnectionsService } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { IAgentHostTcpConnection } from '../../../../platform/agentHost/common/agentHostTcpConnection.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService } from '../../../../platform/agentHost/common/remoteAgentHostService.js';
import { AhpErrorCodes, ClientProtocolError, ProtocolError } from '../../../../platform/agentHost/common/state/sessionProtocol.js';
import { RemoteAuthorityResolverErrorCode } from '../../../../platform/remote/common/remoteAuthorityResolver.js';
import { IBrowserViewWorkbenchService } from '../../../contrib/browserView/common/browserView.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { ExtensionHostKind } from '../../../services/extensions/common/extensionHostKind.js';
import { MainThreadBrowserTunnelProxy } from '../../browser/mainThreadBrowserTunnelProxy.js';
import { MainContext, MainThreadManagedSocketsShape } from '../../common/extHost.protocol.js';
import { resolveGitHubEnvironment } from '../../common/extHostGitHubEnvironmentResolver.js';
import { ExtHostManagedSockets } from '../../common/extHostManagedSockets.js';
import { IExtHostRpcService } from '../../common/extHostRpcService.js';
import { TestRPCProtocol } from '../common/testRPCProtocol.js';

suite('GitHub Environment resolver', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const host: IMissionControlHost = { id: 'env_Case', name: 'Computer', kind: 'user-local', status: 'online' };
	const authority = `ghenv+${encodeHex(VSBuffer.fromString(host.id))}`;

	function fixture() {
		const environments = new class extends mock<IMissionControlEnvironmentService>() {
			override enabled = true;
			override accountKey: string | undefined = 'owner';
			override readonly hosts = observableValue<readonly IMissionControlHost[]>(this, [host]);
			override readonly ownEnvironmentId = observableValue<string | undefined>(this, undefined);
			override async refresh() { }
			override async connect() { }
		}();
		const calls: string[] = [];
		const writes: VSBuffer[] = [];
		const closed = new DeferredPromise<undefined>();
		const stream = upcastPartial<IAgentHostTcpConnection>({
			read: () => closed.p, write: async data => { writes.push(data); }, end: async () => { calls.push('end'); }, drain: async () => { calls.push('drain'); },
			dispose: () => { calls.push('dispose'); closed.complete(undefined); },
		});
		const connection = { acquireGitHubEnvironmentServer: async (): Promise<{ connectionToken: string; openStream(): Promise<IAgentHostTcpConnection> }> => ({ connectionToken: 'token', openStream: async () => stream }) };
		const context = new TestRPCProtocol();
		context.extensionHostKind = ExtensionHostKind.LocalWebWorker;
		const mainThread = store.add(new MainThreadBrowserTunnelProxy(context, upcastPartial<IBrowserViewWorkbenchService>({}), upcastPartial<IAgentHostConnectionsService>({}),
			upcastPartial<IWorkbenchEnvironmentService>({ remoteAuthority: authority }), environments, upcastPartial<IRemoteAgentHostService>({ getConnection: () => upcastPartial<IAgentConnection>(connection) })));
		return { environments, connection, calls, writes, closed, resolve: (target = authority) => resolveGitHubEnvironment(mainThread, target, CancellationToken.None) };
	}

	test('tries again only when a failure can pass', async () => {
		const failures: Record<string, (test: ReturnType<typeof fixture>) => void> = {
			disabled: test => test.environments.enabled = false,
			signedOut: test => test.environments.accountKey = undefined,
			notShared: test => test.environments.hosts.set([], undefined),
			thisComputer: test => test.environments.ownEnvironmentId.set(host.id, undefined),
			refused: test => test.connection.acquireGitHubEnvironmentServer = async () => { throw new ProtocolError(AhpErrorCodes.PermissionDenied, 'Refused'); },
			offline: test => test.environments.hosts.set([{ ...host, status: 'offline' }], undefined),
			noNetwork: test => test.environments.refresh = async () => { throw new Error('Failed to fetch'); },
			connectionLost: test => test.connection.acquireGitHubEnvironmentServer = async () => { throw new ClientProtocolError(-32000, 'Transport lost'); },
		};
		const outcomes: Record<string, string> = {};
		const outcome = (promise: Promise<unknown>) => promise.then(() => 'resolved', error => error._code);
		for (const [name, fail] of Object.entries(failures)) {
			const test = fixture();
			fail(test);
			outcomes[name] = await outcome(test.resolve());
		}
		outcomes.own = await outcome(fixture().resolve());
		outcomes.otherAuthority = await outcome(fixture().resolve('ghenv+61'));
		const { NotAvailable, TemporarilyNotAvailable } = RemoteAuthorityResolverErrorCode;
		assert.deepStrictEqual(outcomes, {
			disabled: NotAvailable, signedOut: NotAvailable, notShared: NotAvailable, thisComputer: NotAvailable, refused: NotAvailable, otherAuthority: NotAvailable,
			offline: TemporarilyNotAvailable, noNetwork: TemporarilyNotAvailable, connectionLost: TemporarilyNotAvailable, own: 'resolved',
		});
	});

	test('sends a large save in order and delivers it before ending', async () => {
		const { calls, writes, closed, resolve } = fixture();
		const socket = await (await resolve()).makeConnection();
		const save = VSBuffer.wrap(Uint8Array.from({ length: 5 * 1024 * 1024 + 11 }, (_, index) => index % 251));
		socket.send(save.buffer);
		socket.send(VSBuffer.fromString('next').buffer);
		socket.end();
		await closed.p;
		assert.deepStrictEqual({
			intact: VSBuffer.concat(writes).equals(VSBuffer.concat([save, VSBuffer.fromString('next')])),
			// One stream accepts at most 4 MiB of pending data.
			bounded: writes.every(data => data.byteLength <= 4 * 1024 * 1024), calls,
		}, { intact: true, bounded: true, calls: ['end', 'drain', 'dispose'] });
	});

	test('closes the sockets of a connection that is resolved again, so that they reconnect at once', async () => {
		const closed: number[] = [];
		const context = new TestRPCProtocol();
		context.set(MainContext.MainThreadManagedSockets, upcastPartial<MainThreadManagedSocketsShape>({
			$registerSocketFactory: async () => { }, $unregisterSocketFactory: async () => { }, $onDidManagedSocketClose: id => { closed.push(id); },
		}));
		const sockets = new ExtHostManagedSockets(upcastPartial<IExtHostRpcService>(context));
		const { calls, resolve } = fixture();
		const { makeConnection } = await resolve();
		sockets.setFactory(1, makeConnection);
		const id = await sockets.$openRemoteSocket(1);
		sockets.setFactory(2, makeConnection);
		await timeout(0);
		assert.deepStrictEqual({ closed, calls }, { closed: [id], calls: ['end', 'drain', 'dispose'] });
	});

	test('reports a lost stream as closed, which makes the window reconnect', async () => {
		const { closed, resolve } = fixture();
		const socket = await (await resolve()).makeConnection();
		const didClose = Event.toPromise<Error | undefined>(listener => socket.onDidClose(listener));
		closed.error(new Error('Connection lost'));
		assert.match(String(await didClose), /Connection lost/);
	});
});
