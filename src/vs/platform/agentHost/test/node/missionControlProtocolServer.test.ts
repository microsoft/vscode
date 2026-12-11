/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type JsonWebKey } from 'crypto';
import { EventEmitter } from 'events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'fs/promises';
import { promises as fs, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { hasKey } from '../../../../base/common/types.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DeferredPromise, Promises } from '../../../../base/common/async.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { mock } from '../../../../base/test/common/mock.js';
import { MissionControlControlVerifier, type IMissionControlSigningKey } from '../../node/missionControl/missionControlControl.js';
import { MissionControlProtocolServer, toMissionControlSocket, type IMissionControlRelayRecovery, type IMissionControlSocket, type MissionControlPublishDiagnostic } from '../../node/missionControl/missionControlProtocolServer.js';
import { MissionControlEnvironment, selectLocalMissionControlDirectories } from '../../node/missionControl/missionControlEnvironment.js';
import { MissionControlAuthentication, MissionControlSealing, sealMissionControlCredential } from '../../node/missionControl/missionControlAuthentication.js';
import { getConnectionDiagnosticError, type IConnectionDiagnosticEvent } from '../../common/connectionDiagnostics.js';
import { getConnectionTelemetryError } from '../../common/connectionTelemetry.js';
import type { IProtocolTransport } from '../../common/state/sessionTransport.js';
import { MissionControlSessionMirror } from '../../node/missionControl/missionControlSessionMirror.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../../common/state/sessionState.js';
import { PROTOCOL_VERSION } from '../../common/state/protocol/version/registry.js';
import { AhpJsonlLogger, isAhpLogFileFor } from '../../common/ahpJsonlLogger.js';
import { MISSION_CONTROL_AHP_LOG_ID, MissionControlPolicyDisabledError } from '../../common/missionControlEnvironment.js';
import type { IRemoteControlAuthContext } from '../../common/missionControlRemoteControlPolicy.js';
import { FileService } from '../../../files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { URI } from '../../../../base/common/uri.js';
import { basename } from '../../../../base/common/resources.js';
import { DEFAULT_MAX_CHUNK_BYTES, Reassembler } from '../../common/webPubSub/chunking.js';
import { parseInbound } from '../../common/webPubSub/framing.js';
import type { ProtocolMessage } from '../../common/state/sessionProtocol.js';
import { IAgentService, IConnectionTrackerService, type IMissionControlOptions } from '../../common/agentService.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { AgentHostManagementService } from '../../node/agentHostManagementService.js';
import { IAgentHostAuthenticationController } from '../../node/agentHostAuthenticationService.js';
import { IAgentHostSystemWakeService } from '../../node/agentHostSystemWakeService.js';
import { IAgentHostMacAccessibilityTrustService } from '../../node/agentHostMacAccessibilityTrustService.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';

const prefix = 'user.owner.env.environment';
const order = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

class FakeWpsSocket extends EventEmitter implements IMissionControlSocket {
	readonly publishes: { group: string; data: { kind: string; data: object; items?: object[]; generation?: number; seq?: number; total?: number } }[] = [];
	readonly publishByteLengths: number[] = [];
	readonly publicationByteLengths: number[] = [];
	readonly joins: string[] = [];
	readonly acknowledgements: number[] = [];
	readonly publishAckIds: number[] = [];
	readonly userEvents: { readonly event: string; readonly data: Record<string, unknown> }[] = [];
	closed = false;
	/** Real sockets reject sends until the connection opens. */
	connecting = false;
	failBatchPublish = false;
	failPublishIndex: number | undefined;
	constructor(private readonly _ackSuccess = true, private readonly _manualPublishAcks = false) { super(); }

	send(data: string): void {
		if (this.connecting) {
			throw new Error('Sent before connected');
		}
		const frame = JSON.parse(data) as { type: string; event?: string; ackId?: number; group?: string; data?: { kind: string; data: object }; sequenceId?: number };
		if (frame.type === 'event' || frame.type === 'sendToGroup') {
			this.publicationByteLengths.push(Buffer.byteLength(data));
		}
		if (frame.type === 'event' && frame.event && frame.data) {
			this.userEvents.push({ event: frame.event, data: frame.data });
			if (frame.ackId) {
				this.publishAckIds.push(frame.ackId);
			}
		}
		if (frame.type === 'joinGroup' && frame.group) {
			this.joins.push(frame.group);
		}
		if (frame.type === 'sendToGroup' && frame.group && frame.data) {
			if (this.failBatchPublish && frame.data.kind === 'batch' || this.failPublishIndex === this.publishes.length) {
				throw new Error(this.failBatchPublish ? 'Batch socket send failed' : 'Chunk socket send failed');
			}
			this.publishes.push({ group: frame.group, data: frame.data });
			this.publishByteLengths.push(Buffer.byteLength(data));
			if (frame.ackId) {
				this.publishAckIds.push(frame.ackId);
			}
		}
		if (frame.type === 'sequenceAck' && frame.sequenceId) {
			this.acknowledgements.push(frame.sequenceId);
		}
		if (frame.ackId && !(this._manualPublishAcks && (frame.type === 'sendToGroup' || frame.type === 'event'))) {
			this.emit('message', JSON.stringify({ type: 'ack', ackId: frame.ackId, success: this._ackSuccess }));
		}
	}

	deliver(group: string, data: object, sequenceId: number): void {
		this.deliverEnvelope(group, { kind: 'message', data }, sequenceId);
	}

	deliverEnvelope(group: string, data: object, sequenceId: number, fromUserId?: string): void {
		this.emit('message', JSON.stringify({ type: 'message', from: 'group', group, dataType: 'json', data, sequenceId, fromUserId }));
	}

	close(): void {
		this.closed = true;
	}
}

suite('Mission Control WPS', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('returns structured configuration failures for Management IPC without losing their original causes', async () => {
		const instantiation = store.add(new TestInstantiationService());
		instantiation.stub(ISessionDataService, new class extends mock<ISessionDataService>() { }());
		instantiation.stub(ILogService, new NullLogService());
		instantiation.stub(IAgentHostSystemWakeService, new class extends mock<IAgentHostSystemWakeService>() { }());
		instantiation.stub(IAgentHostMacAccessibilityTrustService, new class extends mock<IAgentHostMacAccessibilityTrustService>() { }());
		instantiation.stub(ITelemetryService, NullTelemetryService);
		instantiation.stub(IAgentHostAuthenticationController, new class extends mock<IAgentHostAuthenticationController>() { }());
		const management = instantiation.createInstance(AgentHostManagementService,
			new class extends mock<IAgentService>() { }(),
			new class extends mock<IConnectionTrackerService>() { }(),
			async () => { },
		);
		const environment = store.add(new MissionControlEnvironment({
			userDataPath: '/unused',
			name: 'Test',
			fetch,
			attach: () => toDisposable(() => { }),
			onError: () => { },
		}));
		management.setMissionControl(environment);
		const failure = new Error('Socket error', {
			cause: Object.assign(new Error('Network failed; token=private-token'), { code: 'ETIMEDOUT', status: 401 }),
		});
		const configure = sinon.stub(environment, 'configure').rejects(failure);
		store.add(toDisposable(() => configure.restore()));
		const result = await management.configureMissionControl(undefined, 'owner');
		assert.deepStrictEqual(result, {
			error: {
				name: 'Error', message: 'Socket error', code: undefined, status: undefined, requestId: undefined,
				cause: {
					name: 'Error', message: 'Network failed; token=[redacted]', code: 'ETIMEDOUT', status: 401, requestId: undefined, cause: undefined,
				},
			},
		});
	});

	function signingFixture(kid = 'test-key', owner = 'owner') {
		const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
		const key: IMissionControlSigningKey = { ...(publicKey.export({ format: 'jwk' }) as JsonWebKey), kid, kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' };
		const signedControl = <T extends { kind: string }>(payload: T, nonce: string, environment = 'environment') => {
			const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256', kid: key.kid })).toString('base64url');
			const claims = Buffer.from(JSON.stringify({
				iat: Math.floor(Date.now() / 1000), jti: nonce, user_id: owner, environment_id: environment, kind: payload.kind, payload,
			})).toString('base64url');
			const input = `${header}.${claims}`;
			const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
			const s = BigInt(`0x${signature.subarray(32).toString('hex')}`);
			if (s > order / 2n) {
				Buffer.from((order - s).toString(16).padStart(64, '0'), 'hex').copy(signature, 32);
			}
			return { ...payload, signature: `${input}.${signature.toString('base64url')}` };
		};
		const signed = (clientId: string, nonce: string, passive = false, environment = 'environment') =>
			signedControl({ kind: 'spawn_request', client_id: clientId, spawn_request_id: `spawn-${nonce}`, passive }, nonce, environment);
		return { key, signed, signedControl };
	}

	test('credential expiry sends exactly one auth-required notification to only the affected lane', async () => {
		await MissionControlSealing.ready();
		const clock = sinon.useFakeTimers({ now: Date.parse('2030-01-01T00:00:00Z'), toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
		store.add(toDisposable(() => clock.restore()));
		const sealing = store.add(new MissionControlSealing());
		const { key, signed } = signingFixture('test-key', '123');
		const groupPrefix = 'user.123.env.environment';
		const socket = new FakeWpsSocket();
		let count = 0;
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'wss://wps.test/client/hubs/test', access_token: 'fake-token', groups: { control: `${groupPrefix}.control` } },
			'123', 'environment', new MissionControlControlVerifier('environment', '123', [key]),
			() => socket, error => { throw error; },
			() => {
				const deadline = ++count === 1 ? '2030-01-01T00:00:02Z' : '2030-01-01T00:00:04Z';
				return new MissionControlAuthentication(sealing, '123', 'https://api.github.com', async () => Response.json(
					{ id: 123, type: 'User' }, { headers: { 'GitHub-Authentication-Token-Expiration': deadline } },
				), false);
			},
		));
		const lanes: IProtocolTransport[] = [];
		store.add(server.onConnection(lane => lanes.push(lane)));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		for (const client of ['client-a', 'client-b']) {
			socket.emit('message', JSON.stringify({ type: 'message', from: 'group', group: `${groupPrefix}.control`, dataType: 'json', data: signed(client, `nonce-${client}`) }));
		}
		const encryptionKey = sealing.advertisedKeys.find(key => key.use === 'auth-token')!;
		const token = await sealMissionControlCredential({ resource: 'https://api.github.com', token: 'owner-token', key: { ...encryptionKey, use: 'auth-token' } });
		for (const lane of lanes) {
			await lane.relayAuthenticate!({ resource: 'https://api.github.com', token });
		}
		socket.publishes.length = 0;
		clock.tick(2000);
		const states = lanes.map(lane => lane.relayAuthentication?.authenticated);
		clock.tick(1000);
		assert.deepStrictEqual({ states, published: socket.publishes.map(publish => ({ group: publish.group, message: publish.data.data })) }, {
			states: [false, true],
			published: [{
				group: `${groupPrefix}.client.client-a.broadcast`,
				message: {
					jsonrpc: '2.0', method: 'auth/required',
					params: { channel: 'ahp-root://', resource: { resource: 'https://api.github.com' }, reason: 'expired' },
				},
			}],
		});
		server.dispose();
		clock.tick(2000);
		assert.strictEqual(socket.publishes.filter(publish => publish.data.kind === 'message').length, 1);
	});

	test('rejects stale, mismatched, spoofed, and replayed control before opening a lane', () => {
		const { key, signed } = signingFixture();
		const verifier = new MissionControlControlVerifier('environment', 'owner', [key]);
		const valid = signed('client-a', 'nonce-a');
		const stale = new MissionControlControlVerifier('environment', 'owner', [key], () => Date.now() + 600_000);
		const rejection = (action: () => void) => {
			try {
				action();
				return 'accepted';
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			}
		};
		assert.deepStrictEqual({
			first: verifier.verify(valid).client_id,
			replay: rejection(() => verifier.verify(valid)),
			environment: rejection(() => verifier.verify(signed('client-b', 'nonce-b', false, 'other'))),
			spoof: rejection(() => verifier.verify({ ...signed('client-c', 'nonce-c'), passive: true })),
			stale: rejection(() => stale.verify(signed('client-d', 'nonce-d'))),
			owner: rejection(() => new MissionControlControlVerifier('environment', 'other', [key]).verify(signed('client-e', 'nonce-e'))),
		}, {
			first: 'client-a',
			replay: 'Replay or exhausted control replay window',
			environment: 'Control request does not match this environment',
			spoof: 'Control request does not match this environment',
			stale: 'Control request does not match this environment',
			owner: 'Control request does not match this environment',
		});
	});

	for (const kind of ['spawn_request', 'backfill_request'] as const) {
		test(`rejects a cryptographically valid high-S ${kind} without consuming the nonce`, () => {
			const { key, signedControl } = signingFixture();
			const payload = kind === 'spawn_request'
				? { kind, client_id: 'client-a', spawn_request_id: 'spawn-a', passive: false }
				: { kind, environment_id: 'environment', session_id: 'ahp-session:/session', ns: 'ahp', from_seq: 0, to_seq: 0, request_id: 'request-a' };
			const low = signedControl(payload, `nonce-${kind}`);
			const [header, claims, encodedSignature] = low.signature.split('.');
			const signature = Buffer.from(encodedSignature, 'base64url');
			const lowS = BigInt(`0x${signature.subarray(32).toString('hex')}`);
			Buffer.from((order - lowS).toString(16).padStart(64, '0'), 'hex').copy(signature, 32);
			const high = { ...low, signature: `${header}.${claims}.${signature.toString('base64url')}` };
			assert.deepStrictEqual({
				lowS: lowS <= order / 2n,
				highS: order - lowS > order / 2n,
				validSignature: verify('sha256', Buffer.from(`${header}.${claims}`), {
					key: createPublicKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363',
				}, signature),
			}, { lowS: true, highS: true, validSignature: true });
			const verifier = new MissionControlControlVerifier('environment', 'owner', [key]);
			const verifyRequest = kind === 'spawn_request' ? (value: typeof low) => verifier.verify(value) : (value: typeof low) => verifier.verifyBackfill(value);
			assert.throws(() => verifyRequest(high), /Invalid Mission Control signature/);
			assert.doesNotThrow(() => verifyRequest(low));
		});
	}

	test('failed WPS join rejects the handshake and closes the socket', async () => {
		const { key } = signingFixture();
		const socket = new FakeWpsSocket(false);
		const errors: Error[] = [];
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error),
		));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await assert.rejects(ready, /Mission Control WPS operation rejected/);
		assert.deepStrictEqual({ closed: socket.closed, errors: errors.map(error => error.message) }, {
			closed: true, errors: ['Mission Control WPS operation rejected'],
		});
	});

	test('reports sanitized WPS server errors and acknowledgement timeouts', async () => {
		const { key } = signingFixture();
		const clock = sinon.useFakeTimers();
		store.add(toDisposable(() => clock.restore()));
		const errors: string[] = [];
		const socket = new FakeWpsSocket();
		const send = sinon.stub(socket, 'send').callsFake(data => {
			const frame = JSON.parse(data) as { ackId: number };
			socket.emit('message', JSON.stringify({ type: 'ack', ackId: frame.ackId, success: false, error: { message: 'Access denied; token=private-token' } }));
		});
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error.message),
		));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await assert.rejects(ready, /Access denied; token=\[redacted\]/);
		send.restore();
		const disconnected = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => new FakeWpsSocket(), error => errors.push(error.message),
		));
		const timedOut = assert.rejects(disconnected.connect(), { message: 'Mission Control WPS acknowledgement timed out', code: 'ETIMEDOUT' });
		await clock.tickAsync(30_000);
		await timedOut;
		assert.deepStrictEqual(errors, ['Mission Control WPS operation rejected: Access denied; token=[redacted]', 'Mission Control WPS acknowledgement timed out']);
	});

	test('reports an unexpected socket close without logging its untrusted reason', async () => {
		const { key } = signingFixture();
		const socket = new FakeWpsSocket();
		const errors: Error[] = [];
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error),
		));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.emit('close', 1008, Buffer.from('untrusted closure text'));
		socket.emit('close', 1008, Buffer.from('duplicate'));
		assert.deepStrictEqual({ closed: socket.closed, errors: errors.map(error => error.message) }, {
			closed: true, errors: ['Mission Control WPS socket closed (code 1008)'],
		});
	});

	test('reports a socket error once', async () => {
		const { key } = signingFixture();
		const socket = new FakeWpsSocket();
		const errors: Error[] = [];
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error),
		));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		const failure = new Error('Socket connection failed');
		socket.emit('error', failure);
		socket.emit('close', 1006);
		server.dispose();
		assert.deepStrictEqual({ closed: socket.closed, errors }, { closed: true, errors: [failure] });
	});

	test('preserves the original network failure when relay startup fails', async () => {
		const { key } = signingFixture();
		const socket = new FakeWpsSocket();
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket,
		));
		const ready = server.connect();
		const failure = Object.assign(new Error('Socket connection timed out'), { code: 'ETIMEDOUT' });
		socket.emit('error', failure);
		await assert.rejects(ready, error => error === failure);
		assert.strictEqual(socket.closed, true);
	});

	test('does not report socket events after intentional disposal', async () => {
		const { key } = signingFixture();
		const socket = new FakeWpsSocket();
		const errors: Error[] = [];
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error),
		));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		server.dispose();
		socket.emit('close', 1000);
		socket.emit('error', new Error('After disposal'));
		assert.deepStrictEqual({ closed: socket.closed, errors }, { closed: true, errors: [] });
	});

	suite('connection recovery', () => {
		function createRecoverableServer(key: IMissionControlSigningKey, createSocket: (index: number) => FakeWpsSocket = () => new FakeWpsSocket(true, true)) {
			const sockets: FakeWpsSocket[] = [];
			const urls: URL[] = [];
			const errors: string[] = [];
			const server = store.add(new MissionControlProtocolServer(
				{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
				'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
				url => {
					urls.push(new URL(url));
					const socket = createSocket(sockets.length);
					sockets.push(socket);
					return socket;
				}, error => errors.push(error.message),
			));
			const recoveries: IMissionControlRelayRecovery[] = [];
			store.add(server.onDidRecover(recovery => recoveries.push(recovery)));
			const connect = async () => {
				const ready = server.connect();
				sockets[0].emit('message', JSON.stringify({ type: 'system', event: 'connected', connectionId: 'connection-1', reconnectionToken: 'resume-token' }));
				await ready;
			};
			return { server, sockets, urls, errors, recoveries, connect };
		}

		test('resumes a lost socket without closing client lanes and resends unacknowledged publications', async () => {
			const { key, signed } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, urls, errors, recoveries, connect } = createRecoverableServer(key, index => Object.assign(new FakeWpsSocket(true, true), { connecting: index > 0 }));
			let closedLanes = 0;
			const lanes: IProtocolTransport[] = [];
			store.add(server.onConnection(connected => {
				lanes.push(connected);
				store.add(connected.onClose(() => closedLanes++));
				if (lanes.length === 1) {
					connected.send({ jsonrpc: '2.0', id: 1, result: null });
				}
			}));
			await connect();
			sockets[0].deliver(`${prefix}.control`, signed('client-a', 'resume'), 1);
			sockets[0].deliver(`${prefix}.control`, signed('client-b', 'resume-b'), 2);
			const unacknowledged = sockets[0].publishAckIds[0];
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			// An idle lane publishing while the recovery socket is still connecting queues instead of failing the relay.
			lanes[1].send({ jsonrpc: '2.0', id: 2, result: null });
			sockets[1].connecting = false;
			sockets[1].emit('message', JSON.stringify({ type: 'system', event: 'connected', connectionId: 'connection-1', reconnectionToken: 'resume-token-2' }));
			sockets[1].emit('message', JSON.stringify({ type: 'ack', ackId: unacknowledged, success: false, error: { name: 'Duplicate' } }));
			assert.deepStrictEqual({
				closed: server.isClosed, closedLanes, errors,
				resent: sockets[1].publishes.map(frame => (frame.data.data as { id: number }).id),
				resumeParams: [...urls[1].searchParams.entries()],
				recoveries: recoveries.map(({ durationMs: _, ...recovery }) => recovery),
			}, {
				closed: false, closedLanes: 0, errors: [],
				resent: [1, 2],
				resumeParams: [['awps_connection_id', 'connection-1'], ['awps_reconnection_token', 'resume-token']],
				recoveries: [{ reason: 'socketClose', closeCode: 1006, activeClients: 2, attempts: 1, interruptedClients: 0 }],
			});
		});

		for (const chunked of [false, true]) {
			test(`retains resource admission across relay recovery, chunked=${chunked}`, async () => {
				const { key, signed } = signingFixture();
				const clock = sinon.useFakeTimers();
				store.add(toDisposable(() => clock.restore()));
				const { server, sockets, errors, connect } = createRecoverableServer(key);
				const received: number[] = [];
				let lane: IProtocolTransport | undefined;
				let closed = false;
				store.add(server.onConnection(connected => {
					lane = connected;
					store.add(connected.onMessage(message => {
						if (hasKey(message, { id: true })) {
							received.push(Number(message.id));
						}
					}));
					store.add(connected.onClose(() => { closed = true; }));
				}));
				await connect();
				sockets[0].deliver(`${prefix}.control`, signed('client-a', 'resource-recovery'), 1);
				for (let id = 1; id <= 66; id++) {
					sockets[0].deliver(`${prefix}.client.client-a.to-host`, {
						jsonrpc: '2.0', id, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: `file:///workspace/${id}` },
					}, id + 1);
				}
				lane!.send({ jsonrpc: '2.0', id: 1, result: chunked ? 'x'.repeat(2 * DEFAULT_MAX_CHUNK_BYTES) : null });
				sockets[0].emit('close', 1006);
				await clock.tickAsync(0);
				sockets[1].emit('open');
				const resent = sockets[1].publishAckIds[0];
				for (let index = 0; index < sockets[1].publishAckIds.length; index++) {
					sockets[1].emit('message', JSON.stringify({
						type: 'ack', ackId: sockets[1].publishAckIds[index], success: false, error: { name: 'Duplicate' },
					}));
				}
				sockets[1].emit('message', JSON.stringify({ type: 'ack', ackId: resent, success: true }));
				await clock.tickAsync(0);
				assert.deepStrictEqual({
					received, laneClosed: closed, hostClosed: server.isClosed, errors,
				}, {
					received: Array.from({ length: chunked ? 64 : 65 }, (_, index) => index + 1),
					laneClosed: chunked, hostClosed: false, errors: [],
				});
			});
		}

		test('completes recovery when the resumed socket opens without another connected message', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, errors, recoveries, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			// A later connected message only refreshes the resumption token; it does not rejoin the bootstrap groups.
			sockets[1].emit('message', JSON.stringify({ type: 'system', event: 'connected', connectionId: 'connection-1', reconnectionToken: 'resume-token-2' }));
			await clock.tickAsync(30_000);
			assert.deepStrictEqual({ closed: server.isClosed, errors, recoveries: recoveries.length, rejoined: sockets[1].joins }, {
				closed: false, errors: [], recoveries: 1, rejoined: [],
			});
		});

		test('continues the original recovery when the service rejects a resumed socket before any frame', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, recoveries, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			sockets[1].emit('close', 1008);
			const { error: _, ...closeInfo } = server.closeInfo!;
			assert.deepStrictEqual({ closed: server.isClosed, recoveries: recoveries.length, closeInfo }, {
				closed: true, recoveries: 0,
				closeInfo: { reason: 'socketClose', closeCode: 1006, activeClients: 0, attempts: 1 },
			});
		});

		test('treats a failed liveness ping as a lost socket instead of throwing from the timer', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, urls, connect } = createRecoverableServer(key);
			await connect();
			sinon.stub(sockets[0], 'send').throws(new Error('Socket is closing'));
			await clock.tickAsync(20_000);
			await clock.tickAsync(1);
			sockets[1].emit('open');
			sockets[1].emit('message', JSON.stringify({ type: 'pong' }));
			assert.deepStrictEqual({ closed: server.isClosed, sockets: urls.length, previousClosed: sockets[0].closed }, {
				closed: false, sockets: 2, previousClosed: true,
			});
		});

		test('closes an outage whose resumed socket never confirms within the recovery deadline', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, recoveries, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			const sentOnOpen = sockets[1].publicationByteLengths.length;
			await clock.tickAsync(70_000);
			const { error: _, ...closeInfo } = server.closeInfo!;
			assert.deepStrictEqual({ closed: server.isClosed, recoveries: recoveries.length, sentOnOpen, closeInfo }, {
				closed: true, recoveries: 0, sentOnOpen: 0,
				closeInfo: { reason: 'socketClose', closeCode: 1006, activeClients: 0, attempts: 1 },
			});
		});

		test('reports lanes interrupted by an unconfirmed resumption when a later one succeeds', async () => {
			const { key, signed } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, recoveries, connect } = createRecoverableServer(key);
			const lanes: IProtocolTransport[] = [];
			store.add(server.onConnection(lane => lanes.push(lane)));
			await connect();
			sockets[0].deliver(`${prefix}.control`, signed('client-a', 'chunked-twice'), 1);
			lanes[0].send({ jsonrpc: '2.0', id: 1, result: 'x'.repeat(2 * DEFAULT_MAX_CHUNK_BYTES) });
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			sockets[1].emit('close', 1006);
			await clock.tickAsync(500);
			sockets[2].emit('open');
			sockets[2].emit('message', JSON.stringify({ type: 'pong' }));
			assert.deepStrictEqual({
				closed: server.isClosed,
				recoveries: recoveries.map(({ attempts, interruptedClients }) => ({ attempts, interruptedClients })),
			}, { closed: false, recoveries: [{ attempts: 2, interruptedClients: 1 }] });
		});

		test('a disconnected notice does not confirm a resumption the service then closes', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, recoveries, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			sockets[1].emit('message', JSON.stringify({ type: 'system', event: 'disconnected', message: 'rejected' }));
			sockets[1].emit('close', 1008);
			const { error: _, ...closeInfo } = server.closeInfo!;
			assert.deepStrictEqual({ closed: server.isClosed, recoveries: recoveries.length, closeInfo }, {
				closed: true, recoveries: 0,
				closeInfo: { reason: 'socketClose', closeCode: 1006, activeClients: 0, attempts: 1 },
			});
		});

		test('backs off when a recovered socket is lost again soon after', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, urls, recoveries, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			sockets[1].emit('message', JSON.stringify({ type: 'pong' }));
			sockets[1].emit('close', 1006);
			await clock.tickAsync(1);
			const beforeBackoff = urls.length;
			await clock.tickAsync(500);
			assert.deepStrictEqual({ closed: server.isClosed, recoveries: recoveries.length, beforeBackoff, afterBackoff: urls.length }, {
				closed: false, recoveries: 1, beforeBackoff: 2, afterBackoff: 3,
			});
		});

		test('a join acknowledged after its lane was replaced does not announce the replacement again', async () => {
			const { key, signed } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const withheldJoins: number[] = [];
			const { server, sockets, connect } = createRecoverableServer(key, () => {
				const socket = new FakeWpsSocket(true, true);
				const send = socket.send.bind(socket);
				sinon.stub(socket, 'send').callsFake(data => {
					const frame = JSON.parse(data) as { type: string; group?: string; ackId?: number };
					if (frame.type === 'joinGroup' && frame.group?.includes('.client.')) {
						withheldJoins.push(frame.ackId!);
						return;
					}
					send(data);
				});
				return socket;
			});
			const announced: IProtocolTransport[] = [];
			store.add(server.onConnection(lane => announced.push(lane)));
			await connect();
			sockets[0].deliver(`${prefix}.control`, signed('client-a', 'late-join'), 1);
			// An inbound chunked transfer in flight makes recovery close every lane.
			sockets[0].deliverEnvelope(`${prefix}.client.client-a.to-host`, { kind: 'chunk', group_id: 'partial', seq: 0, total: 2, bytes: 'e30=' }, 2, 'owner');
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			sockets[1].deliverEnvelope(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', method: 'ping' } }, 3, 'owner');
			sockets[1].emit('message', JSON.stringify({ type: 'ack', ackId: withheldJoins[0], success: true }));
			assert.deepStrictEqual({
				announced: announced.length,
				replacementClosed: (announced[0] as IProtocolTransport & { readonly isClosed: boolean }).isClosed,
				resentJoins: withheldJoins.length,
			}, { announced: 1, replacementClosed: false, resentJoins: 2 });
		});

		test('closes only the lanes whose chunked transfer spanned the loss', async () => {
			const { key, signed } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, recoveries, connect } = createRecoverableServer(key);
			const lanes = new Map<string, (IProtocolTransport & { readonly isClosed: boolean })[]>();
			store.add(server.onConnection(lane => {
				lanes.set(lane.relayClientId!, [...lanes.get(lane.relayClientId!) ?? [], lane as IProtocolTransport & { readonly isClosed: boolean }]);
			}));
			await connect();
			sockets[0].deliver(`${prefix}.control`, signed('client-a', 'chunked'), 1);
			sockets[0].deliver(`${prefix}.control`, signed('client-b', 'small'), 2);
			lanes.get('client-a')![0].send({ jsonrpc: '2.0', id: 1, result: 'x'.repeat(2 * DEFAULT_MAX_CHUNK_BYTES) });
			lanes.get('client-b')![0].send({ jsonrpc: '2.0', id: 1, result: null });
			sockets[0].emit('close', 1006);
			await clock.tickAsync(0);
			sockets[1].emit('open');
			for (let index = 0; index < sockets[1].publishAckIds.length; index++) {
				sockets[1].emit('message', JSON.stringify({ type: 'ack', ackId: sockets[1].publishAckIds[index], success: true }));
			}
			assert.deepStrictEqual({
				closed: server.isClosed,
				laneClosed: [...lanes].map(([clientId, [lane]]) => [clientId, lane.isClosed]),
				closureNotices: sockets[1].publishes.filter(frame => frame.data.kind === 'closed').map(frame => frame.group),
				interruptedClients: recoveries.map(recovery => recovery.interruptedClients),
			}, {
				closed: false,
				laneClosed: [['client-a', true], ['client-b', false]],
				closureNotices: [`${prefix}.client.client-a.to-client`],
				interruptedClients: [1],
			});
		});

		test('does not resume a connection the service removed', async () => {
			const { key } = signingFixture();
			const { server, sockets, urls, errors, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1008);
			const { error: _, ...closeInfo } = server.closeInfo!;
			assert.deepStrictEqual({ closed: server.isClosed, sockets: urls.length, errors, closeInfo }, {
				closed: true, sockets: 1, errors: ['Mission Control WPS socket closed (code 1008)'],
				closeInfo: { reason: 'socketClose', closeCode: 1008, activeClients: 0, attempts: 0 },
			});
		});

		test('closes with the original loss once the recovery window elapses', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, errors, connect } = createRecoverableServer(key);
			await connect();
			sockets[0].emit('close', 1006);
			await clock.tickAsync(120_000);
			const { error: _, ...closeInfo } = server.closeInfo!;
			assert.deepStrictEqual({ closed: server.isClosed, errors, closeInfo }, {
				closed: true, errors: ['Mission Control WPS socket closed (code 1006)'],
				closeInfo: { reason: 'socketClose', closeCode: 1006, activeClients: 0, attempts: 5 },
			});
		});

		test('pings an idle socket and resumes when the service stops responding', async () => {
			const { key } = signingFixture();
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const { server, sockets, urls, connect } = createRecoverableServer(key);
			await connect();
			const sent: string[] = [];
			const send = sockets[0].send.bind(sockets[0]);
			sinon.stub(sockets[0], 'send').callsFake(data => {
				sent.push((JSON.parse(data) as { type: string }).type);
				send(data);
			});
			await clock.tickAsync(60_000);
			// Fake timers defer a zero-delay timeout scheduled during a tick by one millisecond.
			await clock.tickAsync(1);
			assert.deepStrictEqual({ closed: server.isClosed, sent, sockets: urls.length, previousClosed: sockets[0].closed }, {
				closed: false, sent: ['ping', 'ping'], sockets: 2, previousClosed: true,
			});
		});
	});

	test('adapts a WHATWG WebSocket and preserves network failure metadata', () => {
		const target = new EventTarget();
		const socket = Object.assign(target, {
			binaryType: 'blob',
			networkError: Object.assign(new Error('fetch failed'), { cause: Object.assign(new Error('self-signed certificate in certificate chain'), { code: 'SELF_SIGNED_CERT_IN_CHAIN' }) }),
			responseStatusCode: undefined,
			send: () => { },
			close: () => { },
		});
		const adapted = toMissionControlSocket(socket as unknown as InstanceType<typeof globalThis.WebSocket>);
		const received: unknown[] = [];
		adapted.on('open', () => received.push('open'));
		adapted.on('message', data => received.push(data.toString()));
		adapted.on('close', code => received.push(code));
		adapted.on('error', error => received.push(getConnectionTelemetryError(getConnectionDiagnosticError(error))));
		target.dispatchEvent(new globalThis.Event('open'));
		target.dispatchEvent(new MessageEvent('message', { data: '{"type":"pong"}' }));
		target.dispatchEvent(Object.assign(new globalThis.Event('close'), { code: 1006 }));
		target.dispatchEvent(new globalThis.Event('error'));
		// Closing detaches listeners so a peer that never completes the closing handshake cannot retain the relay.
		adapted.close();
		target.dispatchEvent(new MessageEvent('message', { data: 'late' }));
		assert.deepStrictEqual({ binaryType: socket.binaryType, received }, {
			binaryType: 'arraybuffer',
			received: ['open', '{"type":"pong"}', 1006, { errorCategory: 'tls' }],
		});
	});

	test('signing-key rotation revokes the removed key without resetting replay protection', () => {
		const original = signingFixture();
		const rotated = signingFixture('rotated-key');
		const verifier = new MissionControlControlVerifier('environment', 'owner', [original.key]);
		const accepted = original.signed('client-a', 'already-seen');
		verifier.verify(accepted);
		verifier.updateKeys([original.key, rotated.key]);
		assert.throws(() => verifier.verify(accepted), /Replay/);
		verifier.verify(rotated.signed('client-b', 'new-key'));
		verifier.updateKeys([rotated.key]);
		assert.throws(() => verifier.verify(original.signed('client-c', 'removed-key')), /Untrusted/);
	});

	test('publishes a closure after teardown and gives a successor a different generation', async () => {
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]), () => socket,
		));
		const lanes: IProtocolTransport[] = [];
		let teardownObserved = false;
		store.add(server.onConnection(lane => {
			lanes.push(lane);
			store.add(lane.onClose(() => { teardownObserved = true; }));
			store.add(lane.onMessage(message => lane.send({ jsonrpc: '2.0', id: hasKey(message, { id: true }) ? message.id : 0, result: null })));
		}));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'generation'), 1);
		socket.deliver(`${prefix}.client.client-a.to-host`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'client-a' } }, 2);
		lanes[0].dispose();
		assert.strictEqual(teardownObserved, true);
		socket.deliver(`${prefix}.client.client-a.to-host`, { jsonrpc: '2.0', id: 2, method: 'reconnect', params: { clientId: 'client-a' } }, 3);
		const frames = socket.publishes.map(frame => frame.data as { kind: string; generation?: number });
		assert.deepStrictEqual(frames.map(frame => frame.kind), ['message', 'closed', 'message']);
		assert.strictEqual(frames[0].generation, frames[1].generation);
		assert.ok(Number.isSafeInteger(frames[0].generation));
		assert.notStrictEqual(frames[0].generation, frames[2].generation);
		assert.strictEqual(lanes.length, 2);
	});

	for (const method of ['initialize', 'reconnect'] as const) {
		for (const passive of [false, true]) {
			test(`client-requested ${method} re-handshakes without a closure and requires fresh authentication, passive=${passive}`, async () => {
				await MissionControlSealing.ready();
				const sealing = store.add(new MissionControlSealing());
				const { key, signed } = signingFixture('test-key', '123');
				const groupPrefix = 'user.123.env.environment';
				const socket = new FakeWpsSocket();
				const server = store.add(new MissionControlProtocolServer(
					{ url: 'wss://wps.test/client/hubs/test', access_token: 'fake-token', groups: { control: `${groupPrefix}.control` } },
					'123', 'environment', new MissionControlControlVerifier('environment', '123', [key]),
					() => socket, error => { throw error; },
					() => new MissionControlAuthentication(sealing, '123', 'https://api.github.com', async () => Response.json({ id: 123, type: 'User' }), false),
				));
				const lanes: IProtocolTransport[] = [];
				const closedLanes: number[] = [];
				store.add(server.onConnection(lane => {
					const index = lanes.length;
					lanes.push(lane);
					store.add(lane.onClose(() => closedLanes.push(index)));
					store.add(lane.onMessage(message => {
						if (hasKey(message, { id: true })) {
							lane.send({ jsonrpc: '2.0', id: message.id, result: {} });
						}
					}));
				}));
				const ready = server.connect();
				socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
				await ready;
				socket.deliver(`${groupPrefix}.control`, signed('client-a', 'rehandshake', passive), 1);
				socket.deliverEnvelope(`${groupPrefix}.client.client-a.to-host`, {
					kind: 'message', data: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'client-a' } },
				}, 2, '123');
				const encryptionKey = sealing.advertisedKeys.find(key => key.use === 'auth-token')!;
				const token = await sealMissionControlCredential({ resource: 'https://api.github.com', token: 'owner-token', key: { ...encryptionKey, use: 'auth-token' } });
				const authentication = { resource: 'https://api.github.com', token };
				await lanes[0].relayAuthenticate!(authentication);
				const checkAuthorization = lanes[0].relayCaptureAuthorization!();
				const authenticatedBeforeRefresh: (boolean | undefined)[] = [];
				for (const id of [2, 3]) {
					socket.deliverEnvelope(`${groupPrefix}.client.client-a.to-host`, {
						kind: 'message', data: { jsonrpc: '2.0', id, method, params: { clientId: 'client-a' } },
					}, id + 1, '123');
					const successor = lanes[lanes.length - 1];
					authenticatedBeforeRefresh.push(successor.relayAuthentication?.authenticated);
					await successor.relayAuthenticate!(authentication);
				}
				assert.throws(checkAuthorization, /Relay identity authentication is required/);
				assert.throws(() => lanes[0].send({ jsonrpc: '2.0', id: 99, result: {} }), /Mission Control lane closed/);
				const successor = lanes[lanes.length - 1];
				const beforeHostClose = socket.publishes.map(frame => frame.data.kind);
				const authenticatedAfterRefresh = successor.relayAuthentication?.authenticated;
				successor.dispose();
				successor.dispose();
				assert.deepStrictEqual({
					beforeHostClose,
					afterHostClose: socket.publishes.map(frame => frame.data.kind),
					distinctGenerations: new Set(socket.publishes.map(frame => frame.data.generation)).size,
					closureMatchesSuccessor: socket.publishes[3].data.generation === socket.publishes[2].data.generation,
					authenticatedBeforeRefresh, authenticatedAfterRefresh, closedLanes,
					passive: lanes.map(lane => lane.relayPassive),
				}, {
					beforeHostClose: ['message', 'message', 'message'],
					afterHostClose: ['message', 'message', 'message', 'closed'],
					distinctGenerations: 3, closureMatchesSuccessor: true,
					authenticatedBeforeRefresh: [false, false], authenticatedAfterRefresh: true, closedLanes: [0, 1, 2],
					passive: [passive, passive, passive],
				});
			});
		}
	}

	test('records incoming and outgoing AHP traffic and errors per client and connection generation', async () => {
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const log = new NullLogService();
		const files = store.add(new FileService(log));
		store.add(files.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
		const loggers: AhpJsonlLogger[] = [];
		const generations: string[] = [];
		const disposals: sinon.SinonSpy[] = [];
		const lanes: IProtocolTransport[] = [];
		const failure = { code: -32603, message: 'ENOENT: no such file or directory, realpath \'/missing/worktree\'' };
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]), () => socket,
			undefined, undefined, undefined, undefined,
			(clientId, generation) => {
				const connectionId = `${clientId}-${generation}`;
				generations.push(connectionId);
				const logger = new AhpJsonlLogger({
					logsHome: URI.file('/logs'), logId: MISSION_CONTROL_AHP_LOG_ID, connectionId, transport: 'mission-control',
				}, files, log);
				const dispose = sinon.spy(logger, 'dispose');
				disposals.push(dispose);
				store.add({ dispose: () => dispose.restore() });
				loggers.push(logger);
				return logger;
			},
		));
		store.add(server.onConnection(lane => {
			lanes.push(lane);
			store.add(lane.onMessage(message => {
				if (hasKey(message, { id: true })) {
					lane.send({ jsonrpc: '2.0', id: message.id, error: failure });
				}
			}));
		}));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		let sequence = 0;
		for (const clientId of ['client-a', 'client-b']) {
			socket.deliver(`${prefix}.control`, signed(clientId, clientId), ++sequence);
			socket.deliver(`${prefix}.client.${clientId}.to-host`, { jsonrpc: '2.0', id: sequence, method: 'initialize', params: { clientId } }, ++sequence);
		}
		lanes[0].dispose();
		socket.deliver(`${prefix}.client.client-a.to-host`, { jsonrpc: '2.0', id: 5, method: 'reconnect', params: { clientId: 'client-a' } }, ++sequence);
		await Promise.all(loggers.map(logger => logger.flush()));
		const records = await Promise.all(loggers.map(async logger => {
			const text = (await files.readFile(logger.resource)).value.toString();
			return text.trim().split('\n').map(line => JSON.parse(line));
		}));
		server.dispose();
		assert.deepStrictEqual({
			directions: records.map(entries => entries.map(entry => entry._ahpLog.dir)),
			methods: records.map(entries => entries[0].method),
			errors: records.map(entries => entries[1].error),
			connectionIdsMatch: records.every((entries, index) => entries.every(entry => entry._ahpLog.connectionId === generations[index] && entry._ahpLog.transport === 'mission-control')),
			separateGenerations: new Set(generations).size,
			exportable: loggers.every(logger => isAhpLogFileFor(MISSION_CONTROL_AHP_LOG_ID, basename(logger.resource))),
			publishedResponses: socket.publishes.filter(frame => frame.data.kind === 'message').map(frame => frame.data.data),
			disposed: disposals.every(dispose => dispose.calledOnce),
		}, {
			directions: [['c2s', 's2c'], ['c2s', 's2c'], ['c2s', 's2c']],
			methods: ['initialize', 'initialize', 'reconnect'],
			errors: [failure, failure, failure],
			connectionIdsMatch: true, separateGenerations: 3, exportable: true,
			publishedResponses: [1, 3, 5].map(id => ({ jsonrpc: '2.0', id, error: failure })), disposed: true,
		});
	});

	test('reclaims a silent lane after the advertised window without a closure notice', async () => {
		const clock = sinon.useFakeTimers();
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]), () => socket,
		));
		store.add(toDisposable(() => clock.restore()));
		let lane: IProtocolTransport | undefined;
		let closed = false;
		store.add(server.onConnection(value => { lane = value; store.add(value.onClose(() => { closed = true; })); }));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'idle'), 1);
		const timeout = lane?.relayHandshakeMeta?.['copilot.keepAliveTimeoutMs'];
		assert.strictEqual(timeout, 900_000);
		await clock.tickAsync(899_999);
		assert.strictEqual(closed, false);
		await clock.tickAsync(1);
		assert.strictEqual(closed, true);
		assert.strictEqual(socket.publishes.length, 0);
	});

	test('serializes AHP publishes behind acknowledgements without reordering', async () => {
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket(true, true);
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]), () => socket,
		));
		store.add(server.onConnection(lane => {
			lane.send({ jsonrpc: '2.0', id: 1, result: null });
			lane.send({ jsonrpc: '2.0', id: 2, result: null });
		}));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'serial'), 1);
		const beforeAck = socket.publishes.length;
		socket.emit('message', JSON.stringify({ type: 'ack', ackId: socket.publishAckIds[0], success: true }));
		assert.deepStrictEqual({ beforeAck, ids: socket.publishes.map(frame => (frame.data.data as { id: number }).id) }, {
			beforeAck: 1, ids: [1, 2],
		});
	});

	test('overlapping handshakes replace the pending connection instead of leaving a stuck lane', async () => {
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]), () => socket,
		));
		const lanes: IProtocolTransport[] = [];
		store.add(server.onConnection(lane => {
			lanes.push(lane);
			store.add(lane.onMessage(message => {
				if (hasKey(message, { id: true }) && message.id === 2) {
					lane.send({ jsonrpc: '2.0', id: 2, result: {} });
				}
			}));
		}));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'overlap'), 1);
		socket.deliver(`${prefix}.client.client-a.to-host`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'client-a' } }, 2);
		socket.deliver(`${prefix}.client.client-a.to-host`, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { clientId: 'client-a' } }, 3);
		assert.strictEqual(lanes.length, 2);
		assert.deepStrictEqual(socket.publishes.map(frame => frame.data.kind), ['message']);
	});

	suite('host publish queue and negotiated batching', () => {
		const response = (id: number, result: string | null = null) => ({ jsonrpc: '2.0' as const, id, result });

		async function fixture(mirror?: MissionControlSessionMirror) {
			const { key, signed } = signingFixture();
			const socket = new FakeWpsSocket(true, true);
			const errors: string[] = [];
			const lanes: IProtocolTransport[] = [];
			const received: ProtocolMessage[] = [];
			const diagnostics: MissionControlPublishDiagnostic[] = [];
			const server = store.add(new MissionControlProtocolServer(
				{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control`, ...(mirror ? { ingest_ack: `${prefix}.ingest-ack` } : {}) } },
				'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
				() => socket, error => errors.push(error.message),
				undefined, undefined, mirror, undefined, event => diagnostics.push(event),
			));
			store.add(server.onConnection(lane => {
				lanes.push(lane);
				store.add(lane.onMessage(message => received.push(message)));
			}));
			const ready = server.connect();
			socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
			await ready;
			let sequence = 0;
			const deliver = (group: string, data: object, fromUserId?: string) => socket.deliverEnvelope(group, data, ++sequence, fromUserId);
			const open = (clientId = 'client-a') => {
				deliver(`${prefix}.control`, { kind: 'message', data: signed(clientId, randomUUID()) });
				return lanes[lanes.length - 1];
			};
			const advertise = (clientId = 'client-a', accepts: readonly string[] = ['batch']) =>
				deliver(`${prefix}.client.${clientId}.to-host`, { kind: 'capabilities', accepts }, 'owner');
			const ack = (index: number, success = true, error?: string) =>
				socket.emit('message', JSON.stringify({ type: 'ack', ackId: socket.publishAckIds[index], success, error: error ? { name: error, message: error } : undefined }));
			const drain = () => {
				for (let index = 0; index < socket.publishAckIds.length; index++) {
					ack(index);
				}
			};
			return { server, socket, errors, lanes, received, diagnostics, deliver, open, advertise, ack, drain };
		}

		for (const batching of [false, true]) {
			test(`pipelines a bounded chunk window without overlapping payloads, batching=${batching}`, async () => {
				const f = await fixture();
				const lane = f.open();
				if (batching) {
					f.advertise();
				}
				const large = response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES));
				lane.send(large);
				lane.send(response(2));
				lane.send({ jsonrpc: '2.0', method: 'ping' });
				const initial = f.socket.publishes.map(frame => frame.data.seq);
				f.ack(3);
				f.ack(1);
				const afterOutOfOrderAcks = f.socket.publishes.map(frame => frame.data.seq);
				f.ack(3, false, 'Forbidden');
				for (const index of [0, 5, 2]) {
					f.ack(index);
				}
				const beforeFinalAck = f.socket.publishes.map(frame => frame.data.kind);
				f.ack(4);
				const afterFinalAck = f.socket.publishes.map(frame => frame.data.kind);
				f.drain();
				const reassembler = new Reassembler();
				const reassembled = f.socket.publishes.slice(0, 6).reverse().flatMap(frame => {
					const decoded = parseInbound({ type: 'message', from: 'group', group: frame.group, dataType: 'json', data: frame.data }, { reassembler });
					return decoded.kind === 'payload' ? [decoded.payload] : [];
				});
				assert.deepStrictEqual({
					initial, afterOutOfOrderAcks, beforeFinalAck, afterFinalAck,
					reassembled: reassembled.map(payload => createHash('sha256').update(JSON.stringify(payload)).digest('hex')),
					destinations: f.socket.publishes.slice(6).map(frame => frame.group),
					errors: f.errors, closed: f.server.isClosed,
				}, {
					initial: [0, 1, 2, 3], afterOutOfOrderAcks: [0, 1, 2, 3, 4, 5],
					beforeFinalAck: Array(6).fill('chunk'), afterFinalAck: [...Array(6).fill('chunk'), 'message'],
					reassembled: [createHash('sha256').update(JSON.stringify(large)).digest('hex')],
					destinations: [`${prefix}.client.client-a.to-client`, `${prefix}.client.client-a.broadcast`],
					errors: [], closed: false,
				});
			});
		}

		test('queues every fragment of a small chunk group before receiving any acknowledgement', async () => {
			const f = await fixture();
			const lane = f.open();
			lane.send(response(1, 'x'.repeat(2 * DEFAULT_MAX_CHUNK_BYTES)));
			lane.send(response(2));
			const beforeAcks = f.socket.publishes.map(frame => ({ kind: frame.data.kind, sequence: frame.data.seq }));
			f.ack(2);
			f.ack(0);
			const beforeLastAck = f.socket.publishes.length;
			f.ack(1);
			assert.deepStrictEqual({ beforeAcks, beforeLastAck, afterLastAck: f.socket.publishes.map(frame => frame.data.kind) }, {
				beforeAcks: [0, 1, 2].map(sequence => ({ kind: 'chunk', sequence })),
				beforeLastAck: 3, afterLastAck: ['chunk', 'chunk', 'chunk', 'message'],
			});
		});

		for (const failure of ['ack rejection', 'socket send']) {
			test(`stops the chunk group and queued publication after ${failure}`, async () => {
				const f = await fixture();
				const lane = f.open();
				const large = response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES));
				if (failure === 'socket send') {
					f.socket.failPublishIndex = 2;
					assert.throws(() => lane.send(large), /Chunk socket send failed/);
				} else {
					lane.send(large);
					lane.send(response(2));
					f.ack(1, false, 'Forbidden');
				}
				f.drain();
				assert.deepStrictEqual({
					closed: f.server.isClosed, socketClosed: f.socket.closed,
					kinds: f.socket.publishes.map(frame => frame.data.kind), errors: f.errors,
				}, {
					closed: true, socketClosed: true,
					kinds: Array(failure === 'socket send' ? 2 : 4).fill('chunk'),
					errors: failure === 'socket send' ? [] : ['Mission Control WPS operation rejected: Forbidden'],
				});
			});
		}

		test('times out the oldest outstanding fragment despite newer acknowledgements', async () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = await fixture();
			const lane = f.open();
			lane.send(response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES)));
			lane.send(response(2));
			clock.tick(25_000);
			f.ack(3);
			f.ack(2);
			clock.tick(4_999);
			const beforeDeadline = f.server.isClosed;
			clock.tick(1);
			f.drain();
			assert.deepStrictEqual({
				beforeDeadline, closed: f.server.isClosed,
				kinds: f.socket.publishes.map(frame => frame.data.kind), errors: f.errors,
			}, {
				beforeDeadline: false, closed: true, kinds: Array(6).fill('chunk'),
				errors: ['Mission Control WPS acknowledgement timed out'],
			});
		});

		test('allows a progressing chunk group to outlive one acknowledgement timeout interval', async () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = await fixture();
			const lane = f.open();
			lane.send(response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES)));
			lane.send(response(2));
			clock.tick(20_000);
			for (let index = 0; index < 4; index++) {
				f.ack(index);
			}
			clock.tick(20_000);
			const beforeCompletion = f.server.isClosed;
			f.drain();
			assert.deepStrictEqual({
				beforeCompletion, closed: f.server.isClosed,
				kinds: f.socket.publishes.map(frame => frame.data.kind), errors: f.errors,
			}, { beforeCompletion: false, closed: false, kinds: [...Array(6).fill('chunk'), 'message'], errors: [] });
		});

		for (const method of ['initialize', 'reconnect']) {
			test(`keeps a chunk group ahead of its ${method} successor without a closure`, async () => {
				const f = await fixture();
				const old = f.open();
				f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 100, method: 'initialize', params: { clientId: 'client-a' } } });
				old.send(response(100));
				f.ack(0);
				old.send(response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES)));
				f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 101, method, params: { clientId: 'client-a' } } });
				f.lanes[1].send(response(101));
				const beforeAcks = f.socket.publishes.map(frame => frame.data.kind);
				f.drain();
				const oldGeneration = f.socket.publishes[0].data.generation;
				const newGeneration = f.socket.publishes.at(-1)!.data.generation;
				assert.deepStrictEqual({
					beforeAcks, publications: f.socket.publishes.map(frame => ({ kind: frame.data.kind, oldGeneration: frame.data.generation === oldGeneration })),
					distinctGeneration: newGeneration !== oldGeneration, errors: f.errors,
				}, {
					beforeAcks: ['message', ...Array(4).fill('chunk')],
					publications: [
						{ kind: 'message', oldGeneration: true }, ...Array(6).fill({ kind: 'chunk', oldGeneration: true }),
						{ kind: 'message', oldGeneration: false },
					],
					distinctGeneration: true, errors: [],
				});
			});
		}

		test('reports payload-level queue and acknowledgement timing without contents', async () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = await fixture();
			const lane = f.open();
			lane.send(response(0));
			lane.send(response(1, 'private-content'.repeat(80_000)));
			clock.tick(20);
			f.ack(0);
			clock.tick(30);
			f.ack(2);
			clock.tick(10);
			f.ack(1);
			const publications = f.diagnostics.filter(event => event.phase === 'relayPublish' && event.outcome === 'succeeded');
			const diagnostic = publications.at(-1)!;
			const bytes = f.socket.publishByteLengths.slice(1).reduce((sum, value) => sum + value, 0);
			assert.deepStrictEqual({
				count: publications.length, phase: diagnostic.phase, outcome: diagnostic.outcome,
				durationMs: diagnostic.durationMs, detail: diagnostic.detail, measurements: diagnostic.measurements,
			}, {
				count: 2, phase: 'relayPublish', outcome: 'succeeded', durationMs: 60,
				detail: `bytes=${bytes}; frames=2; queueWaitMs=20; meanAckLatencyMs=35; maxAckLatencyMs=40; peakInFlight=2`,
				measurements: { bytes, frameCount: 2, chunked: true, queueWaitMs: 20, ackLatencyMs: 70, maxAckLatencyMs: 40, peakInFlight: 2 },
			});
		});

		test('counts every in-flight chunk toward the outstanding frame limit', async () => {
			const f = await fixture();
			const lane = f.open();
			lane.send(response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES)));
			for (let index = 0; index < 506; index++) {
				lane.send(response(index + 2));
			}
			assert.throws(() => lane.send(response(508)), /ordered publish queue exceeded its limit/);
			const failure = f.diagnostics.find(event => event.phase === 'relayPublish' && event.outcome === 'failed');
			const queue = Object.fromEntries(failure!.detail!.split('; ').map(field => field.split('=')));
			assert.deepStrictEqual({
				published: f.socket.publishes.map(frame => frame.data.kind),
				closed: f.server.isClosed, errors: f.errors,
				queuedFrames: queue.queuedFrames, inFlightFrames: queue.inFlightFrames,
				lanes: queue.lanes, attemptedFrames: queue.attemptedFrames,
			}, {
				published: Array(4).fill('chunk'), closed: false,
				errors: ['Mission Control ordered publish queue exceeded its limit'],
				queuedFrames: '508', inFlightFrames: '4', lanes: '1', attemptedFrames: '1',
			});
		});

		for (const batching of [false, true]) {
			test(`completes a 599-resource restoration burst behind a large snapshot, batching=${batching}`, async () => {
				const f = await fixture();
				const lane = f.open();
				if (batching) {
					f.advertise();
				}
				const failures: string[] = [];
				const dispatched: number[] = [];
				let closed = false;
				store.add(lane.onClose(() => { closed = true; }));
				store.add(lane.onMessage(message => {
					if (!hasKey(message, { id: true, method: true })) {
						return;
					}
					dispatched.push(Number(message.id));
					queueMicrotask(() => {
						try {
							lane.send(response(Number(message.id), message.method === 'resourceRead' ? 'x'.repeat(1024) : null));
						} catch (error) {
							failures.push(error instanceof Error ? error.message : String(error));
						}
					});
				}));
				lane.send(response(0, 'x'.repeat(7_900_000)));
				for (let id = 1; id <= 599; id++) {
					f.deliver(`${prefix}.client.client-a.to-host`, {
						kind: 'message',
						data: {
							jsonrpc: '2.0', id, method: id <= 312 ? 'resourceRead' : 'resourceResolve',
							params: { channel: ROOT_STATE_URI, uri: `file:///workspace/${id}.yaml` },
						},
					});
				}
				await Promise.resolve();
				assert.deepStrictEqual({ failures: failures.length, firstFailure: failures[0], closed, errors: f.errors }, { failures: 0, firstFailure: undefined, closed: false, errors: [] });
				let acknowledged = 0;
				do {
					while (acknowledged < f.socket.publishAckIds.length) {
						f.ack(acknowledged++);
					}
					await Promise.resolve();
					await Promise.resolve();
				} while (acknowledged < f.socket.publishAckIds.length);
				const reassembler = new Reassembler();
				const replies = f.socket.publishes.flatMap(frame => {
					const decoded = parseInbound({ type: 'message', from: 'group', group: frame.group, dataType: 'json', data: frame.data }, { reassembler });
					return decoded.kind === 'payload' ? [decoded.payload] : decoded.kind === 'batch' ? decoded.payloads : [];
				});
				assert.deepStrictEqual({
					dispatched, replies: replies.map(payload => {
						const response: { readonly id?: unknown } | undefined = typeof payload === 'object' && payload !== null ? payload : undefined;
						return response?.id;
					}),
					failures, closed, hostClosed: f.server.isClosed, errors: f.errors,
				}, {
					dispatched: Array.from({ length: 599 }, (_, index) => index + 1),
					replies: Array.from({ length: 600 }, (_, index) => index),
					failures: [], closed: false, hostClosed: false, errors: [],
				});
			});
		}

		test('holds resource admission until the complete response is acknowledged, including errors', async () => {
			const f = await fixture();
			const lane = f.open();
			for (let id = 1; id <= 66; id++) {
				f.deliver(`${prefix}.client.client-a.to-host`, {
					kind: 'message', data: { jsonrpc: '2.0', id, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: `file:///workspace/${id}` } },
				});
			}
			const admitted = () => f.received.filter(message => hasKey(message, { method: true }) && message.method === 'resourceRead').length;
			const before = admitted();
			lane.send(response(1, 'x'.repeat(4 * DEFAULT_MAX_CHUNK_BYTES)));
			f.ack(0);
			await Promise.resolve();
			const afterPartialAck = admitted();
			f.drain();
			await Promise.resolve();
			const afterCompleteAck = admitted();
			lane.send({ jsonrpc: '2.0', id: 2, error: { code: -32009, message: 'Access denied' } });
			const beforeErrorAck = admitted();
			f.ack(f.socket.publishAckIds.length - 1);
			await Promise.resolve();
			assert.deepStrictEqual({
				before, afterPartialAck, afterCompleteAck, beforeErrorAck, afterErrorAck: admitted(),
				closed: f.server.isClosed, errors: f.errors,
			}, { before: 64, afterPartialAck: 64, afterCompleteAck: 65, beforeErrorAck: 65, afterErrorAck: 66, closed: false, errors: [] });
		});

		test('keeps control messages, reverse responses, and another client moving while resource admission waits', async () => {
			const f = await fixture();
			const lane = f.open();
			for (let id = 1; id <= 65; id++) {
				f.deliver(`${prefix}.client.client-a.to-host`, {
					kind: 'message', data: { jsonrpc: '2.0', id, method: 'resourceResolve', params: { channel: ROOT_STATE_URI, uri: `file:///workspace/${id}` } },
				});
			}
			f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 100, method: 'ping' } });
			f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 101, result: null } });
			const other = f.open('client-b');
			f.deliver(`${prefix}.client.client-b.to-host`, {
				kind: 'message', data: { jsonrpc: '2.0', id: 1, method: 'resourceList', params: { channel: ROOT_STATE_URI, uri: 'file:///workspace' } },
			});
			other.send(response(1));
			lane.send(response(100));
			assert.deepStrictEqual({
				received: f.received.map(message => hasKey(message, { id: true }) ? message.id : undefined),
				groups: f.socket.publishes.map(publish => publish.group),
				closed: f.server.isClosed, errors: f.errors,
			}, {
				received: [...Array.from({ length: 64 }, (_, index) => index + 1), 100, 101, 1],
				groups: [`${prefix}.client.client-b.to-client`, `${prefix}.client.client-a.to-client`],
				closed: false, errors: [],
			});
		});

		for (const budget of ['count', 'bytes']) {
			test(`bounds queued resource-request ${budget} and closes only the overloaded client`, async () => {
				const f = await fixture();
				const lane = f.open();
				let ended = false;
				store.add(lane.onClose(() => { ended = true; }));
				const deliver = (id: number, padding = '') => f.deliver(`${prefix}.client.client-a.to-host`, {
					kind: 'message',
					data: { jsonrpc: '2.0', id, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: 'file:///workspace', padding } },
				});
				for (let id = 0; id < 64; id++) {
					deliver(id);
				}
				const queued = budget === 'count' ? 1024 : 15;
				const padding = budget === 'bytes' ? 'x'.repeat(1024 * 1024) : '';
				for (let index = 0; index < queued; index++) {
					deliver(index + 64, padding);
				}
				const before = { ended, errors: [...f.errors], admitted: f.received.length };
				deliver(queued + 64, padding);
				const other = f.open('client-b');
				other.send(response(1));
				assert.deepStrictEqual({
					before, ended, errors: f.errors, admitted: f.received.length, hostClosed: f.server.isClosed,
					lastDestination: f.socket.publishes.at(-1)?.group,
				}, {
					before: { ended: false, errors: [], admitted: 64 },
					ended: true, errors: ['Mission Control resource request backlog exceeded its limit'],
					admitted: 64, hostClosed: false, lastDestination: `${prefix}.client.client-b.to-client`,
				});
			});
		}

		for (const end of ['dispose', 'replacement', 'ack rejection']) {
			test(`does not dispatch queued resource work after ${end}`, async () => {
				const f = await fixture();
				const lane = f.open();
				f.deliver(`${prefix}.client.client-a.to-host`, {
					kind: 'message', data: { jsonrpc: '2.0', id: 100, method: 'initialize', params: { clientId: 'client-a' } },
				});
				lane.send(response(100));
				f.drain();
				for (let id = 1; id <= 65; id++) {
					f.deliver(`${prefix}.client.client-a.to-host`, {
						kind: 'message', data: { jsonrpc: '2.0', id, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: `file:///workspace/${id}` } },
					});
				}
				lane.send(response(1));
				if (end === 'dispose') {
					lane.dispose();
				} else if (end === 'replacement') {
					f.deliver(`${prefix}.client.client-a.to-host`, {
						kind: 'message', data: { jsonrpc: '2.0', id: 101, method: 'reconnect', params: { clientId: 'client-a' } },
					});
				} else {
					f.ack(f.socket.publishAckIds.length - 1, false, 'Forbidden');
				}
				f.drain();
				await Promise.resolve();
				const oldReads = f.received.filter(message => hasKey(message, { method: true }) && message.method === 'resourceRead').length;
				if (end === 'replacement') {
					f.deliver(`${prefix}.client.client-a.to-host`, {
						kind: 'message', data: { jsonrpc: '2.0', id: 1, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: 'file:///workspace/replacement' } },
					});
				}
				assert.deepStrictEqual({
					oldReads,
					totalReads: f.received.filter(message => hasKey(message, { method: true }) && message.method === 'resourceRead').length,
					hostClosed: f.server.isClosed,
				}, { oldReads: 64, totalReads: end === 'replacement' ? 65 : 64, hostClosed: end === 'ack rejection' });
			});
		}

		test('rejects duplicate outstanding resource IDs but permits reuse after sending a response', async () => {
			const f = await fixture();
			const lane = f.open();
			const deliver = () => f.deliver(`${prefix}.client.client-a.to-host`, {
				kind: 'message', data: { jsonrpc: '2.0', id: 1, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: 'file:///workspace' } },
			});
			deliver();
			lane.send(response(1));
			deliver();
			const reusedBeforeAck = f.received.length;
			lane.send(response(1));
			f.drain();
			await Promise.resolve();
			deliver();
			const reused = f.received.length;
			deliver();
			assert.deepStrictEqual({ reusedBeforeAck, reused, received: f.received.length, errors: f.errors }, {
				reusedBeforeAck: 2, reused: 3, received: 3, errors: ['Mission Control resource request ID is already pending'],
			});
		});

		for (const id of [65, 'queued-resource']) {
			test(`rejects duplicate queued resource IDs: ${id}`, async () => {
				const f = await fixture();
				f.open();
				const deliver = (id: number | string) => f.deliver(`${prefix}.client.client-a.to-host`, {
					kind: 'message', data: { jsonrpc: '2.0', id, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: 'file:///workspace' } },
				});
				for (let id = 1; id <= 64; id++) {
					deliver(id);
				}
				deliver(id);
				const admitted = f.received.length;
				deliver(id);
				assert.deepStrictEqual({ admitted, received: f.received.length, errors: f.errors }, {
					admitted: 64, received: 64, errors: ['Mission Control resource request ID is already pending'],
				});
			});
		}

		test('releases a queued resource ID after its admitted response is sent', async () => {
			const f = await fixture();
			const lane = f.open();
			const deliver = (id: number) => f.deliver(`${prefix}.client.client-a.to-host`, {
				kind: 'message', data: { jsonrpc: '2.0', id, method: 'resourceRead', params: { channel: ROOT_STATE_URI, uri: 'file:///workspace' } },
			});
			for (let id = 1; id <= 65; id++) {
				deliver(id);
			}
			lane.send(response(1));
			f.drain();
			await Promise.resolve();
			lane.send(response(65));
			deliver(65);
			f.drain();
			await Promise.resolve();
			assert.deepStrictEqual({
				received: f.received.map(message => hasKey(message, { id: true }) ? message.id : undefined), errors: f.errors,
			}, { received: [...Array.from({ length: 65 }, (_, index) => index + 1), 65], errors: [] });
		});

		test('retains mirror backpressure credit until the in-flight event is acknowledged', async () => {
			const f = await fixture();
			const event = {
				type: 'event' as const, event: 'sessionLifecycle' as const, dataType: 'json' as const,
				data: { environment_id: 'environment', session_id: 'session', kind: 'completed' as const, at: '2030-01-01T00:00:00Z' },
			};
			const accepted = Array.from({ length: 128 }, () => f.server.publishMirrorEvent(event));
			const full = f.server.publishMirrorEvent(event);
			f.ack(0);
			const released = f.server.publishMirrorEvent(event);
			f.drain();
			assert.deepStrictEqual({
				accepted: accepted.every(result => result === undefined), full, released,
				published: f.socket.userEvents.length, closed: f.server.isClosed, errors: f.errors,
			}, { accepted: true, full: false, released: undefined, published: 129, closed: false, errors: [] });
		});

		test('sends immediately and packs only already-queued raw messages under one acknowledgement', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			lane.send(response(0));
			lane.send(response(1));
			lane.send(response(2));
			const beforeAck = f.socket.publishes.map(frame => frame.data.kind);
			f.ack(0);
			lane.send(response(3));
			const beforeBatchAck = f.socket.publishes.length;
			f.ack(1);
			const generation = f.socket.publishes[0].data.generation;
			assert.deepStrictEqual({
				beforeAck, beforeBatchAck, received: f.received, errors: f.errors,
				published: f.socket.publishes,
			}, {
				beforeAck: ['message'], beforeBatchAck: 2, received: [], errors: [],
				published: [
					{ group: `${prefix}.client.client-a.to-client`, data: { kind: 'message', data: response(0), generation } },
					{ group: `${prefix}.client.client-a.to-client`, data: { kind: 'batch', items: [response(1), response(2)], generation } },
					{ group: `${prefix}.client.client-a.to-client`, data: { kind: 'message', data: response(3), generation } },
				],
			});

		});

		test('reports service connection lifecycle independently of client lanes', async () => {
			const f = await fixture();
			const beforeDisposal = f.diagnostics.filter(event => event.phase === 'relayConnection').map(event => event.connected);
			f.server.dispose();
			assert.deepStrictEqual({
				beforeDisposal,
				afterDisposal: f.diagnostics.filter(event => event.phase === 'relayConnection').map(event => event.connected),
				clientLanes: f.lanes.length,
			}, { beforeDisposal: [true], afterDisposal: [true, false], clientLanes: 0 });
		});

		test('preserves pre-handshake support and snapshots queued payloads', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			f.deliver(`${prefix}.client.client-a.to-host`, {
				kind: 'message', data: { jsonrpc: '2.0', id: 0, method: 'initialize', params: { clientId: 'client-a' } },
			});
			lane.send(response(0));
			const queued = { jsonrpc: '2.0' as const, id: 1, result: { text: '\u00e9', values: [false, null, 42] } };
			lane.send(queued);
			queued.result.text = 'changed after enqueue';
			lane.send(response(2));
			f.ack(0);
			assert.deepStrictEqual(f.socket.publishes[1].data, {
				kind: 'batch', generation: f.socket.publishes[0].data.generation,
				items: [{ jsonrpc: '2.0', id: 1, result: { text: '\u00e9', values: [false, null, 42] } }, response(2)],
			});
		});

		test('returns packed queue credit without relaxing mirror backpressure', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			lane.send(response(0));
			for (let id = 1; id < 512; id++) {
				lane.send(response(id));
			}
			f.ack(0);
			for (let id = 512; id < 768; id++) {
				lane.send(response(id));
			}
			const event = {
				type: 'event' as const, event: 'sessionLifecycle' as const, dataType: 'json' as const,
				data: { environment_id: 'environment', session_id: 'session', kind: 'completed' as const, at: '2030-01-01T00:00:00Z' },
			};
			const full = f.server.publishMirrorEvent(event);
			f.ack(1);
			const freed = f.server.publishMirrorEvent(event);
			f.drain();
			assert.deepStrictEqual({
				full, freed, sizes: f.socket.publishes.map(frame => frame.data.items?.length ?? 1),
				mirrors: f.socket.userEvents.length, closed: f.server.isClosed, errors: f.errors,
			}, { full: false, freed: undefined, sizes: [1, 256, 256, 255], mirrors: 1, closed: false, errors: [] });
		});

		for (const accepts of [undefined, [], ['future']]) {
			test(`keeps legacy framing for ${JSON.stringify(accepts) ?? 'absent'} receive capabilities`, async () => {
				const f = await fixture();
				const lane = f.open();
				if (accepts) {
					f.advertise('client-a', accepts);
				}
				for (let id = 0; id < 4; id++) {
					lane.send(response(id));
				}
				f.drain();
				assert.deepStrictEqual(f.socket.publishes.map(frame => ({ kind: frame.data.kind, data: frame.data.data })), [
					{ kind: 'message', data: response(0) }, { kind: 'message', data: response(1) },
					{ kind: 'message', data: response(2) }, { kind: 'message', data: response(3) },
				]);
			});
		}

		test('isolates capabilities and preserves each client order without unrelated mirror barriers', async () => {
			const f = await fixture();
			const a = f.open();
			const b = f.open('client-b');
			f.advertise();
			a.send(response(0));
			a.send(response(1));
			a.send(response(2));
			b.send(response(3));
			b.send(response(4));
			a.send({ jsonrpc: '2.0', method: 'ping' });
			a.send({ jsonrpc: '2.0', method: 'ping' });
			a.send(response(5));
			f.server.publishMirrorEvent({
				type: 'event', event: 'sessionLifecycle', dataType: 'json',
				data: { environment_id: 'environment', session_id: 'session', kind: 'completed', at: '2030-01-01T00:00:00Z' },
			});
			a.send(response(6));
			a.send(response(7));
			f.drain();
			assert.deepStrictEqual({
				clientA: f.socket.publishes.filter(frame => frame.group.includes('.client-a.')).map(frame => ({ group: frame.group, kind: frame.data.kind, payload: frame.data.items ?? frame.data.data })),
				clientB: f.socket.publishes.filter(frame => frame.group.includes('.client-b.')).map(frame => ({ kind: frame.data.kind, payload: frame.data.data })),
				mirrors: f.socket.userEvents.map(event => event.event),
			}, {
				clientA: [
					{ group: `${prefix}.client.client-a.to-client`, kind: 'message', payload: response(0) },
					{ group: `${prefix}.client.client-a.to-client`, kind: 'batch', payload: [response(1), response(2)] },
					{ group: `${prefix}.client.client-a.broadcast`, kind: 'batch', payload: [{ jsonrpc: '2.0', method: 'ping' }, { jsonrpc: '2.0', method: 'ping' }] },
					{ group: `${prefix}.client.client-a.to-client`, kind: 'batch', payload: [response(5), response(6), response(7)] },
				],
				clientB: [{ kind: 'message', payload: response(3) }, { kind: 'message', payload: response(4) }],
				mirrors: ['sessionLifecycle'],
			});
		});

		test('requires an authenticated owner publisher on an existing to-host lane', async () => {
			const f = await fixture();
			f.advertise();
			const lane = f.open();
			for (const owner of [undefined, 'other']) {
				f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'capabilities', accepts: ['batch'] }, owner);
			}
			for (const group of [`${prefix}.control`, `${prefix}.client.client-a.to-client`, `${prefix}.client.client-a.broadcast`]) {
				f.deliver(group, { kind: 'capabilities', accepts: ['batch'] }, 'owner');
			}
			f.advertise('client-b');
			f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'capabilities', accepts: [1] }, 'owner');
			for (let id = 0; id < 3; id++) {
				lane.send(response(id));
			}
			f.drain();
			assert.deepStrictEqual({
				kinds: f.socket.publishes.map(frame => frame.data.kind), received: f.received, lanes: f.lanes.length, errors: f.errors,
			}, {
				kinds: ['message', 'message', 'message'], received: [], lanes: 1,
				errors: ['WPS publisher does not match the registered owner', 'WPS publisher does not match the registered owner', 'Invalid relay framing capabilities'],
			});
		});

		test('replaces capabilities and does not forward controls or replay duplicate advertisements', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			lane.send(response(0));
			lane.send(response(1));
			lane.send(response(2));
			f.advertise('client-a', []);
			f.socket.deliverEnvelope(`${prefix}.client.client-a.to-host`, { kind: 'capabilities', accepts: ['batch'] }, 2, 'owner');
			f.drain();
			assert.deepStrictEqual({
				kinds: f.socket.publishes.map(frame => frame.data.kind), received: f.received, errors: f.errors,
			}, { kinds: ['message', 'message', 'message'], received: [], errors: [] });
		});

		for (const method of ['initialize', 'reconnect']) {
			test(`resets negotiation on ${method} lane replacement without a predecessor closure`, async () => {
				const f = await fixture();
				const old = f.open();
				f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 100, method: 'initialize', params: { clientId: 'client-a' } } });
				old.send(response(100));
				f.advertise();
				old.send(response(1));
				old.send(response(2));
				f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 101, method, params: { clientId: 'client-a' } } });
				const successor = f.lanes[1];
				successor.send(response(101));
				successor.send(response(3));
				successor.send(response(4));
				f.drain();
				const oldGeneration = f.socket.publishes[0].data.generation;
				const newGeneration = f.socket.publishes[3].data.generation;
				const beforeAdvertisement = f.socket.publishes.map(frame => ({ kind: frame.data.kind, generation: frame.data.generation }));
				f.advertise();
				successor.send(response(5));
				successor.send(response(6));
				successor.send(response(7));
				f.drain();
				assert.notStrictEqual(oldGeneration, newGeneration);
				assert.deepStrictEqual({
					beforeAdvertisement, reNegotiated: f.socket.publishes.slice(6).map(frame => frame.data), errors: f.errors,
				}, {
					beforeAdvertisement: [
						{ kind: 'message', generation: oldGeneration }, { kind: 'message', generation: oldGeneration },
						{ kind: 'message', generation: oldGeneration },
						{ kind: 'message', generation: newGeneration }, { kind: 'message', generation: newGeneration }, { kind: 'message', generation: newGeneration },
					],
					reNegotiated: [
						{ kind: 'message', data: response(5), generation: newGeneration },
						{ kind: 'batch', items: [response(6), response(7)], generation: newGeneration },
					],
					errors: [],
				});
			});
		}

		test('does not apply advertisements on a closed lane to its successor', async () => {
			const f = await fixture();
			const old = f.open();
			f.advertise();
			old.dispose();
			f.advertise();
			f.deliver(`${prefix}.client.client-a.to-host`, { kind: 'message', data: { jsonrpc: '2.0', id: 1, method: 'reconnect', params: { clientId: 'client-a' } } });
			for (let id = 0; id < 3; id++) {
				f.lanes[1].send(response(id));
			}
			f.drain();
			assert.deepStrictEqual(f.socket.publishes.map(frame => frame.data.kind), ['closed', 'message', 'message', 'message']);
		});

		test('requires fresh negotiation after host relay recovery', async () => {
			const first = await fixture();
			const old = first.open();
			first.advertise();
			old.send(response(0));
			old.send(response(1));
			first.server.dispose();
			const recovered = await fixture();
			const lane = recovered.open();
			for (let id = 0; id < 3; id++) {
				lane.send(response(id));
			}
			recovered.drain();
			recovered.advertise();
			for (let id = 3; id < 6; id++) {
				lane.send(response(id));
			}
			recovered.drain();
			assert.notStrictEqual(first.socket.publishes[0].data.generation, recovered.socket.publishes[0].data.generation);
			assert.deepStrictEqual({
				oldKinds: first.socket.publishes.map(frame => frame.data.kind),
				recoveredKinds: recovered.socket.publishes.map(frame => frame.data.kind),
			}, { oldKinds: ['message'], recoveredKinds: ['message', 'message', 'message', 'message', 'batch'] });
		});

		test('caps batches at 256 items without reordering or nested message envelopes', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			for (let id = 0; id < 258; id++) {
				lane.send(response(id));
			}
			f.drain();
			assert.deepStrictEqual(f.socket.publishes.map(frame => frame.data.items ?? frame.data.data), [
				response(0), Array.from({ length: 256 }, (_, index) => response(index + 1)), response(257),
			]);
		});

		test('counts UTF-8 bytes and generation overhead at the exact batch size limit', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			lane.send(response(0));
			const generation = f.socket.publishes[0].data.generation;
			const overhead = Buffer.byteLength(JSON.stringify({ kind: 'batch', items: [response(1, ''), response(2, '\u00e9')], generation }));
			const large = response(1, 'x'.repeat(DEFAULT_MAX_CHUNK_BYTES - overhead));
			lane.send(large);
			lane.send(response(2, '\u00e9'));
			lane.send(response(3));
			f.drain();
			assert.deepStrictEqual({
				size: Buffer.byteLength(JSON.stringify(f.socket.publishes[1].data)),
				payloads: f.socket.publishes.map(frame => frame.data.items ?? frame.data.data),
			}, {
				size: DEFAULT_MAX_CHUNK_BYTES,
				payloads: [response(0), [large, response(2, '\u00e9')], response(3)],
			});
		});

		test('falls back to a message when batch overhead would exceed the limit', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			lane.send(response(0));
			const generation = f.socket.publishes[0].data.generation;
			const overhead = Buffer.byteLength(JSON.stringify({ kind: 'message', data: response(1, ''), generation }));
			const large = response(1, 'x'.repeat(DEFAULT_MAX_CHUNK_BYTES - overhead));
			lane.send(large);
			lane.send(response(2));
			lane.send(response(3));
			f.drain();
			assert.deepStrictEqual(f.socket.publishes.map(frame => frame.data.items ?? frame.data.data), [response(0), large, [response(2), response(3)]]);
		});

		test('preserves oversized chunk fallback and reassembly order between batches', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			const large = response(3, '\u00e9'.repeat(DEFAULT_MAX_CHUNK_BYTES));
			lane.send(response(0));
			lane.send(response(1));
			lane.send(response(2));
			lane.send(large);
			lane.send(response(4));
			lane.send(response(5));
			f.drain();
			const reassembler = new Reassembler();
			const decoded = f.socket.publishes.map(frame => parseInbound({
				type: 'message', from: 'group', group: frame.group, dataType: 'json', data: frame.data,
			}, { reassembler }));
			assert.deepStrictEqual({
				payloads: decoded.flatMap(result => result.kind === 'payload' ? [result.payload] : result.kind === 'batch' ? result.payloads : []),
				chunks: f.socket.publishes.filter(frame => frame.data.kind === 'chunk').length,
				oversized: f.socket.publishes.some(frame => Buffer.byteLength(JSON.stringify(frame.data)) > DEFAULT_MAX_CHUNK_BYTES),
				errors: f.errors,
			}, { payloads: [response(0), response(1), response(2), large, response(4), response(5)], chunks: 3, oversized: false, errors: [] });
		});

		test('treats Duplicate batch acknowledgements as success and ignores acknowledgements for packed unsent frames', async () => {
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			for (let id = 0; id < 4; id++) {
				lane.send(response(id));
			}
			f.ack(0);
			lane.send(response(4));
			f.socket.emit('message', JSON.stringify({ type: 'ack', ackId: f.socket.publishAckIds[1] + 1, success: false }));
			const beforeAck = f.socket.publishes.length;
			f.ack(1, false, 'Duplicate');
			assert.deepStrictEqual({
				beforeAck, kinds: f.socket.publishes.map(frame => frame.data.kind), errors: f.errors, closed: f.server.isClosed,
			}, { beforeAck: 2, kinds: ['message', 'batch', 'message'], errors: [], closed: false });
		});

		for (const failure of ['ack rejection', 'socket send']) {
			test(`closes the host and stops queued publication after batch ${failure}`, async () => {
				const f = await fixture();
				const lane = f.open();
				f.advertise();
				for (let id = 0; id < 4; id++) {
					lane.send(response(id));
				}
				if (failure === 'socket send') {
					f.socket.failBatchPublish = true;
					f.ack(0);
				} else {
					f.ack(0);
					lane.send(response(4));
					f.ack(1, false, 'Forbidden');
				}
				f.drain();
				assert.deepStrictEqual({
					closed: f.server.isClosed, socketClosed: f.socket.closed, kinds: f.socket.publishes.map(frame => frame.data.kind), errors: f.errors,
				}, {
					closed: true, socketClosed: true, kinds: failure === 'socket send' ? ['message'] : ['message', 'batch'],
					errors: [failure === 'socket send' ? 'Batch socket send failed' : 'Mission Control WPS operation rejected: Forbidden'],
				});
			});
		}

		test('times out a pending batch without publishing the next queued message', async () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const f = await fixture();
			const lane = f.open();
			f.advertise();
			for (let id = 0; id < 3; id++) {
				lane.send(response(id));
			}
			f.ack(0);
			lane.send(response(3));
			clock.tick(30_000);
			assert.deepStrictEqual({
				kinds: f.socket.publishes.map(frame => frame.data.kind), closed: f.server.isClosed, errors: f.errors,
			}, { kinds: ['message', 'batch'], closed: true, errors: ['Mission Control WPS acknowledgement timed out'] });
		});

		for (const budget of ['frames', 'bytes']) {
			test(`keeps the original queued ${budget} limit for supporting clients`, async () => {
				const f = await fixture();
				const lane = f.open();
				f.advertise();
				lane.send(response(0));
				const payload = budget === 'bytes' ? 'x'.repeat(800 * 1024) : null;
				const count = budget === 'bytes' ? 82 : 512;
				for (let id = 1; id < count; id++) {
					lane.send(response(id, payload));
				}
				assert.throws(() => lane.send(response(count, payload)), /ordered publish queue exceeded its limit/);
				assert.deepStrictEqual({ closed: f.server.isClosed, kinds: f.socket.publishes.map(frame => frame.data.kind) }, { closed: false, kinds: ['message'] });
			});
		}

		const mirrorFrame = (seq: number, session = 'opaque-session:/one', ns: 'ahp' | 'sdk' = 'ahp') => ({
			type: 'event' as const, event: 'sessionEvents' as const, dataType: 'json' as const,
			data: ns === 'ahp'
				? { environment_id: 'environment', session_id: session, ns, seq, at: '2030-01-01T00:00:00Z', payload: { kind: 'message' as const, data: response(seq) } }
				: { environment_id: 'environment', session_id: session, ns, seq, at: '2030-01-01T00:00:00Z', payload: { type: 'session.idle', data: {} } },
		});

		test('keeps independent clients and mirror streams in flight while one client is stalled', async () => {
			const f = await fixture();
			const a = f.open();
			const b = f.open('client-b');
			f.advertise();
			f.advertise('client-b');
			a.send(response(0));
			b.send(response(10));
			f.server.publishMirrorEvent(mirrorFrame(0));
			f.server.publishMirrorEvent(mirrorFrame(0, 'opaque-session:/one', 'sdk'));
			f.server.publishMirrorEvent(mirrorFrame(0, 'opaque-session:/two'));
			a.send(response(1));
			b.send(response(11));
			a.send(response(2));
			b.send(response(12));
			const before = { clients: f.socket.publishes.length, mirrors: f.socket.userEvents.length };
			f.ack(1);
			assert.deepStrictEqual({
				before,
				last: f.socket.publishes.at(-1)?.data.items,
				blockedClientFrames: f.socket.publishes.filter(frame => frame.group.includes('.client-a.')).length,
			}, { before: { clients: 2, mirrors: 3 }, last: [response(11), response(12)], blockedClientFrames: 1 });
			f.drain();
		});

		test('closes an overloaded client without closing the host or losing another client queue', async () => {
			const f = await fixture();
			const a = f.open();
			const b = f.open('client-b');
			a.send(response(0));
			b.send(response(1000));
			for (let id = 1; id < 511; id++) {
				a.send(response(id));
			}
			assert.throws(() => a.send(response(511)), /ordered publish queue exceeded/);
			b.send(response(1001));
			f.ack(1);
			const before = f.server.isClosed;
			f.drain();
			assert.deepStrictEqual({
				before, after: f.server.isClosed,
				clientB: f.socket.publishes.filter(frame => frame.group.includes('.client-b.')).map(frame => frame.data.data),
				clientA: f.socket.publishes.filter(frame => frame.group.includes('.client-a.')).map(frame => frame.data.kind),
				errors: f.errors,
			}, {
				before: false, after: false,
				clientB: [response(1000), response(1001)], clientA: ['message', 'closed'],
				errors: ['Mission Control ordered publish queue exceeded its limit'],
			});
		});

		test('preserves lifecycle barriers across both mirror namespaces but not unrelated sessions or clients', async () => {
			const f = await fixture();
			f.server.publishMirrorEvent(mirrorFrame(0));
			f.server.publishMirrorEvent(mirrorFrame(0, 'opaque-session:/one', 'sdk'));
			f.server.publishMirrorEvent({
				type: 'event', event: 'sessionLifecycle', dataType: 'json',
				data: { environment_id: 'environment', session_id: 'opaque-session:/one', kind: 'completed', at: '2030-01-01T00:00:00Z' },
			});
			f.server.publishMirrorEvent(mirrorFrame(1));
			f.server.publishMirrorEvent(mirrorFrame(1, 'opaque-session:/one', 'sdk'));
			f.server.publishMirrorEvent(mirrorFrame(0, 'opaque-session:/two'));
			f.open().send(response(100));
			const before = f.socket.userEvents.length;
			f.ack(0);
			const afterAhp = f.socket.userEvents.length;
			f.ack(1);
			const afterSdk = f.socket.userEvents.map(event => event.event);
			const lifecycleAck = f.socket.publishAckIds.length - 1;
			f.ack(lifecycleAck);
			assert.deepStrictEqual({
				before, afterAhp, afterSdk,
				final: f.socket.userEvents.map(event => event.event), clients: f.socket.publishes.length,
			}, {
				before: 3, afterAhp: 3,
				afterSdk: ['sessionEvents', 'sessionEvents', 'sessionEvents', 'sessionLifecycle'],
				final: ['sessionEvents', 'sessionEvents', 'sessionEvents', 'sessionLifecycle', 'sessionEvents', 'sessionEvents'],
				clients: 1,
			});
			f.drain();
		});

		test('uses only the negotiated existing mirror batch format and preserves queued frame identities', async () => {
			const f = await fixture();
			f.server.setSessionEventsFormats(['future', 'batch-v1']);
			const frames = [mirrorFrame(0), mirrorFrame(1), mirrorFrame(2)];
			for (const frame of frames) {
				f.server.publishMirrorEvent(frame);
			}
			f.ack(0);
			assert.deepStrictEqual(f.socket.userEvents.map(event => event.data), [
				frames[0].data, { kind: 'batch', items: [frames[1].data, frames[2].data] },
			]);
			f.drain();
		});

		test('keeps aggregate publish concurrency and bytes bounded across independent queues', async () => {
			const f = await fixture();
			for (let seq = 0; seq < 100; seq++) {
				f.server.publishMirrorEvent(mirrorFrame(0, `opaque:/session-${seq}`));
			}
			const g = await fixture();
			const payload = 'x'.repeat(800 * 1024);
			for (let client = 0; client < 10; client++) {
				g.open(`client-${client}`).send(response(client, payload));
			}
			assert.deepStrictEqual({
				pendingCommands: f.socket.publishAckIds.length,
				pendingLargeCommands: g.socket.publishAckIds.length,
				withinBytes: g.socket.publicationByteLengths.reduce((sum, bytes) => sum + bytes, 0) <= 4 * 1024 * 1024,
			}, { pendingCommands: 64, pendingLargeCommands: 5, withinBytes: true });
			f.drain();
			g.drain();
		});

		test('releases packed mirror queue credit only when the batch service acknowledgement arrives', async () => {
			const f = await fixture();
			f.server.setSessionEventsFormats(['batch-v1']);
			for (let seq = 0; seq < 128; seq++) {
				assert.strictEqual(f.server.publishMirrorEvent(mirrorFrame(seq)), undefined);
			}
			const full = f.server.publishMirrorEvent(mirrorFrame(128));
			f.ack(0);
			const oneReleased = f.server.publishMirrorEvent(mirrorFrame(128));
			const stillFull = f.server.publishMirrorEvent(mirrorFrame(129));
			f.ack(1);
			const batchReleased = f.server.publishMirrorEvent(mirrorFrame(129));
			f.drain();
			assert.deepStrictEqual({
				full, oneReleased, stillFull, batchReleased,
				batchSizes: f.socket.userEvents.map(event => Array.isArray(event.data.items) ? event.data.items.length : 1),
			}, { full: false, oneReleased: undefined, stillFull: false, batchReleased: undefined, batchSizes: [1, 127, 1, 1] });
		});

		test('retains every packed AHP frame until its durable ingest watermark, not the batch service ACK', async () => {
			const clock = sinon.useFakeTimers();
			store.add(toDisposable(() => clock.restore()));
			const mirror = store.add(new MissionControlSessionMirror('environment', {}, new NullLogService()));
			const session = 'custom-session:/durable';
			mirror.registerSession(session);
			const f = await fixture(mirror);
			f.server.setSessionEventsFormats(['batch-v1']);
			store.add(mirror.attach(event => f.server.publishMirrorEvent(event)));
			for (let seq = 0; seq < 3; seq++) {
				mirror.enqueue({
					channel: session, serverSeq: seq + 100, origin: undefined,
					action: { type: ActionType.SessionTitleChanged, title: `Title ${seq}` },
				}, session);
			}
			await clock.tickAsync(5);
			f.ack(0);
			f.ack(1);
			const beforeIngest = mirror.getSessionStatus(session);
			mirror.ingestAck({ watermarks: { [session]: { ahp: 2 } } });
			assert.deepStrictEqual({
				batch: f.socket.userEvents[1].data,
				retainedAfterServiceAck: beforeIngest.retainedFrames,
				retainedAfterDurableAck: mirror.getSessionStatus(session).retainedFrames,
			}, {
				batch: {
					kind: 'batch', items: [1, 2].map(seq => ({
						environment_id: 'environment', session_id: session, ns: 'ahp', seq, at: new Date(clock.now - 5).toISOString(),
						payload: {
							kind: 'message', data: {
								channel: session, serverSeq: seq + 100, action: { type: ActionType.SessionTitleChanged, title: `Title ${seq}` },
							}
						},
					}))
				},
				retainedAfterServiceAck: 3, retainedAfterDurableAck: 0,
			});
			f.server.dispose();
			mirror.dispose();
		});

		for (const formats of [undefined, [], ['future'], ['BATCH-V1']]) {
			test(`keeps single mirror frames for ${JSON.stringify(formats)} formats`, async () => {
				const f = await fixture();
				f.server.setSessionEventsFormats(formats);
				const frames = [mirrorFrame(0), mirrorFrame(1), mirrorFrame(2)];
				for (const frame of frames) {
					f.server.publishMirrorEvent(frame);
				}
				f.drain();
				assert.deepStrictEqual(f.socket.userEvents.map(event => event.data), frames.map(frame => frame.data));
			});
		}

		test('rechecks mirror capability at publish time without disrupting a client lane', async () => {
			const f = await fixture();
			const lane = f.open();
			f.server.setSessionEventsFormats(['batch-v1']);
			f.server.publishMirrorEvent(mirrorFrame(0));
			f.server.publishMirrorEvent(mirrorFrame(1));
			f.server.publishMirrorEvent(mirrorFrame(2));
			f.server.setSessionEventsFormats(undefined);
			lane.send(response(100));
			f.ack(0);
			f.server.setSessionEventsFormats(['batch-v1']);
			f.server.publishMirrorEvent(mirrorFrame(3));
			f.ack(2);
			assert.deepStrictEqual({
				events: f.socket.userEvents.map(event => event.data),
				clients: f.socket.publishes.map(frame => frame.data.kind),
				closed: f.server.isClosed,
			}, {
				events: [mirrorFrame(0).data, mirrorFrame(1).data, { kind: 'batch', items: [mirrorFrame(2).data, mirrorFrame(3).data] }],
				clients: ['message'], closed: false,
			});
			f.drain();
		});

		test('keeps an AHP sequence gap as separate publications and caps mirror batch bytes', async () => {
			const f = await fixture();
			f.server.setSessionEventsFormats(['batch-v1']);
			const frames = [mirrorFrame(0), mirrorFrame(1), mirrorFrame(3), mirrorFrame(4)];
			for (const frame of frames) {
				f.server.publishMirrorEvent(frame);
			}
			f.drain();
			const g = await fixture();
			g.server.setSessionEventsFormats(['batch-v1']);
			const large = (seq: number) => ({
				type: 'event' as const, event: 'sessionEvents' as const, dataType: 'json' as const,
				data: {
					environment_id: 'environment', session_id: 'opaque-session:/one', ns: 'ahp' as const, seq, at: '2030-01-01T00:00:00Z',
					payload: { kind: 'message' as const, data: response(seq, '\u00e9'.repeat(240_000)) },
				},
			});
			g.server.publishMirrorEvent(mirrorFrame(0));
			g.server.publishMirrorEvent(large(1));
			g.server.publishMirrorEvent(large(2));
			g.drain();
			assert.deepStrictEqual({
				events: f.socket.userEvents.map(event => event.data),
				largeFrames: g.socket.userEvents.map(event => hasKey(event.data, { kind: true })),
			}, {
				events: [frames[0].data, frames[1].data, { kind: 'batch', items: [frames[2].data, frames[3].data] }],
				largeFrames: [false, false, false],
			});
		});
	});

	test('mirrors authoritative actions as user events and accepts only signed retained backfill', async () => {
		const clock = sinon.useFakeTimers();
		store.add(toDisposable(() => clock.restore()));
		const { key, signedControl } = signingFixture();
		const socket = new FakeWpsSocket();
		const mirror = store.add(new MissionControlSessionMirror('environment', {}, new NullLogService()));
		const session = 'ahp-session:/mirror-test';
		mirror.registerSession(session);
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control`, ingest_ack: `${prefix}.ingest-ack` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]), () => socket, undefined, undefined, undefined, mirror,
		));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		store.add(mirror.attach(event => server.publishMirrorEvent(event)));
		mirror.enqueue({ channel: session, serverSeq: 7, origin: undefined, action: { type: ActionType.SessionTitleChanged, title: 'Mirrored title' } }, session);
		await clock.tickAsync(2);
		const original = socket.userEvents[0];
		assert.strictEqual(original.event, 'sessionEvents');
		assert.strictEqual(mirror.getSessionStatus(session).retainedFrames, 1);
		const request = signedControl({ kind: 'backfill_request', environment_id: 'environment', session_id: session, ns: 'ahp', from_seq: 0, to_seq: 0, request_id: 'backfill-test' }, 'backfill-nonce');
		socket.deliver(`${prefix}.control`, request, 1);
		await clock.tickAsync(2);
		assert.deepStrictEqual(socket.userEvents[1], original);
		socket.deliver(`${prefix}.ingest-ack`, { watermarks: { [session]: { ahp: 0 } } }, 2);
		assert.strictEqual(mirror.getSessionStatus(session).retainedFrames, 0);
		assert.deepStrictEqual(socket.joins, [`${prefix}.control`, `${prefix}.ingest-ack`]);
		server.dispose();
		mirror.dispose();
	});

	for (const { name, count, title } of [
		{ name: 'frame count', count: 600, title: 'Title' },
		{ name: 'byte budget', count: 48, title: 'x'.repeat(512 * 1024) },
	]) {
		test(`backpressures historical mirror ${name} without disconnecting interactive lanes`, async () => {
			const clock = sinon.useFakeTimers();
			const { key, signed } = signingFixture();
			const socket = new FakeWpsSocket(true, true);
			const mirror = store.add(new MissionControlSessionMirror('environment', {}, new NullLogService()));
			const session = 'ahp-session:/large-mirror';
			mirror.registerSession(session);
			for (let index = 0; index < count; index++) {
				assert.strictEqual(mirror.enqueue({ channel: session, serverSeq: index, origin: undefined, action: { type: ActionType.SessionTitleChanged, title: `${title} ${index}` } }, session), true);
			}
			const server = store.add(new MissionControlProtocolServer(
				{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control`, ingest_ack: `${prefix}.ingest-ack` } },
				'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
				() => socket, undefined, undefined, undefined, mirror,
			));
			store.add(server.onConnection(lane => {
				store.add(lane.onMessage(() => lane.send({ jsonrpc: '2.0', id: 1, result: null })));
			}));
			store.add(toDisposable(() => clock.restore()));
			const ready = server.connect();
			socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
			await ready;
			store.add(mirror.attach(event => server.publishMirrorEvent(event)));
			await clock.tickAsync(5);
			const beforeDrain = { sent: socket.userEvents.length, retained: mirror.getSessionStatus(session).retainedFrames, closed: server.isClosed };
			socket.deliver(`${prefix}.control`, signed('client-a', 'mirror-pressure'), 1);
			socket.deliver(`${prefix}.client.client-a.to-host`, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'client-a' } }, 2);
			for (let index = 0; index < count + 2 && socket.userEvents.length < count; index++) {
				const ackId = socket.publishAckIds[index];
				assert.ok(ackId !== undefined, 'Mirror must resume when transport capacity becomes available');
				socket.emit('message', JSON.stringify({ type: 'ack', ackId, success: true }));
				await clock.tickAsync(1);
			}
			assert.deepStrictEqual({
				beforeDrain, mirrored: socket.userEvents.length, replies: socket.publishes.length,
				retained: mirror.getSessionStatus(session).retainedFrames, failure: mirror.getSessionStatus(session).failure, closed: server.isClosed,
			}, {
				beforeDrain: { sent: 1, retained: count, closed: false }, mirrored: count, replies: 1,
				retained: count, failure: undefined, closed: false,
			});
		});
	}

	for (const status of [403, 408, 504]) {
		for (const retryFails of [false, true]) {
			test(`registration retry after HTTP ${status} waits for Retry-After and ${retryFails ? 'rejects the final failure' : 'awaits the relay handshake'}`, async () => {
				const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-registration-retry-'));
				const clock = sinon.useFakeTimers({ now: Date.UTC(2026, 9, 2), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
				let service: MissionControlEnvironment | undefined;
				try {
					const { key } = signingFixture();
					const registrations: number[] = [];
					const socket = new FakeWpsSocket();
					const socketCreated = new DeferredPromise<void>();
					let sockets = 0;
					const environment = {
						id: 'environment', kind: 'user-local', user_id: 'owner', owner_id: 'owner', owner_type: 'user',
						webpubsub: { url: 'ws://127.0.0.1/fake', access_token: 'fake-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: `${prefix}.control` } },
					};
					service = store.add(new MissionControlEnvironment({
						userDataPath: path,
						name: 'Test Machine',
						fetch: async input => {
							const url = new URL(input.toString());
							if (url.pathname.endsWith('/register')) {
								registrations.push(clock.now - Date.UTC(2026, 9, 2));
								if (registrations.length === 1) {
									return Response.json({}, { status, headers: status === 403 ? {} : { 'Retry-After': '2' } });
								}
								if (retryFails) {
									return Response.json({}, { status: 403 });
								}
							}
							return Response.json(url.pathname.endsWith('/jwks.json') ? { keys: [key] } : environment);
						},
						attach: () => toDisposable(() => { }),
						onError: () => { },
						socketFactory: () => {
							sockets++;
							socketCreated.complete();
							return socket;
						},
					}));
					const options: IMissionControlOptions = {
						baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path],
					};
					await assert.rejects(service.configure(options), { statusCode: status });
					const retryAt = status === 403 ? 0 : 2000;
					if (retryAt) {
						await clock.tickAsync(500);
					}
					let settled = false;
					const configuring = service.configure(options).finally(() => { settled = true; });
					const outcome = retryFails ? assert.rejects(configuring, { statusCode: 403 }) : configuring;
					if (retryAt) {
						await clock.tickAsync(1499);
					}
					const beforeDeadline = { registrations: [...registrations], sockets, settled };
					if (retryAt) {
						await clock.tickAsync(1);
					}
					let beforeHandshake: boolean | undefined;
					if (!retryFails) {
						await socketCreated.p;
						beforeHandshake = settled;
						socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
					}
					await outcome;
					assert.deepStrictEqual({ beforeDeadline, registrations, sockets, beforeHandshake, settled }, {
						beforeDeadline: { registrations: [0], sockets: 0, settled: false },
						registrations: [0, retryAt], sockets: retryFails ? 0 : 1,
						beforeHandshake: retryFails ? undefined : false, settled: true,
					});
				} finally {
					service?.dispose();
					clock.restore();
					await rm(path, { recursive: true });
				}
			});
		}
	}

	test('failed relay startup marks the registered environment offline with its custom name', async () => {
		const name = 'headless-build-machine';
		const path = await mkdtemp(join(tmpdir(), 'mission-control-failed-start-'));
		try {
			const { key } = signingFixture();
			const socket = new FakeWpsSocket(false);
			const requests: { path: string; status?: unknown; name?: string }[] = [];
			const fakeFetch: typeof fetch = async (input, init) => {
				const url = new URL(input.toString());
				const body = init?.body ? JSON.parse(init.body.toString()) as { status?: string; name?: string } : undefined;
				requests.push({ path: url.pathname, status: body?.status, name: body?.name });
				return Response.json(url.pathname.endsWith('jwks.json') ? { keys: [key] } : {
					id: 'environment', kind: 'user-local', user_id: 'owner', owner_id: 'owner', owner_type: 'user',
					webpubsub: { url: 'ws://127.0.0.1/fake', access_token: 'fake-wps-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: `${prefix}.control` } },
				});
			};
			const service = store.add(new MissionControlEnvironment({
				userDataPath: path,
				name: 'VS Code OSS',
				fetch: fakeFetch,
				attach: () => ({ dispose() { } }),
				onError: () => { },
				socketFactory: () => {
					queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
					return socket;
				}
			}
			));
			await assert.rejects(service.configure({ baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-local-token', roots: [path], name }), /Mission Control WPS operation rejected/);
			assert.deepStrictEqual({ requests, closed: socket.closed }, {
				requests: [
					{ path: '/cmc_internal/api/agents/environments/register', status: undefined, name },
					{ path: '/cmc_internal/api/agents/environments/.well-known/jwks.json', status: undefined, name: undefined },
					{ path: '/cmc_internal/api/agents/environments/environment/heartbeat', status: 'offline', name },
				],
				closed: true,
			});
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('preserves validated GitHub request IDs in failed registration errors', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-request-id-'));
		const requestId = 'ABCD:1234:5678:90AB:CDEF';
		const service = store.add(new MissionControlEnvironment({
			userDataPath: path,
			name: 'VS Code OSS',
			fetch: async () => Response.json({ message: 'Registration unavailable; token=private-token' }, { status: 503, headers: { 'x-github-request-id': requestId } }),
			attach: () => ({ dispose() { } }),
			onError: error => { throw error; },
		}));
		try {
			await assert.rejects(service.configure({ baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-local-token', roots: [path] }), {
				name: 'CloudSandboxRequestError',
				message: `Mission Control request failed (503) (requestId=${requestId})`,
				requestId, statusCode: 503,
			});
		} finally {
			service.dispose();
			await rm(path, { recursive: true });
		}
	});

	test('relay authentication metadata preserves the identity authority and canonical owner across handshake generations', async () => {
		await MissionControlSealing.ready();
		const sealing = store.add(new MissionControlSealing());
		const resource = 'https://api.enterprise.example';
		const authentication = new MissionControlAuthentication(sealing, '123', resource, async () => Response.json({ id: 123, type: 'User' }), false);
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'wss://wps.example.test', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => { throw error; }, () => authentication,
		));
		const lanes: IProtocolTransport[] = [];
		store.add(server.onConnection(lane => lanes.push(lane)));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'nonce-a'), 1);
		const lane = lanes[0];
		const before = lane.relayAuthentication;
		const recipient = sealing.advertisedKeys.find(key => key.use === 'auth-token');
		assert.ok(recipient && lane.relayAuthenticate);
		await lane.relayAuthenticate({
			resource,
			token: await sealMissionControlCredential({ resource, token: 'test-owner-token', key: { ...recipient, use: 'auth-token' } }),
		});
		const authorized = lane.relayAuthentication;
		authentication.beginHandshake();
		assert.deepStrictEqual({ before, authorized, after: lane.relayAuthentication }, {
			before: { resource, owner: '123', authenticated: false },
			authorized: { resource, owner: '123', authenticated: true },
			after: { resource, owner: '123', authenticated: false },
		});
	});

	test('joins verified client lanes, binds initialize, and publishes responses on to-client', async () => {
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const errors: Error[] = [];
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error),
		));
		const lanes: IProtocolTransport[] = [];
		store.add(server.onConnection(lane => {
			lanes.push(lane);
			store.add(lane.onMessage(message => lane.send({ jsonrpc: '2.0', id: hasKey(message, { id: true }) ? message.id : 0, result: null })));
		}));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'nonce-a'), 1);
		const toHost = `${prefix}.client.client-a.to-host`;
		socket.deliver(toHost, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientId: 'wrong' } }, 2);
		socket.deliver(`${prefix}.control`, signed('client-b', 'nonce-b', true), 3);
		socket.deliver(`${prefix}.client.client-b.to-host`, { jsonrpc: '2.0', id: 2, method: 'ping', params: {} }, 4);
		socket.deliver(`${prefix}.client.client-b.to-host`, { jsonrpc: '2.0', id: 2, method: 'ping', params: {} }, 4);
		let credentialLaneClosed = false;
		store.add(lanes[1].onClose(() => { credentialLaneClosed = true; }));
		socket.deliver(`${prefix}.client.client-b.to-host`, { jsonrpc: '2.0', id: 3, method: 'authenticate', params: { token: 'fake-sensitive-token' } }, 5);
		assert.deepStrictEqual({
			joins: socket.joins,
			firstClosed: socket.closed,
			secondPassive: lanes[1].relayPassive,
			publishes: socket.publishes.map(frame => frame.group),
			acks: socket.acknowledgements,
			errors: errors.map(error => error.message),
			credentialLaneClosed,
			credentialPublished: socket.publishes.some(frame => JSON.stringify(frame).includes('fake-sensitive-token')),
		}, {
			joins: [`${prefix}.control`, toHost, `${prefix}.client.client-b.to-host`],
			firstClosed: false,
			secondPassive: true,
			publishes: [`${prefix}.client.client-a.to-client`, `${prefix}.client.client-b.to-client`, `${prefix}.client.client-b.to-client`],
			acks: [1, 2, 3, 4, 4, 5],
			errors: [],
			credentialLaneClosed: true,
			credentialPublished: false,
		});
	});

	test('fresh signed spawn retries reuse the lane without changing its role', async () => {
		const { key, signed } = signingFixture();
		const socket = new FakeWpsSocket();
		const errors: string[] = [];
		const server = store.add(new MissionControlProtocolServer(
			{ url: 'ws://127.0.0.1/fake', access_token: 'fake-token', groups: { control: `${prefix}.control` } },
			'owner', 'environment', new MissionControlControlVerifier('environment', 'owner', [key]),
			() => socket, error => errors.push(error.message),
		));
		const lanes: IProtocolTransport[] = [];
		store.add(server.onConnection(lane => lanes.push(lane)));
		const ready = server.connect();
		socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' }));
		await ready;
		socket.deliver(`${prefix}.control`, signed('client-a', 'first'), 1);
		socket.deliver(`${prefix}.control`, signed('client-a', 'retry'), 2);
		socket.deliver(`${prefix}.control`, signed('client-a', 'changed-role', true), 3);
		assert.deepStrictEqual({ laneCount: lanes.length, joins: socket.joins, passive: lanes[0].relayPassive, connectionKind: lanes[0].clientConnectionKind, transportKind: lanes[0].transportKind, errors }, {
			laneCount: 1,
			joins: [`${prefix}.control`, `${prefix}.client.client-a.to-host`],
			passive: false,
			connectionKind: 'mission_control',
			transportKind: 'websocket',
			errors: ['Mission Control cannot change the role of an existing client lane'],
		});
	});

	test('registers the process identity, heartbeats, and refuses account rebinding', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-test-'));
		const clock = sinon.useFakeTimers();
		try {
			const { key } = signingFixture();
			const sockets: FakeWpsSocket[] = [];
			const errors: string[] = [];
			const diagnostics: IConnectionDiagnosticEvent[] = [];
			const requests: { path: string; bearer: boolean; body: Record<string, unknown> | undefined }[] = [];
			const environment = {
				id: 'environment', kind: 'user-local', user_id: 'owner', owner_id: 'owner', owner_type: 'user',
				webpubsub: { url: 'ws://127.0.0.1/fake', access_token: 'fake-wps-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: `${prefix}.control` } },
			};
			const fakeFetch: typeof fetch = async (input, init) => {
				const url = new URL(input.toString());
				requests.push({
					path: url.pathname,
					bearer: init?.headers !== undefined && Object.hasOwn(init.headers, 'Authorization'),
					body: init?.body ? JSON.parse(init.body.toString()) as Record<string, unknown> : undefined,
				});
				return Response.json(url.pathname.endsWith('jwks.json') ? { keys: [key] }
					: url.pathname.endsWith('/token') ? { ...environment.webpubsub, wps_endpoint: environment.webpubsub.url, expires_at: new Date(clock.now + 120_000).toISOString() } : environment);
			};
			const service = store.add(new MissionControlEnvironment({
				userDataPath: path,
				name: 'VS Code OSS',
				fetch: fakeFetch,
				attach: () => ({ dispose() { } }),
				onError: error => errors.push(error instanceof Error ? error.message : String(error)),
				onDiagnostic: event => diagnostics.push(event),
				socketFactory: () => {
					const socket = new FakeWpsSocket();
					sockets.push(socket);
					queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
					return socket;
				}
			}
			));
			const options = { baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-local-token', roots: [path], name: 'headless-build-machine' };
			await service.configure(options);
			await clock.tickAsync(60_000);
			sockets[0].emit('close', 1006);
			await clock.tickAsync(60_000);
			const persisted = (JSON.parse(await readFile(join(path, 'agent-host-mission-control-id'), 'utf8')) as { id: string }).id;
			const rebind = await service.configure({ ...options, accountId: 'other' }).then(() => 'accepted', () => 'rejected');
			await service.configure(undefined);
			assert.deepStrictEqual(diagnostics.filter(event => event.phase === 'relayDisconnected').map(event => ({ phase: event.phase, durationMs: event.durationMs })), [
				{ phase: 'relayDisconnected', durationMs: 60_000 },
			]);
			assert.deepStrictEqual(diagnostics.filter(event => event.phase === 'heartbeatResponse').map(event => event.detail), [
				'environmentId=environment; advertisedStatus=online; httpStatus=200; relayConnected=true; nextHeartbeatInMs=60000; retryAfterMs=0; requestId=none',
				'environmentId=environment; advertisedStatus=online; httpStatus=200; relayConnected=true; nextHeartbeatInMs=60000; retryAfterMs=0; requestId=none',
				'environmentId=environment; advertisedStatus=offline; httpStatus=200; relayConnected=false; nextHeartbeatInMs=60000; retryAfterMs=0; requestId=none',
			]);
			assert.deepStrictEqual(diagnostics.filter(event => event.phase === 'relay').map(event => event.outcome), ['started', 'succeeded', 'started', 'succeeded']);
			assert.deepStrictEqual({
				requests: requests.map(request => [request.path, request.bearer, request.body?.kind, request.body?.compute_id]),
				persisted: /^[0-9a-f-]{36}$/.test(persisted),
				rebind,
				controlJoined: sockets.flatMap(socket => socket.joins),
				offline: requests.at(-1)?.body?.status,
				closed: sockets.every(socket => socket.closed),
				errors,
				advertisedVersions: requests.filter(request => request.body?.capabilities).map(request => (request.body!.capabilities as { ahp_version: string }).ahp_version),
				names: requests.filter(request => request.body).map(request => request.body?.name).filter(name => name !== undefined),
			}, {
				requests: [
					['/cmc_internal/api/agents/environments/register', true, 'user-local', persisted],
					['/cmc_internal/api/agents/environments/.well-known/jwks.json', true, undefined, undefined],
					['/cmc_internal/api/agents/environments/environment/heartbeat', true, undefined, undefined],
					['/cmc_internal/api/agents/environments/environment/token', true, undefined, undefined],
					['/cmc_internal/api/agents/environments/environment/heartbeat', true, undefined, undefined],
					['/cmc_internal/api/agents/environments/environment/heartbeat', true, undefined, undefined],
				],
				persisted: true,
				rebind: 'rejected',
				controlJoined: [`${prefix}.control`, `${prefix}.control`],
				offline: 'offline',
				closed: true,
				errors: ['Mission Control WPS socket closed (code 1006)'],
				advertisedVersions: [PROTOCOL_VERSION, PROTOCOL_VERSION, PROTOCOL_VERSION],
				names: Array(4).fill('headless-build-machine'),
			});
			service.dispose();
		} finally {
			clock.restore();
			await rm(path, { recursive: true });
		}
	});

	suite('heartbeat Retry-After', () => {
		async function withEnvironment(
			replies: readonly { retryAfter?: string; status?: number; body?: string; headers?: Record<string, string> }[],
			run: (fixture: {
				service: MissionControlEnvironment;
				clock: sinon.SinonFakeTimers;
				heartbeats: { time: number; status: string }[];
				diagnostics: IConnectionDiagnosticEvent[];
				errors: string[];
				sockets: FakeWpsSocket[];
				options: IMissionControlOptions;
				changeIdentityAuthority: (base: string) => void;
				tokens: number[];
				directory: string;
				attachments: { initialRoots: readonly string[]; getRoots: () => readonly string[]; getProjects: () => readonly string[]; defaultDirectory?: string; useLocalCredentials?: boolean; rootMeta?: Record<string, unknown>; server: MissionControlProtocolServer }[];
				credentialModes: boolean[];
				readonly projectUpdates: number;
				signedSpawn: (clientId: string, nonce: string) => object;
				requests: { path: string; credential: string | null; body?: Record<string, unknown> }[];
				delayHeartbeat: () => { started: Promise<void>; complete: (response?: Response) => Promise<void> };
				delayIdentity: () => { started: Promise<void>; complete: (response: Response) => Promise<void> };
				changePolicy: (policy: Record<string, unknown> | undefined) => Promise<void>;
				refreshPolicy: () => void;
				/** Resolves once `count` errors were reported, without advancing the fake clock. */
				waitForErrors: (count: number) => Promise<void>;
				waitForCheckIns: (count: number) => Promise<void>;
				setSessionEventsFormats: (formats: readonly string[] | undefined) => void;
			}) => Promise<void>,
			bootstrapLifetime?: number,
			openWorkspace = false,
			overrides: {
				getRemoteControlPolicy?: () => Promise<Record<string, unknown> | undefined>;
				getRemoteControlAuth?: () => Promise<IRemoteControlAuthContext | undefined>;
				isDisabledByAccountPolicy?: () => Promise<boolean>;
				sessionEventsFormats?: readonly string[];
				manualPublishAcks?: boolean;
				tokenReplies?: readonly { status: number; retryAfter?: string; body: object }[];
				failSigningKeyRefresh?: boolean;
				realpath?: (path: string) => Promise<string>;
				onExcludedDirectory?: (path: string) => void;
			} = {},
		): Promise<void> {
			const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-retry-after-'));
			const clock = sinon.useFakeTimers({ now: Date.UTC(2026, 9, 2), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			let service: MissionControlEnvironment | undefined;
			try {
				const { key, signed } = signingFixture('test-key', '123');
				const heartbeats: { time: number; status: string }[] = [];
				const diagnostics: IConnectionDiagnosticEvent[] = [];
				const errors: string[] = [];
				const sockets: FakeWpsSocket[] = [];
				const tokens: number[] = [];
				const requests: { path: string; credential: string | null; body?: Record<string, unknown> }[] = [];
				const attachments: { initialRoots: readonly string[]; getRoots: () => readonly string[]; getProjects: () => readonly string[]; defaultDirectory?: string; useLocalCredentials?: boolean; rootMeta?: Record<string, unknown>; server: MissionControlProtocolServer }[] = [];
				const credentialModes: boolean[] = [];
				let useLocalCredentials = false;
				let projectUpdates = 0;
				let signingKeyRequests = 0;
				let delayedHeartbeat: { started: DeferredPromise<void>; response: DeferredPromise<Response> } | undefined;
				let delayedIdentity: { started: DeferredPromise<void>; response: DeferredPromise<Response> } | undefined;
				let policy: Record<string, unknown> | undefined;
				let policyReported: DeferredPromise<void> | undefined;
				const policyChanged = store.add(new Emitter<void>());
				const errorReported = store.add(new Emitter<void>());
				const checkInCompleted = store.add(new Emitter<void>());
				let completedCheckIns = 0;
				let identityApiBase = 'https://api.github.com';
				const identityAuthorityChanged = store.add(new Emitter<void>());
				const environment = {
					id: 'environment', kind: 'user-local', user_id: '123', owner_id: '123', owner_type: 'user',
					webpubsub: { url: 'wss://wps.test/client/hubs/test', access_token: 'fake-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: 'user.123.env.environment.control' }, session_events_formats: overrides.sessionEventsFormats, ...(bootstrapLifetime === undefined ? {} : { expires_at: new Date(clock.now + bootstrapLifetime).toISOString() }) },
				};
				service = store.add(new MissionControlEnvironment({
					userDataPath: path,
					name: 'Test Machine (VS Code OSS)',
					fetch: async (input, init) => {
						const url = new URL(input.toString());
						requests.push({ path: url.pathname, credential: new Headers(init?.headers).get('Authorization'), body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined });
						if (url.pathname.endsWith('/register')) {
							await policyReported?.complete();
							policyReported = undefined;
						}
						if (url.pathname === '/user' && delayedIdentity) {
							const delayed = delayedIdentity;
							delayedIdentity = undefined;
							await delayed.started.complete();
							return delayed.response.p;
						}
						if (url.pathname.endsWith('/jwks.json') && overrides.failSigningKeyRefresh && signingKeyRequests++ > 0) {
							return Response.json({ error_code: 'service_unavailable' }, { status: 503, headers: { 'Retry-After': '2' } });
						}
						if (url.pathname.endsWith('/token')) {
							const reply = overrides.tokenReplies?.[tokens.length];
							tokens.push(clock.now - Date.UTC(2026, 9, 2));
							if (reply) {
								return Response.json(reply.body, { status: reply.status, headers: reply.retryAfter ? { 'Retry-After': reply.retryAfter } : {} });
							}
							environment.webpubsub.expires_at = new Date(clock.now + 120_000).toISOString();
							return Response.json({ ...environment.webpubsub, session_events_formats: undefined, wps_endpoint: environment.webpubsub.url, expires_at: new Date(clock.now + 120_000).toISOString() });
						}
						if (url.pathname.endsWith('/heartbeat')) {
							const reply = replies[heartbeats.length];
							heartbeats.push({ time: clock.now - Date.UTC(2026, 9, 2), status: (JSON.parse(String(init?.body)) as { status: string }).status });
							if (delayedHeartbeat) {
								const delayed = delayedHeartbeat;
								delayedHeartbeat = undefined;
								await delayed.started.complete();
								return delayed.response.p;
							}
							const responseOptions: ResponseInit = { status: reply?.status ?? 200, headers: { ...reply?.headers, ...(reply?.retryAfter === undefined ? {} : { 'rEtRy-AfTeR': reply.retryAfter }) } };
							return reply?.body === undefined ? Response.json(environment, responseOptions) : new Response(reply.body, responseOptions);
						}
						return Response.json(url.pathname === '/user' ? { id: 123, type: 'User' } : url.pathname.endsWith('/jwks.json') ? { keys: [key] } : environment);
					},
					configureExecutionAuthentication: value => {
						const changed = useLocalCredentials !== value;
						useLocalCredentials = value;
						credentialModes.push(value);
						return changed;
					},
					attach: (server, initialRoots, getRoots, getProjects, defaultDirectory) => {
						attachments.push({ initialRoots, getRoots, getProjects, defaultDirectory, useLocalCredentials, rootMeta: server.rootMeta, server });
						return { dispose() { } };
					},
					updateProjects: async () => { projectUpdates++; },
					realpath: overrides.realpath,
					onExcludedDirectory: overrides.onExcludedDirectory,
					onError: error => {
						errors.push(error instanceof Error ? error.message : String(error));
						errorReported.fire();
					},
					onDiagnostic: event => {
						diagnostics.push(event);
						if (event.phase === 'checkIn' && event.outcome === 'succeeded') {
							completedCheckIns++;
							checkInCompleted.fire();
						}
					},
					socketFactory: () => {
						const socket = new FakeWpsSocket(true, overrides.manualPublishAcks);
						sockets.push(socket);
						queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
						return socket;
					},
					getRemoteControlPolicy: overrides.getRemoteControlPolicy ?? (async () => policy),
					getRemoteControlAuth: overrides.getRemoteControlAuth,
					isDisabledByAccountPolicy: overrides.isDisabledByAccountPolicy,
					getIdentityApiBase: () => identityApiBase,
					onDidChangeIdentityAuthority: identityAuthorityChanged.event,
					onDidChangeRemoteControlPolicy: policyChanged.event
				}
				));
				const options: IMissionControlOptions = { baseUrl: 'https://api.github.com', live: true, accountId: '123', credential: 'fake-token', roots: openWorkspace ? [path] : [] };
				await service.configure(options);
				await run({
					service, clock, heartbeats, diagnostics, errors, sockets, options, tokens, directory: path, attachments, credentialModes, requests, signedSpawn: signed,
					setSessionEventsFormats: formats => { environment.webpubsub.session_events_formats = formats; },
					get projectUpdates() { return projectUpdates; },
					delayHeartbeat: () => {
						const started = new DeferredPromise<void>();
						const response = new DeferredPromise<Response>();
						delayedHeartbeat = { started, response };
						return { started: started.p, complete: value => response.complete(value ?? Response.json(environment)) };
					},
					delayIdentity: () => {
						const started = new DeferredPromise<void>();
						const response = new DeferredPromise<Response>();
						delayedIdentity = { started, response };
						return { started: started.p, complete: value => response.complete(value) };
					},
					changePolicy: value => {
						policy = value;
						const reported = new DeferredPromise<void>();
						policyReported = reported;
						policyChanged.fire();
						return reported.p;
					},
					changeIdentityAuthority: base => {
						identityApiBase = base;
						identityAuthorityChanged.fire();
					},
					refreshPolicy: () => policyChanged.fire(),
					waitForErrors: async count => {
						while (errors.length < count) {
							await Event.toPromise(errorReported.event);
						}
					},
					waitForCheckIns: async count => {
						while (completedCheckIns < count) {
							await Event.toPromise(checkInCompleted.event);
						}
					},
				});
			} finally {
				service?.dispose();
				clock.restore();
				await rm(path, { recursive: true });
			}
		}

		test('a coded 403 rate limit preserves the relay and resumes after Retry-After', async () => {
			await withEnvironment([{}, { status: 403, retryAfter: '90', body: JSON.stringify({ error_code: 'rate_limit_exceeded', limited_resource: 'api' }) }],
				async ({ clock, sockets, heartbeats, errors }) => {
					await clock.tickAsync(149_999);
					const before = { requests: heartbeats.length, closed: sockets[0].closed };
					await clock.tickAsync(1);
					assert.deepStrictEqual({ before, heartbeats, closed: sockets[0].closed, errors }, {
						before: { requests: 2, closed: false },
						heartbeats: [{ time: 0, status: 'online' }, { time: 60_000, status: 'online' }, { time: 150_000, status: 'online' }],
						closed: false, errors: ['Mission Control request failed (403) code=rate_limit_exceeded'],
					});
				});
		});

		test('failed heartbeats slow down after the retry budget and recover without policy refreshes resetting it', async () => {
			const failure = { status: 429, retryAfter: '2', body: JSON.stringify({ error_code: 'rate_limit_exceeded' }) };
			await withEnvironment([{}, ...Array.from({ length: 8 }, () => failure), {}, failure], async ({ clock, heartbeats, sockets, errors, refreshPolicy, waitForCheckIns }) => {
				await clock.tickAsync(61_000);
				refreshPolicy();
				await clock.tickAsync(306_999);
				const beforeRecovery = { requests: heartbeats.length, closed: sockets[0].closed };
				await clock.tickAsync(1);
				await waitForCheckIns(2);
				await clock.tickAsync(62_000);
				assert.deepStrictEqual({ beforeRecovery, heartbeats, errors, closed: sockets[0].closed }, {
					beforeRecovery: { requests: 9, closed: false },
					heartbeats: [0, 60_000, 62_000, 64_000, 68_000, 128_000, 188_000, 248_000, 308_000, 368_000, 428_000, 430_000].map(time => ({ time, status: 'online' })),
					errors: Array(9).fill('Mission Control request failed (429) code=rate_limit_exceeded'),
					closed: false,
				});
			});
		});

		test('a same-valued policy refresh cannot reset failed signing-key recovery without remote work', async () => {
			await withEnvironment([], async ({ clock, heartbeats, requests, errors, refreshPolicy, waitForErrors }) => {
				// A failed refresh settles through real async work; let it be reported before moving the fake clock past it.
				await clock.tickAsync(300_000);
				await waitForErrors(1);
				await clock.tickAsync(1_000);
				refreshPolicy();
				await clock.tickAsync(59_000);
				await waitForErrors(2);
				await clock.tickAsync(60_000);
				await waitForErrors(3);
				assert.deepStrictEqual({
					signingKeyRequests: requests.filter(request => request.path.endsWith('/jwks.json')).length,
					heartbeats,
					errors,
				}, {
					signingKeyRequests: 4,
					heartbeats: [0, 60_000, 120_000, 180_000, 240_000, 300_000, 360_000, 420_000].map(time => ({ time, status: 'online' })),
					errors: Array(3).fill('Mission Control request failed (503) code=service_unavailable'),
				});
			}, undefined, false, { failSigningKeyRefresh: true });
		});

		test('heartbeat failures and disconnected-relay recovery share a retry budget without stopping recovery', async () => {
			const failure = { status: 503, retryAfter: '2', body: JSON.stringify({ error_code: 'service_unavailable' }) };
			await withEnvironment([{}, failure], async ({ clock, heartbeats, tokens, sockets, errors }) => {
				await clock.tickAsync(60_000);
				sockets[0].emit('close', 1006);
				await clock.tickAsync(127_999);
				const beforeRecovery = { tokens: [...tokens], sockets: sockets.length };
				await clock.tickAsync(1);
				assert.deepStrictEqual({ beforeRecovery, heartbeats, tokens, closed: sockets.map(socket => socket.closed), errors }, {
					beforeRecovery: { tokens: [62_000, 64_000, 68_000, 128_000], sockets: 1 },
					heartbeats: [0, 60_000, 188_000].map(time => ({ time, status: 'online' })),
					tokens: [62_000, 64_000, 68_000, 128_000, 188_000], closed: [true, false],
					errors: [
						'Mission Control request failed (503) code=service_unavailable',
						'Mission Control WPS socket closed (code 1006)',
						...Array(4).fill('Mission Control request failed (503) code=service_unavailable'),
					],
				});
			}, undefined, false, {
				tokenReplies: Array.from({ length: 4 }, () => ({ status: 503, retryAfter: '2', body: { error_code: 'service_unavailable' } })),
			});
		});

		for (const [status, code] of [[401, 'unauthenticated'], [403, 'forbidden'], [404, 'environment_not_found'], [501, 'not_implemented']] as const) {
			test(`heartbeat ${code} preserves the relay and recovers without credential reconfiguration`, async () => {
				await withEnvironment([{}, { status, body: JSON.stringify({ error_code: code }) }], async ({ clock, sockets, heartbeats, errors }) => {
					await clock.tickAsync(119_999);
					const before = { requests: heartbeats.length, closed: sockets[0].closed };
					await clock.tickAsync(1);
					assert.deepStrictEqual({ before, heartbeats, sockets: sockets.length, closed: sockets[0].closed, errors }, {
						before: { requests: 2, closed: false },
						heartbeats: [0, 60_000, 120_000].map(time => ({ time, status: 'online' })),
						sockets: 1, closed: false,
						errors: [`Mission Control request failed (${status}) code=${code}`],
					});
				});
			});
		}

		for (const [status, code] of [[429, 'rate_limit_exceeded'], [503, 'service_unavailable']] as const) {
			test(`token ${code} honors Retry-After without interrupting a live relay`, async () => {
				await withEnvironment([], async ({ clock, tokens, sockets, errors }) => {
					await clock.tickAsync(134_999);
					const beforeDeadline = tokens.length;
					await clock.tickAsync(1);
					assert.deepStrictEqual({ beforeDeadline, tokens, closed: sockets[0].closed, errors }, {
						beforeDeadline: 1, tokens: [90_000, 135_000], closed: false,
						errors: [`Mission Control request failed (${status}) code=${code}`],
					});
				}, 120_000, false, { tokenReplies: [{ status, retryAfter: '45', body: { error_code: code } }] });
			});
		}

		for (const retryAfter of [undefined, '90']) {
			test(`credential replacement after a heartbeat 401 ${retryAfter ? 'honors server pacing' : 'does not wait for background recovery'}`, async () => {
				await withEnvironment([{}, { status: 401, retryAfter }], async ({ service, options, clock, sockets, tokens, errors }) => {
					await clock.tickAsync(60_000);
					const configuring = service.configure({ ...options, credential: 'replacement-token' });
					if (retryAfter) {
						await clock.tickAsync(89_999);
						assert.deepStrictEqual({ tokens, sockets: sockets.length }, { tokens: [], sockets: 1 });
						await clock.tickAsync(1);
					}
					await configuring;
					assert.deepStrictEqual({ tokens, closed: sockets.map(socket => socket.closed), errors }, {
						tokens: [retryAfter ? 150_000 : 60_000], closed: [true, false],
						errors: ['Mission Control request failed (401)'],
					});
				});
			});
		}

		for (const [status, code] of [[401, 'unauthenticated'], [404, 'environment_not_found']] as const) {
			test(`relay recovery resumes after a token ${code} without reconfiguration`, async () => {
				await withEnvironment([], async ({ clock, tokens, sockets, errors }) => {
					sockets[0].emit('close', 1006);
					await clock.tickAsync(60_499);
					const beforeRecovery = { tokens: [...tokens], sockets: sockets.length };
					await clock.tickAsync(1);
					assert.deepStrictEqual({ beforeRecovery, tokens, closed: sockets.map(socket => socket.closed), errors }, {
						beforeRecovery: { tokens: [500], sockets: 1 },
						tokens: [500, 60_500], closed: [true, false],
						errors: ['Mission Control WPS socket closed (code 1006)', `Mission Control request failed (${status}) code=${code}`],
					});
				}, undefined, false, { tokenReplies: [{ status, body: { error_code: code } }] });
			});
		}

		test('withdrawal cancels slow recovery after a failed heartbeat', async () => {
			await withEnvironment([{}, { status: 401 }], async ({ service, options, clock, heartbeats, sockets, errors }) => {
				await clock.tickAsync(60_000);
				await service.configure(undefined, options.accountId);
				const requestsAfterWithdrawal = heartbeats.length;
				await clock.tickAsync(300_000);
				assert.deepStrictEqual({ requestsAfterWithdrawal, heartbeats, closed: sockets[0].closed, enabled: service.isEnabled, errors }, {
					requestsAfterWithdrawal: 3,
					heartbeats: [{ time: 0, status: 'online' }, { time: 60_000, status: 'online' }, { time: 60_000, status: 'offline' }],
					closed: true, enabled: false, errors: ['Mission Control request failed (401)'],
				});
			});
		});

		test('token internal_error slows down after two retries and eventually recovers', async () => {
			const random = sinon.stub(Math, 'random').returns(0);
			store.add(toDisposable(() => random.restore()));
			await withEnvironment([], async ({ clock, tokens, errors, sockets }) => {
				await clock.tickAsync(273_000);
				assert.deepStrictEqual({ tokens, errors, closed: sockets[0].closed }, {
					tokens: [90_000, 91_000, 93_000, 153_000, 213_000, 273_000],
					errors: Array(5).fill('Mission Control request failed (500) code=internal_error'), closed: false,
				});
			}, 120_000, false, {
				tokenReplies: Array.from({ length: 5 }, () => ({ status: 500, body: { error_code: 'internal_error' } })),
			});
		});

		test('token rate limits beyond the elapsed budget recover without an early retry', async () => {
			await withEnvironment([], async ({ clock, tokens, sockets, errors }) => {
				await clock.tickAsync(389_999);
				const beforeDeadline = tokens.length;
				await clock.tickAsync(1);
				assert.deepStrictEqual({ beforeDeadline, tokens, closed: sockets[0].closed, errors }, {
					beforeDeadline: 1, tokens: [90_000, 390_000], closed: false, errors: ['Mission Control request failed (429) code=rate_limit_exceeded'],
				});
			}, 120_000, false, {
				tokenReplies: [{ status: 429, retryAfter: '300', body: { error_code: 'rate_limit_exceeded' } }],
			});
		});

		test('credential reconfiguration cannot bypass a token Retry-After', async () => {
			await withEnvironment([], async ({ service, options, clock, tokens, sockets, errors }) => {
				await clock.tickAsync(100_000);
				let configured = false;
				const configuring = service.configure({ ...options, credential: 'replacement-token' }).then(() => { configured = true; });
				await clock.tickAsync(34_999);
				const beforeDeadline = { tokens: [...tokens], sockets: sockets.length, configured };
				await clock.tickAsync(1);
				await configuring;
				assert.deepStrictEqual({ beforeDeadline, tokens, sockets: sockets.length, configured, errors }, {
					beforeDeadline: { tokens: [90_000], sockets: 1, configured: false }, tokens: [90_000, 135_000], sockets: 2, configured: true,
					errors: ['Mission Control request failed (429) code=rate_limit_exceeded'],
				});
			}, 120_000, false, {
				tokenReplies: [{ status: 429, retryAfter: '45', body: { error_code: 'rate_limit_exceeded' } }],
			});
		});

		test('withdrawing cancels configuration waiting for a token Retry-After', async () => {
			await withEnvironment([], async ({ service, options, clock, tokens, sockets, errors }) => {
				await clock.tickAsync(100_000);
				const configuring = service.configure({ ...options, credential: 'replacement-token' });
				await clock.tickAsync(0);
				await service.configure(undefined, options.accountId);
				await configuring;
				await clock.tickAsync(60_000);
				assert.deepStrictEqual({ enabled: service.isEnabled, tokens, sockets: sockets.length, errors }, {
					enabled: false, tokens: [90_000], sockets: 1,
					errors: ['Mission Control request failed (429) code=rate_limit_exceeded'],
				});
			}, 120_000, false, {
				tokenReplies: [{ status: 429, retryAfter: '45', body: { error_code: 'rate_limit_exceeded' } }],
			});
		});

		test('retrying unchanged credentials still awaits recovery after a failed token refresh', async () => {
			await withEnvironment([], async ({ service, options, clock, tokens, sockets, errors }) => {
				await clock.tickAsync(100_000);
				const updated = { ...options, credential: 'replacement-token' };
				const firstFailure = assert.rejects(service.configure(updated), { statusCode: 408 });
				await clock.tickAsync(35_000);
				await firstFailure;
				await clock.tickAsync(500);
				let configured = false;
				const configuring = service.configure(updated).then(() => { configured = true; });
				await clock.tickAsync(1499);
				const beforeDeadline = { tokens: [...tokens], sockets: sockets.length, configured };
				await clock.tickAsync(1);
				await configuring;
				assert.deepStrictEqual({ beforeDeadline, tokens, sockets: sockets.length, configured, errors }, {
					beforeDeadline: { tokens: [90_000, 135_000], sockets: 1, configured: false },
					tokens: [90_000, 135_000, 137_000], sockets: 2, configured: true,
					errors: ['Mission Control request failed (429) code=rate_limit_exceeded'],
				});
			}, 120_000, false, {
				tokenReplies: [
					{ status: 429, retryAfter: '45', body: { error_code: 'rate_limit_exceeded' } },
					{ status: 408, retryAfter: '2', body: {} },
				],
			});
		});

		test('replaces mirror format declarations on heartbeat without replacing live relay lanes', async () => {
			await withEnvironment([], async ({ clock, sockets, attachments, errors, setSessionEventsFormats }) => {
				const server = attachments[0].server;
				const formats = sinon.spy(server, 'setSessionEventsFormats');
				setSessionEventsFormats(['future', 'batch-v1']);
				await clock.tickAsync(60_000);
				setSessionEventsFormats(undefined);
				await clock.tickAsync(60_000);
				assert.deepStrictEqual({
					updates: formats.args.map(args => args[0]),
					sockets: sockets.length, sameServer: attachments[0].server === server, closed: server.isClosed, errors,
				}, { updates: [['future', 'batch-v1'], undefined], sockets: 1, sameServer: true, closed: false, errors: [] });
			});
		});

		test('preserves register-negotiated mirror formats across token-only refresh and relay replacement', async () => {
			await withEnvironment([{ retryAfter: '300' }], async ({ clock, sockets, attachments, errors }) => {
				await clock.tickAsync(90_000);
				sockets[0].emit('close', 1006);
				await clock.tickAsync(2000);
				const socket = sockets.at(-1)!;
				const server = attachments.at(-1)!.server;
				const event = (seq: number) => ({
					type: 'event' as const, event: 'sessionEvents' as const, dataType: 'json' as const,
					data: { environment_id: 'environment', session_id: 'opaque:/session', ns: 'ahp' as const, seq, at: '2026-10-02T00:00:00Z', payload: { kind: 'message' as const, data: { value: seq } } },
				});
				server.publishMirrorEvent(event(0));
				server.publishMirrorEvent(event(1));
				server.publishMirrorEvent(event(2));
				socket.emit('message', JSON.stringify({ type: 'ack', ackId: socket.publishAckIds[0], success: true }));
				assert.deepStrictEqual({
					sockets: sockets.length, errors,
					events: socket.userEvents.map(frame => frame.data),
				}, { sockets: 2, errors: ['Mission Control WPS socket closed (code 1006)'], events: [event(0).data, { kind: 'batch', items: [event(1).data, event(2).data] }] });
				socket.emit('message', JSON.stringify({ type: 'ack', ackId: socket.publishAckIds[1], success: true }));
			}, 120_000, false, { sessionEventsFormats: ['batch-v1'], manualPublishAcks: true });
		});

		test('preserves client credentials, fences prior lanes on registration credential changes, and withdraws immediately', async () => {
			await withEnvironment([], async ({ service, options, sockets, attachments, signedSpawn, delayIdentity }) => {
				const openLane = (clientId: string) => {
					const server = attachments[attachments.length - 1].server;
					let lane: IProtocolTransport | undefined;
					store.add(server.onConnection(value => { lane = value; }));
					const socket = sockets[sockets.length - 1];
					socket.deliver('user.123.env.environment.control', signedSpawn(clientId, clientId), 1);
					assert.ok(lane);
					return lane;
				};
				const sealRemote = async (target: string, use: 'auth-token' | 'mcp-auth-token', token: string) => {
					const keys = attachments[attachments.length - 1].rootMeta?.['copilot.encryptionKeys'];
					assert.ok(Array.isArray(keys));
					const key = keys.find(value => hasKey(value, { keyId: true, use: true, algorithm: true, publicKey: true })
						&& value.use === use && value.algorithm === 'hpke-x25519-hkdf-sha256-aes256gcm');
					assert.ok(key && hasKey(key, { keyId: true, publicKey: true }) && typeof key.keyId === 'string' && typeof key.publicKey === 'string');
					return sealMissionControlCredential({
						resource: target, token,
						key: { key_id: key.keyId, public_key: key.publicKey, use, algorithm: 'hpke-x25519-hkdf-sha256-aes256gcm' },
					});
				};
				const resource = 'https://api.github.com';
				const remoteToken = await sealRemote(resource, 'auth-token', 'mobile-token');
				const defaultLane = openLane('default-client');
				assert.deepStrictEqual(await defaultLane.relayAuthenticate!({ resource, token: remoteToken, expiresIn: 1, scopes: ['mobile'] }), {
					resource, token: 'mobile-token', scopes: ['mobile'],
				});
				const delayed = delayIdentity();
				const pending = defaultLane.relayAuthenticate!({ resource, token: remoteToken });
				const rejected = assert.rejects(pending, /expired handshake|closed/);
				await delayed.started;
				await service.configure({ ...options, credential: 'refreshed-token' });
				await delayed.complete(Response.json({ id: 123, type: 'User' }));
				await rejected;
				await assert.rejects(defaultLane.relayAuthenticate!({ resource, token: remoteToken }), /closed/);
				const refreshed = openLane('refreshed-client');
				assert.deepStrictEqual(await refreshed.relayAuthenticate!({ resource, token: remoteToken }), { resource, token: 'mobile-token' });
				await service.configure({ ...options, credential: 'refreshed-token' });
				assert.deepStrictEqual(await refreshed.relayAuthenticate!({ resource, token: remoteToken }), { resource, token: 'mobile-token' });
				await service.configure(undefined, options.accountId);
				await assert.rejects(refreshed.relayAuthenticate!({ resource, token: remoteToken }), /closed/);
			});
		});

		test('updates canonical project folders without widening home grants or reconnecting the relay', async () => {
			await withEnvironment([], async f => {
				const home = realpathSync(f.directory);
				const defaultDirectory = await mkdtemp(join(home, '.copilot-'));
				const project = await mkdtemp(join(home, 'project-'));
				await f.service.configure({ ...f.options, roots: [home], projects: [project], defaultDirectory });
				const attachment = f.attachments.at(-1)!;
				const before = { projects: attachment.getProjects(), defaultDirectory: attachment.defaultDirectory };
				const sockets = f.sockets.length;
				await f.service.configure({ ...f.options, roots: [home], projects: [], defaultDirectory });
				assert.deepStrictEqual({
					before,
					projects: attachment.getProjects(),
					grants: attachment.getRoots(),
					newConnections: f.sockets.length - sockets,
					projectUpdates: f.projectUpdates,
				}, {
					before: { projects: [realpathSync(project)], defaultDirectory: realpathSync(defaultDirectory) },
					projects: [], grants: [home], newConnections: 0, projectUpdates: 2,
				});
			});
		});

		test('reports safe error codes without logging server messages or other response fields', async () => {
			await withEnvironment([{}, {
				status: 503,
				body: JSON.stringify({ error_code: 'backend_error', message: 'Relay unavailable; token=private-token', access_token: 'private-token', privateBody: 'private response body' }),
			}], async ({ clock, errors }) => {
				await clock.tickAsync(60_000);
				assert.deepStrictEqual(errors, ['Mission Control request failed (503) code=backend_error']);
			});
		});

		for (const header of ['ABCD:1234:5678:90AB:CDEF', 'invalid-request-id', 'ghp_secret', 'A'.repeat(129)]) {
			test(`validates GitHub request correlation on failed heartbeats: ${header}`, async () => {
				await withEnvironment([{}, { status: 503, body: '{}', headers: { 'x-github-request-id': header } }], async ({ clock, errors, diagnostics }) => {
					await clock.tickAsync(60_000);
					assert.deepStrictEqual({ errors, response: diagnostics.filter(event => event.phase === 'heartbeatResponse').at(-1)?.detail }, {
						errors: [
							`Mission Control request failed (503)${header === 'ABCD:1234:5678:90AB:CDEF' ? ` (requestId=${header})` : ''}`,
						], response: `environmentId=environment; advertisedStatus=online; httpStatus=503; relayConnected=true; nextHeartbeatInMs=0; retryAfterMs=0; requestId=${header === 'ABCD:1234:5678:90AB:CDEF' ? header : 'none'}`
					});
				});
			});
		}

		test('rotates expiring access tokens during load shedding without reconnecting a healthy socket', async () => {
			await withEnvironment([{ retryAfter: '300' }], async ({ clock, heartbeats, errors, sockets, tokens }) => {
				await clock.tickAsync(89_999);
				assert.deepStrictEqual(tokens, []);
				await clock.tickAsync(1);
				assert.deepStrictEqual({ tokens, heartbeats, sockets: sockets.length, errors }, {
					tokens: [90_000], heartbeats: [{ time: 0, status: 'online' }], sockets: 1, errors: [],
				});
			}, 120_000);
		});

		test('registers and heartbeats the same six purpose-specific keys advertised to AHP clients', async () => {
			await withEnvironment([], async ({ clock, requests, attachments }) => {
				await clock.tickAsync(60_000);
				const registration = requests.find(request => request.path.endsWith('/register'))?.body?.encryption_keys;
				assert.ok(Array.isArray(registration));
				const keys = registration.map(key => {
					assert.ok(hasKey(key, { key_id: true, use: true, algorithm: true, public_key: true }));
					return { keyId: key.key_id, use: key.use, algorithm: key.algorithm, publicKey: key.public_key };
				});
				assert.deepStrictEqual({
					purposesAndAlgorithms: keys.map(key => [key.use, key.algorithm]),
					rootKeys: attachments[0].rootMeta?.['copilot.encryptionKeys'],
					heartbeats: requests.filter(request => request.path.endsWith('/heartbeat')).map(request => request.body?.encryption_keys),
				}, {
					purposesAndAlgorithms: [
						['auth-token', 'x25519-sealedbox'],
						['auth-token', 'hpke-x25519-hkdf-sha256-aes256gcm'],
						['mcp-auth-token', 'x25519-sealedbox'],
						['mcp-auth-token', 'hpke-x25519-hkdf-sha256-aes256gcm'],
						['model-source-token', 'x25519-sealedbox'],
						['model-source-token', 'hpke-x25519-hkdf-sha256-aes256gcm'],
					],
					rootKeys: keys, heartbeats: [registration, registration],
				});
			});
		});

		test('refreshes the host-owned name on startup, periodic, recovery, and withdrawal heartbeats', async () => {
			await withEnvironment([], async ({ service, clock, requests, sockets, options }) => {
				const hostName = 'Test Machine (VS Code OSS)';
				const snapshot = () => {
					let storedName: string | undefined;
					let registrations = 0;
					for (const request of requests) {
						if (request.path.endsWith('/register')) {
							storedName = `${hostName}-assigned-${++registrations}`;
						} else if (request.path.endsWith('/heartbeat') && typeof request.body?.name === 'string') {
							storedName = request.body.name;
						}
					}
					return storedName;
				};
				const startup = snapshot();
				await clock.tickAsync(60_000);
				const periodic = snapshot();
				sockets[0].emit('close', 1006);
				await clock.tickAsync(1000);
				const recovery = snapshot();
				await service.configure(undefined);
				const withdrawal = snapshot();
				await service.configure(options);
				assert.deepStrictEqual({
					startup, periodic, recovery, withdrawal, reregistration: snapshot(),
					registrations: requests.filter(request => request.path.endsWith('/register')).map(request => request.body?.name),
					heartbeatNames: [...new Set(requests.filter(request => request.path.endsWith('/heartbeat')).map(request => request.body?.name))],
				}, {
					startup: hostName, periodic: hostName, recovery: hostName, withdrawal: hostName, reregistration: hostName,
					registrations: [hostName, hostName], heartbeatNames: [hostName],
				});
			});
		});

		test('exposes the same environment name used for registration, including an explicit override', async () => {
			await withEnvironment([], async ({ service, options, requests }) => {
				const defaultName = service.environmentName;
				await service.configure(undefined);
				const disabledName = service.environmentName;
				await service.configure({ ...options, name: 'Custom environment name' });
				assert.deepStrictEqual({
					defaultName,
					disabledName,
					configuredName: service.environmentName,
					registeredName: requests.filter(request => request.path.endsWith('/register')).at(-1)?.body?.name,
				}, {
					defaultName: 'Test Machine (VS Code OSS)',
					disabledName: 'Test Machine (VS Code OSS)',
					configuredName: 'Custom environment name',
					registeredName: 'Custom environment name',
				});
			});
		});

		for (const scenario of [
			{ name: 'delta-seconds on the initial online heartbeat', value: '120', delay: 120_000 },
			{ name: 'HTTP-date', value: new Date(Date.UTC(2026, 9, 2) + 120_000).toUTCString(), delay: 120_000 },
			{ name: 'long waits without timer overflow', value: '2147484', delay: 2_147_484_000 },
			{ name: 'the default interval when absent', value: undefined, delay: 60_000 },
			{ name: 'the default minimum for short delays', value: '10', delay: 60_000 },
			{ name: 'zero', value: '0', delay: 60_000 },
			{ name: 'a past HTTP-date', value: new Date(Date.UTC(2026, 9, 1)).toUTCString(), delay: 60_000 },
			{ name: 'negative values', value: '-1', delay: 60_000, invalid: true },
			{ name: 'fractional seconds', value: '1.5', delay: 60_000, invalid: true },
			{ name: 'malformed values', value: 'not-a-delay', delay: 60_000, invalid: true },
		]) {
			test(`honors ${scenario.name} and resumes the default cadence`, async () => {
				await withEnvironment([{ retryAfter: scenario.value }], async ({ clock, heartbeats, errors }) => {
					await clock.tickAsync(scenario.delay - 1);
					const beforeDeadline = heartbeats.length;
					await clock.tickAsync(1);
					await clock.tickAsync(59_999);
					const beforeDefaultInterval = heartbeats.length;
					await clock.tickAsync(1);
					assert.deepStrictEqual({ beforeDeadline, beforeDefaultInterval, heartbeats, errors }, {
						beforeDeadline: 1,
						beforeDefaultInterval: 2,
						heartbeats: [{ time: 0, status: 'online' }, { time: scenario.delay, status: 'online' }, { time: scenario.delay + 60_000, status: 'online' }],
						errors: scenario.invalid ? ['Mission Control heartbeat returned an invalid Retry-After header'] : [],
					});
				});
			});
		}

		for (const response of [
			{ name: '429', status: 429, error: 'Mission Control request failed (429)' },
			{ name: '503', status: 503, error: 'Mission Control request failed (503)' },
			{ name: 'invalid JSON on a successful response', status: 200, error: 'Mission Control returned invalid JSON' },
		]) {
			test(`honors the header before handling ${response.name}`, async () => {
				await withEnvironment([{}, { status: response.status, retryAfter: '240', body: 'not-json' }], async ({ clock, heartbeats, errors }) => {
					await clock.tickAsync(60_000);
					await clock.tickAsync(239_999);
					const beforeDeadline = heartbeats.length;
					await clock.tickAsync(1);
					assert.deepStrictEqual({ beforeDeadline, heartbeats, errors }, {
						beforeDeadline: 2,
						heartbeats: [{ time: 0, status: 'online' }, { time: 60_000, status: 'online' }, { time: 300_000, status: 'online' }],
						errors: [response.error],
					});
				});
			});
		}

		test('relay recovery does not bypass the heartbeat delay for its online update', async () => {
			await withEnvironment([{ retryAfter: '240' }], async ({ clock, heartbeats, errors, sockets }) => {
				sockets[0].emit('close', 1006);
				await clock.tickAsync(500);
				const socketsAfterRecovery = sockets.length;
				await clock.tickAsync(239_499);
				const beforeDeadline = heartbeats.length;
				await clock.tickAsync(1);
				assert.deepStrictEqual({ socketsAfterRecovery, beforeDeadline, heartbeats, errors }, {
					socketsAfterRecovery: 2,
					beforeDeadline: 1,
					heartbeats: [{ time: 0, status: 'online' }, { time: 240_000, status: 'online' }],
					errors: ['Mission Control WPS socket closed (code 1006)'],
				});
			});
		});

		test('disable and re-enable preserve the delay, including the offline heartbeat', async () => {
			await withEnvironment([{ retryAfter: '300' }], async ({ service, clock, heartbeats, errors, options }) => {
				await clock.tickAsync(60_000);
				await service.configure(undefined);
				await clock.tickAsync(60_000);
				const whileDisabled = heartbeats.length;
				await service.configure(options);
				await clock.tickAsync(179_999);
				const beforeDeadline = heartbeats.length;
				await clock.tickAsync(1);
				await service.configure(undefined);
				await clock.tickAsync(300_000);
				assert.deepStrictEqual({ whileDisabled, beforeDeadline, heartbeats, errors }, {
					whileDisabled: 1,
					beforeDeadline: 1,
					heartbeats: [{ time: 0, status: 'online' }, { time: 300_000, status: 'online' }, { time: 300_000, status: 'offline' }],
					errors: [],
				});
			});
		});

		test('changing the GitHub authority closes the relay immediately and withdraws registration', async () => {
			await withEnvironment([], async ({ service, clock, heartbeats, errors, sockets, changeIdentityAuthority }) => {
				changeIdentityAuthority('https://api.enterprise.test');
				const closedImmediately = sockets.every(socket => socket.closed);
				await service.configure(undefined);
				const afterWithdrawal = heartbeats.length;
				await clock.tickAsync(120_000);
				assert.deepStrictEqual({ closedImmediately, afterWithdrawal, heartbeats, errors }, {
					closedImmediately: true,
					afterWithdrawal: 2,
					heartbeats: [{ time: 0, status: 'online' }, { time: 0, status: 'offline' }],
					errors: [],
				});
			});
		});

		for (const status of [401, 403, 503]) {
			test(`credential refresh fences an old in-flight ${status} without losing Retry-After or suspending the new configuration`, async () => {
				await withEnvironment([], async ({ service, clock, options, errors, sockets, heartbeats, delayHeartbeat, requests }) => {
					const delayed = delayHeartbeat();
					await clock.tickAsync(60_000);
					await delayed.started;
					await service.configure({ ...options, credential: 'refreshed-token' });
					const beforeOldReply = { sockets: sockets.length, closed: sockets.map(socket => socket.closed) };
					await delayed.complete(new Response('{}', { status, headers: { 'Retry-After': '240' } }));
					await clock.tickAsync(239_999);
					const beforeDeadline = heartbeats.length;
					await clock.tickAsync(1);
					assert.deepStrictEqual({
						beforeOldReply, beforeDeadline, heartbeats, errors,
						latestCredential: requests.filter(request => request.path.endsWith('/heartbeat')).at(-1)?.credential,
						active: service.isEnabled && !sockets.at(-1)?.closed,
					}, {
						beforeOldReply: { sockets: 2, closed: [true, false] },
						beforeDeadline: 3,
						heartbeats: [{ time: 0, status: 'online' }, { time: 60_000, status: 'online' }, { time: 60_000, status: 'online' }, { time: 300_000, status: 'online' }],
						errors: [`Mission Control request failed (${status})`],
						latestCredential: 'Bearer refreshed-token',
						active: true,
					});
				});
			});
		}

		test('a successful stale check-in cannot replace or stop the refreshed relay', async () => {
			await withEnvironment([], async ({ service, clock, options, sockets, delayHeartbeat, requests, errors }) => {
				const delayed = delayHeartbeat();
				await clock.tickAsync(60_000);
				await delayed.started;
				await service.configure({ ...options, credential: 'refreshed-token' });
				await delayed.complete();
				await clock.tickAsync(60_000);
				assert.deepStrictEqual({
					sockets: sockets.length, closed: sockets.map(socket => socket.closed), errors,
					latestCredential: requests.filter(request => request.path.endsWith('/heartbeat')).at(-1)?.credential,
				}, {
					sockets: 2, closed: [true, false], errors: [], latestCredential: 'Bearer refreshed-token',
				});
			});
		});

		for (const openWorkspace of [false, true]) {
			test(`adds trusted same-owner roots without rebinding the ${openWorkspace ? 'initial workspace' : 'empty-window'} default`, async () => {
				await withEnvironment([], async ({ service, options, directory, attachments, sockets, requests }) => {
					const additional = await mkdtemp(join(directory, 'additional-'));
					await service.configure({ ...options, roots: [additional] });
					await service.configure({ ...options, roots: [additional] });
					const initial = openWorkspace ? [realpathSync(directory)] : [];
					assert.deepStrictEqual({
						initialRoots: attachments[0].initialRoots,
						currentRoots: attachments[0].getRoots(),
						sockets: sockets.length,
						registrations: requests.filter(request => request.path.endsWith('/register')).length,
					}, {
						initialRoots: initial, currentRoots: [...initial, realpathSync(additional)], sockets: 1, registrations: 1,
					});
				}, undefined, openWorkspace);
			});
		}

		test('withdrawal clears explicit grants and re-enables with a new registration default', async () => {
			await withEnvironment([], async ({ service, options, directory, attachments, sockets }) => {
				const workspaceA = realpathSync(directory);
				const workspaceB = realpathSync(await mkdtemp(join(directory, 'workspace-b-')));
				await service.configure({ ...options, roots: [workspaceB] });
				const whileActive = { initialRoots: attachments[0].initialRoots, roots: attachments[0].getRoots() };
				await service.configure({ ...options, roots: [workspaceB], credential: 'refreshed-token' });
				const afterCredentialRefresh = { initialRoots: attachments[1].initialRoots, roots: attachments[1].getRoots() };
				const disabling = service.configure(undefined, options.accountId);
				const withdrawnRoots = attachments[1].getRoots();
				await disabling;
				await service.configure({ ...options, roots: [workspaceB], credential: 'refreshed-token' });
				assert.deepStrictEqual({
					whileActive, afterCredentialRefresh, withdrawnRoots,
					reenabled: { initialRoots: attachments[2].initialRoots, roots: attachments[2].getRoots() },
					closed: sockets.map(socket => socket.closed),
				}, {
					whileActive: { initialRoots: [workspaceA], roots: [workspaceA, workspaceB] },
					afterCredentialRefresh: { initialRoots: [workspaceA], roots: [workspaceA, workspaceB] },
					withdrawnRoots: [],
					reenabled: { initialRoots: [workspaceB], roots: [workspaceB] },
					closed: [true, true, false],
				});
			}, undefined, true);
		});

		test('withdraws immediately during identity refresh and allows the pinned owner to reconfigure after signout', async () => {
			await withEnvironment([], async ({ service, options, sockets, delayIdentity, requests }) => {
				const delayed = delayIdentity();
				const refreshing = service.configure({ ...options, credential: 'refreshed-token' });
				await delayed.started;
				const disabling = service.configure(undefined);
				const withdrawn = { enabled: service.isEnabled, closed: sockets.every(socket => socket.closed) };
				await delayed.complete(Response.json({ id: 123, type: 'User' }));
				await Promise.all([refreshing, disabling]);
				const attachmentsBeforeReenable = sockets.length;
				await service.configure(options);
				assert.deepStrictEqual({
					withdrawn, attachmentsBeforeReenable, sockets: sockets.length,
					enabled: service.isEnabled,
					registrations: requests.filter(request => request.path.endsWith('/register')).length,
				}, {
					withdrawn: { enabled: false, closed: true }, attachmentsBeforeReenable: 1, sockets: 2, enabled: true, registrations: 2,
				});
			});
		});

		test('settings/consent disable closes ingress synchronously while the offline request is pending', async () => {
			await withEnvironment([], async ({ service, options, sockets, delayHeartbeat, clock, heartbeats }) => {
				const delayed = delayHeartbeat();
				const disabling = service.configure(undefined);
				const withdrawn = { enabled: service.isEnabled, closed: sockets.every(socket => socket.closed) };
				await delayed.started;
				await delayed.complete(new Response('{}', { headers: { 'Retry-After': '300' } }));
				await disabling;
				await service.configure(options);
				await clock.tickAsync(299_999);
				const beforeDeadline = heartbeats.length;
				await clock.tickAsync(1);
				assert.deepStrictEqual({ withdrawn, beforeDeadline, heartbeats }, {
					withdrawn: { enabled: false, closed: true },
					beforeDeadline: 2,
					heartbeats: [{ time: 0, status: 'online' }, { time: 0, status: 'offline' }, { time: 300_000, status: 'online' }],
				});
			});
		});

		test('a rejected foreign account cannot withdraw the pinned owner or close its relay', async () => {
			await withEnvironment([{ retryAfter: '300' }], async ({ service, options, sockets, clock, heartbeats, requests, errors }) => {
				await assert.rejects(service.configure({ ...options, accountId: 'other' }), /another local account/);
				const requestCount = requests.length;
				await assert.rejects(service.configure(undefined, 'other'), /Only the Agent Host owner/);
				const immediatelyAfterRefusal = {
					enabled: service.isEnabled, environmentId: service.environmentId,
					closed: sockets[0].closed, extraRequests: requests.length - requestCount,
				};
				await clock.tickAsync(299_999);
				const beforeDeadline = heartbeats.length;
				await clock.tickAsync(1);
				assert.deepStrictEqual({ immediatelyAfterRefusal, beforeDeadline, heartbeats, sockets: sockets.length, errors }, {
					immediatelyAfterRefusal: { enabled: true, environmentId: 'environment', closed: false, extraRequests: 0 },
					beforeDeadline: 1,
					heartbeats: [{ time: 0, status: 'online' }, { time: 300_000, status: 'online' }],
					sockets: 1, errors: [],
				});
			});
		});

		test('account-bound owner withdrawal is immediate and preserves Retry-After across re-enable', async () => {
			await withEnvironment([{ retryAfter: '300' }], async ({ service, options, sockets, clock, heartbeats, errors }) => {
				const disabling = service.configure(undefined, options.accountId);
				const withdrawn = { enabled: service.isEnabled, closed: sockets[0].closed };
				await disabling;
				await service.configure(options, 'other');
				await clock.tickAsync(299_999);
				const beforeDeadline = heartbeats.length;
				await clock.tickAsync(1);
				assert.deepStrictEqual({ withdrawn, beforeDeadline, heartbeats, sockets: sockets.length, errors }, {
					withdrawn: { enabled: false, closed: true },
					beforeDeadline: 1,
					heartbeats: [{ time: 0, status: 'online' }, { time: 300_000, status: 'online' }],
					sockets: 2, errors: [],
				});
			});
		});

		test('rejects owner and live scope conflicts without replacing the first grant', async () => {
			await withEnvironment([], async ({ service, options, sockets, attachments, directory }) => {
				const categories: (string | undefined)[] = [];
				for (const conflicting of [
					{ ...options, accountId: 'other', roots: [directory] },
					{ ...options, baseUrl: 'https://other.test', roots: [directory] },
					{ ...options, requireConnectionBinding: true, roots: [directory] },
				]) {
					await assert.rejects(service.configure(conflicting), error => {
						categories.push(getConnectionTelemetryError(getConnectionDiagnosticError(error)).errorCategory);
						return error instanceof Error && /another local account|already configured/.test(error.message);
					});
				}
				assert.deepStrictEqual({ enabled: service.isEnabled, sockets: sockets.length, closed: sockets[0].closed, roots: attachments[0].getRoots(), categories }, {
					enabled: true, sockets: 1, closed: false, roots: [], categories: ['conflict', 'conflict', 'conflict'],
				});
				await service.configure(undefined);
				await assert.rejects(service.configure({ ...options, accountId: 'other' }), /another local account/);
			});
		});

		test('categorizes shared directories that cannot be resolved as file-system failures', async () => {
			await withEnvironment([], async ({ service, options, directory }) => {
				await assert.rejects(service.configure({ ...options, projects: [join(directory, 'missing')] }), error =>
					getConnectionTelemetryError(getConnectionDiagnosticError(error)).errorCategory === 'fileSystem');
			});
		});

		test('grants only local directories when a mapped drive resolves to a network share', async () => {
			const mappedDrive = 'Z:\\';
			const share = '\\\\server\\share\\';
			const excluded: string[] = [];
			await withEnvironment([], async ({ service, options, directory, attachments }) => {
				const home = realpathSync(directory);
				const project = realpathSync(await mkdtemp(join(home, 'project-')));
				await service.configure(undefined, options.accountId);
				await service.configure({ ...options, roots: [home, mappedDrive, `${mappedDrive}project`], projects: [project, `${mappedDrive}project`], defaultDirectory: home });
				const attachment = attachments.at(-1)!;
				assert.deepStrictEqual({
					initialRoots: attachment.initialRoots,
					roots: attachment.getRoots(),
					projects: attachment.getProjects(),
					defaultDirectory: attachment.defaultDirectory,
					excluded,
				}, {
					initialRoots: [home], roots: [home], projects: [project], defaultDirectory: home,
					excluded: [share, `${share}project`],
				});
			}, undefined, false, {
				realpath: path => path.startsWith(mappedDrive) ? Promise.resolve(`${share}${path.slice(mappedDrive.length)}`) : fs.realpath(path),
				onExcludedDirectory: path => { excluded.push(path); },
			});
		});

		test('rejects a network-backed default directory or no remaining local root as invalid configuration', () => {
			const outcomes = [
				{ roots: ['C:\\'], defaultDirectory: '\\\\server\\home' },
				{ roots: ['\\\\server\\share\\', '\\\\wsl.localhost\\Ubuntu\\home'] },
				{ roots: [] },
			].map(directories => {
				try {
					selectLocalMissionControlDirectories(directories);
					return 'accepted';
				} catch (error) {
					return getConnectionTelemetryError(getConnectionDiagnosticError(error)).errorCategory;
				}
			});
			assert.deepStrictEqual(outcomes, ['invalidConfiguration', 'invalidConfiguration', 'accepted']);
		});

		test('reports changed and removed managed policy immediately without parsing it or losing heartbeat Retry-After', async () => {
			const policy = { mode: 'requireSSO', githubDotComOrganizations: ['octo'] };
			await withEnvironment([{ retryAfter: '300' }], async ({ changePolicy, clock, requests, heartbeats, sockets, errors }) => {
				await changePolicy(policy);
				await clock.tickAsync(1000);
				await changePolicy(undefined);
				await clock.tickAsync(298_999);
				const beforeDeadline = heartbeats.length;
				await clock.tickAsync(1);
				assert.deepStrictEqual({
					policies: requests.filter(request => request.path.endsWith('/register')).map(request => request.body?.managed_settings),
					beforeDeadline, heartbeats, sockets: sockets.length, errors,
				}, {
					policies: [undefined, { remoteControl: policy }, undefined],
					beforeDeadline: 1,
					heartbeats: [{ time: 0, status: 'online' }, { time: 300_000, status: 'online' }],
					sockets: 1, errors: [],
				});
			});
		});

		test('reconnects relay lanes when local credential delegation changes and preserves the default', async () => {
			await withEnvironment([], async ({ service, options, sockets, attachments, errors }) => {
				await service.configure({ ...options, useLocalCredentials: true });
				await service.configure({ ...options, useLocalCredentials: true });
				await service.configure({ ...options, useLocalCredentials: false });
				assert.deepStrictEqual({
					delegation: attachments.map(attachment => attachment.useLocalCredentials),
					closed: sockets.map(socket => socket.closed),
					errors,
				}, {
					delegation: [false, true, false],
					closed: [true, true, false],
					errors: [],
				});
			});
		});

		test('validates owner configuration before selecting execution credentials and attaching the relay', async () => {
			await withEnvironment([], async ({ service, options, delayIdentity, credentialModes, attachments, sockets }) => {
				const identity = delayIdentity();
				const configuring = service.configure({ ...options, useLocalCredentials: true });
				await identity.started;
				assert.deepStrictEqual({ credentialModes, connections: sockets.length }, { credentialModes: [], connections: 1 });
				await identity.complete(Response.json({ id: 123, type: 'User' }));
				await configuring;
				const wrongIdentity = delayIdentity();
				const rejected = assert.rejects(service.configure({ ...options, credential: 'wrong-owner-token', useLocalCredentials: false }), /does not match the Agent Host owner/);
				await wrongIdentity.started;
				await wrongIdentity.complete(Response.json({ id: 456, type: 'User' }));
				await rejected;
				await assert.rejects(service.configure({ ...options, accountId: 'other', useLocalCredentials: false }), /another local account/);
				await assert.rejects(service.configure({ ...options, requireConnectionBinding: true, useLocalCredentials: false }), /already configured/);
				assert.deepStrictEqual({
					credentialModes,
					delegation: attachments.map(attachment => attachment.useLocalCredentials),
					closed: sockets.map(socket => socket.closed),
				}, { credentialModes: [true], delegation: [false, true], closed: [true, false] });
			});
		});

		test('preserves execution credentials when registration is withdrawn or the mode is omitted', async () => {
			await withEnvironment([], async ({ service, options, credentialModes, attachments, sockets }) => {
				await service.configure({ ...options, useLocalCredentials: true });
				await service.configure(options);
				await service.configure(undefined, options.accountId);
				assert.deepStrictEqual({ credentialModes, closed: sockets.map(socket => socket.closed) }, { credentialModes: [true], closed: [true, true] });
				await service.configure(options);
				await service.configure({ ...options, useLocalCredentials: false });
				assert.deepStrictEqual({
					credentialModes,
					delegation: attachments.map(attachment => attachment.useLocalCredentials),
				}, { credentialModes: [true, false], delegation: [false, true, true, false] });
			});
		});

		test('keeps the validated host credential choice when registration fails', async () => {
			let policyUnavailable = false;
			await withEnvironment([], async ({ service, options, credentialModes, attachments }) => {
				await service.configure(undefined, options.accountId);
				policyUnavailable = true;
				await assert.rejects(service.configure({ ...options, useLocalCredentials: true }), /Device policy unavailable/);
				assert.deepStrictEqual({ credentialModes, enabled: service.isEnabled }, { credentialModes: [true], enabled: false });
				policyUnavailable = false;
				await service.configure(options);
				assert.deepStrictEqual({
					credentialModes,
					delegation: attachments.map(attachment => attachment.useLocalCredentials),
				}, { credentialModes: [true], delegation: [false, true] });
			}, undefined, false, {
				getRemoteControlPolicy: async () => {
					if (policyUnavailable) {
						throw new Error('Device policy unavailable');
					}
					return undefined;
				},
			});
		});

		for (const [policyKind, overrides] of [
			['remote-control', { getRemoteControlPolicy: async () => ({ mode: 'disabled' }) }],
			['account', { getRemoteControlPolicy: async () => undefined, isDisabledByAccountPolicy: async () => true }],
		] as const) {
			test(`does not register when ${policyKind} policy prohibits GitHub environments`, async () => {
				const service = store.add(new MissionControlEnvironment({
					userDataPath: join(process.cwd(), '.build', 'mission-control-policy-disabled'),
					name: 'Test Machine',
					fetch: async input => {
						registrations.push(new URL(input.toString()).pathname);
						return Response.json({ id: 123, type: 'User' });
					},
					attach: () => ({ dispose() { } }),
					onError: () => { },
					...overrides,
				}));
				const registrations: string[] = [];
				const error = await service.configure({ baseUrl: 'https://api.github.com', live: true, accountId: '123', credential: 'fake-token', roots: [] }).then(() => undefined, error => error);
				assert.deepStrictEqual({
					category: getConnectionTelemetryError(getConnectionDiagnosticError(error)).errorCategory,
					requests: registrations,
					enabled: service.isEnabled,
				}, { category: 'policy', requests: ['/user'], enabled: false });
			});
		}

		test('checks policy before recovering the relay with a rotated credential', async () => {
			let policy: Record<string, unknown> | undefined;
			await withEnvironment([], async ({ service, options, requests, sockets }) => {
				policy = { mode: 'disabled' };
				await assert.rejects(service.configure({ ...options, credential: 'rotated-token' }), /remote-control policy/);
				assert.deepStrictEqual({
					enabled: service.isEnabled,
					tokenRequests: requests.filter(request => request.path.endsWith('/token')).length,
					sockets: sockets.length,
				}, { enabled: false, tokenRequests: 0, sockets: 1 });
			}, undefined, false, { getRemoteControlPolicy: async () => policy });
		});

		test('a policy denial withdraws during a Mission Control Retry-After backoff', async () => {
			let policy: Record<string, unknown> | undefined;
			await withEnvironment([{}, { status: 403, retryAfter: '300', body: JSON.stringify({ error_code: 'rate_limit_exceeded', limited_resource: 'api' }) }],
				async ({ service, clock, refreshPolicy, waitForErrors, heartbeats, sockets, errors }) => {
					await clock.tickAsync(60_000);
					await waitForErrors(1);
					policy = { mode: 'disabled' };
					refreshPolicy();
					await waitForErrors(2);
					assert.deepStrictEqual({ enabled: service.isEnabled, closed: sockets.map(socket => socket.closed), heartbeats: heartbeats.length, errors: errors.slice(1) }, {
						enabled: false, closed: [true], heartbeats: 2,
						errors: ['GitHub environments are disabled by your organization\'s remote-control policy'],
					});
				}, undefined, false, { getRemoteControlPolicy: async () => policy });
		});

		test('re-registers a changed policy before recovering the relay', async () => {
			const requireSSO = { mode: 'requireSSO', githubDotComOrganizations: ['octo'] };
			let policy: Record<string, unknown> | undefined;
			await withEnvironment([], async ({ service, options, requests, sockets }) => {
				policy = requireSSO;
				await service.configure({ ...options, credential: 'rotated-token' });
				assert.deepStrictEqual({
					policies: requests.filter(request => request.path.endsWith('/register')).map(request => request.body?.managed_settings),
					tokenRequests: requests.filter(request => request.path.endsWith('/token')).length,
					closed: sockets.map(socket => socket.closed),
				}, { policies: [undefined, { remoteControl: requireSSO }], tokenRequests: 0, closed: [true, false] });
			}, undefined, false, { getRemoteControlPolicy: async () => policy });
		});

		test('an account policy denial withdraws even when the remote-control policy cannot be read', async () => {
			let denied = false;
			await withEnvironment([], async ({ service, refreshPolicy, waitForErrors, clock, sockets, errors }) => {
				denied = true;
				refreshPolicy();
				await waitForErrors(1);
				await clock.tickAsync(1000);
				assert.deepStrictEqual({ enabled: service.isEnabled, closed: sockets.map(socket => socket.closed), errors }, {
					enabled: false, closed: [true],
					errors: ['GitHub environments are disabled because your organization has disabled preview features'],
				});
			}, undefined, false, {
				getRemoteControlPolicy: async () => {
					if (denied) {
						throw new Error('Policy unavailable');
					}
					return undefined;
				},
				isDisabledByAccountPolicy: async () => denied,
			});
		});

		test('withdraws an existing registration when policy starts prohibiting GitHub environments', async () => {
			let policy: Record<string, unknown> | undefined;
			await withEnvironment([], async ({ service, clock, refreshPolicy, waitForErrors, heartbeats, requests, sockets, errors }) => {
				const withdrawals: string[] = [];
				store.add(service.onDidWithdrawForPolicy(reason => withdrawals.push(reason)));
				policy = { mode: 'disabled' };
				refreshPolicy();
				await waitForErrors(1);
				await clock.tickAsync(120_000);
				assert.deepStrictEqual({
					enabled: service.isEnabled,
					registrations: requests.filter(request => request.path.endsWith('/register')).length,
					heartbeats: heartbeats.map(heartbeat => heartbeat.status),
					closed: sockets.map(socket => socket.closed),
					withdrawals: withdrawals.length,
					errors,
				}, {
					enabled: false,
					registrations: 1,
					heartbeats: ['online', 'offline'],
					closed: [true],
					withdrawals: 1,
					errors: ['GitHub environments are disabled by your organization\'s remote-control policy'],
				});
			}, undefined, false, { getRemoteControlPolicy: async () => policy });
		});

		test('enforces requireSSO against getRemoteControlAuth on registration and withdraws when unsatisfied', async () => {
			const requireSSO = { mode: 'requireSSO', githubDotComOrganizations: ['approved-org'] };
			let organizations: readonly string[] = ['approved-org'];
			let authError: Error | undefined;
			await withEnvironment([], async ({ service, options, clock, refreshPolicy, waitForErrors, requests, sockets, errors }) => {
				const withdrawals: string[] = [];
				store.add(service.onDidWithdrawForPolicy(reason => withdrawals.push(reason)));
				const initialRegistrations = requests.filter(request => request.path.endsWith('/register')).map(request => request.body?.managed_settings);

				organizations = ['other-org'];
				refreshPolicy();
				await waitForErrors(1);
				await clock.tickAsync(1000);
				const afterDenial = { enabled: service.isEnabled, closed: sockets.map(socket => socket.closed), withdrawals: [...withdrawals] };

				await assert.rejects(
					service.configure(options),
					(error: unknown) => error instanceof MissionControlPolicyDisabledError && /organization approved by your administrator/.test(error.message),
				);

				authError = new Error('Copilot user lookup failed');
				await assert.rejects(service.configure(options), /Copilot user lookup failed/);

				assert.deepStrictEqual({ initialRegistrations, afterDenial, errors }, {
					initialRegistrations: [{ remoteControl: requireSSO }],
					afterDenial: {
						enabled: false,
						closed: [true],
						withdrawals: ['GitHub environments require an account in an organization approved by your administrator'],
					},
					errors: ['GitHub environments require an account in an organization approved by your administrator'],
				});
			}, undefined, false, {
				getRemoteControlPolicy: async () => requireSSO,
				getRemoteControlAuth: async () => {
					if (authError) {
						throw authError;
					}
					return { organizations };
				},
			});
		});
	});

	function createIdentityService(userData: string, computeIds: string[], names?: string[]): MissionControlEnvironment {
		const { key } = signingFixture();
		return store.add(new MissionControlEnvironment({
			userDataPath: userData,
			name: 'VS Code OSS',
			fetch: async (input, init) => {
				const url = new URL(input.toString());
				if (url.pathname.endsWith('/register')) {
					const body = JSON.parse(String(init?.body)) as { compute_id: string; name: string };
					computeIds.push(body.compute_id);
					names?.push(body.name);
				}
				return Response.json(url.pathname.endsWith('/jwks.json') ? { keys: [key] } : {
					id: 'environment', user_id: 'owner', owner_id: 'owner', owner_type: 'user', kind: 'user-local',
					webpubsub: { url: 'ws://127.0.0.1/fake', access_token: 'fake-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: `${prefix}.control` } },
				});
			},
			attach: () => ({ dispose() { } }),
			onError: error => { throw error; },
			socketFactory: () => {
				const socket = new FakeWpsSocket();
				queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
				return socket;
			}
		}
		));
	}

	test('reuses compute identity across windows and restarts, but not different user-data directories', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-identity-'));
		try {
			const computeIds: string[] = [];
			const names: string[] = [];
			const options = { baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path] };
			const createService = (userData: string) => createIdentityService(userData, computeIds, names);
			const first = createService(join(path, 'normal'));
			await Promise.all([first.configure(options), first.configure(options)]);
			const registrationsForTwoWindows = computeIds.length;
			await first.configure(undefined);
			first.dispose();
			const restarted = createService(join(path, 'normal'));
			await restarted.configure(options);
			const separateProfile = createService(join(path, 'isolated'));
			await separateProfile.configure(options);
			assert.deepStrictEqual({
				registrationsForTwoWindows,
				restartIdentityMatches: computeIds[0] === computeIds[1],
				isolatedIdentityDiffers: computeIds[0] !== computeIds[2],
				registrations: computeIds.length,
				names,
			}, {
				registrationsForTwoWindows: 1, restartIdentityMatches: true, isolatedIdentityDiffers: true, registrations: 3,
				names: ['VS Code OSS', 'VS Code OSS', 'VS Code OSS'],
			});
		} finally {
			await rm(path, { recursive: true });
		}
	});

	for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
		// Windows can deny atomic replacement while another host is reading the identity.
		(isWindows ? test : test.skip)(`retries transient ${code} when publishing the compute identity on Windows`, async () => {
			const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-rename-'));
			const computeIds: string[] = [];
			const service = createIdentityService(path, computeIds);
			const rename = sinon.stub(fs, 'rename').callThrough();
			rename.onFirstCall().rejects(Object.assign(new Error('Identity is being read'), { code }));
			try {
				await service.configure({ baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path] });
				const record: { id: string } = JSON.parse(await readFile(join(path, 'agent-host-mission-control-id'), 'utf8'));
				assert.deepStrictEqual({
					renameAttempts: rename.callCount,
					computeIds,
					files: await readdir(path),
				}, {
					renameAttempts: 2,
					computeIds: [record.id],
					files: ['agent-host-mission-control-id'],
				});
			} finally {
				rename.restore();
				service.dispose();
				await rm(path, { recursive: true });
			}
		});
	}

	for (const initialState of ['missing', 'legacy', 'copied', 'interrupted', 'completed'] as const) {
		test(`concurrent hosts converge on one compute identity with a ${initialState} record`, async () => {
			const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-concurrent-'));
			const services: MissionControlEnvironment[] = [];
			try {
				const filename = join(path, 'agent-host-mission-control-id');
				const directory = realpathSync(path);
				const initialId = randomUUID();
				if (initialState === 'legacy') {
					await writeFile(filename, initialId);
				} else if (initialState === 'copied') {
					await writeFile(filename, JSON.stringify({ version: 1, id: initialId, userDataDirectory: `${directory}-original` }));
				} else if (initialState === 'interrupted' || initialState === 'completed') {
					const initializationPath = `${filename}.${createHash('sha256').update(directory).digest('hex')}.init`;
					const record = JSON.stringify({ version: 1, id: initialId, userDataDirectory: directory });
					await writeFile(initializationPath, record);
					if (initialState === 'completed') {
						await writeFile(filename, record);
					}
				}
				const computeIds: string[] = [];
				const options = { baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path] };
				for (let index = 0; index < 10; index++) {
					services.push(createIdentityService(path, computeIds));
				}
				await Promises.settled(services.map(service => service.configure(options)));
				for (const service of services) {
					service.dispose();
				}
				const persisted: { id: string } = JSON.parse(await readFile(filename, 'utf8'));
				const restarted = createIdentityService(path, computeIds);
				services.push(restarted);
				await restarted.configure(options);
				assert.deepStrictEqual({
					registrations: computeIds.length,
					identities: [...new Set(computeIds)],
					preservedInitial: persisted.id === initialId,
					files: await readdir(path),
				}, {
					registrations: 11,
					identities: [persisted.id],
					preservedInitial: initialState === 'legacy' || initialState === 'interrupted' || initialState === 'completed',
					files: ['agent-host-mission-control-id'],
				});
			} finally {
				for (const service of services) {
					service.dispose();
				}
				await rm(path, { recursive: true });
			}
		});
	}

	test('copied identity records rotate only the copy and preserve both identities across restart', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-copy-'));
		try {
			const originalDirectory = join(path, 'original');
			const copiedDirectory = join(path, 'copy');
			const filename = 'agent-host-mission-control-id';
			const computeIds: string[] = [];
			const options = { baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path] };
			const original = createIdentityService(originalDirectory, computeIds);
			await original.configure(options);
			const originalRecord = await readFile(join(originalDirectory, filename), 'utf8');
			await mkdir(copiedDirectory);
			await copyFile(join(originalDirectory, filename), join(copiedDirectory, filename));
			const copied = createIdentityService(copiedDirectory, computeIds);
			await copied.configure(options);
			const copiedRecord: object = JSON.parse(await readFile(join(copiedDirectory, filename), 'utf8'));
			original.dispose();
			copied.dispose();
			await createIdentityService(originalDirectory, computeIds).configure(options);
			await createIdentityService(copiedDirectory, computeIds).configure(options);
			assert.deepStrictEqual({
				originalUnchanged: await readFile(join(originalDirectory, filename), 'utf8') === originalRecord,
				copyIsDistinct: computeIds[0] !== computeIds[1],
				stableOriginal: computeIds[0] === computeIds[2],
				stableCopy: computeIds[1] === computeIds[3],
				copiedRecord,
			}, {
				originalUnchanged: true, copyIsDistinct: true, stableOriginal: true, stableCopy: true,
				copiedRecord: { version: 1, id: computeIds[1], userDataDirectory: realpathSync(copiedDirectory) },
			});
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('migrates a legacy compute UUID in place without changing its identity', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-legacy-'));
		try {
			const filename = join(path, 'agent-host-mission-control-id');
			const legacyId = randomUUID();
			await writeFile(filename, legacyId, { mode: 0o600, flag: 'wx' });
			const computeIds: string[] = [];
			const options = { baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path] };
			const first = createIdentityService(path, computeIds);
			await first.configure(options);
			first.dispose();
			await createIdentityService(path, computeIds).configure(options);
			assert.deepStrictEqual({
				computeIds,
				record: JSON.parse(await readFile(filename, 'utf8')),
			}, {
				computeIds: [legacyId, legacyId],
				record: { version: 1, id: legacyId, userDataDirectory: realpathSync(path) },
			});
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('canonical directory aliases reuse the same compute identity', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-canonical-'));
		try {
			const originalDirectory = join(path, 'original');
			const alias = join(path, 'alias');
			const computeIds: string[] = [];
			const options = { baseUrl: 'http://127.0.0.1:9999/', accountId: 'owner', credential: 'fake-token', roots: [path] };
			await createIdentityService(originalDirectory, computeIds).configure(options);
			await symlink(originalDirectory, alias, 'junction');
			await createIdentityService(alias, computeIds).configure(options);
			assert.deepStrictEqual({
				sameIdentity: computeIds[0] === computeIds[1],
				record: JSON.parse(await readFile(join(alias, 'agent-host-mission-control-id'), 'utf8')),
			}, {
				sameIdentity: true,
				record: { version: 1, id: computeIds[0], userDataDirectory: realpathSync(originalDirectory) },
			});
		} finally {
			await rm(path, { recursive: true });
		}
	});

	for (const metadataKind of ['session count', 'remote-control policy'] as const) {
		test(`${metadataKind} is bounded to 60 seconds and late answers cannot register a disabled host`, async () => {
			const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-metadata-timeout-'));
			const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			try {
				const metadata = new DeferredPromise<void>();
				const started = new DeferredPromise<void>();
				const requests: string[] = [];
				const service = store.add(new MissionControlEnvironment({
					userDataPath: path,
					name: 'VS Code OSS',
					fetch: async input => {
						requests.push(input.toString());
						return Response.json({ id: 123, type: 'User' });
					},
					attach: () => { throw new Error('Timed-out registration must not attach a server'); },
					onError: error => { throw error; },
					getSessionCount: async () => {
						if (metadataKind === 'session count') {
							started.complete();
							await metadata.p;
						}
						return 42;
					},
					getRemoteControlPolicy: async () => {
						if (metadataKind === 'remote-control policy') {
							started.complete();
							await metadata.p;
						}
						return undefined;
					}
				}));
				const configuring = service.configure({ baseUrl: 'https://api.github.com', live: true, accountId: '123', credential: 'fake-token', roots: [] });
				let settled = false;
				void configuring.then(() => settled = true, () => settled = true);
				const rejected = assert.rejects(configuring, error => error instanceof Error && error.message === `Mission Control registration metadata timed out (${metadataKind})`);
				await started.p;
				await clock.tickAsync(59_999);
				assert.strictEqual(settled, false);
				await clock.tickAsync(1);
				await rejected;
				await metadata.complete();
				await clock.tickAsync(60_000);
				assert.deepStrictEqual(requests, ['https://api.github.com/user']);
				service.dispose();
			} finally {
				clock.restore();
				await rm(path, { recursive: true });
			}
		});
	}

	test('live registration waits for metadata beyond 15 seconds without bypassing device policy', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-slow-metadata-'));
		const clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		try {
			const { key } = signingFixture();
			const policyStarted = new DeferredPromise<void>();
			const policy = new DeferredPromise<Record<string, unknown>>();
			const registrations: object[] = [];
			const service = store.add(new MissionControlEnvironment({
				userDataPath: path,
				name: 'VS Code OSS',
				fetch: async (input, init) => {
					const url = new URL(input.toString());
					if (url.pathname.endsWith('/register')) {
						registrations.push(JSON.parse(String(init?.body)));
					}
					return Response.json(url.pathname === '/user' ? { id: 123, type: 'User' } : url.pathname.endsWith('/jwks.json') ? { keys: [key] } : {
						id: 'environment', user_id: '123', owner_id: '123', owner_type: 'user', kind: 'user-local',
						webpubsub: { url: 'wss://wps.test/client/hubs/test', access_token: 'fake-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: 'user.123.env.environment.control' } },
					});
				},
				attach: () => ({ dispose() { } }),
				onError: error => { throw error; },
				socketFactory: () => {
					const socket = new FakeWpsSocket();
					queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
					return socket;
				},
				getSessionCount: async () => 42,
				getRemoteControlPolicy: () => { policyStarted.complete(); return policy.p; },
			}));
			const configuring = service.configure({ baseUrl: 'https://api.github.com', live: true, accountId: '123', credential: 'fake-token', roots: [] });
			await policyStarted.p;
			await clock.tickAsync(45_000);
			assert.deepStrictEqual(registrations, []);
			await policy.complete({ allowed: false });
			await configuring;
			assert.deepStrictEqual(registrations.map(body => {
				const registration = body as { capabilities: { current_sessions: number }; managed_settings: object };
				return { sessions: registration.capabilities.current_sessions, managedSettings: registration.managed_settings };
			}), [{ sessions: 42, managedSettings: { remoteControl: { allowed: false } } }]);
			service.dispose();
		} finally {
			clock.restore();
			await rm(path, { recursive: true });
		}
	});

	test('live registration does not require a local workspace or create a client connection', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-host-only-'));
		try {
			const { key } = signingFixture();
			const requestPaths: string[] = [];
			let attachedRoots: readonly string[] | undefined;
			const service = store.add(new MissionControlEnvironment({
				userDataPath: path,
				name: 'VS Code OSS',
				fetch: async input => {
					const url = new URL(input.toString());
					requestPaths.push(url.pathname);
					return Response.json(url.pathname === '/user' ? { id: 123, type: 'User' } : url.pathname.endsWith('/jwks.json') ? { keys: [key] } : {
						id: 'environment', user_id: '123', owner_id: '123', owner_type: 'user', kind: 'user-local',
						webpubsub: { url: 'wss://wps.test/client/hubs/test', access_token: 'fake-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: 'user.123.env.environment.control' } },
					});
				},
				attach: (_server, roots) => { attachedRoots = roots; return { dispose() { } }; },
				onError: error => { throw error; },
				socketFactory: () => {
					const socket = new FakeWpsSocket();
					queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
					return socket;
				},
				getRemoteControlPolicy: async () => undefined
			}
			));
			await service.configure({ baseUrl: 'https://api.github.com', live: true, accountId: '123', credential: 'fake-token', roots: [] });
			assert.deepStrictEqual({ requestPaths, attachedRoots }, {
				requestPaths: ['/user', '/cmc_internal/api/agents/environments/register', '/cmc_internal/api/agents/environments/.well-known/jwks.json', '/cmc_internal/api/agents/environments/environment/heartbeat'],
				attachedRoots: [],
			});
		} finally {
			await rm(path, { recursive: true });
		}
	});

	test('sends API requests with the live credential only within the API base, reading next pages and empty bodies, and honors Retry-After', async () => {
		const path = await mkdtemp(join(process.cwd(), '.build', 'mission-control-api-'));
		try {
			const { key } = signingFixture();
			const requests: string[] = [];
			const service = store.add(new MissionControlEnvironment({
				userDataPath: path,
				name: 'VS Code OSS',
				fetch: async (input, init) => {
					const url = new URL(input.toString());
					if (url.hostname === 'pagination.example') {
						requests.push(`${init?.method} ${url} ${new Headers(init?.headers).get('Authorization')}`);
						return Response.json({});
					}
					if (url.pathname.startsWith('/cmc_internal/api/agents/sessions') || url.pathname.startsWith('/cmc_internal/api/agents/tasks')) {
						requests.push(`${init?.method} ${url.pathname}${url.search} ${new Headers(init?.headers).get('Authorization')}`);
						if (url.pathname.endsWith('/t2/archive')) {
							return Response.json({ error_code: 'rate_limit_exceeded' }, { status: 429, headers: { 'Retry-After': '300' } });
						}
						const next = url.searchParams.has('offbase') ? '<https://api.github.com///pagination.example/page>; rel="next"' : '<?page_number=2&page_size=1>; rel="next"';
						return url.pathname.endsWith('/archive')
							? new Response(null, { status: 204 })
							: Response.json({ sessions: [] }, { headers: { Link: next } });
					}
					return Response.json(url.pathname === '/user' ? { id: 123, type: 'User' } : url.pathname.endsWith('/jwks.json') ? { keys: [key] } : {
						id: 'environment', user_id: '123', owner_id: '123', owner_type: 'user', kind: 'user-local',
						webpubsub: { url: 'wss://wps.test/client/hubs/test', access_token: 'fake-token', subprotocol: 'json.reliable.webpubsub.azure.v1', groups: { control: 'user.123.env.environment.control' } },
					});
				},
				attach: () => ({ dispose() { } }),
				onError: error => { throw error; },
				socketFactory: () => {
					const socket = new FakeWpsSocket();
					queueMicrotask(() => socket.emit('message', JSON.stringify({ type: 'system', event: 'connected' })));
					return socket;
				},
				getRemoteControlPolicy: async () => undefined
			}));
			await service.configure({ baseUrl: 'https://api.github.com', live: true, accountId: '123', credential: 'fake-token', roots: [] });
			const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
			try {
				const retryAfter = (taskId: string) => service.requestApi('POST', `cmc_internal/api/agents/tasks/${taskId}/archive`).then(() => 'sent', (error: { readonly retryAfterSeconds?: number }) => error.retryAfterSeconds);
				const rejection = (apiPath: string) => service.requestApi('GET', apiPath).then(() => 'sent', (error: Error) => error.message);
				const responses = [
					await service.requestApi('GET', 'cmc_internal/api/agents/sessions?page_size=1'),
					await service.requestApi('POST', 'cmc_internal/api/agents/tasks/t1/archive'),
				];
				const offBase = [await rejection('cmc_internal/api/agents/sessions?offbase'), await rejection('//pagination.example/page')];
				const limited = await retryAfter('t2');
				clock.tick(299_500);
				const waiting = await retryAfter('t3');
				clock.tick(500);
				const resumed = await retryAfter('t3');
				assert.deepStrictEqual({ requests, responses, offBase, retries: [limited, waiting, resumed] }, {
					requests: [
						'GET /cmc_internal/api/agents/sessions?page_size=1 Bearer fake-token',
						'POST /cmc_internal/api/agents/tasks/t1/archive Bearer fake-token',
						'GET /cmc_internal/api/agents/sessions?offbase Bearer fake-token',
						'POST /cmc_internal/api/agents/tasks/t2/archive Bearer fake-token',
						'POST /cmc_internal/api/agents/tasks/t3/archive Bearer fake-token',
					],
					responses: [{ data: { sessions: [] }, nextPath: 'cmc_internal/api/agents/sessions?page_number=2&page_size=1' }, { data: undefined, nextPath: undefined }],
					offBase: ['Mission Control returned an invalid pagination link', 'Mission Control API paths must stay within the API base'],
					retries: [300, 1, 'sent'],
				});
			} finally {
				clock.restore();
			}
		} finally {
			await rm(path, { recursive: true });
		}
	});
});
