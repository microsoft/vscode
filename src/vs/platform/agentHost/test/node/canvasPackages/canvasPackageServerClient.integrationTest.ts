/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Integration test for {@link CanvasPackageServerClient} against a real child
 * process speaking MCP over stdio. Kept out of the unit-test suite because it
 * spawns `node`. Run via `scripts/test-integration.sh`.
 */

import assert from 'assert';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { CanvasPackageServerClient } from '../../../node/canvasPackages/canvasPackageServerClient.js';

const SERVER_SCRIPT = `
const rl = require('readline').createInterface({ input: process.stdin });
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', line => {
	const message = JSON.parse(line);
	if (message.id === undefined) { return; }
	switch (message.method) {
		case 'initialize': return reply(message.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tiny', version: '1' } });
		case 'tools/list': return reply(message.id, { tools: [{ name: 'canvas_open', inputSchema: {} }, { name: 'echo', description: 'Echo.', inputSchema: { type: 'object' } }] });
		case 'tools/call': {
			const { name, arguments: args } = message.params;
			if (name === 'canvas_open') { return reply(message.id, { content: [], structuredContent: { url: 'http://127.0.0.1:5555/' + args.instanceId, title: process.cwd() } }); }
			return reply(message.id, { content: [{ type: 'text', text: JSON.stringify(args) }] });
		}
	}
});
`;

suite('CanvasPackageServerClient (real process)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let directory: string;

	setup(() => {
		directory = realpathSync(mkdtempSync(join(tmpdir(), 'canvas-package-')));
		writeFileSync(join(directory, 'server.cjs'), SERVER_SCRIPT);
	});

	teardown(() => rmSync(directory, { recursive: true, force: true }));

	test('opens an instance and calls an action through the real spawner', async () => {
		const client = store.add(new CanvasPackageServerClient({
			directory: URI.file(directory),
			manifest: { id: 'tiny', displayName: 'Tiny', description: 'd', server: { command: process.execPath, args: ['./server.cjs'] } },
		}, undefined, new NullLogService()));

		const opened = await client.open('abc', undefined, undefined, CancellationToken.None);
		const echoed = await client.callAction('echo', 'abc', { n: 1 }, CancellationToken.None);
		const actions = await client.listActions();

		assert.deepStrictEqual({ opened, echoed, actions: actions.map(a => a.name) }, {
			opened: { url: 'http://127.0.0.1:5555/abc', title: directory, status: undefined },
			echoed: { content: [{ type: 'text', text: '{"n":1,"instanceId":"abc"}', data: undefined, mimeType: undefined }], isError: false },
			actions: ['echo'],
		});
	});
});
