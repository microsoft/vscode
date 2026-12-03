/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { ActionBar } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, observableValue, type IReader } from '../../../../../../base/common/observable.js';
import { isMacintosh, isWeb, isWindows } from '../../../../../../base/common/platform.js';
import { basename, extname } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { LOCAL_AGENT_HOST_AUTHORITY, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { ArtifactIntegrationsSettingId, ArtifactRun, ArtifactSnapshot, IArtifactModel } from '../../../../../../platform/artifactIntegrations/common/artifactIntegration.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileContent, IFileService, IFileStatWithMetadata } from '../../../../../../platform/files/common/files.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { GitHubCommit } from '../../../../../../platform/github/common/githubQueryService.js';
import { GitHubRequestError } from '../../../../../../platform/github/common/githubTypes.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { NullSharedWebContentExtractorService } from '../../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { getChatPillEntryHoverActions, type IChatPillEntry } from '../../../../../browser/chatPills.js';
import { ChatPillHoverCache } from '../../../../../browser/chatPillHover.js';
import { FileDownload } from '../../../../files/browser/fileImportExport.js';
import { IChatImageCarouselOptions, IChatImageCarouselService } from '../../../../chat/browser/chatImageCarouselService.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { ChatResponseModelChangeReason, ChatResponseResource, IChatChangeEvent, IChatModel, IChatProgressResponseContent, IChatRequestModel, IChatResponseModel, IResponse } from '../../../../chat/common/model/chatModel.js';
import { ChatToolInvocation } from '../../../../chat/common/model/chatProgressTypes/chatToolInvocation.js';
import { ToolDataSource } from '../../../../chat/common/tools/languageModelToolsService.js';
import { ChatConfiguration } from '../../../../chat/common/constants.js';
import { IWorkbenchGitHubService } from '../../../../../services/github/common/githubService.js';
import { buildSessionArtifactSections, sessionArtifactLocationText, SessionArtifacts, type ISessionArtifactActions } from '../../../browser/chat/sessionArtifacts.js';
import { type IChat, type IGitHubInfo, type ISession, type ISessionArtifact, type ISessionWorkspace, SessionArtifactKind } from '../../../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { hashSessionIdForTelemetry } from '../../../common/sessionsTelemetry.js';
import { IGitHubService as ISessionsGitHubService } from '../../../browser/github/githubService.js';
import { OPEN_PULL_REQUEST_CHANGES_ACTION_ID } from '../../../common/github/types.js';
import { getSessionGitHubReferences } from '../../../common/github/sessionGitHubReferences.js';
import { ISessionHost } from '../../../../../services/sessions/browser/sessionHost.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { ISessionGridPane } from '../../../../../services/sessions/browser/sessionGridPane.js';
import { ITestSessionWithChat } from '../sessionHostTestUtils.js';

suite('Session Artifacts', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => sinon.restore());

	const actions: ISessionArtifactActions = {
		recordOpen() { },
		openExternal() { },
		openResource() { },
		openImages() { },
		async downloadImage() { },
		copy() { },
		openPullRequestChanges() { },
	};

	/** Stands in for the label service: a path without its scheme, tildified and relative to the mounted `~/repo` folder. */
	const labelService = {
		getUriLabel: (uri: URI, options?: { relative?: boolean }) => {
			const path = uri.path.replace('/home/alice', '~');
			return options?.relative ? path.replace(/^~\/repo\/?/, '') : path;
		},
	};

	/**
	 * A record whose main integration presents it, in a pill of its own when the integration assigns a group ID. Records
	 * bound to the same resource key are aliases, and runs give a record state of its own.
	 */
	function integratedSnapshot(id: string, groupId: string | undefined, changes: { readonly resourceKey?: string; readonly runs?: number } = {}): ArtifactSnapshot {
		return {
			authority: { id: 'client', targetHost: 'host', location: 'client' }, session: 'session',
			artifact: { id, label: id, resource: `https://example.test/${id}` },
			mainIntegrationId: 'integration',
			contributions: [{
				integrationId: 'integration', label: 'Integration', actions: [], options: [],
				configuration: { revision: 0, values: {}, generations: {}, disablements: {} },
				...(changes.resourceKey ? { resourceKey: changes.resourceKey } : {}),
				view: { availability: { kind: 'available' }, ...(groupId ? { groupId } : {}), sections: [], stateActions: [], generalActions: [], automationAvailability: [] },
			}],
			runs: Array.from({ length: changes.runs ?? 0 }, () => upcastPartial<ArtifactRun>({})),
		};
	}

	function createPresentation(entries: readonly ISessionArtifact[], info?: IGitHubInfo, commit?: GitHubCommit, getCommit?: ISessionsGitHubService['getCommit'], fromChat = false, workbenchGitHubService?: IWorkbenchGitHubService, followChat = false, integrations: boolean | ((artifactId: string) => ArtifactSnapshot) = false) {
		const withIntegrations = !!integrations;
		const artifacts = observableValue('artifacts', entries);
		const loading = observableValue('loading', false);
		const removed: string[] = [];
		const errors: string[] = [];
		const chatResource = URI.parse('chat-session://test/images');
		const chat = observableValue<IChat | undefined>('chat', upcastPartial<IChat>({ resource: chatResource }));
		const chatModels = observableValue<Iterable<IChatModel>>('chatModels', []);
		const openedImages: { resource: URI; options: IChatImageCarouselOptions | undefined }[] = [];
		const openedResources: URI[] = [];
		const downloadedResources: URI[] = [];
		const savedImages: { resource: URI; data: string }[] = [];
		const executedCommands: { id: string; args: unknown[] }[] = [];
		const activatedSessions: (ISession | undefined)[] = [];
		const paneHost = upcastPartial<ISessionHost>({ parent: undefined });
		const resourceDownloads: { resource: URI; name: string; isDirectory: boolean }[][] = [];
		let cancelDownload = false;
		let downloadError: Error | undefined;
		const telemetryEvents: { readonly name: string | undefined; readonly data: unknown }[] = [];
		let removalError: Error | undefined;
		const copied: string[] = [];
		let writeText = async (text: string) => { copied.push(text); };
		const gitHubInfo = observableValue<IGitHubInfo | undefined>('gitHubInfo', info);
		const browserUrls = observableValue<ReadonlySet<string>>('browserUrls', new Set());
		const root = URI.file('/repo');
		const workspace = observableValue<ISessionWorkspace | undefined>('workspace', {
			uri: root,
			label: 'repo',
			icon: Codicon.folder,
			requiresWorkspaceTrust: false,
			isVirtualWorkspace: false,
			folders: [{
				root,
				workingDirectory: root,
				name: 'repo',
				description: undefined,
				gitRepository: { uri: root, workTreeUri: undefined, baseBranchName: undefined, gitHubInfo },
			}],
		});
		const session = observableValue<ITestSessionWithChat | undefined>('session', new class extends mock<ITestSessionWithChat>() {
			override readonly sessionId = 'provider:session';
			override readonly resource = chatResource;
			override readonly mainChat = constObservable(upcastPartial<IChat>({ resource: chatResource }));
			override readonly artifacts = artifacts;
			override readonly loading = loading;
			override readonly capabilities = constObservable({ supportsMultipleChats: false, supportsRemoveArtifacts: true, supportsArtifactIntegrations: withIntegrations });
			override readonly workspace = workspace;
		}());
		const configurationService = new TestConfigurationService();
		disposables.add(configurationService.onDidChangeConfigurationEmitter);
		if (withIntegrations) {
			void configurationService.setUserConfiguration(ArtifactIntegrationsSettingId, true);
		}
		// Like the chat input toolbar, `followChat` resolves the dedicated GitHub pills for the focused chat.
		const gitHubReferences = derived(reader => getSessionGitHubReferences(session.read(reader), reader, followChat ? chat.read(reader) : fromChat ? upcastPartial<IChat>({ resource: chatResource, workspace }) : undefined));
		const presentation = disposables.add(new SessionArtifacts(
			session,
			chat,
			browserUrls,
			gitHubReferences,
			{ id: 'test-artifact-details', selected: constObservable(undefined), activeSection: constObservable(undefined), toggle() { }, release() { }, suspend: () => Disposable.None },
			new class extends mock<IClipboardService>() {
				override writeText(text: string): Promise<void> { return writeText(text); }
			}(),
			configurationService,
			new class extends mock<ILabelService>() {
				override readonly onDidChangeFormatters = Event.None;
				override readonly getUriLabel = labelService.getUriLabel;
			}(),
			new class extends mock<INotificationService>() {
				override error(error: string): void { errors.push(error); }
			}(),
			new class extends mock<IOpenerService>() {
				override async open(resource: URI): Promise<boolean> { openedResources.push(resource); return true; }
			}(),
			new class extends mock<ISessionsManagementService>() {
				override readonly onDidChangeSessions = Event.None;
				override async acquireArtifactIntegration(_session: ITestSessionWithChat, artifactId: string) {
					return withIntegrations ? { object: upcastPartial<IArtifactModel>({ snapshot: constObservable(typeof integrations === 'function' ? integrations(artifactId) : integratedSnapshot(artifactId, 'integration')) }), dispose() { } } : undefined;
				}
				override async removeSessionArtifact(_session: ITestSessionWithChat, artifactId: string): Promise<void> {
					removed.push(artifactId);
					if (removalError) {
						throw removalError;
					}
					artifacts.set(artifacts.get().filter(artifact => artifact.id !== artifactId), undefined);
				}
			}(),
			new class extends mock<IWorkspaceContextService>() {
				override readonly onDidChangeWorkspaceFolders = Event.None;
			}(),
			upcastPartial<ISessionsGitHubService>({ getCommit: getCommit ?? (() => commit ? Promise.resolve(commit) : new Promise(() => { })) }),
			new class extends mock<IInstantiationService>() {
				// Stands in for an integration presentation that contributes to its artifact, or for a file download.
				override createInstance = ((ctor: unknown, model?: IArtifactModel) => ctor === FileDownload ? {
					download: async (sources: { resource: URI; name: string; isDirectory: boolean }[]) => { resourceDownloads.push(sources); },
				} : {
					snapshot: model?.snapshot,
					decorate: (entry: IChatPillEntry) => entry,
					dispose() { },
				}) as IInstantiationService['createInstance'];
			}(),
			workbenchGitHubService ?? upcastPartial<IWorkbenchGitHubService>({ onDidChangeDefaultClient: Event.None, acquireDefaultAccountClient: () => new Promise(() => { }) }),
			new NullLogService(),
			new class extends mock<ITelemetryService>() {
				override publicLog2(eventName?: string, data?: unknown): void {
					telemetryEvents.push({ name: eventName, data });
				}
			}(),
			upcastPartial<IChatService>({ chatModels }),
			upcastPartial<IChatImageCarouselService>({
				openCarouselAtResource: async (resource, _data, options) => { openedImages.push({ resource, options }); },
			}),
			upcastPartial<IFileService>({
				readFile: async resource => {
					downloadedResources.push(resource);
					if (downloadError) {
						throw downloadError;
					}
					return upcastPartial<IFileContent>({ value: VSBuffer.fromString('original image bytes') });
				},
				resolve: async resource => upcastPartial<IFileStatWithMetadata>({ resource, name: basename(resource), isDirectory: !extname(resource) }),
				writeFile: async (resource, content) => {
					assert.ok(content instanceof VSBuffer);
					savedImages.push({ resource, data: content.toString() });
					return upcastPartial<IFileStatWithMetadata>({ resource });
				},
			}),
			upcastPartial<IFileDialogService>({
				defaultFilePath: async () => URI.file('/downloads'),
				showSaveDialog: async options => cancelDownload ? undefined : options.defaultUri,
			}),
			new NullSharedWebContentExtractorService(),
			new class extends mock<ICommandService>() {
				override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
					executedCommands.push({ id, args });
					return undefined;
				}
			}(),
			upcastPartial<ISessionsService>({
				gridHost: upcastPartial<ISessionHost>({}),
				// The pane of the grid the artifacts' host is in, which shows the session.
				getPaneOfHost: host => host === paneHost ? upcastPartial<ISessionGridPane>({ session }) : undefined,
				activatePane: pane => { activatedSessions.push(pane?.session.get()); },
			}),
			paneHost,
		));
		return {
			presentation, session, chat, chatModels, openedImages, openedResources, configurationService, artifacts, loading, workspace, gitHubInfo, gitHubReferences, browserUrls, removed, errors, telemetryEvents, downloadedResources, savedImages, executedCommands, activatedSessions, resourceDownloads, copied,
			setWriteText: (write: (text: string) => Promise<void>) => { writeText = write; },
			setRemovalError: (error: Error | undefined) => { removalError = error; },
			setCancelDownload: () => { cancelDownload = true; },
			setDownloadError: (error: Error) => { downloadError = error; },
		};
	}

	function createImageModel(resource: URI, toolCallId = 'image-call') {
		const invocation = new ChatToolInvocation({
			invocationMessage: 'Generating images',
			toolSpecificData: { kind: 'input', rawInput: 'Draw two images', imageGeneration: {} },
		}, { id: 'image_generation', displayName: 'Generate Image', modelDescription: 'Generate Image', source: ToolDataSource.Internal }, toolCallId, undefined, {});
		const content: IChatProgressResponseContent[] = [invocation];
		const response = upcastPartial<IChatResponseModel>({
			response: upcastPartial<IResponse>({ value: content }),
			onDidChange: Event.None,
		});
		const requests = [upcastPartial<IChatRequestModel>({ response })];
		const model = upcastPartial<IChatModel>({
			sessionResource: resource,
			onDidChange: Event.None,
			getRequests: () => requests,
		});
		return { model, content, invocation, requests };
	}

	function visibleEntries(presentation: SessionArtifacts, reader?: IReader) {
		return {
			artifacts: presentation.sections.read(reader).flatMap(section => section.entries.map(entry => entry.id)),
			references: presentation.referenceSections.read(reader).flatMap(section => section.entries.map(entry => entry.id)),
		};
	}

	test('adds generated images to the artifacts pill as the tool completes and opens the originating conversation', async () => {
		const { presentation, chat, chatModels, openedImages, telemetryEvents } = createPresentation([]);
		const resource = chat.get()!.resource;
		const { model, invocation } = createImageModel(resource);
		chatModels.set([model], undefined);
		let entries: readonly IChatPillEntry[] = [];
		disposables.add(autorun(reader => { entries = presentation.sections.read(reader).flatMap(section => section.entries); }));
		const before = entries.length;
		const imageUri = URI.parse('vscode-agent-host://remote/generated-images/result?version=1');
		await invocation.didExecuteTool({
			content: [],
			toolSpecificData: { kind: 'generatedImage' },
			toolResultDetails: {
				input: 'Draw an image',
				output: [{ type: 'ref', uri: imageUri, mimeType: 'image/png' }],
			},
		});
		entries[0].open();

		assert.deepStrictEqual({
			before,
			images: entries.map(entry => ({ resource: entry.resource, removable: !!entry.promotedAction })),
			references: presentation.referenceSections.get(),
			opened: openedImages.map(opened => ({
				resource: opened.resource,
				sessionResource: opened.options?.sessionResource,
				additionalImages: opened.options?.additionalImages?.map(image => ({ uri: image.uri, mimeType: image.mimeType })),
			})),
			telemetry: telemetryEvents.map(event => (event.data as { itemSource?: string }).itemSource),
		}, {
			before: 0,
			images: [{ resource: imageUri, removable: false }],
			references: [],
			opened: [{ resource: imageUri, sessionResource: resource, additionalImages: [{ uri: imageUri, mimeType: 'image/png' }] }],
			telemetry: ['generatedImage'],
		});
	});

	test('restores embedded images, deduplicates recorded artifacts, and follows the displayed chat', async () => {
		const { presentation, chat, chatModels, artifacts } = createPresentation([]);
		const resource = chat.get()!.resource;
		const { model, content, invocation } = createImageModel(resource);
		await invocation.didExecuteTool({
			content: [],
			toolSpecificData: { kind: 'generatedImage' },
			toolResultDetails: { input: '', output: [{ type: 'embed', value: 'AQID', mimeType: 'image/png' }] },
		});
		content.splice(0, 1, invocation.toJSON());
		chatModels.set([model], undefined);
		const restored = presentation.sections.get().flatMap(section => section.entries);
		const recordedUri = ChatResponseResource.createUri(resource, 'image-call', 0, 'saved-name.png');
		artifacts.set([{ id: 'recorded', kind: SessionArtifactKind.File, label: 'Recorded Image', uri: recordedUri, isArtifact: true }], undefined);
		const deduplicated = presentation.sections.get().flatMap(section => section.entries);
		artifacts.set([], undefined);
		chat.set(upcastPartial<IChat>({ resource: URI.parse('chat-session://test/another-chat') }), undefined);
		const otherChat = presentation.sections.get();
		chat.set(upcastPartial<IChat>({ resource }), undefined);

		assert.deepStrictEqual({
			restored: restored.map(entry => entry.resource?.path),
			deduplicated: deduplicated.map(entry => ({ id: entry.id, removable: !!entry.promotedAction })),
			otherChat,
			returned: presentation.sections.get().flatMap(section => section.entries.map(entry => entry.id)),
		}, {
			restored: ['/tool/image-call/0/generated-image-9ece88a621bd.png'],
			deduplicated: [{ id: 'recorded', removable: true }],
			otherChat: [],
			returned: restored.map(entry => entry.id),
		});
	});

	test('coalesces a synchronous burst of model and response changes into one transcript scan and still follows live changes', async () => {
		const { presentation, chat, chatModels } = createPresentation([]);
		const resource = chat.get()!.resource;
		const { model: baseModel, content, invocation } = createImageModel(resource);
		const modelChanged = disposables.add(new Emitter<IChatChangeEvent>());
		const responseChanged = disposables.add(new Emitter<ChatResponseModelChangeReason>());
		let scans = 0;
		const response = upcastPartial<IChatResponseModel>({
			response: upcastPartial<IResponse>({ value: content }),
			onDidChange: responseChanged.event,
		});
		const requests = [upcastPartial<IChatRequestModel>({ response })];
		const model = upcastPartial<IChatModel>({
			sessionResource: baseModel.sessionResource,
			onDidChange: modelChanged.event,
			getRequests: () => { scans++; return requests; },
		});
		chatModels.set([model], undefined);
		let entries: readonly IChatPillEntry[] = [];
		disposables.add(autorun(reader => { entries = presentation.sections.read(reader).flatMap(section => section.entries); }));

		const scansBeforeBurst = scans;
		for (let i = 0; i < 50; i++) {
			modelChanged.fire({ kind: 'setHidden' });
			responseChanged.fire({ reason: 'other' });
		}
		const scansDuringBurst = scans - scansBeforeBurst;
		await timeout(10);
		const scansForBurst = scans - scansBeforeBurst;

		const imageUri = URI.parse('vscode-agent-host://remote/generated-images/live?version=1');
		await invocation.didExecuteTool({
			content: [],
			toolSpecificData: { kind: 'generatedImage' },
			toolResultDetails: { input: '', output: [{ type: 'ref', uri: imageUri, mimeType: 'image/png' }] },
		});
		responseChanged.fire({ reason: 'other' });
		await timeout(10);

		assert.deepStrictEqual({
			scansDuringBurst,
			scansAfterBurstAtMostTwo: scansForBurst <= 2,
			liveImages: entries.map(entry => entry.resource),
		}, {
			scansDuringBurst: 0,
			scansAfterBurstAtMostTwo: true,
			liveImages: [imageUri],
		});
	});

	for (const restored of [false, true]) {
		test(`shows newest response groups first without reversing generated image outputs (${restored ? 'restored' : 'live'})`, async () => {
			const { presentation, chat, chatModels, openedImages } = createPresentation([]);
			const resource = chat.get()!.resource;
			const older = createImageModel(resource, 'older');
			const newer = createImageModel(resource, 'newer');
			for (const generation of [older, newer]) {
				await generation.invocation.didExecuteTool({
					content: [],
					toolSpecificData: { kind: 'generatedImage' },
					toolResultDetails: {
						input: 'Draw two images',
						output: [
							{ type: 'embed', value: 'AQID', mimeType: 'image/png' },
							{ type: 'embed', value: 'BAUG', mimeType: 'image/png' },
						],
					},
				});
				if (restored) {
					generation.content.splice(0, 1, generation.invocation.toJSON());
				}
			}
			older.requests.push(...newer.requests);
			const chronologicalRequests = older.requests.slice();
			chatModels.set([older.model], undefined);
			const entries = presentation.sections.get()[0].entries;
			entries[0].open();

			assert.deepStrictEqual({
				images: entries.map(entry => entry.resource?.path),
				requestOrderPreserved: older.requests.every((request, index) => request === chronologicalRequests[index]),
				opened: openedImages.map(image => ({
					path: image.resource.path,
					collection: image.options?.additionalImages?.map(image => image.uri.path),
				})),
			}, {
				images: [
					'/tool/newer/0/generated-image-c82ff7ca77f5.png',
					'/tool/newer/1/generated-image-9db2dff89263.png',
					'/tool/older/0/generated-image-d61868c3de35.png',
					'/tool/older/1/generated-image-6840071a8bab.png',
				],
				requestOrderPreserved: true,
				opened: [{
					path: '/tool/newer/0/generated-image-c82ff7ca77f5.png',
					collection: [
						'/tool/newer/0/generated-image-c82ff7ca77f5.png',
						'/tool/newer/1/generated-image-9db2dff89263.png',
						'/tool/older/0/generated-image-d61868c3de35.png',
						'/tool/older/1/generated-image-6840071a8bab.png',
					],
				}],
			});
		});
	}

	test('opens generated images normally when the chat carousel is disabled', async () => {
		const { presentation, chat, chatModels, configurationService, openedImages, openedResources } = createPresentation([]);
		await configurationService.setUserConfiguration(ChatConfiguration.ImageCarouselEnabled, false);
		const { model, invocation } = createImageModel(chat.get()!.resource);
		const uri = URI.file('/generated/image.png');
		await invocation.didExecuteTool({
			content: [],
			toolSpecificData: { kind: 'generatedImage' },
			toolResultDetails: { input: '', output: [{ type: 'ref', uri, mimeType: 'image/png' }] },
		});
		chatModels.set([model], undefined);
		presentation.sections.get()[0].entries[0].open();

		assert.deepStrictEqual({ openedImages, openedResources }, { openedImages: [], openedResources: [uri] });
	});

	test('groups multiple generated images separately while preserving recorded duplicates and carousel navigation', async () => {
		const photo = URI.file('/images/inspiration.jpg');
		const video = URI.file('/images/demo.mp4');
		const generated = URI.parse('generated-images:/session/result');
		const { presentation, chat, chatModels, openedImages } = createPresentation([
			{ id: 'photo', kind: SessionArtifactKind.File, label: 'Inspiration', uri: photo, isArtifact: true },
			{ id: 'video', kind: SessionArtifactKind.File, label: 'Demo', uri: video, isArtifact: true },
			{ id: 'recorded-image', kind: SessionArtifactKind.File, label: 'Generated Image', uri: generated, isArtifact: true },
		]);
		const resource = chat.get()!.resource;
		const { model, invocation } = createImageModel(resource);
		await invocation.didExecuteTool({
			content: [],
			toolSpecificData: { kind: 'generatedImage' },
			toolResultDetails: {
				input: '',
				output: [
					{ type: 'ref', uri: generated, mimeType: 'image/jpeg' },
					{ type: 'embed', value: 'AQID', mimeType: 'image/jpeg' },
				],
			},
		});
		chatModels.set([model], undefined);
		const embedded = ChatResponseResource.createUri(resource, 'image-call', 1, 'generated-image-35078300129c.jpg');
		const sections = presentation.sections.get();
		sections[0].entries[1].open();
		sections[1].entries[0].open();

		assert.deepStrictEqual({
			sections: sections.map(section => ({
				title: section.title,
				entries: section.entries.map(entry => ({ uri: entry.resource, removable: !!entry.promotedAction })),
			})),
			opened: openedImages.map(image => ({
				uri: image.resource,
				collection: image.options?.additionalImages?.map(image => image.uri),
			})),
		}, {
			sections: [
				{ title: 'Generated Images', entries: [{ uri: generated, removable: true }, { uri: embedded, removable: false }] },
				{ title: 'Images', entries: [{ uri: photo, removable: true }] },
				{ title: 'Files', entries: [{ uri: video, removable: true }] },
			],
			opened: [
				{ uri: embedded, collection: [photo, generated, embedded] },
				{ uri: photo, collection: [photo, generated, embedded] },
			],
		});
	});

	test('offers image downloads for artifacts and references even with the carousel disabled', async () => {
		const downloaded: { uri: URI; name: string }[] = [];
		const artifacts: ISessionArtifact[] = [
			{ id: 'image', kind: SessionArtifactKind.File, label: 'Image', uri: URI.file('/image.png'), isArtifact: true },
			{ id: 'reference', kind: SessionArtifactKind.File, label: 'Reference', uri: URI.file('/reference.jpg'), isArtifact: false },
			{ id: 'file', kind: SessionArtifactKind.File, label: 'File', uri: URI.file('/readme.md'), isArtifact: true },
		];
		const entries = buildSessionArtifactSections(artifacts, {
			...actions,
			downloadImage: async (uri, name) => { downloaded.push({ uri, name }); },
		}, labelService, false, new Set()).flatMap(section => section.entries);
		for (const entry of entries) {
			await entry.toolbarActions?.find(action => action.label === 'Download...')?.run();
		}

		assert.deepStrictEqual({
			actions: entries.map(entry => [entry.id, entry.toolbarActions?.map(action => action.label)]),
			downloaded,
		}, {
			actions: [['image', ['Download...', 'Copy Path']], ['reference', ['Download...', 'Copy Path']], ['file', ['Copy Path']]],
			downloaded: [{ uri: artifacts[0].uri, name: 'image.png' }, { uri: artifacts[1].uri, name: 'reference.jpg' }],
		});
	});

	test('reveals files on this device and downloads files from remote devices', async () => {
		const revealLabel = isWindows ? 'Reveal in File Explorer' : isMacintosh ? 'Reveal in Finder' : 'Open Containing Folder';
		const revealed: URI[] = [];
		const downloaded: { uri: URI; name: string }[] = [];
		const downloadedImages: URI[] = [];
		const localFile = URI.file('/home/alice/repo/report.md');
		const remoteVideo = toAgentHostUri(URI.file('/home/bob/demo.mp4'), 'my-server');
		const artifacts: ISessionArtifact[] = [
			{ id: 'local-file', kind: SessionArtifactKind.File, label: 'report.md', uri: localFile, isArtifact: true },
			{ id: 'local-agent-host-folder', kind: SessionArtifactKind.File, label: 'out', uri: toAgentHostUri(URI.file('/home/alice/repo/out'), LOCAL_AGENT_HOST_AUTHORITY), isArtifact: true },
			{ id: 'remote-video', kind: SessionArtifactKind.File, label: 'demo.mp4', uri: remoteVideo, isArtifact: true },
			{ id: 'ssh-folder', kind: SessionArtifactKind.File, label: 'logs', uri: URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/home/bob/logs' }), isArtifact: true },
			{ id: 'local-image', kind: SessionArtifactKind.File, label: 'shot.png', uri: URI.file('/home/alice/shot.png'), isArtifact: true },
			{ id: 'remote-image', kind: SessionArtifactKind.File, label: 'chart.png', uri: toAgentHostUri(URI.file('/home/bob/chart.png'), 'my-server'), isArtifact: true },
			{ id: 'local-resource', kind: SessionArtifactKind.Resource, label: 'Build Output', uri: URI.file('/home/alice/repo/dist'), isArtifact: true },
			{ id: 'web-resource', kind: SessionArtifactKind.Resource, label: 'Dashboard', uri: URI.parse('https://example.com/dashboard'), isArtifact: true },
		];
		const entries = buildSessionArtifactSections(artifacts, {
			...actions,
			revealInOS: uri => revealed.push(uri),
			downloadResource: async (uri, name) => { downloaded.push({ uri, name }); },
			downloadImage: async uri => { downloadedImages.push(uri); },
		}, labelService, true, new Set()).flatMap(section => section.entries);
		for (const entry of entries) {
			await entry.toolbarActions?.[0].run();
		}
		const [onlyEntry] = buildSessionArtifactSections([artifacts[2]], { ...actions, downloadResource: async () => { } }, labelService, true, new Set()).flatMap(section => section.entries);

		assert.deepStrictEqual({
			rowActions: entries.map(entry => [entry.id, entry.toolbarActions?.map(action => action.label)]),
			singleEntryContextMenu: getChatPillEntryHoverActions(onlyEntry).map(action => action.label),
			revealed: revealed.map(uri => uri.toString()),
			downloaded: downloaded.map(({ uri, name }) => [uri.toString(), name]),
			downloadedImages: downloadedImages.map(uri => uri.toString()),
		}, {
			rowActions: [
				['local-image', [revealLabel, 'Copy Path']],
				['remote-image', ['Download...', 'Copy Path']],
				['local-file', [revealLabel, 'Copy Path']],
				['local-agent-host-folder', [revealLabel, 'Copy Path']],
				['remote-video', ['Download...', 'Copy Path']],
				['ssh-folder', ['Download...', 'Copy Path']],
				['local-resource', [revealLabel, 'Copy URI']],
				['web-resource', ['Copy URI']],
			],
			singleEntryContextMenu: ['Download...', 'Copy Path', 'Copy Relative Path'],
			revealed: [
				URI.file('/home/alice/shot.png').toString(),
				localFile.toString(),
				URI.file('/home/alice/repo/out').toString(),
				URI.file('/home/alice/repo/dist').toString(),
			],
			downloaded: [
				[remoteVideo.toString(), 'demo.mp4'],
				['vscode-remote://ssh-remote%2Bbox/home/bob/logs', 'logs'],
			],
			downloadedImages: [toAgentHostUri(URI.file('/home/bob/chart.png'), 'my-server').toString()],
		});
	});

	(isWeb ? test.skip : test)('reveals local artifacts through the OS and downloads remote ones with their file kind', async () => {
		const harness = createPresentation([
			{ id: 'local', kind: SessionArtifactKind.File, label: 'report.md', uri: URI.file('/repo/report.md'), isArtifact: true },
			{ id: 'remote', kind: SessionArtifactKind.File, label: 'out', uri: toAgentHostUri(URI.file('/home/bob/out'), 'my-server'), isArtifact: true },
		]);
		for (const entry of harness.presentation.sections.get().flatMap(section => section.entries)) {
			await entry.toolbarActions![0].run();
		}

		assert.deepStrictEqual({
			commands: harness.executedCommands.map(({ id, args }) => [id, args.map(arg => String(arg))]),
			downloads: harness.resourceDownloads.map(sources => sources.map(({ resource, name, isDirectory }) => [resource.toString(), name, isDirectory])),
			errors: harness.errors,
		}, {
			commands: [['revealFileInOS', [URI.file('/repo/report.md').toString()]]],
			downloads: [[[toAgentHostUri(URI.file('/home/bob/out'), 'my-server').toString(), 'out', true]]],
			errors: [],
		});
	});

	for (const outcome of ['saved', 'cancelled', 'failed'] as const) {
		(isWeb ? test.skip : test)(`downloads a generated image without opening or removing it (${outcome})`, async () => {
			const harness = createPresentation([]);
			const imageModel = createImageModel(harness.chat.get()!.resource);
			const imageUri = URI.parse('vscode-agent-host://remote/generated.png');
			await imageModel.invocation.didExecuteTool({
				content: [],
				toolSpecificData: { kind: 'generatedImage' },
				toolResultDetails: { input: '', output: [{ type: 'ref', uri: imageUri, mimeType: 'image/png' }] },
			});
			harness.chatModels.set([imageModel.model], undefined);
			if (outcome === 'cancelled') {
				harness.setCancelDownload();
			} else if (outcome === 'failed') {
				harness.setDownloadError(new Error('Image unavailable'));
			}
			const entry = harness.presentation.sections.get()[0].entries[0];

			await entry.toolbarActions!.find(action => action.label === 'Download...')!.run();

			assert.deepStrictEqual({
				reads: harness.downloadedResources,
				saved: harness.savedImages,
				opened: harness.openedImages,
				removed: harness.removed,
				errors: harness.errors,
			}, {
				reads: outcome === 'cancelled' ? [] : [imageUri],
				saved: outcome === 'saved' ? [{ resource: URI.file(`/downloads/${entry.label}`), data: 'original image bytes' }] : [],
				opened: [],
				removed: [],
				errors: outcome === 'failed' ? [`Failed to download ${entry.label}: Image unavailable`] : [],
			});
		});
	}

	test('names artifact row actions by what they do, not by the artifact they act on', () => {
		const artifacts: readonly ISessionArtifact[] = [
			{ id: 'https://github.com/microsoft/vscode/pull/12', kind: SessionArtifactKind.PullRequest, label: 'PR #12', isArtifact: true, link: URI.parse('https://github.com/microsoft/vscode/pull/12') },
			{ id: '/home/alice/repo/report.md', kind: SessionArtifactKind.File, label: 'report.md', uri: URI.file('/home/alice/repo/report.md'), isArtifact: true },
			{ id: 'my-server:/home/bob/demo.mp4', kind: SessionArtifactKind.File, label: 'demo.mp4', uri: toAgentHostUri(URI.file('/home/bob/demo.mp4'), 'my-server'), isArtifact: true },
			{ id: 'https://example.com/dashboard', kind: SessionArtifactKind.Resource, label: 'Dashboard', uri: URI.parse('https://example.com/dashboard'), isArtifact: true },
		];

		const entries = buildSessionArtifactSections(artifacts, {
			...actions,
			revealInOS: () => { },
			downloadResource: async () => { },
			remove: async () => { },
		}, labelService, true, new Set()).flatMap(section => section.entries);

		assert.deepStrictEqual(entries.map(entry => [...entry.toolbarActions ?? [], ...entry.hoverActions ?? [], ...entry.promotedAction ? [entry.promotedAction] : []].map(action => action.id)), [
			['sessions.artifacts.copyLink', 'sessions.artifacts.remove'],
			['sessions.artifacts.revealInOS', 'sessions.artifacts.copyFilePath', 'sessions.artifacts.copyFileRelativePath', 'sessions.artifacts.remove'],
			['sessions.artifacts.download', 'sessions.artifacts.copyFilePath', 'sessions.artifacts.copyFileRelativePath', 'sessions.artifacts.remove'],
			['sessions.artifacts.copyResourceUri', 'sessions.artifacts.remove'],
		]);
	});

	test('reads files as paths and leaves every other location whole', () => {
		const locations = [
			URI.file('/home/alice/repo/src/app.ts'),
			URI.file('/home/alice/notes.md'),
			URI.file('/home/alice/repo'),
			URI.parse('https://example.com/dashboard'),
			URI.parse('myapp://team/board?id=42'),
		];

		assert.deepStrictEqual(locations.map(uri => sessionArtifactLocationText(uri, labelService)), [
			'src/app.ts',
			'~/notes.md',
			'~/repo', // the mounted folder itself has no relative path
			'https://example.com/dashboard',
			'myapp://team/board?id=42',
		]);
	});

	test('shows each artifact path or link beside its dropdown entry', () => {
		const fileUri = URI.file('/home/alice/artifacts/report.md');
		const resourceUri = URI.parse('https://example.com/dashboard');
		const pullRequestLink = URI.parse('https://github.com/microsoft/vscode/pull/12');
		const artifacts: readonly ISessionArtifact[] = [
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'PR #12', isArtifact: true, link: pullRequestLink },
			{ id: 'file', kind: SessionArtifactKind.File, label: 'Report', isArtifact: true, uri: fileUri },
			{ id: 'resource', kind: SessionArtifactKind.Resource, label: 'Resource', isArtifact: true, uri: resourceUri },
		];

		const entries = buildSessionArtifactSections(artifacts, actions, labelService, true, new Set()).flatMap(section => section.entries);
		assert.deepStrictEqual(entries.map(entry => {
			const content = entry.hover?.content;
			return {
				label: entry.label,
				ariaLabel: entry.ariaLabel,
				ariaDescription: entry.ariaDescription,
				hover: content instanceof HTMLElement ? content.textContent : undefined,
				hoverClassName: content instanceof HTMLElement ? content.className : undefined,
				panelClassName: entry.hover?.panelClassName,
				tooltip: entry.tooltip,
			};
		}), [
			{ label: 'PR #12', ariaLabel: 'Open PR #12', ariaDescription: pullRequestLink.toString(true), hover: pullRequestLink.toString(true), hoverClassName: 'chat-pill-hover-content chat-pill-location-hover compact content-sized', panelClassName: 'chat-pill-hover-panel', tooltip: pullRequestLink.toString(true) },
			{ label: 'report.md', ariaLabel: 'Open report.md', ariaDescription: '~/artifacts/report.md', hover: '~/artifacts/report.md', hoverClassName: 'chat-pill-hover-content chat-pill-location-hover compact content-sized', panelClassName: 'chat-pill-hover-panel', tooltip: '~/artifacts/report.md' },
			{ label: 'Resource', ariaLabel: 'Open Resource', ariaDescription: resourceUri.toString(true), hover: resourceUri.toString(true), hoverClassName: 'chat-pill-hover-content chat-pill-location-hover compact content-sized', panelClassName: 'chat-pill-hover-panel', tooltip: resourceUri.toString(true) },
		]);
	});

	test('uses a URL-only label once while preserving its generic location preview', () => {
		const website = URI.parse('https://example.com/untitled');
		const resource = URI.parse('myapp://team/item/42');
		const artifacts: readonly ISessionArtifact[] = [
			{ id: 'website', kind: SessionArtifactKind.Website, label: website.toString(true), isArtifact: false, link: website },
			{ id: 'resource', kind: SessionArtifactKind.Resource, label: resource.toString(true), isArtifact: false, uri: resource },
		];

		const entries = buildSessionArtifactSections(artifacts, actions, labelService, true, new Set())
			.flatMap(section => section.entries)
			.map(entry => ({
				label: entry.label,
				ariaLabel: entry.ariaLabel,
				ariaDescription: entry.ariaDescription,
				hover: entry.hover?.content instanceof HTMLElement ? entry.hover.content.textContent : undefined,
			}));

		assert.deepStrictEqual(entries, [
			{ label: website.toString(true), ariaLabel: `Open ${website.toString(true)}`, ariaDescription: undefined, hover: website.toString(true) },
			{ label: resource.toString(true), ariaLabel: `Open ${resource.toString(true)}`, ariaDescription: undefined, hover: resource.toString(true) },
		]);
	});

	test('keeps raw URL descriptions only for links without GitHub reference semantics', () => {
		const artifacts: readonly ISessionArtifact[] = [
			{ id: 'pull-request', kind: SessionArtifactKind.PullRequest, label: 'Pull request', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/microsoft/vscode/pull/12') },
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/microsoft/vscode/issues/34') },
			{ id: 'invalid-issue', kind: SessionArtifactKind.Issue, label: 'Invalid issue', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/microsoft/vscode/issues/0') },
		];

		const entries = buildSessionArtifactSections(artifacts, actions, labelService, true, new Set())
			.flatMap(section => section.entries)
			.map(entry => ({ id: entry.id, ariaLabel: entry.ariaLabel, ariaDescription: entry.ariaDescription }));

		assert.deepStrictEqual(entries, [
			{ id: 'pull-request', ariaLabel: 'Open Pull Request #12: Pull request', ariaDescription: undefined },
			{ id: 'issue', ariaLabel: 'Open Issue #34: Issue', ariaDescription: undefined },
			{ id: 'invalid-issue', ariaLabel: 'Open Invalid issue', ariaDescription: 'https://github.com/microsoft/vscode/issues/0' },
		]);
	});

	test('logs artifact and reference entry opens', () => {
		const { presentation, telemetryEvents } = createPresentation([
			{ id: 'file', kind: SessionArtifactKind.File, label: 'Report', isArtifact: true, uri: URI.file('/repo/report.md') },
			{ id: 'website', kind: SessionArtifactKind.Website, label: 'Docs', isArtifact: false, link: URI.parse('https://example.com/docs') },
		]);

		for (const section of [...presentation.sections.get(), ...presentation.referenceSections.get()]) {
			for (const entry of section.entries) {
				entry.open();
			}
		}

		assert.deepStrictEqual(telemetryEvents, [
			{
				name: 'agents/sessionArtifactOpen',
				data: {
					surface: 'agentsWindow',
					agentSessionId: hashSessionIdForTelemetry('provider:session'),
					itemCategory: 'artifact',
					itemKind: 'file',
					itemSource: 'recorded',
				},
			},
			{
				name: 'agents/sessionArtifactOpen',
				data: {
					surface: 'agentsWindow',
					agentSessionId: hashSessionIdForTelemetry('provider:session'),
					itemCategory: 'reference',
					itemKind: 'website',
					itemSource: 'recorded',
				},
			},
		]);
	});

	test('previews images and videos of artifacts and references in their hovers', () => {
		const referenceUri = URI.file('/home/alice/references/design.png');
		const artifactUri = URI.file('/home/alice/artifacts/result.jpg');
		const videoUri = toAgentHostUri(URI.file('/home/bob/demo.mp4'), 'my-server');
		const sections = buildSessionArtifactSections([
			{ id: 'reference', kind: SessionArtifactKind.File, label: 'Design', isArtifact: false, uri: referenceUri },
			{ id: 'artifact', kind: SessionArtifactKind.File, label: 'Result', isArtifact: true, uri: artifactUri },
			{ id: 'video', kind: SessionArtifactKind.File, label: 'Demo', isArtifact: true, uri: videoUri },
			{ id: 'file', kind: SessionArtifactKind.File, label: 'Notes', isArtifact: true, uri: URI.file('/home/alice/notes.md') },
		], actions, labelService, true, new Set());

		const preview = (value: { resource: URI; mimeType: string } | undefined) => value && [value.resource.toString(), value.mimeType];
		assert.deepStrictEqual(sections.map(section => ({
			title: section.title,
			entries: section.entries.map(entry => [entry.id, preview(entry.imagePreview), preview(entry.videoPreview)]),
		})), [{
			title: 'Images',
			entries: [
				['reference', [referenceUri.toString(), 'image/png'], undefined],
				['artifact', [artifactUri.toString(), 'image/jpg'], undefined],
			],
		}, {
			title: 'Files',
			entries: [
				['video', undefined, [videoUri.toString(), 'video/mp4']],
				['file', undefined, undefined],
			],
		}]);
	});

	test('leaves out websites the browsers pill already lists', () => {
		const pullRequestLink = URI.parse('https://github.com/microsoft/vscode/pull/12');
		const artifacts: readonly ISessionArtifact[] = [
			{ id: 'docs', kind: SessionArtifactKind.Website, label: 'Docs', isArtifact: true, link: URI.parse('https://example.com/docs') },
			{ id: 'docs-slash', kind: SessionArtifactKind.Website, label: 'Docs Index', isArtifact: true, link: URI.parse('https://Example.com/docs/') },
			{ id: 'deep', kind: SessionArtifactKind.Website, label: 'Deep Link', isArtifact: true, link: URI.parse('https://example.com/docs/api') },
			{ id: 'blog', kind: SessionArtifactKind.Website, label: 'Blog', isArtifact: true, link: URI.parse('https://other.test/blog') },
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'PR #12', isArtifact: true, link: pullRequestLink },
		];
		const labels = (browserUrls: readonly string[]) => buildSessionArtifactSections(artifacts, actions, labelService, true, new Set(browserUrls))
			.flatMap(section => section.entries)
			.map(entry => entry.label);

		assert.deepStrictEqual({
			withBrowsers: labels(['https://example.com/docs', pullRequestLink.toString()]),
			withoutBrowsers: labels([]),
		}, {
			withBrowsers: ['PR #12', 'Deep Link', 'Blog'],
			withoutBrowsers: ['PR #12', 'Docs', 'Docs Index', 'Deep Link', 'Blog'],
		});
	});

	test('omits GitHub artifacts surfaced in pull request and issue pills while listing every reference', () => {
		const { presentation } = createPresentation([
			{ id: 'created-pr', kind: SessionArtifactKind.PullRequest, label: 'Created', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/OWNER/REPO/pull/50/') },
			{ id: 'referenced-pr', kind: SessionArtifactKind.PullRequest, label: 'Referenced', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/owner/repo/pull/60') },
			{ id: 'referenced-promoted-pr', kind: SessionArtifactKind.PullRequest, label: 'Promoted', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/owner/repo/pull/50') },
			{ id: 'referenced-discovered-pr', kind: SessionArtifactKind.PullRequest, label: 'Discovered', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/owner/repo/pull/41') },
			{ id: 'created-issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/owner/repo/issues/7') },
			{ id: 'referenced-issue', kind: SessionArtifactKind.Issue, label: 'Referenced issue', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/owner/repo/issues/8') },
			{ id: 'referenced-promoted-issue', kind: SessionArtifactKind.Issue, label: 'Promoted issue', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/OWNER/REPO/issues/7/') },
			{ id: 'foreign-pr', kind: SessionArtifactKind.PullRequest, label: 'Other repo', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/other/project/pull/9') },
			{ id: 'foreign-pr-reference', kind: SessionArtifactKind.PullRequest, label: 'Other repo reference', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/other/project/pull/10') },
			{ id: 'foreign-issue', kind: SessionArtifactKind.Issue, label: 'Other issue', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/other/project/issues/9') },
			{ id: 'gitlab-pr', kind: SessionArtifactKind.PullRequest, label: 'GitLab', isArtifact: true, isGitHub: false, link: URI.parse('https://gitlab.com/owner/repo/-/merge_requests/3') },
			{ id: 'file', kind: SessionArtifactKind.File, label: 'Plan', isArtifact: true, uri: URI.file('/repo/plan.md') },
		], {
			owner: 'owner',
			repo: 'repo',
			pullRequests: [50, 41].map(number => ({ owner: 'owner', repo: 'repo', number, uri: URI.parse(`https://github.com/owner/repo/pull/${number}`) })),
			issues: [{ owner: 'owner', repo: 'repo', number: 7, uri: URI.parse('https://github.com/owner/repo/issues/7') }],
		});

		assert.deepStrictEqual(visibleEntries(presentation), {
			artifacts: ['gitlab-pr', 'file'],
			// References repeating a created pull request or issue in this chat fold into it.
			references: ['referenced-pr', 'referenced-discovered-pr', 'foreign-pr-reference', 'referenced-issue'],
		});
	});

	test('attaches rich GitHub metadata lazily to references without promoting them', () => {
		let acquisitions = 0;
		const { presentation } = createPresentation([{
			id: 'reference',
			kind: SessionArtifactKind.PullRequest,
			label: 'Related pull request',
			isArtifact: false,
			isGitHub: true,
			link: URI.parse('https://github.com/microsoft/vscode/pull/1'),
		}], undefined, undefined, undefined, false, upcastPartial<IWorkbenchGitHubService>({
			onDidChangeDefaultClient: Event.None,
			acquireDefaultAccountClient: () => {
				acquisitions++;
				return new Promise(() => { });
			},
		}));

		const sections = presentation.referenceSections.get();
		const entry = sections[0].entries[0];
		assert.deepStrictEqual({
			acquisitions,
			sectionTitle: sections[0].title,
			entryId: entry.id,
			entryLabel: entry.label,
			hasDropdownHover: typeof entry.hover?.content === 'function',
			hasPillHover: typeof entry.pillHover === 'object',
			hasPrefetch: typeof entry.prefetch === 'function',
		}, {
			acquisitions: 0,
			sectionTitle: 'Pull Requests',
			entryId: 'reference',
			entryLabel: 'Related pull request',
			hasDropdownHover: true,
			hasPillHover: true,
			hasPrefetch: true,
		});
	});

	test('keeps recorded reference labels and leading IDs when GitHub metadata fails', async () => {
		const links = [
			URI.parse('https://github.com/microsoft/vscode/pull/1'),
			URI.parse('https://github.com/microsoft/vscode/issues/2'),
		];
		const { presentation } = createPresentation(links.map((link, index) => ({
			id: `reference-${index}`, kind: index === 0 ? SessionArtifactKind.PullRequest : SessionArtifactKind.Issue,
			label: 'Related item', isArtifact: false, isGitHub: true, link,
		})), undefined, undefined, undefined, false, upcastPartial<IWorkbenchGitHubService>({
			onDidChangeDefaultClient: Event.None,
			acquireDefaultAccountClient: async () => { throw new Error('offline'); },
		}));
		for (const entry of presentation.referenceSections.get().flatMap(section => section.entries)) {
			entry.prefetch?.();
		}
		await timeout(0);
		assert.deepStrictEqual(presentation.referenceSections.get().flatMap(section => section.entries.map(entry => ({
			label: entry.label, badge: entry.badge, badgeBeforeLabel: entry.badgeBeforeLabel,
		}))), links.map((_, index) => ({ label: 'Related item', badge: `#${index + 1}`, badgeBeforeLabel: true })));
	});

	test('warms newly recorded references without fetching initial or loading history', async () => {
		let acquisitions = 0;
		const reference = (id: string): ISessionArtifact => ({
			id, kind: SessionArtifactKind.Issue, label: id, isArtifact: false, isGitHub: true,
			link: URI.parse(`https://github.com/microsoft/vscode/issues/${id}`),
		});
		const { artifacts, loading } = createPresentation([reference('1')], undefined, undefined, undefined, false, upcastPartial<IWorkbenchGitHubService>({
			onDidChangeDefaultClient: Event.None,
			acquireDefaultAccountClient: async () => { acquisitions++; throw new Error('offline'); },
		}));
		await timeout(0);
		const initial = acquisitions;
		loading.set(true, undefined);
		artifacts.set([reference('1'), reference('2')], undefined);
		loading.set(false, undefined);
		await timeout(0);
		const restored = acquisitions;
		artifacts.set([reference('1'), reference('2'), reference('3')], undefined);
		await timeout(0);
		assert.deepStrictEqual({ initial, restored, newReference: acquisitions }, { initial: 0, restored: 0, newReference: 1 });
	});

	test('promotes recorded pull requests from other repositories when resolving for a chat', () => {
		const { presentation } = createPresentation([
			{ id: 'own-repo-pr', kind: SessionArtifactKind.PullRequest, label: 'Own repo', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/owner/repo/pull/1') },
			{ id: 'other-repo-pr', kind: SessionArtifactKind.PullRequest, label: 'Other repo', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/other/project/pull/9') },
		], { owner: 'owner', repo: 'repo' }, undefined, undefined, true);

		assert.deepStrictEqual(visibleEntries(presentation), {
			artifacts: [],
			references: [],
		});
	});

	test('does not re-list a pull request recorded by multiple chats as a generic artifact', () => {
		const pullRequest = URI.parse('https://github.com/owner/repo/pull/1');
		const { presentation } = createPresentation([
			{ id: 'peer-artifact', chat: URI.parse('ahp-chat://peer/session'), kind: SessionArtifactKind.PullRequest, label: 'Peer label', isArtifact: true, isGitHub: true, link: pullRequest },
			{ id: 'main-artifact', chat: URI.parse('ahp-chat://default/session'), kind: SessionArtifactKind.PullRequest, label: 'Main label', isArtifact: true, isGitHub: true, link: pullRequest },
		], {
			owner: 'owner',
			repo: 'repo',
			pullRequests: [{ owner: 'owner', repo: 'repo', number: 1, uri: pullRequest, recordedReferenceId: 'main-artifact' }],
		});

		assert.deepStrictEqual(visibleEntries(presentation), {
			artifacts: [],
			references: [],
		});
	});

	test('shows only the focused chat\'s own records, treating unowned records as the main chat\'s, so peer pull requests never fall back into the artifacts pill', () => {
		const pullRequest = (number: number) => URI.parse(`https://github.com/owner/repo/pull/${number}`);
		const mainChat = URI.parse('chat-session://test/images');
		const peerChat = URI.parse('chat-session://test/peer');
		const { presentation, chat, gitHubReferences } = createPresentation([
			{ id: 'main-pr', chat: mainChat, kind: SessionArtifactKind.PullRequest, label: 'Main PR', isArtifact: true, isGitHub: true, link: pullRequest(1) },
			{ id: 'peer-pr', chat: peerChat, kind: SessionArtifactKind.PullRequest, label: 'Peer PR', isArtifact: true, isGitHub: true, link: pullRequest(2) },
			{ id: 'main-file', chat: mainChat, kind: SessionArtifactKind.File, label: 'Main plan', isArtifact: true, uri: URI.file('/repo/main.md') },
			{ id: 'peer-file', chat: peerChat, kind: SessionArtifactKind.File, label: 'Peer plan', isArtifact: true, uri: URI.file('/repo/peer.md') },
			{ id: 'unowned-file', kind: SessionArtifactKind.File, label: 'Session plan', isArtifact: true, uri: URI.file('/repo/session.md') },
			{ id: 'main-reference', chat: mainChat, kind: SessionArtifactKind.Website, label: 'Main docs', isArtifact: false, link: URI.parse('https://example.com/main') },
			{ id: 'peer-reference', chat: peerChat, kind: SessionArtifactKind.Website, label: 'Peer docs', isArtifact: false, link: URI.parse('https://example.com/peer') },
		], { owner: 'owner', repo: 'repo' }, undefined, undefined, false, undefined, true);
		const snapshot = () => ({
			pullRequestPill: gitHubReferences.get().pullRequests.map(ref => ref.recordedReferenceId),
			...visibleEntries(presentation),
		});

		const main = snapshot();
		chat.set(upcastPartial<IChat>({ resource: peerChat }), undefined);
		const peer = snapshot();
		chat.set(undefined, undefined);
		const sessionWide = snapshot();

		assert.deepStrictEqual({ main, peer, sessionWide }, {
			main: { pullRequestPill: ['main-pr'], artifacts: ['main-file', 'unowned-file'], references: ['main-reference'] },
			peer: { pullRequestPill: ['peer-pr'], artifacts: ['peer-file'], references: ['peer-reference'] },
			sessionWide: { pullRequestPill: ['main-pr', 'peer-pr'], artifacts: ['main-file', 'peer-file', 'unowned-file'], references: ['main-reference', 'peer-reference'] },
		});
	});

	test('shows a resource once per chat that recorded it, and only in those chats', async () => {
		const pullRequest = URI.parse('https://github.com/owner/repo/pull/1');
		const mainChat = URI.parse('chat-session://test/images');
		const peerChat = URI.parse('chat-session://test/peer');
		const { presentation, chat, gitHubReferences } = createPresentation([
			{ id: 'legacy-pr', kind: SessionArtifactKind.PullRequest, label: 'Legacy', isArtifact: true, isGitHub: true, link: pullRequest },
			{ id: 'main-pr', chat: mainChat, kind: SessionArtifactKind.PullRequest, label: 'Main', isArtifact: true, isGitHub: true, link: pullRequest },
			{ id: 'peer-pr', chat: peerChat, kind: SessionArtifactKind.PullRequest, label: 'Peer', isArtifact: true, isGitHub: true, link: pullRequest },
			{ id: 'other-pr', chat: mainChat, kind: SessionArtifactKind.PullRequest, label: 'Other', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/owner/repo/pull/2') },
		], {
			owner: 'owner',
			repo: 'repo',
			// The provider echoes every chat's records into the session folder's associations.
			pullRequests: [
				{ owner: 'owner', repo: 'repo', number: 1, uri: pullRequest, recordedReferenceId: 'peer-pr' },
				{ owner: 'owner', repo: 'repo', number: 2, uri: URI.parse('https://github.com/owner/repo/pull/2'), recordedReferenceId: 'other-pr' },
			],
		}, undefined, undefined, false, undefined, true, true);
		await timeout(0);
		const snapshot = async () => {
			await timeout(0);
			return {
				integrated: presentation.integratedEntries.get().map(entry => entry.id),
				pullRequestPill: gitHubReferences.get().pullRequests.map(ref => ref.recordedReferenceId),
			};
		};

		const main = await snapshot();
		chat.set(upcastPartial<IChat>({ resource: peerChat }), undefined);
		const peer = await snapshot();
		chat.set(undefined, undefined);
		const sessionWide = await snapshot();

		assert.deepStrictEqual({ main, peer, sessionWide }, {
			main: { integrated: ['legacy-pr', 'other-pr'], pullRequestPill: ['legacy-pr', 'other-pr'] },
			peer: { integrated: ['peer-pr'], pullRequestPill: ['peer-pr'] },
			sessionWide: { integrated: ['legacy-pr', 'peer-pr', 'other-pr'], pullRequestPill: ['legacy-pr', 'other-pr'] },
		});
	});

	test('matches GitHub links irrespective of case and trailing slash but keeps case-distinct resources apart', async () => {
		const entries: readonly ISessionArtifact[] = [
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'PR', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/owner/repo/pull/1') },
			{ id: 'pr-slash', kind: SessionArtifactKind.PullRequest, label: 'PR', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/Owner/Repo/pull/1/') },
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/owner/repo/issues/2') },
			{ id: 'issue-slash', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: true, isGitHub: true, link: URI.parse('https://github.com/OWNER/repo/issues/2/') },
			{ id: 'upper-file', kind: SessionArtifactKind.File, label: 'Report', isArtifact: true, uri: URI.file('/repo/Report.md') },
			{ id: 'lower-file', kind: SessionArtifactKind.File, label: 'report', isArtifact: true, uri: URI.file('/repo/report.md') },
			{ id: 'upper-site', kind: SessionArtifactKind.Website, label: 'Docs', isArtifact: true, link: URI.parse('https://example.com/Docs?q=A') },
			{ id: 'lower-site', kind: SessionArtifactKind.Website, label: 'docs', isArtifact: true, link: URI.parse('https://example.com/docs?q=a') },
		];
		const { presentation } = createPresentation(entries);
		const { presentation: integrations } = createPresentation(entries, undefined, undefined, undefined, false, undefined, false, true);
		await timeout(0);

		assert.deepStrictEqual({
			artifacts: visibleEntries(presentation).artifacts,
			integrated: integrations.integratedEntries.get().map(entry => entry.id),
		}, {
			// The pull request and issue are promoted into their own pills.
			artifacts: ['upper-site', 'lower-site', 'upper-file', 'lower-file'],
			integrated: ['pr', 'issue', 'upper-file', 'lower-file', 'upper-site', 'lower-site'],
		});
	});

	test('lists integrated records without a group ID in the artifacts and references pills, once per resource, even when a browser shows them', async () => {
		const site = (id: string, isArtifact: boolean): ISessionArtifact => ({ id, kind: SessionArtifactKind.Website, label: id, isArtifact, link: URI.parse(`https://example.test/${id}`) });
		const snapshots: Record<string, ArtifactSnapshot> = {
			grouped: integratedSnapshot('grouped', 'experiments'),
			scorecard: integratedSnapshot('scorecard', undefined, { resourceKey: 'step' }),
			step: integratedSnapshot('step', undefined, { resourceKey: 'step' }),
			active: integratedSnapshot('active', undefined, { resourceKey: 'step', runs: 1 }),
			docs: integratedSnapshot('docs', undefined, { resourceKey: 'docs' }),
			plain: { ...integratedSnapshot('plain', undefined), contributions: [], mainIntegrationId: undefined },
		};
		const { presentation, browserUrls } = createPresentation(Object.keys(snapshots).map(id => site(id, id !== 'scorecard' && id !== 'active' && id !== 'docs')),
			undefined, undefined, undefined, false, undefined, false, id => snapshots[id]);
		await timeout(0);
		const listed = { integrated: presentation.integratedEntries.get().map(entry => entry.id), ...visibleEntries(presentation) };
		// The browsers pill only opens a page, so integrated records stay where their details are reached.
		browserUrls.set(new Set(['https://example.test/docs', 'https://example.test/plain']), undefined);

		assert.deepStrictEqual({ listed, inBrowser: visibleEntries(presentation) }, {
			listed: {
				integrated: ['grouped'],
				// The step artifact stands in for the scorecard reference bound to the same resource; a record with activity stays.
				artifacts: ['step', 'plain'],
				references: ['active', 'docs'],
			},
			inBrowser: { artifacts: ['step'], references: ['active', 'docs'] },
		});
	});

	test('lists references in the references pill whatever their group ID, even when an artifact with a pill of its own presents the same resource', async () => {
		const site = (id: string, isArtifact: boolean): ISessionArtifact => ({ id, kind: SessionArtifactKind.Website, label: id, isArtifact, link: URI.parse(`https://example.test/${id}`) });
		const snapshots: Record<string, ArtifactSnapshot> = {
			experiment: integratedSnapshot('experiment', 'experiments', { resourceKey: 'experiment' }),
			experimentLink: integratedSnapshot('experimentLink', 'experiments', { resourceKey: 'experiment' }),
			scorecard: integratedSnapshot('scorecard', 'experiments', { resourceKey: 'step' }),
			otherScorecard: integratedSnapshot('otherScorecard', 'experiments', { resourceKey: 'step' }),
			commit: integratedSnapshot('commit', undefined, { resourceKey: 'commit' }),
		};
		const { presentation } = createPresentation(Object.keys(snapshots).map(id => site(id, id === 'experiment')),
			undefined, undefined, undefined, false, undefined, false, id => snapshots[id]);
		await timeout(0);

		assert.deepStrictEqual({
			integrated: presentation.integratedEntries.get().map(entry => entry.id),
			ownPills: derived(reader => Object.keys(snapshots).filter(id => presentation.hasOwnPill(id, reader))).get(),
			...visibleEntries(presentation),
		}, {
			integrated: ['experiment'],
			ownPills: ['experiment'],
			artifacts: [],
			// References bound to the same resource as each other show once.
			references: ['experimentLink', 'scorecard', 'commit'],
		});
	});

	test('retains non-GitHub and noncanonical entries even when their URLs are surfaced', () => {
		const pullRequest: ISessionArtifact = {
			id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'PR', isArtifact: true, isGitHub: true,
			link: URI.parse('https://github.com/owner/repo/pull/12'),
		};
		const entries: readonly ISessionArtifact[] = [
			{ ...pullRequest, id: 'not-github', isGitHub: false },
			{ ...pullRequest, id: 'unclassified', isGitHub: undefined },
			{ ...pullRequest, id: 'website', kind: SessionArtifactKind.Website },
			{ ...pullRequest, id: 'enterprise-pr', link: URI.parse('https://github.example.com/owner/repo/pull/12') },
			{ ...pullRequest, id: 'www-pr', link: URI.parse('https://www.github.com/owner/repo/pull/12') },
			{ ...pullRequest, id: 'http-pr', link: URI.parse('http://github.com/owner/repo/pull/12') },
			{ ...pullRequest, id: 'uppercase-host-pr', link: URI.parse('https://GitHub.com/owner/repo/pull/12') },
			{ ...pullRequest, id: 'query-pr', link: URI.parse('https://github.com/owner/repo/pull/12?tab=files') },
			{ ...pullRequest, id: 'fragment-pr', link: URI.parse('https://github.com/owner/repo/pull/12#discussion') },
			{ ...pullRequest, id: 'invalid-pr', link: URI.parse('https://github.com/owner/repo/pull/not-a-number') },
			{ ...pullRequest, id: 'not-github-issue', kind: SessionArtifactKind.Issue, isGitHub: false, link: URI.parse('https://github.com/owner/repo/issues/12') },
			{ ...pullRequest, id: 'enterprise-issue', kind: SessionArtifactKind.Issue, link: URI.parse('https://github.example.com/owner/repo/issues/12') },
			{ ...pullRequest, id: 'invalid-issue', kind: SessionArtifactKind.Issue, link: URI.parse('https://github.com/owner/repo/issues/0') },
		];

		assert.deepStrictEqual(entries.map(artifact => {
			const { presentation } = createPresentation([artifact], {
				owner: 'owner',
				repo: 'repo',
				pullRequest: { number: 12, uri: artifact.link! },
				issues: [{ owner: 'owner', repo: 'repo', number: 12, uri: artifact.link! }],
			});
			return [artifact.id, visibleEntries(presentation).artifacts];
		}), entries.map(artifact => [artifact.id, [artifact.id]]));
	});

	test('keeps GitHub artifacts out of generic pills and lists references before, during and after workspace hydration', () => {
		const pullRequest = URI.parse('https://github.com/owner/repo/pull/50');
		const reference = URI.parse('https://github.com/owner/repo/pull/60');
		const issue = URI.parse('https://github.com/owner/repo/issues/7');
		const entries: readonly ISessionArtifact[] = [
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'Created', isArtifact: true, isGitHub: true, link: pullRequest },
			{ id: 'duplicate-reference', kind: SessionArtifactKind.PullRequest, label: 'Duplicate', isArtifact: false, isGitHub: true, link: pullRequest },
			{ id: 'reference', kind: SessionArtifactKind.PullRequest, label: 'Reference', isArtifact: false, isGitHub: true, link: reference },
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: true, isGitHub: true, link: issue },
		];
		const { presentation, session, artifacts, workspace, gitHubInfo } = createPresentation(entries);
		const mountedWorkspace = workspace.get();
		workspace.set(undefined, undefined);
		let visible = visibleEntries(presentation);
		disposables.add(autorun(reader => {
			visible = visibleEntries(presentation, reader);
		}));
		const withoutWorkspace = visible;

		workspace.set(mountedWorkspace, undefined);
		const withoutGitHubInfo = visible;
		const legacyInfo: IGitHubInfo = {
			owner: 'owner', repo: 'repo',
			pullRequest: { number: 50, uri: pullRequest },
			issues: [{ owner: 'owner', repo: 'repo', number: 7, uri: issue }],
		};
		gitHubInfo.set(legacyInfo, undefined);
		const hydrated = visible;

		gitHubInfo.set({
			...legacyInfo,
			pullRequests: [{ owner: 'owner', repo: 'repo', number: 60, uri: reference }],
			issues: undefined,
		}, undefined);
		const changedGitHubInfo = visible;

		artifacts.set([...entries, { id: 'file', kind: SessionArtifactKind.File, label: 'Plan', isArtifact: true, uri: URI.file('/repo/plan.md') }], undefined);
		const recordedFile = visible;
		workspace.set(undefined, undefined);
		const unmounted = visible;
		session.set(undefined, undefined);
		const noSession = visible;

		// The chat already has the created PR, so its reference to the same PR collapses into the artifact.
		const references = ['reference'];
		assert.deepStrictEqual({ withoutWorkspace, withoutGitHubInfo, hydrated, changedGitHubInfo, recordedFile, unmounted, noSession }, {
			withoutWorkspace: { artifacts: [], references },
			withoutGitHubInfo: { artifacts: [], references },
			hydrated: { artifacts: [], references },
			changedGitHubInfo: { artifacts: [], references },
			recordedFile: { artifacts: ['file'], references },
			unmounted: { artifacts: ['file'], references },
			noSession: { artifacts: [], references: [] },
		});
	});

	test('offers Open Pull Request Changes for GitHub pull request references, like the pull requests pill', async () => {
		const pullRequest = URI.parse('https://github.com/Owner/Repo/pull/60');
		const harness = createPresentation([
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'Referenced PR', isArtifact: false, isGitHub: true, link: pullRequest },
			{ id: 'enterprise', kind: SessionArtifactKind.PullRequest, label: 'Enterprise PR', isArtifact: false, isGitHub: true, link: URI.parse('https://github.example.com/owner/repo/pull/61') },
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: false, isGitHub: true, link: URI.parse('https://github.com/owner/repo/issues/7') },
		]);
		const entries = harness.presentation.referenceSections.get().flatMap(section => section.entries);
		await entries[0].toolbarActions?.[0].run();

		assert.deepStrictEqual({
			rowActions: entries.map(entry => [entry.id, entry.toolbarActions?.map(action => [action.label, action.hoverLabel])]),
			activated: harness.activatedSessions.map(session => session?.sessionId),
			commands: harness.executedCommands,
		}, {
			rowActions: [
				['pr', [['Open Pull Request Changes', 'Open Changes'], ['Copy Pull Request Link', 'Copy URL']]],
				['enterprise', [['Copy Pull Request Link', 'Copy URL']]],
				['issue', [['Copy Issue Link', 'Copy URL']]],
			],
			activated: ['provider:session'],
			commands: [{
				id: OPEN_PULL_REQUEST_CHANGES_ACTION_ID,
				args: [{ pullRequest: { owner: 'Owner', repo: 'Repo', number: 60, uri: pullRequest, title: 'Referenced PR', recordedReferenceId: 'pr' } }],
			}],
		});
	});

	test('offers canonical row-level copy actions for every reference kind', () => {
		const copied: string[] = [];
		const pullRequestLink = URI.parse('https://github.com/microsoft/vscode/pull/12');
		const issueLink = URI.parse('https://github.com/microsoft/vscode/issues/34');
		const commitLink = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const websiteLink = URI.parse('https://example.com/docs');
		const file = URI.file('/repo/src/index.ts');
		const resource = URI.parse('vscode://settings/chat');
		const artifacts: readonly ISessionArtifact[] = [
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'PR #12', isArtifact: true, link: pullRequestLink },
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue #34', isArtifact: true, link: issueLink },
			{ id: 'commit', kind: SessionArtifactKind.Commit, label: 'Commit', isArtifact: true, link: commitLink, commitHash: 'abc123' },
			{ id: 'docs', kind: SessionArtifactKind.Website, label: 'Docs', isArtifact: true, link: websiteLink },
			{ id: 'file', kind: SessionArtifactKind.File, label: 'index.ts', isArtifact: true, uri: file },
			{ id: 'resource', kind: SessionArtifactKind.Resource, label: 'Chat settings', isArtifact: true, uri: resource },
		];

		const entries = buildSessionArtifactSections(artifacts, { ...actions, copy: text => copied.push(text) }, labelService, true, new Set()).flatMap(section => section.entries);
		for (const entry of entries) {
			entry.toolbarActions?.forEach(action => action.run());
		}

		assert.deepStrictEqual({
			entries: entries.map(entry => [entry.label, entry.toolbarActions?.map(action => action.label) ?? []]),
			footerLabels: entries.filter(entry => entry.label !== 'index.ts').map(entry => entry.toolbarActions?.[0].hoverLabel),
			copied,
		}, {
			entries: [
				['PR #12', ['Copy Pull Request Link']],
				['Issue #34', ['Copy Issue Link']],
				['Commit', ['Copy Commit URL']],
				['Docs', ['Copy Website URL']],
				['index.ts', ['Copy Path']],
				['Chat settings', ['Copy URI']],
			],
			footerLabels: ['Copy URL', 'Copy URL', 'Copy URL', 'Copy URL', 'Copy URL'],
			copied: [
				pullRequestLink.toString(true),
				issueLink.toString(true),
				commitLink.toString(true),
				websiteLink.toString(true),
				'/repo/src/index.ts',
				resource.toString(true),
			],
		});
	});

	test('reference row copy actions render feedback after success and restore it independently', async () => {
		const clock = sinon.useFakeTimers();
		const issue = URI.parse('https://github.com/microsoft/vscode/issues/349857');
		const resource = URI.parse('vscode://settings/chat');
		const harness = createPresentation([
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: false, link: issue },
			{ id: 'resource', kind: SessionArtifactKind.Resource, label: 'Settings', isArtifact: false, uri: resource },
		]);
		const entries = harness.presentation.referenceSections.get().flatMap(section => section.entries);
		const container = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(container);
		disposables.add(toDisposable(() => container.remove()));
		const actionBar = disposables.add(new ActionBar(container));
		const copyActions = entries.map(entry => entry.toolbarActions![0]);
		actionBar.push(copyActions, { icon: true, label: false });
		const labels = [...container.querySelectorAll<HTMLElement>('.action-label')];
		const state = () => labels.map(label => ({
			copy: label.classList.contains('codicon-copy'),
			check: label.classList.contains('codicon-check'),
			ariaLabel: label.getAttribute('aria-label'),
		}));
		const states = [state()];
		const pending = new DeferredPromise<void>();
		harness.setWriteText(async text => { harness.copied.push(text); await pending.p; });
		const firstCopy = Event.toPromise(actionBar.onDidRun);
		labels[0].click();
		states.push(state());
		await pending.complete();
		await firstCopy;
		states.push(state());
		clock.tick(1000);
		await copyActions[1].run();
		states.push(state());
		clock.tick(200);
		states.push(state());
		await copyActions[0].run();
		states.push(state());
		clock.tick(1000);
		states.push(state());
		clock.tick(200);
		states.push(state());

		assert.deepStrictEqual({ states, copied: harness.copied }, {
			states: [
				[{ copy: true, check: false, ariaLabel: 'Copy Issue Link' }, { copy: true, check: false, ariaLabel: 'Copy URI' }],
				[{ copy: true, check: false, ariaLabel: 'Copy Issue Link' }, { copy: true, check: false, ariaLabel: 'Copy URI' }],
				[{ copy: false, check: true, ariaLabel: 'Copied' }, { copy: true, check: false, ariaLabel: 'Copy URI' }],
				[{ copy: false, check: true, ariaLabel: 'Copied' }, { copy: false, check: true, ariaLabel: 'Copied' }],
				[{ copy: true, check: false, ariaLabel: 'Copy Issue Link' }, { copy: false, check: true, ariaLabel: 'Copied' }],
				[{ copy: false, check: true, ariaLabel: 'Copied' }, { copy: false, check: true, ariaLabel: 'Copied' }],
				[{ copy: false, check: true, ariaLabel: 'Copied' }, { copy: true, check: false, ariaLabel: 'Copy URI' }],
				[{ copy: true, check: false, ariaLabel: 'Copy Issue Link' }, { copy: true, check: false, ariaLabel: 'Copy URI' }],
			],
			copied: [issue.toString(true), resource.toString(true), issue.toString(true)],
		});
	});

	test('reference copy failures do not show success and removed actions ignore late completion', async () => {
		const link = URI.parse('https://example.com/reference');
		const harness = createPresentation([{ id: 'reference', kind: SessionArtifactKind.Website, label: 'Reference', isArtifact: false, link }]);
		const action = harness.presentation.referenceSections.get()[0].entries[0].toolbarActions![0];
		harness.setWriteText(async () => { throw new Error('Clipboard unavailable'); });
		await assert.rejects(async () => { await action.run(); }, /Clipboard unavailable/);
		const failed = { label: action.label, icon: action.class };

		const pending = new DeferredPromise<void>();
		harness.setWriteText(() => pending.p);
		const copying = action.run();
		harness.artifacts.set([], undefined);
		await pending.complete();
		await copying;

		assert.deepStrictEqual({ failed, errors: harness.errors, afterRemoval: { label: action.label, icon: action.class } }, {
			failed: { label: 'Copy Website URL', icon: 'codicon codicon-copy' },
			errors: ['Could not copy to clipboard: Clipboard unavailable'],
			afterRemoval: { label: 'Copy Website URL', icon: 'codicon codicon-copy' },
		});
	});

	test('removed references start with fresh copy feedback when their id is reused', async () => {
		const reference: ISessionArtifact = { id: 'reference', kind: SessionArtifactKind.Website, label: 'Reference', isArtifact: false, link: URI.parse('https://example.com/reference') };
		const harness = createPresentation([reference]);
		const action = harness.presentation.referenceSections.get()[0].entries[0].toolbarActions![0];
		await action.run();

		harness.artifacts.set([], undefined);
		harness.artifacts.set([reference], undefined);
		const restoredAction = harness.presentation.referenceSections.get()[0].entries[0].toolbarActions![0];

		assert.deepStrictEqual({
			sameAction: action === restoredAction,
			label: restoredAction.label,
			icon: restoredAction.class,
		}, {
			sameAction: false,
			label: 'Copy Website URL',
			icon: 'codicon codicon-copy',
		});
	});

	test('reference copy feedback follows the latest destination and attempt', async () => {
		const originalLink = URI.parse('https://example.com/original');
		const updatedLink = URI.parse('https://example.com/updated');
		const reference: ISessionArtifact = { id: 'reference', kind: SessionArtifactKind.Website, label: 'Reference', isArtifact: false, link: originalLink };
		const harness = createPresentation([reference]);
		const action = harness.presentation.referenceSections.get()[0].entries[0].toolbarActions![0];
		const state = () => ({ label: action.label, icon: action.class });
		const states: { label: string; icon: string | undefined }[] = [];

		const oldWrite = new DeferredPromise<void>();
		harness.setWriteText(() => oldWrite.p);
		const oldCopy = action.run();
		harness.artifacts.set([{ ...reference, link: updatedLink }], undefined);
		const updated = harness.presentation.referenceSections.get()[0].entries[0].toolbarActions![0];
		await oldWrite.complete();
		await oldCopy;
		states.push(state());

		harness.setWriteText(async text => { harness.copied.push(text); });
		await updated.run();
		states.push(state());
		harness.setWriteText(async () => { throw new Error('Clipboard unavailable'); });
		await assert.rejects(async () => { await updated.run(); }, /Clipboard unavailable/);
		states.push(state());

		const slowWrite = new DeferredPromise<void>();
		harness.setWriteText(() => slowWrite.p);
		const slowCopy = updated.run();
		harness.setWriteText(async () => { throw new Error('Clipboard unavailable'); });
		await assert.rejects(async () => { await updated.run(); }, /Clipboard unavailable/);
		await slowWrite.complete();
		await slowCopy;
		states.push(state());

		assert.deepStrictEqual({ states, sameAction: action === updated, copied: harness.copied, errors: harness.errors }, {
			states: [
				{ label: 'Copy Website URL', icon: 'codicon codicon-copy' },
				{ label: 'Copied', icon: 'codicon codicon-check' },
				{ label: 'Copy Website URL', icon: 'codicon codicon-copy' },
				{ label: 'Copy Website URL', icon: 'codicon codicon-copy' },
			],
			sameAction: true,
			copied: [updatedLink.toString(true)],
			errors: ['Could not copy to clipboard: Clipboard unavailable', 'Could not copy to clipboard: Clipboard unavailable'],
		});
	});

	test('copies each recorded reference kind with feedback and updates cached destinations', async () => {
		const entries: readonly ISessionArtifact[] = [
			{ id: 'pr', kind: SessionArtifactKind.PullRequest, label: 'PR', isArtifact: false, link: URI.parse('https://github.com/microsoft/vscode/pull/12') },
			{ id: 'commit', kind: SessionArtifactKind.Commit, label: 'Commit', isArtifact: false, link: URI.parse('https://github.com/microsoft/vscode/commit/abc123') },
			{ id: 'file', kind: SessionArtifactKind.File, label: 'File', isArtifact: false, uri: URI.file('/repo/file.txt') },
			{ id: 'image', kind: SessionArtifactKind.File, label: 'Image', isArtifact: false, uri: URI.file('/repo/image.png') },
		];
		const harness = createPresentation(entries);
		const actionsById = new Map(harness.presentation.referenceSections.get().flatMap(section => section.entries)
			.map(entry => [entry.id, entry.toolbarActions!.find(action => action.id.includes('.copy'))!] as const));
		for (const action of actionsById.values()) {
			await action.run();
		}
		const copied = [...harness.copied].sort();
		const icons = [...actionsById].map(([id, action]) => [id, action.class]).sort();
		harness.artifacts.set(entries.map(entry => entry.id === 'file' ? { ...entry, uri: URI.file('/repo/updated.txt') } : entry), undefined);
		const updated = harness.presentation.referenceSections.get().flatMap(section => section.entries).find(entry => entry.id === 'file')!.toolbarActions!.find(action => action.id.includes('.copy'))!;
		const updatedState = { label: updated.label, icon: updated.class };
		await updated.run();

		assert.deepStrictEqual({ copied, icons, sameAction: updated === actionsById.get('file'), updatedState, updatedCopy: harness.copied.at(-1) }, {
			copied: ['/repo/file.txt', '/repo/image.png', 'https://github.com/microsoft/vscode/commit/abc123', 'https://github.com/microsoft/vscode/pull/12'].sort(),
			icons: ['commit', 'file', 'image', 'pr'].map(id => [id, 'codicon codicon-check']),
			sameAction: true,
			updatedState: { label: 'Copy Path', icon: 'codicon codicon-copy' },
			updatedCopy: '/repo/updated.txt',
		});
	});

	test('sizes cached commit fallbacks by whether rich details can resolve', () => {
		const cache = disposables.add(new ChatPillHoverCache());
		const entries = buildSessionArtifactSections([
			{ id: 'github', kind: SessionArtifactKind.Commit, label: 'GitHub commit', isArtifact: false, link: URI.parse('https://github.com/microsoft/vscode/commit/abc123') },
			{ id: 'other', kind: SessionArtifactKind.Commit, label: 'Other commit', isArtifact: false, link: URI.parse('https://example.com/commit/abc123') },
		], actions, labelService, true, new Set(), undefined, undefined, undefined, cache).flatMap(section => section.entries);

		assert.deepStrictEqual(entries.map(entry => {
			const content = typeof entry.hover?.content === 'function' ? entry.hover.content() : undefined;
			return { id: entry.id, text: content?.textContent, contentSized: content?.classList.contains('content-sized') };
		}), [
			{ id: 'github', text: 'https://github.com/microsoft/vscode/commit/abc123', contentSized: false },
			{ id: 'other', text: 'https://example.com/commit/abc123', contentSized: true },
		]);
	});

	test('renders rich GitHub commit metadata with copy hash inside the hover', () => {
		const copied: string[] = [];
		const opened: string[] = [];
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const artifact: ISessionArtifact = { id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' };
		const sections = buildSessionArtifactSections(
			[artifact],
			{ ...actions, recordOpen: artifact => opened.push(artifact.id), copy: text => copied.push(text) },
			labelService,
			true,
			new Set(),
			new Map([['commit', {
				sha: 'abc123',
				message: 'Authoritative subject\n\nDetailed commit body',
				url: link.toString(true),
				author: { login: 'octocat' },
				committedAt: '2026-09-22T12:00:00Z',
			}]]),
		);
		const entry = sections[0].entries[0];
		const hover = typeof entry.hover?.content === 'function' ? entry.hover.content() : undefined;
		hover?.querySelector<HTMLElement>('.sessions-commit-hover-reference')?.click();
		void entry.hoverActions?.[0].run();
		void entry.toolbarActions?.[0].run();

		assert.deepStrictEqual({
			label: entry.label,
			actionLabels: entry.toolbarActions?.map(action => action.label),
			hoverActionLabels: entry.hoverActions?.map(action => action.label),
			hoverClassName: hover?.className,
			hoverText: hover?.textContent,
			opened,
			copied,
		}, {
			label: 'Authoritative subject',
			actionLabels: ['Copy Commit URL'],
			hoverActionLabels: ['Copy Commit Hash'],
			hoverClassName: 'chat-pill-hover-content sessions-commit-hover compact',
			hoverText: 'microsoft/vscodeon Sep 22Authoritative subject @abc123Detailed commit body@octocat committed this change',
			opened: ['commit'],
			copied: ['abc123', link.toString(true)],
		});
	});

	test('keeps commit hover controls stable through rebuilding and refreshes callbacks on reopening', () => {
		const cache = disposables.add(new ChatPillHoverCache());
		const opened: string[] = [];
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const artifact: ISessionArtifact = { id: 'commit', kind: SessionArtifactKind.Commit, label: 'Commit', isArtifact: false, link, commitHash: 'abc123' };
		const commits = new Map<string, GitHubCommit>([['commit', {
			sha: 'abc123', message: 'Authoritative subject', url: link.toString(),
			author: { login: 'octocat' }, committedAt: '2026-09-22T12:00:00Z',
		}]]);
		const build = (scope: string) => buildSessionArtifactSections(
			[artifact], { ...actions, openExternal: () => opened.push(scope) },
			labelService, true, new Set(), commits, undefined, undefined, cache,
		)[0].entries[0].hover!;
		const render = (hover: NonNullable<IChatPillEntry['hover']>) => {
			const content = typeof hover.content === 'function' ? hover.content() : undefined;
			assert.ok(content instanceof HTMLElement);
			return content;
		};
		cache.retain(new Set(['commit']), 'session-1');
		const first = build('old');
		const content = render(first);
		mainWindow.document.body.appendChild(content);
		disposables.add(toDisposable(() => content.remove()));
		const control = first.getTabbableElements?.()[0]!;
		control.focus();
		const updated = build('new');
		const whileOpen = {
			sameContent: render(updated) === content,
			sameControl: updated.getTabbableElements?.()[0] === control,
			focusPreserved: mainWindow.document.activeElement === control,
			controls: updated.getTabbableElements?.().length,
		};
		content.remove();
		render(updated);
		updated.getTabbableElements?.()[0].click();
		cache.retain(new Set(['commit']), 'session-2');
		const otherSession = build('other session');
		render(otherSession);
		otherSession.getTabbableElements?.()[0].click();
		assert.deepStrictEqual({
			whileOpen, reopenedControls: updated.getTabbableElements?.().length,
			scopeEvicted: updated !== otherSession, opened,
		}, {
			whileOpen: { sameContent: true, sameControl: true, focusPreserved: true, controls: 2 },
			reopenedControls: 2, scopeEvicted: true, opened: ['new', 'other session'],
		});
	});

	test('hydrates GitHub commit metadata through the Agents window GitHub service', async () => {
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const commit: GitHubCommit = {
			sha: 'abc123',
			message: 'Resolved commit subject\n\nResolved commit body',
			url: link.toString(true),
			author: { login: 'octocat' },
			committedAt: '2026-09-22T12:00:00Z',
		};
		const { presentation } = createPresentation([
			{ id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' },
		], undefined, commit);

		presentation.referenceSections.get();
		await timeout(0);
		const entry = presentation.referenceSections.get().flatMap(section => section.entries)[0];
		const hover = typeof entry.hover?.content === 'function' ? entry.hover.content() : undefined;

		assert.deepStrictEqual({
			label: entry.label,
			rowActions: entry.toolbarActions?.map(action => action.label),
			hoverActions: entry.hoverActions?.map(action => action.label),
			hoverClassName: hover?.className,
			hoverText: hover?.textContent,
		}, {
			label: 'Resolved commit subject',
			rowActions: ['Copy Commit URL'],
			hoverActions: ['Copy Commit Hash'],
			hoverClassName: 'chat-pill-hover-content sessions-commit-hover compact',
			hoverText: 'microsoft/vscodeon Sep 22Resolved commit subject @abc123Resolved commit body@octocat committed this change',
		});
	});

	test('retries GitHub commit metadata after a transient lookup failure', async () => {
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const artifact: ISessionArtifact = { id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' };
		const commit: GitHubCommit = {
			sha: 'abc123',
			message: 'Resolved after retry',
			url: link.toString(true),
			author: { login: 'octocat' },
			committedAt: '2026-09-22T12:00:00Z',
		};
		let attempts = 0;
		const { presentation, artifacts } = createPresentation([artifact], undefined, undefined, async () => {
			attempts++;
			if (attempts === 1) {
				throw new Error('offline');
			}
			return commit;
		});
		let label: string | undefined;
		disposables.add(autorun(reader => {
			label = presentation.referenceSections.read(reader).flatMap(section => section.entries)[0]?.label;
		}));

		await timeout(0);
		artifacts.set([artifact], undefined);
		await timeout(0);

		assert.deepStrictEqual({ attempts, label }, { attempts: 2, label: 'Resolved after retry' });
	});

	for (const { kind, statusCode } of [{ kind: 'notFound', statusCode: 404 }, { kind: 'authorization', statusCode: 403 }] as const) {
		test(`does not repeat a ${statusCode} commit lookup on every artifact update`, async () => {
			const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
			const artifact: ISessionArtifact = { id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' };
			let attempts = 0;
			const { presentation, artifacts } = createPresentation([artifact], undefined, undefined, async () => {
				attempts++;
				throw new GitHubRequestError(`GitHub request failed with ${statusCode}`, kind, statusCode);
			});
			let label: string | undefined;
			disposables.add(autorun(reader => {
				label = presentation.referenceSections.read(reader).flatMap(section => section.entries)[0]?.label;
			}));
			await timeout(0);
			for (let update = 0; update < 20; update++) {
				artifacts.set([{ ...artifact }], undefined);
				await timeout(0);
			}
			const afterUpdates = attempts;
			// A commit that leaves the session and comes back is looked up again.
			artifacts.set([], undefined);
			artifacts.set([{ ...artifact }], undefined);
			await timeout(0);

			assert.deepStrictEqual({ afterUpdates, afterReturn: attempts, label }, { afterUpdates: 1, afterReturn: 2, label: 'Recorded commit' });
		});
	}

	test('retries a refused commit lookup after a growing delay', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const artifact: ISessionArtifact = { id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' };
		const attemptedAt: number[] = [];
		const start = Date.now();
		const { presentation, artifacts } = createPresentation([artifact], undefined, undefined, async () => {
			attemptedAt.push(Date.now() - start);
			throw new GitHubRequestError('Not Found', 'notFound', 404);
		});
		disposables.add(autorun(reader => presentation.referenceSections.read(reader)));
		// An artifact update every 10 seconds for 3 minutes.
		for (let elapsed = 0; elapsed < 180_000; elapsed += 10_000) {
			await timeout(10_000);
			artifacts.set([{ ...artifact }], undefined);
		}
		await timeout(0);

		assert.deepStrictEqual(attemptedAt, [0, 30_000, 90_000]);
	}));

	test('retries a refused commit lookup when the GitHub account changes', async () => {
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const onDidChangeDefaultClient = disposables.add(new Emitter<void>());
		let attempts = 0;
		const { presentation } = createPresentation([
			{ id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' },
		], undefined, undefined, async () => {
			attempts++;
			if (attempts === 1) {
				throw new GitHubRequestError('Forbidden', 'authorization', 403);
			}
			return {
				sha: 'abc123',
				message: 'Readable with the other account',
				url: link.toString(true),
				author: { login: 'octocat' },
				committedAt: '2026-09-22T12:00:00Z',
			};
		}, false, upcastPartial<IWorkbenchGitHubService>({ onDidChangeDefaultClient: onDidChangeDefaultClient.event, acquireDefaultAccountClient: () => new Promise(() => { }) }));
		let label: string | undefined;
		disposables.add(autorun(reader => {
			label = presentation.referenceSections.read(reader).flatMap(section => section.entries)[0]?.label;
		}));
		await timeout(0);
		const beforeChange = { attempts, label };
		onDidChangeDefaultClient.fire();
		await timeout(0);

		assert.deepStrictEqual({ beforeChange, afterChange: { attempts, label } }, {
			beforeChange: { attempts: 1, label: 'Recorded commit' },
			afterChange: { attempts: 2, label: 'Readable with the other account' },
		});
	});

	test('looks a commit up again when the GitHub account changes during the lookup', async () => {
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const onDidChangeDefaultClient = disposables.add(new Emitter<void>());
		const pending: DeferredPromise<GitHubCommit>[] = [];
		let attempts = 0;
		const { presentation } = createPresentation([
			{ id: 'commit', kind: SessionArtifactKind.Commit, label: 'Recorded commit', isArtifact: false, link, commitHash: 'abc123' },
		], undefined, undefined, async () => {
			attempts++;
			if (attempts === 1) {
				const request = new DeferredPromise<GitHubCommit>();
				pending.push(request);
				return request.p;
			}
			return {
				sha: 'abc123',
				message: 'Read with the new account',
				url: link.toString(true),
				author: { login: 'octocat' },
				committedAt: '2026-09-22T12:00:00Z',
			};
		}, false, upcastPartial<IWorkbenchGitHubService>({ onDidChangeDefaultClient: onDidChangeDefaultClient.event, acquireDefaultAccountClient: () => new Promise(() => { }) }));
		// Like the GitHub API client, abort the requests of the previous account when it changes.
		disposables.add(onDidChangeDefaultClient.event(() => pending.splice(0).forEach(request => request.error(new CancellationError()))));
		let label: string | undefined;
		disposables.add(autorun(reader => {
			label = presentation.referenceSections.read(reader).flatMap(section => section.entries)[0]?.label;
		}));
		await timeout(0);
		const beforeChange = { attempts, label };
		onDidChangeDefaultClient.fire();
		await timeout(0);

		assert.deepStrictEqual({ beforeChange, afterChange: { attempts, label } }, {
			beforeChange: { attempts: 1, label: 'Recorded commit' },
			afterChange: { attempts: 2, label: 'Read with the new account' },
		});
	});

	for (const outcome of ['resolve', 'reject'] as const) {
		test(`cancels removed and disposed commit lookups when stale requests ${outcome}`, async () => {
			const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
			const artifact: ISessionArtifact = {
				id: 'commit',
				kind: SessionArtifactKind.Commit,
				label: 'Recorded commit',
				isArtifact: false,
				link,
			};
			const requests: { token: CancellationToken; result: DeferredPromise<GitHubCommit> }[] = [];
			const { presentation, artifacts } = createPresentation([artifact], undefined, undefined, (_owner, _repo, _sha, token) => {
				const result = new DeferredPromise<GitHubCommit>();
				requests.push({ token, result });
				return result.p;
			});
			presentation.referenceSections.get();
			artifacts.set([], undefined);
			artifacts.set([artifact], undefined);
			presentation.referenceSections.get();
			if (outcome === 'resolve') {
				await requests[0].result.complete({
					sha: 'abc123',
					message: 'Stale commit',
					url: link.toString(true),
					author: { login: 'octocat' },
					committedAt: '2026-09-22T12:00:00Z',
				});
			} else {
				await requests[0].result.error(new Error('Cancelled request completed late'));
			}
			await timeout(0);
			const label = presentation.referenceSections.get().flatMap(section => section.entries)[0]?.label;
			const beforeDispose = requests.map(request => request.token.isCancellationRequested);
			presentation.dispose();

			assert.deepStrictEqual({
				label,
				beforeDispose,
				afterDispose: requests.map(request => request.token.isCancellationRequested),
			}, {
				label: 'Recorded commit',
				beforeDispose: [true, false],
				afterDispose: [true, true],
			});
			await requests[1].result.error(new Error('Disposed'));
		});
	}

	test('retries a failed commit lookup without orphaning existing observers', async () => {
		const link = URI.parse('https://github.com/microsoft/vscode/commit/abc123');
		const requests: DeferredPromise<GitHubCommit>[] = [];
		const { presentation, chat } = createPresentation([
			{ id: 'reference', chat: URI.parse('chat-session://test/peer'), kind: SessionArtifactKind.Commit, label: 'Recorded reference', isArtifact: false, link },
			{ id: 'artifact', kind: SessionArtifactKind.Commit, label: 'Recorded artifact', isArtifact: true, link },
		], undefined, undefined, () => {
			const result = new DeferredPromise<GitHubCommit>();
			requests.push(result);
			return result.p;
		});
		chat.set(undefined, undefined);
		let referenceLabel: string | undefined;
		disposables.add(autorun(reader => {
			referenceLabel = presentation.referenceSections.read(reader).flatMap(section => section.entries)[0]?.label;
		}));
		await requests[0].error(new Error('offline'));
		await timeout(0);

		presentation.sections.get();
		await requests[1].complete({
			sha: 'abc123',
			message: 'Resolved after retry',
			url: link.toString(true),
			author: { login: 'octocat' },
			committedAt: '2026-09-22T12:00:00Z',
		});
		await timeout(0);

		assert.deepStrictEqual({
			requestCount: requests.length,
			referenceLabel,
			artifactLabel: presentation.sections.get().flatMap(section => section.entries)[0]?.label,
		}, {
			requestCount: 2,
			referenceLabel: 'Resolved after retry',
			artifactLabel: 'Resolved after retry',
		});
	});

	test('removes references and durable artifacts by stable id, preserving duplicates recorded by other chats', async () => {
		const duplicateLink = URI.parse('https://example.com/docs');
		const { presentation, artifacts, removed, errors, setRemovalError, chat } = createPresentation([
			{ id: 'artifact', kind: SessionArtifactKind.Website, label: 'Durable', isArtifact: true, link: duplicateLink },
			{ id: 'reference-a', chat: URI.parse('chat-session://test/a'), kind: SessionArtifactKind.Website, label: 'Docs', isArtifact: false, link: duplicateLink },
			{ id: 'reference-b', chat: URI.parse('chat-session://test/b'), kind: SessionArtifactKind.Website, label: 'Docs', isArtifact: false, link: duplicateLink },
			{ id: 'issue', kind: SessionArtifactKind.Issue, label: 'Issue', isArtifact: false, link: URI.parse('https://github.com/microsoft/vscode/issues/1') },
		]);
		chat.set(undefined, undefined);
		const read = () => ({
			sections: presentation.referenceSections.get().map(section => [section.title, section.entries.map(entry => entry.id)]),
			artifacts: presentation.sections.get().map(section => [section.title, section.entries.map(entry => entry.id)]),
		});
		const initial = read();
		const first = presentation.referenceSections.get().flatMap(section => section.entries).find(entry => entry.id === 'reference-a')!;
		await first.promotedAction?.run();
		const afterFirst = read();
		setRemovalError(new Error('offline'));
		await presentation.referenceSections.get().flatMap(section => section.entries).find(entry => entry.id === 'reference-b')?.promotedAction?.run();
		const afterFailure = read();
		setRemovalError(undefined);
		await presentation.referenceSections.get().flatMap(section => section.entries).find(entry => entry.id === 'issue')?.promotedAction?.run();
		const afterLastIssue = read();
		// Removing the durable artifact only deletes its session record; since it
		// was gated equally to references, this must succeed and empty its pill.
		await presentation.sections.get().flatMap(section => section.entries).find(entry => entry.id === 'artifact')?.promotedAction?.run();
		const afterArtifact = read();

		assert.deepStrictEqual({
			initial,
			afterFirst,
			afterFailure,
			afterLastIssue,
			afterArtifact,
			removed,
			errors,
			persisted: artifacts.get().map(artifact => artifact.id),
		}, {
			initial: { sections: [['Issues', ['issue']], ['Websites', ['reference-a', 'reference-b']]], artifacts: [['Websites', ['artifact']]] },
			afterFirst: { sections: [['Issues', ['issue']], ['Websites', ['reference-b']]], artifacts: [['Websites', ['artifact']]] },
			afterFailure: { sections: [['Issues', ['issue']], ['Websites', ['reference-b']]], artifacts: [['Websites', ['artifact']]] },
			afterLastIssue: { sections: [['Websites', ['reference-b']]], artifacts: [['Websites', ['artifact']]] },
			// The durable artifacts pill has nothing left to show once its only entry is removed.
			afterArtifact: { sections: [['Websites', ['reference-b']]], artifacts: [] },
			removed: ['reference-a', 'reference-b', 'issue', 'artifact'],
			errors: ['Could not remove Docs from this session: offline'],
			persisted: ['reference-b'],
		});
	});

	test('offers a remove action for every artifact and reference kind, gated purely on provider support', () => {
		const link = (path: string) => URI.parse(`https://example.com/${path}`);
		const entriesOf = (kind: SessionArtifactKind, isArtifact: boolean): ISessionArtifact => {
			switch (kind) {
				case SessionArtifactKind.PullRequest: return { id: `${kind}-${isArtifact}`, kind, label: 'PR', isArtifact, link: URI.parse('https://github.com/microsoft/vscode/pull/1') };
				case SessionArtifactKind.Issue: return { id: `${kind}-${isArtifact}`, kind, label: 'Issue', isArtifact, link: URI.parse('https://github.com/microsoft/vscode/issues/1') };
				case SessionArtifactKind.Commit: return { id: `${kind}-${isArtifact}`, kind, label: 'Commit', isArtifact, link: link('commit'), commitHash: 'abc123' };
				case SessionArtifactKind.Website: return { id: `${kind}-${isArtifact}`, kind, label: 'Site', isArtifact, link: link('site') };
				case SessionArtifactKind.File: return { id: `${kind}-${isArtifact}`, kind, label: 'File', isArtifact, uri: URI.file(`/repo/${isArtifact}.md`) };
				case SessionArtifactKind.Resource: return { id: `${kind}-${isArtifact}`, kind, label: 'Resource', isArtifact, uri: link('resource') };
			}
		};
		const kinds = [SessionArtifactKind.PullRequest, SessionArtifactKind.Issue, SessionArtifactKind.Commit, SessionArtifactKind.Website, SessionArtifactKind.File, SessionArtifactKind.Resource];
		const entries: ISessionArtifact[] = [];
		for (const kind of kinds) {
			entries.push(entriesOf(kind, true), entriesOf(kind, false));
		}
		// An image is a File artifact whose URI resolves to an image mime type.
		entries.push({ id: 'image-true', kind: SessionArtifactKind.File, label: 'Image', isArtifact: true, uri: URI.file('/repo/true.png') });
		entries.push({ id: 'image-false', kind: SessionArtifactKind.File, label: 'Image', isArtifact: false, uri: URI.file('/repo/false.png') });

		const withoutSupport = buildSessionArtifactSections(entries, actions, labelService, true, new Set()).flatMap(section => section.entries);
		const withSupport = buildSessionArtifactSections(entries, { ...actions, remove: async () => { } }, labelService, true, new Set()).flatMap(section => section.entries);

		const byId = (rendered: readonly IChatPillEntry[]) =>
			rendered.map(entry => [entry.id, entry.promotedAction?.hoverLabel]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
		// Expectations derive from the input entries, so a dropped or unrendered
		// kind fails instead of silently agreeing with whatever was produced.
		const expected = (removable: boolean) =>
			entries.map(entry => [entry.id, removable ? (entry.isArtifact ? 'Remove Artifact' : 'Remove Reference') : undefined]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

		assert.deepStrictEqual({
			withoutSupport: byId(withoutSupport),
			withSupport: byId(withSupport),
			websiteLabels: withSupport.filter(entry => entry.id.startsWith(`${SessionArtifactKind.Website}-`)).map(entry => entry.promotedAction?.label),
		}, {
			// No entry of any kind — artifact or reference — gets a remove action without provider support.
			withoutSupport: expected(false),
			// Every kind gets a remove action once the provider supports it, named for whether it removes an artifact or a reference.
			withSupport: expected(true),
			websiteLabels: ['Remove "Site" Artifact', 'Remove "Site" Reference'],
		});
	});

});
