/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { MessageSubject, TaskSubject } from '../../browser/testResultsView/testResultsSubject.js';
import { FollowupActionWidget } from '../../browser/testResultsView/testResultsViewContent.js';
import { ITestResult, LiveTestResult } from '../../common/testResult.js';
import { ITestFollowups, ITestService } from '../../common/testService.js';
import { TestRunProfileBitset } from '../../common/testTypes.js';

suite('FollowupActionWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createWidget(provideTestFollowups: () => Promise<ITestFollowups>) {
		return store.add(new FollowupActionWidget(undefined, upcastPartial<ITestService>({ provideTestFollowups }), upcastPartial<IQuickInputService>({})));
	}

	function createMessageSubject(result: Partial<ITestResult>): MessageSubject {
		return Object.assign(Object.create(MessageSubject.prototype), { test: {}, result });
	}

	for (const [name, hide] of [
		['the widget is disposed', widget => widget.dispose()],
		['another result is shown', widget => widget.show(upcastPartial<TaskSubject>({}))],
	] satisfies [string, (widget: FollowupActionWidget) => void][]) {
		test(`disposes followups that arrive after ${name}`, async () => {
			const deferred = new DeferredPromise<ITestFollowups>();
			const widget = createWidget(() => deferred.p);
			widget.show(createMessageSubject({}));
			hide(widget);

			let disposeCount = 0;
			await deferred.complete({ followups: [{ message: 'Fix test', execute: async () => { } }], dispose: () => disposeCount++ });

			assert.strictEqual(disposeCount, 1);
		});
	}

	test('requests followups once when a message is shown again before the run completes', async () => {
		const result = store.add(new LiveTestResult('result', false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
		let requestCount = 0;
		const widget = createWidget(async () => {
			requestCount++;
			return { followups: [], dispose: () => { } };
		});
		const subject = createMessageSubject(result);
		widget.show(subject);
		widget.show(subject);
		result.markComplete();
		await timeout(0);

		assert.strictEqual(requestCount, 1);
	});

	test('does not request followups when the widget is disposed right after the run completes', async () => {
		const result = store.add(new LiveTestResult('result', false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
		let requestCount = 0;
		const widget = createWidget(async () => {
			requestCount++;
			return { followups: [], dispose: () => { } };
		});
		widget.show(createMessageSubject(result));
		result.markComplete();
		widget.dispose();
		await timeout(0);

		assert.strictEqual(requestCount, 0);
	});
});
