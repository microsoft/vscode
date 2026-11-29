/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'mocha';
import * as assert from 'assert';
import { RepositoriesPendingDisposal } from '../repositoriesPendingDisposal';

suite('RepositoriesPendingDisposal', () => {

	const a = { root: '/a' };
	const b = { root: '/b' };

	function context(state: { open?: object[]; inWorkspace?: object[]; visible?: object[] }) {
		return {
			isOpen: (r: object) => (state.open ?? [a, b]).includes(r),
			isInWorkspaceFolder: (r: object) => (state.inWorkspace ?? []).includes(r),
			hasVisibleEditor: (r: object) => (state.visible ?? []).includes(r)
		};
	}

	test('keeps a repository while one of its editors is visible', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);

		assert.deepStrictEqual(pending.takeReady(context({ visible: [a] })), []);
		assert.ok(pending.has(a));
	});

	test('releases a repository once its last editor is gone, only once', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);

		assert.deepStrictEqual(pending.takeReady(context({ visible: [] })), [a]);
		assert.strictEqual(pending.size, 0);
		assert.deepStrictEqual(pending.takeReady(context({ visible: [] })), []);
	});

	test('only releases the repositories without a visible editor', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);
		pending.add(b);

		assert.deepStrictEqual(pending.takeReady(context({ visible: [b] })), [a]);
		assert.ok(pending.has(b));
		assert.ok(!pending.has(a));
	});

	test('drops a repository that is back in the workspace without releasing it', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);

		assert.deepStrictEqual(pending.takeReady(context({ inWorkspace: [a], visible: [] })), []);
		assert.strictEqual(pending.size, 0);
	});

	test('drops a repository that was closed in the meantime without releasing it', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);

		assert.deepStrictEqual(pending.takeReady(context({ open: [], visible: [] })), []);
		assert.strictEqual(pending.size, 0);
	});

	test('cancel stops waiting for the restored repositories only', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);
		pending.add(b);

		pending.cancel(r => r === a);

		assert.ok(!pending.has(a));
		assert.ok(pending.has(b));
		assert.deepStrictEqual(pending.takeReady(context({})), [b]);
	});

	test('adding a repository twice releases it once', () => {
		const pending = new RepositoriesPendingDisposal<object>();
		pending.add(a);
		pending.add(a);

		assert.deepStrictEqual(pending.takeReady(context({})), [a]);
	});
});
