/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../files/common/fileService.js';
import { createInMemoryFileService } from '../../../../files/test/common/inMemoryFileService.js';
import { CANVAS_MANIFEST_MAX_BYTES } from '../../../node/canvasPackages/canvasManifest.js';
import { discoverCanvasPackages } from '../../../node/canvasPackages/canvasPackageDiscovery.js';

suite('canvasPackageDiscovery', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;

	setup(() => {
		fileService = createInMemoryFileService(store, Schemas.file);
	});

	function manifest(id: string, extra: Record<string, unknown> = {}): string {
		return JSON.stringify({ version: 1, id, displayName: id, description: 'd', server: { command: 'node' }, ...extra });
	}

	async function write(path: string, content: string): Promise<void> {
		await fileService.writeFile(URI.file(path), VSBuffer.fromString(content));
	}

	test('finds valid packages, skips folders without a manifest, and reports invalid ones', async () => {
		await write('/rootA/alpha/canvas.json', manifest('alpha', { icon: './img/icon.png' }));
		await write('/rootA/broken/canvas.json', '{ nope');
		await write('/rootA/huge/canvas.json', manifest('huge', { padding: 'x'.repeat(CANVAS_MANIFEST_MAX_BYTES) }));
		await write('/rootA/not-a-package/readme.md', 'hello');
		await write('/rootA/stray-file.txt', 'hello');
		await write('/rootB/beta/canvas.json', manifest('beta'));

		const result = await discoverCanvasPackages(fileService, [URI.file('/rootA'), URI.file('/rootB'), URI.file('/missing')]);

		assert.deepStrictEqual({
			packages: result.packages.map(p => ({ id: p.manifest.id, directory: p.directory.path, icon: p.iconUri?.path })),
			problems: result.problems.map(p => ({ directory: p.directory.path, message: p.message.slice(0, 43) })),
		}, {
			packages: [
				{ id: 'alpha', directory: '/rootA/alpha', icon: '/rootA/alpha/img/icon.png' },
				{ id: 'beta', directory: '/rootB/beta', icon: undefined },
			],
			problems: [
				{ directory: '/rootA/broken', message: 'canvas.json is invalid: The manifest is not' },
				{ directory: '/rootA/huge', message: 'canvas.json is larger than 256 KiB.' },
			],
		});
	});

	test('first root wins for duplicate ids and the later one is reported', async () => {
		await write('/first/one/canvas.json', manifest('shared'));
		await write('/second/two/canvas.json', manifest('shared'));
		await write('/second/three/canvas.json', manifest('other'));

		const result = await discoverCanvasPackages(fileService, [URI.file('/first'), URI.file('/second')]);

		assert.deepStrictEqual({
			packages: result.packages.map(p => p.directory.path),
			problems: result.problems.map(p => ({ directory: p.directory.path, message: p.message })),
		}, {
			packages: ['/first/one', '/second/three'],
			problems: [{ directory: '/second/two', message: 'Canvas id "shared" is already provided by file:///first/one.' }],
		});
	});
});
