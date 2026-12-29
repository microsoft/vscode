/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { withTestCodeEditor } from '../../../../../editor/test/browser/testCodeEditor.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { TestingDecorations } from '../../browser/testingDecorations.js';
import { MutableObservableValue } from '../../common/observableValue.js';
import { ITestingDecorationsService } from '../../common/testingDecorations.js';
import { ITestingPeekOpener } from '../../common/testingPeekOpener.js';
import { LiveTestResult } from '../../common/testResult.js';
import { ITestResultService, ResultChangeEvent } from '../../common/testResultService.js';
import { IMainThreadTestCollection, ITestService } from '../../common/testService.js';
import { TestRunProfileBitset } from '../../common/testTypes.js';

suite('Testing Decorations', () => {
	const ds = ensureNoDisposablesAreLeakedInTestSuite();

	test('shows the output of a test run again after it was hidden', () => {
		withTestCodeEditor('first line', {}, (editor, _viewModel, instantiationService) => {
			const model = editor.getModel()!;
			// The test editor has no real container element to put styles on
			editor.getContainerDomNode = () => upcastPartial<HTMLElement>({ style: upcastPartial<CSSStyleDeclaration>({ setProperty: () => { } }) });

			const result = ds.add(new LiveTestResult('result', false, { group: TestRunProfileBitset.Run, targets: [] }, 0, NullTelemetryService));
			result.addTask({ id: 'task', name: 'task', running: true, ctrlId: 'ctrl' });
			result.appendOutput(VSBuffer.fromString('hello'), 'task', { uri: model.uri, range: new Range(1, 1, 1, 1) });

			const showInlineOutput = ds.add(new MutableObservableValue(true));
			const onResultsChanged = ds.add(new Emitter<ResultChangeEvent>());
			instantiationService.stub(ITestingPeekOpener, {});

			const decorations = ds.add(new TestingDecorations(
				editor,
				instantiationService.get(ICodeEditorService),
				upcastPartial<ITestService>({ showInlineOutput, collection: upcastPartial<IMainThreadTestCollection>({ getNodeByUrl: () => [], rootIds: [] }) }),
				upcastPartial<ITestingDecorationsService>({ onDidChange: Event.None, syncDecorations: () => ({ size: 0, getById: () => undefined, [Symbol.iterator]: () => [][Symbol.iterator]() }) }),
				upcastPartial<IUriIdentityService>({ asCanonicalUri: uri => uri }),
				upcastPartial<ITestResultService>({ results: [result], onResultsChanged: onResultsChanged.event, onTestChanged: Event.None }),
				new TestConfigurationService(),
				instantiationService,
			));

			const getMessageCount = () => model.getAllDecorations().filter(d => d.options.after?.content === 'hello').length;

			onResultsChanged.fire({ completed: result });
			assert.strictEqual(getMessageCount(), 1);

			showInlineOutput.value = false;
			assert.strictEqual(getMessageCount(), 0);

			showInlineOutput.value = true;
			assert.strictEqual(getMessageCount(), 1);

			decorations.dispose();
		});
	});
});
