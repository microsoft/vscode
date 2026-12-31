/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { TestingDecorations } from '../../browser/testingDecorations.js';
import { Testing } from '../../common/constants.js';
import { NullTestService } from '../../common/nullTestingService.js';
import { ITestingDecorationsService } from '../../common/testingDecorations.js';
import { ITestingPeekOpener } from '../../common/testingPeekOpener.js';
import { LiveTestResult } from '../../common/testResult.js';
import { ITestResultService } from '../../common/testResultService.js';
import { ITestService } from '../../common/testService.js';
import { TestRunProfileBitset } from '../../common/testTypes.js';

suite('Testing Decorations', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the output of a test run again after it was hidden or the editor had no model', () => {
		withTestCodeEditor('first line', {}, (editor, _viewModel, instantiationService) => {
			const model = editor.getModel();
			// The test editor has no real container element to put styles on
			editor.getContainerDomNode = () => document.createElement('div');

			const result = ds.add(new LiveTestResult('result', false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
			result.addTask({ id: 'task', name: 'task', running: true, ctrlId: 'ctrl' });
			result.appendOutput(VSBuffer.fromString('hello'), 'task', { uri: model.uri, range: new Range(1, 1, 1, 1) });

			instantiationService.stub(ITestingPeekOpener, {});
			instantiationService.stub(IUriIdentityService, { asCanonicalUri: uri => uri });
			instantiationService.stub(ITestingDecorationsService, { onDidChange: Event.None, syncDecorations: () => Object.assign([], { size: 0, getById: () => undefined }) });
			instantiationService.stub(ITestResultService, { results: [result], onResultsChanged: Event.None, onTestChanged: Event.None });
			const testService = ds.add(instantiationService.createInstance(NullTestService));
			instantiationService.stub(ITestService, testService);
			editor.registerAndInstantiateContribution(Testing.DecorationsContributionId, TestingDecorations);

			const getMessageCount = () => model.getAllDecorations().filter(d => d.options.after?.content === 'hello').length;
			const messageCounts = [true, false, true].map(show => {
				testService.showInlineOutput.value = show;
				return getMessageCount();
			});
			editor.setModel(null);
			editor.setModel(model);
			assert.deepStrictEqual([...messageCounts, getMessageCount()], [1, 0, 1, 1]);
		});
	});
});
