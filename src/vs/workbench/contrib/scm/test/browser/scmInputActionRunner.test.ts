/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { toAction } from '../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { upcastDeepPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestAccessibilityService } from '../../../../../platform/accessibility/test/common/testAccessibilityService.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { SCMInputWidgetActionRunner } from '../../browser/scmInput.js';
import { ISCMInput } from '../../common/scm.js';

suite('SCMInputWidgetActionRunner', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const generate = 'test.generateCommitMessage';

	function createRunner(screenReaderOptimized = true) {
		const announcements: string[] = [];
		const accessibility = new class extends TestAccessibilityService {
			override isScreenReaderOptimized() { return screenReaderOptimized; }
			override alert(message: string) { announcements.push(message); }
		}();
		const input = upcastDeepPartial<ISCMInput>({ repository: { provider: { groups: [] } }, value: 'Manual draft' });
		const product = upcastDeepPartial<IProductService>({ defaultChatAgent: { generateCommitMessageCommand: generate } });
		const runner = store.add(new SCMInputWidgetActionRunner(input, accessibility, product, store.add(new InMemoryStorageService())));
		return { runner, announcements };
	}

	test('announces the generated message once per successful invocation, including after setup', async () => {
		const { runner, announcements } = createRunner();
		const message = 'Fix empty search results\n\nKeep the filter active after refresh.';
		for (const id of [generate, 'scm.input.triggerSetup']) {
			await runner.run(toAction({ id, label: id, run: () => message }));
		}

		assert.deepStrictEqual(announcements, [message, message]);
	});

	test('does not read the draft on missing results or announce unrelated actions', async () => {
		const { runner, announcements } = createRunner();
		await runner.run(toAction({ id: generate, label: generate, run: () => undefined }));
		await runner.run(toAction({ id: generate, label: generate, run: () => '  ' }));
		await runner.run(toAction({ id: 'other', label: 'Other', run: () => 'Other result' }));

		assert.deepStrictEqual(announcements, []);
	});

	test('ignores a late result when a new generation supersedes it', async () => {
		const { runner, announcements } = createRunner();
		const pending = new DeferredPromise<string>();
		const first = runner.run(toAction({ id: generate, label: generate, run: () => pending.p }));
		await runner.run(toAction({ id: generate, label: generate, run: () => 'New message' }));
		await pending.complete('Old message');
		await first;

		assert.deepStrictEqual(announcements, ['New message']);
	});

	test('stays silent outside screen reader mode', async () => {
		const { runner, announcements } = createRunner(false);
		await runner.run(toAction({ id: generate, label: generate, run: () => 'Generated message' }));

		assert.deepStrictEqual(announcements, []);
	});
});
