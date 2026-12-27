/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $, addDisposableListener, EventType } from '../../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { DeferredPromise, disposableTimeout } from '../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { IReference, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/virtualScheduling/index.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IConfigurationChangeEvent } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ChatSessionArchiveActionWordingSettingId } from '../../../../../../platform/chat/common/sessionArchiveActions.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestDialogService } from '../../../../../../platform/dialogs/test/common/testDialogService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { Memento } from '../../../../../common/memento.js';
import { NullWorkbenchAssignmentService } from '../../../../../services/assignment/test/common/nullAssignmentService.js';
import { TestHostService, TestLayoutService, TestQuickInputService } from '../../../../../test/browser/workbenchTestServices.js';
import { TestChatEntitlementService, TestLifecycleService, TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IViewsService } from '../../../../../services/views/common/viewsService.js';
import { IChatService } from '../../../../chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel } from '../../../../chat/common/model/chatModel.js';
import { OnboardingScenarioService } from '../../../../onboarding/browser/onboardingService.js';
import { ISpotlightPayload, SPOTLIGHT_PRESENTATION_KIND } from '../../../../onboarding/browser/spotlight/spotlightTypes.js';
import { SpotlightOverlay } from '../../../../onboarding/browser/spotlight/spotlightOverlay.js';
import { SpotlightPresentation } from '../../../../onboarding/browser/spotlight/spotlightPresentation.js';
import { markOnboardingTarget } from '../../../../onboarding/browser/spotlight/onboardingTarget.js';
import { IOnboardingPresentation, onboardingPresentationRegistry } from '../../../../onboarding/common/onboardingPresentation.js';
import { OnboardingDismissReason, OnboardingOutcome } from '../../../../onboarding/common/onboardingScenario.js';
import { ONBOARDING_DEVELOPER_MODE_CONFIG, ONBOARDING_ENABLED_CONFIG } from '../../../../onboarding/common/onboardingScenarioService.js';
import { hashSessionIdForTelemetry } from '../../../common/sessionsTelemetry.js';
import { IChat, IGitHubInfo, IGitHubPullRequestRef, ISession, ISessionArtifact, ISessionWorkspace, SessionArtifactKind, SessionRemoteConnectionStatus, SessionStatus } from '../../../../../services/sessions/common/session.js';
import { ISessionsChangeEvent, ISessionsManagementService } from '../../../common/sessionsManagement.js';
import { ISessionsService } from '../../../browser/sessionsService.js';
import { IGitHubService } from '../../../browser/github/githubService.js';
import { GitHubPullRequestModel } from '../../../browser/github/models/githubPullRequestModel.js';
import { GitHubPullRequestState, IGitHubPullRequest } from '../../../common/github/types.js';
import { getPullRequestKey } from '../../../common/github/utils.js';
import { AUTOMATIC_MERGED_SESSION_CLEANUP_SETTINGS_QUERY } from '../../../common/github/sessionLifecycleSettings.js';
import { SESSION_ARCHIVE_TOUR_ID } from '../../../browser/tours/sessionArchiveTour.js';
import { SESSION_ARCHIVE_NUDGE_SETTING, SessionArchiveNudge, SessionArchiveNudgeService } from '../../../browser/chat/sessionArchiveNudge.js';
import { SessionsList } from '../../../browser/views/sessionsList.js';
import { getSessionArchiveOnboardingTargetId } from '../../../browser/views/sessionsListRenderers.js';
import { SessionsView, SessionsViewId } from '../../../browser/views/sessionsView.js';
import { ITestSessionWithChat } from '../sessionHostTestUtils.js';

suite('SessionArchiveNudge', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => Memento.clear(StorageScope.APPLICATION));

	function artifact(number: number, overrides: Partial<ISessionArtifact> = {}): ISessionArtifact {
		return {
			id: `pr-${number}`,
			kind: SessionArtifactKind.PullRequest,
			isArtifact: true,
			isGitHub: true,
			label: `Pull request ${number}`,
			link: URI.parse(`https://github.com/owner/repo/pull/${number}`),
			...overrides,
		};
	}

	function createSession(id: string = 'session') {
		return new class extends mock<ITestSessionWithChat>() {
			override readonly sessionId = `test:${id}`;
			override readonly resource = URI.from({ scheme: 'test-session', path: `/${id}` });
			override readonly status = observableValue<SessionStatus>(this, SessionStatus.Completed);
			override readonly isArchived = observableValue(this, false);
			override readonly loading = observableValue(this, false);
			override readonly isNewSessionRequestInProgress = observableValue(this, false);
			override readonly worktreePending = observableValue(this, false);
			override readonly artifacts = observableValue<readonly ISessionArtifact[]>(this, [artifact(1)]);
			override readonly chats = observableValue<readonly IChat[]>(this, []);
			override readonly mainChat = observableValue<IChat>(this, new class extends mock<IChat>() {
				override readonly resource = URI.from({ scheme: 'test-chat', path: `/${id}` });
			}());
			override readonly workspace = observableValue<ISessionWorkspace | undefined>(this, undefined);
			override readonly remoteConnectionStatus = observableValue<SessionRemoteConnectionStatus>(this, { kind: 'connected' });
		}();
	}

	function createPeerChat(path: string, canArchive = true) {
		return new class extends mock<IChat>() {
			override readonly resource = URI.from({ scheme: 'test-chat', path: `/${path}` });
			override readonly status = observableValue<SessionStatus>(this, SessionStatus.Completed);
			override readonly workspace = observableValue<ISessionWorkspace | undefined>(this, undefined);
			override readonly isArchived = observableValue(this, false);
			override readonly capabilities = constObservable({ canRename: true, canArchive, canDelete: true });
		}();
	}

	function pullRequestRef(number: number, overrides: Partial<IGitHubPullRequestRef> = {}): IGitHubPullRequestRef {
		return { owner: 'owner', repo: 'repo', number, uri: URI.parse(`https://github.com/owner/repo/pull/${number}`), createdByThisSession: true, ...overrides };
	}

	function setGitHubInfo(session: ReturnType<typeof createSession>, ...infos: IGitHubInfo[]) {
		const values = infos.map(info => observableValue<IGitHubInfo | undefined>('gitHubInfo', info));
		session.workspace.set(upcastPartial<ISessionWorkspace>({
			folders: values.map((gitHubInfo, index) => ({
				root: URI.file(`/repo${index}`), workingDirectory: URI.file(`/repo${index}`), name: `repo${index}`, description: undefined,
				gitRepository: { uri: URI.file(`/repo${index}`), workTreeUri: undefined, baseBranchName: undefined, gitHubInfo },
			})),
			isVirtualWorkspace: false,
		}), undefined);
		return values;
	}

	function setup(sessions = [createSession()], enabled = true, enterpriseHost?: string, onboardingEnabled = false) {
		const configuration = new TestConfigurationService({ [SESSION_ARCHIVE_NUDGE_SETTING]: enabled, [ONBOARDING_ENABLED_CONFIG]: onboardingEnabled });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const entitlement = new TestChatEntitlementService();
		const storage = store.add(new TestStorageService());
		const archived = store.add(new Emitter<ISession>());
		const unarchived = store.add(new Emitter<ISession>());
		const deleted = store.add(new Emitter<ISession>());
		const changed = store.add(new Emitter<ISessionsChangeEvent>());
		const events: { name: string; data: object | undefined }[] = [];
		const triggerTelemetry = new TestExperimentTriggerTelemetryService();
		const telemetry = new class extends mock<ITelemetryService>() {
			override publicLog2(name: string, data?: object): void {
				if (name === 'experimentTrigger') {
					triggerTelemetry.publicLog2(name, data);
				} else {
					events.push({ name, data });
				}
			}
		}();
		let catalog: ISession[] = sessions;
		let archiveError: Error | undefined;
		let archiveNoop = false;
		const archiveTargets: ISession[] = [];
		const chatArchiveTargets: string[] = [];
		const management = new class extends mock<ISessionsManagementService>() {
			override readonly onDidArchiveSession = archived.event;
			override readonly onDidUnarchiveSession = unarchived.event;
			override readonly onDidDeleteSession = deleted.event;
			override readonly onDidChangeSessions = changed.event;
			override getSessions(): ISession[] { return catalog; }
			override async archiveSession(session: ISession): Promise<void> {
				archiveTargets.push(session);
				if (archiveError) {
					throw archiveError;
				}
				if (!archiveNoop) {
					sessions.find(candidate => candidate.sessionId === session.sessionId)?.isArchived.set(true, undefined);
					archived.fire(session);
				}
			}
			override async archiveChat(session: ISession, chat: IChat): Promise<void> {
				chatArchiveTargets.push(chat.resource.path);
				if (archiveError) {
					throw archiveError;
				}
			}
		}();
		const closedChats: string[] = [];
		const sessionsService = new class extends mock<ISessionsService>() {
			override async closeChat(session: ISession, chat: IChat): Promise<void> {
				closedChats.push(chat.resource.path);
			}
		}();
		const requests: string[] = [];
		const commands: { id: string; args: readonly unknown[] }[] = [];
		const commandService = new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				commands.push({ id, args });
				return undefined;
			}
		}();
		let references = 0;
		let polling = 0;
		let refreshes = 0;
		const models = new Map<string, ReturnType<typeof createPullRequestModel>>();
		function createPullRequestModel() {
			const pullRequest = observableValue<IGitHubPullRequest | undefined>('pullRequest', undefined);
			const model = upcastPartial<GitHubPullRequestModel>({
				pullRequest,
				refresh: async () => { refreshes++; },
				startPolling: () => {
					polling++;
					return toDisposable(() => { polling--; });
				},
			});
			return { pullRequest, model };
		}
		const github = new class extends mock<IGitHubService>() {
			override readonly enterpriseHost = enterpriseHost;
			override createPullRequestModelReference(owner: string, repo: string, number: number): IReference<GitHubPullRequestModel> {
				const key = getPullRequestKey(owner, repo, number);
				requests.push(key);
				references++;
				let entry = models.get(key);
				if (!entry) {
					entry = createPullRequestModel();
					models.set(key, entry);
				}
				return {
					object: entry.model,
					dispose: () => { references--; },
				};
			}
		}();
		const onboardingEvents: string[] = [];
		const onboardingPayloads: ISpotlightPayload[] = [];
		const onboardingStarted = new DeferredPromise<void>();
		let onboardingResult = Promise.resolve(OnboardingOutcome.Completed);
		let onboardingPresentation: IOnboardingPresentation | undefined;
		let viewAvailable = true;
		const view = upcastPartial<SessionsView>({
			setExpanded: expanded => { onboardingEvents.push(`expanded:${expanded}`); return true; },
			sessionsControl: upcastPartial<SessionsList>({
				revealArchiveAction: session => {
					onboardingEvents.push(`reveal:${session.sessionId}`);
					return { targetId: 'archive', dispose: () => onboardingEvents.push('released') };
				},
			}),
		});
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IViewsService, {});
		instantiationService.stub(IViewsService, 'openView', async (id: string, focus: boolean) => {
			onboardingEvents.push(`open:${id}:${focus}`);
			return viewAvailable ? view : null;
		});
		const viewsService = instantiationService.get(IViewsService);
		const chatModels = observableValue<readonly IChatModel[]>('chatModels', []);
		const chatRequests = new Map<string, ReturnType<typeof observableValue<IChatRequestModel | undefined>>>();
		function setChatRequest(session: ISession, requestId: string | undefined, resource = session.mainChat.get().resource, timestamp = Date.now()) {
			const key = resource.toString();
			let lastRequest = chatRequests.get(key);
			const request = requestId === undefined ? undefined : upcastPartial<IChatRequestModel>({ id: requestId, timestamp });
			if (!lastRequest) {
				lastRequest = observableValue<IChatRequestModel | undefined>('lastRequest', request);
				chatRequests.set(key, lastRequest);
				chatModels.set([...chatModels.get(), upcastPartial<IChatModel>({ sessionResource: resource, lastRequestObs: lastRequest })], undefined);
			} else {
				lastRequest.set(request, undefined);
			}
		}
		for (const session of sessions) {
			setChatRequest(session, 'turn-1', undefined, 1);
		}
		const chatService = new class extends mock<IChatService>() {
			override readonly chatModels = chatModels;
		}();
		store.add(onboardingPresentationRegistry.register({
			kind: SPOTLIGHT_PRESENTATION_KIND,
			async run(scenario, runContext) {
				const payload = scenario.presentation.payload as ISpotlightPayload;
				onboardingPayloads.push(payload);
				if (onboardingPresentation) {
					return onboardingPresentation.run(scenario, runContext);
				}
				await payload.steps[0].onBeforeShow?.();
				onboardingStarted.complete();
				const outcome = await onboardingResult;
				return {
					outcome,
					shown: true,
					dismissReason: outcome === OnboardingOutcome.Aborted ? OnboardingDismissReason.Aborted
						: outcome === OnboardingOutcome.Skipped ? OnboardingDismissReason.EscapeKey
							: OnboardingDismissReason.Completed,
					lastStepIndex: 0,
					stepCount: payload.steps.length,
				};
			},
		}));
		const onboardingService = store.add(new OnboardingScenarioService(
			storage,
			store.add(new ContextKeyService(configuration)),
			configuration,
			store.add(new TestLifecycleService()),
			new NullWorkbenchAssignmentService(),
			NullTelemetryService,
			new TestDialogService(),
			new TestQuickInputService(),
		));
		let service = store.add(new SessionArchiveNudgeService(storage, management, telemetry, configuration, viewsService, onboardingService, chatService));
		const current = observableValue<ISession | undefined>('current', sessions[0]);
		function createNudge(chat?: IObservable<IChat | undefined>) {
			const target = derived(reader => {
				const session = current.read(reader);
				const shownChat = chat ? chat.read(reader) : session?.mainChat.read(reader);
				return session && shownChat ? { session, chat: shownChat } : undefined;
			});
			const nudge = store.add(new SessionArchiveNudge(target, configuration, entitlement, github, service, commandService, sessionsService));
			store.add(autorun(reader => nudge.options.read(reader)));
			return nudge;
		}
		return {
			current, configuration, entitlement, storage, archived, unarchived, deleted, changed, events, requests, archiveTargets, chatArchiveTargets, closedChats, commands,
			triggers: triggerTelemetry.triggers,
			get service() { return service; },
			get counts() { return { references, polling, refreshes }; },
			createNudge,
			setChatRequest,
			onboarding: {
				service: onboardingService,
				events: onboardingEvents,
				payloads: onboardingPayloads,
				started: onboardingStarted.p,
				setResult(result: Promise<OnboardingOutcome>) { onboardingResult = result; },
				setPresentation(presentation: IOnboardingPresentation) { onboardingPresentation = presentation; },
				setViewAvailable(value: boolean) { viewAvailable = value; },
			},
			reloadService() {
				service.dispose();
				service = store.add(new SessionArchiveNudgeService(storage, management, telemetry, configuration, viewsService, onboardingService, chatService));
			},
			setArchiveError(error: Error | undefined) { archiveError = error; },
			setArchiveNoop() { archiveNoop = true; },
			setCatalog(next: ISession[], event: ISessionsChangeEvent) {
				catalog = next;
				changed.fire(event);
			},
			async setEnabled(value: boolean) {
				await configuration.setUserConfiguration(SESSION_ARCHIVE_NUDGE_SETTING, value);
				configuration.onDidChangeConfigurationEmitter.fire(upcastPartial<IConfigurationChangeEvent>({
					affectedKeys: new Set([SESSION_ARCHIVE_NUDGE_SETTING]),
					affectsConfiguration: key => key === SESSION_ARCHIVE_NUDGE_SETTING,
				}));
			},
			setPullRequest(number: number, state: GitHubPullRequestState | undefined, owner = 'owner', repo = 'repo') {
				const key = getPullRequestKey(owner, repo, number);
				let entry = models.get(key);
				if (!entry) {
					entry = createPullRequestModel();
					models.set(key, entry);
				}
				entry.pullRequest.set(state === undefined ? undefined : upcastPartial<IGitHubPullRequest>({ number, state }), undefined);
			},
		};
	}

	test('honors explicit enablement overrides and disabled AI features', async () => {
		const context = setup(undefined, false);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states = [!!nudge.options.get()];
		const requestsWhileDisabled = [...context.requests];
		await context.setEnabled(true);
		states.push(!!nudge.options.get());
		context.entitlement.sentimentObs.set({ hidden: true }, undefined);
		states.push(!!nudge.options.get());
		context.entitlement.sentimentObs.set({}, undefined);
		states.push(!!nudge.options.get());
		await context.setEnabled(false);
		states.push(!!nudge.options.get());
		nudge.markShown();
		// A disabled suggestion resolves its pull requests only until this window reports the experiment trigger.
		assert.deepStrictEqual({ states, requestsWhileDisabled, live: context.counts.references, polling: context.counts.polling, events: context.events }, {
			states: [false, true, false, true, false], requestsWhileDisabled: [getPullRequestKey('owner', 'repo', 1)], live: 0, polling: 0, events: [],
		});
	});

	for (const enabled of [true, false]) {
		test(`reports the experiment trigger once every PR is merged while ${enabled ? 'enabled' : 'disabled'}`, () => {
			const context = setup(undefined, enabled);
			context.setPullRequest(1, GitHubPullRequestState.Open);
			const nudge = context.createNudge();
			const beforeMerge = [...context.triggers];
			context.setPullRequest(1, GitHubPullRequestState.Merged);

			assert.deepStrictEqual({ beforeMerge, afterMerge: context.triggers, shown: !!nudge.options.get() }, {
				beforeMerge: [],
				afterMerge: [`config.${SESSION_ARCHIVE_NUDGE_SETTING}`],
				shown: enabled,
			});
		});
	}

	test('reports the experiment trigger for a dismissed suggestion, then stops resolving it', () => {
		const context = setup();
		context.storage.store(`sessions.archiveNudge.dismissed.${context.current.get()!.sessionId}`, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();

		assert.deepStrictEqual({ triggers: context.triggers, shown: !!nudge.options.get(), counts: context.counts }, {
			triggers: [`config.${SESSION_ARCHIVE_NUDGE_SETTING}`],
			shown: false,
			counts: { references: 0, polling: 0, refreshes: 1 },
		});
	});

	test('waits for every PR artifact, ignoring references and unrelated links', () => {
		const session = createSession();
		session.artifacts.set([
			artifact(1),
			artifact(2),
			artifact(3, { isArtifact: false }),
			artifact(4, { isGitHub: false, link: URI.parse('https://example.com/pull/4') }),
			artifact(5, { kind: SessionArtifactKind.Issue }),
			artifact(1, { id: 'duplicate', link: URI.parse('https://github.com/OWNER/REPO/pull/1/') }),
		], undefined);
		const context = setup([session]);
		const nudge = context.createNudge();
		const states = [!!nudge.options.get()];
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		states.push(!!nudge.options.get());
		context.setPullRequest(2, GitHubPullRequestState.Open);
		states.push(!!nudge.options.get());
		context.setPullRequest(2, GitHubPullRequestState.Closed);
		states.push(!!nudge.options.get());
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		states.push(!!nudge.options.get());
		assert.deepStrictEqual({ states, count: nudge.options.get()?.pullRequestCount, requests: context.requests, refreshes: context.counts.refreshes }, {
			states: [false, false, false, false, true], count: 2, requests: ['owner/repo/1', 'owner/repo/2'], refreshes: 2,
		});
	});

	test('waits for authoritative merged state of an association without artifacts', () => {
		const session = createSession();
		session.artifacts.set([], undefined);
		setGitHubInfo(session, { owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(1, { state: 'merged', liveState: 'merged' })] });
		const context = setup([session]);
		const nudge = context.createNudge();
		const states = [!!nudge.options.get()];
		for (const state of [GitHubPullRequestState.Open, GitHubPullRequestState.Closed, GitHubPullRequestState.Merged, undefined]) {
			context.setPullRequest(1, state);
			states.push(!!nudge.options.get());
		}
		assert.deepStrictEqual({ states, requests: context.requests }, { states: [false, false, false, true, false], requests: ['owner/repo/1'] });
	});

	test('ignores inherited and unowned multi-PR refs, including an empty list with a primary PR', () => {
		const session = createSession();
		session.artifacts.set([], undefined);
		const inherited = pullRequestRef(1, { createdByThisSession: false });
		const info = { owner: 'owner', repo: 'repo', pullRequest: inherited };
		const [gitHubInfo] = setGitHubInfo(session, { ...info, pullRequests: [inherited, pullRequestRef(2, { createdByThisSession: undefined })] });
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states = [!!nudge.options.get()];
		gitHubInfo.set({ ...info, pullRequests: [] }, undefined);
		states.push(!!nudge.options.get());
		gitHubInfo.set({ ...info, pullRequests: [inherited, pullRequestRef(3)] }, undefined);
		context.setPullRequest(3, GitHubPullRequestState.Merged);
		states.push(!!nudge.options.get());
		assert.deepStrictEqual({ states, requests: context.requests }, { states: [false, false, true], requests: ['owner/repo/3'] });
	});

	test('accepts a legacy primary PR without artifacts or provenance', () => {
		const session = createSession();
		session.artifacts.set([], undefined);
		setGitHubInfo(session, { owner: 'owner', repo: 'repo', pullRequest: pullRequestRef(1, { createdByThisSession: undefined }) });
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		assert.deepStrictEqual({ count: nudge.options.get()?.pullRequestCount, requests: context.requests }, { count: 1, requests: ['owner/repo/1'] });
	});

	test('deduplicates artifacts and associations across folders without restarting unchanged models', () => {
		const session = createSession();
		const duplicate = pullRequestRef(1, { owner: 'OWNER', repo: 'REPO', uri: URI.parse('https://github.com/OWNER/REPO/pull/01/') });
		const [gitHubInfo] = setGitHubInfo(session,
			{ owner: 'owner', repo: 'repo', pullRequests: [duplicate, pullRequestRef(2)] },
			{ owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(1), pullRequestRef(2)] },
		);
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		gitHubInfo.set({ owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(2), duplicate] }, undefined);
		session.artifacts.set([], undefined);
		nudge.markShown();
		assert.deepStrictEqual({
			count: nudge.options.get()?.pullRequestCount, requests: context.requests, counts: context.counts, events: context.events,
		}, {
			count: 2, requests: ['owner/repo/1', 'owner/repo/2'], counts: { references: 2, polling: 2, refreshes: 2 },
			events: [{ name: 'agents/sessionArchiveNudge', data: { agentSessionId: hashSessionIdForTelemetry(session.sessionId), action: 'shown', pullRequestCount: 2, hasWorktree: false, archivesChat: false } }],
		});
	});

	test('waits for mixed artifacts and associations in every repository and reacts to their removal', () => {
		const session = createSession();
		const [gitHubInfo] = setGitHubInfo(session,
			{ owner: 'other', repo: 'project', pullRequests: [pullRequestRef(2, { owner: 'other', repo: 'project', uri: URI.parse('https://github.com/other/project/pull/2') })] },
			{ owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(3)] },
		);
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states = [nudge.options.get()?.pullRequestCount];
		context.setPullRequest(2, GitHubPullRequestState.Merged, 'other', 'project');
		states.push(nudge.options.get()?.pullRequestCount);
		context.setPullRequest(3, GitHubPullRequestState.Merged);
		states.push(nudge.options.get()?.pullRequestCount);
		gitHubInfo.set({ owner: 'other', repo: 'project', pullRequests: [pullRequestRef(4)] }, undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		gitHubInfo.set(undefined, undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		session.workspace.set(undefined, undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		context.current.set(undefined, undefined);
		assert.deepStrictEqual({ states, references: context.counts.references, polling: context.counts.polling }, {
			states: [undefined, undefined, 3, undefined, 2, 1], references: 0, polling: 0,
		});
	});

	test('invalid GitHub artifacts still block merged associations', () => {
		const session = createSession();
		setGitHubInfo(session, { owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(1)] });
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states: boolean[] = [];
		for (const invalid of [
			artifact(2, { link: undefined }),
			artifact(2, { link: URI.parse('https://github.com/owner/repo/pull/invalid'), isGitHub: undefined }),
			artifact(0),
			artifact(Number.MAX_SAFE_INTEGER + 1),
			artifact(2, { link: URI.parse('https://github.example.com/owner/repo/pull/2') }),
		]) {
			session.artifacts.set([invalid], undefined);
			states.push(!!nudge.options.get());
		}
		session.artifacts.set([], undefined);
		states.push(!!nudge.options.get());
		assert.deepStrictEqual(states, [false, false, false, false, false, true]);
	});

	test('invalid or unsupported owned association URLs block merged artifacts', () => {
		const session = createSession();
		const [gitHubInfo] = setGitHubInfo(session, { owner: 'owner', repo: 'repo' });
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states: boolean[] = [];
		for (const uri of [
			'https://github.com/owner/repo/pull/invalid',
			'https://github.com/owner/repo/pull/0',
			'https://github.com/owner/repo/pull/9007199254740992',
			'https://github.example.com/owner/repo/pull/2',
		]) {
			gitHubInfo.set({ owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(2, { uri: URI.parse(uri) })] }, undefined);
			states.push(!!nudge.options.get());
		}
		assert.deepStrictEqual(states, [false, false, false, false]);
	});

	test('does not resolve github.com artifacts or associations against a different GitHub host', () => {
		const session = createSession();
		setGitHubInfo(session, { owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(2)] });
		const context = setup([session], true, 'github.example.com');
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		assert.deepStrictEqual({ visible: !!nudge.options.get(), requests: context.requests }, { visible: false, requests: [] });
	});

	test('requires at least one resolvable GitHub PR artifact, including across repositories', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states: (number | undefined)[] = [];
		for (const artifacts of [
			[],
			[artifact(1, { isArtifact: false })],
			[artifact(1), artifact(2, { link: undefined })],
			[artifact(1), artifact(2, { link: URI.parse('https://github.com/owner/repo/pull/not-a-number') })],
			[artifact(1), artifact(0)],
			[artifact(1), artifact(2, { link: URI.parse('https://github.example.com/owner/repo/pull/2') })],
			[artifact(1, { isGitHub: undefined })],
			[artifact(1), artifact(1, { id: 'other-repo', link: URI.parse('https://github.com/other/project/pull/1') })],
		]) {
			session.artifacts.set(artifacts, undefined);
			states.push(nudge.options.get()?.pullRequestCount);
		}
		context.setPullRequest(1, GitHubPullRequestState.Merged, 'other', 'project');
		states.push(nudge.options.get()?.pullRequestCount);
		assert.deepStrictEqual(states, [undefined, undefined, undefined, undefined, undefined, undefined, 1, undefined, 2]);
	});

	test('scopes pull requests to the chat that recorded them, excluding associations echoed from other chats', () => {
		const session = createSession();
		const nestedChat = createPeerChat('nested');
		session.chats.set([nestedChat], undefined);
		session.artifacts.set([artifact(1, { chat: nestedChat.resource })], undefined);
		// Providers echo every chat's records into the workspace associations and can rediscover them from git.
		setGitHubInfo(session, { owner: 'owner', repo: 'repo', pullRequests: [pullRequestRef(1, { recordedReferenceId: 'pr-1' }), pullRequestRef(1)] });
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const main = context.createNudge();
		const nested = context.createNudge(constObservable(nestedChat));
		const counts = () => ({ main: main.options.get()?.pullRequestCount, nested: nested.options.get()?.pullRequestCount });
		const states = [counts()];
		session.artifacts.set([artifact(1, { chat: nestedChat.resource }), artifact(2), artifact(3, { chat: nestedChat.resource, link: undefined })], undefined);
		states.push(counts());
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		states.push(counts());
		assert.deepStrictEqual({ states, requests: context.requests }, {
			states: [
				{ main: undefined, nested: 1 },
				{ main: undefined, nested: undefined },
				{ main: 1, nested: undefined },
			],
			requests: ['owner/repo/1', 'owner/repo/2'],
		});
	});

	test('archives and closes only the peer chat showing the suggestion, and the whole session only from its main chat', async () => {
		const session = createSession();
		const peer = createPeerChat('peer');
		const unarchivablePeer = createPeerChat('unarchivable', false);
		session.chats.set([peer, unarchivablePeer], undefined);
		session.artifacts.set([artifact(1), artifact(2, { chat: peer.resource }), artifact(3, { chat: unarchivablePeer.resource })], undefined);
		session.workspace.set(upcastPartial<ISessionWorkspace>({
			folders: [{
				root: URI.file('/folder'), workingDirectory: URI.file('/folder'), name: 'folder', description: undefined,
				gitRepository: { uri: URI.file('/repo'), workTreeUri: URI.file('/worktree'), baseBranchName: undefined, gitHubInfo: observableValue('gitHubInfo', undefined) },
			}],
			isVirtualWorkspace: false,
		}), undefined);
		const context = setup([session], true, undefined, true);
		for (const number of [1, 2, 3]) {
			context.setPullRequest(number, GitHubPullRequestState.Merged);
		}
		const main = context.createNudge();
		const peerNudge = context.createNudge(constObservable(peer));
		const unarchivable = context.createNudge(constObservable(unarchivablePeer));
		const describe = (nudge: SessionArchiveNudge) => {
			const options = nudge.options.get();
			return options && { archivesChat: options.archivesChat, hasWorktree: options.hasWorktree };
		};
		const before = { main: describe(main), peer: describe(peerNudge), unarchivable: describe(unarchivable) };
		peerNudge.markShown();
		context.setArchiveError(new Error('Chat archive failed'));
		await assert.rejects(peerNudge.options.get()!.onArchive(), /Chat archive failed/);
		const closedAfterFailure = [...context.closedChats];
		context.setArchiveError(undefined);
		await peerNudge.options.get()!.onArchive();
		peer.isArchived.set(true, undefined);

		assert.deepStrictEqual({
			before,
			after: { main: describe(main), peer: describe(peerNudge) },
			chatArchiveTargets: context.chatArchiveTargets,
			closedAfterFailure,
			closedChats: context.closedChats,
			sessionArchiveTargets: context.archiveTargets,
			sessionArchived: session.isArchived.get(),
			onboarding: context.onboarding.events,
			events: context.events.map(event => event.data),
		}, {
			before: {
				main: { archivesChat: false, hasWorktree: true },
				peer: { archivesChat: true, hasWorktree: false },
				unarchivable: undefined,
			},
			after: { main: { archivesChat: false, hasWorktree: true }, peer: undefined },
			chatArchiveTargets: ['/peer', '/peer'],
			closedAfterFailure: [],
			closedChats: ['/peer'],
			sessionArchiveTargets: [],
			sessionArchived: false,
			onboarding: [],
			events: ['shown', 'archived'].map(action => ({ agentSessionId: hashSessionIdForTelemetry(session.sessionId), action, pullRequestCount: 1, hasWorktree: false, archivesChat: true })),
		});
	});

	test('hides during work, input requests, loading, disconnection, and archiving', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states: boolean[] = [];
		for (const status of [SessionStatus.Completed, SessionStatus.InProgress, SessionStatus.NeedsInput, SessionStatus.Untitled, SessionStatus.Error]) {
			session.status.set(status, undefined);
			states.push(!!nudge.options.get());
		}
		session.loading.set(true, undefined);
		states.push(!!nudge.options.get());
		session.loading.set(false, undefined);
		session.isNewSessionRequestInProgress.set(true, undefined);
		states.push(!!nudge.options.get());
		session.isNewSessionRequestInProgress.set(false, undefined);
		session.remoteConnectionStatus.set({ kind: 'reconnecting' }, undefined);
		states.push(!!nudge.options.get());
		session.remoteConnectionStatus.set({ kind: 'connected' }, undefined);
		session.isArchived.set(true, undefined);
		states.push(!!nudge.options.get());
		session.isArchived.set(false, undefined);
		states.push(!!nudge.options.get());
		assert.deepStrictEqual(states, [true, false, false, false, true, false, false, false, false, true]);
	});

	test('waits for peer chats and releases polling while the view is hidden', () => {
		const session = createSession();
		const peerStatus = observableValue<SessionStatus>('peerStatus', SessionStatus.InProgress);
		session.chats.set([upcastPartial<IChat>({ status: peerStatus })], undefined);
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states = [!!nudge.options.get()];
		peerStatus.set(SessionStatus.NeedsInput, undefined);
		states.push(!!nudge.options.get());
		peerStatus.set(SessionStatus.Completed, undefined);
		states.push(!!nudge.options.get());
		context.current.set(undefined, undefined);
		states.push(!!nudge.options.get());
		assert.deepStrictEqual({ states, references: context.counts.references, polling: context.counts.polling }, {
			states: [false, false, true, false], references: 0, polling: 0,
		});
	});

	test('suppresses an exposed PR set after sending a new turn, not before exposure', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states = [!!nudge.options.get()];
		context.setChatRequest(session, 'turn-2');
		states.push(!!nudge.options.get());
		nudge.markShown();
		nudge.markShown();
		context.setChatRequest(session, 'turn-3');
		states.push(!!nudge.options.get());
		session.status.set(SessionStatus.InProgress, undefined);
		session.status.set(SessionStatus.Completed, undefined);
		states.push(!!nudge.options.get());
		nudge.markShown();
		context.setChatRequest(session, 'turn-4');
		states.push(!!nudge.options.get());

		assert.deepStrictEqual({ states, live: context.counts.references, polling: context.counts.polling, impressions: context.events.length }, {
			states: [true, true, false, false, false], live: 0, polling: 0, impressions: 1,
		});
	});

	test('removing the latest request does not suppress the nudge', () => runWithFakedTimers({ startTime: 100 }, async () => {
		const session = createSession();
		const context = setup([session]);
		context.setChatRequest(session, 'turn-2', undefined, 80);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		const states = [!!nudge.options.get()];
		context.setChatRequest(session, 'turn-1', undefined, 40);
		states.push(!!nudge.options.get());
		context.setChatRequest(session, undefined);
		states.push(!!nudge.options.get());
		nudge.dispose();
		context.reloadService();
		const reloaded = context.createNudge();
		states.push(!!reloaded.options.get());
		context.setChatRequest(session, 'turn-3', undefined, 101);
		states.push(!!reloaded.options.get());

		assert.deepStrictEqual(states, [true, true, true, true, false]);
	}));

	test('remembers the shown turn across hidden views and reloads, and observes new turns without a view', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		context.current.set(undefined, undefined);
		nudge.dispose();
		context.reloadService();
		context.current.set(session, undefined);
		const reloaded = context.createNudge();
		const states = [!!reloaded.options.get()];
		reloaded.markShown();
		context.current.set(undefined, undefined);
		reloaded.dispose();
		context.setChatRequest(session, 'turn-2');
		context.reloadService();
		context.current.set(session, undefined);
		const continued = context.createNudge();
		states.push(!!continued.options.get());
		context.setChatRequest(session, 'turn-1', undefined, 1);
		states.push(!!continued.options.get());

		assert.deepStrictEqual(states, [true, false, false]);
	});

	test('rearms only for a new PR, waits for its merge, and suppresses it again after the next turn', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		context.setChatRequest(session, 'turn-2');
		const states: (number | undefined)[] = [nudge.options.get()?.pullRequestCount];
		session.artifacts.set([artifact(1, { label: 'Renamed', link: URI.parse('https://github.com/OWNER/REPO/pull/1/') }), artifact(2, { isArtifact: false })], undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		context.setPullRequest(2, GitHubPullRequestState.Open);
		session.artifacts.set([artifact(2), artifact(1)], undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		states.push(nudge.options.get()?.pullRequestCount);
		nudge.markShown();
		session.artifacts.set([artifact(1), artifact(2)], undefined);
		nudge.markShown();
		states.push(nudge.options.get()?.pullRequestCount);
		context.setChatRequest(session, 'turn-3');
		states.push(nudge.options.get()?.pullRequestCount);
		session.artifacts.set([artifact(1)], undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		session.artifacts.set([artifact(1), artifact(2)], undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		context.setPullRequest(3, GitHubPullRequestState.Merged);
		session.artifacts.set([artifact(1), artifact(3)], undefined);
		states.push(nudge.options.get()?.pullRequestCount);
		nudge.markShown();
		context.setChatRequest(session, 'turn-4');
		states.push(nudge.options.get()?.pullRequestCount);

		assert.deepStrictEqual(states, [undefined, undefined, undefined, 2, 2, undefined, undefined, undefined, 2, undefined]);
	});

	test('detects a newer restored turn even if the service did not observe it being sent', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		nudge.dispose();
		context.service.dispose();
		context.setChatRequest(session, 'turn-2');
		context.reloadService();
		const reloaded = context.createNudge();

		assert.strictEqual(reloaded.options.get(), undefined);
	});

	test('rejects a stale archive action after the user sends a new turn', async () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const action = nudge.options.get()!.onArchive;
		nudge.markShown();
		context.setChatRequest(session, 'turn-2');

		await assert.rejects(action(), /suggestion is no longer available/);
		assert.deepStrictEqual(context.archiveTargets, []);
	});

	test('remembers same-count PR replacements even when the suggestion stays visible', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		store.add(autorun(reader => {
			if (nudge.options.read(reader)) {
				nudge.markShown();
			}
		}));
		session.artifacts.set([artifact(2)], undefined);
		context.setChatRequest(session, 'turn-2');
		session.artifacts.set([artifact(1)], undefined);

		assert.strictEqual(nudge.options.get(), undefined);
	});

	test('a new turn in a peer chat suppresses the session but loading older history does not', () => {
		const session = createSession();
		const peerResource = URI.from({ scheme: 'test-chat', path: '/peer' });
		session.chats.set([upcastPartial<IChat>({
			resource: peerResource,
			status: observableValue('peerStatus', SessionStatus.Completed),
		})], undefined);
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		context.setChatRequest(session, 'old-peer-turn', peerResource, 1);
		const states = [!!nudge.options.get()];
		context.setChatRequest(session, 'new-peer-turn', peerResource);
		states.push(!!nudge.options.get());

		assert.deepStrictEqual(states, [true, false]);
	});

	test('keeps a continued chat suggestion suppressed after another chat shows its own pull requests, including after reload', () => {
		const session = createSession();
		const nestedChat = createPeerChat('nested');
		session.chats.set([nestedChat], undefined);
		session.artifacts.set([artifact(1), artifact(2, { chat: nestedChat.resource })], undefined);
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		const main = context.createNudge();
		main.markShown();
		context.setChatRequest(session, 'turn-2');
		const nested = context.createNudge(constObservable(nestedChat));
		const visible = (mainNudge: SessionArchiveNudge, nestedNudge: SessionArchiveNudge) => ({ main: !!mainNudge.options.get(), nested: !!nestedNudge.options.get() });
		const states = [visible(main, nested)];
		nested.markShown();
		states.push(visible(main, nested));
		main.dispose();
		nested.dispose();
		context.reloadService();
		const reloadedMain = context.createNudge();
		const reloadedNested = context.createNudge(constObservable(nestedChat));
		states.push(visible(reloadedMain, reloadedNested));
		context.setChatRequest(session, 'nested-turn', nestedChat.resource);
		states.push(visible(reloadedMain, reloadedNested));

		assert.deepStrictEqual(states, [
			{ main: false, nested: true },
			{ main: false, nested: true },
			{ main: false, nested: true },
			{ main: false, nested: false },
		]);
	});

	test('continuation is isolated per session and does not override explicit dismissal', () => {
		const first = createSession('first');
		const second = createSession('second');
		const context = setup([first, second]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		context.setChatRequest(first, 'turn-2');
		const states = [!!nudge.options.get()];
		context.current.set(second, undefined);
		states.push(!!nudge.options.get());
		nudge.markShown();
		nudge.options.get()!.onDismiss();
		context.setChatRequest(second, 'turn-2');
		context.setPullRequest(2, GitHubPullRequestState.Merged);
		second.artifacts.set([artifact(1), artifact(2)], undefined);
		states.push(!!nudge.options.get());

		assert.deepStrictEqual(states, [false, true, false]);
	});

	for (const lifecycle of ['archive', 'unarchive', 'delete', 'observedArchive'] as const) {
		test(`clears the shown turn and PR set on ${lifecycle}`, () => {
			const session = createSession();
			const context = setup([session]);
			context.setPullRequest(1, GitHubPullRequestState.Merged);
			const nudge = context.createNudge();
			nudge.markShown();
			context.setChatRequest(session, 'turn-2');
			if (lifecycle === 'observedArchive') {
				session.isArchived.set(true, undefined);
				session.isArchived.set(false, undefined);
			} else {
				({ archive: context.archived, unarchive: context.unarchived, delete: context.deleted })[lifecycle].fire(session);
			}

			assert.deepStrictEqual({
				visible: !!nudge.options.get(),
				keys: context.storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE),
			}, { visible: true, keys: [] });
		});
	}

	test('describes actual worktrees without treating missing or virtual workspaces as worktrees', () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const states = [nudge.options.get()?.hasWorktree];
		const folder = upcastPartial<ISessionWorkspace>({
			folders: [{ root: URI.file('/folder'), workingDirectory: URI.file('/folder'), name: 'folder', description: undefined }],
			isVirtualWorkspace: false,
		});
		session.workspace.set(folder, undefined);
		states.push(nudge.options.get()?.hasWorktree);
		const worktree = upcastPartial<ISessionWorkspace>({
			...folder,
			folders: [...folder.folders, {
				...folder.folders[0],
				gitRepository: { uri: URI.file('/repo'), workTreeUri: URI.file('/worktree'), baseBranchName: undefined, gitHubInfo: observableValue('gitHubInfo', undefined) },
			}],
		});
		session.workspace.set(worktree, undefined);
		states.push(nudge.options.get()?.hasWorktree);
		session.workspace.set({ ...worktree, isVirtualWorkspace: true }, undefined);
		states.push(nudge.options.get()?.hasWorktree);
		assert.deepStrictEqual(states, [false, false, true, false]);
	});

	test('remembers dismissal per session across reload, without forgetting temporarily missing sessions', () => {
		const first = createSession('first');
		const second = createSession('second');
		const context = setup([first, second]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.options.get()!.onDismiss();
		const states = [!!nudge.options.get()];
		context.setCatalog([second], { added: [], removed: [first], changed: [] });
		context.reloadService();
		const reloaded = context.createNudge();
		states.push(!!reloaded.options.get());
		context.current.set(second, undefined);
		states.push(!!reloaded.options.get());
		context.setCatalog([first, second], { added: [first], removed: [], changed: [] });
		context.current.set(first, undefined);
		states.push(!!reloaded.options.get());
		assert.deepStrictEqual({ states, keys: context.storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE).length }, {
			states: [false, false, true, false], keys: 1,
		});
	});

	test('clears dismissals on observed archive and explicit deletion even without a chat view', () => {
		const first = createSession('first');
		const second = createSession('second');
		const context = setup([first, second]);
		const state = (session: ISession) => ({ session, hasWorktree: false, pullRequestCount: 1 });
		context.service.dismiss(state(first));
		context.service.dismiss(state(second));
		first.isArchived.set(true, undefined);
		first.isArchived.set(false, undefined);
		const afterArchive = [context.service.isDismissed(first, undefined), context.service.isDismissed(second, undefined)];
		context.deleted.fire(second);
		assert.deepStrictEqual({ afterArchive, keys: context.storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE) }, {
			afterArchive: [false, true], keys: [],
		});
	});

	test('clears dismissal when an archived session is discovered after reload', () => {
		const session = createSession();
		const context = setup([session]);
		context.service.dismiss({ session, hasWorktree: false, pullRequestCount: 1 });
		context.setCatalog([], { added: [], removed: [session], changed: [] });
		context.reloadService();
		session.isArchived.set(true, undefined);
		context.setCatalog([session], { added: [session], removed: [], changed: [] });
		session.isArchived.set(false, undefined);
		assert.strictEqual(context.service.isDismissed(session, undefined), false);
	});

	test('tracks storage changes across views without overwriting other session dismissals', () => {
		const first = createSession('first');
		const second = createSession('second');
		const context = setup([first, second]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const one = context.createNudge();
		const two = context.createNudge();
		one.options.get()!.onDismiss();
		const states = [!!one.options.get(), !!two.options.get()];
		context.service.dismiss({ session: second, hasWorktree: false, pullRequestCount: 1 });
		context.storage.remove(`sessions.archiveNudge.dismissed.${first.sessionId}`, StorageScope.PROFILE);
		states.push(!!one.options.get(), !!two.options.get(), context.service.isDismissed(second, undefined));
		assert.deepStrictEqual(states, [false, false, true, true, true]);
	});

	test('correlates impressions, dismissal, and archive with existing session telemetry', async () => {
		const session = createSession('private-session-identifier');
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		nudge.markShown();
		nudge.markShown();
		context.current.set(undefined, undefined);
		context.current.set(session, undefined);
		nudge.markShown();
		nudge.options.get()!.onDismiss();
		context.archived.fire(session);
		nudge.markShown();
		await nudge.options.get()!.onArchive();
		const payload = { agentSessionId: hashSessionIdForTelemetry(session.sessionId), pullRequestCount: 1, hasWorktree: false, archivesChat: false };
		assert.deepStrictEqual({
			events: context.events,
			targets: context.archiveTargets.map(target => target.sessionId),
			visible: !!nudge.options.get(),
		}, {
			events: ['shown', 'dismissed', 'shown', 'archived'].map(action => ({ name: 'agents/sessionArchiveNudge', data: { ...payload, action } })),
			targets: [session.sessionId],
			visible: false,
		});
	});

	test('opens both automatic cleanup settings from the nudge when the settings editor exists', async () => {
		const context = setup();
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const withoutSettingsEditor = context.createNudge().options.get()!.onOpenCleanupSettings;
		store.add(CommandsRegistry.registerCommand('workbench.action.openSettings', () => { }));
		await context.createNudge().options.get()!.onOpenCleanupSettings?.();

		assert.deepStrictEqual({ withoutSettingsEditor, commands: context.commands }, {
			withoutSettingsEditor: undefined,
			commands: [{
				id: 'workbench.action.openSettings',
				args: [AUTOMATIC_MERGED_SESSION_CLEANUP_SETTINGS_QUERY],
			}],
		});
	});

	test('shows the compact nudge only after three successful uses and remembers across reloads', async () => {
		const sessions = Array.from({ length: 5 }, (_, index) => createSession(`session-${index}`));
		const context = setup(sessions);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const compact: (boolean | undefined)[] = [];
		for (const session of sessions) {
			context.current.set(session, undefined);
			const nudge = context.createNudge();
			compact.push(nudge.options.get()?.compact);
			await nudge.options.get()!.onArchive();
			nudge.dispose();
			context.reloadService();
		}

		assert.deepStrictEqual({
			compact,
			archiveCount: context.storage.getNumber('sessions.archiveNudge.archiveCount', StorageScope.PROFILE),
		}, {
			compact: [false, false, false, true, true],
			archiveCount: 3,
		});
	});

	test('does not count impressions, dismissals, or archiving outside the nudge', () => {
		const sessions = Array.from({ length: 4 }, (_, index) => createSession(`session-${index}`));
		const context = setup(sessions);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		for (const session of sessions.slice(0, 3)) {
			context.current.set(session, undefined);
			nudge.markShown();
			nudge.options.get()!.onDismiss();
			session.isArchived.set(true, undefined);
			context.archived.fire(session);
		}
		context.current.set(sessions[3], undefined);

		assert.strictEqual(nudge.options.get()?.compact, false);
	});

	test('compacts the next nudge when archiving switches sessions before completing', async () => {
		const sessions = Array.from({ length: 4 }, (_, index) => createSession(`session-${index}`));
		const context = setup(sessions);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		store.add(context.archived.event(session => {
			const index = sessions.findIndex(candidate => candidate === session);
			context.current.set(sessions[index + 1], undefined);
		}));
		const compact = [nudge.options.get()?.compact];
		for (let index = 0; index < 3; index++) {
			await nudge.options.get()!.onArchive();
			compact.push(nudge.options.get()?.compact);
		}

		assert.deepStrictEqual(compact, [false, false, false, true]);
	});

	for (const failure of ['error', 'noop'] as const) {
		test(`does not count unsuccessful uses toward compact mode (${failure})`, async () => {
			const sessions = Array.from({ length: 4 }, (_, index) => createSession(`session-${index}`));
			const context = setup(sessions);
			context.setPullRequest(1, GitHubPullRequestState.Merged);
			const nudge = context.createNudge();
			for (const session of sessions.slice(0, 2)) {
				context.current.set(session, undefined);
				await nudge.options.get()!.onArchive();
			}
			context.current.set(sessions[2], undefined);
			if (failure === 'error') {
				context.setArchiveError(new Error('Archive failed'));
			} else {
				context.setArchiveNoop();
			}
			await assert.rejects(nudge.options.get()!.onArchive(), failure === 'error' ? /Archive failed/ : /could not be updated/);
			context.current.set(sessions[3], undefined);

			assert.strictEqual(nudge.options.get()?.compact, false);
		});
	}

	test('keeps the nudge available after an archive error and rejects a stale action', async () => {
		const session = createSession();
		const context = setup([session]);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const options = nudge.options.get()!;
		context.setArchiveError(new Error('Archive failed'));
		await assert.rejects(options.onArchive(), /Archive failed/);
		assert.deepStrictEqual({ visible: !!nudge.options.get(), dismissed: context.service.isDismissed(session, undefined), events: context.events }, {
			visible: true, dismissed: false, events: [],
		});
		session.status.set(SessionStatus.InProgress, undefined);
		await assert.rejects(options.onArchive(), {
			message: 'This suggestion is no longer available. Review the session before trying again.',
		});
		assert.strictEqual(context.archiveTargets.length, 1);
	});

	test('does not report success when the provider does not archive the session', async () => {
		const context = setup();
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		context.setArchiveNoop();
		await assert.rejects(nudge.options.get()!.onArchive(), {
			message: 'The session could not be updated. Check its connection and try again.',
		});
		assert.deepStrictEqual({ visible: !!nudge.options.get(), events: context.events }, { visible: true, events: [] });
	});

	for (const outcome of [OnboardingOutcome.Completed, OnboardingOutcome.Skipped]) {
		test(`waits for onboarding ${outcome} before archiving and does not repeat after reload`, async () => {
			const session = createSession();
			const context = setup([session], true, undefined, true);
			context.setPullRequest(1, GitHubPullRequestState.Merged);
			const nudge = context.createNudge();
			const finish = new DeferredPromise<OnboardingOutcome>();
			context.onboarding.setResult(finish.p);
			const archive = nudge.options.get()!.onArchive();
			await context.onboarding.started;
			assert.deepStrictEqual({
				targets: context.archiveTargets,
				events: context.onboarding.events,
			}, {
				targets: [],
				events: [`open:${SessionsViewId}:true`, 'expanded:true', `reveal:${session.sessionId}`],
			});
			finish.complete(outcome);
			await archive;
			context.reloadService();
			await context.service.showArchiveOnboarding(createSession('another'));
			assert.deepStrictEqual({
				targets: context.archiveTargets.map(target => target.sessionId),
				tours: context.onboarding.payloads.length,
				released: context.onboarding.events.at(-1),
			}, { targets: [session.sessionId], tours: 1, released: 'released' });
		});
	}

	for (const wording of ['archive', 'done']) {
		test(`uses ${wording} wording and only Understood for the spotlight`, async () => {
			const context = setup(undefined, true, undefined, true);
			await context.configuration.setUserConfiguration(ChatSessionArchiveActionWordingSettingId, wording);
			await context.service.showArchiveOnboarding(createSession());
			const step = context.onboarding.payloads[0].steps[0];
			assert.deepStrictEqual({
				title: step.title,
				description: step.description,
				button: step.nextButtonLabel,
				advanceOnTargetClick: step.advanceOnTargetClick,
				hideNext: step.hideNext,
				missingTarget: step.missingTarget,
			}, {
				title: wording === 'done' ? 'Mark sessions as done from the list' : 'Archive sessions from the list',
				description: wording === 'done'
					? 'You can mark any session as done directly from the sessions list. Hover over a session or focus it to show Mark as Done.'
					: 'You can archive any session directly from the sessions list. Hover over a session or focus it to show Archive.',
				button: 'Understood',
				advanceOnTargetClick: 'advanceOnly',
				hideNext: false,
				missingTarget: { kind: 'wait', timeoutMs: 2000, onTimeout: 'abort' },
			});
		});
	}

	function setupSpotlight(context: ReturnType<typeof setup>, onDidShow: () => void) {
		const container = $('div');
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const layoutService = new class extends TestLayoutService {
			override getContainer(): HTMLElement { return container; }
		}();
		const presentation = store.add(new SpotlightPresentation(
			layoutService,
			new TestHostService(),
			store.add(new ContextKeyService(context.configuration)),
			context.configuration,
			NullTelemetryService,
			new TestDialogService(),
			new TestQuickInputService(),
		));
		context.onboarding.setPresentation({
			kind: presentation.kind,
			run: (scenario, runContext) => presentation.run(scenario, {
				...runContext,
				onDidShow: () => {
					runContext.onDidShow?.();
					onDidShow();
				},
			}),
		});
		return {
			createTarget(session: ISession, delayMs: number): HTMLElement {
				const target = $('button');
				target.textContent = 'Archive';
				store.add(markOnboardingTarget(target, getSessionArchiveOnboardingTargetId(session)));
				store.add(disposableTimeout(() => container.appendChild(target), delayMs));
				return target;
			},
		};
	}

	test('waits for a late archive target before showing the spotlight and archiving exactly once', () => runWithFakedTimers({ startTime: 1 }, async () => {
		const session = createSession();
		const context = setup([session], true, undefined, true);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		let archiveCountWhenShown: number | undefined;
		let nativeActions = 0;
		const spotlight = setupSpotlight(context, () => {
			archiveCountWhenShown = context.archiveTargets.length;
			target.click();
		});
		const target = spotlight.createTarget(session, 100);
		store.add(addDisposableListener(target, EventType.CLICK, () => nativeActions++));

		await nudge.options.get()!.onArchive();
		await context.service.showArchiveOnboarding(createSession('after-completion'));

		assert.deepStrictEqual({
			archiveCountWhenShown,
			nativeActions,
			targets: context.archiveTargets,
			archived: session.isArchived.get(),
			tours: context.onboarding.payloads.length,
			released: context.onboarding.events.at(-1),
		}, {
			archiveCountWhenShown: 0,
			nativeActions: 0,
			targets: [session],
			archived: true,
			tours: 1,
			released: 'released',
		});
	}));

	for (const developerMode of [false, true]) {
		test(`archives after the archive target times out and retries the unseen spotlight (developer mode: ${developerMode})`, () => runWithFakedTimers({ startTime: 1 }, async () => {
			const session = createSession();
			const context = setup([session], true, undefined, true);
			await context.configuration.setUserConfiguration(ONBOARDING_DEVELOPER_MODE_CONFIG, { [SESSION_ARCHIVE_TOUR_ID]: developerMode });
			context.setPullRequest(1, GitHubPullRequestState.Merged);
			const nudge = context.createNudge();
			let shown = 0;
			const spotlight = setupSpotlight(context, () => {
				shown++;
				target.click();
			});

			const startTime = Date.now();
			await nudge.options.get()!.onArchive();
			const afterTimeout = {
				elapsed: Date.now() - startTime,
				shown,
				hasBeenShown: context.onboarding.service.hasBeenShown(SESSION_ARCHIVE_TOUR_ID),
				archived: session.isArchived.get(),
			};
			const nextSession = createSession('retry');
			const target = spotlight.createTarget(nextSession, 100);
			await context.service.showArchiveOnboarding(nextSession);
			await context.service.showArchiveOnboarding(createSession('after-completion'));

			assert.deepStrictEqual({
				afterTimeout,
				shown,
				tours: context.onboarding.payloads.length,
				targets: context.archiveTargets,
				released: context.onboarding.events.at(-1),
			}, {
				afterTimeout: { elapsed: 2000, shown: 0, hasBeenShown: false, archived: true },
				shown: 1,
				tours: 2,
				targets: [session],
				released: 'released',
			});
		}));
	}

	test('clicking the spotlighted action completes onboarding before archiving exactly once', async () => {
		const session = createSession();
		const context = setup([session], true, undefined, true);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		const finish = new DeferredPromise<OnboardingOutcome>();
		context.onboarding.setResult(finish.p);
		const archiving = nudge.options.get()!.onArchive();
		await context.onboarding.started;

		const container = $('div');
		mainWindow.document.body.appendChild(container);
		store.add(toDisposable(() => container.remove()));
		const target = $('button');
		container.appendChild(target);
		let nativeActions = 0;
		store.add(addDisposableListener(target, EventType.CLICK, () => nativeActions++));
		const step = context.onboarding.payloads[0].steps[0];
		const overlay = store.add(new SpotlightOverlay(container));
		store.add(overlay.onDidClickNext(() => {
			overlay.hide();
			void finish.complete(OnboardingOutcome.Completed);
		}));
		overlay.show(target, {
			title: step.title,
			description: step.description,
			nextButtonLabel: step.nextButtonLabel,
			stepIndex: 0,
			stepCount: 1,
			canGoBack: false,
			isLastStep: true,
		}, { advanceOnTargetClick: step.advanceOnTargetClick, hideNext: step.hideNext });
		target.click();
		const archivesBeforeTourFinished = context.archiveTargets.length;
		await archiving;
		assert.deepStrictEqual({
			archivesBeforeTourFinished,
			nativeActions,
			targets: context.archiveTargets,
			released: context.onboarding.events.at(-1),
		}, { archivesBeforeTourFinished: 0, nativeActions: 0, targets: [session], released: 'released' });
	});

	for (const outcome of [OnboardingOutcome.Aborted, OnboardingOutcome.Dismissed]) {
		for (const developerMode of [false, true]) {
			test(`archives when onboarding is ${outcome} and allows a retry in the same window (developer mode: ${developerMode})`, async () => {
				const session = createSession();
				const context = setup([session], true, undefined, true);
				await context.configuration.setUserConfiguration(ONBOARDING_DEVELOPER_MODE_CONFIG, { [SESSION_ARCHIVE_TOUR_ID]: developerMode });
				context.setPullRequest(1, GitHubPullRequestState.Merged);
				const nudge = context.createNudge();
				context.onboarding.setResult(Promise.resolve(outcome));
				await nudge.options.get()!.onArchive();
				assert.deepStrictEqual({
					targets: context.archiveTargets,
					archived: session.isArchived.get(),
					visible: !!nudge.options.get(),
					released: context.onboarding.events.at(-1),
				}, { targets: [session], archived: true, visible: false, released: 'released' });

				context.onboarding.setResult(Promise.resolve(OnboardingOutcome.Completed));
				await context.service.showArchiveOnboarding(createSession('another'));
				await context.service.showArchiveOnboarding(createSession('after-completion'));
				assert.strictEqual(context.onboarding.payloads.length, 2);
			});
		}
	}

	test('still reports archive failures after onboarding aborts', async () => {
		const context = setup(undefined, true, undefined, true);
		context.setPullRequest(1, GitHubPullRequestState.Merged);
		const nudge = context.createNudge();
		context.onboarding.setResult(Promise.resolve(OnboardingOutcome.Aborted));
		context.setArchiveError(new Error('Archive failed'));
		await assert.rejects(nudge.options.get()!.onArchive(), /Archive failed/);
		assert.deepStrictEqual({
			targets: context.archiveTargets.length,
			visible: !!nudge.options.get(),
			events: context.events,
			released: context.onboarding.events.at(-1),
		}, { targets: 1, visible: true, events: [], released: 'released' });
	});

	for (const outcome of [OnboardingOutcome.Completed, OnboardingOutcome.Aborted, OnboardingOutcome.Dismissed]) {
		test(`revalidates the session after onboarding is ${outcome} instead of archiving a stale suggestion`, async () => {
			const session = createSession();
			const context = setup([session], true, undefined, true);
			context.setPullRequest(1, GitHubPullRequestState.Merged);
			const nudge = context.createNudge();
			const finish = new DeferredPromise<OnboardingOutcome>();
			context.onboarding.setResult(finish.p);
			const archive = nudge.options.get()!.onArchive();
			await context.onboarding.started;
			session.status.set(SessionStatus.InProgress, undefined);
			finish.complete(outcome);
			await assert.rejects(archive, /no longer available/);
			assert.deepStrictEqual(context.archiveTargets, []);
		});
	}

	test('coalesces concurrent onboarding requests', async () => {
		const context = setup(undefined, true, undefined, true);
		const finish = new DeferredPromise<OnboardingOutcome>();
		context.onboarding.setResult(finish.p);
		const first = context.service.showArchiveOnboarding(createSession('first'));
		const second = context.service.showArchiveOnboarding(createSession('second'));
		await context.onboarding.started;
		finish.complete(OnboardingOutcome.Completed);
		await Promise.all([first, second]);
		assert.strictEqual(context.onboarding.payloads.length, 1);
	});

	test('honors disabled onboarding without opening the list', async () => {
		const context = setup();
		await context.service.showArchiveOnboarding(createSession());
		assert.deepStrictEqual(context.onboarding.events, []);
	});
});
