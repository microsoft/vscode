/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IPickOptions, IQuickInputService, IQuickPickItem, NO_KEY_MODS, QuickPickInput } from '../../../../platform/quickinput/common/quickInput.js';
import { IOpenWindowOptions, IWindowOpenable } from '../../../../platform/window/common/window.js';
import { IRecentlyOpened, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { OpenRecentAction } from '../../../browser/actions/windowActions.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';

suite('Open Recent', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function pick(label: string, keyMods = NO_KEY_MODS) {
		const services = workbenchInstantiationService(undefined, disposables);
		services.stub(IWorkspacesService, 'getRecentlyOpened', async (): Promise<IRecentlyOpened> => ({
			files: [{ fileUri: URI.file('/file.txt'), label: 'file.txt' }],
			workspaces: [
				{ folderUri: URI.file('/folder'), label: 'folder' },
				{ workspace: { id: 'workspace', configPath: URI.file('/saved.code-workspace') }, label: 'saved.code-workspace' }
			]
		}));
		services.stub(IQuickInputService, 'pick', async (items: QuickPickInput[], options: IPickOptions<IQuickPickItem>) => {
			options.onKeyMods?.(keyMods);
			return items.find(item => item.label === label);
		});
		let openOptions: IOpenWindowOptions | undefined;
		services.stub(IHostService, 'openWindow', async (_toOpen: IWindowOpenable[], options: IOpenWindowOptions) => {
			openOptions = options;
		});

		await services.invokeFunction(accessor => new OpenRecentAction().run(accessor));
		return openOptions;
	}

	test('only file picks use the file dialog policy without forcing a window', async () => {
		const unmodified = { forceNewWindow: false, forceReuseWindow: false, remoteAuthority: null };
		assert.deepStrictEqual({
			file: await pick('file.txt'),
			folder: await pick('folder'),
			workspace: await pick('saved.code-workspace')
		}, {
			file: { ...unmodified, fromFilePicker: true },
			folder: { ...unmodified, fromFilePicker: false },
			workspace: { ...unmodified, fromFilePicker: false }
		});
	});

	test('Ctrl and Alt still force a new or reused window for files', async () => {
		assert.deepStrictEqual({
			ctrl: await pick('file.txt', { ...NO_KEY_MODS, ctrlCmd: true }),
			alt: await pick('file.txt', { ...NO_KEY_MODS, alt: true })
		}, {
			ctrl: { fromFilePicker: true, forceNewWindow: true, forceReuseWindow: false, remoteAuthority: null },
			alt: { fromFilePicker: true, forceNewWindow: false, forceReuseWindow: true, remoteAuthority: null }
		});
	});
});
