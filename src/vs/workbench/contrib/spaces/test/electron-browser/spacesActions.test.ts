/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileDialogService, IOpenDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INativeHostService } from '../../../../../platform/native/common/native.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { ISpace, ISpacesService, SpaceOperationResult } from '../../../../../platform/spaces/common/spaces.js';
import { OpenFolderAsNewSpaceAction, OpenWorkspaceAsNewSpaceAction, RenameCurrentSpaceAction } from '../../electron-browser/spacesActions.js';

suite('Spaces actions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function openLabelsOf(options: IOpenDialogOptions | undefined): string[] {
		const openLabel = options?.openLabel;
		if (typeof openLabel === 'string') {
			return [openLabel];
		}

		return openLabel ? [openLabel.withMnemonic, openLabel.withoutMnemonic] : [];
	}

	async function runAndCaptureDialog(action: OpenFolderAsNewSpaceAction | OpenWorkspaceAsNewSpaceAction): Promise<IOpenDialogOptions | undefined> {
		const instantiationService = store.add(new TestInstantiationService());
		let captured: IOpenDialogOptions | undefined;

		instantiationService.stub(IFileDialogService, {
			defaultFolderPath: async () => URI.file('/work'),
			defaultWorkspacePath: async () => URI.file('/work'),
			showOpenDialog: async (options: IOpenDialogOptions) => {
				captured = options;
				return undefined; // cancelled
			}
		});
		instantiationService.stub(ISpacesService, {});
		instantiationService.stub(INotificationService, new TestNotificationService());

		await instantiationService.invokeFunction(accessor => action.run(accessor));

		return captured;
	}

	test('folder dialog button label has no raw mnemonic markers', async () => {
		const labels = openLabelsOf(await runAndCaptureDialog(new OpenFolderAsNewSpaceAction()));

		assert.deepStrictEqual(
			labels.map(label => ({ rawMnemonic: label.includes('&&'), opensAsSpace: label.replace(/[&_]/g, '').includes('Open as Space') })),
			[{ rawMnemonic: false, opensAsSpace: true }, { rawMnemonic: false, opensAsSpace: true }]
		);
	});

	test('workspace dialog button label has no raw mnemonic markers', async () => {
		const labels = openLabelsOf(await runAndCaptureDialog(new OpenWorkspaceAsNewSpaceAction()));

		assert.deepStrictEqual(labels.map(label => ({ rawMnemonic: label.includes('&&') })), [{ rawMnemonic: false }, { rawMnemonic: false }]);
	});

	test('accepting the default name unchanged, also with surrounding whitespace, does not make it a custom name; an empty name restores the default', async () => {
		const instantiationService = store.add(new TestInstantiationService());
		const space: ISpace = { id: 'space-1', name: 'project-a ', windowId: 1, workspace: undefined, createdAt: 0, lastActiveAt: 0, state: 'active', needsAttention: false };
		const renames: string[] = [];

		instantiationService.stub(ISpacesService, {
			getSpaces: async () => ({ spaces: [space], activeSpaceId: space.id }),
			renameSpace: async (_spaceId: string, name: string) => {
				renames.push(name);
				return { result: SpaceOperationResult.Ok };
			}
		});
		instantiationService.stub(INativeHostService, { windowId: 1 });
		instantiationService.stub(IQuickInputService, { input: async () => `${space.name} ` });
		instantiationService.stub(INotificationService, new TestNotificationService());

		await instantiationService.invokeFunction(accessor => new RenameCurrentSpaceAction().run(accessor));
		await instantiationService.invokeFunction(accessor => new RenameCurrentSpaceAction().run(accessor, ''));

		assert.deepStrictEqual(renames, ['']);
	});
});
