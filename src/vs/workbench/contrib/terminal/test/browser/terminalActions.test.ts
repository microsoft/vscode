/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual } from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { TerminalLocation } from '../../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { IConfigurationResolverService } from '../../../../services/configurationResolver/common/configurationResolver.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { ITerminalServicesCollection, WorkspaceFolderCwdPair, createNewTerminal, shrinkWorkspaceFolderCwdPairs } from '../../browser/terminalActions.js';

function makeFakeFolder(name: string, uri: URI): IWorkspaceFolder {
	return {
		name,
		uri,
		index: 0,
		toResource: () => uri,
	};
}

function makePair(folder: IWorkspaceFolder, cwd?: URI | IWorkspaceFolder, isAbsolute?: boolean): WorkspaceFolderCwdPair {
	return {
		folder,
		cwd: !cwd ? folder.uri : (cwd instanceof URI ? cwd : cwd.uri),
		isAbsolute: !!isAbsolute,
		isOverridden: !!cwd && cwd.toString() !== folder.uri.toString(),
	};
}

suite('terminalActions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const root: URI = URI.file('/some-root');
	const a = makeFakeFolder('a', URI.joinPath(root, 'a'));
	const b = makeFakeFolder('b', URI.joinPath(root, 'b'));
	const c = makeFakeFolder('c', URI.joinPath(root, 'c'));
	const d = makeFakeFolder('d', URI.joinPath(root, 'd'));

	suite('shrinkWorkspaceFolderCwdPairs', () => {
		test('should return empty when given array is empty', () => {
			deepStrictEqual(shrinkWorkspaceFolderCwdPairs([]), []);
		});

		test('should return the only single pair when given argument is a single element array', () => {
			const pairs = [makePair(a)];
			deepStrictEqual(shrinkWorkspaceFolderCwdPairs(pairs), pairs);
		});

		test('should return all pairs when no repeated cwds', () => {
			const pairs = [makePair(a), makePair(b), makePair(c)];
			deepStrictEqual(shrinkWorkspaceFolderCwdPairs(pairs), pairs);
		});

		suite('should select the pair that has the same URI when repeated cwds exist', () => {
			test('all repeated', () => {
				const pairA = makePair(a);
				const pairB = makePair(b, a); // CWD points to A
				const pairC = makePair(c, a); // CWD points to A
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC]), [pairA]);
			});

			test('two repeated + one different', () => {
				const pairA = makePair(a);
				const pairB = makePair(b, a); // CWD points to A
				const pairC = makePair(c);
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC]), [pairA, pairC]);
			});

			test('two repeated + two repeated', () => {
				const pairA = makePair(a);
				const pairB = makePair(b, a); // CWD points to A
				const pairC = makePair(c);
				const pairD = makePair(d, c);
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC, pairD]), [pairA, pairC]);
			});

			test('two repeated + two repeated (reverse order)', () => {
				const pairB = makePair(b, a); // CWD points to A
				const pairA = makePair(a);
				const pairD = makePair(d, c);
				const pairC = makePair(c);
				deepStrictEqual(shrinkWorkspaceFolderCwdPairs([pairA, pairB, pairC, pairD]), [pairA, pairC]);
			});
		});
	});

	suite('createNewTerminal', () => {
		test('should not fail with expired ServicesAccessor in multi-folder workspaces', async () => {
			let pickCalled = false;
			const createdOptions: unknown[] = [];

			const services = new ServiceCollection();
			const instantiationService = new InstantiationService(services, true);
			services.set(IInstantiationService, instantiationService);
			services.set(IWorkspaceContextService, {
				getWorkspace: () => ({ folders: [a, b] }),
			} as unknown as IWorkspaceContextService);
			services.set(ICommandService, {} as ICommandService);
			services.set(IEditorGroupsService, {} as IEditorGroupsService);
			services.set(IConfigurationService, new TestConfigurationService());
			services.set(IConfigurationResolverService, {} as IConfigurationResolverService);
			services.set(ILabelService, {
				getUriLabel: (uri: URI) => uri.fsPath,
			} as unknown as ILabelService);
			services.set(IModelService, {} as IModelService);
			services.set(ILanguageService, {} as ILanguageService);
			services.set(IQuickInputService, {
				pick: async (picks: Array<{ pair: WorkspaceFolderCwdPair }>) => {
					pickCalled = true;
					return picks[1];
				},
			} as unknown as IQuickInputService);

			const terminalServices = {
				service: {
					isProcessSupportRegistered: true,
					resolveLocation: async () => TerminalLocation.Panel,
					getPanelDefaultCwd: () => undefined,
					createTerminal: async (opts: unknown) => {
						createdOptions.push(opts);
						return { focus: async () => { } };
					},
					setActiveInstance: () => { },
					focusInstance: () => { },
				},
				configService: {
					defaultLocation: TerminalLocation.Panel,
				},
				groupService: {
					showPanel: async () => { },
				},
			} as unknown as ITerminalServicesCollection;

			await instantiationService.invokeFunction(accessor => createNewTerminal(terminalServices, accessor));

			deepStrictEqual(pickCalled, true);
			deepStrictEqual(createdOptions, [{ cwd: b.uri }]);
		});
	});
});
