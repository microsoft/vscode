/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IExtensionGalleryService, IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagement.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent, toWorkspaceFolder, WorkbenchState } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IVirtualWorkspaceConnectionStatusService, VirtualWorkspaceConnectionStatusService } from '../../../../services/remote/common/virtualWorkspaceConnectionStatus.js';
import { IStatusbarEntry, IStatusbarService } from '../../../../services/statusbar/browser/statusbar.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { RemoteStatusIndicator } from '../../browser/remoteIndicator.js';

suite('RemoteStatusIndicator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('follows the first folder when the folders of a virtual workspace change', async () => {
		const scheme = 'test-vfs';
		const folderA = URI.from({ scheme, authority: 'env-a', path: '/repo' });
		const folderB = URI.from({ scheme, authority: 'env-b', path: '/repo' });
		const workspace = testWorkspace(folderA, folderB);
		const onDidChangeWorkspaceFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const onDidChangeWorkbenchState = store.add(new Emitter<WorkbenchState>());
		const connectionStatus = store.add(new VirtualWorkspaceConnectionStatusService());
		connectionStatus.setStatus(scheme, 'env-a', { state: 'connected' });
		connectionStatus.setStatus(scheme, 'env-b', { state: 'disconnected' });

		let text: string | undefined;
		const instantiationService = workbenchInstantiationService(undefined, store);
		instantiationService.stub(IWorkspaceContextService, {
			getWorkspace: () => workspace,
			onDidChangeWorkspaceFolders: onDidChangeWorkspaceFolders.event,
			onDidChangeWorkbenchState: onDidChangeWorkbenchState.event,
		});
		instantiationService.stub(IVirtualWorkspaceConnectionStatusService, connectionStatus);
		instantiationService.stub(IStatusbarService, {
			addEntry: (entry: IStatusbarEntry) => {
				text = entry.text;
				return { update: (updated: IStatusbarEntry) => { text = updated.text; }, dispose: () => { } };
			},
		});
		instantiationService.stub(IExtensionGalleryService, { isEnabled: () => false });
		instantiationService.stub(IExtensionManagementService, { onDidUninstallExtension: Event.None, getInstalled: async () => [] });

		store.add(instantiationService.createInstance(RemoteStatusIndicator));
		await timeout(0);
		const texts = [text];

		workspace.folders = [toWorkspaceFolder(folderB)];
		onDidChangeWorkspaceFolders.fire({ added: [], removed: [toWorkspaceFolder(folderA)], changed: [] });
		texts.push(text);

		connectionStatus.setStatus(scheme, 'env-b', { state: 'connected' });
		texts.push(text);

		assert.deepStrictEqual(texts, ['$(remote) env-a', '$(alert) Disconnected from env-b', '$(remote) env-b']);
	});
});
