/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isModelRouterModelId } from '../../common/modelRouter.js';
import { ACP_AGENT_DEFAULT_MODEL_ID, decodeAcpModelId, encodeAcpModelId } from '../../common/acpModelIds.js';

suite('acpModelIds', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const peerIds = ['model-a', 'default', 'auto', 'model-router:x', 'acp:default', 'acp:native:auto', 'acp:', 'acp:native:', 'gateway/vendor/model', '', 'AUTO', ' auto', 'Auto '];

	test('leaves ordinary ids unchanged and escapes ids the host or workbench read', () => {
		assert.deepStrictEqual(peerIds.map(encodeAcpModelId), [
			'model-a', 'default', 'acp:native:auto', 'acp:native:model-router:x', 'acp:native:acp:default', 'acp:native:acp:native:auto', 'acp:native:acp:', 'acp:native:acp:native:', 'gateway/vendor/model', '', 'acp:native:AUTO', 'acp:native: auto', 'acp:native:Auto ',
		]);
	});

	test('holds for arbitrary ids, including ones built from the reserved prefixes', () => {
		const parts = ['', 'acp:', 'native:', 'default', 'auto', 'Auto', ' ', 'model-router:', 'x', ':'];
		const ids = new Set<string>();
		for (const a of parts) {
			for (const b of parts) {
				for (const c of parts) {
					ids.add(a + b + c);
				}
			}
		}
		const seen = new Map<string, string>();
		for (const id of ids) {
			const encoded = encodeAcpModelId(id);
			assert.ok(!seen.has(encoded), `${id} and ${seen.get(encoded)} share ${encoded}`);
			seen.set(encoded, id);
			assert.strictEqual(decodeAcpModelId(encoded, ids), id);
			assert.notStrictEqual(encoded, ACP_AGENT_DEFAULT_MODEL_ID);
		}
	});

	test('never produces an id the host routes as a model router or the workbench presents as Auto', () => {
		for (const id of peerIds) {
			const encoded = encodeAcpModelId(id);
			assert.ok(!isModelRouterModelId(encoded) && encoded !== 'auto', `${id} -> ${encoded}`);
		}
	});

	test('reads Agent Default, and the earlier id for it only when the peer has no model of that name', () => {
		assert.deepStrictEqual([
			decodeAcpModelId(ACP_AGENT_DEFAULT_MODEL_ID, new Set(['default'])),
			decodeAcpModelId('default', new Set(['model-a'])),
			decodeAcpModelId('default', new Set(['default'])),
		], [undefined, undefined, 'default']);
	});
});
