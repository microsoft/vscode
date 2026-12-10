/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { zip } from '../../../../../base/node/zip.js';
import { generateSelfSignedCert } from '../../../../tunnel/node/selfSignedCert.js';
import { AddPluginMarketplaceExtensionMethod, BrowsePluginMarketplaceExtensionMethod, InstallPluginExtensionMethod, ListPluginInstallationsExtensionMethod, type IAgentHostCustomizationManagementCommandMap } from '../../../common/agentHostCustomizationManagement.js';
import { PROTOCOL_VERSION } from '../../../common/state/protocol/version/registry.js';
import { ROOT_STATE_URI } from '../../../common/state/sessionState.js';
import { createTestDirectory } from '../e2e/harness/testDirectories.js';
import { startRealServer, stopServer, TestProtocolClient, type IServerHandle } from '../serverIntegrationTestHelpers.js';

suite('Agent Host Copilot archive plugins', function () {
	test('browses and installs a pinned HTTPS ZIP and surfaces a checksum mismatch', async function () {
		this.timeout(120_000);

		const { createServer } = await import('https');
		const home = createTestDirectory(join(tmpdir(), 'ahp-copilot-archive-'));
		let host: IServerHandle | undefined;
		let client: TestProtocolClient | undefined;
		const https = createServer();
		try {
			const marketplace = 'archive-test';
			const name = 'archive-skill';
			const badPin = 'archive-bad-pin';
			const skillPath = 'skills/archive-skill/SKILL.md';
			const skill = '---\nname: archive-skill\ndescription: A test skill from a ZIP archive.\n---\n# Archive skill\n';
			const zipPath = join(home, 'plugin.zip');
			await zip(zipPath, [
				{ path: 'plugin.json', contents: JSON.stringify({ name, version: '1.0.0' }) },
				{ path: skillPath, contents: skill },
			]);
			const archive = await readFile(zipPath);
			const { cert, key } = await generateSelfSignedCert();
			const caPath = join(home, 'archive-ca.pem');
			await writeFile(caPath, cert);
			https.setSecureContext({ cert, key });
			https.on('request', (request, response) => {
				if (request.method === 'GET' && (request.url === '/plugin.zip' || request.url === '/bad-pin.zip')) {
					response.writeHead(200, { 'Content-Type': 'application/zip' }).end(archive);
				} else {
					response.writeHead(404).end();
				}
			});
			await new Promise<void>((resolve, reject) => {
				https.once('error', reject);
				https.listen(0, '127.0.0.1', resolve);
			});
			const address = https.address();
			assert.ok(address && typeof address !== 'string');
			const origin = `https://127.0.0.1:${address.port}`;
			const marketplaceDir = join(home, 'marketplace');
			await mkdir(marketplaceDir);
			await writeFile(join(marketplaceDir, 'marketplace.json'), JSON.stringify({
				name: marketplace,
				owner: { name: 'Archive integration test' },
				plugins: [
					{ name, source: { source: 'archive', url: `${origin}/plugin.zip`, sha256: createHash('sha256').update(archive).digest('hex') } },
					{ name: badPin, source: { source: 'archive', url: `${origin}/bad-pin.zip`, sha256: '0'.repeat(64) } },
				],
			}));

			host = await startRealServer({
				homeDir: home,
				userDataDir: join(home, 'user-data'),
				capiReplay: { fixturePath: fileURLToPath(new URL('../e2e/captures/empty.yaml', import.meta.url)) },
				env: { NODE_EXTRA_CA_CERTS: caPath, SSL_CERT_FILE: caPath },
			});
			client = new TestProtocolClient(host.port);
			await client.connect();
			await client.call('initialize', { channel: ROOT_STATE_URI, protocolVersions: [PROTOCOL_VERSION], clientId: 'copilot-archive-test' });

			const scope = { provider: 'copilotcli' };
			await client.call(AddPluginMarketplaceExtensionMethod, { ...scope, source: marketplaceDir });
			const items = await client.call<IAgentHostCustomizationManagementCommandMap[typeof BrowsePluginMarketplaceExtensionMethod]['result']>(
				BrowsePluginMarketplaceExtensionMethod, { ...scope, name: marketplace });
			assert.deepStrictEqual(items.map(item => item.name).sort(), [badPin, name]);

			await client.call(InstallPluginExtensionMethod, { ...scope, source: `${name}@${marketplace}` });
			await assert.rejects(client.call(InstallPluginExtensionMethod, { ...scope, source: `${badPin}@${marketplace}` }), /SHA-256 mismatch/i);
			const installations = await client.call<IAgentHostCustomizationManagementCommandMap[typeof ListPluginInstallationsExtensionMethod]['result']>(
				ListPluginInstallationsExtensionMethod, scope);
			const installed = installations.filter(item => item.marketplace === marketplace);
			assert.deepStrictEqual(installed.map(item => item.name), [name]);
			assert.ok(installed[0].resource);
			assert.strictEqual(await readFile(join(URI.parse(installed[0].resource).fsPath, skillPath), 'utf8'), skill);
		} finally {
			client?.close();
			try {
				await stopServer(host);
			} finally {
				https.closeAllConnections();
				if (https.listening) {
					await new Promise<void>((resolve, reject) => https.close(error => error ? reject(error) : resolve()));
				}
				await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
			}
		}
	});
});
