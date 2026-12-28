/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullTelemetryService } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { ITestProfileService } from '../../../contrib/testing/common/testProfileService.js';
import { LiveTestResult } from '../../../contrib/testing/common/testResult.js';
import { ITestResultService, ResultChangeEvent } from '../../../contrib/testing/common/testResultService.js';
import { ITestService } from '../../../contrib/testing/common/testService.js';
import { TestRunProfileBitset } from '../../../contrib/testing/common/testTypes.js';
import { MainThreadTesting } from '../../browser/mainThreadTesting.js';
import { ExtHostTestingShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadTesting', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('releases an evicted test run only when it is complete', () => {
		const disposedRuns: string[] = [];
		const onResultsChanged = store.add(new Emitter<ResultChangeEvent>());
		store.add(new MainThreadTesting(
			SingleProxyRPCProtocol(upcastPartial<ExtHostTestingShape>({
				$disposeRun: async runId => { disposedRuns.push(runId); },
			})),
			upcastPartial<IUriIdentityService>({}),
			upcastPartial<ITestService>({ registerExtHost: () => Disposable.None, onDidCancelTestRun: Event.None }),
			upcastPartial<ITestProfileService>({ onDidChange: Event.None }),
			upcastPartial<ITestResultService>({ results: [], onResultsChanged: onResultsChanged.event }),
		));
		const createResult = (id: string) => store.add(new LiveTestResult(id, false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
		const complete = createResult('complete');
		complete.markComplete();

		onResultsChanged.fire({ started: createResult('new-1'), evicted: complete });
		onResultsChanged.fire({ started: createResult('new-2'), evicted: createResult('still running') });

		assert.deepStrictEqual(disposedRuns, ['complete']);
	});
});
