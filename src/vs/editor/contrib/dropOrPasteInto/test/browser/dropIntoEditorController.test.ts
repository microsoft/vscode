/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { VSDataTransfer } from '../../../../../base/common/dataTransfer.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IPosition, Position } from '../../../../common/core/position.js';
import { DocumentDropEdit, DocumentDropEditProvider, DocumentDropEditsSession } from '../../../../common/languages.js';
import { ITextModel } from '../../../../common/model.js';
import { createTextModel } from '../../../../test/common/testTextModel.js';
import { DropIntoEditorController } from '../../browser/dropIntoEditorController.js';

interface ITestDropIntoEditorController {
	getDropEdits(providers: readonly DocumentDropEditProvider[], model: ITextModel, position: IPosition, dataTransfer: VSDataTransfer, token: CancellationToken): Promise<{ edits: readonly DocumentDropEdit[] } & IDisposable>;
}

suite('DropIntoEditorController', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes edits that arrive after the drop was canceled', async () => {
		const deferred = new DeferredPromise<DocumentDropEditsSession>();
		const controller: ITestDropIntoEditorController = Object.create(DropIntoEditorController.prototype);
		const cts = store.add(new CancellationTokenSource());
		const model = store.add(createTextModel('text'));
		const sessionPromise = controller.getDropEdits([{ provideDocumentDropEdits: () => deferred.p }], model, new Position(1, 1), new VSDataTransfer(), cts.token);
		cts.cancel();
		const session = await sessionPromise;
		session.dispose();

		let disposeCount = 0;
		await deferred.complete({ edits: [], dispose: () => disposeCount++ });
		await deferred.p;

		assert.deepStrictEqual({ edits: session.edits, disposeCount }, { edits: [], disposeCount: 1 });
	});
});
