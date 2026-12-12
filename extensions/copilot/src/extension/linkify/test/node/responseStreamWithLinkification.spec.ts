/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { suite, test } from 'vitest';
import { ChatResponseStreamImpl } from '../../../../util/common/chatResponseStreamImpl';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../util/common/test/testUtils';
import { DeferredPromise, timeout } from '../../../../util/vs/base/common/async';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { ChatResponseClearToPreviousToolInvocationReason } from '../../../../vscodeTypes';
import { IContributedLinkifierFactory } from '../../common/linkifyService';
import { ResponseStreamWithLinkification } from '../../common/responseStreamWithLinkification';
import { createMockWorkspaceService, createTestLinkifierService } from './util';

suite('ResponseStreamWithLinkification', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('dispose releases contributed linkifiers and stops invoking them', async () => {
		const entered = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		let calls = 0;
		let disposed = 0;
		const factory: IContributedLinkifierFactory = {
			create: () => ({
				linkify: async () => {
					calls++;
					entered.complete();
					await release.p;
					return undefined;
				},
				dispose: () => disposed++,
			}),
		};
		const progress = new ChatResponseStreamImpl(() => { }, () => { });
		const stream = new ResponseStreamWithLinkification({ requestId: undefined, references: [] }, progress, [factory, factory], CancellationToken.None, createTestLinkifierService(), createMockWorkspaceService());

		stream.markdown('word');
		await timeout(0);
		// Nothing awaits this flush, so it must not reject when the stream is disposed while it is pending
		stream.clearToPreviousToolInvocation(ChatResponseClearToPreviousToolInvocationReason.FilteredContentRetry);
		await entered.p;
		stream.dispose();
		release.complete();
		await timeout(0);

		assert.deepStrictEqual({ calls, disposed }, { calls: 1, disposed: 2 });
	});
});
