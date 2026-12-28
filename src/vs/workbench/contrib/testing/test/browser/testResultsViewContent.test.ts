/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { MessageSubject } from '../../browser/testResultsView/testResultsSubject.js';
import { FollowupActionWidget } from '../../browser/testResultsView/testResultsViewContent.js';
import { ITestFollowups, ITestService } from '../../common/testService.js';

suite('FollowupActionWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes followups that arrive after the widget is disposed', async () => {
		const deferred = new DeferredPromise<ITestFollowups>();
		const widget = store.add(new FollowupActionWidget(undefined, new class extends mock<ITestService>() {
			override provideTestFollowups() { return deferred.p; }
		}, new class extends mock<IQuickInputService>() { }));
		const subject: MessageSubject = Object.assign(Object.create(MessageSubject.prototype), { test: { extId: 'test' }, result: { id: 'result' }, messageIndex: 0, taskIndex: 0 });
		widget.show(subject);
		widget.dispose();

		let disposeCount = 0;
		await deferred.complete({ followups: [{ message: 'Fix test', execute: async () => { } }], dispose: () => disposeCount++ });
		await deferred.p;

		assert.strictEqual(disposeCount, 1);
	});
});
