/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { agentHostAuthority } from '../../common/agentHostUri.js';
import {
	buildWpsUrl,
	cloudSandboxAddress,
	CloudSandboxAuthenticationRequiredError,
	cloudSandboxEnvironmentIdFromAuthority,
	CloudSandboxNetworkError,
	CloudSandboxRequestError,
	ICloudSandboxClientToken,
	isRetryableCloudSandboxError,
	isStaleQueuedCloudSandboxTask,
} from '../../common/cloudSandboxAgentHost.js';

suite('cloudSandbox url/address helpers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	function token(overrides: Partial<ICloudSandboxClientToken>): ICloudSandboxClientToken {
		return {
			access_token: 'tok/with+special=',
			expires_at: '2019-08-24T14:15:22Z',
			wps_endpoint: 'wss://wps.example/client/hubs/h',
			hub: 'h',
			subprotocol: 'json.reliable.webpubsub.azure.v1',
			client_id: 'client 1',
			groups: { broadcast: 'b', to_client: 'tc', to_host: 'th' },
			...overrides,
		};
	}

	test('cloudSandboxAddress prefixes the environment id', () => {
		assert.strictEqual(cloudSandboxAddress('env_42'), 'cloudsandbox:env_42');
	});

	test('cloudSandboxEnvironmentIdFromAuthority inverts the agent host authority of a cloud sandbox address', () => {
		const ids = ['8c27c272-c3b5-4bdb-8e6f-c7638669f52b', 'env_42', 'Env-Upper'];
		assert.deepStrictEqual({
			roundTrip: ids.map(id => cloudSandboxEnvironmentIdFromAuthority(agentHostAuthority(cloudSandboxAddress(id)))),
			upperCaseAuthority: cloudSandboxEnvironmentIdFromAuthority(agentHostAuthority(cloudSandboxAddress(ids[0])).toUpperCase()),
			otherHost: cloudSandboxEnvironmentIdFromAuthority(agentHostAuthority('tunnel:abc')),
			badHex: cloudSandboxEnvironmentIdFromAuthority('hex-zz'),
			nonCanonical: cloudSandboxEnvironmentIdFromAuthority('cloudsandbox___abc'),
			emptyId: cloudSandboxEnvironmentIdFromAuthority('cloudsandbox__'),
		}, {
			roundTrip: ids,
			upperCaseAuthority: ids[0],
			otherHost: undefined,
			badHex: undefined,
			nonCanonical: undefined,
			emptyId: undefined,
		});
	});

	test('buildWpsUrl attaches url-encoded access_token and clientId and forces wss', () => {
		assert.strictEqual(
			buildWpsUrl(token({})),
			'wss://wps.example/client/hubs/h?access_token=tok%2Fwith%2Bspecial%3D&clientId=client%201',
		);
	});

	test('buildWpsUrl upgrades ws/https endpoints to wss and respects existing query', () => {
		assert.strictEqual(
			buildWpsUrl(token({ wps_endpoint: 'https://wps.example/hubs/h?x=1', access_token: 't', client_id: 'c' })),
			'wss://wps.example/hubs/h?x=1&access_token=t&clientId=c',
		);
		assert.strictEqual(
			buildWpsUrl(token({ wps_endpoint: 'ws://wps.example/hubs/h', access_token: 't', client_id: 'c' })),
			'wss://wps.example/hubs/h?access_token=t&clientId=c',
		);
	});
});

suite('isStaleQueuedCloudSandboxTask', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('hides only default-titled queued tasks at the exact 24-hour modification cutoff', () => {
		const now = Date.parse('2026-11-06T04:00:00Z');
		const task = { taskId: 'task', name: 'New remote session', isQueued: true, updatedAt: new Date(now - 24 * 60 * 60_000).toISOString() };
		assert.deepStrictEqual([
			task,
			{ ...task, updatedAt: new Date(Date.parse(task.updatedAt) + 1).toISOString() },
			{ ...task, name: 'A real task' },
			{ ...task, isQueued: false },
			{ ...task, isQueued: undefined },
			{ ...task, updatedAt: undefined },
			{ ...task, updatedAt: 'invalid' },
			{ ...task, updatedAt: new Date(now + 1).toISOString() },
		].map(value => isStaleQueuedCloudSandboxTask(value, now)), [true, false, false, false, false, false, false, false]);
	});
});

suite('isRetryableCloudSandboxError', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only statuses that can change on their own are retryable', () => {
		const statuses = [200, 400, 401, 403, 404, 408, 409, 410, 422, 429, 500, 502, 503];
		const retryable = statuses.filter(status => isRetryableCloudSandboxError(new CloudSandboxRequestError(status, `HTTP ${status}`)));

		assert.deepStrictEqual(retryable, [408, 429, 500, 502, 503]);
	});

	test('errors without a status are retryable, including a not-yet-available sign-in', () => {
		assert.deepStrictEqual(
			{
				transport: isRetryableCloudSandboxError(new Error('socket hang up')),
				connectionNetwork: isRetryableCloudSandboxError(new CloudSandboxNetworkError('network unavailable')),
				statusless: isRetryableCloudSandboxError(new CloudSandboxRequestError(undefined, 'no status')),
				// Raised before any request goes out, and covers the auth provider not having
				// registered yet — so callers bound it with their own ceiling rather than here.
				authNotReady: isRetryableCloudSandboxError(new CloudSandboxAuthenticationRequiredError()),
			},
			{ transport: true, connectionNetwork: true, statusless: true, authNotReady: true },
		);
	});

	test('an answered request is distinguishable from an unanswered one', () => {
		// A network failure must not look like an explicit HTTP rejection.
		assert.deepStrictEqual(
			{
				refused: new CloudSandboxRequestError(500, 'HTTP 500') instanceof CloudSandboxRequestError,
				transport: new CloudSandboxNetworkError('Fetch timeout: 30000ms') instanceof CloudSandboxRequestError,
			},
			{ refused: true, transport: false },
		);
	});
});
