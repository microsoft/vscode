/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, rejects } from 'assert';
import { Schemas } from '../../../../../../base/common/network.js';
import { isWindows, OperatingSystem } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IResourceEditorInputIdentifier, ITextEditorSelection, ITextResourceEditorInput } from '../../../../../../platform/editor/common/editor.js';
import { EditorInput } from '../../../../../common/editor/editorInput.js';
import { IEditorIdentifier } from '../../../../../common/editor.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { CommandDetectionCapability } from '../../../../../../platform/terminal/common/capabilities/commandDetectionCapability.js';
import { TerminalBuiltinLinkType } from '../../browser/links.js';
import { TerminalLocalFileLinkOpener, TerminalLocalFolderInWorkspaceLinkOpener, TerminalLocalFolderOutsideWorkspaceLinkOpener, TerminalSearchLinkOpener, TerminalUrlLinkOpener } from '../../browser/terminalLinkOpeners.js';
import { TerminalCapability } from '../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { TerminalCapabilityStore } from '../../../../../../platform/terminal/common/capabilities/terminalCapabilityStore.js';
import { IEditorService, PreferredGroup } from '../../../../../services/editor/common/editorService.js';
import { IEditorGroup, IEditorGroupsService, IEditorPart } from '../../../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { TestContextService } from '../../../../../test/common/workbenchTestServices.js';
import type { Terminal } from '@xterm/xterm';
import { IFileQuery, ISearchComplete, ISearchService } from '../../../../../services/search/common/search.js';
import { SearchService } from '../../../../../services/search/common/searchService.js';
import { IShellLaunchConfig, ITerminalLogService } from '../../../../../../platform/terminal/common/terminal.js';
import { importAMDNodeModule } from '../../../../../../amdX.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { TerminalCommand } from '../../../../../../platform/terminal/common/capabilities/commandDetection/terminalCommand.js';
import type { IMarker } from '@xterm/headless';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { TestXtermLogger } from '../../../../../../platform/terminal/test/common/terminalTestHelpers.js';
import { TestFileService } from './linkTestUtils.js';

interface ITerminalLinkActivationResult {
	source: 'editor' | 'search';
	link: string;
	selection?: ITextEditorSelection;
}

class TestCommandDetectionCapability extends CommandDetectionCapability {
	setCommands(commands: TerminalCommand[]) {
		this._commands = commands;
	}
}

class TestSearchService extends SearchService {
	private _searchResult: ISearchComplete | undefined;
	override async fileSearch(query: IFileQuery): Promise<ISearchComplete> {
		return this._searchResult!;
	}
	setSearchResult(result: ISearchComplete) {
		this._searchResult = result;
	}
}

class TestTerminalSearchLinkOpener extends TerminalSearchLinkOpener {
	setFileQueryBuilder(value: any) {
		this._fileQueryBuilder = value;
	}
}

suite('Workbench - TerminalLinkOpeners', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let fileService: TestFileService;
	let searchService: TestSearchService;
	let activationResult: ITerminalLinkActivationResult | undefined;
	let openedInGroup: PreferredGroup | undefined;
	let xterm: Terminal;

	/** The parts of the windows, the first of each window its main part, and the active group. */
	const editorParts: { parts: IEditorPart[]; activeGroup: IEditorGroup | undefined; openedIn: number[] } = { parts: [], activeGroup: undefined, openedIn: [] };
	function createPart(windowId: number, groupId: number): IEditorPart {
		const group = { id: groupId } as IEditorGroup;
		return { windowId, activeGroup: group, groups: [group] } as Partial<IEditorPart> as IEditorPart;
	}

	setup(async () => {
		instantiationService = store.add(new TestInstantiationService());
		fileService = store.add(new TestFileService(new NullLogService()));
		searchService = store.add(new TestSearchService(null!, null!, null!, null!, null!, null!, null!));
		instantiationService.set(IFileService, fileService);
		instantiationService.set(ILogService, new NullLogService());
		instantiationService.set(ISearchService, searchService);
		instantiationService.set(IWorkspaceContextService, new TestContextService());
		instantiationService.stub(ITerminalLogService, new NullLogService());
		instantiationService.stub(IWorkbenchEnvironmentService, {
			remoteAuthority: undefined
		} as Partial<IWorkbenchEnvironmentService>);
		// Allow intercepting link activations
		activationResult = undefined;
		instantiationService.stub(IQuickInputService, {
			quickAccess: {
				show(link: string) {
					activationResult = { link, source: 'search' };
				}
			}
		} as Partial<IQuickInputService>);
		editorParts.parts = [];
		editorParts.activeGroup = undefined;
		editorParts.openedIn = [];
		openedInGroup = undefined;
		instantiationService.stub(IEditorGroupsService, {
			get parts() { return editorParts.parts; },
			get activeGroup() { return editorParts.activeGroup ?? editorParts.parts[0]?.activeGroup; },
			getPart(group: IEditorGroup) { return editorParts.parts.find(part => part.groups.includes(group))!; },
			getGroup(id: number) {
				const part = editorParts.parts.find(candidate => candidate.groups.some(group => group.id === id));
				return part && { id, windowId: part.windowId } as IEditorGroup;
			},
			activeModalEditorPart: undefined,
		} as Partial<IEditorGroupsService>);
		instantiationService.stub(IEditorService, {
			findEditors(resource: URI | IResourceEditorInputIdentifier): readonly IEditorIdentifier[] {
				const uri = URI.isUri(resource) ? resource : resource.resource;
				return editorParts.openedIn.map(groupId => ({ groupId, editor: { resource: uri } as Partial<EditorInput> as EditorInput }));
			},
			async openEditor(editor: ITextResourceEditorInput, group?: PreferredGroup): Promise<any> {
				openedInGroup = group;
				activationResult = {
					source: 'editor',
					link: editor.resource?.toString()
				};
				// Only assert on selection if it's not the default value
				if (editor.options?.selection && (editor.options.selection.startColumn !== 1 || editor.options.selection.startLineNumber !== 1)) {
					activationResult.selection = editor.options.selection;
				}
			}
		} as Partial<IEditorService>);
		const TerminalCtor = (await importAMDNodeModule<typeof import('@xterm/xterm')>('@xterm/xterm', 'lib/xterm.js')).Terminal;
		xterm = store.add(new TerminalCtor({ allowProposedApi: true, logger: TestXtermLogger }));
	});

	suite('TerminalLocalFileLinkOpener', () => {
		test('opens a file in the main part of the window it is opened from, such as from a terminal in another part of the window, else in the active group', async () => {
			const mainWindowPart = createPart(1, 1);
			const windowMainPart = createPart(2, 2);
			const terminalsPart = createPart(2, 3);
			editorParts.parts = [mainWindowPart, windowMainPart, terminalsPart];
			const opener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
			const groups: (number | undefined)[] = [];
			for (const active of [mainWindowPart, windowMainPart, terminalsPart]) {
				editorParts.activeGroup = active.activeGroup;
				await opener.open({ text: 'foo', uri: URI.file('/foo'), type: TerminalBuiltinLinkType.LocalFile, bufferRange: { start: { x: 1, y: 1 }, end: { x: 3, y: 1 } } });
				groups.push((openedInGroup as IEditorGroup | undefined)?.id);
			}
			// Open already in another group of the window, it shows there, as without a group it would; open in another window, not.
			editorParts.openedIn = [1, 4];
			editorParts.parts = [mainWindowPart, windowMainPart, terminalsPart, createPart(2, 4)];
			editorParts.activeGroup = terminalsPart.activeGroup;
			await opener.open({ text: 'foo', uri: URI.file('/foo'), type: TerminalBuiltinLinkType.LocalFile, bufferRange: { start: { x: 1, y: 1 }, end: { x: 3, y: 1 } } });
			const revealed = openedInGroup;
			editorParts.openedIn = [1];
			await opener.open({ text: 'foo', uri: URI.file('/foo'), type: TerminalBuiltinLinkType.LocalFile, bufferRange: { start: { x: 1, y: 1 }, end: { x: 3, y: 1 } } });
			deepStrictEqual({ groups, revealed, notInOtherWindow: (openedInGroup as IEditorGroup | undefined)?.id }, { groups: [undefined, undefined, 2], revealed: 4, notInOtherWindow: 2 });
		});
	});

	suite('TerminalUrlLinkOpener', () => {
		const text = 'file:///home/test/remote%20file.txt';
		const link = { text, uri: URI.parse(text), type: TerminalBuiltinLinkType.Url, bufferRange: { start: { x: 1, y: 1 }, end: { x: 5, y: 1 } } };
		const remoteUri = URI.from({ scheme: Schemas.vscodeRemote, authority: 'wsl+Ubuntu', path: '/home/test/remote file.txt' });
		function createOpener(shellLaunchConfig: IShellLaunchConfig | undefined, remoteAuthority = remoteUri.authority): TerminalUrlLinkOpener {
			return instantiationService.createInstance(TerminalUrlLinkOpener, remoteAuthority, shellLaunchConfig,
				instantiationService.createInstance(TerminalLocalFileLinkOpener),
				instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener),
				instantiationService.createInstance(TerminalLocalFolderOutsideWorkspaceLinkOpener));
		}

		test('opens an OSC 8 file link in the terminal file system', async () => {
			fileService.setFiles([remoteUri]);
			await createOpener({}).open(link);
			deepStrictEqual(activationResult, { source: 'editor', link: remoteUri.toString() });
		});

		test('does not open a client file when the remote target is missing', async () => {
			fileService.setFiles([link.uri]);
			await rejects(createOpener({}).open(link), /ENOENT/);
		});

		for (const [fragment, endLineNumber, endColumn] of [
			['L42,3-L43,8', 43, 8],
			['42:3', undefined, undefined],
			['42.3', undefined, undefined],
			['42%3A3-43.8', 43, 8],
		] as const) {
			test(`opens the remote file at #${fragment} without including the fragment in the resource`, async () => {
				fileService.setFiles([remoteUri]);
				const text = `${link.text}#${fragment}`;
				await createOpener({}).open({ ...link, text, uri: URI.parse(text) });
				deepStrictEqual(activationResult, {
					source: 'editor',
					link: remoteUri.toString(),
					selection: { startLineNumber: 42, startColumn: 3, endLineNumber, endColumn }
				});
			});
		}

		const customPtyImplementation = () => { throw new Error('not started in this test'); };
		const taskAttachment = upcastPartial<NonNullable<IShellLaunchConfig['attachPersistentProcess']>>({ reconnectionProperties: { ownerId: 'Task', data: {} } });
		for (const [kind, config] of [
			['custom pty', { customPtyImplementation }],
			['shell task', { type: 'Task' }],
			['custom task', { type: 'Task', customPtyImplementation }],
			['restored task', { attachPersistentProcess: taskAttachment }],
			['feature terminal', { isFeatureTerminal: true }],
			['detached terminal', undefined],
		] as const) {
			test(`keeps file links local for a ${kind} in a remote window`, async () => {
				fileService.setFiles([link.uri, remoteUri]);
				await createOpener(config).open(link);
				deepStrictEqual(activationResult, { source: 'editor', link: link.uri.toString() });
			});
		}

		if (isWindows) {
			test('opens a Windows drive URI on the client for WSL interop but on the host for SSH', async () => {
				const uri = URI.parse('file:///C:/repo/README.md');
				const sshUri = uri.with({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+win' });
				fileService.setFiles([uri, sshUri]);
				const driveLink = { ...link, text: uri.toString(), uri };
				await createOpener({}).open(driveLink);
				const wslResult = activationResult?.link;
				await createOpener({}, sshUri.authority).open(driveLink);
				deepStrictEqual([wslResult, activationResult?.link], [uri.toString(), sshUri.toString()]);
			});
		}
	});

	suite('TerminalSearchLinkOpener', () => {
		let opener: TestTerminalSearchLinkOpener;
		let capabilities: TerminalCapabilityStore;
		let commandDetection: TestCommandDetectionCapability;
		let localFileOpener: TerminalLocalFileLinkOpener;

		setup(() => {
			capabilities = store.add(new TerminalCapabilityStore());
			commandDetection = store.add(instantiationService.createInstance(TestCommandDetectionCapability, xterm));
			capabilities.add(TerminalCapability.CommandDetection, commandDetection);
		});

		test('should open single exact match against cwd when searching if it exists when command detection cwd is available', async () => {
			localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
			const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
			opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/initial/cwd', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
			// Set a fake detected command starting as line 0 to establish the cwd
			commandDetection.setCommands([new TerminalCommand(xterm, {
				command: '',
				commandLineConfidence: 'low',
				exitCode: 0,
				commandStartLineContent: '',
				markProperties: {},
				isTrusted: true,
				cwd: '/initial/cwd',
				timestamp: 0,
				duration: 0,
				executedX: undefined,
				startX: undefined,
				// eslint-disable-next-line local/code-no-any-casts
				marker: {
					line: 0
				} as Partial<IMarker> as any,
				id: generateUuid()
			})]);
			fileService.setFiles([
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }),
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo2/bar.txt' })
			]);
			await opener.open({
				text: 'foo/bar.txt',
				bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
				type: TerminalBuiltinLinkType.Search
			});
			deepStrictEqual(activationResult, {
				link: 'file:///initial/cwd/foo/bar.txt',
				source: 'editor'
			});
		});

		test('should open single exact match against cwd for paths containing a separator when searching if it exists, even when command detection isn\'t available', async () => {
			localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
			const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
			opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/initial/cwd', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
			fileService.setFiles([
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }),
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo2/bar.txt' })
			]);
			await opener.open({
				text: 'foo/bar.txt',
				bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
				type: TerminalBuiltinLinkType.Search
			});
			deepStrictEqual(activationResult, {
				link: 'file:///initial/cwd/foo/bar.txt',
				source: 'editor'
			});
		});

		test('should open single exact match against any folder for paths not containing a separator when there is a single search result, even when command detection isn\'t available', async () => {
			localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
			const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
			opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/initial/cwd', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
			capabilities.remove(TerminalCapability.CommandDetection);
			opener.setFileQueryBuilder({ file: () => null! });
			fileService.setFiles([
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }),
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo2/baz.txt' })
			]);
			searchService.setSearchResult({
				messages: [],
				results: [
					{ resource: URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }) }
				]
			});
			await opener.open({
				text: 'bar.txt',
				bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
				type: TerminalBuiltinLinkType.Search
			});
			deepStrictEqual(activationResult, {
				link: 'file:///initial/cwd/foo/bar.txt',
				source: 'editor'
			});
		});

		test('should open single exact match against any folder for paths not containing a separator when there are multiple search results, even when command detection isn\'t available', async () => {
			localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
			const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
			opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/initial/cwd', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
			capabilities.remove(TerminalCapability.CommandDetection);
			opener.setFileQueryBuilder({ file: () => null! });
			fileService.setFiles([
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }),
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.test.txt' }),
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo2/bar.test.txt' })
			]);
			searchService.setSearchResult({
				messages: [],
				results: [
					{ resource: URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }) },
					{ resource: URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.test.txt' }) },
					{ resource: URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo2/bar.test.txt' }) }
				]
			});
			await opener.open({
				text: 'bar.txt',
				bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
				type: TerminalBuiltinLinkType.Search
			});
			deepStrictEqual(activationResult, {
				link: 'file:///initial/cwd/foo/bar.txt',
				source: 'editor'
			});
		});

		test('should not open single exact match for paths not containing a when command detection isn\'t available', async () => {
			localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
			const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
			opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/initial/cwd', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
			fileService.setFiles([
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo/bar.txt' }),
				URI.from({ scheme: Schemas.file, path: '/initial/cwd/foo2/bar.txt' })
			]);
			await opener.open({
				text: 'bar.txt',
				bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
				type: TerminalBuiltinLinkType.Search
			});
			deepStrictEqual(activationResult, {
				link: 'bar.txt',
				source: 'search'
			});
		});

		suite('macOS/Linux', () => {
			setup(() => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
			});

			test('should apply the cwd to the link only when the file exists and cwdDetection is enabled', async () => {
				const cwd = '/Users/home/folder';
				const absoluteFile = '/Users/home/folder/file.txt';
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: absoluteFile }),
					URI.from({ scheme: Schemas.file, path: '/Users/home/folder/other/file.txt' })
				]);

				// Set a fake detected command starting as line 0 to establish the cwd
				commandDetection.setCommands([new TerminalCommand(xterm, {
					command: '',
					commandLineConfidence: 'low',
					isTrusted: true,
					cwd,
					timestamp: 0,
					duration: 0,
					executedX: undefined,
					startX: undefined,
					// eslint-disable-next-line local/code-no-any-casts
					marker: {
						line: 0
					} as Partial<IMarker> as any,
					exitCode: 0,
					commandStartLineContent: '',
					markProperties: {},
					id: generateUuid()
				})]);
				await opener.open({
					text: 'file.txt',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///Users/home/folder/file.txt',
					source: 'editor'
				});

				// Clear detected commands and ensure the same request results in a search since there are 2 matches
				commandDetection.setCommands([]);
				opener.setFileQueryBuilder({ file: () => null! });
				searchService.setSearchResult({
					messages: [],
					results: [
						{ resource: URI.from({ scheme: Schemas.file, path: 'file:///Users/home/folder/file.txt' }) },
						{ resource: URI.from({ scheme: Schemas.file, path: 'file:///Users/home/folder/other/file.txt' }) }
					]
				});
				await opener.open({
					text: 'file.txt',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file.txt',
					source: 'search'
				});
			});

			test('should extract column and/or line numbers from links in a workspace containing spaces', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/space folder', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: '/space folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt:10:5',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///space%20folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///space%20folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should extract column and/or line numbers from links and remove trailing periods', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: '/folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
				});
				await opener.open({
					text: './foo/bar.txt:10:5.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should extract column and/or line numbers from links and remove grepped lines', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: '/folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt:10:5:import { ILoveVSCode } from \'./foo/bar.ts\';',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10:import { ILoveVSCode } from \'./foo/bar.ts\';',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			// Test for https://github.com/microsoft/vscode/pull/200919#discussion_r1428124196
			test('should extract column and/or line numbers from links and remove grepped lines incl singular spaces', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: '/folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt:10:5: ',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10: ',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should extract line numbers from links and remove ruby stack traces', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: '/folder/foo/bar.rb' })
				]);
				await opener.open({
					text: './foo/bar.rb:30:in `<main>`',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/foo/bar.rb',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 30,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should not misinterpret ISO 8601 timestamps as line:column numbers', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Linux);
				// Intentionally not set the file so it does not get picked up as localFile.
				fileService.setFiles([]);
				await opener.open({
					text: 'test-2025-04-28T11:03:09+02:00.log',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 34, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'test-2025-04-28T11:03:09+02:00.log',
					source: 'search'
				});
				await opener.open({
					text: './test-2025-04-28T11:03:09+02:00.log',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 36, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'test-2025-04-28T11:03:09+02:00.log',
					source: 'search'
				});

				// Test when file exists, and there are preceding arguments
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: '/folder/test-2025-04-28T14:30:00+02:00.log' })
				]);
				await opener.open({
					text: './test-2025-04-28T14:30:00+02:00.log',
					bufferRange: { start: { x: 10, y: 1 }, end: { x: 45, y: 1 } },
					type: TerminalBuiltinLinkType.LocalFile
				});
				deepStrictEqual(activationResult, {
					link: 'file:///folder/test-2025-04-28T14%3A30%3A00%2B02%3A00.log',
					source: 'editor'
				});
			});


		});

		suite('Windows', () => {
			setup(() => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, '', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
			});

			test('should apply the cwd to the link only when the file exists and cwdDetection is enabled', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:\\Users', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);

				const cwd = 'c:\\Users\\home\\folder';
				const absoluteFile = 'c:\\Users\\home\\folder\\file.txt';

				fileService.setFiles([
					URI.file('/c:/Users/home/folder/file.txt')
				]);

				// Set a fake detected command starting as line 0 to establish the cwd
				commandDetection.setCommands([new TerminalCommand(xterm, {
					exitCode: 0,
					commandStartLineContent: '',
					markProperties: {},
					command: '',
					commandLineConfidence: 'low',
					isTrusted: true,
					cwd,
					executedX: undefined,
					startX: undefined,
					timestamp: 0,
					duration: 0,
					// eslint-disable-next-line local/code-no-any-casts
					marker: {
						line: 0
					} as Partial<IMarker> as any,
					id: generateUuid()
				})]);
				await opener.open({
					text: 'file.txt',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/Users/home/folder/file.txt',
					source: 'editor'
				});

				// Clear detected commands and ensure the same request results in a search
				commandDetection.setCommands([]);
				opener.setFileQueryBuilder({ file: () => null! });
				searchService.setSearchResult({
					messages: [],
					results: [
						{ resource: URI.file(absoluteFile) },
						{ resource: URI.file('/c:/Users/home/folder/other/file.txt') }
					]
				});
				await opener.open({
					text: 'file.txt',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file.txt',
					source: 'search'
				});
			});

			test('should extract column and/or line numbers from links in a workspace containing spaces', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:/space folder', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: 'c:/space folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt:10:5',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/space%20folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/space%20folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:10:5',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/space%20folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:10',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/space%20folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should extract column and/or line numbers from links and remove trailing periods', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: 'c:/folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
				});
				await opener.open({
					text: './foo/bar.txt:10:5.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
				});
				await opener.open({
					text: '.\\foo\\bar.txt:2:5.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 2,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:2.',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 2,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should extract column and/or line numbers from links and remove grepped lines', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: 'c:/folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt:10:5:import { ILoveVSCode } from \'./foo/bar.ts\';',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10:import { ILoveVSCode } from \'./foo/bar.ts\';',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:10:5:import { ILoveVSCode } from \'./foo/bar.ts\';',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:10:import { ILoveVSCode } from \'./foo/bar.ts\';',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			// Test for https://github.com/microsoft/vscode/pull/200919#discussion_r1428124196
			test('should extract column and/or line numbers from links and remove grepped lines incl singular spaces', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: 'c:/folder/foo/bar.txt' })
				]);
				await opener.open({
					text: './foo/bar.txt:10:5: ',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: './foo/bar.txt:10: ',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:10:5: ',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 5,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.txt:10: ',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.txt',
					source: 'editor',
					selection: {
						startColumn: 1,
						startLineNumber: 10,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should extract line numbers from links and remove ruby stack traces', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: 'c:/folder/foo/bar.rb' })
				]);
				await opener.open({
					text: './foo/bar.rb:30:in `<main>`',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.rb',
					source: 'editor',
					selection: {
						startColumn: 1, // Since Ruby doesn't appear to put columns in stack traces, this should be 1
						startLineNumber: 30,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
				await opener.open({
					text: '.\\foo\\bar.rb:30:in `<main>`',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 8, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/foo/bar.rb',
					source: 'editor',
					selection: {
						startColumn: 1, // Since Ruby doesn't appear to put columns in stack traces, this should be 1
						startLineNumber: 30,
						endColumn: undefined,
						endLineNumber: undefined
					},
				});
			});

			test('should not misinterpret ISO 8601 timestamps as line:column numbers', async () => {
				localFileOpener = instantiationService.createInstance(TerminalLocalFileLinkOpener);
				const localFolderOpener = instantiationService.createInstance(TerminalLocalFolderInWorkspaceLinkOpener);
				opener = instantiationService.createInstance(TestTerminalSearchLinkOpener, capabilities, 'c:/folder', localFileOpener, localFolderOpener, () => OperatingSystem.Windows);
				// Intentionally not set the file so it does not get picked up as localFile.
				fileService.setFiles([]);
				await opener.open({
					text: 'test-2025-04-28T11:03:09+02:00.log',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 34, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'test-2025-04-28T11:03:09+02:00.log',
					source: 'search'
				});
				await opener.open({
					text: '.\\test-2025-04-28T11:03:09+02:00.log',
					bufferRange: { start: { x: 1, y: 1 }, end: { x: 36, y: 1 } },
					type: TerminalBuiltinLinkType.Search
				});
				deepStrictEqual(activationResult, {
					link: 'test-2025-04-28T11:03:09+02:00.log',
					source: 'search'
				});

				// Test when file exists, and there are preceding arguments
				fileService.setFiles([
					URI.from({ scheme: Schemas.file, path: 'c:/folder/test-2025-04-28T14:30:00+02:00.log' })
				]);
				await opener.open({
					text: '.\\test-2025-04-28T14:30:00+02:00.log',
					bufferRange: { start: { x: 10, y: 1 }, end: { x: 45, y: 1 } },
					type: TerminalBuiltinLinkType.LocalFile
				});
				deepStrictEqual(activationResult, {
					link: 'file:///c%3A/folder/test-2025-04-28T14%3A30%3A00%2B02%3A00.log',
					source: 'editor'
				});
			});
		});
	});
});
