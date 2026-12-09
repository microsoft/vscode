/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CANVAS_MANIFEST_MAX_BYTES, parseCanvasManifest } from '../../../node/canvasPackages/canvasManifest.js';

suite('canvasManifest', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const valid = {
		version: 1,
		id: 'presentation',
		displayName: 'Presentation',
		description: 'One sentence.',
		icon: './icon.png',
		inputSchema: { type: 'object', properties: {} },
		server: { command: 'node', args: ['./server.mjs'] },
	};

	function parse(overrides: Record<string, unknown>) {
		return parseCanvasManifest(JSON.stringify({ ...valid, ...overrides }));
	}

	test('accepts a complete manifest and drops unknown fields', () => {
		assert.deepStrictEqual(parse({ extra: true }), {
			manifest: {
				id: 'presentation',
				displayName: 'Presentation',
				description: 'One sentence.',
				icon: './icon.png',
				inputSchema: { type: 'object', properties: {} },
				server: { command: 'node', args: ['./server.mjs'] },
			},
		});
	});

	test('accepts a manifest without icon, inputSchema and args', () => {
		const { icon, inputSchema, ...minimal } = valid;
		assert.deepStrictEqual(parseCanvasManifest(JSON.stringify({ ...minimal, server: { command: 'node' } })), {
			manifest: {
				id: 'presentation',
				displayName: 'Presentation',
				description: 'One sentence.',
				icon: undefined,
				inputSchema: undefined,
				server: { command: 'node', args: [] },
			},
		});
	});

	test('reports every problem found', () => {
		assert.deepStrictEqual(parse({
			version: 2,
			id: 'Not Kebab',
			displayName: '  ',
			description: 'x'.repeat(5000),
			icon: '../outside.png',
			inputSchema: [],
			server: { command: '', args: [1] },
		}), {
			problems: [
				'"version" must be 1.',
				'"id" must be a kebab-case string of at most 64 characters.',
				'"displayName" must be a non-empty string of at most 100 characters.',
				'"description" must be a non-empty string of at most 1000 characters.',
				'"icon" must be a relative path that stays inside the package directory.',
				'"inputSchema" must be an object.',
				'"server.command" must be a non-empty string.',
				'"server.args" must be an array of strings.',
			],
		});
	});

	test('validates ids', () => {
		const accepted = ['a', 'a1', 'my-canvas', 'a-b-c-1'].filter(id => parse({ id }).manifest);
		const rejected = ['', '-a', 'a-', 'a--b', 'A', 'a_b', 'a'.repeat(65)].filter(id => !parse({ id }).manifest);
		assert.deepStrictEqual({ accepted, rejected }, {
			accepted: ['a', 'a1', 'my-canvas', 'a-b-c-1'],
			rejected: ['', '-a', 'a-', 'a--b', 'A', 'a_b', 'a'.repeat(65)],
		});
	});

	test('rejects icons that are absolute or escape the package', () => {
		const wronglyAccepted = ['/etc/passwd', '\\share\\icon.png', 'C:\\icon.png', 'file:///icon.png', '../icon.png', 'a/../../icon.png', 'a\\..\\icon.png', ''].filter(icon => parse({ icon }).manifest);
		const accepted = ['icon.png', './icon.png', 'assets/icon.svg', 'a..b/icon.png'].filter(icon => parse({ icon }).manifest);
		assert.deepStrictEqual({ wronglyAccepted, accepted }, {
			wronglyAccepted: [],
			accepted: ['icon.png', './icon.png', 'assets/icon.svg', 'a..b/icon.png'],
		});
	});

	test('rejects text that is not a JSON object', () => {
		assert.deepStrictEqual([parseCanvasManifest('nope').manifest, parseCanvasManifest('[]'), parseCanvasManifest('null')], [
			undefined,
			{ problems: ['The manifest must be a JSON object.'] },
			{ problems: ['The manifest must be a JSON object.'] },
		]);
	});

	test('rejects manifests over the size limit', () => {
		const padding = 'x'.repeat(CANVAS_MANIFEST_MAX_BYTES);
		assert.deepStrictEqual(parse({ padding }), { problems: ['The manifest is larger than 256 KiB.'] });
	});
});
