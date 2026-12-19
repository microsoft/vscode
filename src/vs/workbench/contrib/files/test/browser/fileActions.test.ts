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
import { IBulkEditService } from '../../../../../editor/browser/services/bulkEditService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { TestClipboardService } from '../../../../../platform/clipboard/test/common/testClipboardService.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { workbenchInstantiationService } from '../../../../test/browser/workbenchTestServices.js';
import { NullFilesConfigurationService, TestContextService, TestFileService } from '../../../../test/common/workbenchTestServices.js';
import { ExplorerService } from '../../browser/explorerService.js';
import { copyFileHandler, cutFileHandler, deleteFileHandler, findValidPasteFileTarget, incrementFileName, moveFileToTrashHandler, NEW_FILE_COMMAND_ID, pasteFileHandler } from '../../browser/fileActions.js';
import { IExplorerService, IExplorerView } from '../../browser/files.js';
import { ExplorerItem } from '../../common/explorerModel.js';

suite('Files - Delete', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('delete and trash skip roots, workspace folders and unresolved links in a mixed selection', async () => {
		const configuration = new TestConfigurationService({ explorer: { confirmDelete: false, workspaceFolderLayout: 'nested' } });
		const instantiation = workbenchInstantiationService({ configurationService: () => configuration }, disposables);
		const repo = URI.file('/workspace');
		instantiation.stub(IWorkspaceContextService, new TestContextService(testWorkspace(repo, joinPath(repo, 'packages', 'app'))));
		instantiation.stub(IHostService, { onDidChangeFocus: Event.None });
		instantiation.stub(IBulkEditService, {});
		const explorer = disposables.add(instantiation.createInstance(ExplorerService));
		instantiation.stub(IExplorerService, explorer);
		const root = explorer.roots[0];
		const [packages] = root.ensureWorkspaceFolderChildren();
		const [app] = packages.ensureWorkspaceFolderChildren();
		const file = new ExplorerItem(joinPath(repo, 'file.txt'), instantiation.get(IFileService), configuration, NullFilesConfigurationService, root, false);
		explorer.registerView(new class extends mock<IExplorerView>() {
			override getContext(multi: boolean) { return multi ? [root, packages, app, file] : [packages]; }
			override isItemCollapsed() { return false; }
		});
		const edits: (URI | undefined)[] = [];
		explorer.applyBulkEdit = async changes => { edits.push(...changes.map(edit => edit.oldResource)); };
		await instantiation.invokeFunction(moveFileToTrashHandler);
		await instantiation.invokeFunction(deleteFileHandler);
		await assert.rejects(instantiation.invokeFunction(pasteFileHandler), /unavailable/);
		assert.deepStrictEqual(edits, [file.resource, file.resource]);
	});
});

suite('Files - Paste', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const repo of [URI.file('/repo'), URI.parse('vscode-remote://ssh-remote+test/repo')]) {
		test(`duplicating a file skips existing names under a noncanonical ${repo.scheme} workspace registration`, async () => {
			const instantiation = workbenchInstantiationService(undefined, disposables);
			const workspace = testWorkspace(repo, repo.with({ path: '/repo/other/../app' }));
			instantiation.stub(IWorkspaceContextService, new TestContextService(workspace));
			instantiation.stub(IHostService, { onDidChangeFocus: Event.None });
			instantiation.stub(IBulkEditService, {});
			const explorer = disposables.add(instantiation.createInstance(ExplorerService));
			const files = instantiation.get(IFileService);
			const config = new TestConfigurationService();
			const folder = new ExplorerItem(joinPath(repo, 'app'), files, config, NullFilesConfigurationService, explorer.roots[0], true);
			explorer.roots[0].addChild(folder);
			folder.addChild(new ExplorerItem(joinPath(folder.resource, 'a copy.txt'), files, config, NullFilesConfigurationService, folder, false));
			const target = await findValidPasteFileTarget(explorer, files, instantiation.get(IDialogService), folder, {
				resource: joinPath(folder.resource, 'a.txt'), allowOverwrite: false
			}, 'simple');
			assert.strictEqual(target?.path, '/repo/app/a copy 2.txt');
		});
	}

	test('replacing an Explorer cut never moves a subsequent copy', async () => {
		const configuration = new TestConfigurationService({ explorer: { incrementalNaming: 'simple' } });
		const files = disposables.add(new TestFileService());
		files.hasCapability = () => true;
		const instantiation = workbenchInstantiationService({ configurationService: () => configuration, fileService: () => files }, disposables);
		const clipboard = new TestClipboardService();
		instantiation.stub(IClipboardService, clipboard);
		instantiation.stub(IHostService, { onDidChangeFocus: Event.None });
		instantiation.stub(IBulkEditService, {});
		const explorer = disposables.add(instantiation.createInstance(ExplorerService));
		instantiation.stub(IExplorerService, explorer);
		const root = explorer.roots[0];
		const item = (name: string, directory = false) => new ExplorerItem(joinPath(root.resource, name), instantiation.get(IFileService), configuration, NullFilesConfigurationService, root, directory);
		let selection = item('A');
		explorer.registerView(new class extends mock<IExplorerView>() {
			override async setTreeInput() { }
			override getContext() { return [selection]; }
			override isItemCollapsed() { return false; }
			override itemsCopied() {
				if (selection.name === 'b') {
					throw new Error('stale row');
				}
			}
		});
		const operations: string[] = [];
		explorer.applyBulkEdit = async edits => {
			for (const edit of edits) {
				operations.push(!edit.oldResource ? 'create' : edit.options.copy ? 'copy' : 'move');
			}
		};
		explorer.select = async () => { };
		await instantiation.invokeFunction(cutFileHandler);
		files.hasCapability = () => false;
		files.fireFileSystemProviderCapabilitiesChangeEvent({ scheme: root.resource.scheme, provider: disposables.add(new InMemoryFileSystemProvider()) });
		const cut = explorer.isCut(item('a').resource);
		selection = item('b');
		await assert.rejects(instantiation.invokeFunction(copyFileHandler), /stale row/);
		selection = item('destination', true);
		await instantiation.invokeFunction(pasteFileHandler);

		selection = item('A');
		await instantiation.invokeFunction(cutFileHandler);
		selection = item('destination', true);
		for (const name of ['c', 'A']) {
			await clipboard.writeResources([item(name).resource]);
			await instantiation.invokeFunction(pasteFileHandler);
		}
		const transfer = new DataTransfer();
		transfer.items.add(new File(['native'], 'native.txt'));
		await explorer.setToCopy([item('A')], true);
		await instantiation.invokeFunction(pasteFileHandler, transfer.files);
		await clipboard.writeResources([item('A').resource]);
		await instantiation.invokeFunction(pasteFileHandler);
		const cutting = explorer.setToCopy([item('A')], true);
		await Promise.all([cutting, instantiation.invokeFunction(pasteFileHandler)]);
		assert.deepStrictEqual({ cut, operations, pending: explorer.isCut(item('A').resource) }, {
			cut: true, operations: ['copy', 'copy', 'copy', 'create', 'copy', 'move'], pending: false
		});
	});

	test('cut reports an existing destination without claiming the source was deleted (#206471)', async () => {
		const configurationService = new TestConfigurationService({ explorer: { incrementalNaming: 'simple' } });
		const instantiationService = workbenchInstantiationService({ configurationService: () => configurationService }, disposables);
		const fileService = instantiationService.get(IFileService);
		const clipboardService = new TestClipboardService();
		instantiationService.stub(IClipboardService, clipboardService);
		const notification = instantiationService.spy(INotificationService, 'error');

		const root = new ExplorerItem(URI.file('/workspace'), fileService, configurationService, NullFilesConfigurationService, undefined, true);
		const source = new ExplorerItem(joinPath(root.resource, 'some-file'), fileService, configurationService, NullFilesConfigurationService, root, false);
		const destination = new ExplorerItem(joinPath(root.resource, 'some-folder'), fileService, configurationService, NullFilesConfigurationService, root, true);
		const error = new FileOperationError('The target already exists at the destination.', FileOperationResult.FILE_MOVE_CONFLICT);
		let context = [source];
		instantiationService.stub(IExplorerService, {
			getContext: () => context,
			getFileOperationTarget: () => context[0],
			getEditable: () => undefined,
			getClipboardResourcesForPaste: async () => ({ resources: await clipboardService.readResources(), move: true }),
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
