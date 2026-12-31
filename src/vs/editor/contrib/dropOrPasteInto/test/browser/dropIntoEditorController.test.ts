/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { VSDataTransfer } from '../../../../../base/common/dataTransfer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Position } from '../../../../common/core/position.js';
import { DocumentDropEditsSession } from '../../../../common/languages.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';
import { DropIntoEditorController } from '../../browser/dropIntoEditorController.js';

suite('DropIntoEditorController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes edits that arrive after the drop was canceled', async () => {
		const deferred = new DeferredPromise<DocumentDropEditsSession>();
		const cts = store.add(new CancellationTokenSource());
		const model = store.add(createTextModel('text'));
		// eslint-disable-next-line local/code-no-bracket-notation-for-identifiers
		const sessionPromise = DropIntoEditorController.prototype['getDropEdits']([{ provideDocumentDropEdits: () => deferred.p }], model, new Position(1, 1), new VSDataTransfer(), cts.token);
		cts.cancel();
		(await sessionPromise).dispose();

		let disposeCount = 0;
		await deferred.complete({ edits: [], dispose: () => disposeCount++ });

		assert.strictEqual(disposeCount, 1);
	});
});
