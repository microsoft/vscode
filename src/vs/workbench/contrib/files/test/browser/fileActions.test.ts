/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBulkEditService, ResourceFileEdit } from '../../../../../editor/browser/services/bulkEditService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IWorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { stub } from 'sinon';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { createFileStat, NullFilesConfigurationService } from '../../../../test/common/workbenchTestServices.js';
import { ExplorerService } from '../../browser/explorerService.js';
import { copyFileHandler, cutFileHandler, deleteFileHandler, findValidPasteFileTarget, incrementFileName, NEW_FILE_COMMAND_ID, pasteFileHandler } from '../../browser/fileActions.js';
import { IExplorerService, IExplorerView } from '../../browser/files.js';
import { ExplorerItem } from '../../common/explorerModel.js';

suite('Files - Paste', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('cut reports an existing destination without claiming the source was deleted (#206471)', async () => {
		const configurationService = new TestConfigurationService({ explorer: { incrementalNaming: 'simple' } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const fileService = instantiationService.get(IFileService);
		const clipboardService = new TestClipboardService();
		instantiationService.stub(IClipboardService, clipboardService);
		const notification = instantiationService.spy(INotificationService, 'error');

		const source = new ExplorerItem(URI.file('/workspace/some-file'), fileService, configurationService, NullFilesConfigurationService, undefined, false);
		const destination = new ExplorerItem(URI.file('/workspace/some-folder'), fileService, configurationService, NullFilesConfigurationService, undefined, true);
		const error = new FileOperationError('The target already exists at the destination.', FileOperationResult.FILE_MOVE_CONFLICT);
		let context = [source];
		instantiationService.stub(IExplorerService, {
			getContext: () => context,
			getEditable: () => undefined,
			setToCopy: async items => {
				await clipboardService.writeResources(items.map(item => item.resource));
			},
			applyBulkEdit: async () => { throw error; }
		});

		await instantiationService.invokeFunction(cutFileHandler);
		context = [destination];
		await instantiationService.invokeFunction(pasteFileHandler);

		assert.deepStrictEqual(notification.args, [[error.message]]);
	});

	test('pasting a copied folder onto itself creates a sibling copy instead of a nested folder', async () => {
		const configurationService = new TestConfigurationService({ explorer: { incrementalNaming: 'simple', confirmUndo: 'default' } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const folder = URI.file('/workspace/foo');
		const fileService = instantiationService.get(IFileService);
		stub(fileService, 'stat').callsFake(async uri => createFileStat(uri, false, false, true));
		stub(fileService, 'exists').callsFake(async uri => uri.path === '/workspace/foo');
		const clipboardService = new TestClipboardService();
		await clipboardService.writeResources([folder]);
		instantiationService.stub(IClipboardService, clipboardService);
		const applied: ResourceFileEdit[] = [];
		instantiationService.stub(IExplorerService, new class extends mock<IExplorerService>() {
			override hasViewFocus(): boolean { return false; }
			override getEditable(): undefined { return undefined; }
			override findClosest(): null { return null; }
			override async select(): Promise<void> { }
			override async setToCopy(): Promise<void> { }
			override async applyBulkEdit(edit: ResourceFileEdit[]): Promise<void> { applied.push(...edit); }
		});
		const notification = instantiationService.spy(INotificationService, 'error');

		await instantiationService.invokeFunction(pasteFileHandler, folder, [folder]);

		assert.deepStrictEqual({
			newResources: applied.map(edit => edit.newResource?.toString()),
			notificationErrors: notification.args
		}, {
			newResources: [URI.file('/workspace/foo copy').toString()],
			notificationErrors: []
		});
	});
});

suite('Files - New File', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('a second New File while naming a new file replaces it in the same folder', async () => {
		const configurationService = new TestConfigurationService({ explorer: { autoReveal: false } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		instantiationService.stub(IHostService, { onDidChangeFocus: Event.None });
		instantiationService.stub(IBulkEditService, {});
		instantiationService.stub(IViewsService, { isViewVisible: () => true, openView: async <T>() => ({}) as T });
		const explorerService = disposables.add(instantiationService.createInstance(ExplorerService));
		instantiationService.stub(IExplorerService, explorerService);
		let focus: ExplorerItem[] = [];
		explorerService.registerView(new class extends mock<IExplorerView>() {
			override async setEditable(): Promise<void> { }
			override async refresh(): Promise<void> { }
			override getContext(): ExplorerItem[] {
				return focus;
			}
		});
		const root = explorerService.roots[0];
		const folder = new ExplorerItem(joinPath(root.resource, 'src'), instantiationService.get(IFileService), configurationService, NullFilesConfigurationService, root, true);
		root.addChild(folder);
		const newFile = () => instantiationService.invokeFunction(CommandsRegistry.getCommand(NEW_FILE_COMMAND_ID)!.handler);

		focus = [folder];
		await newFile();
		const first = explorerService.getEditable()?.stat;
		// The tree focuses the placeholder while its name is typed
		focus = [first!];
		await newFile();
		const second = explorerService.getEditable()?.stat;

		assert.deepStrictEqual({ replaced: first !== second, parent: second?.parent?.name, children: [...folder.children.values()].map(child => child === second ? 'second' : child.name) }, {
			replaced: true,
			parent: 'src',
			children: ['second'],
		});
	});

	test('New File from an explicit context target uses the clicked folder even when opening Explorer focuses it', async () => {
		const configurationService = new TestConfigurationService({ explorer: { autoReveal: false } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		let viewFocused = false;
		instantiationService.stub(IHostService, { onDidChangeFocus: Event.None });
		instantiationService.stub(IBulkEditService, {});
		instantiationService.stub(IViewsService, {
			isViewVisible: () => true,
			openView: async <T>() => {
				viewFocused = true;
				return {} as T;
			}
		});
		const explorerService = disposables.add(instantiationService.createInstance(ExplorerService));
		instantiationService.stub(IExplorerService, explorerService);
		explorerService.registerView(new class extends mock<IExplorerView>() {
			override hasFocus(): boolean { return viewFocused; }
			override async setEditable(): Promise<void> { }
			override async refresh(): Promise<void> { }
			override async selectResource(): Promise<void> { }
			override getContext(): ExplorerItem[] { return []; }
		});
		const root = explorerService.roots[0];
		const folder = new ExplorerItem(joinPath(root.resource, 'src'), instantiationService.get(IFileService), configurationService, NullFilesConfigurationService, root, true);
		root.addChild(folder);

		const handler = CommandsRegistry.getCommand(NEW_FILE_COMMAND_ID)!.handler;
		await instantiationService.invokeFunction(handler, folder.resource, [folder.resource]);

		assert.strictEqual(explorerService.getEditable()?.stat.parent, folder);
	});
});

suite('Files - Increment file name simple', () => {

	test('Increment file name without any version', function () {
		const name = 'test.js';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy.js');
	});

	test('Increment file name with suffix version', function () {
		const name = 'test copy.js';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy 2.js');
	});

	test('Increment file name with suffix version with leading zeros', function () {
		const name = 'test copy 005.js';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy 6.js');
	});

	test('Increment file name with suffix version, too big number', function () {
		const name = 'test copy 9007199254740992.js';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy 9007199254740992 copy.js');
	});

	test('Increment file name with just version in name', function () {
		const name = 'copy.js';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'copy copy.js');
	});

	test('Increment file name with just version in name, v2', function () {
		const name = 'copy 2.js';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'copy 2 copy.js');
	});

	test('Increment file name without any extension or version', function () {
		const name = 'test';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy');
	});

	test('Increment file name without any extension or version, trailing dot', function () {
		const name = 'test.';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy.');
	});

	test('Increment file name without any extension or version, leading dot', function () {
		const name = '.test';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, '.test copy');
	});

	test('Increment file name without any extension or version, leading dot v2', function () {
		const name = '..test';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, '. copy.test');
	});

	test('Increment file name without any extension but with suffix version', function () {
		const name = 'test copy 5';
		const result = incrementFileName(name, false, 'simple');
		assert.strictEqual(result, 'test copy 6');
	});

	test('Increment folder name without any version', function () {
		const name = 'test';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test copy');
	});

	test('Increment folder name with suffix version', function () {
		const name = 'test copy';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test copy 2');
	});

	test('Increment folder name with suffix version, leading zeros', function () {
		const name = 'test copy 005';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test copy 6');
	});

	test('Increment folder name with suffix version, too big number', function () {
		const name = 'test copy 9007199254740992';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test copy 9007199254740992 copy');
	});

	test('Increment folder name with just version in name', function () {
		const name = 'copy';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'copy copy');
	});

	test('Increment folder name with just version in name, v2', function () {
		const name = 'copy 2';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'copy 2 copy');
	});

	test('Increment folder name "with extension" but without any version', function () {
		const name = 'test.js';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test.js copy');
	});

	test('Increment folder name "with extension" and with suffix version', function () {
		const name = 'test.js copy 5';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test.js copy 6');
	});

	test('Increment file/folder name with suffix version, special case 1', function () {
		const name = 'test copy 0';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test copy');
	});

	test('Increment file/folder name with suffix version, special case 2', function () {
		const name = 'test copy 1';
		const result = incrementFileName(name, true, 'simple');
		assert.strictEqual(result, 'test copy 2');
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});

suite('Files - Increment file name smart', () => {

	test('Increment file name without any version', function () {
		const name = 'test.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test.1.js');
	});

	test('Increment folder name without any version', function () {
		const name = 'test';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, 'test.1');
	});

	test('Increment file name with suffix version', function () {
		const name = 'test.1.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test.2.js');
	});

	test('Increment file name with suffix version with trailing zeros', function () {
		const name = 'test.001.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test.002.js');
	});

	test('Increment file name with suffix version with trailing zeros, changing length', function () {
		const name = 'test.009.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test.010.js');
	});

	test('Increment file name with suffix version with `-` as separator', function () {
		const name = 'test-1.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test-2.js');
	});

	test('Increment file name with suffix version with `-` as separator, trailing zeros', function () {
		const name = 'test-001.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test-002.js');
	});

	test('Increment file name with suffix version with `-` as separator, trailing zeros, changnig length', function () {
		const name = 'test-099.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test-100.js');
	});

	test('Increment file name with suffix version with `_` as separator', function () {
		const name = 'test_1.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test_2.js');
	});

	test('Increment folder name with suffix version', function () {
		const name = 'test.1';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, 'test.2');
	});

	test('Increment folder name with suffix version, trailing zeros', function () {
		const name = 'test.001';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, 'test.002');
	});

	test('Increment folder name with suffix version with `-` as separator', function () {
		const name = 'test-1';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, 'test-2');
	});

	test('Increment folder name with suffix version with `_` as separator', function () {
		const name = 'test_1';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, 'test_2');
	});

	test('Increment file name with suffix version, too big number', function () {
		const name = 'test.9007199254740992.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'test.9007199254740992.1.js');
	});

	test('Increment folder name with suffix version, too big number', function () {
		const name = 'test.9007199254740992';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, 'test.9007199254740992.1');
	});

	test('Increment file name with prefix version', function () {
		const name = '1.test.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '2.test.js');
	});

	test('Increment file name with just version in name', function () {
		const name = '1.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '2.js');
	});

	test('Increment file name with just version in name, too big number', function () {
		const name = '9007199254740992.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '9007199254740992.1.js');
	});

	test('Increment file name with prefix version, trailing zeros', function () {
		const name = '001.test.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '002.test.js');
	});

	test('Increment file name with prefix version with `-` as separator', function () {
		const name = '1-test.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '2-test.js');
	});

	test('Increment file name with prefix version with `_` as separator', function () {
		const name = '1_test.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '2_test.js');
	});

	test('Increment file name with prefix version, too big number', function () {
		const name = '9007199254740992.test.js';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '9007199254740992.test.1.js');
	});

	test('Increment file name with just version and no extension', function () {
		const name = '001004';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '001005');
	});

	test('Increment file name with just version and no extension, too big number', function () {
		const name = '9007199254740992';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, '9007199254740992.1');
	});

	test('Increment file name with no extension and no version', function () {
		const name = 'file';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'file1');
	});

	test('Increment file name with no extension', function () {
		const name = 'file1';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'file2');
	});

	test('Increment file name with no extension, too big number', function () {
		const name = 'file9007199254740992';
		const result = incrementFileName(name, false, 'smart');
		assert.strictEqual(result, 'file9007199254740992.1');
	});

	test('Increment folder name with prefix version', function () {
		const name = '1.test';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, '2.test');
	});

	test('Increment folder name with prefix version, too big number', function () {
		const name = '9007199254740992.test';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, '9007199254740992.test.1');
	});

	test('Increment folder name with prefix version, trailing zeros', function () {
		const name = '001.test';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, '002.test');
	});

	test('Increment folder name with prefix version  with `-` as separator', function () {
		const name = '1-test';
		const result = incrementFileName(name, true, 'smart');
		assert.strictEqual(result, '2-test');
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});

suite('Files - Context menu resource arguments', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('copy and cut use explicit resources instead of the current Explorer selection', async () => {
		const configurationService = new TestConfigurationService();
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const resource = URI.file('/workspace/explicit.txt');
		let copied: { resources: string[]; cut: boolean } | undefined;
		let explorerContextReads = 0;
		instantiationService.stub(IExplorerService, new class extends mock<IExplorerService>() {
			override hasViewFocus(): boolean {
				return false;
			}
			override getContext(): ExplorerItem[] {
				explorerContextReads++;
				return [];
			}
			override async setToCopy(items: readonly { readonly resource: URI }[], cut: boolean): Promise<void> {
				copied = { resources: items.map(item => item.resource.toString()), cut };
			}
		});

		await instantiationService.invokeFunction(copyFileHandler, resource, [resource]);
		assert.deepStrictEqual({ copied, explorerContextReads }, {
			copied: { resources: [resource.toString()], cut: false },
			explorerContextReads: 0
		});

		await instantiationService.invokeFunction(cutFileHandler, resource, [resource]);
		assert.deepStrictEqual({ copied, explorerContextReads }, {
			copied: { resources: [resource.toString()], cut: true },
			explorerContextReads: 0
		});
	});

	test('delete uses explicit resources and ignores workspace roots', async () => {
		const configurationService = new TestConfigurationService();
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const resource = URI.file('/workspace/explicit.txt');
		const rootResource = instantiationService.get(IWorkspaceContextService).getWorkspace().folders[0].uri;
		const appliedEdits: ResourceFileEdit[] = [];
		let explorerContextReads = 0;
		instantiationService.stub(IExplorerService, new class extends mock<IExplorerService>() {
			override hasViewFocus(): boolean {
				return false;
			}
			override getContext(): ExplorerItem[] {
				explorerContextReads++;
				return [];
			}
			override async applyBulkEdit(edit: ResourceFileEdit[]): Promise<void> {
				appliedEdits.push(...edit);
			}
		});
		instantiationService.stub(IWorkingCopyFileService, new class extends mock<IWorkingCopyFileService>() {
			override getDirty(): never[] {
				return [];
			}
		});
		stub(instantiationService.get(IDialogService), 'confirm').resolves({ confirmed: true });

		await instantiationService.invokeFunction(deleteFileHandler, resource, [resource]);
		assert.deepStrictEqual({
			edits: appliedEdits.map(edit => edit.oldResource?.toString()),
			explorerContextReads
		}, {
			edits: [resource.toString()],
			explorerContextReads: 0
		});

		await instantiationService.invokeFunction(deleteFileHandler, rootResource, [rootResource]);
		assert.strictEqual(appliedEdits.length, 1);
	});

	test('paste collision detection checks the file system instead of the Explorer model', async () => {
		const instantiationService = workbenchInstantiationService(undefined, disposables);
		const fileService = instantiationService.get(IFileService);
		const existsStub = stub(fileService, 'exists').callsFake(async uri => uri.path === '/workspace/some-file.txt');
		try {
			const result = await findValidPasteFileTarget(
				fileService,
				instantiationService.get(IDialogService),
				URI.file('/workspace'),
				{ resource: URI.file('/source/some-file.txt'), isDirectory: false, allowOverwrite: false },
				'simple'
			);
			assert.strictEqual(result?.toString(), URI.file('/workspace/some-file copy.txt').toString());
		} finally {
			existsStub.restore();
		}
	});
});
