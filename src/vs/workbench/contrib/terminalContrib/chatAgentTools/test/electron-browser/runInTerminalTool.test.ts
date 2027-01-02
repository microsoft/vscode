/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { deepStrictEqual, ok, rejects, strictEqual } from 'assert';
import { restore, spy, stub } from 'sinon';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { Separator } from '../../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { isLinux, isWindows, OperatingSystem } from '../../../../../../base/common/platform.js';
import { count } from '../../../../../../base/common/strings.js';
import { hasKey, type SingleOrMany } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ITreeSitterLibraryService } from '../../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { OffsetRange } from '../../../../../../editor/common/core/ranges/offsetRange.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import type { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { TerminalCapability } from '../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { ITerminalProfile } from '../../../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService, toWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { Workspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IHistoryService } from '../../../../../services/history/common/history.js';
import { TreeSitterLibraryService } from '../../../../../services/treeSitter/browser/treeSitterLibraryService.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestContextService } from '../../../../../test/common/workbenchTestServices.js';
import { TestIPCFileSystemProvider } from '../../../../../test/electron-browser/workbenchTestServices.js';
import { TerminalToolConfirmationStorageKeys } from '../../../../chat/browser/widget/chatContentParts/toolInvocationParts/chatTerminalToolConfirmationSubPart.js';
import { IChatService, type IChatSendRequestOptions, type IChatTerminalToolInvocationData } from '../../../../chat/common/chatService/chatService.js';
import { IChatWidgetService } from '../../../../chat/browser/chat.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind, ChatPermissionLevel } from '../../../../chat/common/constants.js';
import { ChatModel, type IChatRequestModeInfo } from '../../../../chat/common/model/chatModel.js';
import { LocalChatSessionUri } from '../../../../chat/common/model/chatUri.js';
import { ChatRequestTextPart } from '../../../../chat/common/requestParser/chatParserTypes.js';
import { ITerminalSandboxService, TerminalSandboxPrerequisiteCheck, TerminalSandboxPreCheckRemediation, type ITerminalSandboxCommand, type ITerminalSandboxPrecheckInputs, type ITerminalSandboxPrerequisiteCheckResult } from '../../common/terminalSandboxService.js';
import { ILanguageModelToolsService, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress, ToolSet, type ToolConfirmationAction } from '../../../../chat/common/tools/languageModelToolsService.js';
import { ILanguageModelToolsConfirmationService } from '../../../../chat/common/tools/languageModelToolsConfirmationService.js';
import { IToolResultCompressor } from '../../../../chat/common/tools/toolResultCompressor.js';
import { ITerminalChatService, ITerminalService, type ITerminalInstance } from '../../../../terminal/browser/terminal.js';
import { ITerminalProfileResolverService } from '../../../../terminal/common/terminal.js';
import type { ICommandLinePresenter } from '../../browser/tools/commandLinePresenter/commandLinePresenter.js';
import { createRunInTerminalToolData, outputLooksBubblewrapHostRestricted, RunInTerminalTool, shouldAutomaticallyRetryAllowNetworkInSandboxed, shouldAutomaticallyRetryUnsandboxed, type IRunInTerminalInputParams } from '../../browser/tools/runInTerminalTool.js';
import { ShellIntegrationQuality } from '../../browser/toolTerminalCreator.js';
import { terminalChatAgentToolsConfiguration, TerminalChatAgentToolsSettingId } from '../../common/terminalChatAgentToolsConfiguration.js';
import { AgentNetworkDomainSettingId } from '../../../../../../platform/networkFilter/common/settings.js';
import { AgentSandboxEnabledValue, AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { TerminalChatService } from '../../../chat/browser/terminalChatService.js';
import type { IMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { IAgentSessionsService } from '../../../../chat/browser/agentSessions/agentSessionsService.js';
import { IAgentSession } from '../../../../chat/browser/agentSessions/agentSessionsModel.js';
import { isDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ChatAgentToolsContribution } from '../../browser/terminal.chatAgentTools.contribution.js';
import { TerminalToolId } from '../../browser/tools/toolIds.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ILanguageModelsService, LanguageModelPartAudience } from '../../../../chat/common/languageModels.js';
import { IChatSessionsService } from '../../../../chat/common/chatSessionsService.js';

class TestRunInTerminalTool extends RunInTerminalTool {
	protected override _osBackend: Promise<OperatingSystem> = Promise.resolve(OperatingSystem.Windows);

	get sessionTerminalAssociations() { return this._sessionTerminalAssociations; }
	get sessionTerminalInstances() { return this._sessionTerminalInstances; }
	get profileFetcher() { return this._profileFetcher; }
	get commandLinePresenters(): ICommandLinePresenter[] { return (this as unknown as Record<string, ICommandLinePresenter[]>)['_commandLinePresenters']; }
	getBubblewrapHostRestrictedResult(): IToolResult {
		return (this as unknown as Record<string, () => IToolResult>)['_getBubblewrapHostRestrictedResult']();
	}
	disableProcessIdAssociation(): void {
		(this as unknown as Record<string, () => Promise<void>>)['_setupProcessIdAssociation'] = async () => { };
	}

	setBackendOs(os: OperatingSystem) {
		this._osBackend = Promise.resolve(os);
	}
}

suite('RunInTerminalTool', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let fileService: IFileService;
	let storageService: IStorageService;
	let workspaceContextService: TestContextService;
	let terminalServiceDisposeEmitter: Emitter<ITerminalInstance>;
	let chatServiceDisposeEmitter: Emitter<{ sessionResources: URI[]; reason: 'cleared' }>;
	let chatSessionArchivedEmitter: Emitter<IAgentSession>;
	let capturedSteeringRequests: { sessionResource: URI; message: string; options?: IChatSendRequestOptions }[];
	let sandboxEnabled: boolean;
	let sandboxPrereqResult: ITerminalSandboxPrerequisiteCheckResult;
	let terminalSandboxService: ITerminalSandboxService;
	let createdTerminalInstance: ITerminalInstance;
	let terminalCommandOutput: string;
	let onDataEmitter: Emitter<string>;
	let onDidInputDataEmitter: Emitter<string>;
	let createTerminalCallCount: number;
	let chatSessions: Map<string, ChatModel>;
	let chatSessionContribution: ReturnType<IChatSessionsService['getChatSessionContribution']>;

	let runInTerminalTool: TestRunInTerminalTool;

	function isDefaultChatPermissionSandboxPrecheckInputs(precheckInputs: ITerminalSandboxPrecheckInputs | undefined): boolean {
		return precheckInputs?.isDefaultApprovalPermissionEnabled !== false;
	}

	setup(() => {
		configurationService = new TestConfigurationService();
		workspaceContextService = new TestContextService();

		const logService = new NullLogService();
		fileService = store.add(new FileService(logService));
		const fileSystemProvider = new TestIPCFileSystemProvider();
		store.add(fileService.registerProvider(Schemas.file, fileSystemProvider));

		setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, true);
		setConfig(TerminalChatAgentToolsSettingId.BlockDetectedFileWrites, 'outsideWorkspace');
		setConfig(TerminalChatAgentToolsSettingId.TerminalProfileLinux, Object.freeze({ path: 'bash' }));
		setConfig(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, true);
		setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, true);
		sandboxEnabled = false;
		sandboxPrereqResult = {
			enabled: false,
			sandboxConfigPath: undefined,
			failedCheck: undefined,
		};

		const commandFinishedEmitter = new Emitter<{ exitCode: number | undefined; getOutput(): string }>();
		const onDisposedEmitter = new Emitter<ITerminalInstance>();
		const onExitEmitter = new Emitter<number | undefined>();
		const onDidAddCapabilityEmitter = new Emitter<{ id: TerminalCapability }>();
		onDidInputDataEmitter = new Emitter<string>();
		onDataEmitter = new Emitter<string>();
		const marker = {
			line: 0,
			dispose: () => { },
			onDispose: Event.None,
		};
		const xterm = {
			getContentsAsText: () => '',
			raw: {
				onData: onDataEmitter.event,
				registerMarker: () => marker,
				buffer: {
					active: {},
					alternate: {},
					onBufferChange: Event.None,
				},
			},
		};
		createTerminalCallCount = 0;
		terminalCommandOutput = '';
		createdTerminalInstance = {
			instanceId: 1,
			processId: 1,
			processReady: Promise.resolve(),
			xtermReadyPromise: Promise.resolve(xterm),
			onData: onDataEmitter.event,
			onExit: onExitEmitter.event,
			sendText: async (_text: string) => {
				// Simulate successful command completion after sendText
				queueMicrotask(() => {
					onDataEmitter.fire('\x1b]633;C\x07\x1b]633;A\x07');
					commandFinishedEmitter.fire({ exitCode: 0, getOutput: () => terminalCommandOutput });
				});
			},
			focus: () => { },
			capabilities: {
				get: (cap: TerminalCapability) => {
					if (cap === TerminalCapability.CommandDetection) {
						return {
							commands: [],
							onCommandFinished: commandFinishedEmitter.event,
						};
					}
					return undefined;
				},
				onDidAddCapability: onDidAddCapabilityEmitter.event,
			},
			onDidInputData: onDidInputDataEmitter.event,
			onDisposed: onDisposedEmitter.event,
			dispose: () => {
				onExitEmitter.fire(0);
				onDisposedEmitter.fire(createdTerminalInstance);
			},
			getCwdResource: async () => undefined,
			isDisposed: false,
		} as unknown as ITerminalInstance;
		terminalServiceDisposeEmitter = new Emitter<ITerminalInstance>();
		chatServiceDisposeEmitter = new Emitter<{ sessionResources: URI[]; reason: 'cleared' }>();
		chatSessionArchivedEmitter = new Emitter<IAgentSession>();
		capturedSteeringRequests = [];
		chatSessions = new Map<string, ChatModel>();
		chatSessionContribution = undefined;

		instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
			fileService: () => fileService,
		}, store);

		const chatServiceStub = {
			onDidDisposeSession: chatServiceDisposeEmitter.event,
			getSession: (sessionResource: URI) => chatSessions.get(sessionResource.toString()),
			sendRequest: async (sessionResource: URI, message: string, options?: IChatSendRequestOptions) => {
				capturedSteeringRequests.push({ sessionResource, message, options });
				return { kind: 'rejected', reason: 'test' };
			},
			acquireExistingSession: () => ({
				object: {
					lastRequest: undefined,
					lastRequestObs: constObservable(undefined),
					onDidChange: Event.None,
				},
				dispose: () => { },
			}) as unknown as NonNullable<ReturnType<IChatService['acquireExistingSession']>>,
		} as unknown as IChatService;
		instantiationService.stub(IChatService, chatServiceStub);
		instantiationService.stub(IAgentSessionsService, {
			onDidChangeSessionArchivedState: chatSessionArchivedEmitter.event,
			model: {
				onDidChangeSessionArchivedState: chatSessionArchivedEmitter.event,
			} as IAgentSessionsService['model']
		});
		instantiationService.stub(IChatSessionsService, {
			getChatSessionContribution: () => chatSessionContribution,
		});
		instantiationService.stub(ITerminalService, {
			createTerminal: async () => {
				createTerminalCallCount++;
				return createdTerminalInstance;
			},
			foregroundInstances: [],
			createOnInstanceCapabilityEvent: () => ({ event: Event.None, dispose: () => { } }),
			onDidDisposeInstance: terminalServiceDisposeEmitter.event,
			onDidChangeInstances: Event.None,
			revealTerminal: async () => { },
			setActiveInstance: () => { },
			setNextCommandId: async () => { }
		});
		instantiationService.stub(ITerminalChatService, store.add(instantiationService.createInstance(TerminalChatService)));
		instantiationService.stub(IWorkspaceContextService, workspaceContextService);
		instantiationService.stub(IHistoryService, {
			getLastActiveWorkspaceRoot: () => undefined
		});
		terminalSandboxService = {
			_serviceBrand: undefined,
			isEnabled: async (precheckInputs) => sandboxEnabled && isDefaultChatPermissionSandboxPrecheckInputs(precheckInputs),
			isSandboxAllowNetworkEnabled: async () => false,
			wrapCommand: async (command: string, requestUnsandboxedExecution?: boolean) => ({
				command: requestUnsandboxedExecution ? `unsandboxed:${command}` : `sandbox:${command}`,
				isSandboxWrapped: !requestUnsandboxedExecution,
			}),
			checkFileAccess: async () => ({ allowed: true, denied: [] }),
			getSandboxConfigPath: async () => sandboxEnabled ? '/tmp/sandbox.json' : undefined,
			checkForSandboxingPrereqs: async (_forceRefresh?: boolean, precheckInputs?: ITerminalSandboxPrecheckInputs) => isDefaultChatPermissionSandboxPrecheckInputs(precheckInputs)
				? sandboxPrereqResult
				: { enabled: false, sandboxConfigPath: undefined, failedCheck: undefined },
			getTempDir: () => undefined,
			setNeedsForceUpdateConfigFile: () => { },
			getOS: async () => OperatingSystem.Linux,
			getResolvedNetworkDomains: () => ({ allowedDomains: [], deniedDomains: [] }),
			getMissingSandboxDependencies: async () => [],
			installMissingSandboxDependencies: async (missingDependencies, _sessionResource, _token, options) => {
				const terminal = await options.createTerminal();
				await options.focusTerminal(terminal);
				await terminal.sendText(`sudo apt install -y ${missingDependencies.join(' ')}`, true);
				return { exitCode: 0 };
			},
			runSandboxRemediation: async () => ({ exitCode: 0 }),
			runSandboxCommand: async () => ({ exitCode: 0 }),
		};
		instantiationService.stub(ITerminalSandboxService, terminalSandboxService);

		const treeSitterLibraryService = store.add(instantiationService.createInstance(TreeSitterLibraryService));
		treeSitterLibraryService.isTest = true;
		instantiationService.stub(ITreeSitterLibraryService, treeSitterLibraryService);

		instantiationService.stub(ILanguageModelToolsService, {
			getTools() {
				return [];
			},
		});
		instantiationService.stub(ILanguageModelsService, {
			selectLanguageModels: async () => ['copilot/copilot-utility-small'],
		} as unknown as ILanguageModelsService);
		instantiationService.stub(ITerminalProfileResolverService, {
			getDefaultProfile: async () => ({ path: 'bash' } as ITerminalProfile)
		});

		storageService = instantiationService.get(IStorageService);
		storageService.store(TerminalToolConfirmationStorageKeys.TerminalAutoApproveWarningAccepted, true, StorageScope.APPLICATION, StorageTarget.USER);

		runInTerminalTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));
	});

	function setAutoApprove(value: { [key: string]: { approve: boolean; matchCommandLine?: boolean } | boolean }) {
		setConfig(TerminalChatAgentToolsSettingId.AutoApprove, value);
	}

	function setConfig(key: string, value: unknown) {
		configurationService.setUserConfiguration(key, value);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: () => true,
			affectedKeys: new Set([key]),
			source: ConfigurationTarget.USER,
			change: null!,
		});
	}

	function clearAutoApproveWarningAcceptedState() {
		storageService.remove(TerminalToolConfirmationStorageKeys.TerminalAutoApproveWarningAccepted, StorageScope.APPLICATION);
	}

	suite('image extraction limits', () => {
		const cwd = URI.from({ scheme: Schemas.inMemory, path: '/images' });
		let provider: InMemoryFileSystemProvider;

		setup(async () => {
			provider = store.add(new InMemoryFileSystemProvider());
			store.add(fileService.registerProvider(Schemas.inMemory, provider));
			await fileService.createFolder(cwd);
		});

		teardown(() => restore());

		async function extract(sizes: number[]) {
			for (const [index, size] of sizes.entries()) {
				await fileService.writeFile(URI.joinPath(cwd, `${index}.png`), VSBuffer.alloc(size));
			}
			const result = await runInTerminalTool['_extractImagesFromOutput'](sizes.map((_, index) => `./${index}.png`).join('\n'), cwd);
			return {
				images: result.images.map(part => part.value.data.byteLength),
				notices: result.notice ? 1 : 0,
			};
		}

		test('caps the aggregate file bytes at 5 MiB', async () => {
			deepStrictEqual(await extract([3 * 1024 * 1024, 3 * 1024 * 1024]), {
				images: [3 * 1024 * 1024],
				notices: 1,
			});
		});

		test('caps the number of images at ten', async () => {
			deepStrictEqual(await extract(Array(12).fill(1)), { images: Array(10).fill(1), notices: 1 });
		});

		test('keeps the image omission notice in the UI message and out of model content', async () => {
			runInTerminalTool.disableProcessIdAssociation();
			setConfig(TerminalChatAgentToolsSettingId.IdlePollInterval, 1);
			await extract(Array(11).fill(1));
			terminalCommandOutput = Array.from({ length: 11 }, (_, index) => `./${index}.png`).join('\n');
			stub(createdTerminalInstance, 'getCwdResource').resolves(cwd);

			const result = await invokeToolTest({ command: 'echo images', isBackground: false });
			createdTerminalInstance.dispose();
			const message = typeof result.toolResultMessage === 'string' ? result.toolResultMessage : result.toolResultMessage?.value;
			deepStrictEqual({
				text: result.content.filter(part => part.kind === 'text').map(part => part.value),
				images: result.content.filter(part => part.kind === 'data').map(part => part.value.data.byteLength),
				notice: message?.includes('Additional image previews were omitted.'),
			}, {
				text: [terminalCommandOutput],
				images: Array(10).fill(1),
				notice: true,
			});
		});

		test('accepts exactly 5 MiB and reports an additional image', async () => {
			deepStrictEqual(await extract([5 * 1024 * 1024, 1]), { images: [5 * 1024 * 1024], notices: 1 });
		});

		test('preserves images within both limits without a notice', async () => {
			deepStrictEqual(await extract([2 * 1024 * 1024, 3 * 1024 * 1024]), {
				images: [2 * 1024 * 1024, 3 * 1024 * 1024],
				notices: 0,
			});
		});

		test('preserves exactly ten images without a notice', async () => {
			deepStrictEqual(await extract(Array(10).fill(1)), { images: Array(10).fill(1), notices: 0 });
		});

		test('does not read images beyond the remaining budget', async () => {
			const reads = spy(fileService, 'readFileStream');
			const unbufferedReads = spy(provider, 'readFile');
			const opens = spy(provider, 'open');
			const result = await extract([3 * 1024 * 1024, 3 * 1024 * 1024]);
			deepStrictEqual({ result, reads: reads.callCount, options: reads.firstCall.args[1], unbufferedReads: unbufferedReads.callCount, opens: opens.callCount }, {
				result: { images: [3 * 1024 * 1024], notices: 1 },
				reads: 1,
				options: { limits: { size: 5 * 1024 * 1024 } },
				unbufferedReads: 0,
				opens: 1,
			});
		});

		test('preserves a non-chunk-aligned image immediately below the byte limit', async () => {
			const data = VSBuffer.alloc(5 * 1024 * 1024 - 1);
			data.buffer.fill(127);
			await fileService.writeFile(URI.joinPath(cwd, 'image.png'), data);
			const result = await runInTerminalTool['_extractImagesFromOutput']('./image.png', cwd);
			deepStrictEqual(result, {
				images: [{ kind: 'data', value: { mimeType: 'image/png', data }, audience: [LanguageModelPartAudience.User] }],
				notice: undefined,
			});
		});

		test('does not report missing paths after exactly ten images as omitted previews', async () => {
			await extract(Array(10).fill(1));
			const result = await runInTerminalTool['_extractImagesFromOutput'](
				[...Array.from({ length: 10 }, (_, index) => `./${index}.png`), './missing.png'].join('\n'), cwd);
			deepStrictEqual({ kinds: result.images.map(part => part.kind), notice: result.notice }, { kinds: Array(10).fill('data'), notice: undefined });
		});

		test('preserves bytes, mime type, user audience and deduplication', async () => {
			const data = VSBuffer.fromString('synthetic image bytes');
			await fileService.writeFile(URI.joinPath(cwd, 'image.PNG'), data);
			const result = await runInTerminalTool['_extractImagesFromOutput']('./image.PNG\n./image.PNG', cwd);
			deepStrictEqual(result, {
				images: [{ kind: 'data', value: { mimeType: 'image/png', data }, audience: [LanguageModelPartAudience.User] }],
				notice: undefined,
			});
		});

		test('skips missing paths and oversized files without blocking later small images', async () => {
			await fileService.writeFile(URI.joinPath(cwd, 'large.png'), VSBuffer.alloc(5 * 1024 * 1024 + 1));
			const data = VSBuffer.fromString('small');
			await fileService.writeFile(URI.joinPath(cwd, 'small.png'), data);
			const result = await runInTerminalTool['_extractImagesFromOutput']('./missing.png\n./large.png\n./small.png', cwd);
			deepStrictEqual(result, {
				images: [{ kind: 'data', value: { mimeType: 'image/png', data }, audience: [LanguageModelPartAudience.User] }],
				notice: undefined,
			});
		});

		test('preserves the long-line regex guard and non-image output', async () => {
			const reads = spy(fileService, 'readFileStream');
			const result = await runInTerminalTool['_extractImagesFromOutput'](`${'a/'.repeat(6000)}image.png\nordinary text\n./file.txt`, cwd);
			deepStrictEqual({ result, reads: reads.callCount }, { result: { images: [], notice: undefined }, reads: 0 });
		});

		test('reports a file that exceeds the read limit after stat', async () => {
			await fileService.writeFile(URI.joinPath(cwd, 'image.png'), VSBuffer.alloc(1));
			stub(fileService, 'readFileStream').rejects(new FileOperationError('File grew', FileOperationResult.FILE_TOO_LARGE));
			const result = await runInTerminalTool['_extractImagesFromOutput']('./image.png', cwd);
			deepStrictEqual({ images: result.images, notice: !!result.notice }, { images: [], notice: true });
		});

		test('does not attach data returned beyond the read limit', async () => {
			const uri = URI.joinPath(cwd, 'image.png');
			await fileService.writeFile(uri, VSBuffer.alloc(1));
			const file = await fileService.readFile(uri);
			stub(fileService, 'readFileStream').resolves({ ...file, value: bufferToStream(VSBuffer.alloc(5 * 1024 * 1024 + 1)) });
			const result = await runInTerminalTool['_extractImagesFromOutput']('./image.png', cwd);
			deepStrictEqual({ images: result.images, notice: !!result.notice }, { images: [], notice: true });
		});

		test('propagates cancellation during the final image read', async () => {
			const uri = URI.joinPath(cwd, 'image.png');
			await fileService.writeFile(uri, VSBuffer.alloc(1));
			const file = await fileService.readFile(uri);
			const cancellation = store.add(new CancellationTokenSource());
			stub(fileService, 'readFileStream').callsFake(async () => {
				cancellation.cancel();
				return { ...file, value: bufferToStream(file.value) };
			});
			await rejects(runInTerminalTool['_extractImagesFromOutput']('./image.png', cwd, cancellation.token), CancellationError);
		});
	});

	/**
	 * Executes a test scenario for the RunInTerminalTool
	 */
	async function executeToolTest(
		params: Partial<IRunInTerminalInputParams>
	): Promise<IPreparedToolInvocation | undefined> {
		const context: IToolInvocationPreparationContext = {
			parameters: {
				command: 'echo hello',
				explanation: 'Print hello to the console',
				goal: 'Print hello',
				...params
			} as IRunInTerminalInputParams
		} as IToolInvocationPreparationContext;

		const result = await runInTerminalTool.prepareToolInvocation(context, CancellationToken.None);
		return result;
	}

	async function invokeToolTest(
		params: Partial<IRunInTerminalInputParams>,
		selectedCustomButton?: string,
	): Promise<IToolResult> {
		const parameters = {
			command: 'echo hello',
			explanation: 'Print hello to the console',
			goal: 'Print hello',
			...params
		} as IRunInTerminalInputParams;
		const preparedInvocation = await runInTerminalTool.prepareToolInvocation({ parameters } as IToolInvocationPreparationContext, CancellationToken.None);
		ok(preparedInvocation?.toolSpecificData, 'Expected toolSpecificData to be defined');

		const countTokens = async () => 0;
		const noProgress: ToolProgress = { report() { } };
		return runInTerminalTool.invoke({
			callId: 'test-call',
			toolId: TerminalToolId.RunInTerminal,
			parameters,
			context: { sessionResource: LocalChatSessionUri.forSession('run-in-terminal-test') },
			toolSpecificData: preparedInvocation.toolSpecificData,
			selectedCustomButton,
		} as IToolInvocation, countTokens, noProgress, CancellationToken.None);
	}

	function isSeparator(action: ToolConfirmationAction): action is Separator {
		return action instanceof Separator;
	}

	/**
	 * Helper to assert that a command should be auto-approved (no confirmation required)
	 */
	function assertAutoApproved(preparedInvocation: IPreparedToolInvocation | undefined) {
		ok(preparedInvocation, 'Expected prepared invocation to be defined');
		ok(!preparedInvocation.confirmationMessages, 'Expected no confirmation messages for auto-approved command');
	}

	/**
	 * Helper to assert that a command requires confirmation
	 */
	function assertConfirmationRequired(preparedInvocation: IPreparedToolInvocation | undefined, expectedTitle?: string) {
		ok(preparedInvocation, 'Expected prepared invocation to be defined');
		ok(preparedInvocation.confirmationMessages, 'Expected confirmation messages for non-approved command');
		if (expectedTitle) {
			strictEqual(preparedInvocation.confirmationMessages!.title, expectedTitle);
		}
	}

	function createChatModeInfo(permissionLevel: ChatPermissionLevel): IChatRequestModeInfo {
		return {
			kind: undefined,
			isBuiltin: true,
			modeInstructions: undefined,
			telemetryModeId: 'agent',
			applyCodeBlockSuggestionId: undefined,
			permissionLevel,
		};
	}

	function createChatModelWithRequest(sessionResource: URI, modeInfo?: IChatRequestModeInfo, requestId?: string): ChatModel {
		const model = store.add(instantiationService.createInstance(ChatModel, undefined, { initialLocation: ChatAgentLocation.Chat, canUseTools: true }));
		const text = 'retry';
		model.addRequest({ text, parts: [new ChatRequestTextPart(new OffsetRange(0, text.length), new Range(1, text.length, 1, text.length), text)] }, { variables: [] }, 0, modeInfo, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, requestId);
		chatSessions.set(sessionResource.toString(), model);
		return model;
	}

	type AutomaticSandboxRetryKindForTest = 'unsandboxed' | 'allowNetwork';

	function confirmAutomaticSandboxRetry(tool: RunInTerminalTool, retryKind: AutomaticSandboxRetryKindForTest, sessionResource: URI | undefined, command: string, shell: string, blockedDomains: string[] | undefined): Promise<boolean> {
		return (tool as unknown as Record<string, (retryKind: AutomaticSandboxRetryKindForTest, sessionResource: URI | undefined, command: string, shell: string, blockedDomains: string[] | undefined, riskAssessment: { toolId: string; parameters: unknown } | undefined, token: CancellationToken) => Promise<boolean>>)['_confirmAutomaticSandboxRetry'](retryKind, sessionResource, command, shell, blockedDomains, undefined, CancellationToken.None);
	}

	function confirmAutomaticUnsandboxRetry(tool: RunInTerminalTool, sessionResource: URI | undefined, command: string, shell: string, blockedDomains: string[] | undefined): Promise<boolean> {
		return confirmAutomaticSandboxRetry(tool, 'unsandboxed', sessionResource, command, shell, blockedDomains);
	}

	function confirmAutomaticAllowNetworkRetry(tool: RunInTerminalTool, sessionResource: URI | undefined, command: string, shell: string, blockedDomains: string[] | undefined): Promise<boolean> {
		return confirmAutomaticSandboxRetry(tool, 'allowNetwork', sessionResource, command, shell, blockedDomains);
	}

	async function assertAutomaticUnsandboxRetryElicitation(tool: RunInTerminalTool, sessionResource: URI, command: string, shell: string, blockedDomains: string[] | undefined): Promise<void> {
		const model = createChatModelWithRequest(sessionResource);
		const shouldRetry = confirmAutomaticUnsandboxRetry(tool, sessionResource, command, shell, blockedDomains);
		const request = model.getRequests().at(-1);
		const response = request?.response;
		ok(response, 'Expected chat request with response');
		const elicitation = response.response.value.find(part => part.kind === 'elicitation2');
		ok(elicitation?.kind === 'elicitation2', 'Expected automatic unsandbox retry elicitation');
		const reject = elicitation.reject;
		ok(reject, 'Expected automatic unsandbox retry elicitation to have a reject action');

		await reject();
		strictEqual(await shouldRetry, false);
	}

	async function assertAutomaticAllowNetworkRetryElicitation(tool: RunInTerminalTool, sessionResource: URI, command: string, shell: string, blockedDomains: string[] | undefined, expectedTitle: string): Promise<void> {
		const model = createChatModelWithRequest(sessionResource);
		const shouldRetry = confirmAutomaticAllowNetworkRetry(tool, sessionResource, command, shell, blockedDomains);
		const request = model.getRequests().at(-1);
		const response = request?.response;
		ok(response, 'Expected chat request with response');
		const elicitation = response.response.value.find(part => part.kind === 'elicitation2');
		ok(elicitation?.kind === 'elicitation2', 'Expected automatic allow-network retry elicitation');
		const title = elicitation.title;
		ok(typeof title !== 'string', 'Expected automatic allow-network retry title to be markdown');
		strictEqual(title.value, expectedTitle);
		const reject = elicitation.reject;
		ok(reject, 'Expected automatic allow-network retry elicitation to have a reject action');

		await reject();
		strictEqual(await shouldRetry, false);
	}

	function getAutomaticSandboxRetryTitle(tool: RunInTerminalTool, retryKind: AutomaticSandboxRetryKindForTest, shellType: string, blockedDomains: string[] | undefined): IMarkdownString {
		return (tool as unknown as Record<string, (retryKind: AutomaticSandboxRetryKindForTest, shellType: string, blockedDomains: string[] | undefined) => IMarkdownString>)['_getAutomaticSandboxRetryTitle'](retryKind, shellType, blockedDomains);
	}

	function getAutomaticUnsandboxRetryTitle(tool: RunInTerminalTool, shellType: string, blockedDomains: string[] | undefined): IMarkdownString {
		return getAutomaticSandboxRetryTitle(tool, 'unsandboxed', shellType, blockedDomains);
	}

	function getAutomaticAllowNetworkRetryTitle(tool: RunInTerminalTool, shellType: string, blockedDomains: string[] | undefined): IMarkdownString {
		return getAutomaticSandboxRetryTitle(tool, 'allowNetwork', shellType, blockedDomains);
	}

	suite('sandbox invocation messaging', () => {
		test('should instruct models to use $TMPDIR instead of /tmp when sandboxed', async () => {
			sandboxEnabled = true;

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);

			ok(toolData.modelDescription?.includes('Use $TMPDIR for temporary files'), 'Expected sandboxed tool description to require $TMPDIR usage');
			ok(toolData.modelDescription?.includes('/tmp may not be writable'), 'Expected sandboxed tool description to discourage /tmp usage');
		});

		test('should include sandbox escalation requests in schema when sandbox is enabled', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, true);
			sandboxEnabled = true;

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);
			const properties = toolData.inputSchema?.properties as Record<string, object> | undefined;
			const requestUnsandboxedExecutionProperty = properties?.['requestUnsandboxedExecution'] as { description?: string } | undefined;
			const requestUnsandboxedExecutionReasonProperty = properties?.['requestUnsandboxedExecutionReason'] as { description?: string } | undefined;
			const requestAllowNetworkProperty = properties?.['requestAllowNetwork'] as { description?: string } | undefined;
			const requestAllowNetworkReasonProperty = properties?.['requestAllowNetworkReason'] as { description?: string } | undefined;
			const requestFileValidationCheckProperty = properties?.['requestFileValidationCheck'] as { description?: string; type?: string; items?: { type?: string } } | undefined;
			const requestFileValidationCheckReasonProperty = properties?.['requestFileValidationCheckReason'] as { description?: string } | undefined;

			ok(properties?.['requestUnsandboxedExecution'], 'Expected requestUnsandboxedExecution in schema when sandbox is enabled');
			ok(properties?.['requestUnsandboxedExecutionReason'], 'Expected requestUnsandboxedExecutionReason in schema when sandbox is enabled');
			ok(properties?.['requestAllowNetwork'], 'Expected requestAllowNetwork in schema when sandbox is enabled');
			ok(properties?.['requestAllowNetworkReason'], 'Expected requestAllowNetworkReason in schema when sandbox is enabled');
			ok(properties?.['requestFileValidationCheck'], 'Expected requestFileValidationCheck in schema when sandbox is enabled');
			ok(properties?.['requestFileValidationCheckReason'], 'Expected requestFileValidationCheckReason in schema when sandbox is enabled');
			ok(requestUnsandboxedExecutionProperty?.description?.includes('Only set this when the command clearly needs unsandboxed access'), 'Expected schema description to require a clear need for unsandboxed access');
			ok(requestUnsandboxedExecutionReasonProperty?.description?.includes('why this command must run outside the terminal sandbox'), 'Expected reason schema description to require concrete sandbox justification');
			ok(requestAllowNetworkProperty?.description?.includes('remain in the terminal sandbox but run with unrestricted network access'), 'Expected network schema description to retain sandboxing');
			ok(requestAllowNetworkReasonProperty?.description?.includes('needs unrestricted network access'), 'Expected network reason schema description to request justification');
			strictEqual(requestFileValidationCheckProperty?.type, 'array', 'Expected file validation schema to accept file paths');
			strictEqual(requestFileValidationCheckProperty?.items?.type, 'string', 'Expected file validation paths to be strings');
			ok(requestFileValidationCheckProperty?.description?.includes('before running the command'), 'Expected file validation schema description to describe pre-execution access checks');
			ok(requestFileValidationCheckReasonProperty?.description?.includes('these file paths'), 'Expected file validation reason schema description to request justification');
		});

		test('should omit unsandboxed execution requests from schema when unsandboxed commands are disabled', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, false);
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, true);
			sandboxEnabled = true;

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);
			const properties = toolData.inputSchema?.properties as Record<string, object> | undefined;

			ok(!properties?.['requestUnsandboxedExecution'], 'Expected no requestUnsandboxedExecution in schema when unsandboxed commands are disabled');
			ok(!properties?.['requestUnsandboxedExecutionReason'], 'Expected no requestUnsandboxedExecutionReason in schema when unsandboxed commands are disabled');
			ok(properties?.['requestAllowNetwork'], 'Expected requestAllowNetwork to remain in schema when per-command network access is enabled');
			ok(properties?.['requestAllowNetworkReason'], 'Expected requestAllowNetworkReason to remain in schema when per-command network access is enabled');
			ok(toolData.modelDescription?.includes('Running commands outside the sandbox is disabled'), 'Expected model description to explain that unsandboxed commands are disabled');
		});

		test('should not recommend allow-network requests in model description when per-command network access is disabled', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, false);
			sandboxEnabled = true;

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);
			const properties = toolData.inputSchema?.properties as Record<string, object> | undefined;

			ok(!properties?.['requestAllowNetwork'], 'Expected no requestAllowNetwork in schema when per-command network access is disabled');
			ok(!properties?.['requestAllowNetworkReason'], 'Expected no requestAllowNetworkReason in schema when per-command network access is disabled');
			ok(!toolData.modelDescription?.includes('requestAllowNetwork=true'), 'Expected model description not to recommend allow-network requests when per-command network access is disabled');
		});

		test('should not include requestUnsandboxedExecution in schema when sandbox is disabled', async () => {
			sandboxEnabled = false;

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);
			const properties = toolData.inputSchema?.properties as Record<string, object> | undefined;

			ok(!properties?.['allowToRunUnsandboxedCommands'], 'Expected no allowToRunUnsandboxedCommands when sandbox is disabled');
			ok(!properties?.['requestUnsandboxedExecution'], 'Expected no requestUnsandboxedExecution in schema when sandbox is disabled');
			ok(!properties?.['requestUnsandboxedExecutionReason'], 'Expected no requestUnsandboxedExecutionReason in schema when sandbox is disabled');
			ok(!properties?.['requestAllowNetwork'], 'Expected no requestAllowNetwork in schema when sandbox is disabled');
			ok(!properties?.['requestAllowNetworkReason'], 'Expected no requestAllowNetworkReason in schema when sandbox is disabled');
			ok(!properties?.['requestFileValidationCheck'], 'Expected no requestFileValidationCheck when sandbox is disabled');
			ok(!properties?.['requestFileValidationCheckReason'], 'Expected no requestFileValidationCheckReason when sandbox is disabled');
		});

		test('should reflect sandbox setting changes in tool data', async () => {
			sandboxEnabled = false;

			const toolDataBefore = await instantiationService.invokeFunction(createRunInTerminalToolData);
			const propertiesBefore = toolDataBefore.inputSchema?.properties as Record<string, object> | undefined;
			ok(!propertiesBefore?.['requestUnsandboxedExecution'], 'Expected no requestUnsandboxedExecution before enabling sandbox');

			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};

			const toolDataAfter = await instantiationService.invokeFunction(createRunInTerminalToolData);
			const propertiesAfter = toolDataAfter.inputSchema?.properties as Record<string, object> | undefined;
			ok(propertiesAfter?.['requestUnsandboxedExecution'], 'Expected requestUnsandboxedExecution after enabling sandbox');
			ok(toolDataAfter.modelDescription?.includes('Sandboxing:'), 'Expected sandbox instructions in description after enabling sandbox');
		});

		test('should show confirmation to install missing sandbox dependencies when prereq check fails', async () => {
			sandboxEnabled = false;
			sandboxPrereqResult = {
				enabled: false,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: TerminalSandboxPrerequisiteCheck.Dependencies,
				missingDependencies: ['bubblewrap'],
				canInstallMissingDependencies: true,
			};

			const result = await executeToolTest({
				command: 'echo hello',
				explanation: 'Print hello',
				goal: 'Print hello'
			});

			// The tool should return confirmation messages for the user
			ok(result, 'Expected prepared invocation to be defined');
			ok(result?.confirmationMessages, 'Expected confirmationMessages when deps are missing');
			ok(result?.confirmationMessages?.customOptions?.length === 2, 'Expected two custom options');
			// missingDependencies should be in toolSpecificData so invoke can handle it
			strictEqual((result?.toolSpecificData as IChatTerminalToolInvocationData | undefined)?.missingSandboxDependencies?.length, 1);
		});

		test('should request manual installation when no supported package manager is available', async () => {
			sandboxEnabled = false;
			sandboxPrereqResult = {
				enabled: false,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: TerminalSandboxPrerequisiteCheck.Dependencies,
				missingDependencies: ['bubblewrap'],
				canInstallMissingDependencies: false,
			};

			const prepared = await executeToolTest({ command: 'echo hello' });
			const result = await invokeToolTest({ command: 'echo hello' });

			strictEqual(prepared?.confirmationMessages?.customOptions, undefined);
			ok((result.content[0] as { value?: string }).value?.includes('system package manager'));
			strictEqual(createTerminalCallCount, 0);
		});

		test('should automatically schedule AppArmor remediation without a repair prompt', async () => {
			setAutoApprove({ echo: true });
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: TerminalSandboxPrerequisiteCheck.Bubblewrap,
				remediations: [TerminalSandboxPreCheckRemediation.DisableUnprivilagedusernamespaceRestriction],
			};

			const result = await executeToolTest({ command: 'echo hello' });
			const terminalData = result?.toolSpecificData as IChatTerminalToolInvocationData | undefined;

			strictEqual(result?.confirmationMessages, undefined, 'Expected no repair confirmation');
			strictEqual(terminalData?.sandboxRemediations?.length, 1, 'Expected one repair option in terminal invocation data');
			strictEqual(terminalData?.missingSandboxDependencies, undefined, 'Should not classify unusable bubblewrap as missing');
		});

		test('should recheck bubblewrap after dependency installation and not execute when it remains unavailable', async () => {
			let forceRefreshCalled = false;
			terminalSandboxService.checkForSandboxingPrereqs = async forceRefresh => {
				if (forceRefresh) {
					forceRefreshCalled = true;
					return {
						enabled: true,
						sandboxConfigPath: '/tmp/sandbox.json',
						failedCheck: TerminalSandboxPrerequisiteCheck.Bubblewrap,
						remediations: [TerminalSandboxPreCheckRemediation.DisableUnprivilagedusernamespaceRestriction],
					};
				}
				return {
					enabled: true,
					sandboxConfigPath: '/tmp/sandbox.json',
					failedCheck: TerminalSandboxPrerequisiteCheck.Dependencies,
					missingDependencies: ['bubblewrap'],
					canInstallMissingDependencies: true,
				};
			};

			const result = await invokeToolTest({ command: 'echo hello' }, 'install');

			strictEqual(forceRefreshCalled, true, 'Expected dependency installation to force a new prerequisite check');
			strictEqual(createTerminalCallCount, 1, 'Expected only the installation terminal, not original command execution');
			ok((result.content[0] as { value?: string }).value?.includes('bubblewrap'), 'Expected result to identify the failed bubblewrap verification');
		});

		test('should suggest reloading and retrying if the issue persists after sandbox dependency installation', async () => {
			terminalSandboxService.checkForSandboxingPrereqs = async forceRefresh => forceRefresh
				? {
					enabled: true,
					sandboxConfigPath: '/tmp/sandbox.json',
					failedCheck: undefined,
				}
				: {
					enabled: true,
					sandboxConfigPath: '/tmp/sandbox.json',
					failedCheck: TerminalSandboxPrerequisiteCheck.Dependencies,
					missingDependencies: ['bubblewrap', 'socat'],
					canInstallMissingDependencies: true,
				};

			const result = await invokeToolTest({ command: 'echo hello' }, 'install');

			strictEqual(createTerminalCallCount, 1, 'Expected only the installation terminal, not original command execution');
			ok((result.content[0] as { value?: string }).value?.includes('If the issue persists, reload the window and try running the command again'), 'Expected conditional reload and retry guidance');
		});

		test('should automatically repair AppArmor, probe again, and execute', async () => {
			runInTerminalTool.disableProcessIdAssociation();
			// The mocked command finishes immediately; don't wait a real second per idle poll.
			setConfig(TerminalChatAgentToolsSettingId.IdlePollInterval, 1);
			let forceRefreshCalled = false;
			terminalSandboxService.checkForSandboxingPrereqs = async forceRefresh => {
				forceRefreshCalled ||= forceRefresh === true;
				return forceRefresh ? {
					enabled: true,
					sandboxConfigPath: '/tmp/sandbox.json',
					failedCheck: undefined,
				} : {
					enabled: true,
					sandboxConfigPath: '/tmp/sandbox.json',
					failedCheck: TerminalSandboxPrerequisiteCheck.Bubblewrap,
					remediations: [TerminalSandboxPreCheckRemediation.DisableUnprivilagedusernamespaceRestriction],
				};
			};
			let remediationCalled = false;
			terminalSandboxService.runSandboxRemediation = async () => {
				remediationCalled = true;
				return { exitCode: 0 };
			};

			const result = await invokeToolTest({ command: 'echo hello' });
			createdTerminalInstance.dispose();

			strictEqual(remediationCalled, true);
			strictEqual(forceRefreshCalled, true, 'Expected a probe after AppArmor remediation');
			strictEqual(createTerminalCallCount, 1, 'Expected the original command to execute');
			ok(result.content.length > 0);
		});

		test('should report sandboxing unsupported when bubblewrap repair execution fails or is indeterminate', async () => {
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: TerminalSandboxPrerequisiteCheck.Bubblewrap,
				remediations: [TerminalSandboxPreCheckRemediation.DisableUnprivilagedusernamespaceRestriction],
			};

			let previousMessage: string | undefined;
			for (const exitCode of [1, undefined] as const) {
				terminalSandboxService.runSandboxRemediation = async () => ({ exitCode });
				const result = await invokeToolTest({ command: 'echo hello' });

				strictEqual(createTerminalCallCount, 0, 'Expected the original command not to execute');
				const message = (result.content[0] as { value?: string }).value ?? '';
				ok(message.includes('Sandboxing is not supported in this environment'), 'Expected unsupported environment guidance after repair execution failure');
				ok(message.includes('chat.agent.sandbox.enabled'), 'Expected guidance to identify the sandbox setting');
				if (previousMessage !== undefined) {
					strictEqual(message, previousMessage, 'Expected the same message irrespective of the remediation exit code');
				}
				previousMessage = message;
				ok(typeof result.toolResultMessage !== 'string' && result.toolResultMessage?.value.includes('command:workbench.action.openSettings'), 'Expected a settings command link in the user-facing message');
			}
		});

		test('should not execute when bubblewrap is unusable and no supported remediation is available', async () => {
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: TerminalSandboxPrerequisiteCheck.Bubblewrap,
			};

			const result = await invokeToolTest({ command: 'echo hello' });

			strictEqual(createTerminalCallCount, 0, 'Expected no terminal execution for unusable bubblewrap');
			ok((result.content[0] as { value?: string }).value?.includes('Bubblewrap'), 'Expected a bubblewrap capability failure message');
		});

		test('should include allowed and denied network domains in model description', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, true);
			sandboxEnabled = true;
			terminalSandboxService.getResolvedNetworkDomains = () => ({
				allowedDomains: ['github.com', 'npmjs.org'],
				deniedDomains: ['evil.com'],
			});

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);

			ok(toolData.modelDescription?.includes('github.com, npmjs.org'), 'Expected allowed domains in description');
			ok(toolData.modelDescription?.includes('evil.com'), 'Expected denied domains in description');
			ok(toolData.modelDescription?.includes('requestAllowNetwork=true'), 'Expected model description to recommend network-enabled sandbox execution first');
			ok(toolData.modelDescription?.includes('reactively after a network failure'), 'Expected model description to allow reactive allow-network requests after a sandbox network failure');
			ok(toolData.modelDescription?.includes('HTTP code 403'), 'Expected model description to contain HTTP code 403 as evidence of blocked network access');
		});

		test('should exclude denied domains from effective allowed list', async () => {
			sandboxEnabled = true;
			terminalSandboxService.getResolvedNetworkDomains = () => ({
				allowedDomains: ['github.com', 'evil.com', 'npmjs.org'],
				deniedDomains: ['evil.com'],
			});

			const toolData = await instantiationService.invokeFunction(createRunInTerminalToolData);

			ok(toolData.modelDescription?.includes('github.com, npmjs.org'), 'Expected effective allowed list without denied domain');
			ok(!toolData.modelDescription?.includes('accessible in the sandbox (all other network access is blocked): github.com, evil.com'), 'Expected denied domain removed from allowed list');
		});

		test('should use sandbox labels when command is sandbox wrapped', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/vscode-sandbox-settings.json',
				failedCheck: undefined,
			};
			terminalSandboxService.wrapCommand = async (command: string) => ({
				command: `sandbox-runtime ${command}`,
				isSandboxWrapped: true,
			});

			const preparedInvocation = await executeToolTest({ command: 'echo hello' });

			ok(preparedInvocation, 'Expected prepared invocation to be defined');
			strictEqual((preparedInvocation.invocationMessage as IMarkdownString).value, 'Running `echo hello` in sandbox');

			const terminalData = preparedInvocation.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.commandLine.isSandboxWrapped, true);
		});

		test('should enable sandboxing when chat permission level is default', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/vscode-sandbox-settings.json',
				failedCheck: undefined,
			};
			const sessionResource = LocalChatSessionUri.forSession('sandbox-default-permission-session');
			instantiationService.stub(IChatWidgetService, {
				getWidgetBySessionResource: (() => ({ input: { currentModeInfo: { permissionLevel: ChatPermissionLevel.Default } } })) as unknown as IChatWidgetService['getWidgetBySessionResource'],
				lastFocusedWidget: undefined,
			});
			const defaultPermissionTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));

			const preparedInvocation = await defaultPermissionTool.prepareToolInvocation({
				parameters: {
					command: 'echo hello',
					explanation: 'Print hello',
					goal: 'Print hello',
					mode: 'sync',
				} as IRunInTerminalInputParams,
				chatSessionResource: sessionResource,
			} as IToolInvocationPreparationContext, CancellationToken.None);

			const terminalData = preparedInvocation!.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.commandLine.isSandboxWrapped, true);
			strictEqual((preparedInvocation!.invocationMessage as IMarkdownString).value, 'Running `echo hello` in sandbox');
		});

		test('should disable sandboxing when chat permission level is elevated', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/vscode-sandbox-settings.json',
				failedCheck: undefined,
			};

			const originalWrapCommand = terminalSandboxService.wrapCommand.bind(terminalSandboxService);
			for (const permissionLevel of [ChatPermissionLevel.AutoApprove, ChatPermissionLevel.Autopilot]) {
				let wrapCalls = 0;
				terminalSandboxService.wrapCommand = async (...args) => {
					wrapCalls++;
					return originalWrapCommand(...args);
				};

				const sessionResource = LocalChatSessionUri.forSession(`sandbox-${permissionLevel}-permission-session`);
				instantiationService.stub(IChatWidgetService, {
					getWidgetBySessionResource: (() => ({ input: { currentModeInfo: { permissionLevel } } })) as unknown as IChatWidgetService['getWidgetBySessionResource'],
					lastFocusedWidget: undefined,
				});
				const elevatedPermissionTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));

				const preparedInvocation = await elevatedPermissionTool.prepareToolInvocation({
					parameters: {
						command: 'echo hello',
						explanation: 'Print hello',
						goal: 'Print hello',
						mode: 'sync',
					} as IRunInTerminalInputParams,
					chatSessionResource: sessionResource,
				} as IToolInvocationPreparationContext, CancellationToken.None);

				const terminalData = preparedInvocation!.toolSpecificData as IChatTerminalToolInvocationData;
				strictEqual(terminalData.commandLine.isSandboxWrapped, false, `Expected no sandbox wrapping for ${permissionLevel}`);
				strictEqual(terminalData.requestUnsandboxedExecution, false, `Expected no unsandbox confirmation for ${permissionLevel}`);
				strictEqual((preparedInvocation!.invocationMessage as IMarkdownString).value, 'Running `echo hello`');
				strictEqual(wrapCalls, 0, `Expected sandbox wrapping to be skipped for ${permissionLevel}`);
				terminalSandboxService.wrapCommand = originalWrapCommand;
			}
		});

		test('should use request permission level before current widget permission level', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/vscode-sandbox-settings.json',
				failedCheck: undefined,
			};

			const sessionResource = LocalChatSessionUri.forSession('sandbox-request-permission-session');
			const requestId = 'sandbox-request-permission-request';
			createChatModelWithRequest(sessionResource, createChatModeInfo(ChatPermissionLevel.AutoApprove), requestId);
			instantiationService.stub(IChatWidgetService, {
				getWidgetBySessionResource: (() => ({ input: { currentModeInfo: { permissionLevel: ChatPermissionLevel.Default } } })) as unknown as IChatWidgetService['getWidgetBySessionResource'],
				lastFocusedWidget: undefined,
			});
			const requestPermissionTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));

			const preparedInvocation = await requestPermissionTool.prepareToolInvocation({
				parameters: {
					command: 'echo hello',
					explanation: 'Print hello',
					goal: 'Print hello',
					mode: 'sync',
				} as IRunInTerminalInputParams,
				chatSessionResource: sessionResource,
				chatRequestId: requestId,
			} as IToolInvocationPreparationContext, CancellationToken.None);

			const terminalData = preparedInvocation!.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.commandLine.isSandboxWrapped, false);
			strictEqual((preparedInvocation!.invocationMessage as IMarkdownString).value, 'Running `echo hello`');
		});

		test('should not show sandbox wrapper in chat when sandboxed async command is detached', async () => {
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);
			setConfig(TerminalChatAgentToolsSettingId.DetachBackgroundProcesses, true);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/vscode-sandbox-settings.json',
				failedCheck: undefined,
			};
			terminalSandboxService.wrapCommand = async (command: string) => ({
				command: `sandbox-runtime ${command}`,
				isSandboxWrapped: true,
			});

			const preparedInvocation = await executeToolTest({ command: 'echo hello', mode: 'async' });

			ok(preparedInvocation, 'Expected prepared invocation to be defined');
			strictEqual((preparedInvocation.invocationMessage as IMarkdownString).value, 'Running `echo hello` in sandbox');

			const terminalData = preparedInvocation.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.commandLine.forDisplay, 'echo hello');
			strictEqual(terminalData.commandLine.toolEdited, 'nohup sandbox-runtime echo hello & disown');
		});
	});

	suite('automatic sandbox retry', () => {
		const baseRetryOptions = {
			allowUnsandboxedCommands: true,
			didSandboxWrapCommand: true,
			requestUnsandboxedExecution: false,
			isPersistentSession: false,
			isBackgroundExecution: false,
			didTimeout: false,
			exitCode: 1,
			output: '/bin/bash: /workspace/out.txt: Operation not permitted',
		};
		const baseAllowNetworkRetryOptions = {
			retryWithAllowNetworkRequests: true,
			didSandboxWrapCommand: true,
			requestUnsandboxedExecution: false,
			requestAllowNetwork: false,
			isPersistentSession: false,
			isBackgroundExecution: false,
			didTimeout: false,
			exitCode: 1,
			output: 'connect: Operation not permitted',
		};

		test('should retry completed foreground sandbox commands when output indicates sandbox block', () => {
			strictEqual(shouldAutomaticallyRetryUnsandboxed(baseRetryOptions), true);
		});

		test('should detect bubblewrap host restrictions across wrapped output lines', () => {
			strictEqual(outputLooksBubblewrapHostRestricted('bwrap: No permissions to create new\nnamespace'), true);
			strictEqual(outputLooksBubblewrapHostRestricted('bwrap: failed to bind mount'), false);
		});

		test('should direct the user to disable sandboxing when bubblewrap is restricted by the host', () => {
			const result = runInTerminalTool.getBubblewrapHostRestrictedResult();
			const message = (result.content[0] as { value?: string }).value;

			ok(message?.includes(AgentSandboxSettingId.AgentSandboxEnabled));
			ok(message?.includes('Sandboxing can be disabled by setting'));
			strictEqual(result.toolResultMessage, message);
		});

		test('should not retry when unsandboxed commands are disabled', () => {
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				allowUnsandboxedCommands: false,
			}), false);
		});

		test('should not retry when the command is already unsandboxed', () => {
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				requestUnsandboxedExecution: true,
			}), false);
		});

		test('should not automatically retry outside the sandbox for apparent network failures', () => {
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				output: 'connect: Operation not permitted',
			}), false);
		});

		test('should retry in the sandbox by allowing network for apparent network failures', () => {
			strictEqual(shouldAutomaticallyRetryAllowNetworkInSandboxed(baseAllowNetworkRetryOptions), true);
		});

		test('should not retry with allow-network when disabled or already requested', () => {
			strictEqual(shouldAutomaticallyRetryAllowNetworkInSandboxed({
				...baseAllowNetworkRetryOptions,
				retryWithAllowNetworkRequests: false,
			}), false);
			strictEqual(shouldAutomaticallyRetryAllowNetworkInSandboxed({
				...baseAllowNetworkRetryOptions,
				requestAllowNetwork: true,
			}), false);
			strictEqual(shouldAutomaticallyRetryAllowNetworkInSandboxed({
				...baseAllowNetworkRetryOptions,
				requestUnsandboxedExecution: true,
			}), false);
			strictEqual(shouldAutomaticallyRetryAllowNetworkInSandboxed({
				...baseAllowNetworkRetryOptions,
				output: 'regular command failure',
			}), false);
		});

		test('should not retry background, timed-out, successful, or non-sandbox-blocked results', () => {
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				isBackgroundExecution: true,
			}), false);
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				didTimeout: true,
			}), false);
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				exitCode: 0,
			}), false);
			strictEqual(shouldAutomaticallyRetryUnsandboxed({
				...baseRetryOptions,
				output: 'regular command failure',
			}), false);
		});

		test('should show retry elicitation when prepared invocation was auto-approved', async () => {
			setAutoApprove({ echo: true });
			const sessionResource = LocalChatSessionUri.forSession('auto-retry-auto-approved-session');

			const preparedInvocation = await executeToolTest({ command: 'echo hello' });
			assertAutoApproved(preparedInvocation);

			await assertAutomaticUnsandboxRetryElicitation(runInTerminalTool, sessionResource, 'echo hello', 'bash', undefined);
		});

		test('should auto-retry without elicitation when session is in auto-approve permission level', async () => {
			const sessionResource = LocalChatSessionUri.forSession('auto-retry-approval-session');
			instantiationService.stub(IChatWidgetService, {
				getWidgetBySessionResource: (() => ({ input: { currentModeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove } } })) as unknown as IChatWidgetService['getWidgetBySessionResource'],
				lastFocusedWidget: undefined,
			});
			const autoApproveRunInTerminalTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));
			const preparedInvocation = await autoApproveRunInTerminalTool.prepareToolInvocation({
				parameters: {
					command: 'rm dangerous-file.txt',
					explanation: 'Remove a file',
					goal: 'Remove a file',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams,
				chatSessionResource: sessionResource,
			} as IToolInvocationPreparationContext, CancellationToken.None);

			assertAutoApproved(preparedInvocation);

			const model = createChatModelWithRequest(sessionResource);
			const shouldRetry = await confirmAutomaticUnsandboxRetry(autoApproveRunInTerminalTool, sessionResource, 'rm dangerous-file.txt', 'bash', undefined);
			strictEqual(shouldRetry, true, 'Expected auto-approve session to retry without prompting');
			const elicitation = model.getRequests().at(-1)?.response?.response.value.find(part => part.kind === 'elicitation2');
			ok(!elicitation, 'Expected no elicitation in auto-approve session');
		});

		test('should show retry elicitation when prepared invocation required confirmation', async () => {
			setAutoApprove({});

			const preparedInvocation = await executeToolTest({ command: 'rm dangerous-file.txt' });
			assertConfirmationRequired(preparedInvocation);

			await assertAutomaticUnsandboxRetryElicitation(runInTerminalTool, LocalChatSessionUri.forSession('auto-retry-confirmation-required-session'), 'rm dangerous-file.txt', 'bash', undefined);
		});

		test('should use retry confirmation title without sandbox link', () => {
			const title = getAutomaticUnsandboxRetryTitle(runInTerminalTool, 'bash', undefined);

			strictEqual(title.value, 'Run `bash` command outside the sandbox?');
		});

		test('should use retry confirmation title without sandbox link for blocked domains', () => {
			const title = getAutomaticUnsandboxRetryTitle(runInTerminalTool, 'bash', ['example.com']);

			strictEqual(title.value, 'Run `bash` command outside the sandbox to access `example.com`?');
		});

		test('should use allow-network retry confirmation title without sandbox link', () => {
			const title = getAutomaticAllowNetworkRetryTitle(runInTerminalTool, 'bash', undefined);

			strictEqual(title.value, 'Retry `bash` command in the sandbox by allowing network access?');
		});

		test('should use allow-network retry confirmation title without sandbox link for blocked domains', () => {
			const title = getAutomaticAllowNetworkRetryTitle(runInTerminalTool, 'bash', ['example.com']);

			strictEqual(title.value, 'Retry `bash` command in the sandbox by allowing network access to `example.com`?');
		});

		test('should show allow-network retry elicitation with sandbox-preserving title', async () => {
			await assertAutomaticAllowNetworkRetryElicitation(
				runInTerminalTool,
				LocalChatSessionUri.forSession('auto-retry-allow-network-session'),
				'curl https://example.com',
				'bash',
				undefined,
				'Retry `bash` command in the sandbox by allowing network access?'
			);
		});

		test('should show retry elicitation when sandbox force-approved command would otherwise require confirmation', async () => {
			setAutoApprove({});
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/vscode-sandbox-settings.json',
				failedCheck: undefined,
			};

			const preparedInvocation = await executeToolTest({ command: 'rm dangerous-file.txt' });

			assertAutoApproved(preparedInvocation);
			const terminalData = preparedInvocation!.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.commandLine.isSandboxWrapped, true);

			await assertAutomaticUnsandboxRetryElicitation(runInTerminalTool, LocalChatSessionUri.forSession('auto-retry-sandbox-force-approved-session'), 'rm dangerous-file.txt', 'bash', undefined);
		});

	});

	suite('default auto-approve rules', () => {
		const defaults = terminalChatAgentToolsConfiguration[TerminalChatAgentToolsSettingId.AutoApprove].default as Record<string, boolean | { approve: boolean; matchCommandLine?: boolean }>;

		suiteSetup(() => {
			// Sanity check on entries to make sure that the defaults are actually pulled in
			ok(Object.keys(defaults).length > 50);
		});
		setup(() => {
			setAutoApprove(defaults);
		});

		const autoApprovedTestCases = [
			// Safe commands
			'echo abc',
			'echo "abc"',
			'echo \'abc\'',
			'ls -la',
			'dir',
			'pwd',
			'cat file.txt',
			'head -n 10 file.txt',
			'tail -f log.txt',
			'findstr pattern file.txt',
			'wc -l file.txt',
			'tr a-z A-Z',
			'cut -d: -f1',
			'cmp file1 file2',
			'which node',
			'basename /path/to/file',
			'dirname /path/to/file',
			'realpath .',
			'readlink symlink',
			'stat file.txt',
			'file document.pdf',
			'du -sh folder',
			'df -h',
			'sleep 5',
			'cd /home/user',
			'nl -ba path/to/file.txt',

			// Safe git sub-commands
			'git status',
			'git log --oneline',
			'git show HEAD',
			'git show --format=%B HEAD',
			'git show --output-format=text HEAD',
			'git diff main',
			'git grep "TODO"',

			// PowerShell commands
			'Get-ChildItem',
			'Get-Date',
			'Get-Random',
			'Get-Location',
			'Set-Location C:\\Users\\test',
			'Write-Host "Hello"',
			'Write-Output "Test"',
			'Out-String',
			'Split-Path C:\\Users\\test',
			'Join-Path C:\\Users test',
			'Start-Sleep 2',

			// Explicit PowerShell cmdlets
			'Select-Object Name',
			'Measure-Object Length',
			'Compare-Object $a $b',
			'Format-Table',
			'Sort-Object Name',

			// Commands with acceptable arguments
			'column data.txt',
			'date +%Y-%m-%d',
			'find . -name "*.txt"',
			'grep pattern file.txt',
			'rg pattern file.txt',
			'rg --json pattern .',
			'rg -i --color=never "TODO" src/',
			'sed "s/foo/bar/g"',
			'sed -n "1,10p" file.txt',
			'sed -n \'45,80p\' /foo/bar/Example.java',
			'sed -n \'45,80p\' extensions/markdown-language-features/src/test/copyFile.test.ts',
			'sort file.txt',
			'tree directory',

			// od
			'od somefile',
			'od -A x somefile',

			// xxd
			'xxd',
			'xxd somefile',
			'xxd -l100 somefile',
			'xxd -r somefile',
			'xxd -rp somefile',

			// docker readonly sub-commands
			'docker ps',
			'docker ps -a',
			'docker images',
			'docker info',
			'docker version',
			'docker inspect mycontainer',
			'docker logs mycontainer',
			'docker top mycontainer',
			'docker stats',
			'docker port mycontainer',
			'docker diff mycontainer',
			'docker search nginx',
			'docker events',
			'docker container ls',
			'docker container ps',
			'docker container inspect mycontainer',
			'docker image ls',
			'docker image history myimage',
			'docker image inspect myimage',
			'docker network ls',
			'docker network inspect mynetwork',
			'docker volume ls',
			'docker volume inspect myvolume',
			'docker context ls',
			'docker context inspect mycontext',
			'docker context show',
			'docker system df',
			'docker system info',
			'docker compose ps',
			'docker compose ls',
			'docker compose top',
			'docker compose logs',
			'docker compose images',
			'docker compose config',
			'docker compose version',
			'docker compose port',
			'docker compose events',
		];
		const confirmationRequiredTestCases = [
			// git log file output
			'git log --output=log.txt',

			// git diff file output
			'git diff --output=changes.diff HEAD',
			'git diff --output changes.diff HEAD',
			'git diff --stat --output=changes.diff HEAD',
			'git --no-pager -C repo diff --output changes.diff HEAD',
			'git diff --out\\put=changes.diff HEAD',
			'git diff --out"put"=changes.diff HEAD',

			// git show file output
			'git show --format=%B --output=message.txt HEAD',
			'git show --output message.txt HEAD',

			// git grep external pagers
			'git grep -Osh -e TODO',
			'git grep --open-files-in-pager=sh -e TODO',
			'git --no-pager -C repo grep --"op=sh" -e TODO',

			// Dangerous file operations
			'rm README.md',
			'rmdir folder',
			'del file.txt',
			'Remove-Item file.txt',
			'ri file.txt',
			'rd folder',
			'erase file.txt',
			'dd if=/dev/zero of=file',

			// Process management
			'kill 1234',
			'ps aux',
			'top',
			'Stop-Process -Id 1234',
			'spps notepad',
			'taskkill /f /im notepad.exe',
			'taskkill.exe /f /im cmd.exe',

			// Web requests
			'curl https://example.com',
			'wget https://example.com/file',
			'Invoke-RestMethod https://api.example.com',
			'Invoke-WebRequest https://example.com',
			'irm https://example.com',
			'iwr https://example.com',

			// File permissions
			'chmod 755 file.sh',
			'chown user:group file.txt',
			'Set-ItemProperty file.txt IsReadOnly $true',
			'sp file.txt IsReadOnly $true',
			'Set-Acl file.txt $acl',

			// Command execution
			'jq \'.name\' file.json',
			'xargs rm',
			'eval "echo hello"',
			'Invoke-Expression "Get-Date"',
			'iex "Write-Host test"',

			// Arbitrary PowerShell cmdlets must not be approved by verb alone
			'Select-Custom',
			'Measure-Command',
			'Compare-Custom',
			'Format-Hex',
			'Sort-Custom',

			// Commands with dangerous arguments
			'column -c 10000 file.txt',
			'date --set="2023-01-01"',
			'find . -delete',
			'find . -exec rm {} \\;',
			'find . -execdir rm {} \\;',
			'find . -fprint output.txt',
			'rg --pre cat pattern .',
			'rg --hostname-bin hostname pattern .',
			'sed --in-place "s/foo/bar/" file.txt',
			'sed -e "s/a/b/" file.txt',
			'sed -f script.sed file.txt',
			'sed --expression "s/a/b/" file.txt',
			'sed --file script.sed file.txt',
			'sed "s/foo/bar/e" file.txt',
			'sed "s/foo/bar/w output.txt" file.txt',
			'sed ";W output.txt" file.txt',
			'sort -o /etc/passwd file.txt',
			'sort -S 100G file.txt',
			'tree -o output.txt',

			// Transient environment variables
			'ls="test" curl https://api.example.com',
			'API_KEY=secret curl https://api.example.com',
			'HTTP_PROXY=proxy:8080 wget https://example.com',
			'VAR1=value1 VAR2=value2 echo test',
			'A=1 B=2 C=3 ./script.sh',

			// xxd with outfile or ambiguous args
			'xxd infile outfile',
			'xxd -l 100 somefile',

			// docker write/execute sub-commands
			'docker run nginx',
			'docker exec mycontainer bash',
			'docker rm mycontainer',
			'docker rmi myimage',
			'docker build .',
			'docker push myimage',
			'docker pull nginx',
			'docker compose up',
			'docker compose down',
		];

		suite.skip('auto approved', () => {
			for (const command of autoApprovedTestCases) {
				test(command.replaceAll('\n', '\\n'), async () => {
					assertAutoApproved(await executeToolTest({ command }));
				});
			}
		});
		suite('confirmation required', () => {
			for (const command of confirmationRequiredTestCases) {
				test(command.replaceAll('\n', '\\n'), async () => {
					assertConfirmationRequired(await executeToolTest({ command }));
				});
			}
		});
	});

	suite('retry outside sandbox', () => {
		test('should mention denied domains when sandbox denies network access explicitly', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);
			terminalSandboxService.wrapCommand = async (command: string) => ({
				command: `unsandboxed:${command}`,
				isSandboxWrapped: false,
				requiresUnsandboxConfirmation: true,
				blockedDomains: ['evil.com'],
				deniedDomains: ['evil.com'],
			});

			const result = await executeToolTest({ command: 'curl https://evil.com' });

			assertConfirmationRequired(result, 'Run `bash` command outside the [sandbox](https://aka.ms/vscode-sandboxing) to access `evil.com`?');
			const confirmationMessage = result?.confirmationMessages?.message;
			ok(confirmationMessage && typeof confirmationMessage !== 'string');
			if (!confirmationMessage || typeof confirmationMessage === 'string') {
				throw new Error('Expected markdown confirmation message');
			}
			ok(confirmationMessage.value.includes('Reason for leaving the sandbox: This command accesses evil.com, which is blocked by chat.agent.sandbox.network.deniedDomains.'));
		});

		test('should force confirmation for explicit sandboxed allow-network requests', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, true);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			terminalSandboxService.wrapCommand = async (command: string, _requestUnsandboxedExecution?: boolean, _shell?: string, _cwd?: URI, _details?: readonly ITerminalSandboxCommand[], requestAllowNetwork?: boolean) => ({
				command: requestAllowNetwork ? `network-sandbox:${command}` : `sandbox:${command}`,
				isSandboxWrapped: true,
				requiresAllowNetworkConfirmation: requestAllowNetwork ? true : undefined,
			});

			const result = await executeToolTest({
				requestAllowNetwork: true,
				requestAllowNetworkReason: 'Needs registry access while remaining sandboxed',
			});

			assertConfirmationRequired(result, 'Allow bash command to access the network?');
			const terminalData = result?.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.requestAllowNetwork, true);
			strictEqual(terminalData.requestAllowNetworkReason, 'Needs registry access while remaining sandboxed');
			strictEqual(terminalData.commandLine.toolEdited, 'network-sandbox:echo hello');
			const confirmationMessage = result?.confirmationMessages?.message;
			ok(confirmationMessage && typeof confirmationMessage !== 'string');
			if (!confirmationMessage || typeof confirmationMessage === 'string') {
				throw new Error('Expected markdown confirmation message');
			}
			ok(confirmationMessage.value.includes('Reason for allowing unrestricted network access in the sandbox: Needs registry access while remaining sandboxed'));
		});

		test('should use allow-network confirmation for blocked domains selected before execution', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, true);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			terminalSandboxService.wrapCommand = async (command: string) => ({
				command: `network-sandbox:${command}`,
				isSandboxWrapped: true,
				requiresAllowNetworkConfirmation: true,
				blockedDomains: ['evil.com'],
				deniedDomains: ['evil.com'],
			});

			const result = await executeToolTest({ command: 'curl https://evil.com' });

			assertConfirmationRequired(result, 'Allow bash command to access the network?');
			const terminalData = result?.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.requestAllowNetwork, true);
			strictEqual(terminalData.requestUnsandboxedExecution, false);
			const confirmationMessage = result?.confirmationMessages?.message;
			ok(confirmationMessage && typeof confirmationMessage !== 'string');
			if (!confirmationMessage || typeof confirmationMessage === 'string') {
				throw new Error('Expected markdown confirmation message');
			}
			ok(confirmationMessage.value.includes('Reason for allowing unrestricted network access in the sandbox: This command accesses evil.com, which is blocked by chat.agent.sandbox.network.deniedDomains.'));
		});

		test('should reject explicit allow-network requests when per-command network access is disabled', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests, false);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};

			const prepared = await executeToolTest({ requestAllowNetwork: true, requestAllowNetworkReason: 'Needs registry access' });
			ok(prepared, 'Expected prepared invocation to be defined');
			ok(!prepared.confirmationMessages, 'Expected no confirmation because the command will not run');
			ok((prepared.invocationMessage as IMarkdownString).value.includes('unrestricted network access in the sandbox is disabled'));

			const result = await invokeToolTest({ requestAllowNetwork: true, requestAllowNetworkReason: 'Needs registry access' });
			strictEqual(createTerminalCallCount, 0, 'Expected no terminal to be created');
			ok(result.toolResultError, 'Expected the rejected request to be returned as a tool error');
			ok(result.content[0].kind === 'text' && result.content[0].value.includes('chat.agent.sandbox.retryWithAllowNetworkRequests'));
		});

		test('should not create a terminal when sandbox file access is denied', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			terminalSandboxService.checkFileAccess = async (permission, paths) => {
				strictEqual(permission, 'write', 'Expected file validation to check write access');
				return { allowed: false, denied: [...paths] };
			};

			const result = await invokeToolTest({
				requestFileValidationCheck: ['/home/user/outside-workspace-file'],
				requestFileValidationCheckReason: 'The command writes an outside-workspace file',
			});

			strictEqual(createTerminalCallCount, 0, 'Expected no terminal to be created');
			ok(result.toolResultError, 'Expected denied file access to be returned as a tool error');
			ok(result.content[0].kind === 'text' && result.content[0].value.includes('Access Denied'));
			ok(result.content[0].kind === 'text' && result.content[0].value.includes('write: /home/user/outside-workspace-file'));
		});

		test('should force confirmation for explicit unsandboxed execution requests', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);

			const result = await executeToolTest({
				requestUnsandboxedExecution: true,
				requestUnsandboxedExecutionReason: 'Needs network access outside the sandbox',
			});

			assertConfirmationRequired(result, 'Run `bash` command outside the [sandbox](https://aka.ms/vscode-sandboxing)?');
			strictEqual(result?.confirmationMessages?.allowAutoConfirm, undefined);
			const terminalData = result?.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.requestUnsandboxedExecution, true);
			strictEqual(terminalData.requestUnsandboxedExecutionReason, 'Needs network access outside the sandbox');
			strictEqual(terminalData.commandLine.toolEdited, 'unsandboxed:echo hello');

			const confirmationMessage = result?.confirmationMessages?.message;
			ok(confirmationMessage && typeof confirmationMessage !== 'string');
			if (!confirmationMessage || typeof confirmationMessage === 'string') {
				throw new Error('Expected markdown confirmation message');
			}
			ok(confirmationMessage.value.includes('Reason for leaving the sandbox: Needs network access outside the sandbox'));

			strictEqual(result?.confirmationMessages?.disclaimer, undefined);
			const actions = result?.confirmationMessages?.terminalCustomActions;
			ok(actions, 'Expected custom actions to be defined');
			strictEqual(actions.length, 11);
			ok(!isSeparator(actions[0]));
			strictEqual(actions[0].label, 'Allow `echo …` in this Session');
			ok(!isSeparator(actions[4]));
			strictEqual(actions[4].label, 'Allow Exact Command Line in this Session');
			ok(!isSeparator(actions[10]));
			strictEqual(actions[10].label, 'Configure Auto Approve...');
		});

		test('should reject explicit unsandboxed execution requests when unsandboxed commands are disabled', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, false);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);

			const result = await executeToolTest({
				requestUnsandboxedExecution: true,
				requestUnsandboxedExecutionReason: 'Needs network access outside the sandbox',
			});

			ok(result, 'Expected prepared invocation to be defined');
			ok(!result.confirmationMessages, 'Expected no confirmation because the command will not run');
			ok((result.invocationMessage as IMarkdownString).value.includes('Not running `echo hello` because unsandboxed execution is disabled'));
			const terminalData = result.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.requestUnsandboxedExecution, false);
			strictEqual(terminalData.requestUnsandboxedExecutionReason, undefined);
			strictEqual(terminalData.commandLine.toolEdited, undefined);
		});

		test('should reject explicit unsandboxed execution requests when allow argument is false', async () => {
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);

			const result = await executeToolTest({
				allowToRunUnsandboxedCommands: false,
				requestUnsandboxedExecution: true,
				requestUnsandboxedExecutionReason: 'Needs network access outside the sandbox',
			});

			ok(result, 'Expected prepared invocation to be defined');
			ok(!result.confirmationMessages, 'Expected no confirmation because the command will not run');
			ok((result.invocationMessage as IMarkdownString).value.includes('Not running `echo hello` because unsandboxed execution is disabled'));
			const terminalData = result.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.requestUnsandboxedExecution, false);
			strictEqual(terminalData.requestUnsandboxedExecutionReason, undefined);
			strictEqual(terminalData.commandLine.toolEdited, undefined);
		});

		test('should not create a terminal for rejected explicit unsandboxed execution requests', async () => {
			setConfig(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, false);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);

			const result = await invokeToolTest({
				requestUnsandboxedExecution: true,
				requestUnsandboxedExecutionReason: 'Needs network access outside the sandbox',
			});

			strictEqual(createTerminalCallCount, 0, 'Expected no terminal to be created');
			ok(result.toolResultError, 'Expected the rejected request to be returned as a tool error');
			ok(result.content[0].kind === 'text' && result.content[0].value.includes('The command was not executed'));
			ok(result.content[0].kind === 'text' && result.content[0].value.includes('chat.agent.sandbox.allowUnsandboxedCommands'));
		});

		test('should auto-approve sandboxed commands', async () => {
			setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, false);
			sandboxEnabled = true;
			sandboxPrereqResult = {
				enabled: true,
				sandboxConfigPath: '/tmp/sandbox.json',
				failedCheck: undefined,
			};
			runInTerminalTool.setBackendOs(OperatingSystem.Linux);

			const result = await executeToolTest({ command: 'rm dangerous-file.txt' });

			assertAutoApproved(result);
			const terminalData = result!.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.commandLine.isSandboxWrapped, true);
		});

	});

	suite('prepareToolInvocation - auto approval behavior', () => {

		test('should auto-approve commands in allow list', async () => {
			setAutoApprove({
				echo: true
			});

			const result = await executeToolTest({ command: 'echo hello world' });
			assertAutoApproved(result);
		});

		test('should require confirmation for commands not in allow list', async () => {
			setAutoApprove({
				ls: true
			});

			const result = await executeToolTest({
				command: 'rm file.txt',
				explanation: 'Remove a file',
				goal: 'Remove a file'
			});
			assertConfirmationRequired(result, 'Run `bash` command?');
		});

		test('should require confirmation for commands in deny list even if in allow list', async () => {
			setAutoApprove({
				rm: false,
				echo: true
			});

			const result = await executeToolTest({
				command: 'rm dangerous-file.txt',
				explanation: 'Remove a dangerous file',
				goal: 'Remove a dangerous file'
			});
			assertConfirmationRequired(result, 'Run `bash` command?');
		});

		test('should handle background commands with confirmation', async () => {
			setAutoApprove({
				ls: true
			});

			const result = await executeToolTest({
				command: 'npm run watch',
				explanation: 'Start watching for file changes',
				goal: 'Start watching for file changes',
				mode: 'async'
			});
			assertConfirmationRequired(result, 'Run `bash` command?');
		});

		test('should support legacy isBackground input as async mode', async () => {
			setAutoApprove({
				ls: true
			});

			const result = await executeToolTest({
				command: 'npm run watch',
				explanation: 'Start watching for file changes',
				goal: 'Start watching for file changes',
				isBackground: true
			});
			assertConfirmationRequired(result, 'Run `bash` command?');
		});

		test('should auto-approve background commands in allow list', async () => {
			setAutoApprove({
				npm: true
			});

			const result = await executeToolTest({
				command: 'npm run watch',
				explanation: 'Start watching for file changes',
				goal: 'Start watching for file changes',
				mode: 'async'
			});
			assertAutoApproved(result);
		});

		test('should include auto-approve info for background commands', async () => {
			setAutoApprove({
				npm: true
			});

			const result = await executeToolTest({
				command: 'npm run watch',
				explanation: 'Start watching for file changes',
				goal: 'Start watching for file changes',
				mode: 'async'
			});
			assertAutoApproved(result);

			// Verify that auto-approve information is included
			ok(result?.toolSpecificData, 'Expected toolSpecificData to be defined');
			const terminalData = result!.toolSpecificData as IChatTerminalToolInvocationData;
			ok(terminalData.autoApproveInfo, 'Expected autoApproveInfo to be defined for auto-approved background command');
			ok(terminalData.autoApproveInfo.value, 'Expected autoApproveInfo to have a value');
			ok(terminalData.autoApproveInfo.value.includes('npm'), 'Expected autoApproveInfo to mention the approved rule');
		});

		test('should handle regex patterns in allow list', async () => {
			setAutoApprove({
				'/^git (status|log)/': true
			});

			const result = await executeToolTest({ command: 'git status --porcelain' });
			assertAutoApproved(result);
		});

		test('should handle complex command chains with sub-commands', async () => {
			setAutoApprove({
				echo: true,
				ls: true
			});

			const result = await executeToolTest({ command: 'echo "hello" && ls -la' });
			assertAutoApproved(result);
		});

		test('should require confirmation when one sub-command is not approved', async () => {
			setAutoApprove({
				echo: true
			});

			const result = await executeToolTest({ command: 'echo "hello" && rm file.txt' });
			assertConfirmationRequired(result);
		});

		test('should handle empty command strings', async () => {
			setAutoApprove({
				echo: true
			});

			const result = await executeToolTest({
				command: '',
				explanation: 'Empty command',
				goal: 'Empty command'
			});
			assertAutoApproved(result);
		});

		test('should handle matchCommandLine: true patterns', async () => {
			setAutoApprove({
				'/dangerous/': { approve: false, matchCommandLine: true },
				'echo': { approve: true, matchCommandLine: true }
			});

			const result1 = await executeToolTest({ command: 'echo hello world' });
			assertAutoApproved(result1);

			const result2 = await executeToolTest({ command: 'echo this is a dangerous command' });
			assertConfirmationRequired(result2);
		});

		test('should only approve when neither sub-commands or command lines are denied', async () => {
			setAutoApprove({
				'foo': true,
				'/^foo$/': { approve: false, matchCommandLine: true },
			});

			const result1 = await executeToolTest({ command: 'foo' });
			assertConfirmationRequired(result1);

			const result2 = await executeToolTest({ command: 'foo bar' });
			assertAutoApproved(result2);
		});
	});

	suite('confirmation title with presentation overrides', () => {
		function injectMockPresenter(tool: TestRunInTerminalTool, languageDisplayName?: string) {
			// Inject a mock presenter at the start that always returns a result
			tool.commandLinePresenters.unshift({
				present: (options) => ({
					commandLine: options.commandLine.forDisplay,
					processOtherPresenters: false,
					languageDisplayName,
				}),
			});
		}

		test('should use withoutLanguage title when presenter returns no languageDisplayName', async () => {
			injectMockPresenter(runInTerminalTool);

			const result = await executeToolTest({
				command: 'rm file.txt',
				explanation: 'Remove a file',
				goal: 'Remove a file'
			});
			assertConfirmationRequired(result, 'Run command in `bash`?');
		});

		test('should use withoutLanguage background title when presenter returns no languageDisplayName', async () => {
			injectMockPresenter(runInTerminalTool);

			const result = await executeToolTest({
				command: 'npm run watch',
				explanation: 'Start watching',
				goal: 'Start watching',
				mode: 'async'
			});
			assertConfirmationRequired(result, 'Run command in `bash`?');
		});

		test('should use withLanguage title when presenter returns languageDisplayName', async () => {
			const result = await executeToolTest({
				command: 'node -e "console.log(1)"',
				explanation: 'Run node command',
				goal: 'Run node command'
			});
			assertConfirmationRequired(result, 'Run `Node.js` command in `bash`?');
		});

		test('should use withLanguage background title when presenter returns languageDisplayName', async () => {
			const result = await executeToolTest({
				command: 'node -e "console.log(1)"',
				explanation: 'Run node command',
				goal: 'Run node command',
				mode: 'async'
			});
			assertConfirmationRequired(result, 'Run `Node.js` command in `bash`?');
		});

		test('should use withoutLanguage inDirectory title when presenter returns no languageDisplayName with cd prefix', async () => {
			const workspaceFolder = URI.file(isWindows ? 'C:\\workspace\\project' : '/workspace/project');
			const workspace = new Workspace('test', [toWorkspaceFolder(workspaceFolder)]);
			workspaceContextService.setWorkspace(workspace);
			instantiationService.stub(IHistoryService, {
				getLastActiveWorkspaceRoot: () => workspaceFolder
			});

			const toolWithWorkspace = store.add(instantiationService.createInstance(TestRunInTerminalTool));
			injectMockPresenter(toolWithWorkspace);

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'cd /tmp && rm file.txt',
					explanation: 'Remove a file in /tmp',
					goal: 'Remove a file in /tmp',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams
			} as IToolInvocationPreparationContext;
			const result = await toolWithWorkspace.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result, `Run command in \`bash\` within \`${isWindows ? '\\tmp' : '~/tmp'}\`?`);
		});

		test('should not show undefined in confirmation message when explanation and goal are missing', async () => {
			const params: Partial<IRunInTerminalInputParams> = {
				command: 'rm file.txt',
			};
			delete params.explanation;
			delete params.goal;
			const result = await executeToolTest(params);
			assertConfirmationRequired(result);
			const message = result?.confirmationMessages?.message;
			ok(message, 'Expected confirmation message to be defined');
			const messageText = typeof message === 'string' ? message : message.value;
			ok(!messageText.includes('undefined'), `Confirmation message should not contain "undefined", got: ${messageText}`);
		});

		test('should use withLanguage inDirectory title when presenter returns languageDisplayName with cd prefix', async () => {
			const workspaceFolder = URI.file(isWindows ? 'C:\\workspace\\project' : '/workspace/project');
			const workspace = new Workspace('test', [toWorkspaceFolder(workspaceFolder)]);
			workspaceContextService.setWorkspace(workspace);
			instantiationService.stub(IHistoryService, {
				getLastActiveWorkspaceRoot: () => workspaceFolder
			});

			const toolWithWorkspace = store.add(instantiationService.createInstance(TestRunInTerminalTool));

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'cd /tmp && node -e "console.log(1)"',
					explanation: 'Run node command in /tmp',
					goal: 'Run node command in /tmp',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams
			} as IToolInvocationPreparationContext;
			const result = await toolWithWorkspace.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result, `Run \`Node.js\` command in \`bash\` within \`${isWindows ? '\\tmp' : '~/tmp'}\`?`);
		});
	});

	suite('prepareToolInvocation - custom actions for dropdown', () => {

		type ActionItemType = { subCommand: SingleOrMany<string>; scope: 'session' | 'workspace' | 'user' } | { commandLine: true; scope: 'session' | 'workspace' | 'user' } | '---' | 'configure' | 'sessionApproval';

		function assertDropdownActions(result: IPreparedToolInvocation | undefined, items: ActionItemType[]) {
			const actions = result?.confirmationMessages?.terminalCustomActions!;
			ok(actions, 'Expected custom actions to be defined');

			strictEqual(actions.length, items.length);

			for (const [i, item] of items.entries()) {
				const action = actions[i];
				if (item === '---') {
					ok(isSeparator(action));
				} else {
					ok(!isSeparator(action));
					if (item === 'configure') {
						strictEqual(action.label, 'Configure Auto Approve...');
						strictEqual(action.data.type, 'configure');
					} else if (item === 'sessionApproval') {
						strictEqual(action.label, 'Allow All Commands in this Session');
						strictEqual(action.data.type, 'sessionApproval');
					} else if (hasKey(item, { commandLine: true })) {
						const expectedLabel = item.scope === 'session' ? 'Allow Exact Command Line in this Session'
							: item.scope === 'workspace' ? 'Allow Exact Command Line in this Workspace'
								: 'Always Allow Exact Command Line';
						strictEqual(action.label, expectedLabel);
						strictEqual(action.data.type, 'newRule');
						ok(!Array.isArray(action.data.rule), 'Expected rule to be an object');
					} else {
						const subCommandLabel = Array.isArray(item.subCommand)
							? `Commands ${item.subCommand.map(e => `\`${e} \u2026\``).join(', ')}`
							: `\`${item.subCommand} \u2026\``;
						const expectedLabel = item.scope === 'session' ? `Allow ${subCommandLabel} in this Session`
							: item.scope === 'workspace' ? `Allow ${subCommandLabel} in this Workspace`
								: `Always Allow ${subCommandLabel}`;
						strictEqual(action.label, expectedLabel);
						strictEqual(action.data.type, 'newRule');
						ok(Array.isArray(action.data.rule), 'Expected rule to be an array');
					}
				}
			}
		}

		test('should generate custom actions for non-auto-approved commands', async () => {
			setAutoApprove({
				ls: true,
			});
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Build the project',
				goal: 'Build the project'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			assertDropdownActions(result, [
				{ subCommand: 'npm run build', scope: 'session' },
				{ subCommand: 'npm run build', scope: 'workspace' },
				{ subCommand: 'npm run build', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should generate custom actions for single word commands', async () => {
			const result = await executeToolTest({
				command: 'foo',
				explanation: 'Run foo command',
				goal: 'Run foo command'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'foo', scope: 'session' },
				{ subCommand: 'foo', scope: 'workspace' },
				{ subCommand: 'foo', scope: 'user' },
				'---',
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not generate custom actions for auto-approved commands', async () => {
			setAutoApprove({
				npm: true
			});
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Build the project',
				goal: 'Build the project'
			});

			assertAutoApproved(result);
		});

		test('should only generate configure action for explicitly denied commands', async () => {
			setAutoApprove({
				npm: { approve: false }
			});
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Build the project',
				goal: 'Build the project'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			assertDropdownActions(result, [
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should handle && in command line labels with proper mnemonic escaping', async () => {
			const result = await executeToolTest({
				command: 'npm install && npm run build',
				explanation: 'Install dependencies and build',
				goal: 'Install dependencies and build'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			assertDropdownActions(result, [
				{ subCommand: ['npm install', 'npm run build'], scope: 'session' },
				{ subCommand: ['npm install', 'npm run build'], scope: 'workspace' },
				{ subCommand: ['npm install', 'npm run build'], scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not show approved commands in custom actions dropdown', async () => {
			setAutoApprove({
				head: true  // head is approved by default in real scenario
			});
			const result = await executeToolTest({
				command: 'foo | head -20',
				explanation: 'Run foo command and show first 20 lines',
				goal: 'Run foo command and show first 20 lines'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			assertDropdownActions(result, [
				{ subCommand: 'foo', scope: 'session' },
				{ subCommand: 'foo', scope: 'workspace' },
				{ subCommand: 'foo', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not show any command-specific actions when all sub-commands are approved', async () => {
			setAutoApprove({
				foo: true,
				head: true
			});
			const result = await executeToolTest({
				command: 'foo | head -20',
				explanation: 'Run foo command and show first 20 lines',
				goal: 'Run foo command and show first 20 lines'
			});

			assertAutoApproved(result);
		});

		test('should handle mixed approved and unapproved commands correctly', async () => {
			setAutoApprove({
				head: true,
				tail: true
			});
			const result = await executeToolTest({
				command: 'foo | head -20 && bar | tail -10',
				explanation: 'Run multiple piped commands',
				goal: 'Run multiple piped commands'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			assertDropdownActions(result, [
				{ subCommand: ['foo', 'bar'], scope: 'session' },
				{ subCommand: ['foo', 'bar'], scope: 'workspace' },
				{ subCommand: ['foo', 'bar'], scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest subcommand for git commands', async () => {
			const result = await executeToolTest({
				command: 'git status',
				explanation: 'Check git status',
				goal: 'Check git status'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'git status', scope: 'session' },
				{ subCommand: 'git status', scope: 'workspace' },
				{ subCommand: 'git status', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest subcommand for npm commands', async () => {
			const result = await executeToolTest({
				command: 'npm test',
				explanation: 'Run npm tests',
				goal: 'Run npm tests'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'npm test', scope: 'session' },
				{ subCommand: 'npm test', scope: 'workspace' },
				{ subCommand: 'npm test', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest 3-part subcommand for npm run commands', async () => {
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Run build script',
				goal: 'Run build script'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'npm run build', scope: 'session' },
				{ subCommand: 'npm run build', scope: 'workspace' },
				{ subCommand: 'npm run build', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest 3-part subcommand for yarn run commands', async () => {
			const result = await executeToolTest({
				command: 'yarn run test',
				explanation: 'Run test script',
				goal: 'Run test script'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'yarn run test', scope: 'session' },
				{ subCommand: 'yarn run test', scope: 'workspace' },
				{ subCommand: 'yarn run test', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not suggest subcommand for commands with flags', async () => {
			const result = await executeToolTest({
				command: 'foo --foo --bar',
				explanation: 'Run foo with flags',
				goal: 'Run foo with flags'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'foo', scope: 'session' },
				{ subCommand: 'foo', scope: 'workspace' },
				{ subCommand: 'foo', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not suggest subcommand for npm run with flags', async () => {
			const result = await executeToolTest({
				command: 'npm run abc --some-flag',
				explanation: 'Run npm run abc with flags',
				goal: 'Run npm run abc with flags'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'npm run abc', scope: 'session' },
				{ subCommand: 'npm run abc', scope: 'workspace' },
				{ subCommand: 'npm run abc', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should handle mixed npm run and other commands', async () => {
			const result = await executeToolTest({
				command: 'npm run build && git status',
				explanation: 'Build and check status',
				goal: 'Build and check status'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: ['npm run build', 'git status'], scope: 'session' },
				{ subCommand: ['npm run build', 'git status'], scope: 'workspace' },
				{ subCommand: ['npm run build', 'git status'], scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest mixed subcommands and base commands', async () => {
			const result = await executeToolTest({
				command: 'git push && echo "done"',
				explanation: 'Push and print done',
				goal: 'Push and print done'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: ['git push', 'echo'], scope: 'session' },
				{ subCommand: ['git push', 'echo'], scope: 'workspace' },
				{ subCommand: ['git push', 'echo'], scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest subcommands for multiple git commands', async () => {
			const result = await executeToolTest({
				command: 'git status && git log --oneline',
				explanation: 'Check status and log',
				goal: 'Check status and log'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: ['git status', 'git log'], scope: 'session' },
				{ subCommand: ['git status', 'git log'], scope: 'workspace' },
				{ subCommand: ['git status', 'git log'], scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should suggest base command for non-subcommand tools', async () => {
			const result = await executeToolTest({
				command: 'foo bar',
				explanation: 'Download from example.com',
				goal: 'Download from example.com'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'foo', scope: 'session' },
				{ subCommand: 'foo', scope: 'workspace' },
				{ subCommand: 'foo', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should handle single word commands from subcommand-aware tools', async () => {
			const result = await executeToolTest({
				command: 'git',
				explanation: 'Run git command',
				goal: 'Run git command'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should deduplicate identical subcommand suggestions', async () => {
			const result = await executeToolTest({
				command: 'npm test && npm test --verbose',
				explanation: 'Run tests twice',
				goal: 'Run tests twice'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'npm test', scope: 'session' },
				{ subCommand: 'npm test', scope: 'workspace' },
				{ subCommand: 'npm test', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should handle flags differently than subcommands for suggestion logic', async () => {
			const result = await executeToolTest({
				command: 'foo --version',
				explanation: 'Check foo version',
				goal: 'Check foo version'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ subCommand: 'foo', scope: 'session' },
				{ subCommand: 'foo', scope: 'workspace' },
				{ subCommand: 'foo', scope: 'user' },
				'---',
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not suggest overly permissive subcommand rules', async () => {
			const result = await executeToolTest({
				command: 'bash -c "echo hello"',
				explanation: 'Run bash command',
				goal: 'Run bash command'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				{ commandLine: true, scope: 'session' },
				{ commandLine: true, scope: 'workspace' },
				{ commandLine: true, scope: 'user' },
				'---',
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should not show command line option when it\'s rejected', async () => {
			setAutoApprove({
				echo: true,
				'/\\(.+\\)/s': { approve: false, matchCommandLine: true }
			});

			const result = await executeToolTest({
				command: 'echo (abc)'
			});

			assertConfirmationRequired(result);
			assertDropdownActions(result, [
				'sessionApproval',
				'---',
				'configure',
			]);
		});

		test('should prevent auto approval when writing to a file outside the workspace', async () => {
			setConfig(TerminalChatAgentToolsSettingId.BlockDetectedFileWrites, 'outsideWorkspace');
			setAutoApprove({});

			const workspaceFolder = URI.file(isWindows ? 'C:/workspace/project' : '/workspace/project');
			const workspace = new Workspace('test', [toWorkspaceFolder(workspaceFolder)]);
			workspaceContextService.setWorkspace(workspace);
			instantiationService.stub(IHistoryService, {
				getLastActiveWorkspaceRoot: () => workspaceFolder
			});

			const result = await executeToolTest({
				command: 'echo "abc" > ../file.txt'
			});

			assertConfirmationRequired(result);
			strictEqual(result?.confirmationMessages?.terminalCustomActions, undefined, 'Expected no custom actions when file write is blocked');
		});

		test('should only use trusted terminal cwd when checking relative file writes', async () => {
			setConfig(TerminalChatAgentToolsSettingId.BlockDetectedFileWrites, 'outsideWorkspace');
			setAutoApprove({ echo: true });

			const workspaceFolder = URI.file(isWindows ? 'C:/workspace/project' : '/workspace/project');
			workspaceContextService.setWorkspace(new Workspace('test', [toWorkspaceFolder(workspaceFolder)]));
			instantiationService.stub(IHistoryService, {
				getLastActiveWorkspaceRoot: () => workspaceFolder
			});
			// Create the tool after stubbing the history service so the workspace folder fallback is live
			const toolWithWorkspace = store.add(instantiationService.createInstance(TestRunInTerminalTool));

			// The terminal reports the workspace folder as its cwd. A trusted report is used, an
			// untrusted one must not fall back to the workspace folder, and a terminal without cwd
			// detection or whose shell never signs its cwd reports keeps the existing behavior.
			const cases: { name: string; cwdDetection: { isTrusted: boolean; hasVerifiedCwd: boolean } | undefined }[] = [
				{ name: 'trusted', cwdDetection: { isTrusted: true, hasVerifiedCwd: true } },
				{ name: 'untrusted', cwdDetection: { isTrusted: false, hasVerifiedCwd: true } },
				{ name: 'shell never signs', cwdDetection: { isTrusted: false, hasVerifiedCwd: false } },
				{ name: 'no cwd detection', cwdDetection: undefined },
			];
			const results: { name: string; confirmationRequired: boolean; cwd: string | undefined }[] = [];
			for (const { name, cwdDetection } of cases) {
				const sessionResource = LocalChatSessionUri.forSession(`terminal-cwd-${name}`);
				toolWithWorkspace.sessionTerminalAssociations.set(sessionResource, {
					instance: {
						...createdTerminalInstance,
						capabilities: {
							get: (capability: TerminalCapability) => capability === TerminalCapability.CwdDetection ? cwdDetection : undefined,
						},
						getCwdResource: async () => cwdDetection ? workspaceFolder : undefined,
					} as unknown as ITerminalInstance,
					shellIntegrationQuality: ShellIntegrationQuality.Rich,
					isBackground: false,
				});

				const prepared = await toolWithWorkspace.prepareToolInvocation({
					parameters: {
						command: 'echo "abc" > file.txt',
						explanation: 'Write a file',
						goal: 'Write a file',
					} as IRunInTerminalInputParams,
					chatSessionResource: sessionResource,
				} as IToolInvocationPreparationContext, CancellationToken.None);
				const terminalData = prepared?.toolSpecificData as IChatTerminalToolInvocationData | undefined;
				results.push({
					name,
					confirmationRequired: !!prepared?.confirmationMessages,
					cwd: terminalData?.cwd ? URI.revive(terminalData.cwd).path : undefined,
				});
			}

			deepStrictEqual(results, [
				{ name: 'trusted', confirmationRequired: false, cwd: workspaceFolder.path },
				{ name: 'untrusted', confirmationRequired: true, cwd: undefined },
				{ name: 'shell never signs', confirmationRequired: false, cwd: workspaceFolder.path },
				{ name: 'no cwd detection', confirmationRequired: false, cwd: workspaceFolder.path },
			]);
		});
	});

	suite('chat session disposal cleanup', () => {
		const createMockTerminal = (processId: number): ITerminalInstance => ({
			dispose: () => { /* Mock dispose */ },
			processId
		} as unknown as ITerminalInstance);

		test('should restore all terminals into the session terminal map and dispose them when archived', () => {
			const sessionId = 'test-session-restored-archive';
			const sessionResource = LocalChatSessionUri.forSession(sessionId);

			let terminal1Disposed = false;
			let terminal2Disposed = false;
			const terminal1DisposedEmitter = new Emitter<void>();
			const terminal2DisposedEmitter = new Emitter<void>();
			const mockTerminal1 = {
				dispose: () => {
					terminal1Disposed = true;
					terminal1DisposedEmitter.fire();
				},
				onDisposed: terminal1DisposedEmitter.event,
				processId: 55555,
			} as unknown as ITerminalInstance;
			const mockTerminal2 = {
				dispose: () => {
					terminal2Disposed = true;
					terminal2DisposedEmitter.fire();
				},
				onDisposed: terminal2DisposedEmitter.event,
				processId: 66666,
			} as unknown as ITerminalInstance;

			storageService.store('chat.terminalSessions', JSON.stringify({
				[mockTerminal1.processId!]: {
					sessionId,
					id: 'restored-1',
					shellIntegrationQuality: ShellIntegrationQuality.None,
					isBackground: true,
				},
				[mockTerminal2.processId!]: {
					sessionId,
					id: 'restored-2',
					shellIntegrationQuality: ShellIntegrationQuality.None,
					isBackground: false,
				}
			}), StorageScope.WORKSPACE, StorageTarget.USER);

			instantiationService.stub(ITerminalService, {
				onDidDisposeInstance: terminalServiceDisposeEmitter.event,
				instances: [mockTerminal1, mockTerminal2],
				foregroundInstances: [],
				setNextCommandId: async () => { }
			});

			const restoredRunInTerminalTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));
			const restoredSessionTerminals = restoredRunInTerminalTool.sessionTerminalInstances.get(sessionResource);
			strictEqual(restoredSessionTerminals?.size, 2, 'Both restored terminals should be tracked for the session');

			chatSessionArchivedEmitter.fire({
				resource: sessionResource,
				isArchived: () => true,
			} as unknown as IAgentSession);

			strictEqual(terminal1Disposed, true, 'Restored background terminal should have been disposed');
			strictEqual(terminal2Disposed, true, 'Restored foreground terminal should have been disposed');
			ok(!restoredRunInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Foreground terminal association should be removed after archive');
			ok(!restoredRunInTerminalTool.sessionTerminalInstances.has(sessionResource), 'All restored terminals for the session should be removed after archive');
		});

		test('should dispose all terminals associated with a single chat session when archived', () => {
			const sessionId = 'test-session-archive';
			const sessionResource = LocalChatSessionUri.forSession(sessionId);
			const mockTerminal1 = { dispose: () => { /* Mock dispose */ }, processId: 33333 } as unknown as ITerminalInstance;
			const mockTerminal2 = { dispose: () => { /* Mock dispose */ }, processId: 44444 } as unknown as ITerminalInstance;

			let terminal1Disposed = false;
			let terminal2Disposed = false;
			mockTerminal1.dispose = () => { terminal1Disposed = true; };
			mockTerminal2.dispose = () => { terminal2Disposed = true; };

			runInTerminalTool.sessionTerminalAssociations.set(sessionResource, {
				instance: mockTerminal2,
				shellIntegrationQuality: ShellIntegrationQuality.None
			});
			runInTerminalTool.sessionTerminalInstances.set(sessionResource, new Set([mockTerminal1, mockTerminal2]));

			// Initialize lazy archive listener before firing the archive event.
			const ensureArchivedSessionListener = (runInTerminalTool as unknown as Record<string, () => void>)['_ensureArchivedSessionListener'];
			ensureArchivedSessionListener.call(runInTerminalTool);

			chatSessionArchivedEmitter.fire({
				resource: sessionResource,
				isArchived: () => true,
			} as unknown as IAgentSession);

			strictEqual(terminal1Disposed, true, 'Terminal 1 should have been disposed');
			strictEqual(terminal2Disposed, true, 'Terminal 2 should have been disposed');
			ok(!runInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Terminal association should be removed after archive');
			ok(!runInTerminalTool.sessionTerminalInstances.has(sessionResource), 'All tracked terminals for the session should be removed after archive');
		});

		test('should not access agent sessions model when initializing archive listener', () => {
			let modelAccessed = false;
			instantiationService.stub(IAgentSessionsService, {
				onDidChangeSessionArchivedState: chatSessionArchivedEmitter.event,
				get model() {
					modelAccessed = true;
					throw new Error('model should not be accessed when wiring archive listener');
				},
			} as unknown as IAgentSessionsService);

			const noModelAccessRunInTerminalTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));
			const ensureArchivedSessionListener = (noModelAccessRunInTerminalTool as unknown as Record<string, () => void>)['_ensureArchivedSessionListener'];
			ensureArchivedSessionListener.call(noModelAccessRunInTerminalTool);

			strictEqual(modelAccessed, false, 'Agent sessions model should not be accessed when initializing archive listener');
		});

		test('should dispose all terminals associated with a single chat session', () => {
			const sessionId = 'test-session-multiple-terminals';
			const mockTerminal1 = createMockTerminal(11111);
			const mockTerminal2 = createMockTerminal(22222);

			let terminal1Disposed = false;
			let terminal2Disposed = false;
			mockTerminal1.dispose = () => { terminal1Disposed = true; };
			mockTerminal2.dispose = () => { terminal2Disposed = true; };

			const sessionResource = LocalChatSessionUri.forSession(sessionId);
			runInTerminalTool.sessionTerminalAssociations.set(sessionResource, {
				instance: mockTerminal2,
				shellIntegrationQuality: ShellIntegrationQuality.None
			});
			runInTerminalTool.sessionTerminalInstances.set(sessionResource, new Set([mockTerminal1, mockTerminal2]));

			chatServiceDisposeEmitter.fire({ sessionResources: [sessionResource], reason: 'cleared' });

			strictEqual(terminal1Disposed, true, 'Terminal 1 should have been disposed');
			strictEqual(terminal2Disposed, true, 'Terminal 2 should have been disposed');
			ok(!runInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Terminal association should be removed after disposal');
			ok(!runInTerminalTool.sessionTerminalInstances.has(sessionResource), 'All tracked terminals for the session should be removed after disposal');
		});

		test('should dispose associated terminals when chat session is disposed', () => {
			const sessionId = 'test-session-123';
			const mockTerminal = createMockTerminal(12345);
			let terminalDisposed = false;
			mockTerminal.dispose = () => { terminalDisposed = true; };

			const sessionResource = LocalChatSessionUri.forSession(sessionId);
			runInTerminalTool.sessionTerminalAssociations.set(sessionResource, {
				instance: mockTerminal,
				shellIntegrationQuality: ShellIntegrationQuality.None
			});

			ok(runInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Terminal association should exist before disposal');

			chatServiceDisposeEmitter.fire({ sessionResources: [sessionResource], reason: 'cleared' });

			strictEqual(terminalDisposed, true, 'Terminal should have been disposed');
			ok(!runInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Terminal association should be removed after disposal');
		});

		test('should not affect other sessions when one session is disposed', () => {
			const sessionId1 = 'test-session-1';
			const sessionId2 = 'test-session-2';
			const mockTerminal1 = createMockTerminal(12345);
			const mockTerminal2 = createMockTerminal(67890);

			let terminal1Disposed = false;
			let terminal2Disposed = false;
			mockTerminal1.dispose = () => { terminal1Disposed = true; };
			mockTerminal2.dispose = () => { terminal2Disposed = true; };

			const sessionResource1 = LocalChatSessionUri.forSession(sessionId1);
			const sessionResource2 = LocalChatSessionUri.forSession(sessionId2);
			runInTerminalTool.sessionTerminalAssociations.set(sessionResource1, {
				instance: mockTerminal1,
				shellIntegrationQuality: ShellIntegrationQuality.None
			});
			runInTerminalTool.sessionTerminalAssociations.set(sessionResource2, {
				instance: mockTerminal2,
				shellIntegrationQuality: ShellIntegrationQuality.None
			});

			ok(runInTerminalTool.sessionTerminalAssociations.has(sessionResource1), 'Session 1 terminal association should exist');
			ok(runInTerminalTool.sessionTerminalAssociations.has(sessionResource2), 'Session 2 terminal association should exist');

			chatServiceDisposeEmitter.fire({ sessionResources: [sessionResource1], reason: 'cleared' });

			strictEqual(terminal1Disposed, true, 'Terminal 1 should have been disposed');
			strictEqual(terminal2Disposed, false, 'Terminal 2 should NOT have been disposed');
			ok(!runInTerminalTool.sessionTerminalAssociations.has(sessionResource1), 'Session 1 terminal association should be removed');
			ok(runInTerminalTool.sessionTerminalAssociations.has(sessionResource2), 'Session 2 terminal association should remain');
		});

		test('should not dispose user-revealed terminals when chat session is disposed', () => {
			const sessionId = 'test-session-revealed';
			const mockTerminal1 = createMockTerminal(11111);
			const mockTerminal2 = createMockTerminal(22222);

			let terminal1Disposed = false;
			let terminal2Disposed = false;
			mockTerminal1.dispose = () => { terminal1Disposed = true; };
			mockTerminal2.dispose = () => { terminal2Disposed = true; };

			const sessionResource = LocalChatSessionUri.forSession(sessionId);
			runInTerminalTool.sessionTerminalInstances.set(sessionResource, new Set([mockTerminal1, mockTerminal2]));

			// Simulate that terminal2 was revealed by the user (it's in foregroundInstances)
			(instantiationService.get(ITerminalService).foregroundInstances as ITerminalInstance[]).push(mockTerminal2);

			chatServiceDisposeEmitter.fire({ sessionResources: [sessionResource], reason: 'cleared' });

			strictEqual(terminal1Disposed, true, 'Hidden terminal should have been disposed');
			strictEqual(terminal2Disposed, false, 'User-revealed terminal should NOT have been disposed');

			// Clean up
			(instantiationService.get(ITerminalService).foregroundInstances as ITerminalInstance[]).length = 0;
		});

		test('should preserve terminals when output location is terminal', () => {
			setConfig(TerminalChatAgentToolsSettingId.OutputLocation, 'terminal');

			const sessionId = 'test-session-output-location-terminal';
			const mockTerminal1 = createMockTerminal(33333);
			const mockTerminal2 = createMockTerminal(44444);

			let terminal1Disposed = false;
			let terminal2Disposed = false;
			mockTerminal1.dispose = () => { terminal1Disposed = true; };
			mockTerminal2.dispose = () => { terminal2Disposed = true; };

			const sessionResource = LocalChatSessionUri.forSession(sessionId);
			runInTerminalTool.sessionTerminalInstances.set(sessionResource, new Set([mockTerminal1, mockTerminal2]));

			chatServiceDisposeEmitter.fire({ sessionResources: [sessionResource], reason: 'cleared' });

			strictEqual(terminal1Disposed, false, 'Terminal should persist when output location is terminal');
			strictEqual(terminal2Disposed, false, 'Terminal should persist when output location is terminal');
		});

		test('should handle disposal of non-existent session gracefully', () => {
			strictEqual(runInTerminalTool.sessionTerminalAssociations.size, 0, 'No associations should exist initially');
			chatServiceDisposeEmitter.fire({ sessionResources: [LocalChatSessionUri.forSession('non-existent-session')], reason: 'cleared' });
			strictEqual(runInTerminalTool.sessionTerminalAssociations.size, 0, 'No associations should exist after handling non-existent session');
		});

		test('should not reuse a disposed cached terminal', () => {
			const sessionResource = LocalChatSessionUri.forSession('disposed-terminal-session');
			const disposedTerminal = {
				isDisposed: true,
				dispose: () => { },
				processId: 99999,
			} as unknown as ITerminalInstance;
			runInTerminalTool.sessionTerminalAssociations.set(sessionResource, {
				instance: disposedTerminal,
				shellIntegrationQuality: ShellIntegrationQuality.None,
				isBackground: false,
			});

			// A disposed cached terminal should not be returned by the association lookup
			const cachedTerminal = runInTerminalTool.sessionTerminalAssociations.get(sessionResource);
			ok(cachedTerminal, 'Cached terminal should exist in the map');
			strictEqual(cachedTerminal!.instance.isDisposed, true, 'Cached terminal should be disposed');

			// Verify the guard condition that _initTerminal uses:
			// cachedTerminal && !cachedTerminal.isBackground && !cachedTerminal.instance.isDisposed
			const wouldReuse = cachedTerminal !== undefined && !cachedTerminal.isBackground && !cachedTerminal.instance.isDisposed;
			strictEqual(wouldReuse, false, 'Should not reuse a disposed cached terminal');
		});
	});

	async function sendBackgroundCompletionNotification(previousAgentId: string): Promise<IChatSendRequestOptions | undefined> {
		const termId = `test-completion-model-term-${previousAgentId}`;
		const sessionResource = LocalChatSessionUri.forSession(`test-completion-model-session-${previousAgentId}`);
		const commandFinishedEmitter = new Emitter<{ exitCode: number | undefined }>();
		const terminalDisposedEmitter = new Emitter<void>();
		const inputDataEmitter = new Emitter<string>();

		const terminalInstance = {
			capabilities: {
				get: (cap: TerminalCapability) => cap === TerminalCapability.CommandDetection ? { onCommandFinished: commandFinishedEmitter.event } : undefined,
			},
			dispose: () => { },
			onDisposed: terminalDisposedEmitter.event,
			onDidInputData: inputDataEmitter.event,
		} as unknown as ITerminalInstance;

		const previousModelId = 'claude-opus-4-8';
		const previousTools = { tool1: true };
		const previousModeInfo: IChatRequestModeInfo = {
			kind: ChatModeKind.Agent,
			isBuiltin: true,
			modeInstructions: undefined,
			telemetryModeId: 'agent',
			applyCodeBlockSuggestionId: undefined,
		};
		const previousRequest = { modelId: previousModelId, modeInfo: previousModeInfo, userSelectedTools: previousTools, response: { agent: { id: previousAgentId }, isCanceled: false, onDidChange: Event.None } };
		const chatService = instantiationService.get(IChatService) as unknown as {
			acquireExistingSession: () => NonNullable<ReturnType<IChatService['acquireExistingSession']>>;
		};
		chatService.acquireExistingSession = () => ({
			object: {
				lastRequest: previousRequest,
				lastRequestObs: constObservable(previousRequest),
				onDidChange: Event.None,
			},
			dispose: () => { },
		}) as unknown as NonNullable<ReturnType<IChatService['acquireExistingSession']>>;

		(runInTerminalTool.constructor as unknown as { _activeExecutions: Map<string, { getOutput(): string; dispose(): void; instance: ITerminalInstance }> })._activeExecutions.set(termId, {
			getOutput: () => 'done',
			dispose: () => { },
			instance: terminalInstance,
		});

		const toolSpecificData = { kind: 'terminal', commandLine: { original: 'npm test' }, language: 'bash' } as IChatTerminalToolInvocationData;
		// eslint-disable-next-line ts-eslint-js/naming-convention
		(runInTerminalTool as unknown as { _registerCompletionNotification: (terminal: ITerminalInstance, termId: string, session: URI, commandName: string, toolSpecificData: IChatTerminalToolInvocationData) => void })
			._registerCompletionNotification(terminalInstance, termId, sessionResource, 'npm test', toolSpecificData);
		await new Promise<void>(resolve => setTimeout(resolve, 0));

		commandFinishedEmitter.fire({ exitCode: 0 });

		strictEqual(capturedSteeringRequests.length, 1, 'Expected a completion steering notification');
		return capturedSteeringRequests[0].options;
	}

	test('should preserve conversation context for background completion notifications', async () => {
		const options = await sendBackgroundCompletionNotification('local-agent');

		strictEqual(options?.userSelectedModelId, 'claude-opus-4-8', 'Completion notification should use the conversation model');
		strictEqual(options?.agentIdSilent, 'local-agent', 'Completion notification should continue with the previous request agent');
		strictEqual(options?.instructionContext?.modeKind, ChatModeKind.Agent, 'Completion notification should collect instructions for the previous mode');
		strictEqual(options?.instructionContext?.enabledTools?.tool1, true, 'Completion notification should collect instructions for the previous tools');
	});

	test('should preserve contributed session auto-attach opt-out for background completion notifications', async () => {
		chatSessionContribution = { autoAttachReferences: false } as ReturnType<IChatSessionsService['getChatSessionContribution']>;
		const options = await sendBackgroundCompletionNotification('contributed-agent');

		strictEqual(options?.instructionContext, undefined, 'Completion notification should not collect instructions for an opted-out contributed session');
	});

	test('should dedupe rapid repeated background input-needed notifications', () => {
		const termId = 'test-input-needed-term';
		const sessionResource = LocalChatSessionUri.forSession('test-input-needed-session');
		let output = 'Enter value:';

		const commandFinishedEmitter = new Emitter<{ exitCode: number | undefined }>();
		const terminalDisposedEmitter = new Emitter<void>();
		const inputNeededEmitter = new Emitter<void>();
		const inputDataEmitter = new Emitter<string>();

		const terminalInstance = {
			capabilities: {
				get: (cap: TerminalCapability) => cap === TerminalCapability.CommandDetection ? { onCommandFinished: commandFinishedEmitter.event } : undefined,
			},
			onDisposed: terminalDisposedEmitter.event,
			onDidInputData: inputDataEmitter.event,
		} as unknown as ITerminalInstance;

		const outputMonitor = {
			onDidDetectInputNeeded: inputNeededEmitter.event,
			onDidDetectSensitiveInputNeeded: Event.None,
			continueMonitoringAsync: () => { },
			dispose: () => { },
		} as unknown as { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void };

		const toolSpecificData = { kind: 'terminal', commandLine: { original: 'npm init' }, language: 'bash' } as IChatTerminalToolInvocationData;

		(runInTerminalTool.constructor as unknown as { _activeExecutions: Map<string, { getOutput(): string }> })._activeExecutions.set(termId, {
			getOutput: () => output,
		});

		// eslint-disable-next-line ts-eslint-js/naming-convention
		(runInTerminalTool as unknown as { _registerCompletionNotification: (terminal: ITerminalInstance, termId: string, session: URI, commandName: string, toolSpecificData: IChatTerminalToolInvocationData, outputMonitor: { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void }) => void })
			._registerCompletionNotification(terminalInstance, termId, sessionResource, 'npm init', toolSpecificData, outputMonitor);

		inputNeededEmitter.fire();
		inputNeededEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 1, 'Expected duplicate rapid input-needed events to be suppressed');

		output = 'Confirm (y/N):';
		inputNeededEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 2, 'Expected a changed prompt to trigger a new notification');
	});

	test('should suppress input-needed after disposal and omit successful exit code from terminal-exited notice', () => {
		const termId = 'test-input-needed-disposed-term';
		const sessionResource = LocalChatSessionUri.forSession('test-input-needed-disposed-session');
		const output = 'Press ENTER or type command to continue';

		const commandFinishedEmitter = new Emitter<{ exitCode: number | undefined }>();
		const terminalDisposedEmitter = new Emitter<void>();
		const inputNeededEmitter = new Emitter<void>();
		const inputDataEmitter = new Emitter<string>();

		let isDisposed = false;
		const terminalInstance = {
			capabilities: {
				get: (cap: TerminalCapability) => cap === TerminalCapability.CommandDetection ? { onCommandFinished: commandFinishedEmitter.event } : undefined,
			},
			onDisposed: terminalDisposedEmitter.event,
			onDidInputData: inputDataEmitter.event,
			exitCode: 0,
			get isDisposed() { return isDisposed; },
		} as unknown as ITerminalInstance;

		const outputMonitor = {
			onDidDetectInputNeeded: inputNeededEmitter.event,
			onDidDetectSensitiveInputNeeded: Event.None,
			continueMonitoringAsync: () => { },
			dispose: () => { },
		} as unknown as { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void };

		const toolSpecificData = { kind: 'terminal', commandLine: { original: 'git --no-pager diff -- foo.ts' }, language: 'bash' } as IChatTerminalToolInvocationData;

		(runInTerminalTool.constructor as unknown as { _activeExecutions: Map<string, { getOutput(): string }> })._activeExecutions.set(termId, {
			getOutput: () => output,
		});

		// eslint-disable-next-line ts-eslint-js/naming-convention
		(runInTerminalTool as unknown as { _registerCompletionNotification: (terminal: ITerminalInstance, termId: string, session: URI, commandName: string, toolSpecificData: IChatTerminalToolInvocationData, outputMonitor: { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void }) => void })
			._registerCompletionNotification(terminalInstance, termId, sessionResource, 'git --no-pager diff -- foo.ts', toolSpecificData, outputMonitor);

		// Simulate the user closing the terminal. The output monitor may still
		// fire `inputNeeded` because the buffered output looks like a pager
		// prompt, but no steering chat turn should be created because the
		// terminal is gone.
		isDisposed = true;
		inputNeededEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 0, 'Closing the terminal should not produce a spurious input-needed chat turn');

		terminalDisposedEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 1, 'Closing the terminal should send one terminal-exited notification');
		ok(capturedSteeringRequests[0].message.includes('terminal exited.'), 'Successful terminal exit should be reported without qualification');
		ok(!capturedSteeringRequests[0].message.includes('exit code 0'), 'Successful terminal exit should not print exit code 0 to chat');
	});

	test('should suppress redundant input-needed notification for output already returned via foreground inputNeeded', () => {
		const termId = 'test-input-needed-already-notified-term';
		const sessionResource = LocalChatSessionUri.forSession('test-input-needed-already-notified-session');
		let output = 'package name: (test_npm_init) ';

		const commandFinishedEmitter = new Emitter<{ exitCode: number | undefined }>();
		const terminalDisposedEmitter = new Emitter<void>();
		const inputNeededEmitter = new Emitter<void>();
		const inputDataEmitter = new Emitter<string>();

		const terminalInstance = {
			capabilities: {
				get: (cap: TerminalCapability) => cap === TerminalCapability.CommandDetection ? { onCommandFinished: commandFinishedEmitter.event } : undefined,
			},
			onDisposed: terminalDisposedEmitter.event,
			onDidInputData: inputDataEmitter.event,
		} as unknown as ITerminalInstance;

		const outputMonitor = {
			onDidDetectInputNeeded: inputNeededEmitter.event,
			onDidDetectSensitiveInputNeeded: Event.None,
			continueMonitoringAsync: () => { },
			dispose: () => { },
		} as unknown as { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void };

		const toolSpecificData = { kind: 'terminal', commandLine: { original: 'mkdir -p foo && cd foo && npm init' }, language: 'bash' } as IChatTerminalToolInvocationData;

		(runInTerminalTool.constructor as unknown as { _activeExecutions: Map<string, { getOutput(): string }> })._activeExecutions.set(termId, {
			getOutput: () => output,
		});

		// Simulate the foreground tool just returning via the `inputNeeded` race —
		// the agent has already received `output` as the tool result, so the BG
		// monitor's first re-detection of the same prompt must not fire a steering
		// message that would yield the agent's in-flight `send_to_terminal` reply.
		// eslint-disable-next-line ts-eslint-js/naming-convention
		(runInTerminalTool as unknown as { _registerCompletionNotification: (terminal: ITerminalInstance, termId: string, session: URI, commandName: string, toolSpecificData: IChatTerminalToolInvocationData, outputMonitor: { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void }, alreadyNotifiedInputNeededOutput?: string) => void })
			._registerCompletionNotification(terminalInstance, termId, sessionResource, 'mkdir -p foo && cd foo && npm init', toolSpecificData, outputMonitor, output);

		inputNeededEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 0, 'Should not re-notify for output the agent already received via the foreground inputNeeded race');

		// Once the prompt actually changes (new data has arrived), a fresh notification
		// should be sent so the agent learns about the new prompt state.
		output = 'version: (1.0.0) ';
		inputNeededEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 1, 'Expected a new notification once the prompt output changes');
	});

	test('should preserve session terminal association after inputNeeded so fg terminal is reused', () => {
		const termId = 'test-input-cleanup-term';
		const sessionResource = LocalChatSessionUri.forSession('test-input-cleanup-session');

		const commandFinishedEmitter = new Emitter<{ exitCode: number | undefined }>();
		const terminalDisposedEmitter = new Emitter<void>();
		const inputNeededEmitter = new Emitter<void>();
		const inputDataEmitter = new Emitter<string>();

		const terminalInstance = {
			capabilities: {
				get: (cap: TerminalCapability) => cap === TerminalCapability.CommandDetection ? { onCommandFinished: commandFinishedEmitter.event } : undefined,
			},
			shellLaunchConfig: { hideFromUser: false },
			onDisposed: terminalDisposedEmitter.event,
			onDidInputData: inputDataEmitter.event,
		} as unknown as ITerminalInstance;

		const outputMonitor = {
			onDidDetectInputNeeded: inputNeededEmitter.event,
			onDidDetectSensitiveInputNeeded: Event.None,
			continueMonitoringAsync: () => { },
			dispose: () => { },
		} as unknown as { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void };

		const toolSpecificData = { kind: 'terminal', commandLine: { original: 'ssh host' }, language: 'bash' } as IChatTerminalToolInvocationData;

		// This is a foreground terminal, so it should be in foregroundInstances
		(instantiationService.get(ITerminalService).foregroundInstances as ITerminalInstance[]).push(terminalInstance);

		// Set up fg terminal association and active execution
		runInTerminalTool.sessionTerminalAssociations.set(sessionResource, {
			instance: terminalInstance,
			shellIntegrationQuality: ShellIntegrationQuality.Rich,
			isBackground: false,
		});

		(runInTerminalTool.constructor as unknown as { _activeExecutions: Map<string, { getOutput(): string; dispose(): void }> })._activeExecutions.set(termId, {
			getOutput: () => 'Password:',
			dispose: () => { },
		});

		// eslint-disable-next-line ts-eslint-js/naming-convention
		(runInTerminalTool as unknown as { _registerCompletionNotification: (terminal: ITerminalInstance, termId: string, session: URI, commandName: string, toolSpecificData: IChatTerminalToolInvocationData, outputMonitor: { onDidDetectInputNeeded: Event<void>; onDidDetectSensitiveInputNeeded: Event<void>; continueMonitoringAsync: () => void; dispose: () => void }) => void })
			._registerCompletionNotification(terminalInstance, termId, sessionResource, 'ssh host', toolSpecificData, outputMonitor);

		// Fire inputNeeded — this simulates the output monitor detecting a prompt
		inputNeededEmitter.fire();
		strictEqual(capturedSteeringRequests.length, 1, 'Should send steering request for input needed');

		// The key assertion: fg terminal association is preserved (not deleted)
		ok(runInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Session terminal association should be preserved for fg reuse');
		strictEqual(runInTerminalTool.sessionTerminalAssociations.get(sessionResource)!.isBackground, false, 'Terminal should remain foreground');

		// After command finishes, the fg association still persists
		commandFinishedEmitter.fire({ exitCode: 0 });
		strictEqual(capturedSteeringRequests.length, 2, 'Should send a completion steering request');
		ok(capturedSteeringRequests[1].message.includes('command completed.'), 'Successful completion should be reported without qualification');
		ok(!capturedSteeringRequests[1].message.includes('exit code 0'), 'Successful completion should not print exit code 0 to chat');
		ok(runInTerminalTool.sessionTerminalAssociations.has(sessionResource), 'Session terminal association should still be preserved after command finishes');
		strictEqual(runInTerminalTool.sessionTerminalAssociations.get(sessionResource)!.isBackground, false, 'Terminal should still be foreground after command finishes');
	});

	test('should only treat data written to the terminal as pending input, not shell output', async () => {
		runInTerminalTool.disableProcessIdAssociation();
		// The mocked command finishes immediately; don't wait a real second per idle poll.
		setConfig(TerminalChatAgentToolsSettingId.IdlePollInterval, 1);
		await invokeToolTest({ command: 'echo hello' });
		const toolTerminal = runInTerminalTool.sessionTerminalAssociations.get(LocalChatSessionUri.forSession('run-in-terminal-test'));
		ok(toolTerminal, 'Expected the tool terminal to be associated with the session');

		// A shell printing its prompt must not make the next command clear the prompt first
		onDataEmitter.fire('PS C:\\> ');
		const afterShellOutput = toolTerminal.receivedUserInput;
		onDidInputDataEmitter.fire('partial input');
		const afterInput = toolTerminal.receivedUserInput;
		createdTerminalInstance.dispose();

		deepStrictEqual({ afterShellOutput, afterInput }, { afterShellOutput: false, afterInput: true });
	});

	suite('auto approve warning acceptance mechanism', () => {
		test('should require confirmation for auto-approvable commands when warning not accepted', async () => {
			setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, true);
			setAutoApprove({
				echo: true
			});

			clearAutoApproveWarningAcceptedState();

			assertConfirmationRequired(await executeToolTest({ command: 'echo hello world' }), 'Run `bash` command?');
		});

		test('should include autoApproveInfo when command would be auto-approved but warning not accepted', async () => {
			setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, true);
			setAutoApprove({
				echo: true
			});

			clearAutoApproveWarningAcceptedState();

			const result = await executeToolTest({ command: 'echo hello world' });
			assertConfirmationRequired(result, 'Run `bash` command?');

			// autoApproveInfo should be set so the confirmation widget knows to auto-approve
			// after the user accepts the warning modal
			const terminalData = result!.toolSpecificData as IChatTerminalToolInvocationData;
			ok(terminalData.autoApproveInfo, 'autoApproveInfo should be set for commands that would be auto-approved');
		});

		test('should auto-approve commands when both auto-approve enabled and warning accepted', async () => {
			setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, true);
			setAutoApprove({
				echo: true
			});

			assertAutoApproved(await executeToolTest({ command: 'echo hello world' }));
		});

		test('should require confirmation when auto-approve disabled regardless of warning acceptance', async () => {
			setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, false);
			setAutoApprove({
				echo: true
			});

			const result = await executeToolTest({ command: 'echo hello world' });
			assertConfirmationRequired(result, 'Run `bash` command?');
		});
	});

	suite('input-needed steering text', () => {
		function buildSteeringText(hungHint: 'none' | 'timeout' | 'idleSilence'): string {
			const sessionResource = LocalChatSessionUri.forSession('input-needed-steering-session');
			// eslint-disable-next-line ts-eslint-js/naming-convention
			return (runInTerminalTool as unknown as { _buildInputNeededSteeringText(s: URI, t: string, h: 'none' | 'timeout' | 'idleSilence'): string })
				._buildInputNeededSteeringText(sessionResource, 'test-term-id', hungHint);
		}

		test('none mode does not mention timeout, idle silence, or kill_terminal', () => {
			const text = buildSteeringText('none');
			ok(!text.toLowerCase().includes('timeout'), 'Expected no mention of timeout in the input-needed (none) hint');
			ok(!text.toLowerCase().includes('no output'), 'Expected no mention of idle silence in the input-needed (none) hint');
			ok(!text.includes(TerminalToolId.KillTerminal), 'Expected kill_terminal not to be advertised in the input-needed (none) hint');
		});

		test('timeout mode advertises kill_terminal and mentions timeout', () => {
			const text = buildSteeringText('timeout');
			ok(text.toLowerCase().includes('timeout'), 'Expected timeout hint to mention "timeout"');
			ok(text.includes(TerminalToolId.KillTerminal), 'Expected timeout hint to advertise kill_terminal');
		});

		test('idleSilence mode advertises kill_terminal without saying "timeout"', () => {
			const text = buildSteeringText('idleSilence');
			ok(!text.toLowerCase().includes('timeout'), 'Idle-silence hint must not refer to a timeout');
			ok(text.toLowerCase().includes('no output'), 'Expected idle-silence hint to describe the no-output condition');
			ok(text.includes(TerminalToolId.KillTerminal), 'Expected idle-silence hint to advertise kill_terminal');
		});
	});

	suite('unique rules deduplication', () => {
		test('should properly deduplicate rules with same sourceText in auto-approve info', async () => {
			setAutoApprove({
				echo: true
			});

			const result = await executeToolTest({ command: 'echo hello && echo world' });
			assertAutoApproved(result);

			const autoApproveInfo = (result!.toolSpecificData as IChatTerminalToolInvocationData).autoApproveInfo!;
			ok(autoApproveInfo);
			ok(autoApproveInfo.value.includes('Auto approved by rule '), 'should contain singular "rule", not plural');
			strictEqual(count(autoApproveInfo.value, 'echo'), 1);
		});
	});

	suite('session auto approval', () => {
		test('should auto approve all commands when session has auto approval enabled', async () => {
			const sessionId = 'test-session-123';
			const sessionResource = LocalChatSessionUri.forSession(sessionId);
			const terminalChatService = instantiationService.get(ITerminalChatService);

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'rm dangerous-file.txt',
					explanation: 'Remove a file',
					goal: 'Remove a file',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams,
				chatSessionResource: sessionResource
			} as IToolInvocationPreparationContext;

			let result = await runInTerminalTool.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result);

			terminalChatService.setChatSessionAutoApproval(sessionResource, true);

			result = await runInTerminalTool.prepareToolInvocation(context, CancellationToken.None);
			assertAutoApproved(result);

			const terminalData = result!.toolSpecificData as IChatTerminalToolInvocationData;
			ok(terminalData.autoApproveInfo, 'Expected autoApproveInfo to be defined');
			ok(terminalData.autoApproveInfo.value.includes('Auto approved for this session'), 'Expected session approval message');
		});

		test('should bypass terminal auto-approve feature in Autopilot mode', async () => {
			setAutoApprove({
				curl: false
			});

			const sessionResource = LocalChatSessionUri.forSession('autopilot-session');
			instantiationService.stub(IChatWidgetService, {
				getWidgetBySessionResource: (() => ({ input: { currentModeInfo: { permissionLevel: ChatPermissionLevel.Autopilot } } })) as unknown as IChatWidgetService['getWidgetBySessionResource'],
				lastFocusedWidget: undefined,
			});

			const autopilotRunInTerminalTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));
			const result = await autopilotRunInTerminalTool.prepareToolInvocation({
				parameters: {
					command: 'curl https://example.com',
					explanation: 'Fetch a URL',
					goal: 'Download content',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams,
				chatSessionResource: sessionResource,
			} as IToolInvocationPreparationContext, CancellationToken.None);

			assertAutoApproved(result);
			const terminalData = result!.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.autoApproveInfo, undefined, 'Expected no terminal auto-approve info in Autopilot mode');
		});

		test('should bypass terminal auto-approve feature in Bypass Approvals mode', async () => {
			setAutoApprove({
				curl: false
			});

			const sessionResource = LocalChatSessionUri.forSession('bypass-session');
			instantiationService.stub(IChatWidgetService, {
				getWidgetBySessionResource: (() => ({ input: { currentModeInfo: { permissionLevel: ChatPermissionLevel.AutoApprove } } })) as unknown as IChatWidgetService['getWidgetBySessionResource'],
				lastFocusedWidget: undefined,
			});

			const bypassRunInTerminalTool = store.add(instantiationService.createInstance(TestRunInTerminalTool));
			const result = await bypassRunInTerminalTool.prepareToolInvocation({
				parameters: {
					command: 'curl https://example.com',
					explanation: 'Fetch a URL',
					goal: 'Download content',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams,
				chatSessionResource: sessionResource,
			} as IToolInvocationPreparationContext, CancellationToken.None);

			assertAutoApproved(result);
			const terminalData = result!.toolSpecificData as IChatTerminalToolInvocationData;
			strictEqual(terminalData.autoApproveInfo, undefined, 'Expected no terminal auto-approve info in Bypass Approvals mode');
		});
	});

	suite('TerminalProfileFetcher', () => {
		suite('getCopilotProfile', () => {
			(isWindows ? test : test.skip)('should return custom profile when configured', async () => {
				runInTerminalTool.setBackendOs(OperatingSystem.Windows);
				const customProfile = Object.freeze({ path: 'C:\\Windows\\System32\\cmd.exe', args: ['/V:ON'] });
				setConfig(TerminalChatAgentToolsSettingId.TerminalProfileWindows, customProfile);

				const result = await runInTerminalTool.profileFetcher.getCopilotProfile();
				strictEqual(result, customProfile);
			});

			(isLinux ? test : test.skip)('should fall back to default shell when no custom profile is configured', async () => {
				runInTerminalTool.setBackendOs(OperatingSystem.Linux);
				setConfig(TerminalChatAgentToolsSettingId.TerminalProfileLinux, null);

				const result = await runInTerminalTool.profileFetcher.getCopilotProfile();
				strictEqual(typeof result, 'object');
				strictEqual((result as ITerminalProfile).path, 'bash');
			});
		});
	});

	suite('denial info in disclaimers', () => {
		function getDisclaimerValue(disclaimer: string | IMarkdownString | undefined): string | undefined {
			if (!disclaimer) {
				return undefined;
			}
			return typeof disclaimer === 'string' ? disclaimer : disclaimer.value;
		}

		test('should include denial reason in disclaimer when command is denied by rule', async () => {
			setAutoApprove({
				npm: { approve: false }
			});
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Build the project',
				goal: 'Build the project'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			const disclaimerValue = getDisclaimerValue(result?.confirmationMessages?.disclaimer);
			ok(disclaimerValue, 'Expected disclaimer to be defined');
			ok(disclaimerValue.includes('denied'), 'Expected disclaimer to mention denial');
			ok(disclaimerValue.includes('npm'), 'Expected disclaimer to mention the denied rule');
		});

		test('should include link to settings in denial disclaimer', async () => {
			setAutoApprove({
				rm: { approve: false }
			});
			const result = await executeToolTest({
				command: 'rm -rf temp',
				explanation: 'Remove temp folder',
				goal: 'Remove temp folder'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			ok(result?.confirmationMessages?.disclaimer, 'Expected disclaimer to be defined');
			// The disclaimer should have trusted commands enabled for settings links
			const disclaimer = result.confirmationMessages.disclaimer;
			ok(typeof disclaimer !== 'string' && disclaimer.isTrusted, 'Expected disclaimer to be trusted for command links');
		});

		test('should include denial reason for multiple denied sub-commands', async () => {
			setAutoApprove({
				rm: { approve: false },
				sudo: { approve: false }
			});
			const result = await executeToolTest({
				command: 'sudo rm -rf /',
				explanation: 'Dangerous command',
				goal: 'Dangerous command'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			const disclaimerValue = getDisclaimerValue(result?.confirmationMessages?.disclaimer);
			ok(disclaimerValue, 'Expected disclaimer to be defined');
			ok(disclaimerValue.includes('denied'), 'Expected disclaimer to mention denial');
		});

		test('should not include denial info when auto-approve is disabled', async () => {
			setConfig(TerminalChatAgentToolsSettingId.EnableAutoApprove, false);
			setAutoApprove({
				npm: { approve: false }
			});
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Build the project',
				goal: 'Build the project'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			// When auto-approve is disabled, there should be no denial-related disclaimer
			const disclaimerValue = getDisclaimerValue(result?.confirmationMessages?.disclaimer);
			if (disclaimerValue) {
				ok(!disclaimerValue.includes('denied'), 'Should not mention denial when auto-approve is disabled');
			}
		});

		test('should not include denial info for commands that are simply not approved', async () => {
			// Command is not in auto-approve list, but not explicitly denied
			setAutoApprove({
				echo: true
			});
			const result = await executeToolTest({
				command: 'npm run build',
				explanation: 'Build the project',
				goal: 'Build the project'
			});

			assertConfirmationRequired(result, 'Run `bash` command?');
			// There should be no denial disclaimer since npm is not explicitly denied
			const disclaimerValue = getDisclaimerValue(result?.confirmationMessages?.disclaimer);
			if (disclaimerValue) {
				ok(!disclaimerValue.includes('denied'), 'Should not mention denial for non-denied commands');
			}
		});
	});

	suite('ConfirmTerminalCommandTool', () => {
		test('should require confirmation when sandbox is enabled but sandbox rewriting is disabled', async () => {
			sandboxEnabled = true;

			const { ConfirmTerminalCommandTool } = await import('../../browser/tools/runInTerminalConfirmationTool.js');
			const confirmTool = store.add(instantiationService.createInstance(ConfirmTerminalCommandTool));

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'ping google.com',
					explanation: 'Ping google.com',
					goal: 'Ping google.com',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams
			} as IToolInvocationPreparationContext;

			const result = await confirmTool.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result);
		});

		test('should require confirmation when sandbox is disabled', async () => {
			sandboxEnabled = false;
			setAutoApprove({});

			const { ConfirmTerminalCommandTool } = await import('../../browser/tools/runInTerminalConfirmationTool.js');
			const confirmTool = store.add(instantiationService.createInstance(ConfirmTerminalCommandTool));

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'echo hello',
					explanation: 'Print hello',
					goal: 'Print hello',
					mode: 'sync',
					timeout: 30000,
				} as IRunInTerminalInputParams
			} as IToolInvocationPreparationContext;

			const result = await confirmTool.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result);
		});

		test('should surface a sandbox-bypass title and reason when sandboxBypass is set, even with sandbox disabled', async () => {
			sandboxEnabled = false;
			setAutoApprove({});

			const { ConfirmTerminalCommandTool } = await import('../../browser/tools/runInTerminalConfirmationTool.js');
			const confirmTool = store.add(instantiationService.createInstance(ConfirmTerminalCommandTool));

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'cat ~/secret',
					explanation: 'Read secret',
					goal: 'Read secret',
					mode: 'sync',
					timeout: 30000,
					sandboxBypass: true,
					sandboxBypassReason: 'Needs access outside the workspace',
				} as IRunInTerminalInputParams
			} as IToolInvocationPreparationContext;

			const result = await confirmTool.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result, 'Run in terminal outside the sandbox?');
			const message = result!.confirmationMessages!.message;
			const messageText = typeof message === 'string' ? message : message?.value ?? '';
			ok(/outside the sandbox/i.test(messageText), `expected message to mention the sandbox, got: ${messageText}`);
			ok(messageText.includes('Needs access outside the workspace'), `expected message to include the reason, got: ${messageText}`);
		});

		test('should force a sandbox-bypass confirmation even when the command would be auto-approved', async () => {
			sandboxEnabled = false;
			setAutoApprove({ cat: true });

			const { ConfirmTerminalCommandTool } = await import('../../browser/tools/runInTerminalConfirmationTool.js');
			const confirmTool = store.add(instantiationService.createInstance(ConfirmTerminalCommandTool));

			const context: IToolInvocationPreparationContext = {
				parameters: {
					command: 'cat ~/secret',
					explanation: 'Read secret',
					goal: 'Read secret',
					mode: 'sync',
					timeout: 30000,
					sandboxBypass: true,
				} as IRunInTerminalInputParams
			} as IToolInvocationPreparationContext;

			const result = await confirmTool.prepareToolInvocation(context, CancellationToken.None);
			assertConfirmationRequired(result, 'Run in terminal outside the sandbox?');
		});
	});
});

suite('ChatAgentToolsContribution - tool registration refresh', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let instantiationService: TestInstantiationService;
	let configurationService: TestConfigurationService;
	let registeredToolData: Map<string, IToolData>;
	let pendingToolDataRegistration: DeferredPromise<void> | undefined;
	let sandboxEnabled: boolean;

	setup(() => {
		configurationService = new TestConfigurationService();
		configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, true);
		registeredToolData = new Map();
		pendingToolDataRegistration = undefined;
		sandboxEnabled = false;

		const logService = new NullLogService();
		const fileService = store.add(new FileService(logService));
		const fileSystemProvider = new TestIPCFileSystemProvider();
		store.add(fileService.registerProvider(Schemas.file, fileSystemProvider));

		const terminalServiceDisposeEmitter = store.add(new Emitter<ITerminalInstance>());
		const chatServiceDisposeEmitter = store.add(new Emitter<{ sessionResources: URI[]; reason: 'cleared' }>());
		const chatSessionArchivedEmitter = store.add(new Emitter<IAgentSession>());

		instantiationService = workbenchInstantiationService({
			configurationService: () => configurationService,
			fileService: () => fileService,
		}, store);

		instantiationService.stub(IChatService, {
			onDidDisposeSession: chatServiceDisposeEmitter.event,
			getSession: () => undefined,
		});
		instantiationService.stub(IAgentSessionsService, {
			onDidChangeSessionArchivedState: chatSessionArchivedEmitter.event,
			model: {
				onDidChangeSessionArchivedState: chatSessionArchivedEmitter.event,
			} as IAgentSessionsService['model']
		});
		const terminalInstancesChangedEmitter = store.add(new Emitter<void>());
		instantiationService.stub(ITerminalService, {
			onDidDisposeInstance: terminalServiceDisposeEmitter.event,
			onDidChangeInstances: terminalInstancesChangedEmitter.event,
			foregroundInstances: [],
			setNextCommandId: async () => { }
		});
		instantiationService.stub(ITerminalChatService, store.add(instantiationService.createInstance(TerminalChatService)));
		instantiationService.stub(IHistoryService, {
			getLastActiveWorkspaceRoot: () => undefined
		});

		const terminalSandboxService: ITerminalSandboxService = {
			_serviceBrand: undefined,
			isEnabled: async () => sandboxEnabled,
			isSandboxAllowNetworkEnabled: async () => false,
			wrapCommand: async (command: string) => ({
				command: `sandbox:${command}`,
				isSandboxWrapped: true,
			}),
			checkFileAccess: async () => ({ allowed: true, denied: [] }),
			getSandboxConfigPath: async () => sandboxEnabled ? '/tmp/sandbox.json' : undefined,
			checkForSandboxingPrereqs: async () => ({ enabled: sandboxEnabled, sandboxConfigPath: sandboxEnabled ? '/tmp/sandbox.json' : undefined, failedCheck: undefined }),
			getTempDir: () => undefined,
			setNeedsForceUpdateConfigFile: () => { },
			getOS: async () => OperatingSystem.Linux,
			getResolvedNetworkDomains: () => ({ allowedDomains: [], deniedDomains: [] }),
			getMissingSandboxDependencies: async () => [],
			installMissingSandboxDependencies: async () => ({ exitCode: 0 }),
			runSandboxRemediation: async () => ({ exitCode: 0 }),
			runSandboxCommand: async () => ({ exitCode: 0 }),
		};
		instantiationService.stub(ITerminalSandboxService, terminalSandboxService);

		const treeSitterLibraryService = store.add(instantiationService.createInstance(TreeSitterLibraryService));
		treeSitterLibraryService.isTest = true;
		instantiationService.stub(ITreeSitterLibraryService, treeSitterLibraryService);

		instantiationService.stub(ITerminalProfileResolverService, {
			getDefaultProfile: async () => ({ path: 'bash' } as ITerminalProfile)
		});

		const contextKeyService = instantiationService.get(IContextKeyService);
		const registeredToolImpls = new Map<string, IToolImpl>();
		const mockToolsService: Partial<ILanguageModelToolsService> = {
			_serviceBrand: undefined,
			onDidChangeTools: Event.None,
			registerToolData(toolData: IToolData) {
				registeredToolData.set(toolData.id, toolData);
				pendingToolDataRegistration?.complete();
				return toDisposable(() => registeredToolData.delete(toolData.id));
			},
			registerToolImplementation(id: string, tool: IToolImpl) {
				registeredToolImpls.set(id, tool);
				return toDisposable(() => registeredToolImpls.delete(id));
			},
			registerTool(toolData: IToolData, tool: IToolImpl) {
				registeredToolData.set(toolData.id, toolData);
				registeredToolImpls.set(toolData.id, tool);
				return toDisposable(() => {
					registeredToolData.delete(toolData.id);
					registeredToolImpls.delete(toolData.id);
					if (isDisposable(tool)) {
						tool.dispose();
					}
				});
			},
			getTools() {
				return registeredToolData.values();
			},
			executeToolSet: new ToolSet('execute', 'execute', Codicon.play, ToolDataSource.Internal, undefined, undefined, undefined, undefined, undefined, contextKeyService),
			readToolSet: new ToolSet('read', 'read', Codicon.book, ToolDataSource.Internal, undefined, undefined, undefined, undefined, undefined, contextKeyService),
		};
		instantiationService.stub(ILanguageModelToolsService, mockToolsService as ILanguageModelToolsService);
		instantiationService.stub(ILanguageModelToolsConfirmationService, { registerConfirmationContribution: () => toDisposable(() => { }) });

		instantiationService.stub(IToolResultCompressor, {
			_serviceBrand: undefined,
			registerFilter: () => { },
			registerCache: () => { },
			maybeCompress: () => undefined,
		});
	});

	async function waitForToolDataRegistration(trigger: () => void): Promise<void> {
		const registration = new DeferredPromise<void>();
		pendingToolDataRegistration = registration;
		try {
			trigger();
			await registration.p;
		} finally {
			pendingToolDataRegistration = undefined;
		}
	}

	async function createContribution(): Promise<ChatAgentToolsContribution> {
		let contribution: ChatAgentToolsContribution | undefined;
		await waitForToolDataRegistration(() => {
			contribution = store.add(instantiationService.createInstance(ChatAgentToolsContribution));
		});
		ok(contribution);
		return contribution;
	}

	test('should register run_in_terminal tool on construction', async () => {
		await createContribution();
		ok(registeredToolData.has(TerminalToolId.RunInTerminal), 'Expected run_in_terminal tool to be registered');
	});

	for (const { key, enabledValue, disabledValue, source } of [
		{ key: TerminalChatAgentToolsSettingId.EnableAutoApprove, enabledValue: true, disabledValue: false, source: ConfigurationTarget.USER },
		{ key: ChatConfiguration.GlobalAutoApprove, enabledValue: true, disabledValue: false, source: ConfigurationTarget.USER },
		{ key: ChatConfiguration.DefaultPermissionLevel, enabledValue: ChatPermissionLevel.AutoApprove, disabledValue: ChatPermissionLevel.Default, source: ConfigurationTarget.USER },
		{ key: ChatConfiguration.DefaultPermissionLevel, enabledValue: ChatPermissionLevel.Autopilot, disabledValue: ChatPermissionLevel.Default, source: ConfigurationTarget.USER },
		{ key: ChatConfiguration.DefaultPermissionLevel, enabledValue: ChatPermissionLevel.AutoApprove, disabledValue: ChatPermissionLevel.Default, source: ConfigurationTarget.WORKSPACE },
	]) {
		test(`should refresh elevation guidance when ${key} changes to ${enabledValue} and back (source ${source})`, async () => {
			await configurationService.setUserConfiguration(TerminalChatAgentToolsSettingId.EnableAutoApprove, false);
			await configurationService.setUserConfiguration(ChatConfiguration.GlobalAutoApprove, false);
			await configurationService.setUserConfiguration(ChatConfiguration.DefaultPermissionLevel, ChatPermissionLevel.Default);
			await createContribution();

			const hasElevationGuidance = () => registeredToolData.get(TerminalToolId.RunInTerminal)?.modelDescription.includes('sudo');
			const guidanceStates = [hasElevationGuidance()];
			for (const value of [enabledValue, disabledValue]) {
				await configurationService.setUserConfiguration(key, value);
				await waitForToolDataRegistration(() => {
					configurationService.onDidChangeConfigurationEmitter.fire({
						affectsConfiguration: candidate => candidate === key,
						affectedKeys: new Set([key]),
						source,
						change: null!,
					});
				});
				guidanceStates.push(hasElevationGuidance());
			}

			deepStrictEqual(guidanceStates, [false, true, false]);
		});
	}

	test('should refresh run_in_terminal tool data when sandbox setting changes', async () => {
		await createContribution();

		const toolDataBefore = registeredToolData.get(TerminalToolId.RunInTerminal);
		ok(toolDataBefore, 'Expected run_in_terminal tool to be registered');
		const propertiesBefore = toolDataBefore.inputSchema?.properties as Record<string, object> | undefined;
		ok(!propertiesBefore?.['requestUnsandboxedExecution'], 'Expected no requestUnsandboxedExecution before enabling sandbox');

		await waitForToolDataRegistration(() => {
			// Enable sandbox and fire config change
			sandboxEnabled = true;
			configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxEnabled, AgentSandboxEnabledValue.On);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxEnabled,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxEnabled]),
				source: ConfigurationTarget.USER,
				change: null!,
			});
		});

		const toolDataAfter = registeredToolData.get(TerminalToolId.RunInTerminal);
		ok(toolDataAfter, 'Expected run_in_terminal tool to still be registered');
		const propertiesAfter = toolDataAfter.inputSchema?.properties as Record<string, object> | undefined;
		ok(propertiesAfter?.['requestUnsandboxedExecution'], 'Expected requestUnsandboxedExecution after enabling sandbox');
	});

	test('should refresh run_in_terminal tool data when unsandboxed command allowance changes', async () => {
		sandboxEnabled = true;
		await createContribution();

		const toolDataBefore = registeredToolData.get(TerminalToolId.RunInTerminal);
		ok(toolDataBefore, 'Expected run_in_terminal tool to be registered');
		const propertiesBefore = toolDataBefore.inputSchema?.properties as Record<string, object> | undefined;
		ok(propertiesBefore?.['requestUnsandboxedExecution'], 'Expected requestUnsandboxedExecution before disabling unsandboxed commands');

		await waitForToolDataRegistration(() => {
			configurationService.setUserConfiguration(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands, false);
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: (key: string) => key === AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands,
				affectedKeys: new Set([AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands]),
				source: ConfigurationTarget.USER,
				change: null!,
			});
		});

		const toolDataAfter = registeredToolData.get(TerminalToolId.RunInTerminal);
		ok(toolDataAfter, 'Expected run_in_terminal tool to still be registered');
		const propertiesAfter = toolDataAfter.inputSchema?.properties as Record<string, object> | undefined;
		ok(!propertiesAfter?.['requestUnsandboxedExecution'], 'Expected requestUnsandboxedExecution to be removed after disabling unsandboxed commands');
	});

	test('should refresh run_in_terminal tool data when sandbox network setting changes', async () => {
		sandboxEnabled = true;
		await createContribution();

		const toolDataBefore = registeredToolData.get(TerminalToolId.RunInTerminal);
		ok(toolDataBefore, 'Expected run_in_terminal tool to be registered');

		await waitForToolDataRegistration(() => {
			// Fire network config change
			configurationService.onDidChangeConfigurationEmitter.fire({
				affectsConfiguration: (key: string) => key === AgentNetworkDomainSettingId.AllowedNetworkDomains,
				affectedKeys: new Set([AgentNetworkDomainSettingId.AllowedNetworkDomains]),
				source: ConfigurationTarget.USER,
				change: null!,
			});
		});

		const toolDataAfter = registeredToolData.get(TerminalToolId.RunInTerminal);
		ok(toolDataAfter, 'Expected run_in_terminal tool to still be registered after network setting change');
	});

});
