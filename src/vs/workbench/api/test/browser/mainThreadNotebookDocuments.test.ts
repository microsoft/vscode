/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../base/test/common/timeTravelScheduler.js';
import { timeout } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { NotebookTextModel } from '../../../contrib/notebook/common/model/notebookTextModel.js';
import { IResolvedNotebookEditorModel } from '../../../contrib/notebook/common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../../contrib/notebook/common/notebookEditorModelResolverService.js';
import { mock } from '../../../test/common/workbenchTestServices.js';
import { MainThreadNotebookDocuments } from '../../browser/mainThreadNotebookDocuments.js';
import { ExtHostNotebookDocumentsShape } from '../../common/extHost.protocol.js';
import { SingleProxyRPCProtocol } from '../common/testRPCProtocol.js';

suite('MainThreadNotebookDocuments', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService() {
		const state = { references: 0 };
		const onWillDispose = store.add(new Emitter<void>());
		const resource = URI.from({ scheme: 'untitled', path: 'Untitled-1.test' });
		const notebook = new class extends mock<NotebookTextModel>() {
			override readonly uri = resource;
			override readonly onWillDispose = onWillDispose.event;
			override reset() { }
		};
		const model = new class extends mock<IResolvedNotebookEditorModel>() {
			override readonly resource = resource;
			override readonly notebook = notebook;
		};
		const resolverService = new class extends mock<INotebookEditorModelResolverService>() {
			override readonly onDidChangeDirty = Event.None;
			override readonly onDidSaveNotebook = Event.None;
			override readonly onWillFailWithConflict = Event.None;
			override async resolve() {
				state.references++;
				let disposed = false;
				return {
					object: model,
					dispose: () => {
						if (!disposed) {
							disposed = true;
							state.references--;
							if (state.references === 0) {
								// the last reference disposes the notebook
								onWillDispose.fire();
							}
						}
					}
				};
			}
		};
		const service = store.add(new MainThreadNotebookDocuments(
			SingleProxyRPCProtocol(new class extends mock<ExtHostNotebookDocumentsShape>() {
				override $acceptDirtyStateChanged() { }
			}),
			resolverService,
			new class extends mock<IUriIdentityService>() {
				override readonly extUri = extUri;
			},
		));
		return { service, state, onWillDispose };
	}

	const options = { viewType: 'test', content: { cells: [], metadata: {} } };

	test('releases a notebook created with content after some time', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { service, state } = createService();
		await service.$tryCreateNotebook(options);
		assert.strictEqual(state.references, 1);

		await timeout(1000 * 60 * 4);
		assert.strictEqual(state.references, 0);
	}));

	test('releases a notebook created with content when it is disposed', async () => {
		const { service, state, onWillDispose } = createService();
		await service.$tryCreateNotebook(options);
		assert.strictEqual(state.references, 1);

		onWillDispose.fire();
		assert.strictEqual(state.references, 0);
	});
});
