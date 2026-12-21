/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as net from 'net';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { dropUnreachableLoopbackProxies } from '../../node/loopbackProxies.js';

class RecordingLogService extends NullLogService {
	readonly warnings: string[] = [];
	override warn(message: string): void {
		this.warnings.push(message);
	}
}

function listen(port = 0): Promise<net.Server> {
	return new Promise((resolve, reject) => {
		const server = net.createServer(socket => socket.destroy());
		server.once('error', reject);
		server.listen(port, '127.0.0.1', () => resolve(server));
	});
}

function close(server: net.Server): Promise<void> {
	return new Promise(resolve => server.close(() => resolve()));
}

/** A loopback port nothing listens on: it was bound and released again. */
async function getClosedPort(): Promise<number> {
	const server = await listen();
	const { port } = server.address() as net.AddressInfo;
	await close(server);
	return port;
}

/** Resolves each URL with the given results of the local machine's proxy resolution. */
async function resolveAll(hostResults: Record<string, string | undefined>, log = new RecordingLogService()): Promise<Record<string, string | undefined>> {
	const resolveProxy = dropUnreachableLoopbackProxies(async url => hostResults[url], log);
	const results: Record<string, string | undefined> = {};
	for (const url of Object.keys(hostResults)) {
		results[url] = await resolveProxy(url);
	}
	return results;
}

suite('dropUnreachableLoopbackProxies', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('drops loopback proxies the remote cannot reach', async () => {
		const port = await getClosedPort();

		// No result connects directly.
		assert.deepStrictEqual(await resolveAll({
			'https://a.example/': `PROXY 127.0.0.1:${port}`,
			'https://b.example/': `PROXY localhost:${port}; PROXY proxy.corp:8080`,
			'https://c.example/': `SOCKS5 [::1]:${port}; DIRECT`,
		}), {
			'https://a.example/': undefined,
			'https://b.example/': 'PROXY proxy.corp:8080',
			'https://c.example/': undefined,
		});
	});

	test('uses a dropped loopback proxy again once it is reachable', async () => {
		const port = await getClosedPort();
		const resolveProxy = dropUnreachableLoopbackProxies(async () => `PROXY 127.0.0.1:${port}`, new RecordingLogService(), 0);

		const unreachable = await resolveProxy('https://a.example/');
		const server = await listen(port);
		try {
			assert.deepStrictEqual({ unreachable, reachable: await resolveProxy('https://a.example/') }, { unreachable: undefined, reachable: `PROXY 127.0.0.1:${port}` });
		} finally {
			await close(server);
		}
	});

	test('caches a direct connection per origin', async () => {
		const port = await getClosedPort();
		const resolved: string[] = [];
		const resolveProxy = dropUnreachableLoopbackProxies(async url => {
			resolved.push(url);
			return `PROXY 127.0.0.1:${port}`;
		}, new RecordingLogService());

		const results: (string | undefined)[] = [];
		for (const url of ['https://a.example/1', 'https://a.example/2', 'wss://a.example/', 'https://b.example/']) {
			results.push(await resolveProxy(url));
		}

		assert.deepStrictEqual({ results, resolved }, {
			results: [undefined, undefined, undefined, undefined],
			resolved: ['https://a.example/1', 'wss://a.example/', 'https://b.example/'],
		});
	});

	test('keeps loopback proxies the remote can reach', async () => {
		const server = await listen();
		try {
			const { port } = server.address() as net.AddressInfo;

			assert.deepStrictEqual(await resolveAll({
				'https://a.example/': `PROXY 127.0.0.1:${port}`,
				'https://b.example/': `HTTPS 127.0.0.1:${port}; DIRECT`,
			}), {
				'https://a.example/': `PROXY 127.0.0.1:${port}`,
				'https://b.example/': `HTTPS 127.0.0.1:${port}; DIRECT`,
			});
		} finally {
			await close(server);
		}
	});

	test('passes other results through unchanged', async () => {
		const hostResults = {
			'https://a.example/': 'PROXY proxy.corp:8080; DIRECT',
			'https://b.example/': 'DIRECT',
			'https://c.example/': undefined,
		};

		assert.deepStrictEqual(await resolveAll(hostResults), hostResults);
	});

	test('warns once per dropped proxy', async () => {
		const port = await getClosedPort();
		const log = new RecordingLogService();

		await resolveAll({
			'https://a.example/': `PROXY 127.0.0.1:${port}`,
			'https://b.example/': `PROXY 127.0.0.1:${port}; DIRECT`,
		}, log);

		assert.deepStrictEqual(log.warnings.map(warning => ({
			namesProxy: warning.includes(`127.0.0.1:${port}`),
			namesSetting: warning.includes('http.useLocalProxyConfiguration'),
		})), [{ namesProxy: true, namesSetting: true }]);
	});
});
