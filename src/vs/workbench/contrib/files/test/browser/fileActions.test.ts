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
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { NullFilesConfigurationService } from '../../../../test/common/workbenchTestServices.js';
import { ExplorerService } from '../../browser/explorerService.js';
import { cutFileHandler, incrementFileName, NEW_FILE_COMMAND_ID, pasteFileHandler } from '../../browser/fileActions.js';
import { IExplorerService, IExplorerView } from '../../browser/files.js';
import { ExplorerItem } from '../../common/explorerModel.js';

suite('Files - Paste', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('only a focused Explorer context menu requests a native paste for external files', async () => {
		const configurationService = new TestConfigurationService({ explorer: { incrementalNaming: 'simple' } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const folder = new ExplorerItem(URI.file('/workspace'), instantiationService.get(IFileService), configurationService, NullFilesConfigurationService, undefined, true);
		let focused = true;
		let pastes = 0;
		instantiationService.stub(IClipboardService, new class extends TestClipboardService {
			async hasNativeFiles(): Promise<boolean> { return true; }
			override async triggerPaste(): Promise<void> { pastes++; }
		});
		instantiationService.stub(IExplorerService, {
			hasViewFocus: () => focused,
			getEditable: () => undefined,
			getContext: () => [folder]
		});

		await instantiationService.invokeFunction(pasteFileHandler, folder.resource);
		const fromMenu = pastes;
		await instantiationService.invokeFunction(pasteFileHandler, {});
		const afterMultiRootMenu = pastes;
		await instantiationService.invokeFunction(pasteFileHandler);
		const afterKeyboard = pastes;
		await instantiationService.invokeFunction(pasteFileHandler, new DataTransfer().files);
		const afterEmptyFileList = pastes;
		focused = false;
		await instantiationService.invokeFunction(pasteFileHandler, {});
		assert.deepStrictEqual({ fromMenu, afterMultiRootMenu, afterKeyboard, afterEmptyFileList, afterBlur: pastes }, {
			fromMenu: 1, afterMultiRootMenu: 2, afterKeyboard: 2, afterEmptyFileList: 2, afterBlur: 2
		});
	});

	test('external files are copied after an Explorer cut, while an Explorer paste still moves the cut item', async () => {
		const configurationService = new TestConfigurationService({ explorer: { incrementalNaming: 'simple', confirmPasteNative: false } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const fileService = instantiationService.get(IFileService);
		const source = new ExplorerItem(URI.file('/workspace/cut.txt'), fileService, configurationService, NullFilesConfigurationService, undefined, false);
		const destination = new ExplorerItem(URI.file('/workspace/target'), fileService, configurationService, NullFilesConfigurationService, undefined, true);
		const external = URI.file('/external/copied.txt');
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File(['contents'], 'copied.txt'));
		const clipboardService = new TestClipboardService();
		instantiationService.stub(IClipboardService, clipboardService);
		const edits: ResourceFileEdit[] = [];
		let context = [source];
		instantiationService.stub(IExplorerService, {
			getContext: () => context,
			getEditable: () => undefined,
			setToCopy: items => clipboardService.writeResources(items.map(item => item.resource)),
			findClosest: () => null,
			applyBulkEdit: async changes => { edits.push(...changes); },
			select: async () => { }
		});

		await instantiationService.invokeFunction(cutFileHandler);
		context = [destination];
		await instantiationService.invokeFunction(pasteFileHandler, clipboardData.files, () => external.fsPath);

		context = [source];
		await instantiationService.invokeFunction(cutFileHandler);
		context = [destination];
		await instantiationService.invokeFunction(pasteFileHandler);

		assert.deepStrictEqual(edits.map(edit => ({ from: edit.oldResource?.path, to: edit.newResource?.path, copy: !!edit.options.copy })), [
			{ from: external.path, to: '/workspace/target/copied.txt', copy: true },
			{ from: source.resource.path, to: '/workspace/target/cut.txt', copy: false },
		]);
	});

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

	test('a paste ends the cut even if clearing the cut decorations fails', async () => {
		const configurationService = new TestConfigurationService({ explorer: { incrementalNaming: 'simple' } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const fileService = instantiationService.get(IFileService);
		const clipboardService = new TestClipboardService();
		instantiationService.stub(IClipboardService, clipboardService);

		const source = new ExplorerItem(URI.file('/workspace/some-file'), fileService, configurationService, NullFilesConfigurationService, undefined, false);
		const destination = new ExplorerItem(URI.file('/workspace/some-folder'), fileService, configurationService, NullFilesConfigurationService, undefined, true);
		const repaintError = new Error('Data tree node not found');
		const edits: ResourceFileEdit[] = [];
		let context = [source];
		instantiationService.stub(IExplorerService, {
			getContext: () => context,
			getEditable: () => undefined,
			findClosest: () => null,
			select: async () => { },
			setToCopy: async (items, cut) => {
				await clipboardService.writeResources(items.map(item => item.resource));
				if (!cut && !items.length) {
					throw repaintError;
				}
			},
			applyBulkEdit: async resourceFileEdits => { edits.push(...resourceFileEdits); }
		});

		await instantiationService.invokeFunction(cutFileHandler);
		context = [destination];
		// the browser assert shim's rejects() takes no expected error, so compare the rejection itself
		const rejection = await instantiationService.invokeFunction(pasteFileHandler).then(() => undefined, error => error);
		assert.strictEqual(rejection, repaintError);

		// A file copied afterwards is pasted as a copy, not moved
		await clipboardService.writeResources([source.resource]);
		await instantiationService.invokeFunction(pasteFileHandler);

		assert.deepStrictEqual(edits.map(edit => !!edit.options.copy), [false, true]);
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
