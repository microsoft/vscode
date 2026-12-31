/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { MockContextKeyService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { ITestProfileService } from '../../../contrib/testing/common/testProfileService.js';
import { LiveTestResult } from '../../../contrib/testing/common/testResult.js';
import { TestResultService } from '../../../contrib/testing/common/testResultService.js';
import { ITestResultStorage, RETAIN_MAX_RESULTS } from '../../../contrib/testing/common/testResultStorage.js';
import { ITestService } from '../../../contrib/testing/common/testService.js';
import { TestRunProfileBitset } from '../../../contrib/testing/common/testTypes.js';
import { MainThreadTesting } from '../../browser/mainThreadTesting.js';
import { ExtHostTestingShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadTesting', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases an evicted test run only when it is complete', () => {
		const disposedRuns: string[] = [];
		const results = store.add(new TestResultService(
			new MockContextKeyService(),
			upcastPartial<ITestResultStorage>({ read: async () => [], persist: async () => { } }),
			upcastPartial<ITestProfileService>({}),
			NullTelemetryService,
		));
		store.add(new MainThreadTesting(
			SingleProxyRPCProtocol(upcastPartial<ExtHostTestingShape>({ $disposeRun: runId => disposedRuns.push(runId) })),
			upcastPartial<IUriIdentityService>({}),
			upcastPartial<ITestService>({ registerExtHost: () => Disposable.None, onDidCancelTestRun: Event.None }),
			upcastPartial<ITestProfileService>({ onDidChange: Event.None }),
			results,
		));
		const pushRun = (id: string) => results.push(new LiveTestResult(id, false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));

		pushRun('complete').markComplete();
		for (let i = 0; i <= RETAIN_MAX_RESULTS; i++) {
			pushRun(`running-${i}`);
		}

		// the last two runs evict 'complete' and 'running-0'
		assert.deepStrictEqual(disposedRuns, ['complete']);
	});
});
