/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { observableValue } from '../../../../../../base/common/observable.js';
import { ExtUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { IFileDialogService, IOpenDialogOptions } from '../../../../../../platform/dialogs/common/dialogs.js';
import { FileOperationError, FileOperationResult, IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../../platform/files/common/files.js';
import { ILocalGitRemote, ILocalGitService, NullLocalGitService } from '../../../../../../platform/git/common/localGitService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../../platform/quickinput/common/quickInput.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspace, IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { AgentContextValuePick, ClipboardImageContextValuePick, FileContextValuePick, GitHubContextValuePick, shouldShowOpenEditorsContext } from '../../../browser/actions/chatContext.js';
import { DesktopScreenshotContextValuePick } from '../../../browser/actions/chatScreenshotContextPicker.js';
import { IChatAttachmentResolveService } from '../../../browser/attachments/chatAttachmentResolveService.js';
import { ChatContextPickService } from '../../../browser/attachments/chatContextPickService.js';
import { IChatWidget } from '../../../browser/chat.js';
import { ChatInputPart } from '../../../browser/widget/input/chatInputPart.js';
import { AUTO_RAW_MODEL_ID, ILanguageModelChatMetadata, ILanguageModelChatMetadataAndIdentifier } from '../../../common/languageModels.js';
import { IChatRequestVariableEntry } from '../../../common/attachments/chatVariableEntries.js';
import { ISCMProvider, ISCMRepository, ISCMService } from '../../../../scm/common/scm.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { IHostService } from '../../../../../services/host/browser/host.js';
import { createTestScreenshotToolService } from '../../../../screenshotTool/test/browser/screenshotToolTestUtils.js';

function widget(overrides: Partial<Pick<IChatWidget, 'viewModel' | 'lockedAgentId'>>): Pick<IChatWidget, 'viewModel' | 'lockedAgentId'> {
	return {
		viewModel: undefined,
		lockedAgentId: undefined,
		...overrides,
	} as Pick<IChatWidget, 'viewModel' | 'lockedAgentId'>;
}

function widgetWithSession(sessionResource: URI): Pick<IChatWidget, 'viewModel' | 'lockedAgentId'> {
	return widget({
		viewModel: { sessionResource } as IChatWidget['viewModel'],
	});
}

function scmRepository(rootUri: URI, providerId = 'git'): ISCMRepository {
	return upcastPartial<ISCMRepository>({
		provider: upcastPartial<ISCMProvider>({
			providerId,
			rootUri,
		}),
	});
}

function scmService(repositories: readonly ISCMRepository[] = []): ISCMService {
	return new class extends mock<ISCMService>() {
		override readonly repositories = repositories;
	}();
}

function localGitService(
	remotesByRoot: ReadonlyMap<string, readonly ILocalGitRemote[]> = new Map(),
	upstreamByRoot: ReadonlyMap<string, string> = new Map(),
): ILocalGitService {
	return new class extends mock<ILocalGitService>() {
		override async getRepositoryRoot(_operationId: string, dirPath: string): Promise<string | undefined> {
			for (const root of remotesByRoot.keys()) {
				if (dirPath === root || dirPath.startsWith(`${root}/`) || dirPath.startsWith(`${root}\\`)) {
					return root;
				}
			}
			return undefined;
		}

		override async getFetchRemotes(_operationId: string, repoPath: string): Promise<readonly ILocalGitRemote[]> {
			return remotesByRoot.get(repoPath) ?? [];
		}

		override async getUpstreamRemote(_operationId: string, repoPath: string): Promise<string | undefined> {
			return upstreamByRoot.get(repoPath);
		}

		override async cancel(): Promise<void> { }
	}();
}

function uriIdentityService(ignorePathCasing = false): IUriIdentityService {
	return upcastPartial<IUriIdentityService>({
		extUri: new ExtUri(() => ignorePathCasing),
	});
}

function testFileService(entries: Record<string, string | boolean> = {}): IFileService {
	return upcastPartial<IFileService>({
		hasProvider: () => true,
		stat: async (resource: URI) => {
			const entry = entries[resource.path];
			if (entry === undefined) {
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			return upcastPartial<IFileStatWithMetadata>({ isDirectory: entry === true });
		},
		readFile: async (resource: URI) => {
			const entry = entries[resource.path];
			if (typeof entry !== 'string') {
				throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
			}
			return upcastPartial<IFileContent>({ value: VSBuffer.fromString(entry) });
		},
	});
}

class TestCommandService extends mock<ICommandService>() {
	result: object | undefined;
	command: { id: string; repository: string | URI | undefined } | undefined;

	override async executeCommand<T>(id: string, repository?: string | URI): Promise<T> {
		this.command = { id, repository };
		return this.result as T;
	}
}

class TestGitHubContextValuePick extends GitHubContextValuePick {
	repositoryPicks: readonly { readonly label: string; readonly description?: string; readonly repoId?: string; readonly folderUri?: URI }[] | undefined;
	selectedRepository: string | undefined;

	protected override async pickRepository(repositories: readonly { readonly label: string; readonly description?: string; readonly repoId?: string; readonly folderUri?: URI }[]): Promise<{ readonly label: string; readonly description?: string; readonly repoId?: string; readonly folderUri?: URI } | undefined> {
		this.repositoryPicks = repositories;
		return repositories.find(repository => (repository.repoId ?? repository.folderUri?.toString()) === this.selectedRepository);
	}
}

function workspaceContextService(folders: readonly { readonly uri: URI; readonly name?: string }[] = []): IWorkspaceContextService {
	return new class extends mock<IWorkspaceContextService>() {
		override getWorkspace(): IWorkspace {
			return upcastPartial<IWorkspace>({
				folders: folders.map(folder => upcastPartial<IWorkspaceFolder>({
					uri: folder.uri,
					name: folder.name ?? folder.uri.path.split('/').pop() ?? folder.uri.path,
				})),
			});
		}

		override getWorkspaceFolder(resource: URI): IWorkspaceFolder | null {
			return this.getWorkspace().folders.find(folder => resource.toString().startsWith(folder.uri.toString())) ?? null;
		}
	}();
}

suite('ChatContext', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	suite('Clipboard image contribution', () => {
		const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

		function createWidget(supportsImages = true, vision = true): IChatWidget {
			return upcastPartial<IChatWidget>({
				attachmentCapabilities: { supportsImageAttachments: supportsImages },
				input: upcastPartial<ChatInputPart>({
					selectedLanguageModel: observableValue('test', upcastPartial<ILanguageModelChatMetadataAndIdentifier>({
						metadata: upcastPartial<ILanguageModelChatMetadata>({ capabilities: { vision } }),
					})),
				}),
			});
		}

		function createPick(readOnEnable: boolean, readImage: () => Promise<Uint8Array>) {
			const warnings: string[] = [];
			const clipboard = new class extends mock<IClipboardService>() {
				override readImage = readImage;
			}();
			const notifications = new class extends mock<INotificationService>() {
				override warn(message: string): void { warnings.push(message); }
			}();
			return { pick: new ClipboardImageContextValuePick(readOnEnable, clipboard, notifications), warnings };
		}

		for (const readOnEnable of [true, false]) {
			test(`reads only at the entry's selected time (${readOnEnable})`, async () => {
				let reads = 0;
				const { pick, warnings } = createPick(readOnEnable, async () => { reads++; return image; });
				const enabled = await pick.isEnabled(createWidget());
				const readsBeforeSelection = reads;
				const attachment = await pick.asAttachment();
				assert.deepStrictEqual({ enabled, readsBeforeSelection, reads, kind: attachment?.kind, value: attachment?.value, warnings }, {
					enabled: true, readsBeforeSelection: readOnEnable ? 1 : 0, reads: readOnEnable ? 2 : 1,
					kind: 'image', value: image, warnings: [],
				});
			});

			test(`capability checks never request clipboard access (${readOnEnable})`, async () => {
				const { pick } = createPick(readOnEnable, async () => assert.fail('Clipboard must not be read'));
				assert.deepStrictEqual([
					await pick.isEnabled(createWidget(false)),
					await pick.isEnabled(createWidget(true, false)),
				], [false, false]);
			});

			test(`empty clipboard is reported after selection (${readOnEnable})`, async () => {
				const { pick, warnings } = createPick(readOnEnable, async () => new Uint8Array());
				assert.deepStrictEqual({ attachment: await pick.asAttachment(), warnings }, {
					attachment: undefined, warnings: ['The clipboard does not contain an image.'],
				});
			});
		}

		test('clipboard read errors propagate to the context picker', async () => {
			const { pick } = createPick(false, async () => { throw new Error('Clipboard access denied'); });
			await assert.rejects(pick.asAttachment(), /Clipboard access denied/);
		});
	});

	suite('Screenshot', () => {
		const windowScreenshot = VSBuffer.wrap(new Uint8Array([255, 216, 255]));
		const capturedImage = { dataUrl: 'data:image/png;base64,iVBORw0K', width: 2, height: 1 };

		function createScreenshotPick(supported = true) {
			const { service, telemetry } = createTestScreenshotToolService(disposables, supported);
			const host = new class extends mock<IHostService>() {
				override async getScreenshot() { return windowScreenshot; }
			}();
			let focused = 0;
			const widget = upcastPartial<IChatWidget>({ domNode: mainWindow.document.body, focusInput: () => { focused++; } });
			return { pick: new DesktopScreenshotContextValuePick(host, service), service, telemetry, widget, focusCount: () => focused };
		}

		test('attaches what the host captures where the screenshot tool is not supported, as on the web', async () => {
			const { pick, service, telemetry, widget, focusCount } = createScreenshotPick(false);
			const attachment = await pick.asAttachment(widget);
			assert.deepStrictEqual({ attachment, tool: service.requests, focused: focusCount(), captures: telemetry.captures, editable: !!attachment && !!service.getEditableAttachment(attachment) }, {
				attachment: { id: 'screenshot-focused-window', name: 'Screenshot', value: windowScreenshot.buffer, kind: 'image' },
				tool: [], focused: 0,
				captures: [],
				editable: false,
			});
		});

		test('attaches each capture of the screenshot tool to the chat input, where it can be edited', async () => {
			const { pick, service, telemetry, widget, focusCount } = createScreenshotPick();
			service.result = { kind: 'captured', mode: 'area', image: capturedImage };
			const attachment = await pick.asAttachment(widget);
			const next = await pick.asAttachment(widget);
			const capture = { entryPoint: 'chatAddContext', outcome: 'attached', mode: 'area' };
			assert.deepStrictEqual({
				attachment: attachment && { ...attachment, id: 'unique', value: [...attachment.value as Uint8Array] },
				// Neither capture is dropped as a duplicate of the other, or of a screenshot from the web.
				distinctIds: new Set([attachment?.id, next?.id, 'screenshot-focused-window']).size,
				editable: attachment && service.getEditableAttachment(attachment),
				tool: service.requests, focused: focusCount(), captures: telemetry.captures,
			}, {
				attachment: { id: 'unique', name: 'Screenshot', value: [137, 80, 78, 71, 13, 10], kind: 'image', mimeType: 'image/png' },
				distinctIds: 3,
				editable: { original: capturedImage, annotationState: undefined },
				tool: ['capture', 'capture'], focused: 2,
				captures: [capture, capture],
			});
		});

		test('attaches nothing when the screenshot tool is cancelled', async () => {
			const { pick, service, telemetry, widget, focusCount } = createScreenshotPick();
			service.result = { kind: 'cancelled', mode: 'none' };
			assert.deepStrictEqual({ attachment: await pick.asAttachment(widget), focused: focusCount(), captures: telemetry.captures }, {
				attachment: undefined, focused: 1,
				captures: [{ entryPoint: 'chatAddContext', outcome: 'cancelled', mode: 'none' }],
			});
		});
	});

	suite('Files picker', () => {
		const file = URI.file('/outside-workspace/notes.txt');
		const image = URI.file('/outside-workspace/screenshot.webp');
		let resources: URI[] | undefined;
		let dialogError: Error | undefined;
		let options: IOpenDialogOptions | undefined;
		let resolved: URI[];
		let warnings: string[];
		let errors: string[];
		let focusCount: number;
		let pick: FileContextValuePick;

		function createWidget(supportsFiles = true, supportsImages = true, vision: boolean | 'auto' | 'unknown' = true): IChatWidget {
			return upcastPartial<IChatWidget>({
				attachmentCapabilities: { supportsFileAttachments: supportsFiles, supportsImageAttachments: supportsImages },
				input: upcastPartial<ChatInputPart>({
					selectedLanguageModel: observableValue('test', upcastPartial<ILanguageModelChatMetadataAndIdentifier>({
						metadata: upcastPartial<ILanguageModelChatMetadata>({
							id: vision === 'auto' ? AUTO_RAW_MODEL_ID : 'test',
							capabilities: vision === 'unknown' ? undefined : { vision: vision === true },
						}),
					})),
				}),
				focusInput: () => focusCount++,
			});
		}

		setup(() => {
			resources = [file, image];
			dialogError = undefined;
			options = undefined;
			resolved = [];
			warnings = [];
			errors = [];
			focusCount = 0;
			pick = new FileContextValuePick(
				new class extends mock<IFileDialogService>() {
					override async showOpenDialog(dialogOptions: IOpenDialogOptions): Promise<URI[] | undefined> {
						options = dialogOptions;
						if (dialogError) {
							throw dialogError;
						}
						return resources;
					}
				}(),
				new class extends mock<IChatAttachmentResolveService>() {
					override async resolveEditorAttachContext(editor: Parameters<IChatAttachmentResolveService['resolveEditorAttachContext']>[0]): Promise<IChatRequestVariableEntry | undefined> {
						assert.ok(editor.resource);
						resolved.push(editor.resource);
						if (editor.resource.path.endsWith('unreadable.txt')) {
							throw new Error('Read failed');
						}
						if (editor.resource.path.endsWith('missing.txt')) {
							return undefined;
						}
						return editor.resource.path.endsWith('.webp')
							? { kind: 'image', id: editor.resource.toString(), name: 'screenshot.webp', value: new Uint8Array([1, 2, 3]) }
							: { kind: 'file', id: editor.resource.toString(), name: 'notes.txt', value: editor.resource };
					}
				}(),
				new class extends mock<INotificationService>() {
					override warn(message: string): void { warnings.push(message); }
					override error(message: string): void { errors.push(message); }
				}(),
			);
		});

		test('selects multiple files and images without a workspace or session', async () => {
			const attachments = await pick.asAttachment(createWidget());
			assert.deepStrictEqual({
				options,
				resolved,
				attachments: attachments?.map(attachment => ({ id: attachment.id, kind: attachment.kind })),
				warnings, errors, focusCount,
			}, {
				options: { title: 'Attach Files', openLabel: 'Attach', canSelectFiles: true, canSelectFolders: false, canSelectMany: true },
				resolved: [file, image],
				attachments: [{ id: file.toString(), kind: 'file' }, { id: image.toString(), kind: 'image' }],
				warnings: [], errors: [], focusCount: 1,
			});
		});

		test('cancelling the dialog leaves attachments unchanged and restores input focus', async () => {
			resources = undefined;
			const attachments = await pick.asAttachment(createWidget());
			assert.deepStrictEqual({ attachments, resolved, warnings, errors, focusCount }, {
				attachments: undefined, resolved: [], warnings: [], errors: [], focusCount: 1,
			});
		});

		test('reports file dialog errors and restores input focus', async () => {
			dialogError = new Error('Dialog failed');
			const attachments = await pick.asAttachment(createWidget());
			assert.deepStrictEqual({ attachments, resolved, errors, focusCount }, {
				attachments: undefined,
				resolved: [],
				errors: ['Could not open the file dialog: Dialog failed'],
				focusCount: 1,
			});
		});

		test('requires file or image attachment support, including after the dialog closes', async () => {
			const widget = createWidget(false, false);
			const attachments = await pick.asAttachment(widget);
			assert.deepStrictEqual({ enabled: [pick.isEnabled(createWidget()), pick.isEnabled(widget)], attachments, resolved, warnings, focusCount }, {
				enabled: [true, false],
				attachments: undefined,
				resolved: [],
				warnings: ['File and image attachments are not supported in this chat.'],
				focusCount: 1,
			});
		});

		test('does not attach images when the chat does not support them', async () => {
			const attachments = await pick.asAttachment(createWidget(true, false));
			assert.deepStrictEqual({ kinds: attachments?.map(attachment => attachment.kind), warnings, errors, focusCount }, {
				kinds: ['file'],
				warnings: ['Could not attach screenshot.webp. Image attachments are not supported in this chat.'],
				errors: [],
				focusCount: 1,
			});
		});

		for (const vision of [true, false, 'unknown', 'auto'] as const) {
			test(`attaches image data in an image-only Cloud chat with vision metadata ${vision}, like paste`, async () => {
				resources = [image];
				const widget = createWidget(false, true, vision);
				const attachments = await pick.asAttachment(widget);
				assert.deepStrictEqual({ enabled: pick.isEnabled(widget), options, attachments, warnings, errors }, {
					enabled: true,
					options: {
						title: 'Attach Files', openLabel: 'Attach', canSelectFiles: true, canSelectFolders: false, canSelectMany: true,
						filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
					},
					attachments: [{ kind: 'image', id: image.toString(), name: 'screenshot.webp', value: new Uint8Array([1, 2, 3]) }],
					warnings: [], errors: [],
				});
			});
		}

		test('does not attach ordinary files to an image-only Cloud chat', async () => {
			const attachments = await pick.asAttachment(createWidget(false, true));
			assert.deepStrictEqual({ kinds: attachments?.map(attachment => attachment.kind), warnings, errors }, {
				kinds: ['image'],
				warnings: ['Could not attach notes.txt. File attachments are not supported in this chat.'],
				errors: [],
			});
		});

		test('supports images with automatic model selection', async () => {
			const attachments = await pick.asAttachment(createWidget(true, true, 'auto'));
			assert.deepStrictEqual({ kinds: attachments?.map(attachment => attachment.kind), warnings, errors }, {
				kinds: ['file', 'image'], warnings: [], errors: [],
			});
		});

		test('reports resolution failures and continues attaching the remaining files', async () => {
			resources = [URI.file('/missing.txt'), URI.file('/unreadable.txt'), file];
			const attachments = await pick.asAttachment(createWidget());
			assert.deepStrictEqual({ kinds: attachments?.map(attachment => attachment.kind), warnings, errors, focusCount }, {
				kinds: ['file'],
				warnings: ['Could not attach missing.txt.'],
				errors: ['Could not attach unreadable.txt: Read failed'],
				focusCount: 1,
			});
		});
	});

	test('opens the invoking widget agent picker from Add Context without adding an attachment', async () => {
		const pick = new AgentContextValuePick();
		const attachButton = document.createElement('button');
		const toolbar = document.createElement('div');
		const opened: (HTMLElement | undefined)[] = [];
		const createWidget = (enabled: boolean, anchor: HTMLElement | undefined) => upcastPartial<IChatWidget>({
			inputPart: upcastPartial<ChatInputPart>({
				isAgentPickerInAttachContextMenu: enabled,
				attachContextButtonElement: anchor,
				inputToolbarElement: toolbar,
				openModePicker: element => opened.push(element),
			}),
		});
		const first = createWidget(true, attachButton);
		const second = createWidget(false, undefined);
		const result = await pick.asAttachment(first);
		await pick.asAttachment(second);

		assert.deepStrictEqual({ enabled: [pick.isEnabled(first), pick.isEnabled(second)], result, opened }, {
			enabled: [true, false],
			result: undefined,
			opened: [attachButton, toolbar],
		});
	});

	test('shows Open Editors for regular Copilot CLI sessions with eligible editors', () => {
		assert.strictEqual(
			shouldShowOpenEditorsContext(widgetWithSession(URI.parse('copilotcli:/session-1')), true),
			true
		);
	});

	test('hides Open Editors for Agent Host sessions with eligible editors', () => {
		assert.strictEqual(
			shouldShowOpenEditorsContext(widgetWithSession(URI.parse('agent-host-copilotcli:/session-1')), true),
			false
		);
	});

	test('hides Open Editors for locked Agent Host ids without a session resource', () => {
		assert.strictEqual(
			shouldShowOpenEditorsContext(widget({ lockedAgentId: 'agent-host-copilotcli' }), true),
			false
		);
	});

	test('hides Open Editors when there are no eligible editors', () => {
		assert.strictEqual(
			shouldShowOpenEditorsContext(widgetWithSession(URI.parse('copilotcli:/session-1')), false),
			false
		);
	});

	test('opens global GitHub context search without a GitHub repository', async () => {
		const commandService = new TestCommandService();
		const rootUri = URI.file('/workspace/non-github');
		const pick = new GitHubContextValuePick(
			'issue',
			scmService([scmRepository(rootUri)]),
			localGitService(new Map([[rootUri.fsPath, [{ name: 'origin', fetchUrl: 'https://example.com/owner/repository.git' }]]])),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService(),
			uriIdentityService(),
		);

		await pick.asAttachment();
		assert.deepStrictEqual({
			enabled: pick.isEnabled(),
			command: commandService.command,
		}, {
			enabled: true,
			command: {
				id: 'github.copilot.chat.cloudSessions.openIssue',
				repository: undefined,
			},
		});
	});

	test('opens GitHub context picker directly for one repository', async () => {
		const commandService = new TestCommandService();
		commandService.result = {
			repoId: 'microsoft/vscode',
			url: 'https://github.com/microsoft/vscode/issues/123',
			label: 'microsoft/vscode#123',
		};
		const rootUri = URI.file('/workspace/vscode');
		const pick = new GitHubContextValuePick(
			'issue',
			scmService([scmRepository(rootUri)]),
			localGitService(new Map([[rootUri.fsPath, [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }]]])),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService(),
			uriIdentityService(),
		);

		const attachment = await pick.asAttachment();
		assert.deepStrictEqual({
			command: commandService.command,
			attachment: attachment && {
				id: attachment.id,
				name: attachment.name,
				value: URI.isUri(attachment.value) ? attachment.value.toString() : undefined,
				icon: attachment.icon?.id,
			}
		}, {
			command: {
				id: 'github.copilot.chat.cloudSessions.openIssue',
				repository: 'microsoft/vscode',
			},
			attachment: {
				id: 'https://github.com/microsoft/vscode/issues/123',
				name: 'microsoft/vscode#123',
				value: 'https://github.com/microsoft/vscode/issues/123',
				icon: 'issues',
			}
		});
	});

	test('resolves single-root workspace directly before SCM registers', async () => {
		const commandService = new TestCommandService();
		const rootUri = URI.file('/workspace/vscode');
		const pick = new GitHubContextValuePick(
			'issue',
			scmService([]),
			localGitService(new Map([[rootUri.fsPath, [
				{ name: 'upstream', fetchUrl: 'https://github.com/other/repo.git' },
				{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' },
			]]])),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([{ uri: rootUri, name: 'VS Code' }]),
			uriIdentityService(),
		);

		await pick.asAttachment();
		assert.deepStrictEqual(commandService.command, {
			id: 'github.copilot.chat.cloudSessions.openIssue',
			repository: 'microsoft/vscode',
		});
	});

	test('prioritizes tracked upstream remote before origin', async () => {
		const commandService = new TestCommandService();
		const rootUri = URI.file('/workspace/vscode');
		const pick = new GitHubContextValuePick(
			'pullRequest',
			scmService([scmRepository(rootUri)]),
			localGitService(
				new Map([[rootUri.fsPath, [
					{ name: 'origin', fetchUrl: 'https://github.com/personal-fork/vscode.git' },
					{ name: 'upstream', fetchUrl: 'https://github.com/microsoft/vscode.git' },
				]]]),
				new Map([[rootUri.fsPath, 'upstream']]),
			),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([{ uri: rootUri, name: 'VS Code' }]),
			uriIdentityService(),
		);

		await pick.asAttachment();
		assert.deepStrictEqual(commandService.command, {
			id: 'github.copilot.chat.cloudSessions.openPullRequest',
			repository: 'microsoft/vscode',
		});
	});

	test('resolves remote workspace folder via .git/config fallback with NullLocalGitService', async () => {
		const commandService = new TestCommandService();
		const remoteRoot = URI.parse('vscode-remote://ssh-remote+host/work/vscode');
		const pick = new GitHubContextValuePick(
			'pullRequest',
			scmService([]),
			new NullLocalGitService(),
			testFileService({
				'/work/vscode/.git': true,
				'/work/vscode/.git/HEAD': 'ref: refs/heads/main\n',
				'/work/vscode/.git/config': [
					'[remote "origin"]',
					'\turl = git@github.com:personal-fork/vscode.git',
					'[remote "upstream"]',
					'\turl = git@github.com:microsoft/vscode.git',
					'[branch "main"]',
					'\tremote = upstream',
					'\tmerge = refs/heads/main',
				].join('\n'),
			}),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([{ uri: remoteRoot, name: 'VS Code' }]),
			uriIdentityService(),
		);

		await pick.asAttachment();
		assert.deepStrictEqual(commandService.command, {
			id: 'github.copilot.chat.cloudSessions.openPullRequest',
			repository: 'microsoft/vscode',
		});
	});

	test('preserves distinct case-sensitive remote repository roots in single-folder workspaces', async () => {
		const commandService = new TestCommandService();
		const workspaceRoot = URI.parse('vscode-remote://ssh-remote+linux/work');
		const upperRepo = URI.parse('vscode-remote://ssh-remote+linux/work/Repo');
		const lowerRepo = URI.parse('vscode-remote://ssh-remote+linux/work/repo');
		const pick = new TestGitHubContextValuePick(
			'issue',
			scmService([scmRepository(upperRepo), scmRepository(lowerRepo)]),
			new NullLocalGitService(),
			testFileService({
				'/work/Repo/.git': true,
				'/work/Repo/.git/config': '[remote "origin"]\n\turl = https://github.com/microsoft/vscode.git\n',
				'/work/repo/.git': true,
				'/work/repo/.git/config': '[remote "origin"]\n\turl = https://github.com/microsoft/typescript.git\n',
			}),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([{ uri: workspaceRoot, name: 'Work' }]),
			uriIdentityService(false),
		);
		pick.selectedRepository = 'microsoft/typescript';

		await pick.asAttachment();
		assert.deepStrictEqual({
			repositoryPicks: pick.repositoryPicks,
			commandRepository: commandService.command?.repository,
		}, {
			repositoryPicks: [
				{ label: 'microsoft/typescript', repoId: 'microsoft/typescript' },
				{ label: 'microsoft/vscode', repoId: 'microsoft/vscode' },
			],
			commandRepository: 'microsoft/typescript',
		});
	});

	test('selects a repository before opening GitHub context picker for multiple repositories', async () => {
		const commandService = new TestCommandService();
		const vscodeRoot = URI.file('/workspace/vscode');
		const typescriptRoot = URI.file('/workspace/typescript');
		const pick = new TestGitHubContextValuePick(
			'pullRequest',
			scmService([scmRepository(vscodeRoot), scmRepository(typescriptRoot)]),
			localGitService(new Map([
				[vscodeRoot.fsPath, [{ name: 'origin', fetchUrl: 'git@github.com:microsoft/vscode.git' }]],
				[typescriptRoot.fsPath, [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/typescript.git' }]],
			])),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([
				{ uri: vscodeRoot, name: 'VS Code' },
				{ uri: typescriptRoot, name: 'TypeScript' },
			]),
			uriIdentityService(),
		);
		pick.selectedRepository = 'microsoft/vscode';

		await pick.asAttachment();
		assert.deepStrictEqual({
			repositoryPicks: pick.repositoryPicks,
			commandRepository: commandService.command?.repository,
		}, {
			repositoryPicks: [
				{ label: 'VS Code', description: 'microsoft/vscode', repoId: 'microsoft/vscode', folderUri: vscodeRoot },
				{ label: 'TypeScript', description: 'microsoft/typescript', repoId: 'microsoft/typescript', folderUri: typescriptRoot },
			],
			commandRepository: 'microsoft/vscode',
		});
	});

	test('selects a folder before opening GitHub context for multiple roots of the same repository', async () => {
		const commandService = new TestCommandService();
		const clientRoot = URI.file('/workspace/client');
		const serverRoot = URI.file('/workspace/server');
		const pick = new TestGitHubContextValuePick(
			'issue',
			scmService([scmRepository(clientRoot), scmRepository(serverRoot)]),
			localGitService(new Map([
				[clientRoot.fsPath, [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }]],
				[serverRoot.fsPath, [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }]],
			])),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([
				{ uri: clientRoot, name: 'Client' },
				{ uri: serverRoot, name: 'Server' },
			]),
			uriIdentityService(),
		);
		pick.selectedRepository = 'microsoft/vscode';

		await pick.asAttachment();

		assert.deepStrictEqual(pick.repositoryPicks, [
			{ label: 'Client', description: 'microsoft/vscode', repoId: 'microsoft/vscode', folderUri: clientRoot },
			{ label: 'Server', description: 'microsoft/vscode', repoId: 'microsoft/vscode', folderUri: serverRoot },
		]);
	});

	test('selects a folder before opening GitHub context when repository metadata is incomplete', async () => {
		const commandService = new TestCommandService();
		const repositoryRoot = URI.file('/workspace/vscode');
		const docsRoot = URI.file('/workspace/docs');
		const pick = new TestGitHubContextValuePick(
			'pullRequest',
			scmService([scmRepository(repositoryRoot)]),
			localGitService(new Map([
				[repositoryRoot.fsPath, [{ name: 'origin', fetchUrl: 'https://github.com/microsoft/vscode.git' }]],
			])),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			commandService,
			workspaceContextService([
				{ uri: repositoryRoot, name: 'VS Code' },
				{ uri: docsRoot, name: 'Docs' },
			]),
			uriIdentityService(),
		);
		pick.selectedRepository = docsRoot.toString();

		await pick.asAttachment();

		assert.deepStrictEqual({
			repositoryPicks: pick.repositoryPicks,
			commandRepository: commandService.command?.repository,
		}, {
			repositoryPicks: [
				{ label: 'VS Code', description: 'microsoft/vscode', repoId: 'microsoft/vscode', folderUri: repositoryRoot },
				{ label: 'Docs', folderUri: docsRoot },
			],
			commandRepository: docsRoot,
		});
	});

	test('orders sessions before GitHub context picks', () => {
		const service = new ChatContextPickService();
		disposables.add(service.registerChatContextItem(new GitHubContextValuePick(
			'issue',
			scmService([]),
			new NullLocalGitService(),
			testFileService(),
			new class extends mock<IQuickInputService>() { }(),
			new TestCommandService(),
			workspaceContextService(),
			uriIdentityService(),
		)));
		disposables.add(service.registerChatContextItem({
			type: 'valuePick',
			label: 'Sessions...',
			icon: Codicon.comment,
			ordinal: -400,
			asAttachment: async () => undefined,
		}));

		assert.deepStrictEqual(Array.from(service.items, item => item.label), [
			'Sessions...',
			'Issue...',
		]);
	});
});
