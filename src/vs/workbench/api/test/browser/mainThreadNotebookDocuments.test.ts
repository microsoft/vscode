/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { createSingleCallFunction } from '../../../../base/common/functional.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { timeout } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { NotebookTextModel } from '../../../contrib/notebook/common/model/notebookTextModel.js';
import { IResolvedNotebookEditorModel } from '../../../contrib/notebook/common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../../contrib/notebook/common/notebookEditorModelResolverService.js';
import { MainThreadNotebookDocuments } from '../../browser/mainThreadNotebookDocuments.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadNotebookDocuments', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function createNotebookWithContent(isDirty = false) {
		const references = { acquired: 0, released: 0 };
		const onWillDispose = store.add(new Emitter<void>());
		const service = store.add(new MainThreadNotebookDocuments(
			SingleProxyRPCProtocol({ $acceptDirtyStateChanged() { } }),
			upcastPartial<INotebookEditorModelResolverService>({
				onDidChangeDirty: Event.None,
				onDidSaveNotebook: Event.None,
				onWillFailWithConflict: Event.None,
				async resolve() {
					references.acquired++;
					return {
						object: upcastPartial<IResolvedNotebookEditorModel>({
							resource: URI.parse('untitled:Untitled-1.test'),
							notebook: upcastPartial<NotebookTextModel>({ onWillDispose: onWillDispose.event, reset() { } })
						}),
						dispose: createSingleCallFunction(() => {
							references.released++;
							if (!isDirty) {
								onWillDispose.fire(); // the last reference disposes the notebook
							}
						})
					};
				}
			}),
			upcastPartial<IUriIdentityService>({ extUri })
		));
		await service.$tryCreateNotebook({ viewType: 'test', content: { cells: [], metadata: {} } });
		return { references, onWillDispose };
	}

	test('releases a notebook created with content after some time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { references } = await createNotebookWithContent();
		assert.deepStrictEqual(references, { acquired: 1, released: 0 });

		await timeout(1000 * 60 * 4);
		assert.deepStrictEqual(references, { acquired: 1, released: 1 });
	}));

	test('stops listening to a notebook with unsaved changes when its reference is released', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { references, onWillDispose } = await createNotebookWithContent(true);
		await timeout(1000 * 60 * 4);
		assert.deepStrictEqual({ references, hasListeners: onWillDispose.hasListeners() }, { references: { acquired: 1, released: 1 }, hasListeners: false });
	}));

	test('releases a notebook created with content when it is disposed', async () => {
		const { references, onWillDispose } = await createNotebookWithContent();
		onWillDispose.fire();
		assert.deepStrictEqual(references, { acquired: 1, released: 1 });
	});
});
