/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ISettableObservable } from '../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ICoverageAccessor, TestCoverage } from '../../common/testCoverage.js';
import { TestCoverageService } from '../../common/testCoverageService.js';
import { ITestProfileService } from '../../common/testProfileService.js';
import { LiveTestResult } from '../../common/testResult.js';
import { TestResultService } from '../../common/testResultService.js';
import { ITestResultStorage, RETAIN_MAX_RESULTS } from '../../common/testResultStorage.js';
import { TestRunProfileBitset } from '../../common/testTypes.js';

suite('TestCoverageService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('closes the coverage of an evicted test run', async () => {
		const results = store.add(new TestResultService(
			new MockContextKeyService(),
			upcastPartial<ITestResultStorage>({ read: async () => [], persist: async () => { } }),
			upcastPartial<ITestProfileService>({}),
			NullTelemetryService,
		));
		const service = store.add(new TestCoverageService(
			new MockContextKeyService(),
			results,
			new TestConfigurationService(),
			upcastPartial<IViewsService>({}),
		));
		const pushRun = (id: string) => {
			const result = results.push(new LiveTestResult(id, false, { group: TestRunProfileBitset.Coverage, targets: [] }, 0, NullTelemetryService));
			result.addTask({ id: `task-${id}`, name: 'task', running: false, ctrlId: 'ctrl' });
			return result;
		};

		const oldest = pushRun('oldest');
		const coverage = new TestCoverage(oldest, oldest.tasks[0].id, upcastPartial<IUriIdentityService>({}), upcastPartial<ICoverageAccessor>({}));
		(oldest.tasks[0].coverage as ISettableObservable<TestCoverage>).set(coverage, undefined);
		oldest.markComplete();

		for (let i = 1; i < RETAIN_MAX_RESULTS; i++) {
			pushRun(`newer-${i}`);
		}
		const beforeEviction = service.selected.get();
		pushRun('newest');

		assert.deepStrictEqual([beforeEviction === coverage, service.selected.get()], [true, undefined]);
	});
});
