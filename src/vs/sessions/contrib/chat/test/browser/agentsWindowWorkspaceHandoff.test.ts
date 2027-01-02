/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { extUri } from '../../../../../base/common/resources.js';
import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { INotificationService, IPromptChoice, IPromptChoiceWithMenu, NoOpNotification } from '../../../../../platform/notification/common/notification.js';
import { ILifecycleService, LifecyclePhase } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { SessionView } from '../../../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { ISessionsSetUpService } from '../../../../browser/sessionsSetUpService.js';
import { WorkspaceSelectionOrigin, ISelectNoWorkspaceOptions, ISelectWorkspaceOptions, WorkspaceSelectionResult } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ISession, ISessionWorkspace } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IOpenNewSessionOptions, ISessionNavigationRequest, ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsPartService } from '../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { WorkspaceHandoffState } from '../../../sessions/browser/sessionsWindowOpenTelemetry.js';
import { AgentsWindowWorkspaceHandoff, IAgentsWindowWorkspaceFolders, WORKSPACE_HANDOFF_TIMEOUT_MS } from '../../browser/agentsWindowWorkspaceHandoff.js';
import { IRecentSessionWorkspace, ISessionWorkspacesService } from '../../../../../workbench/services/sessions/common/sessionWorkspaces.js';
import { INewSessionComposerService, NewSessionComposerService } from '../../../../../workbench/contrib/sessions/browser/newSessionComposerService.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IChatDraft, reviveChatDraft, serializeChatDraft } from '../../../../../workbench/contrib/chat/common/attachments/chatDraft.js';
import { toFileVariableEntry } from '../../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { writeNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ITestSessionsService, ITestSessionWithChat, stubFocusedSessionHostFromSessionsService, withCreatedStatus } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { IRemoteWorkspaceFolder, IRemoteWorkspaceHandoffService, RemoteWorkspaceHandoffResult } from '../../../../common/remoteWorkspaceHandoff.js';
import { AGENT_HOST_SCHEME } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IWorkspaceTrustManagementService, IWorkspaceTrustRequestService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchEnvironmentService } from '../../../../../workbench/services/environment/common/environmentService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';

suite('Agents Window workspace handoff', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const folderUri = URI.file('/private/from-editor');

	function createHarness(whenStartupProvidersRegistered: Promise<unknown> = Promise.resolve()) {
		const instantiationService = disposables.add(new TestInstantiationService());
		const composerService = disposables.add(new NewSessionComposerService());
		const activeSession = observableValue<ITestSessionWithChat | undefined>('activeSession', undefined);
		const initialRestoreComplete = observableValue('restored', true);
		const navigationRequest = observableValue<ISessionNavigationRequest | undefined>('navigationRequest', undefined);
		const onWillSend = disposables.add(new Emitter<ISession>());
		const inputChanged = disposables.add(new Emitter<void>());
		const composerSessionResource = observableValue<URI | undefined>('composerSessionResource', undefined);
		const storage = disposables.add(new InMemoryStorageService());
		const drafts: IChatDraft[] = [];
		const draftOptions: ISelectWorkspaceOptions[] = [];
		const noWorkspaceSelections: ISelectNoWorkspaceOptions[] = [];
		const selections: { folder: URI; options?: ISelectWorkspaceOptions }[] = [];
		const notifications: (IPromptChoice | IPromptChoiceWithMenu)[][] = [];
		const notificationMessages: string[] = [];
		const remoteRequests: IRemoteWorkspaceFolder[] = [];
		const states: WorkspaceHandoffState[] = [];
		const openingOptions: boolean[] = [];
		let providerReady = true;
		let providerId = 'local';
		let acceptsWorkspace = (_folder: URI) => true;
		let requiresWorkspaceTrust = false;
		const trustRequests: URI[] = [];
		let grantTrust = false;
		instantiationService.stub(IWorkspaceTrustRequestService, upcastPartial<IWorkspaceTrustRequestService>({
			requestResourcesTrust: async request => {
				trustRequests.push(...(request.uris ?? []));
				return grantTrust;
			},
		}));
		let isTrustedUri = (_uri: URI) => true;
		let viewReady = true;
		let applies = true;
		let defaultAllowed = true;
		let noWorkspaceResult: WorkspaceSelectionResult = 'applied';
		let remoteResolution: RemoteWorkspaceHandoffResult = { unavailableReason: 'Unavailable.' };
		let welcome = Promise.resolve();
		let resolutionError: Error | undefined;
		let input: IChatDraft = { inputText: '', attachments: [] };
		let inputReady = true;
		let draftReady = Promise.resolve();
		const workspacesEnabled = observableValue('workspacesEnabled', true);
		const knownWorkspaces: IRecentSessionWorkspace[] = [];
		const openedWorkspaceFiles: URI[] = [];
		let openWorkspace = async (file: URI): Promise<IRecentSessionWorkspace> => { throw new Error(`Cannot read ${file.path}`); };
		instantiationService.stub(IUriIdentityService, upcastPartial<IUriIdentityService>({ extUri }));
		instantiationService.stub(ISessionWorkspacesService, upcastPartial<ISessionWorkspacesService>({
			enabled: workspacesEnabled,
			getWorkspace: uri => knownWorkspaces.find(workspace => [workspace.uri, ...workspace.previousUris ?? []].some(candidate => candidate.toString() === uri.toString())),
			// Rereads the managed workspaces only, which leaves a VS Code recent as it was
			refresh: async () => { },
			openWorkspace: file => {
				openedWorkspaceFiles.push(file);
				return openWorkspace(file);
			},
		}));
		const sessionsService = upcastPartial<ITestSessionsService>({
			activeSession,
			initialRestoreComplete,
			navigationRequest,
			openNewSession: async (options?: IOpenNewSessionOptions, token = CancellationToken.None) => {
				if (!options?.preserveNavigation) {
					navigationRequest.set({ token }, undefined);
				}
				openingOptions.push(!!options?.cancelRestore);
				activeSession.set(undefined, undefined);
				composerSessionResource.set(URI.parse('test:/new-draft'), undefined);
				return { session: undefined, trustDeclined: false };
			},
		});
		instantiationService.stub(ISessionsService, sessionsService);
		stubFocusedSessionHostFromSessionsService(instantiationService);
		instantiationService.stub(ISessionsManagementService, upcastPartial<ISessionsManagementService>({
			onWillSendRequest: onWillSend.event,
			resolveWorkspace: folder => {
				if (resolutionError) {
					throw resolutionError;
				}
				return providerReady && acceptsWorkspace(folder) ? { providerId, workspace: upcastPartial<ISessionWorkspace>({ requiresWorkspaceTrust }) } : undefined;
			},
		}));
		instantiationService.stub(IWorkspaceTrustManagementService, upcastPartial<IWorkspaceTrustManagementService>({
			getUriTrustInfo: async uri => ({ uri, trusted: isTrustedUri(uri) }),
		}));
		instantiationService.stub(IWorkbenchEnvironmentService, upcastPartial<IWorkbenchEnvironmentService>({
			untitledWorkspacesHome: URI.file('/untitled-workspaces'),
		}));
		const sessionsPartService = upcastPartial<ISessionsPartService>({
			getSessionView: () => viewReady ? upcastPartial<SessionView>({
				selectWorkspace: (folder, options) => {
					if (options?.isDefault && !defaultAllowed) {
						return 'preserved';
					}
					selections.push({ folder, options });
					return applies ? 'applied' : 'notReady';
				},
				applyDraft: async (draft, folder, options, token) => {
					draftOptions.push(options);
					await draftReady;
					if (token.isCancellationRequested || input.inputText || input.attachments.length) {
						return 'preserved';
					}
					if (!inputReady) {
						return 'notReady';
					}
					if (folder) {
						selections.push({ folder, options });
					}
					input = reviveChatDraft(draft);
					drafts.push(input);
					return 'applied';
				},
				selectNoWorkspace: options => {
					noWorkspaceSelections.push(options ?? {});
					return noWorkspaceResult;
				},
			}) : undefined,
		});
		instantiationService.stub(ISessionsPartService, sessionsPartService);
		instantiationService.stub(ISessionsSetUpService, upcastPartial<ISessionsSetUpService>({ whenWelcomeDone: () => welcome }));
		instantiationService.stub(INewSessionComposerService, composerService);
		instantiationService.stub(IStorageService, storage);
		instantiationService.stub(ITelemetryService, NullTelemetryService);
		disposables.add(composerService.registerComposer({
			sessionResource: composerSessionResource,
			get canApplyWorkspaceDefault() { return defaultAllowed; },
			get isInputReady() { return inputReady; },
			get hasInput() { return !!input.inputText || input.attachments.length > 0; },
			onDidChangeInput: inputChanged.event,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));
		instantiationService.stub(ILifecycleService, upcastPartial<ILifecycleService>({ when: async () => { }, phase: LifecyclePhase.Eventually, onWillShutdown: Event.None }));
		instantiationService.stub(IViewsService, upcastPartial<IViewsService>({ getViewWithId: () => null }));
		instantiationService.stub(INotificationService, upcastPartial<INotificationService>({
			prompt: (_severity, message, choices) => {
				notifications.push(choices);
				notificationMessages.push(String(message));
				return new NoOpNotification();
			},
		}));
		instantiationService.stub(IRemoteWorkspaceHandoffService, upcastPartial<IRemoteWorkspaceHandoffService>({
			resolveFolder: async folder => {
				remoteRequests.push(folder);
				return remoteResolution;
			},
		}));
		instantiationService.stub(ICommandService, upcastPartial<ICommandService>({ executeCommand: async () => undefined }));
		instantiationService.stub(ILogService, upcastPartial<ILogService>({ warn: () => { }, error: () => { } }));
		const handoff = disposables.add(instantiationService.createInstance(AgentsWindowWorkspaceHandoff, whenStartupProvidersRegistered));
		return {
			handoff, composerService, sessionsService, sessionsPartService, activeSession, initialRestoreComplete, onWillSend, states, selections, notifications, openingOptions, storage, drafts,
			draftOptions, noWorkspaceSelections, notificationMessages, remoteRequests, workspacesEnabled, knownWorkspaces, openedWorkspaceFiles,
			set openWorkspaceResult(value: (file: URI) => Promise<IRecentSessionWorkspace>) { openWorkspace = value; },
			set providerReady(value: boolean) { providerReady = value; },
			set providerId(value: string) { providerId = value; },
			set acceptsWorkspace(value: (folder: URI) => boolean) { acceptsWorkspace = value; },
			trustRequests,
			set grantTrust(value: boolean) { grantTrust = value; },
			set requiresWorkspaceTrust(value: boolean) { requiresWorkspaceTrust = value; },
			set isTrustedUri(value: (uri: URI) => boolean) { isTrustedUri = value; },
			set viewReady(value: boolean) { viewReady = value; },
			set applies(value: boolean) { applies = value; },
			set defaultAllowed(value: boolean) { defaultAllowed = value; },
			set noWorkspaceResult(value: WorkspaceSelectionResult) { noWorkspaceResult = value; },
			set remoteResolution(value: RemoteWorkspaceHandoffResult) { remoteResolution = value; },
			set welcome(value: Promise<void>) { welcome = value; },
			set resolutionError(value: Error) { resolutionError = value; },
			set inputReady(value: boolean) { inputReady = value; },
			set draftReady(value: Promise<void>) { draftReady = value; },
			get input() { return input; },
			edit: (value: IChatDraft) => { input = value; inputChanged.fire(); },
			notifyInputChanged: () => inputChanged.fire(),
			openDraft: (draft: IChatDraft, folder: URI | undefined = folderUri) => handoff.selectWorkspace({ folderUri: folder, preferDevContainer: true, isDefault: false, draft: serializeChatDraft(draft) }, state => states.push(state)),
			open: (isDefault = false, folder = folderUri) => handoff.selectWorkspace({ folderUri: folder, preferDevContainer: true, isDefault }, state => states.push(state)),
			openWorkspace: (workspace: IAgentsWindowWorkspaceFolders, draft?: IChatDraft, isDefault = false) => handoff.selectWorkspace({ folderUri, workspace, preferDevContainer: false, isDefault, ...(draft ? { draft: serializeChatDraft(draft) } : undefined) }, state => states.push(state)),
		};
	}

	test('retains the requested folder through setup and late provider and view readiness, past Eventually', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			const welcome = new DeferredPromise<void>();
			harness.welcome = welcome.p;
			harness.providerReady = false;
			harness.viewReady = false;
			const opening = harness.open();
			await timeout(500);
			await welcome.complete();
			await timeout(500);
			harness.providerReady = true;
			await timeout(500);
			harness.viewReady = true;
			await opening;
			assert.deepStrictEqual({
				stages: [...new Set(harness.states)],
				openingOptions: harness.openingOptions,
				selections: harness.selections.map(entry => ({ folder: entry.folder.toString(), options: entry.options })),
				notifications: harness.notifications.length,
			}, {
				stages: ['waitingForSetup', 'waitingForSessionView', 'waitingForProvider', 'applied'],
				openingOptions: [true],
				selections: [{ folder: folderUri.toString(), options: { providerId: 'local', preferDevContainer: true, selectionOrigin: WorkspaceSelectionOrigin.WindowOpen, isDefault: false } }],
				notifications: 0,
			});
		});

	});

	test('resolves the folder only after startup providers register, so an earlier provider is not pinned', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const startupProviders = new DeferredPromise<void>();
			const harness = createHarness(startupProviders.p);
			// Cloud registers first and accepts local folders; the preferred local provider registers later.
			harness.providerId = 'cloud';
			const opening = harness.open(true);
			await timeout(500);
			const selectionsBeforeRegistration = harness.selections.length;
			harness.providerId = 'local';
			await startupProviders.complete();
			await opening;
			assert.deepStrictEqual({
				selectionsBeforeRegistration,
				stages: [...new Set(harness.states)],
				providers: harness.selections.map(entry => entry.options?.providerId),
			}, {
				selectionsBeforeRegistration: 0,
				stages: ['waitingForSetup', 'waitingForSessionView', 'waitingForProvider', 'applied'],
				providers: ['local'],
			});
		});
	});

	for (const content of [
		{ inputText: 'Keep this draft', attachments: [] },
		{ inputText: '', attachments: [toFileVariableEntry(URI.file('/already-attached'))] },
	]) {
		for (const restored of [false, true]) {
			test(`preserves ${content.inputText ? 'text' : 'attachments'} in a ${restored ? 'hidden restored' : 'mounted'} draft before navigation or workspace changes`, async () => {
				const harness = createHarness();
				if (restored) {
					harness.inputReady = false;
					writeNewChatDraftState(harness.storage, content);
				} else {
					harness.edit(content);
				}
				await harness.openDraft({ inputText: 'Incoming', attachments: [] });
				assert.deepStrictEqual({
					state: harness.states.at(-1), openings: harness.openingOptions, selections: harness.selections, drafts: harness.drafts,
				}, { state: 'preservedSession', openings: [], selections: [], drafts: [] });
			});

			for (const transferDraft of [false, true]) {
				test(`explicitly reveals the ${restored ? 'hidden restored' : 'mounted'} composer without replacing its ${content.inputText ? 'text' : 'attachments'} (incoming draft: ${transferDraft})`, async () => {
					const harness = createHarness();
					if (restored) {
						harness.inputReady = false;
						writeNewChatDraftState(harness.storage, content);
					} else {
						harness.edit(content);
					}
					await harness.handoff.selectWorkspace({
						folderUri, preferDevContainer: false, isDefault: false, revealNewSession: true,
						draft: transferDraft ? serializeChatDraft({ inputText: 'Incoming', attachments: [] }) : undefined,
					}, state => harness.states.push(state));
					assert.deepStrictEqual({
						state: harness.states.at(-1), openings: harness.openingOptions, selections: harness.selections, drafts: harness.drafts,
					}, { state: 'preservedSession', openings: [true], selections: [], drafts: [] });
				});
			}
		}
	}

	test('explicit new-session reveal opens a composer even with an inferred workspace default', async () => {
		const harness = createHarness();
		harness.initialRestoreComplete.set(false, undefined);
		await harness.handoff.selectWorkspace({
			folderUri, preferDevContainer: false, isDefault: true, revealNewSession: true,
		}, state => harness.states.push(state));
		assert.deepStrictEqual({
			state: harness.states.at(-1), openings: harness.openingOptions, selections: harness.selections,
		}, {
			state: 'applied', openings: [true],
			selections: [{ folder: folderUri, options: { providerId: 'local', preferDevContainer: false, selectionOrigin: WorkspaceSelectionOrigin.WindowContext, isDefault: true } }],
		});
	});

	test('applies a draft after setup, provider and view readiness without sending', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			const welcome = new DeferredPromise<void>();
			harness.welcome = welcome.p;
			harness.providerReady = false;
			harness.viewReady = false;
			let sends = 0;
			disposables.add(harness.onWillSend.event(() => sends++));
			const draft = { inputText: 'Incoming', attachments: [toFileVariableEntry(URI.file('/source/context'))] };
			const opening = harness.openDraft(draft);
			await timeout(100);
			await welcome.complete();
			await timeout(100);
			harness.providerReady = true;
			await timeout(100);
			harness.viewReady = true;
			await opening;
			assert.deepStrictEqual({
				state: harness.states.at(-1), drafts: harness.drafts, folder: harness.selections[0].folder, sends,
			}, { state: 'applied', drafts: [draft], folder: folderUri, sends: 0 });
		});
	});

	test('ignores draft input from the previously active created session', async () => {
		const harness = createHarness();
		const previousSession = upcastPartial<ITestSessionWithChat>({
			resource: URI.parse('test:/previous'),
			...withCreatedStatus(observableValue('created', true)),
		});
		harness.activeSession.set(previousSession, undefined);
		disposables.add(harness.composerService.registerComposer({
			sessionResource: observableValue('sessionResource', previousSession.resource),
			isInputReady: true,
			hasInput: true,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));

		await harness.openDraft({ inputText: 'Incoming', attachments: [] });

		assert.deepStrictEqual({
			state: harness.states.at(-1), openings: harness.openingOptions, drafts: harness.drafts,
		}, {
			state: 'applied', openings: [true], drafts: [{ inputText: 'Incoming', attachments: [] }],
		});
	});

	test('an empty composer accepts the source workspace even when defaults are not allowed', async () => {
		const harness = createHarness();
		harness.defaultAllowed = false;
		await harness.openDraft({ inputText: 'New task', attachments: [] });
		assert.deepStrictEqual({
			state: harness.states.at(-1), folder: harness.selections[0].folder, options: harness.selections[0].options,
		}, {
			state: 'applied', folder: folderUri,
			options: { providerId: 'local', preferDevContainer: true, selectionOrigin: WorkspaceSelectionOrigin.WindowOpen, isDefault: false },
		});
	});

	test('copies a workspace-less draft into the new-session composer', async () => {
		const harness = createHarness();
		await harness.handoff.selectWorkspace({
			preferDevContainer: false, isDefault: false, draft: serializeChatDraft({ inputText: 'No workspace yet', attachments: [] }), noWorkspace: true,
		}, state => harness.states.push(state));
		assert.deepStrictEqual({ state: harness.states.at(-1), input: harness.input.inputText, selections: harness.selections, noWorkspaceSelections: harness.noWorkspaceSelections }, {
			state: 'applied', input: 'No workspace yet', selections: [],
			noWorkspaceSelections: [{ userSelection: false, preserveNavigation: true, isDefault: false }],
		});
	});

	const remoteFolder: IRemoteWorkspaceFolder = { remoteAuthority: 'ssh-remote+host', path: '/home/me/project' };
	const agentHostFolder = URI.from({ scheme: AGENT_HOST_SCHEME, authority: 'ssh__host', path: '/home/me/project' });

	for (const draft of [false, true]) {
		test(`selects the remote agent host folder of a remote editor window (draft: ${draft})`, async () => {
			const harness = createHarness();
			harness.remoteResolution = { folderUri: agentHostFolder };
			await harness.handoff.selectWorkspace({
				remote: { kind: 'ssh', folder: remoteFolder }, preferDevContainer: false, isDefault: false,
				draft: draft ? serializeChatDraft({ inputText: 'Remote task', attachments: [] }) : undefined,
			}, state => harness.states.push(state));
			assert.deepStrictEqual({
				state: harness.states.at(-1), remoteRequests: harness.remoteRequests, folders: harness.selections.map(selection => selection.folder.toString()),
				input: harness.input.inputText, noWorkspaceSelections: harness.noWorkspaceSelections, notifications: harness.notificationMessages,
			}, {
				state: 'applied', remoteRequests: [remoteFolder], folders: [agentHostFolder.toString()],
				input: draft ? 'Remote task' : '', noWorkspaceSelections: [], notifications: [],
			});
		});
	}

	for (const { name, remote, resolution, state, message } of [
		{ name: 'an unsupported remote', remote: { kind: 'codespaces' as const, folder: undefined }, resolution: undefined, state: 'unsupportedWorkspace', message: 'The Agents Window cannot open folders from GitHub Codespaces yet. Choose a workspace to continue.' },
		{ name: 'an unavailable remote agent host', remote: { kind: 'ssh' as const, folder: remoteFolder }, resolution: { unavailableReason: 'Remote agent hosts are disabled.' }, state: 'providerUnavailable', message: 'The folder of your remote window could not be opened in the Agents Window. Remote agent hosts are disabled.' },
	]) {
		test(`starts without a workspace and explains why for ${name}`, async () => {
			const harness = createHarness();
			if (resolution) {
				harness.remoteResolution = resolution;
			}
			await harness.handoff.selectWorkspace({ remote, preferDevContainer: false, isDefault: false }, state => harness.states.push(state));
			assert.deepStrictEqual({
				state: harness.states.at(-1), selections: harness.selections, noWorkspaceSelections: harness.noWorkspaceSelections,
				notifications: harness.notificationMessages, choices: harness.notifications.map(choices => choices.map(choice => choice.label)),
			}, {
				state, selections: [], noWorkspaceSelections: [{ userSelection: false, preserveNavigation: true, isDefault: false }],
				notifications: [message], choices: [['Choose Workspace']],
			});
		});
	}

	test('an inferred remote default preserves an existing workspace choice quietly', async () => {
		const harness = createHarness();
		harness.noWorkspaceResult = 'preserved';
		await harness.handoff.selectWorkspace({ remote: { kind: 'codespaces', folder: undefined }, preferDevContainer: false, isDefault: true }, state => harness.states.push(state));
		assert.deepStrictEqual({
			state: harness.states.at(-1), noWorkspaceSelections: harness.noWorkspaceSelections, notifications: harness.notificationMessages,
		}, {
			state: 'preservedSession', noWorkspaceSelections: [{ userSelection: false, preserveNavigation: true, isDefault: true }], notifications: [],
		});
	});

	test('an inferred remote default does not add a host while a created session stays visible', async () => {
		const harness = createHarness();
		harness.activeSession.set(upcastPartial<ITestSessionWithChat>({ sessionId: 'created', ...withCreatedStatus(observableValue('created', true)) }), undefined);
		harness.remoteResolution = { folderUri: agentHostFolder };
		await harness.handoff.selectWorkspace({ remote: { kind: 'ssh', folder: remoteFolder }, preferDevContainer: false, isDefault: true }, state => harness.states.push(state));
		assert.deepStrictEqual({
			state: harness.states.at(-1), remoteRequests: harness.remoteRequests, selections: harness.selections, noWorkspaceSelections: harness.noWorkspaceSelections,
		}, { state: 'preservedSession', remoteRequests: [], selections: [], noWorkspaceSelections: [] });
	});

	for (const authority of ['ssh-remote+host', 'tunnel+host']) {
		test(`unresolvable ${authority} draft does not change the current session, workspace or input`, async () => {
			await runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 200 }, async () => {
				const harness = createHarness();
				const destinationSession = upcastPartial<ITestSessionWithChat>({ sessionId: 'destination', ...withCreatedStatus(observableValue('created', true)) });
				harness.activeSession.set(destinationSession, undefined);
				harness.acceptsWorkspace = folder => folder.scheme === Schemas.file;
				await harness.openDraft({ inputText: 'Source project task', attachments: [] }, URI.from({ scheme: Schemas.vscodeRemote, authority, path: '/source' }));
				assert.deepStrictEqual({
					state: harness.states.at(-1), active: harness.activeSession.get(),
					openings: harness.openingOptions, selections: harness.selections, drafts: harness.drafts,
					input: harness.input, recovery: harness.notifications[0]?.map(choice => choice.label),
				}, {
					state: 'providerUnavailable', active: destinationSession,
					openings: [], selections: [], drafts: [],
					input: { inputText: '', attachments: [] }, recovery: ['Retry', 'Choose Workspace'],
				});
			});
		});
	}

	test('an unresolved remote workspace preserves an occupied draft quietly', async () => {
		const harness = createHarness();
		harness.acceptsWorkspace = folder => folder.scheme === Schemas.file;
		const input = { inputText: 'Existing task', attachments: [toFileVariableEntry(URI.file('/destination/context'))] };
		harness.edit(input);
		await harness.openDraft({ inputText: 'Remote task', attachments: [] }, URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+host', path: '/source' }));
		assert.deepStrictEqual({
			state: harness.states.at(-1), input: harness.input, openings: harness.openingOptions, selections: harness.selections, notifications: harness.notifications,
		}, { state: 'preservedSession', input, openings: [], selections: [], notifications: [] });
	});

	test('waits for the requested workspace provider before navigating or applying a draft', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			const current = upcastPartial<ITestSessionWithChat>({ sessionId: 'current', ...withCreatedStatus(observableValue('created', true)) });
			harness.activeSession.set(current, undefined);
			harness.providerReady = false;
			const requested = URI.from({ scheme: 'provider-workspace', path: '/source' });
			const input = { inputText: 'Source task', attachments: [] };
			const opening = harness.openDraft(input, requested);
			await timeout(100);
			const beforeReady = { openings: [...harness.openingOptions], active: harness.activeSession.get(), drafts: [...harness.drafts] };
			harness.providerReady = true;
			await opening;
			assert.deepStrictEqual({
				beforeReady, state: harness.states.at(-1), openings: harness.openingOptions,
				folder: harness.selections[0]?.folder, drafts: harness.drafts,
			}, {
				beforeReady: { openings: [], active: current, drafts: [] },
				state: 'applied', openings: [true], folder: requested, drafts: [input],
			});
		});
	});

	test('ignores blank input notifications while waiting for the workspace provider', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			harness.providerReady = false;
			const input = { inputText: 'Source task', attachments: [] };
			const opening = harness.openDraft(input);
			await timeout(100);
			const versionBefore = harness.composerService.draftInputVersion.get();
			harness.notifyInputChanged();
			const versionAfter = harness.composerService.draftInputVersion.get();
			harness.providerReady = true;
			await opening;

			assert.deepStrictEqual({
				versionBefore, versionAfter, state: harness.states.at(-1), drafts: harness.drafts,
			}, {
				versionBefore: 0, versionAfter: 0, state: 'applied', drafts: [input],
			});
		});
	});

	for (const waitingFor of ['setup', 'provider', 'workspace'] as const) {
		test(`a newer input edit cancels a draft while waiting for ${waitingFor}`, async () => {
			await runWithFakedTimers({ useFakeTimers: true }, async () => {
				const harness = createHarness();
				const ready = new DeferredPromise<void>();
				if (waitingFor === 'setup') {
					harness.welcome = ready.p;
				} else if (waitingFor === 'provider') {
					harness.providerReady = false;
				} else {
					harness.draftReady = ready.p;
				}
				const opening = harness.openDraft({ inputText: 'Stale incoming text', attachments: [] });
				await timeout(100);
				harness.edit({ inputText: 'New destination edit', attachments: [] });
				harness.providerReady = true;
				await ready.complete();
				await opening;
				assert.deepStrictEqual({ state: harness.states.at(-1), input: harness.input.inputText, drafts: harness.drafts, selections: harness.selections }, {
					state: 'userChanged', input: 'New destination edit', drafts: [], selections: [],
				});
			});
		});
	}

	test('a superseded opening cannot overwrite a newer handed-off draft', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			const firstReady = new DeferredPromise<void>();
			harness.draftReady = firstReady.p;
			const first = harness.openDraft({ inputText: 'First', attachments: [] });
			await timeout(100);
			harness.draftReady = Promise.resolve();
			await harness.openDraft({ inputText: 'Second', attachments: [] });
			await firstReady.complete();
			await first;
			await harness.openDraft({ inputText: 'Third', attachments: [] });
			assert.deepStrictEqual({ drafts: harness.drafts.map(draft => draft.inputText), input: harness.input.inputText, last: harness.states.at(-1) }, {
				drafts: ['Second'], input: 'Second', last: 'preservedSession',
			});
		});
	});

	for (const action of ['select', 'newComposer', 'send', 'createdSession', 'supersede', 'dispose'] as const) {
		test(`${action} cancels a workspace handoff waiting for setup`, async () => {
			const harness = createHarness();
			const welcome = new DeferredPromise<void>();
			harness.welcome = welcome.p;
			const opening = harness.open();
			if (action === 'select') {
				harness.composerService.notifyUserWorkspaceSelection();
			} else if (action === 'newComposer') {
				harness.composerService.notifyUserNavigation();
			} else if (action === 'send') {
				harness.composerService.notifyWillSendRequest({ query: 'test' }, undefined);
			} else if (action === 'createdSession') {
				harness.activeSession.set(upcastPartial<ITestSessionWithChat>({ ...withCreatedStatus(observableValue('created', true)) }), undefined);
			} else if (action === 'supersede') {
				harness.handoff.cancel();
			} else {
				harness.handoff.dispose();
			}
			await opening;
			await welcome.complete();
			assert.deepStrictEqual({
				state: harness.states.at(-1),
				openings: harness.openingOptions.length,
				selections: harness.selections.length,
				notifications: harness.notifications.length,
			}, {
				state: action === 'select' || action === 'newComposer' ? 'userChanged' : action === 'send' || action === 'createdSession' ? 'sessionAlreadyCreated' : action === 'supersede' ? 'superseded' : 'cancelled',
				openings: 0,
				selections: 0,
				notifications: 0,
			});
		});
	}

	for (const waitingFor of ['setup', 'provider'] as const) {
		test(`direct remote workspace navigation cancels a handoff waiting for ${waitingFor}`, async () => {
			await runWithFakedTimers({ useFakeTimers: true }, async () => {
				const harness = createHarness();
				const welcome = new DeferredPromise<void>();
				harness.welcome = waitingFor === 'setup' ? welcome.p : Promise.resolve();
				harness.providerReady = waitingFor !== 'provider';
				const opening = harness.open();
				await timeout(100);

				const remoteFolder = URI.parse('vscode-remote://ssh-remote+host/project');
				await harness.sessionsService.openNewSession();
				harness.sessionsPartService.getSessionView(harness.activeSession.get()?.sessionId)?.selectWorkspace(remoteFolder);

				harness.providerReady = true;
				await welcome.complete();
				await opening;
				assert.deepStrictEqual({
					state: harness.states.at(-1),
					folders: harness.selections.map(selection => selection.folder.toString()),
					workspaceChoices: harness.composerService.userWorkspaceSelectionVersion.get(),
					navigationChoices: harness.composerService.userNavigationVersion.get(),
				}, {
					state: 'userChanged',
					folders: [remoteFolder.toString()],
					workspaceChoices: 0,
					navigationChoices: 0,
				});
			});
		});
	}

	test('a newer explicit folder wins when the older request resumes', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			harness.providerReady = false;
			const oldOpening = harness.open();
			await timeout(100);
			harness.providerReady = true;
			const latestFolder = URI.file('/private/latest');
			await harness.open(false, latestFolder);
			await oldOpening;
			assert.deepStrictEqual(harness.selections.map(entry => entry.folder.toString()), [latestFolder.toString()]);
		});
	});

	test('a later explicit user selection cancels provider retries', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			harness.providerReady = false;
			const opening = harness.open();
			await timeout(500);
			harness.composerService.notifyUserWorkspaceSelection();
			harness.providerReady = true;
			await opening;
			assert.deepStrictEqual({ state: harness.states.at(-1), selections: harness.selections }, { state: 'userChanged', selections: [] });
		});
	});

	for (const unavailable of ['provider', 'view', 'acknowledgement'] as const) {
		test(`offers recovery after the ${unavailable} deadline instead of claiming success`, async () => {
			await runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 200 }, async () => {
				const harness = createHarness();
				harness.providerReady = unavailable !== 'provider';
				harness.viewReady = unavailable !== 'view';
				harness.applies = unavailable !== 'acknowledgement';
				const startedAt = Date.now();
				await harness.open();
				const timedOut = { state: harness.states.at(-1), duration: Date.now() - startedAt, actions: harness.notifications[0].map(choice => choice.label) };
				harness.providerReady = harness.viewReady = harness.applies = true;
				await harness.notifications[0][0].run();
				assert.deepStrictEqual({ timedOut, retried: harness.states.at(-1) }, {
					timedOut: {
						state: unavailable === 'provider' ? 'providerUnavailable' : unavailable === 'view' ? 'viewUnavailable' : 'selectionNotApplied',
						duration: WORKSPACE_HANDOFF_TIMEOUT_MS,
						actions: ['Retry', 'Choose Workspace'],
					},
					retried: 'applied',
				});
			});
		});
	}

	test('reports provider errors with recovery rather than silently abandoning the request', async () => {
		const harness = createHarness();
		harness.resolutionError = new Error('unavailable');
		await harness.open();
		assert.deepStrictEqual({ state: harness.states.at(-1), notifications: harness.notifications.length }, { state: 'error', notifications: 1 });
	});

	test('an inferred default waits for restore without opening a new session', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			harness.initialRestoreComplete.set(false, undefined);
			const opening = harness.open(true);
			await timeout(100);
			harness.initialRestoreComplete.set(true, undefined);
			await opening;
			assert.deepStrictEqual({ openings: harness.openingOptions, origin: harness.selections[0]?.options?.selectionOrigin }, {
				openings: [],
				origin: WorkspaceSelectionOrigin.WindowContext,
			});
		});
	});

	test('cancels an inferred default while waiting for initial restore', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			harness.initialRestoreComplete.set(false, undefined);
			const opening = harness.open(true);
			await timeout(100);
			harness.handoff.cancel();
			await opening;
			harness.initialRestoreComplete.set(true, undefined);
			assert.deepStrictEqual({ state: harness.states.at(-1), selections: harness.selections }, { state: 'superseded', selections: [] });
		});
	});

	test('does not show a warning when an inferred default times out', async () => {
		await runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 200 }, async () => {
			const harness = createHarness();
			harness.providerReady = false;
			await harness.open(true);
			assert.deepStrictEqual({ state: harness.states.at(-1), notifications: harness.notifications }, { state: 'providerUnavailable', notifications: [] });
		});
	});

	test('navigating to a created session cancels pending provider retries', async () => {
		await runWithFakedTimers({ useFakeTimers: true }, async () => {
			const harness = createHarness();
			harness.providerReady = false;
			const opening = harness.open();
			await timeout(100);
			harness.activeSession.set(upcastPartial<ITestSessionWithChat>({ ...withCreatedStatus(observableValue('created', true)) }), undefined);
			harness.providerReady = true;
			await opening;
			assert.deepStrictEqual({ state: harness.states.at(-1), selections: harness.selections }, { state: 'sessionAlreadyCreated', selections: [] });
		});
	});

	test('asks the target view rather than the most recently mounted composer whether a default is safe', async () => {
		const harness = createHarness();
		disposables.add(harness.composerService.registerComposer({
			canApplyWorkspaceDefault: false,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));
		await harness.open(true);
		assert.deepStrictEqual({ state: harness.states.at(-1), selections: harness.selections.length }, { state: 'applied', selections: 1 });
	});

	test('an inferred workspace replaces an automatic Chat fallback through the target view', async () => {
		const harness = createHarness();
		harness.activeSession.set(upcastPartial<ITestSessionWithChat>({
			...withCreatedStatus(observableValue('created', false)), isQuickChat: observableValue('quickChat', true),
		}), undefined);
		disposables.add(harness.composerService.registerComposer({
			canApplyWorkspaceDefault: false,
			animatePrompt: async () => false,
			showPromptOptions: () => false,
		}));

		await harness.open(true);

		assert.deepStrictEqual({ state: harness.states.at(-1), selections: harness.selections.length }, { state: 'applied', selections: 1 });
	});

	for (const protectedState of ['restoredSession', 'quickChat', 'composer'] as const) {
		test(`an inferred default preserves ${protectedState}`, async () => {
			const harness = createHarness();
			if (protectedState === 'restoredSession') {
				harness.activeSession.set(upcastPartial<ITestSessionWithChat>({ ...withCreatedStatus(observableValue('created', true)) }), undefined);
			} else if (protectedState === 'quickChat') {
				harness.activeSession.set(upcastPartial<ITestSessionWithChat>({
					...withCreatedStatus(observableValue('created', false)), isQuickChat: observableValue('quickChat', true),
				}), undefined);
				harness.defaultAllowed = false;
			} else {
				harness.defaultAllowed = false;
			}
			await harness.open(true);
			assert.deepStrictEqual({ state: harness.states.at(-1), selections: harness.selections, openings: harness.openingOptions }, {
				state: 'preservedSession', selections: [], openings: [],
			});
		});
	}

	test('selects the editor window\'s multi-root workspace where workspaces are enabled, and its folders where they are not', async () => {
		const file = URI.file('/work/app.code-workspace');
		const folders = [URI.file('/work/client'), URI.file('/work/server')];
		const workspace = { uri: file, name: 'App', folders, owned: false };
		const run = async (name: string, setUp: (harness: ReturnType<typeof createHarness>) => void, handedOff: IAgentsWindowWorkspaceFolders, draft?: IChatDraft) => {
			const harness = createHarness();
			setUp(harness);
			await harness.openWorkspace(handedOff, draft);
			const selection = harness.selections[0];
			return {
				name,
				state: harness.states.at(-1),
				opened: harness.openedWorkspaceFiles.map(uri => uri.path),
				folder: selection?.folder.path,
				workspaceConfig: selection?.options?.workspaceConfig && { uri: selection.options.workspaceConfig.uri.path, name: selection.options.workspaceConfig.name, folders: selection.options.workspaceConfig.folders.map(uri => uri.path) },
				folders: selection?.options?.folders?.map(uri => uri.path),
			};
		};
		const appConfig = { uri: '/work/app.code-workspace', name: 'App', folders: ['/work/client', '/work/server'] };
		const renamed = URI.file('/work/app-renamed.code-workspace');
		const results = [
			await run('known file is read as it is now', harness => {
				harness.knownWorkspaces.push(workspace);
				harness.openWorkspaceResult = async () => workspace;
			}, { file, folders }),
			await run('unknown file is added', harness => harness.openWorkspaceResult = async () => workspace, { file, folders }),
			await run('unreadable file selects its folders', () => { }, { file, folders }),
			await run('untitled workspace selects its folders', () => { }, { folders }),
			await run('workspace file of one folder', harness => harness.openWorkspaceResult = async () => ({ uri: file, name: 'App', folders: [folders[1]], owned: false }), { file, folders: [folders[1]] }),
			await run('known workspace, also a VS Code recent, whose file changed while the Agents window was closed', harness => {
				// The catalogue still has the folders as the file had them, which the file no longer does
				harness.knownWorkspaces.push(workspace);
				harness.openWorkspaceResult = async () => ({ ...workspace, folders: [folders[1], folders[0]] });
			}, { file, folders: [folders[1], folders[0]] }),
			await run('workspace known by its earlier file is read under its current one', harness => {
				harness.knownWorkspaces.push({ ...workspace, uri: renamed, previousUris: [file] });
				harness.openWorkspaceResult = async uri => ({ ...workspace, uri });
			}, { file, folders }),
			await run('file whose folders cannot be read now selects the folders', harness => {
				harness.knownWorkspaces.push(workspace);
				// The workspace as last read, which reading the file again leaves marked missing
				harness.openWorkspaceResult = async () => ({ ...workspace, missing: true });
			}, { file, folders }),
			await run('known workspace whose folders cannot be confirmed now, and which the file no longer has, selects the editor window\'s folders', harness => {
				harness.knownWorkspaces.push(workspace);
				// As the workspaces service returns a known workspace when it can't tell whether the file's folders are on
				// this computer: as last read, not marked missing
				harness.openWorkspaceResult = async () => workspace;
			}, { file, folders: [folders[1], URI.file('/work/docs')] }),
			await run('workspaces disabled selects the folders of a known workspace file', harness => {
				harness.workspacesEnabled.set(false, undefined);
				harness.knownWorkspaces.push(workspace);
				harness.openWorkspaceResult = async () => workspace;
			}, { file, folders }),
			await run('workspaces disabled selects the folders of an untitled workspace', harness => harness.workspacesEnabled.set(false, undefined), { folders }),
			await run('workspaces disabled, workspace file of one folder', harness => harness.workspacesEnabled.set(false, undefined), { file, folders: [folders[1]] }),
			await run('draft keeps its folder', harness => harness.knownWorkspaces.push(workspace), { file, folders }, { inputText: 'Continue here', attachments: [] }),
		];
		assert.deepStrictEqual(results, [
			{ name: 'known file is read as it is now', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/client', workspaceConfig: appConfig, folders: undefined },
			{ name: 'unknown file is added', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/client', workspaceConfig: appConfig, folders: undefined },
			{ name: 'unreadable file selects its folders', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/client', workspaceConfig: undefined, folders: ['/work/client', '/work/server'] },
			{ name: 'untitled workspace selects its folders', state: 'applied', opened: [], folder: '/work/client', workspaceConfig: undefined, folders: ['/work/client', '/work/server'] },
			{ name: 'workspace file of one folder', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/server', workspaceConfig: { uri: '/work/app.code-workspace', name: 'App', folders: ['/work/server'] }, folders: undefined },
			{ name: 'known workspace, also a VS Code recent, whose file changed while the Agents window was closed', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/server', workspaceConfig: { uri: '/work/app.code-workspace', name: 'App', folders: ['/work/server', '/work/client'] }, folders: undefined },
			{ name: 'workspace known by its earlier file is read under its current one', state: 'applied', opened: ['/work/app-renamed.code-workspace'], folder: '/work/client', workspaceConfig: { ...appConfig, uri: '/work/app-renamed.code-workspace' }, folders: undefined },
			{ name: 'file whose folders cannot be read now selects the folders', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/client', workspaceConfig: undefined, folders: ['/work/client', '/work/server'] },
			{ name: 'known workspace whose folders cannot be confirmed now, and which the file no longer has, selects the editor window\'s folders', state: 'applied', opened: ['/work/app.code-workspace'], folder: '/work/server', workspaceConfig: undefined, folders: ['/work/server', '/work/docs'] },
			{ name: 'workspaces disabled selects the folders of a known workspace file', state: 'applied', opened: [], folder: '/work/client', workspaceConfig: undefined, folders: ['/work/client', '/work/server'] },
			{ name: 'workspaces disabled selects the folders of an untitled workspace', state: 'applied', opened: [], folder: '/work/client', workspaceConfig: undefined, folders: ['/work/client', '/work/server'] },
			{ name: 'workspaces disabled, workspace file of one folder', state: 'applied', opened: [], folder: '/private/from-editor', workspaceConfig: undefined, folders: undefined },
			{ name: 'draft keeps its folder', state: 'applied', opened: [], folder: '/private/from-editor', workspaceConfig: undefined, folders: undefined },
		]);
	});

	test('adds the editor window\'s workspace neither for an inferred default that keeps a restored session nor after the handoff is superseded', async () => {
		const file = URI.file('/work/app.code-workspace');
		const folders = [URI.file('/work/client'), URI.file('/work/server')];
		const workspace = { uri: file, name: 'App', folders, owned: false };

		const restored = createHarness();
		restored.openWorkspaceResult = async () => workspace;
		restored.activeSession.set(upcastPartial<ITestSessionWithChat>({ ...withCreatedStatus(observableValue('created', true)) }), undefined);
		await restored.openWorkspace({ file, folders }, undefined, true);

		const providers = new DeferredPromise<void>();
		const superseded = createHarness(providers.p);
		superseded.openWorkspaceResult = async () => workspace;
		const opening = superseded.openWorkspace({ file, folders });
		await timeout(0);
		superseded.handoff.cancel();
		await providers.complete();
		await opening;

		assert.deepStrictEqual({
			restored: { state: restored.states.at(-1), opened: restored.openedWorkspaceFiles.length, selections: restored.selections.length },
			superseded: { opened: superseded.openedWorkspaceFiles.length, selections: superseded.selections.length },
		}, {
			restored: { state: 'preservedSession', opened: 0, selections: 0 },
			superseded: { opened: 0, selections: 0 },
		});
	});

	for (const grant of [true, false]) {
		test(`explicit folder selection requests trust and respects the answer (grant: ${grant})`, async () => {
			const harness = createHarness();
			harness.requiresWorkspaceTrust = true;
			harness.isTrustedUri = () => false;
			harness.grantTrust = grant;
			await harness.handoff.selectWorkspace({ folderUri, preferDevContainer: false, isDefault: false, revealNewSession: true, promptForTrust: true }, () => { });
			assert.deepStrictEqual(harness.trustRequests, [folderUri]);
			assert.deepStrictEqual(harness.selections.map(s => s.folder), grant ? [folderUri] : []);
			assert.strictEqual(harness.noWorkspaceSelections.length, grant ? 0 : 1);
		});
	}

	test('picks quick chat instead of pre-selecting an untrusted local, remote, or multi-root workspace, while keeping trusted folders and drafts', async () => {
		const untrustedLocal = createHarness();
		untrustedLocal.requiresWorkspaceTrust = true;
		untrustedLocal.isTrustedUri = () => false;
		await untrustedLocal.open(false);

		const trustedLocal = createHarness();
		trustedLocal.requiresWorkspaceTrust = true;
		trustedLocal.isTrustedUri = uri => uri.toString() === folderUri.toString();
		await trustedLocal.open(false);

		const untrustedRemote = createHarness();
		untrustedRemote.requiresWorkspaceTrust = true;
		untrustedRemote.isTrustedUri = () => false;
		untrustedRemote.remoteResolution = { folderUri: agentHostFolder };
		await untrustedRemote.handoff.selectWorkspace({ remote: { kind: 'ssh', folder: remoteFolder }, preferDevContainer: false, isDefault: false }, state => untrustedRemote.states.push(state));

		const untrustedWorkspaceFile = createHarness();
		untrustedWorkspaceFile.requiresWorkspaceTrust = true;
		const wsFile = URI.file('/work/app.code-workspace');
		const wsFolders = [URI.file('/work/client'), URI.file('/work/server')];
		untrustedWorkspaceFile.openWorkspaceResult = async () => ({ uri: wsFile, name: 'App', folders: wsFolders, owned: false });
		// Folders are trusted, but the saved .code-workspace file is not.
		untrustedWorkspaceFile.isTrustedUri = uri => uri.path !== wsFile.path;
		await untrustedWorkspaceFile.openWorkspace({ file: wsFile, folders: wsFolders });

		// A workspace file the Agents window owns is not asked for: only its folders are
		const untrustedOwnedWorkspaceFile = createHarness();
		untrustedOwnedWorkspaceFile.requiresWorkspaceTrust = true;
		const ownedFile = URI.file('/AgentsWorkspaces/1/App.code-workspace');
		untrustedOwnedWorkspaceFile.openWorkspaceResult = async () => ({ uri: ownedFile, name: 'App', folders: wsFolders, owned: true });
		untrustedOwnedWorkspaceFile.isTrustedUri = uri => uri.path !== ownedFile.path;
		await untrustedOwnedWorkspaceFile.openWorkspace({ file: ownedFile, folders: wsFolders });

		const untrustedWithDraft = createHarness();
		untrustedWithDraft.requiresWorkspaceTrust = true;
		untrustedWithDraft.isTrustedUri = () => false;
		await untrustedWithDraft.openDraft({ inputText: 'Work on this folder', attachments: [] });

		assert.deepStrictEqual({
			untrustedLocal: { state: untrustedLocal.states.at(-1), selections: untrustedLocal.selections.length, noWorkspace: untrustedLocal.noWorkspaceSelections, notifications: untrustedLocal.notificationMessages },
			trustedLocal: { state: trustedLocal.states.at(-1), selections: trustedLocal.selections.map(s => s.folder.path), noWorkspace: trustedLocal.noWorkspaceSelections.length },
			untrustedRemote: { state: untrustedRemote.states.at(-1), selections: untrustedRemote.selections.length, noWorkspace: untrustedRemote.noWorkspaceSelections, notifications: untrustedRemote.notificationMessages },
			untrustedWorkspaceFile: { state: untrustedWorkspaceFile.states.at(-1), selections: untrustedWorkspaceFile.selections.length, noWorkspace: untrustedWorkspaceFile.noWorkspaceSelections },
			untrustedOwnedWorkspaceFile: { state: untrustedOwnedWorkspaceFile.states.at(-1), selections: untrustedOwnedWorkspaceFile.selections.map(s => s.folder.path), noWorkspace: untrustedOwnedWorkspaceFile.noWorkspaceSelections.length },
			untrustedWithDraft: { state: untrustedWithDraft.states.at(-1), selections: untrustedWithDraft.selections.map(s => s.folder.path), noWorkspace: untrustedWithDraft.noWorkspaceSelections.length },
		}, {
			untrustedLocal: { state: 'applied', selections: 0, noWorkspace: [{ userSelection: false, preserveNavigation: true, isDefault: false, persist: false, automaticFallback: true }], notifications: [] },
			trustedLocal: { state: 'applied', selections: ['/private/from-editor'], noWorkspace: 0 },
			untrustedRemote: { state: 'applied', selections: 0, noWorkspace: [{ userSelection: false, preserveNavigation: true, isDefault: false, persist: false, automaticFallback: true }], notifications: [] },
			untrustedWorkspaceFile: { state: 'applied', selections: 0, noWorkspace: [{ userSelection: false, preserveNavigation: true, isDefault: false, persist: false, automaticFallback: true }] },
			untrustedOwnedWorkspaceFile: { state: 'applied', selections: ['/work/client'], noWorkspace: 0 },
			untrustedWithDraft: { state: 'applied', selections: ['/private/from-editor'], noWorkspace: 0 },
		});
	});

	test('selects the editor window\'s folders rather than its workspace when the workspace file has the same folders in another order', async () => {
		const file = URI.file('/work/app.code-workspace');
		const client = URI.file('/work/client');
		const server = URI.file('/work/server');
		const select = async (known: readonly URI[]) => {
			const harness = createHarness();
			harness.openWorkspaceResult = async () => ({ uri: file, name: 'App', folders: known, owned: false });
			await harness.openWorkspace({ file, folders: [client, server] });
			const options = harness.selections[0]?.options;
			return { workspaceConfig: options?.workspaceConfig?.uri.path, folders: options?.folders?.map(uri => uri.path) };
		};

		assert.deepStrictEqual({ same: await select([client, server]), reordered: await select([server, client]) }, {
			same: { workspaceConfig: '/work/app.code-workspace', folders: undefined },
			reordered: { workspaceConfig: undefined, folders: ['/work/client', '/work/server'] },
		});
	});
});
