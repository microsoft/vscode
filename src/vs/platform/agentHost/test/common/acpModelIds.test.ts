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

	const peerIds = ['model-a', 'default', 'auto', 'model-router:x', 'acp:default', 'acp:native:auto', 'acp:', 'acp:native:', 'gateway/vendor/model', '', 'AUTO', ' auto'];

	test('leaves ordinary ids unchanged and escapes ids the host or workbench read', () => {
		assert.deepStrictEqual(peerIds.map(encodeAcpModelId), [
			'model-a', 'default', 'acp:native:auto', 'acp:native:model-router:x', 'acp:native:acp:default', 'acp:native:acp:native:auto', 'acp:native:acp:', 'acp:native:acp:native:', 'gateway/vendor/model', '', 'AUTO', ' auto',
		]);
	});

	test('decodes what it encodes, for every id the peer offers', () => {
		for (const offers of [new Set(peerIds), new Set(peerIds.slice(0, 3))]) {
			for (const id of peerIds) {
				assert.deepStrictEqual(decodeAcpModelId(encodeAcpModelId(id), new Set([...offers, id])), { kind: 'peer', id }, id);
			}
		}
	});

	test('gives no two ids the same catalog id, and none the id of Agent Default', () => {
		const encoded = peerIds.map(encodeAcpModelId);
		assert.strictEqual(new Set(encoded).size, peerIds.length);
		assert.ok(!encoded.includes(ACP_AGENT_DEFAULT_MODEL_ID));
	});

	test('holds for arbitrary ids, including ones built from the reserved prefixes', () => {
		const parts = ['', 'acp:', 'native:', 'default', 'auto', 'model-router:', 'x', ':'];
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
			assert.deepStrictEqual(decodeAcpModelId(encoded, ids), { kind: 'peer', id });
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
		], [{ kind: 'startingModel' }, { kind: 'startingModel' }, { kind: 'peer', id: 'default' }]);
	});
});
