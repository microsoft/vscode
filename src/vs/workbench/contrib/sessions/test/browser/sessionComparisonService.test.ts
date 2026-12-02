/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, observableValue, transaction } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { hasKey } from '../../../../../base/common/types.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IChatModelReference, IChatService, IChatUsage } from '../../../chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel, IChatResponseModel } from '../../../chat/common/model/chatModel.js';
import { ILanguageModelChatMetadata } from '../../../chat/common/languageModels.js';
import { getChatNotificationResource } from '../../../chat/common/chatNotification.js';
import { hashSessionIdForTelemetry } from '../../common/sessionsTelemetry.js';
import { ChatInteractivity, ChatOriginKind, IChat, ISession, ISessionType, SessionStatus } from '../../../../services/sessions/common/session.js';
import { getSessionComparisonHarnessDisplayLabel, getSessionComparisonWorkspaceError, ISessionComparison, ISessionComparisonHarness, ISessionComparisonSynthesisPlan, ISessionComparisonVerdict, SessionComparisonParticipantRole, SessionComparisonValidationSource, SessionComparisonValidationState } from '../../common/sessionComparison.js';
import { IChatDeletedEvent, ICreateNewSessionOptions, ISendRequestOptions, ISessionsManagementService, NewSessionRequestOptions } from '../../common/sessionsManagement.js';
import { IChatMovedEvent, ISessionChangeEvent } from '../../common/sessionsProvider.js';
import { IDeletedSessionGroups, ISessionGroup, ISessionGroupsChangeEvent, ISessionGroupsService } from '../../browser/sessionGroupsService.js';
import { SessionComparisonService } from '../../browser/sessionComparisonService.js';
import { createSessionComparisonHarness } from '../../browser/sessionComparisonConfiguration.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';

/** The environment of the Agents window, which adopts the comparisons of older builds. */
const agentsWindowEnvironment = upcastPartial<IWorkbenchEnvironmentService>({ isSessionsWindow: true });

suite('SessionComparisonService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('can omit a common harness while retaining model and configuration labels', () => {
		const harness: ISessionComparisonHarness = { providerId: 'test', sessionTypeId: 'copilot', label: 'Copilot' };
		assert.deepStrictEqual([
			getSessionComparisonHarnessDisplayLabel(harness, false),
			getSessionComparisonHarnessDisplayLabel({ ...harness, modelLabel: 'Opus' }, false),
			getSessionComparisonHarnessDisplayLabel({ ...harness, modelConfigurationLabel: 'Balance' }, false),
			getSessionComparisonHarnessDisplayLabel({ ...harness, modelLabel: 'Opus', modelConfigurationLabel: 'High' }, false),
			getSessionComparisonHarnessDisplayLabel({ ...harness, modelLabel: 'Opus', modelConfigurationLabel: 'High' }),
		], ['Copilot', 'Opus', 'Balance', 'Opus · High', 'Copilot · Opus · High']);
	});

	test('saves Fusion effort labels from the model schema, including the default', () => {
		const effort = { type: 'string' as const, group: 'navigation', enum: ['standard', 'high'], enumItemLabels: ['Standard', 'High'], default: 'standard' };
		const create = (configuration: Record<string, string>) => createSessionComparisonHarness(
			'local-agent-host',
			upcastPartial<ISessionType>({ id: 'copilotcli', label: 'Copilot' }),
			{ identifier: 'fusion', metadata: upcastPartial<ILanguageModelChatMetadata>({ name: 'Copilot Fusion', autoModelFusion: true, configurationSchema: { properties: { tier: effort } } }) },
			configuration,
			{ id: 'default', label: 'Manual', description: 'Ask before running tools' },
		);
		const high = create({ tier: 'high' });
		const standard = create({});
		effort.enumItemLabels[1] = 'Changed after launch';
		assert.deepStrictEqual([
			getSessionComparisonHarnessDisplayLabel(high),
			getSessionComparisonHarnessDisplayLabel(standard),
		], ['Copilot · Copilot Fusion · High', 'Copilot · Copilot Fusion · Standard']);
	});

	test('workspace validation requires available Git branch information', () => {
		assert.deepStrictEqual({
			unresolved: getSessionComparisonWorkspaceError(undefined),
			empty: getSessionComparisonWorkspaceError(''),
			branch: getSessionComparisonWorkspaceError('main'),
		}, {
			unresolved: 'Comparisons require a Git repository with branch information.',
			empty: 'Comparisons require a Git repository with branch information.',
			branch: undefined,
		});
	});

	function createServices(storageService = disposables.add(new InMemoryStorageService()), telemetryService = new RecordingTelemetryService()) {
		const sessionsManagementService = disposables.add(new TestSessionsManagementService());
		const chatService = new TestChatService();
		const groupChanges = disposables.add(new Emitter<ISessionGroupsChangeEvent>());
		const groupsService = new class extends mock<ISessionGroupsService>() {
			readonly groupedSessionIds: string[] = [];
			readonly deletedGroupIds: string[] = [];
			private readonly membership = new Map<string, string>();
			private readonly explicitlyUngrouped = new Set<string>();
			override readonly onDidChange = groupChanges.event;
			override createGroup(name: string): ISessionGroup {
				return { id: this.deletedGroupIds.includes('group') ? 'fallback-group' : 'group', name, createdAt: 1 };
			}
			override getGroupOfSession(sessionId: string): string | undefined { return this.membership.get(sessionId); }
			override isExplicitlyUngrouped(sessionId: string): boolean { return this.explicitlyUngrouped.has(sessionId); }
			override removeFromGroup(sessionId: string): void {
				this.membership.delete(sessionId);
				this.explicitlyUngrouped.add(sessionId);
			}
			override getGroup(groupId: string): ISessionGroup | undefined {
				return this.deletedGroupIds.includes(groupId) ? undefined : { id: groupId, name: 'Comparison', createdAt: 1 };
			}
			override deleteGroup(groupId: string, options?: { readonly automatic?: boolean }): IDeletedSessionGroups | undefined {
				this.deletedGroupIds.push(groupId);
				for (const [sessionId, group] of this.membership) {
					if (group === groupId) {
						this.membership.delete(sessionId);
						if (!options?.automatic) {
							this.explicitlyUngrouped.add(sessionId);
						}
					}
				}
				groupChanges.fire({ groupsChanged: true, membershipChanged: new Set() });
				return undefined;
			}
			override addToGroup(sessionIdOrIds: string | Iterable<string>, groupId: string): void {
				for (const sessionId of typeof sessionIdOrIds === 'string' ? [sessionIdOrIds] : sessionIdOrIds) {
					if (this.membership.get(sessionId) !== groupId) {
						this.membership.set(sessionId, groupId);
						this.explicitlyUngrouped.delete(sessionId);
						this.groupedSessionIds.push(sessionId);
					}
				}
			}
		}();
		let service = disposables.add(new SessionComparisonService(
			sessionsManagementService,
			groupsService,
			storageService,
			new NullLogService(),
			chatService,
			telemetryService,
			agentsWindowEnvironment,
		));
		async function restoreNestedComparison(comparison: ISessionComparison): Promise<SessionComparisonService> {
			const sessions = comparison.participants.flatMap(participant => {
				const session = participant.sessionResource ? sessionsManagementService.getSession(participant.sessionResource) : undefined;
				return session ? [session] : [];
			});
			const parent = sessions[0];
			service.dispose();
			const stored: { id: string; sessionResource?: string }[] = JSON.parse(storageService.get('sessions.comparisons', StorageScope.APPLICATION)!);
			stored.find(record => record.id === comparison.id)!.sessionResource = parent.resource.toString();
			storageService.store('sessions.comparisons', JSON.stringify(stored), StorageScope.APPLICATION, StorageTarget.MACHINE);
			service = disposables.add(new SessionComparisonService(sessionsManagementService, groupsService, storageService, new NullLogService(), chatService, telemetryService, agentsWindowEnvironment));
			for (const session of sessions.slice(1)) {
				const anchor = parent.chats.get().findLast(chat => chat.origin?.kind !== ChatOriginKind.Tool && chat.interactivity.get() !== ChatInteractivity.Hidden);
				await sessionsManagementService.moveSessionUnder(session, parent, anchor);
			}
			await sessionsManagementService.renameSession(parent, comparison.title);
			groupsService.deleteGroup(comparison.groupId, { automatic: true });
			return service;
		}
		return { service, sessionsManagementService, groupsService, storageService, chatService, telemetryService, restoreNestedComparison };
	}

	test('rejects comparison setup without deleting a successfully launched attempt', async () => {
		const { service, sessionsManagementService, groupsService, storageService } = createServices();
		const deferredAttempt = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.enqueuePromise(deferredAttempt.p);
		sessionsManagementService.enqueueError(new Error('provider unavailable'));

		const comparisonPromise = service.startComparison(startOptions());
		await timeout(0);
		assert.strictEqual(sessionsManagementService.createCalls.length, 2);
		deferredAttempt.complete(stubSession('attempt-one'));

		await assert.rejects(comparisonPromise, /Only 1 of 2 comparison attempts started.*Two: provider unavailable/);
		assert.deepStrictEqual({
			comparisons: service.comparisons.get(),
			deletedGroupIds: groupsService.deletedGroupIds,
			cancelledSessionIds: sessionsManagementService.cancelledSessionIds,
			deletedSessionIds: sessionsManagementService.deletedSessionIds,
			storedComparisons: JSON.parse(storageService.get('sessions.comparisons', StorageScope.APPLICATION) ?? '[]'),
		}, {
			comparisons: [],
			deletedGroupIds: ['group'],
			cancelledSessionIds: [],
			deletedSessionIds: [],
			storedComparisons: [],
		});
	});

	test('ten completed attempts without a Judge never start evaluation', async () => {
		const { service, sessionsManagementService } = createServices();
		const attempts = Array.from({ length: 10 }, (_, index) => ({
			id: `attempt-${index}`, harness: startOptions().attempts[0].harness,
		}));
		for (const attempt of attempts) {
			sessionsManagementService.enqueue(stubSession(attempt.id, observableValue('status', SessionStatus.Completed)));
		}
		const comparison = await service.startComparison({ ...startOptions(), attempts, judgeHarness: undefined, synthesisHarness: undefined });
		sessionsManagementService.fireChange();
		await timeout(0);
		assert.deepStrictEqual({
			requests: sessionsManagementService.createCalls.length,
			roles: service.getComparison(comparison.id)?.participants.map(participant => participant.role),
			canRetry: service.canRetryJudge(comparison.id),
		}, { requests: 10, roles: Array(10).fill(SessionComparisonParticipantRole.Attempt), canRetry: false });
		await assert.rejects(service.synthesize(comparison.id), /selected or recommended attempt/);
		await assert.rejects(service.startComparison({ ...startOptions(), attempts: [...attempts, { ...attempts[0], id: 'extra' }] }), /between two and ten/);
		await assert.rejects(service.startComparison({ ...startOptions(), judgeHarness: undefined }), /requires a Judge/);
	});

	test('restores nested multi-harness attempts and evaluators while tracking their own status and identities across reload', async () => {
		let { service, sessionsManagementService, groupsService, storageService, chatService, restoreNestedComparison } = createServices();
		const firstStatus = observableValue('first', SessionStatus.Completed);
		const secondStatus = observableValue('second', SessionStatus.InProgress);
		const archived = observableValue('archived', false);
		const first = stubSession('first', firstStatus, undefined, archived);
		const subagent = { ...stubSession('subagent').mainChat.get(), origin: { kind: ChatOriginKind.Tool } };
		const hidden = { ...stubSession('hidden').mainChat.get(), interactivity: constObservable(ChatInteractivity.Hidden) };
		const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get(), subagent, hidden]);
		const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true, supportsChatHarnesses: ['claude'] }) };
		const second = { ...stubSession('second', secondStatus), harness: 'claude' };
		sessionsManagementService.nestChat = chat => chats.set([...chats.get(), chat, subagent, hidden], undefined);
		sessionsManagementService.enqueue(parent);
		sessionsManagementService.enqueue(second);
		sessionsManagementService.enqueue(stubSession('judge'));
		chatService.setUsage(second.mainChat.get().resource, []);
		const comparison = await service.startComparison(startOptions());
		service = await restoreNestedComparison(comparison);
		await sessionsManagementService.renameSession(parent, 'My comparison');
		const beforeCompletion = sessionsManagementService.createCalls.length;
		const secondChat = chats.get().find(chat => chat.resource.fragment === 'second')!;
		chatService.setUsage(second.mainChat.get().resource, [{ kind: 'usage', promptTokens: 10, completionTokens: 20 }], 75);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		chatService.setUsage(second.mainChat.get().resource, [{ kind: 'usage', promptTokens: 15, completionTokens: 25 }], 75);
		chatService.requestInProgress.set(false, undefined);
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-two', ['attempt-one', 'attempt-two']));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		await service.synthesize(comparison.id);
		const current = service.getComparison(comparison.id)!;
		const restored = createServices(storageService).service.getComparison(comparison.id)!;
		archived.set(true, undefined);
		sessionsManagementService.fireArchive(parent);
		const wasArchived = service.getComparison(comparison.id)?.archivedAt !== undefined;
		archived.set(false, undefined);
		sessionsManagementService.fireChange();

		assert.deepStrictEqual({
			beforeCompletion,
			parent: current.sessionResource?.toString(),
			chats: current.participants.map(participant => [participant.sessionResource?.toString(), participant.chatResource?.toString()]),
			secondMetrics: current.participants[1].completion,
			restored: [restored.sessionResource?.toString(), ...restored.participants.map(participant => participant.chatResource?.toString())],
			groupRemoved: groupsService.deletedGroupIds.includes('group'),
			archive: [wasArchived, service.getComparison(comparison.id)?.archivedAt],
			worktrees: sessionsManagementService.createCalls.map(call => call.createOptions?.isolationMode),
			renames: sessionsManagementService.renameCalls.map(call => call.title),
			anchors: sessionsManagementService.moveAnchors.map(anchor => anchor?.resource.toString()),
			releasedModels: chatService.releasedModels,
		}, {
			beforeCompletion: 2,
			parent: 'test:/first',
			chats: [
				['test:/first', 'test-chat:/first'],
				['test:/first', 'test-chat:/first#second'],
				['test:/first', 'test-chat:/first#judge'],
				['test:/first', 'test-chat:/first#synthesis'],
			],
			secondMetrics: { elapsedMs: 75, tokenCount: 40, tokenCountIsComplete: false },
			restored: ['test:/first', 'test-chat:/first', 'test-chat:/first#second', 'test-chat:/first#judge', 'test-chat:/first#synthesis'],
			groupRemoved: true,
			archive: [true, undefined],
			worktrees: ['worktree', 'worktree', 'worktree', 'worktree'],
			renames: [comparison.title, 'My comparison'],
			anchors: ['test-chat:/first', 'test-chat:/first#second', 'test-chat:/first#judge'],
			releasedModels: ['test-chat:/second'],
		});
		await sessionsManagementService.deleteChat(parent, secondChat.resource);
		const afterChatDeletion = service.getComparison(comparison.id)!;
		await sessionsManagementService.deleteSession(parent);
		assert.deepStrictEqual({
			unavailable: afterChatDeletion.participants.filter(participant => participant.launchError).map(participant => participant.id),
			archivedAfterChatDeletion: afterChatDeletion.archivedAt !== undefined,
			archivedAfterParentDeletion: service.getComparison(comparison.id)?.archivedAt !== undefined,
		}, { unavailable: ['attempt-two'], archivedAfterChatDeletion: false, archivedAfterParentDeletion: true });
	});

	test('keeps attempts, Judge, and synthesis as peer sessions even when the provider supports nesting', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const status = observableValue('status', SessionStatus.InProgress);
		sessionsManagementService.enqueue({ ...stubSession('first', status), capabilities: constObservable({ supportsMultipleChats: true }) });
		sessionsManagementService.enqueue(stubSession('second', status));
		sessionsManagementService.enqueue(stubSession('judge'));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		sessionsManagementService.nestChat = () => { throw new Error('Comparison participants must remain peers'); };
		const comparison = await service.startComparison(startOptions());
		status.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-one', ['attempt-one', 'attempt-two']));
		await service.synthesize(comparison.id);
		const current = service.getComparison(comparison.id)!;
		assert.deepStrictEqual({
			parent: current.sessionResource,
			participants: current.participants.map(participant => ({
				session: participant.sessionResource?.toString(),
				chat: participant.chatResource?.toString(),
				group: groupsService.getGroupOfSession(sessionsManagementService.getSession(participant.sessionResource!)!.sessionId),
			})),
			deleted: groupsService.deletedGroupIds,
			moves: sessionsManagementService.moveAnchors,
			renames: sessionsManagementService.renameCalls,
		}, {
			parent: undefined,
			participants: ['first', 'second', 'judge', 'synthesis'].map(id => ({
				session: `test:/${id}`, chat: `test-chat:/${id}`, group: comparison.groupId,
			})),
			deleted: [],
			moves: [],
			renames: [],
		});
	});

	test('shared owners retain both comparisons through chat moves and deletions', async () => {
		let { service, sessionsManagementService, restoreNestedComparison } = createServices();
		const parents = ['first', 'second'].map(id => {
			const session = stubSession(id);
			return { ...session, chats: observableValue<readonly IChat[]>(id, [session.mainChat.get()]), capabilities: constObservable({ supportsMultipleChats: true }) };
		});

		sessionsManagementService.nestChat = (chat, destination) => {
			const parent = parents.find(parent => parent === destination)!;
			parent.chats.set([...parent.chats.get(), chat], undefined);
		};
		const comparisons = [];
		for (const parent of parents) {
			sessionsManagementService.enqueue(parent);
			sessionsManagementService.enqueue(stubSession(`${parent.sessionId}-attempt`));
			const comparison = await service.startComparison({ ...startOptions(), judgeHarness: undefined, synthesisHarness: undefined });
			service = await restoreNestedComparison(comparison);
			comparisons.push(comparison);
		}
		const [source, destination] = parents;
		const moved = source.chats.get()[1];
		const movedResource = destination.resource.with({ fragment: 'moved' });
		source.chats.set([source.mainChat.get()], undefined);
		destination.chats.set([...destination.chats.get(), { ...moved, resource: movedResource }], undefined);
		sessionsManagementService.fireMove({ from: { session: source, chat: moved.resource }, to: { session: destination, chat: movedResource } });
		const destinationComparison = service.getComparisonForSession(destination.resource)?.id;
		await sessionsManagementService.deleteChat(destination, movedResource);
		const afterChatDelete = comparisons.map(comparison => service.getComparison(comparison.id)!.participants.filter(participant => participant.launchError).map(participant => participant.id));
		await sessionsManagementService.deleteSession(destination);
		assert.deepStrictEqual({
			destinationComparison,
			afterChatDelete,
			afterSessionDelete: comparisons.map(comparison => ({
				archived: service.getComparison(comparison.id)!.archivedAt !== undefined,
				unavailable: service.getComparison(comparison.id)!.participants.filter(participant => participant.launchError).map(participant => participant.id),
			})),
		}, {
			destinationComparison: comparisons[1].id,
			afterChatDelete: [['attempt-two'], []],
			afterSessionDelete: [{ archived: false, unavailable: ['attempt-two'] }, { archived: true, unavailable: ['attempt-one', 'attempt-two'] }],
		});
	});

	for (const evaluator of ['judge', 'synthesis'] as const) {
		for (const destinationKind of ['promoted', 'existing'] as const) {
			test(`${evaluator} creation preserves an attempt moved elsewhere (${destinationKind} session)`, async () => {
				let { service, sessionsManagementService, groupsService, restoreNestedComparison } = createServices();
				const status = observableValue('status', SessionStatus.InProgress);
				const first = stubSession('first', status);
				const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get()]);
				const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true }) };
				const moves: string[] = [];
				sessionsManagementService.nestChat = chat => {
					moves.push(chat.resource.fragment);
					chats.set([...chats.get(), chat], undefined);
				};
				sessionsManagementService.enqueue(parent);
				sessionsManagementService.enqueue(stubSession('second', status));
				sessionsManagementService.enqueue(stubSession('judge'));
				const comparison = await service.startComparison(startOptions());
				service = await restoreNestedComparison(comparison);
				if (evaluator === 'synthesis') {
					status.set(SessionStatus.Completed, undefined);
					sessionsManagementService.fireChange();
					await timeout(0);
					service.submitVerdict(comparison.id, verdict('attempt-one', ['attempt-one', 'attempt-two']));
				}

				const attempt = chats.get().find(chat => chat.resource.fragment === 'second')!;
				const destination = stubSession('destination');
				const movedChat = {
					...attempt,
					resource: destination.mainChat.get().resource.with({ fragment: destinationKind === 'existing' ? 'moved-attempt' : '' }),
				};
				const outside = {
					...destination,
					mainChat: constObservable(destinationKind === 'promoted' ? movedChat : destination.mainChat.get()),
					chats: constObservable(destinationKind === 'promoted' ? [movedChat] : [destination.mainChat.get(), movedChat]),
				};
				sessionsManagementService.addSession(outside);
				chats.set(chats.get().filter(chat => chat !== attempt), undefined);
				sessionsManagementService.fireMove({
					from: { session: parent, chat: attempt.resource },
					to: { session: outside, chat: movedChat.resource },
				});
				if (evaluator === 'judge') {
					status.set(SessionStatus.Completed, undefined);
					sessionsManagementService.fireChange();
					await timeout(0);
				} else {
					sessionsManagementService.enqueue(stubSession('synthesis'));
					await service.synthesize(comparison.id);
				}

				const current = service.getComparison(comparison.id)!;
				assert.deepStrictEqual({
					parent: current.sessionResource?.toString(),
					attemptOwner: current.participants.find(participant => participant.id === 'attempt-two')?.sessionResource?.toString(),
					outsideAvailable: !!sessionsManagementService.getSession(outside.resource),
					outsideGroup: groupsService.getGroupOfSession(outside.sessionId),
					parentChats: chats.get().map(chat => chat.resource.fragment),
					moves,
				}, {
					parent: parent.resource.toString(),
					attemptOwner: outside.resource.toString(),
					outsideAvailable: true,
					outsideGroup: undefined,
					parentChats: evaluator === 'judge' ? ['', 'judge'] : ['', 'judge', 'synthesis'],
					moves: evaluator === 'judge' ? ['second', 'judge'] : ['second', 'judge', 'synthesis'],
				});
			});
		}
	}

	for (const role of [SessionComparisonParticipantRole.Judge, SessionComparisonParticipantRole.Synthesis]) {
		test(`moved ${role} resolves only its exact live chat and retains that identity through another move`, async () => {
			let { service, sessionsManagementService, chatService, restoreNestedComparison } = createServices();
			const status = observableValue('status', SessionStatus.InProgress);
			const first = stubSession('first', status);
			const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get()]);
			const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true }) };
			sessionsManagementService.nestChat = chat => chats.set([...chats.get(), chat], undefined);
			sessionsManagementService.enqueue(parent);
			sessionsManagementService.enqueue(stubSession('second', status));
			sessionsManagementService.enqueue(stubSession('judge'));
			const originalResource = URI.parse(`test-chat:/${role}`);
			chatService.setUsage(originalResource, []);
			const comparison = await service.startComparison(startOptions());
			service = await restoreNestedComparison(comparison);
			status.set(SessionStatus.Completed, undefined);
			await timeout(0);
			if (role === SessionComparisonParticipantRole.Synthesis) {
				service.submitVerdict(comparison.id, verdict('attempt-one', ['attempt-one', 'attempt-two']));
				sessionsManagementService.enqueue(stubSession('synthesis'));
				await service.synthesize(comparison.id);
			}
			const roles = [originalResource, parent.mainChat.get().resource, URI.parse('test-chat:/unrelated')]
				.map(resource => service.getParticipantForChat(comparison.id, resource)?.role);
			const destination = stubSession('promoted-evaluator');
			sessionsManagementService.addSession(destination);
			const evaluator = service.getComparison(comparison.id)!.participants.find(participant => participant.role === role)!;
			sessionsManagementService.fireMove({ from: { session: parent, chat: evaluator.chatResource! }, to: { session: destination, chat: destination.mainChat.get().resource } });
			const retained = service.getParticipantForChat(comparison.id, originalResource)?.chatResource?.toString();
			chatService.requestInProgress.set(false, undefined);
			const expired = service.getParticipantForChat(comparison.id, originalResource);
			service.archiveComparison(comparison.id);
			assert.deepStrictEqual({
				roles,
				retained,
				expired,
				released: chatService.releasedModels,
				notificationTarget: getChatNotificationResource(chatService.acquiredModels.at(-1)!).toString(),
			}, {
				roles: [role, SessionComparisonParticipantRole.Attempt, undefined],
				retained: destination.mainChat.get().resource.toString(),
				expired: undefined,
				released: [originalResource.toString()],
				notificationTarget: destination.mainChat.get().resource.toString(),
			});
		});
	}

	for (const evaluator of ['judge', 'synthesis'] as const) {
		test(`archiving a native parent cleans up a ${evaluator} registered during creation`, async () => {
			let { service, sessionsManagementService, restoreNestedComparison } = createServices();
			const status = observableValue('status', SessionStatus.InProgress);
			const archived = observableValue('archived', false);
			const first = stubSession('first', status, undefined, archived);
			const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get()]);
			const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true }) };
			sessionsManagementService.nestChat = chat => chats.set([...chats.get(), chat], undefined);
			sessionsManagementService.enqueue(parent);
			sessionsManagementService.enqueue(stubSession('second', status));
			const comparison = await service.startComparison(startOptions());
			service = await restoreNestedComparison(comparison);
			sessionsManagementService.enqueue(stubSession('judge'));
			const archiveParent = () => {
				archived.set(true, undefined);
				sessionsManagementService.fireArchive(parent);
			};
			if (evaluator === 'judge') {
				sessionsManagementService.beforeCreateAndSendReturn = archiveParent;
			}
			status.set(SessionStatus.Completed, undefined);
			sessionsManagementService.fireChange();
			await timeout(0);
			if (evaluator === 'synthesis') {
				service.submitVerdict(comparison.id, verdict('attempt-one', ['attempt-one', 'attempt-two']));
				sessionsManagementService.enqueue(stubSession('synthesis'));
				sessionsManagementService.beforeCreateAndSendReturn = archiveParent;
				await service.synthesize(comparison.id);
			}
			assert.deepStrictEqual({
				archived: service.getComparison(comparison.id)!.archivedAt !== undefined,
				parent: service.getComparison(comparison.id)!.sessionResource?.toString(),
				cancelled: sessionsManagementService.cancelledSessionIds,
				deleted: sessionsManagementService.deletedSessionIds,
			}, { archived: true, parent: parent.resource.toString(), cancelled: [evaluator], deleted: [evaluator] });
		});
	}

	for (const manuallyUngrouped of [false, true]) {
		test(`failed evaluator nesting restores automatic grouping but preserves user organization (${manuallyUngrouped})`, async () => {
			let { service, sessionsManagementService, groupsService, restoreNestedComparison } = createServices();
			const status = observableValue('status', SessionStatus.InProgress);
			const first = stubSession('first', status);
			const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get()]);
			const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true }) };
			sessionsManagementService.nestChat = chat => chats.set([...chats.get(), chat], undefined);
			sessionsManagementService.enqueue(parent);
			sessionsManagementService.enqueue(stubSession('second', status));
			const comparison = await service.startComparison(startOptions());
			service = await restoreNestedComparison(comparison);
			if (manuallyUngrouped) {
				groupsService.removeFromGroup(parent.sessionId);
			}
			sessionsManagementService.nestChat = () => { throw new Error('Move refused'); };
			sessionsManagementService.enqueue(stubSession('judge'));
			status.set(SessionStatus.Completed, undefined);
			sessionsManagementService.fireChange();
			await timeout(0);
			const current = service.getComparison(comparison.id)!;
			assert.deepStrictEqual({
				parent: current.sessionResource,
				archived: current.archivedAt,
				groups: ['first', 'judge'].map(id => groupsService.getGroupOfSession(id)),
			}, { parent: undefined, archived: undefined, groups: [manuallyUngrouped ? undefined : current.groupId, current.groupId] });
		});
	}

	for (const evaluator of ['judge', 'synthesis'] as const) {
		for (const refused of [false, true]) {
			test(`archiving during ${evaluator} nesting cleans up only a refused move (${refused})`, async () => {
				let { service, sessionsManagementService, restoreNestedComparison } = createServices();
				const status = observableValue('status', SessionStatus.InProgress);
				const archived = observableValue('archived', false);
				const first = stubSession('first', status, undefined, archived);
				const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get()]);
				const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true }) };
				sessionsManagementService.nestChat = chat => chats.set([...chats.get(), chat], undefined);
				sessionsManagementService.enqueue(parent);
				sessionsManagementService.enqueue(stubSession('second', status));
				const comparison = await service.startComparison(startOptions());
				service = await restoreNestedComparison(comparison);
				const started = new DeferredPromise<void>();
				const finish = new DeferredPromise<void>();
				const holdMove = () => {
					sessionsManagementService.nestChat = async chat => {
						started.complete();
						await finish.p;
						if (refused) {
							throw new Error('Move refused');
						}
						chats.set([...chats.get(), chat], undefined);
					};
				};
				if (evaluator === 'judge') {
					holdMove();
				}
				sessionsManagementService.enqueue(stubSession('judge'));
				status.set(SessionStatus.Completed, undefined);
				await timeout(0);
				await timeout(0);
				let synthesis: Promise<void> | undefined;
				if (evaluator === 'synthesis') {
					service.submitVerdict(comparison.id, verdict('attempt-one', ['attempt-one', 'attempt-two']));
					sessionsManagementService.enqueue(stubSession('synthesis'));
					holdMove();
					synthesis = service.synthesize(comparison.id);
				}
				await started.p;
				archived.set(true, undefined);
				sessionsManagementService.fireArchive(parent);
				finish.complete();
				await synthesis;
				await timeout(0);
				const current = service.getComparison(comparison.id)!;
				assert.deepStrictEqual({
					archived: current.archivedAt !== undefined,
					cancelled: sessionsManagementService.cancelledSessionIds,
					deleted: sessionsManagementService.deletedSessionIds,
					owner: current.participants.find(participant => participant.role === evaluator)?.sessionResource?.toString(),
				}, {
					archived: true, cancelled: refused ? [evaluator] : [], deleted: refused ? [evaluator] : [],
					owner: refused ? undefined : parent.resource.toString(),
				});
			});
		}
	}

	test('starts the Judge when a nested chat completes without a session-change event', async () => {
		let { service, sessionsManagementService, restoreNestedComparison } = createServices();
		const first = stubSession('first', observableValue('firstStatus', SessionStatus.Completed));
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		const chats = observableValue<readonly IChat[]>('chats', [first.mainChat.get()]);
		const parent = { ...first, chats, capabilities: constObservable({ supportsMultipleChats: true }) };
		sessionsManagementService.nestChat = chat => chats.set([...chats.get(), chat], undefined);
		sessionsManagementService.enqueue(parent);
		sessionsManagementService.enqueue(stubSession('second', secondStatus));
		sessionsManagementService.enqueue(stubSession('judge'));
		const comparison = await service.startComparison(startOptions());
		service = await restoreNestedComparison(comparison);
		const before = sessionsManagementService.createCalls.length;
		const replacementStatus = observableValue('replacementStatus', SessionStatus.InProgress);
		chats.set(chats.get().map(chat => chat.resource.fragment === 'second' ? { ...chat, status: replacementStatus } : chat), undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		await timeout(0);
		const afterOldChatCompletes = sessionsManagementService.createCalls.length;
		replacementStatus.set(SessionStatus.Completed, undefined);
		await timeout(0);
		await timeout(0);
		assert.deepStrictEqual({
			before, afterOldChatCompletes, after: sessionsManagementService.createCalls.length,
			judge: service.getComparison(comparison.id)?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge)?.chatResource?.fragment,
		}, { before: 2, afterOldChatCompletes: 2, after: 3, judge: 'judge' });
	});

	test('folderless comparisons launch quick chats without worktrees and survive reload', async () => {
		const { service, sessionsManagementService, groupsService, storageService } = createServices();
		sessionsManagementService.enqueue(stubSession('one', observableValue('one', SessionStatus.Completed)));
		sessionsManagementService.enqueue(stubSession('two', observableValue('two', SessionStatus.Completed)));
		const options = { ...startOptions(), workspace: undefined, judgeHarness: undefined, synthesisHarness: undefined };
		const comparison = await service.startComparison(options);
		sessionsManagementService.fireChange();
		await timeout(0);
		const restored = createServices(storageService).service.getComparison(comparison.id);
		assert.deepStrictEqual({
			requests: sessionsManagementService.createCalls.map(call => ({
				workspace: call.folderUri,
				query: call.options.query,
				model: call.createOptions?.modelId,
				isolation: call.createOptions?.isolationMode,
				branch: call.createOptions?.branch,
			})),
			grouped: groupsService.groupedSessionIds,
			restoredWorkspace: restored?.workspace,
			restoredParticipants: restored?.participants.map(participant => participant.sessionResource?.toString()),
			canRetryJudge: service.canRetryJudge(comparison.id),
		}, {
			requests: ['model-one', 'model-two'].map(model => ({
				workspace: undefined, query: options.prompt, model, isolation: undefined, branch: undefined,
			})),
			grouped: ['one', 'two'],
			restoredWorkspace: undefined,
			restoredParticipants: comparison.participants.map(participant => participant.sessionResource?.toString()),
			canRetryJudge: false,
		});
	});

	test('folderless comparisons judge responses and synthesize into a new quick chat', async () => {
		const { service, sessionsManagementService, groupsService, storageService } = createServices();
		const status = observableValue('status', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('one', status));
		sessionsManagementService.enqueue(stubSession('two', status));
		sessionsManagementService.enqueue(stubSession('judge'));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		const comparison = await service.startComparison({ ...startOptions(), workspace: undefined });
		const beforeCompletion = sessionsManagementService.createCalls.length;
		status.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-one', ['attempt-one', 'attempt-two']));
		service.setSynthesisPlan(comparison.id, { instructions: 'Keep the answer concise.' });
		await service.synthesize(comparison.id);
		const restored = createServices(storageService).service.getComparison(comparison.id);
		assert.deepStrictEqual({
			beforeCompletion,
			requests: sessionsManagementService.createCalls.map(call => ({
				workspace: call.folderUri,
				model: call.createOptions?.modelId,
				isolation: call.createOptions?.isolationMode,
				branch: call.createOptions?.branch,
			})),
			judgeReadsResponses: sessionsManagementService.createCalls[2].options.query.includes('Read every attempt\'s response using `get_session_context`'),
			synthesisAnswersTask: sessionsManagementService.createCalls[3].options.query.includes('into a new answer to the original task'),
			synthesisInstructions: sessionsManagementService.createCalls[3].options.query.includes('Keep the answer concise.'),
			evaluatorsReadAllPages: sessionsManagementService.createCalls.slice(2).map(call => call.options.query.includes('follow `nextResponseOffset` until `truncated` is false')),
			grouped: groupsService.groupedSessionIds,
			restoredWorkspace: restored?.workspace,
			restoredRoles: restored?.participants.map(participant => participant.role),
			restoredWinner: restored?.verdict?.recommendedParticipantId,
		}, {
			beforeCompletion: 2,
			requests: ['model-one', 'model-two', 'judge-model', 'synthesis-model'].map(model => ({
				workspace: undefined, model, isolation: undefined, branch: undefined,
			})),
			judgeReadsResponses: true,
			synthesisAnswersTask: true,
			synthesisInstructions: true,
			evaluatorsReadAllPages: [true, true],
			grouped: ['one', 'two', 'judge', 'synthesis'],
			restoredWorkspace: undefined,
			restoredRoles: [SessionComparisonParticipantRole.Attempt, SessionComparisonParticipantRole.Attempt, SessionComparisonParticipantRole.Judge, SessionComparisonParticipantRole.Synthesis],
			restoredWinner: 'attempt-one',
		});
	});

	test('a Judge without a Synthesizer can submit a verdict but cannot synthesize', async () => {
		const { service, sessionsManagementService } = createServices();
		sessionsManagementService.enqueue(stubSession('one', observableValue('one', SessionStatus.Completed)));
		sessionsManagementService.enqueue(stubSession('two', observableValue('two', SessionStatus.Completed)));
		sessionsManagementService.enqueue(stubSession('judge'));
		const comparison = await service.startComparison({ ...startOptions(), synthesisHarness: undefined });
		await timeout(0);
		service.submitVerdict(comparison.id, verdict(comparison.participants[0].id, comparison.participants.map(participant => participant.id)));
		await assert.rejects(service.synthesize(comparison.id), /configured synthesis model/);
		assert.strictEqual(sessionsManagementService.createCalls.length, 3);
	});

	test('restores free-form instructions but discards legacy custom synthesis selections', async () => {
		const { service, sessionsManagementService, storageService } = createServices();
		sessionsManagementService.enqueue(stubSession('one'));
		sessionsManagementService.enqueue(stubSession('two'));
		const comparison = await service.startComparison(startOptions());
		service.submitVerdict(comparison.id, verdict(comparison.participants[0].id, comparison.participants.map(participant => participant.id)));
		service.setSynthesisPlan(comparison.id, { instructions: 'Preserve the API.' });
		const current = service.getComparison(comparison.id)!;
		const legacy = {
			...current,
			verdict: { ...current.verdict, decisionSections: [{ id: 'obsolete' }] },
			synthesisPlan: { ...current.synthesisPlan, selections: [{ sectionId: 'obsolete' }] },
			participants: [...current.participants, {
				id: 'synthesis', role: SessionComparisonParticipantRole.Synthesis,
				harness: startOptions().synthesisHarness, sessionResource: URI.parse('test:/synthesis'),
			}],
		};
		storageService.store('sessions.comparisons', JSON.stringify([legacy]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const restored = createServices(storageService).service.getComparison(comparison.id)!;
		assert.deepStrictEqual({
			plan: restored.synthesisPlan,
			decisions: Object.hasOwn(restored.verdict!, 'decisionSections'),
			synthesis: restored.participants.at(-1)?.sessionResource?.toString(),
		}, { plan: { instructions: 'Preserve the API.' }, decisions: false, synthesis: 'test:/synthesis' });
		assert.throws(() => service.setSynthesisPlan(comparison.id, { instructions: 'a'.repeat(4001) }), /invalid additional instructions/);
	});

	for (const coordinator of [true, false]) {
		test(`restores legacy Judge from ${coordinator ? 'coordinator' : 'first launched attempt'}`, async () => {
			const { service, sessionsManagementService, storageService } = createServices();
			sessionsManagementService.enqueue(stubSession('one'));
			sessionsManagementService.enqueue(stubSession('two'));
			const comparison = await service.startComparison({ ...startOptions(), judgeHarness: undefined, synthesisHarness: undefined });
			storageService.store('sessions.comparisons', JSON.stringify([{
				...comparison,
				workspace: comparison.workspace?.toString(),
				participants: [
					{ id: 'unstarted', role: SessionComparisonParticipantRole.Attempt, harness: startOptions().judgeHarness },
					...(coordinator ? [{ id: 'coordinator', role: SessionComparisonParticipantRole.Coordinator, harness: startOptions().judgeHarness }] : []),
					...comparison.participants.map(participant => ({ ...participant, sessionResource: participant.sessionResource?.toString() })),
				],
			}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
			const restored = createServices(storageService).service.getComparison(comparison.id);
			assert.deepStrictEqual(restored?.judgeHarness, coordinator ? startOptions().judgeHarness : comparison.participants[0].harness);
		});
	}

	test('preserves an intentionally omitted Judge when restoring a versioned comparison', async () => {
		const { service, sessionsManagementService, storageService } = createServices();
		sessionsManagementService.enqueue(stubSession('one'));
		sessionsManagementService.enqueue(stubSession('two'));
		const comparison = await service.startComparison({ ...startOptions(), judgeHarness: undefined, synthesisHarness: undefined });
		const restored = createServices(storageService).service.getComparison(comparison.id);
		assert.ok(restored);
		assert.strictEqual(restored.judgeHarness, undefined);
	});

	test('shares comparisons with every window: the Agents window merges its profile\'s once, and windows take another window\'s', async () => {
		const { service, sessionsManagementService, storageService } = createServices();
		sessionsManagementService.enqueue(stubSession('one'));
		sessionsManagementService.enqueue(stubSession('two'));
		const comparison = await service.startComparison(startOptions());
		const stored = storageService.get('sessions.comparisons', StorageScope.APPLICATION)!;
		// An older build kept the comparison in the Agents window's profile.
		storageService.remove('sessions.comparisons', StorageScope.APPLICATION);
		storageService.store('sessions.comparisons', stored, StorageScope.PROFILE, StorageTarget.MACHINE);
		storageService.remove('sessions.comparisons.mergedIntoApplication', StorageScope.PROFILE);
		const merged = createServices(storageService).service;
		const afterMerge = merged.getComparison(comparison.id)?.title;
		// Another window deletes every comparison.
		storageService.store('sessions.comparisons', '[]', StorageScope.APPLICATION, StorageTarget.MACHINE, true);

		assert.deepStrictEqual({ afterMerge, afterOtherWindow: merged.comparisons.get().length }, { afterMerge: comparison.title, afterOtherWindow: 0 });
	});

	test('creates only the requested attempt sessions before judging', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));

		const options = startOptions();
		const comparison = await service.startComparison({
			...options,
			attempts: options.attempts.map((attempt, index) => ({
				...attempt,
				harness: {
					...attempt.harness,
					modelLabel: `Model ${index + 1}`,
				},
			})),
		});

		assert.deepStrictEqual({
			requests: sessionsManagementService.createCalls.map(call => ({
				query: call.options.query,
				title: call.options.title,
			})),
			roles: comparison.participants.map(participant => participant.role),
			groupedSessionIds: [...new Set(groupsService.groupedSessionIds)],
		}, {
			requests: [
				{ query: 'Implement the feature', title: 'One · Model 1' },
				{ query: 'Implement the feature', title: 'Two · Model 2' },
			],
			roles: [
				SessionComparisonParticipantRole.Attempt,
				SessionComparisonParticipantRole.Attempt,
			],
			groupedSessionIds: ['attempt-one', 'attempt-two'],
		});
	});

	test('defers attempt creation so large comparisons do not block the renderer', async () => {
		const { service, sessionsManagementService } = createServices();
		const options = startOptions();
		const attempts = Array.from({ length: 10 }, (_, index) => ({
			id: `attempt-${index}`,
			harness: options.attempts[0].harness,
		}));
		for (const [index] of attempts.entries()) {
			sessionsManagementService.enqueue(stubSession(`attempt-${index}`));
		}

		const comparisonPromise = service.startComparison({ ...options, attempts });
		const synchronousCreateCallCount = sessionsManagementService.createCalls.length;
		await comparisonPromise;

		assert.deepStrictEqual({
			synchronousCreateCallCount,
			totalCreateCallCount: sessionsManagementService.createCalls.length,
		}, {
			synchronousCreateCallCount: 0,
			totalCreateCallCount: 10,
		});
	});

	test('groups an attempt as soon as it is published before the provider catalog updates', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const pendingSecond = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.hideCreatedSessionUntilCreateReturns = true;
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueuePromise(pendingSecond.p);

		const comparisonPromise = service.startComparison(startOptions());
		await timeout(0);
		const groupedBeforeAllAttemptsReturn = [...groupsService.groupedSessionIds];
		pendingSecond.complete(stubSession('attempt-two'));
		await comparisonPromise;

		assert.deepStrictEqual({
			groupedBeforeAllAttemptsReturn,
			groupedSessionIds: groupsService.groupedSessionIds,
		}, {
			groupedBeforeAllAttemptsReturn: ['attempt-one'],
			groupedSessionIds: ['attempt-one', 'attempt-two'],
		});
	});

	test('keeps the comparison active when an early attempt is archived while others are launching', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const firstArchived = observableValue('firstArchived', false);
		const first = stubSession('attempt-one', undefined, undefined, firstArchived);
		const pendingSecond = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.enqueue(first);
		sessionsManagementService.enqueuePromise(pendingSecond.p);

		const comparisonPromise = service.startComparison(startOptions());
		await timeout(0);
		const launchingComparison = service.comparisons.get()[0];
		firstArchived.set(true, undefined);
		sessionsManagementService.fireArchive(first);
		const afterEarlyArchive = service.getComparison(launchingComparison.id);

		pendingSecond.complete(stubSession('attempt-two'));
		const comparison = await comparisonPromise;

		assert.deepStrictEqual({
			duringLaunch: {
				launching: afterEarlyArchive?.launching,
				archived: afterEarlyArchive?.archivedAt !== undefined,
				deletedGroupIds: [...groupsService.deletedGroupIds],
			},
			afterLaunch: {
				launching: comparison.launching,
				archived: comparison.archivedAt !== undefined,
				groupedSessionIds: groupsService.groupedSessionIds,
				deletedGroupIds: groupsService.deletedGroupIds,
			},
		}, {
			duringLaunch: {
				launching: true,
				archived: false,
				deletedGroupIds: [],
			},
			afterLaunch: {
				launching: undefined,
				archived: false,
				groupedSessionIds: ['attempt-one', 'attempt-two'],
				deletedGroupIds: [],
			},
		});
	});

	test('deletes the comparison group after every participant is archived', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const firstArchived = observableValue('firstArchived', false);
		const secondArchived = observableValue('secondArchived', false);
		sessionsManagementService.enqueue(stubSession('attempt-one', undefined, undefined, firstArchived));
		sessionsManagementService.enqueue(stubSession('attempt-two', undefined, undefined, secondArchived));

		const comparison = await service.startComparison(startOptions());
		firstArchived.set(true, undefined);
		sessionsManagementService.fireChange();

		assert.deepStrictEqual({
			archived: service.getComparison(comparison.id)?.archivedAt !== undefined,
			deletedGroupIds: groupsService.deletedGroupIds,
		}, {
			archived: false,
			deletedGroupIds: [],
		});

		secondArchived.set(true, undefined);
		sessionsManagementService.fireChange();

		assert.deepStrictEqual({
			archived: service.getComparison(comparison.id)?.archivedAt !== undefined,
			deletedGroupIds: groupsService.deletedGroupIds,
		}, {
			archived: true,
			deletedGroupIds: [comparison.groupId],
		});
	});

	test('keeps the comparison group while the last archive is pending, through a rejected archive, until an archive is confirmed', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const secondArchived = observableValue('secondArchived', false);
		const secondPending = observableValue('secondPending', false);
		const firstArchived = observableValue('firstArchived', false);
		sessionsManagementService.enqueue(stubSession('attempt-one', undefined, undefined, firstArchived));
		sessionsManagementService.enqueue({ ...stubSession('attempt-two', undefined, undefined, secondArchived), archivePending: secondPending });
		const comparison = await service.startComparison(startOptions());
		firstArchived.set(true, undefined);
		const setArchiveState = (archived: boolean, pending: boolean) => {
			transaction(tx => {
				secondArchived.set(archived, tx);
				secondPending.set(pending, tx);
			});
			sessionsManagementService.fireChange();
			return { archived: service.getComparison(comparison.id)?.archivedAt !== undefined, deletedGroupIds: [...groupsService.deletedGroupIds] };
		};

		const whilePending = setArchiveState(true, true);
		const afterRejection = setArchiveState(false, false);
		setArchiveState(true, true);
		const afterConfirmation = setArchiveState(true, false);

		assert.deepStrictEqual({ whilePending, afterRejection, afterConfirmation }, {
			whilePending: { archived: false, deletedGroupIds: [] },
			afterRejection: { archived: false, deletedGroupIds: [] },
			afterConfirmation: { archived: true, deletedGroupIds: [comparison.groupId] },
		});
	});

	test('deletes the comparison group after available participants are archived and missing participants are reconciled', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const firstArchived = observableValue('firstArchived', false);
		const secondArchived = observableValue('secondArchived', false);
		const first = stubSession('attempt-one', undefined, undefined, firstArchived);
		const second = stubSession('attempt-two', undefined, undefined, secondArchived);
		sessionsManagementService.enqueue(first);
		sessionsManagementService.enqueue(second);

		const comparison = await service.startComparison(startOptions());
		sessionsManagementService.removeSession(first);
		sessionsManagementService.fireChange({ added: [], removed: [first], changed: [] });
		secondArchived.set(true, undefined);
		sessionsManagementService.fireArchive(second);

		assert.deepStrictEqual({
			missingParticipant: service.getComparison(comparison.id)?.participants[0].missingSession,
			archived: service.getComparison(comparison.id)?.archivedAt !== undefined,
			deletedGroupIds: groupsService.deletedGroupIds,
		}, {
			missingParticipant: true,
			archived: true,
			deletedGroupIds: [comparison.groupId],
		});
	});

	test('deletes a Judge that finishes starting after its comparison is archived', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		const deferredJudge = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueuePromise(deferredJudge.p);

		const comparison = await service.startComparison(startOptions());
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		groupsService.deleteGroup(comparison.groupId);
		deferredJudge.complete(stubSession('judge'));
		await timeout(0);

		assert.deepStrictEqual({
			archived: service.getComparison(comparison.id)?.archivedAt !== undefined,
			judgeCount: service.getComparison(comparison.id)?.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Judge).length,
			judgeWasGrouped: groupsService.groupedSessionIds.includes('judge'),
			cancelledSessionIds: sessionsManagementService.cancelledSessionIds,
			deletedSessionIds: sessionsManagementService.deletedSessionIds,
		}, {
			archived: true,
			judgeCount: 0,
			judgeWasGrouped: false,
			cancelledSessionIds: ['judge'],
			deletedSessionIds: ['judge'],
		});
	});

	test('rejects synthesis after its comparison is archived', async () => {
		const { service, sessionsManagementService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		const comparison = await service.startComparison(startOptions());

		service.archiveComparison(comparison.id);

		await assert.rejects(service.synthesize(comparison.id), /was archived/);
		assert.strictEqual(sessionsManagementService.createCalls.length, 2);
	});

	test('deletes synthesis that finishes starting after its comparison is archived', async () => {
		const { service, sessionsManagementService, groupsService } = createServices();
		const deferredSynthesis = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		sessionsManagementService.enqueuePromise(deferredSynthesis.p);
		const comparison = await service.startComparison(startOptions());
		const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		service.submitVerdict(comparison.id, verdict(attempts[0].id, attempts.map(attempt => attempt.id)));

		const synthesis = service.synthesize(comparison.id);
		await timeout(0);
		groupsService.deleteGroup(comparison.groupId);
		deferredSynthesis.complete(stubSession('synthesis'));
		await synthesis;

		assert.deepStrictEqual({
			archived: service.getComparison(comparison.id)?.archivedAt !== undefined,
			synthesisCount: service.getComparison(comparison.id)?.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Synthesis).length,
			synthesisWasGrouped: groupsService.groupedSessionIds.includes('synthesis'),
			cancelledSessionIds: sessionsManagementService.cancelledSessionIds,
			deletedSessionIds: sessionsManagementService.deletedSessionIds,
		}, {
			archived: true,
			synthesisCount: 0,
			synthesisWasGrouped: false,
			cancelledSessionIds: ['synthesis'],
			deletedSessionIds: ['synthesis'],
		});
	});

	test('starts Judge only after successful attempts are terminal', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		const thirdStatus = observableValue('thirdStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('attempt-three', thirdStatus));
		sessionsManagementService.enqueue(stubSession('judge'));
		let judgeBeforeCreateReturned: string | undefined;
		const base = startOptions();
		const comparison = await service.startComparison({
			...base,
			permissionLevel: 'allowedTools',
			attempts: [
				...base.attempts,
				{
					id: 'attempt-three',
					harness: { providerId: 'provider-three', sessionTypeId: 'type-three', label: 'Three', modelId: 'model-three' },
				},
			],
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		assert.strictEqual(sessionsManagementService.createCalls.length, 3);

		sessionsManagementService.beforeCreateAndSendReturn = () => {
			judgeBeforeCreateReturned = service.getComparison(comparison.id)?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge)?.sessionResource?.toString();
		};
		secondStatus.set(SessionStatus.Error, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		assert.strictEqual(sessionsManagementService.createCalls.length, 3);

		thirdStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		const prompt = sessionsManagementService.createCalls[3].options.query;
		assert.deepStrictEqual({
			createCalls: sessionsManagementService.createCalls.length,
			judgeBeforeCreateReturned,
			judgeResource: service.getComparison(comparison.id)?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge)?.sessionResource?.toString(),
			judgeHarness: {
				providerId: sessionsManagementService.createCalls[3].createOptions?.providerId,
				sessionTypeId: sessionsManagementService.createCalls[3].createOptions?.sessionTypeId,
				modelId: sessionsManagementService.createCalls[3].createOptions?.modelId,
				modelConfiguration: sessionsManagementService.createCalls[3].createOptions?.modelConfiguration,
				permissionLevel: sessionsManagementService.createCalls[3].createOptions?.permissionLevel,
				isolationMode: sessionsManagementService.createCalls[3].createOptions?.isolationMode,
				branch: sessionsManagementService.createCalls[3].createOptions?.branch,
				metadata: sessionsManagementService.createCalls[3].createOptions?.metadata,
				hasOnSessionCreated: typeof sessionsManagementService.createCalls[3].createOptions?.onSessionCreated === 'function',
			},
			judgePrompt: {
				hasComparisonId: prompt.includes(comparison.id),
				readsComparison: prompt.includes('#readAttemptComparison'),
				completesComparison: prompt.includes('#completeAttemptComparison'),
				readsReportedValidationFirst: prompt.includes('Use `get_session_context` with the exact manifest target to identify validation that the attempt already completed.'),
				doesNotRerunReportedValidation: prompt.includes('Do not rerun a validation category when the attempt report contains a clear result.'),
				doesNotSubstituteValidation: prompt.includes('do not substitute a different validation category.'),
			},
		}, {
			createCalls: 4,
			judgeBeforeCreateReturned: 'test:/judge',
			judgeResource: 'test:/judge',
			judgeHarness: {
				providerId: 'judge-provider',
				sessionTypeId: 'judge-type',
				modelId: 'judge-model',
				modelConfiguration: undefined,
				permissionLevel: 'allowedTools',
				isolationMode: 'worktree',
				branch: undefined,
				metadata: {
					'agentHost/sessionComparison': {
						id: hashSessionIdForTelemetry(comparison.id),
						role: 'judge',
						attemptCount: 3,
					},
				},
				hasOnSessionCreated: true,
			},
			judgePrompt: {
				hasComparisonId: true,
				readsComparison: true,
				completesComparison: true,
				readsReportedValidationFirst: true,
				doesNotRerunReportedValidation: true,
				doesNotSubstituteValidation: true,
			},
		});
	});

	test('persists provisional attempts while launches are in flight', async () => {
		const { service, sessionsManagementService, storageService } = createServices();
		const firstAttempt = new DeferredPromise<ISession | undefined>();
		const secondAttempt = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.enqueuePromise(firstAttempt.p);
		sessionsManagementService.enqueuePromise(secondAttempt.p);

		const comparisonPromise = service.startComparison(startOptions());
		await timeout(0);

		const comparison = service.comparisons.get()[0];
		const stored = JSON.parse(storageService.get('sessions.comparisons', StorageScope.APPLICATION) ?? '[]');
		assert.deepStrictEqual({
			liveLaunching: comparison?.launching,
			storedLaunching: stored[0].launching,
			liveParticipants: comparison?.participants.map(participant => ({ id: participant.id, sessionResource: participant.sessionResource?.toString(), launchError: participant.launchError })),
			storedParticipants: stored[0].participants.map((participant: { id: string; sessionResource?: string; launchError?: string }) => ({ id: participant.id, sessionResource: participant.sessionResource, launchError: participant.launchError })),
		}, {
			liveLaunching: true,
			storedLaunching: true,
			liveParticipants: [
				{ id: 'attempt-one', sessionResource: undefined, launchError: undefined },
				{ id: 'attempt-two', sessionResource: undefined, launchError: undefined },
			],
			storedParticipants: [
				{ id: 'attempt-one', sessionResource: undefined, launchError: undefined },
				{ id: 'attempt-two', sessionResource: undefined, launchError: undefined },
			],
		});

		firstAttempt.complete(stubSession('attempt-one'));
		secondAttempt.complete(stubSession('attempt-two'));
		const launched = await comparisonPromise;
		assert.strictEqual(launched.launching, undefined);
	});

	test('records attempts interrupted by a reload as failed launches', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			launching: true,
			judgeHarness: { providerId: 'judge-provider', sessionTypeId: 'judge-type', label: 'Judge' },
			participants: [{
				id: 'attempt-one',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-one', sessionTypeId: 'type-one', label: 'One' },
				sessionResource: 'test:/attempt-one',
			}, {
				id: 'attempt-two',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-two', sessionTypeId: 'type-two', label: 'Two' },
				sessionResource: 'test:/attempt-two',
			}, {
				id: 'attempt-three',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-three', sessionTypeId: 'type-three', label: 'Three' },
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { service, sessionsManagementService } = createServices(storageService);
		sessionsManagementService.addSession(stubSession('attempt-one', observableValue('firstStatus', SessionStatus.Completed)));
		sessionsManagementService.addSession(stubSession('attempt-two', observableValue('secondStatus', SessionStatus.Completed)));
		sessionsManagementService.enqueue(stubSession('judge'));
		sessionsManagementService.fireChange();
		await timeout(0);

		const comparison = service.getComparison('comparison');
		assert.deepStrictEqual({
			launching: comparison?.launching,
			interruptedLaunchError: comparison?.participants.find(participant => participant.id === 'attempt-three')?.launchError,
			createCalls: sessionsManagementService.createCalls.map(call => call.options.title),
		}, {
			launching: undefined,
			interruptedLaunchError: 'The attempt was interrupted before it started.',
			createCalls: ['Judge: Comparison'],
		});
	});

	test('waits for every pending attempt before launching the Judge', async () => {
		const { service, sessionsManagementService } = createServices();
		const first = stubSession('attempt-one', observableValue('firstStatus', SessionStatus.Completed));
		const second = stubSession('attempt-two', observableValue('secondStatus', SessionStatus.Completed));
		const thirdStatus = observableValue('thirdStatus', SessionStatus.InProgress);
		const third = stubSession('attempt-three', thirdStatus);
		const pendingThird = new DeferredPromise<ISession | undefined>();
		sessionsManagementService.enqueue(first);
		sessionsManagementService.enqueue(second);
		sessionsManagementService.enqueuePromise(pendingThird.p);
		sessionsManagementService.enqueue(stubSession('judge'));
		const options = startOptions();

		const comparisonPromise = service.startComparison({
			...options,
			attempts: [
				...options.attempts,
				{ id: 'attempt-three', harness: { providerId: 'provider-three', sessionTypeId: 'type-three', label: 'Three' } },
			],
		});
		await timeout(0);
		sessionsManagementService.fireChange({ added: [], removed: [], changed: [first, second] });
		await timeout(0);
		const createCallsWhilePending = sessionsManagementService.createCalls.length;

		pendingThird.complete(third);
		const comparison = await comparisonPromise;
		thirdStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange({ added: [], removed: [], changed: [third] });
		await timeout(0);

		assert.deepStrictEqual({
			createCallsWhilePending,
			createCallsAfterCompletion: sessionsManagementService.createCalls.map(call => call.options.title),
			judgeCount: service.getComparison(comparison.id)?.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Judge).length,
		}, {
			createCallsWhilePending: 3,
			createCallsAfterCompletion: ['One', 'Two', 'Three', `Judge: ${comparison.title}`],
			judgeCount: 1,
		});
	});

	test('waits for each restored provider to hydrate before judging', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			judgeHarness: { providerId: 'judge-provider', sessionTypeId: 'judge-type', label: 'Judge' },
			participants: [{
				id: 'attempt-one',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-one', sessionTypeId: 'type-one', label: 'One' },
				sessionResource: 'test:/attempt-one',
			}, {
				id: 'attempt-two',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-two', sessionTypeId: 'type-two', label: 'Two' },
				sessionResource: 'test:/attempt-two',
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { service, sessionsManagementService } = createServices(storageService);
		const first = stubSession('attempt-one', observableValue('firstStatus', SessionStatus.Completed));
		const second = stubSession('attempt-two', observableValue('secondStatus', SessionStatus.Completed));
		sessionsManagementService.addSession(first);
		sessionsManagementService.fireChange({ added: [first], removed: [], changed: [] });
		await timeout(0);
		const beforeSecondProvider = service.getComparison('comparison');
		sessionsManagementService.removeSession(first);
		sessionsManagementService.fireChange({ added: [], removed: [first], changed: [] });
		const afterRemoval = service.getComparison('comparison')?.participants[0];
		sessionsManagementService.addSession(first);
		sessionsManagementService.fireChange({ added: [first], removed: [], changed: [] });
		const afterRehydration = service.getComparison('comparison')?.participants[0];
		sessionsManagementService.enqueue(stubSession('judge'));
		sessionsManagementService.addSession(second);
		sessionsManagementService.fireChange({ added: [second], removed: [], changed: [] });
		await timeout(0);

		assert.deepStrictEqual({
			beforeSecondProvider: beforeSecondProvider?.participants.map(participant => ({
				id: participant.id,
				launchError: participant.launchError,
				missingSession: participant.missingSession,
			})),
			afterRemoval: {
				launchError: afterRemoval?.launchError,
				missingSession: afterRemoval?.missingSession,
			},
			afterRehydration: {
				launchError: afterRehydration?.launchError,
				missingSession: afterRehydration?.missingSession,
			},
			createCalls: sessionsManagementService.createCalls.map(call => call.options.title),
		}, {
			beforeSecondProvider: [
				{ id: 'attempt-one', launchError: undefined, missingSession: undefined },
				{ id: 'attempt-two', launchError: undefined, missingSession: undefined },
			],
			afterRemoval: {
				launchError: 'The attempt session is no longer available.',
				missingSession: true,
			},
			afterRehydration: {
				launchError: undefined,
				missingSession: undefined,
			},
			createCalls: ['Judge: Comparison'],
		});
	});

	test('ignores unrelated session changes after comparisons are indexed', async () => {
		const { service, sessionsManagementService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		await service.startComparison(startOptions());
		const before = sessionsManagementService.getSessionCalls;
		const unrelated = stubSession('unrelated');

		sessionsManagementService.fireChange({ added: [], removed: [], changed: [unrelated] });

		assert.strictEqual(sessionsManagementService.getSessionCalls, before);
	});

	test('cancels comparisons so completed attempts do not launch a Judge', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('judge'));

		const comparison = await service.startComparison(startOptions());
		service.cancelComparison(comparison.id);
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);

		assert.deepStrictEqual({
			createCalls: sessionsManagementService.createCalls.length,
			cancelled: service.getComparison(comparison.id)?.cancelledAt !== undefined,
		}, {
			createCalls: 2,
			cancelled: true,
		});
	});

	test('retries a failed Judge launch without rerunning attempts', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueueError(new Error('judge unavailable'));
		sessionsManagementService.enqueue(stubSession('judge'));

		const comparison = await service.startComparison(startOptions());
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		sessionsManagementService.fireChange();
		await timeout(0);

		const failedJudge = service.getComparison(comparison.id)?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge);
		assert.deepStrictEqual({
			createCallsAfterFailure: sessionsManagementService.createCalls.map(call => call.options.title),
			failedJudge: {
				launchError: failedJudge?.launchError,
				sessionResource: failedJudge?.sessionResource?.toString(),
			},
		}, {
			createCallsAfterFailure: ['One', 'Two', `Judge: ${comparison.title}`],
			failedJudge: {
				launchError: 'judge unavailable',
				sessionResource: undefined,
			},
		});

		service.retryJudge(comparison.id);
		await timeout(0);
		const retriedJudge = service.getComparison(comparison.id)?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge);
		assert.deepStrictEqual({
			createCallsAfterRetry: sessionsManagementService.createCalls.map(call => call.options.title),
			retriedJudgeResource: retriedJudge?.sessionResource?.toString(),
			retriedJudgeLaunchError: retriedJudge?.launchError,
		}, {
			createCallsAfterRetry: ['One', 'Two', `Judge: ${comparison.title}`, `Judge: ${comparison.title}`],
			retriedJudgeResource: 'test:/judge',
			retriedJudgeLaunchError: undefined,
		});
	});

	test('retries an interrupted Judge placeholder after reload', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			judgeHarness: { providerId: 'judge-provider', sessionTypeId: 'judge-type', label: 'Judge' },
			participants: [{
				id: 'attempt-one',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-one', sessionTypeId: 'type-one', label: 'One' },
				sessionResource: 'test:/attempt-one',
			}, {
				id: 'attempt-two',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-two', sessionTypeId: 'type-two', label: 'Two' },
				sessionResource: 'test:/attempt-two',
			}, {
				id: 'pending-judge',
				role: SessionComparisonParticipantRole.Judge,
				harness: { providerId: 'judge-provider', sessionTypeId: 'judge-type', label: 'Judge' },
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { service, sessionsManagementService } = createServices(storageService);
		const first = stubSession('attempt-one', observableValue('firstStatus', SessionStatus.Completed));
		const second = stubSession('attempt-two', observableValue('secondStatus', SessionStatus.Completed));
		sessionsManagementService.addSession(first);
		sessionsManagementService.addSession(second);
		sessionsManagementService.enqueue(stubSession('judge'));

		const retryAvailable = service.canRetryJudge('comparison');
		service.retryJudge('comparison');
		await timeout(0);

		assert.deepStrictEqual({
			retryAvailable,
			createCalls: sessionsManagementService.createCalls.map(call => call.options.title),
			judgeResources: service.getComparison('comparison')?.participants
				.filter(participant => participant.role === SessionComparisonParticipantRole.Judge)
				.map(participant => participant.sessionResource?.toString()),
		}, {
			retryAvailable: true,
			createCalls: ['Judge: Comparison'],
			judgeResources: ['test:/judge'],
		});
	});

	test('does not stall Judge launch when an attempt session is deleted', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		const thirdStatus = observableValue('thirdStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('attempt-three', thirdStatus));
		sessionsManagementService.enqueue(stubSession('judge'));

		const base = startOptions();
		const comparison = await service.startComparison({
			...base,
			attempts: [
				...base.attempts,
				{
					id: 'attempt-three',
					harness: { providerId: 'provider-three', sessionTypeId: 'type-three', label: 'Three', modelId: 'model-three' },
				},
			],
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		const deletedAttempt = sessionsManagementService.getSession(URI.parse('test:/attempt-three'));
		assert.ok(deletedAttempt);
		await sessionsManagementService.deleteSession(deletedAttempt);
		sessionsManagementService.fireChange({ added: [], removed: [deletedAttempt], changed: [] });
		await timeout(0);

		const current = service.getComparison(comparison.id);
		const deletedParticipant = current?.participants.find(participant => participant.id === 'attempt-three');
		const judge = current?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge);
		assert.deepStrictEqual({
			createCalls: sessionsManagementService.createCalls.map(call => call.options.title),
			deletedAttemptLaunchError: deletedParticipant?.launchError,
			judgeResource: judge?.sessionResource?.toString(),
		}, {
			createCalls: ['One', 'Two', 'Three', `Judge: ${comparison.title}`],
			deletedAttemptLaunchError: 'The attempt session is no longer available.',
			judgeResource: 'test:/judge',
		});
	});

	test('offers Retry Judge after a published Judge draft is rolled back', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueueRolledBack(stubSession('discarded-judge'), new Error('send failed'));

		const comparison = await service.startComparison(startOptions());
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);

		const judge = service.getComparison(comparison.id)?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Judge);
		assert.deepStrictEqual({
			launchError: judge?.launchError,
			sessionResource: judge?.sessionResource?.toString(),
			canRetryJudge: service.canRetryJudge(comparison.id),
		}, {
			launchError: 'send failed',
			sessionResource: undefined,
			canRetryJudge: true,
		});
	});

	test('judges a completed attempt alongside a failed attempt', async () => {
		const countJudgeLaunches = async (firstTerminalStatus: SessionStatus) => {
			const { service, sessionsManagementService } = createServices();
			const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
			const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
			sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
			sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
			sessionsManagementService.enqueue(stubSession('judge'));
			await service.startComparison(startOptions());
			firstStatus.set(firstTerminalStatus, undefined);
			secondStatus.set(SessionStatus.Error, undefined);
			sessionsManagementService.fireChange();
			await timeout(0);
			return sessionsManagementService.createCalls.length - 2;
		};

		assert.deepStrictEqual({
			completedAndFailed: await countJudgeLaunches(SessionStatus.Completed),
			bothFailed: await countJudgeLaunches(SessionStatus.Error),
		}, {
			completedAndFailed: 1,
			bothFailed: 0,
		});
	});

	test('holds judging while an attempt is only missing from the catalog', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		const thirdStatus = observableValue('thirdStatus', SessionStatus.InProgress);
		const third = stubSession('attempt-three', thirdStatus);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(third);
		sessionsManagementService.enqueue(stubSession('judge'));

		const base = startOptions();
		const comparison = await service.startComparison({
			...base,
			attempts: [
				...base.attempts,
				{
					id: 'attempt-three',
					harness: { providerId: 'provider-three', sessionTypeId: 'type-three', label: 'Three', modelId: 'model-three' },
				},
			],
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.removeSession(third);
		sessionsManagementService.fireChange({ added: [], removed: [third], changed: [] });
		await timeout(0);
		const createCallsWhileMissing = sessionsManagementService.createCalls.length;

		sessionsManagementService.addSession(third);
		thirdStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange({ added: [third], removed: [], changed: [] });
		await timeout(0);

		assert.deepStrictEqual({
			createCallsWhileMissing,
			createCalls: sessionsManagementService.createCalls.map(call => call.options.title),
			restoredLaunchError: service.getComparison(comparison.id)?.participants.find(participant => participant.id === 'attempt-three')?.launchError,
		}, {
			createCallsWhileMissing: 3,
			createCalls: ['One', 'Two', 'Three', `Judge: ${comparison.title}`],
			restoredLaunchError: undefined,
		});
	});

	test('reports compared models and the Judge recommendation once', async () => {
		const { service, sessionsManagementService, storageService, chatService, telemetryService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus, {
			createdAt: new Date(1_000),
			updatedAt: new Date(96_000),
		}));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus, {
			createdAt: new Date(2_000),
			updatedAt: new Date(1_000),
		}));
		sessionsManagementService.enqueue(stubSession('judge'));
		chatService.setUsage(URI.parse('test-chat:/attempt-one'), [{
			kind: 'usage',
			promptTokens: 10,
			completionTokens: 2,
			modelTotals: [{ model: 'model-one', inputTokens: 30, cachedTokens: 12, outputTokens: 8 }],
		}], 95_000);
		chatService.setUsage(URI.parse('test-chat:/attempt-two'), [{
			kind: 'usage',
			promptTokens: 20,
			completionTokens: 5,
		}], 120_000);

		const comparison = await service.startComparison(startOptions());
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		const comparisonVerdict = verdict('attempt-two', ['attempt-one', 'attempt-two']);
		service.submitVerdict(comparison.id, comparisonVerdict);
		assert.throws(() => service.submitVerdict(comparison.id, comparisonVerdict), /already been submitted/);
		sessionsManagementService.fireChange();

		const completionEvents = telemetryService.events.filter(event => event.name === 'agents/sessionComparisonAttemptCompleted');
		const outcomeEvents = telemetryService.events.filter(event => event.name === 'agents/sessionComparisonModelOutcome');
		const storedComparisons = JSON.parse(storageService.get('sessions.comparisons', StorageScope.APPLICATION) ?? '[]') as Array<{
			participants: Array<{ role: SessionComparisonParticipantRole; completion?: { elapsedMs?: number; tokenCount?: number; tokenCountIsComplete?: boolean } }>;
		}>;
		assert.deepStrictEqual({
			completions: completionEvents.map(event => ({
				attemptIndex: event.data.attemptIndex,
				elapsedMs: event.data.elapsedMs,
				inputTokens: event.data.inputTokens,
				cachedTokens: event.data.cachedTokens,
				outputTokens: event.data.outputTokens,
				tokenCountIsComplete: event.data.tokenCountIsComplete,
			})),
			outcomes: outcomeEvents.map(event => ({
				attemptIndex: event.data.attemptIndex,
				attemptCount: event.data.attemptCount,
				providerId: event.data.providerId,
				agentId: event.data.agentId,
				modelId: event.data.modelId,
				recommended: event.data.recommended,
				judgeProviderId: event.data.judgeProviderId,
				judgeAgentId: event.data.judgeAgentId,
				judgeModelId: event.data.judgeModelId,
			})),
			joinKeysMatch: completionEvents.every(completion => outcomeEvents.some(outcome =>
				outcome.data.comparisonId === completion.data.comparisonId
				&& outcome.data.attemptIndex === completion.data.attemptIndex)),
			completionMetrics: service.getComparison(comparison.id)?.participants
				.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt)
				.map(participant => participant.completion),
			storedCompletionMetrics: storedComparisons[0].participants
				.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt)
				.map(participant => participant.completion),
			eventCount: telemetryService.events.length,
			persistedCompletionCount: JSON.parse(storageService.get('sessions.comparisonAttemptTelemetry', StorageScope.PROFILE) ?? '[]').length,
		}, {
			completions: [
				{ attemptIndex: 0, elapsedMs: 95_000, inputTokens: 30, cachedTokens: 12, outputTokens: 8, tokenCountIsComplete: true },
				{ attemptIndex: 1, elapsedMs: 120_000, inputTokens: 20, cachedTokens: undefined, outputTokens: 5, tokenCountIsComplete: false },
			],
			outcomes: [
				{ attemptIndex: 0, attemptCount: 2, providerId: 'other', agentId: 'type-one', modelId: 'model-one', recommended: false, judgeProviderId: 'other', judgeAgentId: 'judge-type', judgeModelId: 'judge-model' },
				{ attemptIndex: 1, attemptCount: 2, providerId: 'other', agentId: 'type-two', modelId: 'model-two', recommended: true, judgeProviderId: 'other', judgeAgentId: 'judge-type', judgeModelId: 'judge-model' },
			],
			joinKeysMatch: true,
			completionMetrics: [
				{ elapsedMs: 95_000, tokenCount: 38, tokenCountIsComplete: true },
				{ elapsedMs: 120_000, tokenCount: 25, tokenCountIsComplete: false },
			],
			storedCompletionMetrics: [
				{ elapsedMs: 95_000, tokenCount: 38, tokenCountIsComplete: true },
				{ elapsedMs: 120_000, tokenCount: 25, tokenCountIsComplete: false },
			],
			eventCount: 4,
			persistedCompletionCount: 2,
		});
	});

	test('reports first-turn tokens without follow-up usage and distinguishes zero from missing usage', async () => {
		const { service, sessionsManagementService, chatService, telemetryService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		chatService.setUsage(URI.parse('test-chat:/attempt-one'), [{
			kind: 'usage',
			promptTokens: 0,
			completionTokens: 0,
			modelTotals: [{ model: 'model-one', inputTokens: 0, cachedTokens: 0, outputTokens: 0 }],
		}, {
			kind: 'usage',
			promptTokens: 100,
			completionTokens: 50,
			modelTotals: [{ model: 'model-one', inputTokens: 100, cachedTokens: 20, outputTokens: 50 }],
		}], 10);
		chatService.setUsage(URI.parse('test-chat:/attempt-two'), [undefined], 20);

		await service.startComparison({ ...startOptions(), judgeHarness: undefined, synthesisHarness: undefined });
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Error, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);

		assert.deepStrictEqual(telemetryService.events
			.filter(event => event.name === 'agents/sessionComparisonAttemptCompleted')
			.map(event => ({
				attemptIndex: event.data.attemptIndex,
				elapsedMs: event.data.elapsedMs,
				inputTokens: event.data.inputTokens,
				cachedTokens: event.data.cachedTokens,
				outputTokens: event.data.outputTokens,
				tokenCountIsComplete: event.data.tokenCountIsComplete,
			})), [
			{ attemptIndex: 0, elapsedMs: 10, inputTokens: 0, cachedTokens: 0, outputTokens: 0, tokenCountIsComplete: true },
			{ attemptIndex: 1, elapsedMs: 20, inputTokens: undefined, cachedTokens: undefined, outputTokens: undefined, tokenCountIsComplete: false },
		]);
	});

	test('removes remote connection details from comparison model telemetry', async () => {
		const { service, sessionsManagementService, telemetryService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('judge'));
		const remoteType = 'remote-lab.example__4321-copilotcli';
		const base = startOptions();
		const comparison = await service.startComparison({
			...base,
			judgeHarness: { ...base.judgeHarness, sessionTypeId: remoteType, modelId: `${remoteType}:judge-model` },
			attempts: [
				{ ...base.attempts[0], harness: { ...base.attempts[0].harness, sessionTypeId: remoteType, modelId: `${remoteType}:model-one` } },
				{ ...base.attempts[1], harness: { ...base.attempts[1].harness, sessionTypeId: remoteType, modelId: 'another-vendor:model-two' } },
			],
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-two', ['attempt-one', 'attempt-two']));

		assert.deepStrictEqual(telemetryService.events
			.filter(event => event.name === 'agents/sessionComparisonModelOutcome')
			.map(event => ({
				agentId: event.data.agentId,
				modelId: event.data.modelId,
				judgeAgentId: event.data.judgeAgentId,
				judgeModelId: event.data.judgeModelId,
			})), [
			{ agentId: 'copilotcli', modelId: 'model-one', judgeAgentId: 'copilotcli', judgeModelId: 'judge-model' },
			{ agentId: 'copilotcli', modelId: undefined, judgeAgentId: 'copilotcli', judgeModelId: 'judge-model' },
		]);
	});

	test('preserves configured attempt ordinals after a partial launch failure', async () => {
		const { service, sessionsManagementService, chatService, telemetryService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const thirdStatus = observableValue('thirdStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueueError(new Error('provider unavailable'));
		sessionsManagementService.enqueue(stubSession('attempt-three', thirdStatus));
		sessionsManagementService.enqueue(stubSession('judge'));
		chatService.setUsage(URI.parse('test-chat:/attempt-one'), [{ kind: 'usage', promptTokens: 1, completionTokens: 1 }], 10);
		chatService.setUsage(URI.parse('test-chat:/attempt-three'), [{ kind: 'usage', promptTokens: 1, completionTokens: 1 }], 30);
		const options = startOptions();

		const comparison = await service.startComparison({
			...options,
			attempts: [
				options.attempts[0],
				options.attempts[1],
				{
					id: 'attempt-three',
					harness: { providerId: 'provider-three', sessionTypeId: 'type-three', label: 'Three', modelId: 'model-three' },
				},
			],
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		thirdStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-three', ['attempt-one', 'attempt-three']));

		assert.deepStrictEqual({
			launchMetadata: sessionsManagementService.createCalls.slice(0, 3).map(call => call.createOptions?.metadata?.['agentHost/sessionComparison']),
			completionEvents: telemetryService.events
				.filter(event => event.name === 'agents/sessionComparisonAttemptCompleted')
				.map(event => ({ attemptIndex: event.data.attemptIndex, elapsedMs: event.data.elapsedMs })),
			outcomeEvents: telemetryService.events
				.filter(event => event.name === 'agents/sessionComparisonModelOutcome')
				.map(event => ({ attemptIndex: event.data.attemptIndex, attemptCount: event.data.attemptCount, recommended: event.data.recommended })),
		}, {
			launchMetadata: [
				{
					id: hashSessionIdForTelemetry(comparison.id),
					role: 'attempt',
					attemptIndex: 0,
					attemptCount: 3,
				},
				{
					id: hashSessionIdForTelemetry(comparison.id),
					role: 'attempt',
					attemptIndex: 1,
					attemptCount: 3,
				},
				{
					id: hashSessionIdForTelemetry(comparison.id),
					role: 'attempt',
					attemptIndex: 2,
					attemptCount: 3,
				},
			],
			completionEvents: [
				{ attemptIndex: 0, elapsedMs: 10 },
				{ attemptIndex: 2, elapsedMs: 30 },
			],
			outcomeEvents: [
				{ attemptIndex: 0, attemptCount: 3, recommended: false },
				{ attemptIndex: 2, attemptCount: 3, recommended: true },
			],
		});
	});

	test('passes provider-local models to their harnesses', async () => {
		const { service, sessionsManagementService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));

		await service.startComparison({ ...startOptions(), permissionLevel: 'allowedTools' });

		assert.deepStrictEqual(sessionsManagementService.createCalls.map(call => ({
			providerId: call.createOptions?.providerId,
			sessionTypeId: call.createOptions?.sessionTypeId,
			modelId: call.createOptions?.modelId,
			permissionLevel: call.createOptions?.permissionLevel,
			comparison: call.createOptions?.metadata?.['agentHost/sessionComparison'],
		})), [
			{
				providerId: 'provider-one',
				sessionTypeId: 'type-one',
				modelId: 'model-one',
				permissionLevel: 'allowedTools',
				comparison: {
					id: hashSessionIdForTelemetry(service.comparisons.get()[0].id),
					role: 'attempt',
					attemptIndex: 0,
					attemptCount: 2,
				},
			},
			{
				providerId: 'provider-two',
				sessionTypeId: 'type-two',
				modelId: 'model-two',
				permissionLevel: 'allowedTools',
				comparison: {
					id: hashSessionIdForTelemetry(service.comparisons.get()[0].id),
					role: 'attempt',
					attemptIndex: 1,
					attemptCount: 2,
				},
			},
		]);
	});

	test('passes independent reasoning efforts to attempts, Judge, and synthesis', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('judge'));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		const base = startOptions();
		const comparison = await service.startComparison({
			...base,
			judgeHarness: { ...base.judgeHarness, modelConfiguration: { thinkingLevel: 'max' } },
			synthesisHarness: { ...base.synthesisHarness, modelConfiguration: { thinkingLevel: 'medium' } },
			attempts: [
				{ ...base.attempts[0], harness: { ...base.attempts[0].harness, modelConfiguration: { thinkingLevel: 'high' } } },
				{ ...base.attempts[1], harness: { ...base.attempts[1].harness, modelConfiguration: { thinkingLevel: 'xhigh' } } },
			],
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		service.submitVerdict(comparison.id, verdict(attempts[1].id, attempts.map(attempt => attempt.id)));
		await service.synthesize(comparison.id);

		assert.deepStrictEqual(sessionsManagementService.createCalls.map(call => ({
			title: call.options.title,
			modelConfiguration: call.createOptions?.modelConfiguration,
		})), [
			{ title: 'One · High', modelConfiguration: { thinkingLevel: 'high' } },
			{ title: 'Two · Extra High', modelConfiguration: { thinkingLevel: 'xhigh' } },
			{ title: `Judge: ${comparison.title}`, modelConfiguration: { thinkingLevel: 'max' } },
			{ title: `Synthesis: ${comparison.title}`, modelConfiguration: { thinkingLevel: 'medium' } },
		]);
	});

	test('preserves unique attempt identifiers for repeated harness and model configurations', async () => {
		const { service, sessionsManagementService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		const harness = { providerId: 'provider', sessionTypeId: 'type', label: 'Agent', modelId: 'model' };

		const comparison = await service.startComparison({
			workspace: URI.file('/workspace'),
			prompt: 'Implement the feature',
			judgeHarness: harness,
			attempts: [
				{ id: 'first-run', harness },
				{ id: 'second-run', harness },
			],
		});

		assert.deepStrictEqual(comparison.participants
			.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt)
			.map(participant => ({ id: participant.id, harness: participant.harness })), [
			{ id: 'first-run', harness },
			{ id: 'second-run', harness },
		]);
	});

	test('preserves the exact initiating chat independently of participants across reload', async () => {
		const { service, sessionsManagementService, storageService, groupsService, chatService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		const originatingChatResource = URI.parse('test:/evaluator#nested-chat');
		const comparison = await service.startComparison({
			...startOptions(), originatingChatResource, judgeHarness: undefined, synthesisHarness: undefined,
		});
		service.dispose();
		const restored = disposables.add(new SessionComparisonService(sessionsManagementService, groupsService, storageService, new NullLogService(), chatService, new RecordingTelemetryService(), agentsWindowEnvironment));
		assert.deepStrictEqual({
			created: comparison.originatingChatResource?.toString(),
			restored: restored.getComparison(comparison.id)?.originatingChatResource?.toString(),
			legacyParent: restored.getComparison(comparison.id)?.sessionResource,
		}, { created: originatingChatResource.toString(), restored: originatingChatResource.toString(), legacyParent: undefined });
	});

	test('restores persisted URI fields', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			participants: [{
				id: 'attempt',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider', sessionTypeId: 'type', label: 'Harness' },
				sessionResource: 'test:/attempt',
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);

		const { service } = createServices(storageService);
		const comparison = service.getComparison('comparison');
		assert.deepStrictEqual({
			workspace: comparison?.workspace?.toString(),
			session: comparison?.participants[0].sessionResource?.toString(),
		}, {
			workspace: 'file:///workspace',
			session: 'test:/attempt',
		});
	});

	test('freezes attached context references for attempts, Judge, synthesis, and reload', async () => {
		const { service, sessionsManagementService, storageService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('judge'));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		const attachment = {
			kind: 'generic' as const,
			id: 'context',
			name: 'Context',
			value: URI.file('/workspace/spec.md'),
		};

		const comparison = await service.startComparison({ ...startOptions(), attachedContext: [attachment] });
		attachment.value = URI.file('/workspace/changed.md');
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-two', ['attempt-one', 'attempt-two']));
		await service.synthesize(comparison.id);

		const restored = createServices(storageService).service.getComparison(comparison.id);
		assert.deepStrictEqual({
			requests: sessionsManagementService.createCalls.map(call => call.options.attachedContext?.map(entry => entry.id === 'context' ? String(entry.value) : entry.name)),
			stored: service.getComparison(comparison.id)?.attachedContext?.map(entry => String(entry.value)),
			restored: restored?.attachedContext?.map(entry => String(entry.value)),
		}, {
			requests: [
				['file:///workspace/spec.md'],
				['file:///workspace/spec.md'],
				['file:///workspace/spec.md'],
				['file:///workspace/spec.md'],
			],
			stored: ['file:///workspace/spec.md'],
			restored: ['file:///workspace/spec.md'],
		});
	});

	test('uses the persisted permission level for Judge and synthesis sessions after reload', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'comparison-group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			permissionLevel: 'allowedTools',
			judgeHarness: { providerId: 'judge-provider', sessionTypeId: 'judge-type', label: 'Judge', modelId: 'judge-model' },
			synthesisHarness: { providerId: 'provider-two', sessionTypeId: 'type-two', label: 'Two', modelId: 'model-two' },
			participants: [{
				id: 'attempt-one',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-one', sessionTypeId: 'type-one', label: 'One', modelId: 'model-one' },
				sessionResource: 'test:/attempt-one',
			}, {
				id: 'attempt-two',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider-two', sessionTypeId: 'type-two', label: 'Two', modelId: 'model-two' },
				sessionResource: 'test:/attempt-two',
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { service, sessionsManagementService } = createServices(storageService);
		sessionsManagementService.addSession(stubSession('attempt-one', observableValue('firstStatus', SessionStatus.Completed)));
		sessionsManagementService.addSession(stubSession('attempt-two', observableValue('secondStatus', SessionStatus.Completed)));
		sessionsManagementService.enqueue(stubSession('judge'));

		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict('comparison', verdict('attempt-two', ['attempt-one', 'attempt-two']));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		await service.synthesize('comparison');

		assert.deepStrictEqual(sessionsManagementService.createCalls.map(call => ({
			providerId: call.createOptions?.providerId,
			permissionLevel: call.createOptions?.permissionLevel,
		})), [
			{ providerId: 'judge-provider', permissionLevel: 'allowedTools' },
			{ providerId: 'provider-two', permissionLevel: 'allowedTools' },
		]);
	});

	test('uses each persisted permission choice for attempts, Judge, and synthesis', async () => {
		const { service, sessionsManagementService } = createServices();
		const firstStatus = observableValue('firstStatus', SessionStatus.InProgress);
		const secondStatus = observableValue('secondStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one', firstStatus));
		sessionsManagementService.enqueue(stubSession('attempt-two', secondStatus));
		sessionsManagementService.enqueue(stubSession('judge'));

		const options = startOptions();
		const comparison = await service.startComparison({
			...options,
			attempts: [
				{ ...options.attempts[0], harness: { ...options.attempts[0].harness, modeId: 'autopilot', permissionId: 'autoApprove', permissionLabel: 'Allow all' } },
				{ ...options.attempts[1], harness: { ...options.attempts[1].harness, permissionId: 'default', permissionLabel: 'Default Permissions' } },
			],
			judgeHarness: { ...options.judgeHarness, permissionId: 'bypassPermissions', permissionLabel: 'Bypass Permissions' },
			synthesisHarness: { ...options.synthesisHarness, modeId: 'autopilot', permissionId: 'autoApprove', permissionLabel: 'Allow all' },
		});
		firstStatus.set(SessionStatus.Completed, undefined);
		secondStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		await timeout(0);
		service.submitVerdict(comparison.id, verdict('attempt-two', ['attempt-one', 'attempt-two']));
		sessionsManagementService.enqueue(stubSession('synthesis'));
		await service.synthesize(comparison.id);

		assert.deepStrictEqual(sessionsManagementService.createCalls.map(call => ({
			modeId: call.createOptions?.modeId,
			permissionId: call.createOptions?.permissionId,
			permissionLevel: call.createOptions?.permissionLevel,
		})), [
			{ modeId: 'autopilot', permissionId: 'autoApprove', permissionLevel: undefined },
			{ modeId: undefined, permissionId: 'default', permissionLevel: undefined },
			{ modeId: undefined, permissionId: 'bypassPermissions', permissionLevel: undefined },
			{ modeId: 'autopilot', permissionId: 'autoApprove', permissionLevel: undefined },
		]);
	});

	test('restores every comparison participant to its comparison group', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'comparison-group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			participants: [{
				id: 'attempt',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider', sessionTypeId: 'type', label: 'Harness' },
				sessionResource: 'test:/attempt',
			}, {
				id: 'judge',
				role: SessionComparisonParticipantRole.Judge,
				harness: { providerId: 'provider', sessionTypeId: 'type', label: 'Harness' },
				sessionResource: 'test:/judge',
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { sessionsManagementService, groupsService } = createServices(storageService);
		sessionsManagementService.addSession(stubSession('attempt'));
		sessionsManagementService.addSession(stubSession('judge'));

		sessionsManagementService.fireChange();

		assert.deepStrictEqual(groupsService.groupedSessionIds, ['attempt', 'judge']);
	});

	test('archives a persisted comparison when its group is deleted', async () => {
		const { service, sessionsManagementService, groupsService, storageService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		const comparison = await service.startComparison(startOptions());

		groupsService.deleteGroup(comparison.groupId);
		const current = service.getComparison(comparison.id);
		const stored = JSON.parse(storageService.get('sessions.comparisons', StorageScope.APPLICATION) ?? '[]') as Array<{ id: string; archivedAt?: number }>;

		assert.deepStrictEqual({
			comparisonCount: service.comparisons.get().length,
			archived: typeof current?.archivedAt === 'number',
			stored: stored.map(candidate => ({ id: candidate.id, archived: typeof candidate.archivedAt === 'number' })),
		}, {
			comparisonCount: 1,
			archived: true,
			stored: [{ id: comparison.id, archived: true }],
		});
	});

	test('prunes telemetry deduplication keys when comparison history is archived', () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			participants: [],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		storageService.store('sessions.comparisonAttemptTelemetry', JSON.stringify([
			'comparison/attempt-one',
			'removed/attempt-two',
		]), StorageScope.PROFILE, StorageTarget.MACHINE);
		const { groupsService } = createServices(storageService);
		const afterLoad = JSON.parse(storageService.get('sessions.comparisonAttemptTelemetry', StorageScope.PROFILE) ?? '[]');

		groupsService.deleteGroup('group');
		const afterArchive = JSON.parse(storageService.get('sessions.comparisonAttemptTelemetry', StorageScope.PROFILE) ?? '[]');

		assert.deepStrictEqual({ afterLoad, afterArchive }, {
			afterLoad: ['comparison/attempt-one'],
			afterArchive: [],
		});
	});

	test('removes attempt numbers and permission labels from untouched generated session titles', async () => {
		const storageService = disposables.add(new InMemoryStorageService());
		storageService.store('sessions.comparisons', JSON.stringify([{
			id: 'comparison',
			groupId: 'comparison-group',
			title: 'Comparison',
			createdAt: 1,
			workspace: 'file:///workspace',
			prompt: 'Implement',
			participants: [{
				id: 'attempt-one',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider', sessionTypeId: 'type', label: 'Copilot', modelLabel: 'Claude Opus 5' },
				sessionResource: 'test:/attempt-one',
			}, {
				id: 'attempt-two',
				role: SessionComparisonParticipantRole.Attempt,
				harness: { providerId: 'provider', sessionTypeId: 'type', label: 'Copilot', modelLabel: 'Auto', permissionId: 'autoApprove', permissionLabel: 'Allow all' },
				sessionResource: 'test:/attempt-two',
			}],
		}]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { sessionsManagementService } = createServices(storageService);
		sessionsManagementService.addSession({
			...stubSession('attempt-one'),
			title: constObservable('Attempt 1: Copilot · Claude Opus 5'),
		});
		sessionsManagementService.addSession({
			...stubSession('attempt-two'),
			title: constObservable('Copilot · Auto · Allow all'),
		});
		sessionsManagementService.fireChange();
		await timeout(0);

		assert.deepStrictEqual(sessionsManagementService.renameCalls, [
			{
				sessionId: 'attempt-one',
				title: 'Copilot · Claude Opus 5',
			},
			{
				sessionId: 'attempt-two',
				title: 'Copilot · Auto',
			},
		]);
	});

	test('synthesizes only after an explicit request with the configured harness', async () => {
		const { service, sessionsManagementService } = createServices();
		const synthesisStatus = observableValue('synthesisStatus', SessionStatus.InProgress);
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		sessionsManagementService.enqueue(stubSession('synthesis', synthesisStatus));

		const comparison = await service.startComparison(startOptions());
		const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		const baseVerdict = verdict(attempts[1].id, attempts.map(attempt => attempt.id));
		service.submitVerdict(comparison.id, {
			...baseVerdict,
			rationale: {
				comparison: 'The other attempt leaves the failure unresolved.',
				validation: 'Focused tests pass.',
				codeQuality: 'Uses the existing implementation pattern.',
				solution: 'Implements the requested behavior.',
			},
			attempts: baseVerdict.attempts.map((attempt, index) => ({
				...attempt,
				notableDifferences: index === 0
					? ['Keeps the parser API unchanged.', '  ', 'Handles malformed input without throwing.']
					: ['Uses the winning implementation pattern.'],
			})),
		});
		service.setSynthesisPlan(comparison.id, {
			instructions: 'Preserve the public API and add focused tests.',
		});
		let synthesisBeforeCreateReturned: {
			readonly sessionResource: string | undefined;
			readonly plan: ISessionComparisonSynthesisPlan | undefined;
		} | undefined;
		sessionsManagementService.beforeCreateAndSendReturn = () => {
			const current = service.getComparison(comparison.id);
			synthesisBeforeCreateReturned = {
				sessionResource: current?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Synthesis)?.sessionResource?.toString(),
				plan: current?.synthesisPlan,
			};
		};
		assert.strictEqual(sessionsManagementService.createCalls.length, 2);
		await service.synthesize(comparison.id);
		synthesisStatus.set(SessionStatus.Completed, undefined);
		sessionsManagementService.fireChange();
		const current = service.getComparison(comparison.id);
		assert.deepStrictEqual({
			synthesisResource: current?.participants.find(participant => participant.role === SessionComparisonParticipantRole.Synthesis)?.sessionResource?.toString(),
			providerId: sessionsManagementService.createCalls[2].createOptions?.providerId,
			sessionTypeId: sessionsManagementService.createCalls[2].createOptions?.sessionTypeId,
			modelId: sessionsManagementService.createCalls[2].createOptions?.modelId,
			prompt: sessionsManagementService.createCalls[2].options.query,
			plan: current?.synthesisPlan,
			synthesisBeforeCreateReturned,
		}, {
			synthesisResource: 'test:/synthesis',
			providerId: 'synthesis-provider',
			sessionTypeId: 'synthesis-type',
			modelId: 'synthesis-model',
			prompt: `Synthesize the strongest parts of comparison \`${comparison.id}\` into a new implementation.\n\n## Process\n1. Call \`#readAttemptComparison\` exactly once with this comparison ID.\n2. Read implementation code only from the authoritative worktrees in the manifest. If \`changedFilesStatus\` is unavailable, read the Git diff from that worktree.\n3. Treat additional instructions below and in the manifest as explicit user requirements. Reconcile the strongest approaches coherently instead of copying hunks mechanically.\n4. When provided, consider the strong points from other attempts below and incorporate them when they improve the solution without conflicting with user requirements.\n5. Call \`get_session_context\` only with an exact \`sessionContextTarget\` returned by the manifest and only for rationale or validation evidence. Never recover implementation code or paths from a transcript.\n6. Do not inspect another checkout, discover sessions, or guess references. Preserve correct behavior and resolve the Judge's reported conflicts.\n\n## Judge recommendation\nAttempt 2 (Two)\nComparison: The other attempt leaves the failure unresolved.\nValidation: Focused tests pass.\nCode quality: Uses the existing implementation pattern.\nSolution: Implements the requested behavior.\n\n## Strong points from other attempts\n- **Attempt 1 (One)**: Keeps the parser API unchanged.\n- **Attempt 1 (One)**: Handles malformed input without throwing.\n\n## Additional synthesis instructions\nPreserve the public API and add focused tests.\n\n## Completion\n- Run the relevant validation.\n- Respond concisely with **Changes**, **Validation**, and **Remaining issues** sections using bullet points.`,
			plan: {
				instructions: 'Preserve the public API and add focused tests.',
			},
			synthesisBeforeCreateReturned: {
				sessionResource: 'test:/synthesis',
				plan: {
					instructions: 'Preserve the public API and add focused tests.',
				},
			},
		});
	});

	test('bounds strengths included in the synthesis prompt', async () => {
		const { service, sessionsManagementService } = createServices();
		sessionsManagementService.enqueue(stubSession('attempt-one'));
		sessionsManagementService.enqueue(stubSession('attempt-two'));
		sessionsManagementService.enqueue(stubSession('synthesis'));

		const comparison = await service.startComparison(startOptions());
		const attempts = comparison.participants.filter(participant => participant.role === SessionComparisonParticipantRole.Attempt);
		const longStrength = 'x'.repeat(1001);
		const baseVerdict = verdict(attempts[1].id, attempts.map(attempt => attempt.id));
		service.submitVerdict(comparison.id, {
			...baseVerdict,
			attempts: baseVerdict.attempts.map((attempt, index) => ({
				...attempt,
				notableDifferences: index === 0
					? [longStrength, ...Array.from({ length: 33 }, (_, strengthIndex) => `Strength ${strengthIndex}`)]
					: [],
			})),
		});

		await service.synthesize(comparison.id);
		const prompt = sessionsManagementService.createCalls[2].options.query;
		const strengthLines = prompt.split('\n').filter(line => line.startsWith('- **Attempt 1 (One)**:'));
		assert.deepStrictEqual({
			count: strengthLines.length,
			first: strengthLines[0],
			last: strengthLines[strengthLines.length - 1],
			includesFirstExcludedStrength: prompt.includes('Strength 31'),
		}, {
			count: 32,
			first: `- **Attempt 1 (One)**: ${'x'.repeat(1000)}`,
			last: '- **Attempt 1 (One)**: Strength 30',
			includesFirstExcludedStrength: false,
		});
	});

});

class TestSessionsManagementService extends mock<ISessionsManagementService>() implements IDisposable {
	private readonly _onDidChangeSessions = new Emitter<ISessionChangeEvent>();
	override readonly onDidChangeSessions = this._onDidChangeSessions.event;
	private readonly _onDidArchiveSession = new Emitter<ISession>();
	override readonly onDidArchiveSession = this._onDidArchiveSession.event;
	private readonly _onDidDeleteSession = new Emitter<ISession>();
	override readonly onDidDeleteSession = this._onDidDeleteSession.event;
	private readonly _onDidDeleteChat = new Emitter<IChatDeletedEvent>();
	override readonly onDidDeleteChat = this._onDidDeleteChat.event;
	private readonly _onDidMoveChat = new Emitter<IChatMovedEvent>();
	override readonly onDidMoveChat = this._onDidMoveChat.event;
	nestChat: ((chat: IChat, destination: ISession) => void | Promise<void>) | undefined;
	readonly moveAnchors: (IChat | undefined)[] = [];
	private readonly _results: Array<(createOptions?: ICreateNewSessionOptions) => Promise<ISession | undefined>> = [];
	private readonly _sessions = new Map<string, ISession>();
	readonly createCalls: Array<{ folderUri: URI | undefined; options: ISendRequestOptions; createOptions?: ICreateNewSessionOptions; token?: CancellationToken }> = [];
	readonly renameCalls: Array<{ sessionId: string; title: string }> = [];
	readonly cancelledSessionIds: string[] = [];
	readonly deletedSessionIds: string[] = [];
	getSessionCalls = 0;
	cancelError: Error | undefined;
	beforeCreateAndSendReturn: (() => void) | undefined;
	hideCreatedSessionUntilCreateReturns = false;
	private readonly _hiddenCreatedSessions = new Set<string>();

	enqueue(session: ISession): void {
		this.enqueuePromise(Promise.resolve(session));
	}

	enqueuePromise(result: Promise<ISession | undefined>): void {
		this._results.push(async () => result);
	}

	enqueueError(error: Error): void {
		this._results.push(async () => { throw error; });
	}

	/** Publishes a draft through onSessionCreated, then fails the way a rolled-back configure or send does. */
	enqueueRolledBack(draft: ISession, error: Error): void {
		this._results.push(async createOptions => {
			await createOptions?.onSessionCreated?.(draft);
			throw error;
		});
	}

	override async createAndSendNewChatRequest(folderUri: URI, options: NewSessionRequestOptions, createOptions?: ICreateNewSessionOptions, token?: CancellationToken): Promise<ISession | undefined> {
		if (hasKey(options, { kind: true })) {
			throw new Error('Session comparisons must send an immediate request.');
		}
		return this.createAndSendRequest(folderUri, options, createOptions, token);
	}

	override createAndSendQuickChatRequest(options: ISendRequestOptions, createOptions?: ICreateNewSessionOptions, token?: CancellationToken): Promise<ISession | undefined> {
		return this.createAndSendRequest(undefined, options, createOptions, token);
	}

	private async createAndSendRequest(folderUri: URI | undefined, options: ISendRequestOptions, createOptions?: ICreateNewSessionOptions, token?: CancellationToken): Promise<ISession | undefined> {
		this.createCalls.push({ folderUri, options, createOptions, token });
		const result = await this._results.shift()?.(createOptions);
		if (result) {
			this._sessions.set(result.resource.toString(), result);
			if (this.hideCreatedSessionUntilCreateReturns) {
				this._hiddenCreatedSessions.add(result.resource.toString());
			}
			createOptions?.onSessionCreated?.(result);
			const beforeCreateAndSendReturn = this.beforeCreateAndSendReturn;
			this.beforeCreateAndSendReturn = undefined;
			beforeCreateAndSendReturn?.();
			this._hiddenCreatedSessions.delete(result.resource.toString());
		}
		return result;
	}

	override getSession(resource: URI): ISession | undefined {
		this.getSessionCalls++;
		if (this._hiddenCreatedSessions.has(resource.toString())) {
			return undefined;
		}
		return this._sessions.get(resource.toString());
	}

	addSession(session: ISession): void {
		this._sessions.set(session.resource.toString(), session);
	}

	removeSession(session: ISession): void {
		this._sessions.delete(session.resource.toString());
	}

	override async renameSession(session: ISession, title: string): Promise<void> {
		this.renameCalls.push({ sessionId: session.sessionId, title });
	}

	override canMoveSessionUnder(session: ISession): boolean {
		return !!this.nestChat && session.chats.get().filter(chat => chat.origin?.kind !== ChatOriginKind.Tool).length === 1;
	}

	override async moveSessionUnder(session: ISession, destination: ISession, after?: IChat): Promise<void> {
		this.moveAnchors.push(after);
		const from = session.mainChat.get().resource;
		const to = destination.mainChat.get().resource.with({ fragment: session.sessionId });
		await this.nestChat?.({ ...session.mainChat.get(), resource: to, harness: session.harness }, destination);
		this.removeSession(session);
		this.fireChange({ added: [], removed: [session], changed: [destination] });
		this._onDidMoveChat.fire({ from: { session, chat: from }, to: { session: destination, chat: to } });
	}

	override async cancelCurrentRequest(session: ISession): Promise<void> {
		this.cancelledSessionIds.push(session.sessionId);
		if (this.cancelError) {
			throw this.cancelError;
		}
	}

	override async deleteSession(session: ISession): Promise<void> {
		this.deletedSessionIds.push(session.sessionId);
		this._sessions.delete(session.resource.toString());
		this._onDidDeleteSession.fire(session);
	}

	override async deleteChat(session: ISession, chatResource: URI): Promise<boolean> {
		this._onDidDeleteChat.fire({ session, sessionResource: session.resource, chatResource });
		return true;
	}

	fireChange(event: ISessionChangeEvent = { added: [], removed: [], changed: [...this._sessions.values()] }): void {
		this._onDidChangeSessions.fire(event);
	}

	fireArchive(session: ISession): void {
		this._onDidArchiveSession.fire(session);
	}

	fireMove(event: IChatMovedEvent): void {
		this._onDidMoveChat.fire(event);
	}

	dispose(): void {
		this._onDidChangeSessions.dispose();
		this._onDidArchiveSession.dispose();
		this._onDidDeleteSession.dispose();
		this._onDidDeleteChat.dispose();
		this._onDidMoveChat.dispose();
	}
}

class TestChatService extends mock<IChatService>() {
	private readonly _responses = new Map<string, readonly { usage: IChatUsage | undefined; elapsedMs?: number }[]>();
	readonly releasedModels: string[] = [];
	readonly acquiredModels: IChatModel[] = [];
	readonly requestInProgress = observableValue('requestInProgress', true);

	setUsage(resource: URI, usages: readonly (IChatUsage | undefined)[], firstTurnElapsedMs?: number): void {
		this._responses.set(resource.toString(), usages.map((usage, index) => ({
			usage,
			elapsedMs: index === 0 ? firstTurnElapsedMs : undefined,
		})));
	}

	override getSession(resource: URI): IChatModel | undefined {
		const responses = this._responses.get(resource.toString());
		return responses ? upcastPartial<IChatModel>({
			sessionResource: resource,
			requestInProgress: this.requestInProgress,
			getRequests: () => (this._responses.get(resource.toString()) ?? []).map(response => upcastPartial<IChatRequestModel>({
				response: upcastPartial<IChatResponseModel>(response),
			})),
		}) : undefined;
	}

	override acquireExistingSession(resource: URI): IChatModelReference | undefined {
		const object = this.getSession(resource);
		if (object) {
			this.acquiredModels.push(object);
		}
		return object ? Object.assign(toDisposable(() => this.releasedModels.push(resource.toString())), { object }) : undefined;
	}
}

class RecordingTelemetryService extends NullTelemetryServiceShape {
	readonly events: Array<{ name: string; data: Record<string, unknown> }> = [];

	override publicLog2(eventName?: string, data?: Record<string, unknown>): void {
		if (eventName) {
			this.events.push({ name: eventName, data: data ?? {} });
		}
	}
}

function stubSession(
	sessionId: string,
	status = observableValue(`${sessionId}Status`, SessionStatus.InProgress),
	timing?: { readonly createdAt: Date; readonly updatedAt: Date },
	isArchived = constObservable(false),
): ISession {
	const chat = {
		resource: URI.parse(`test-chat:/${sessionId}`),
		createdAt: timing?.createdAt ?? new Date(),
		workspace: constObservable(undefined),
		title: constObservable(sessionId),
		updatedAt: constObservable(timing?.updatedAt ?? new Date()),
		status,
		changes: constObservable([]),
		changesets: constObservable([]),
		checkpoints: constObservable(undefined),
		modelId: constObservable(undefined),
		modelSource: constObservable(undefined),
		mode: constObservable(undefined),
		isArchived,
		isRead: constObservable(true),
		interactivity: constObservable(ChatInteractivity.Full),
		description: constObservable(undefined),
		lastTurnEnd: constObservable(undefined),
	} satisfies IChat;
	return {
		sessionId,
		resource: URI.parse(`test:/${sessionId}`),
		providerId: 'provider',
		sessionType: 'type',
		harness: 'copilot',
		environment: 'local',
		application: constObservable({ id: 'vscode', label: 'VS Code' }),
		icon: Codicon.vm,
		createdAt: timing?.createdAt ?? new Date(),
		workspace: constObservable(undefined),
		title: constObservable(sessionId),
		updatedAt: constObservable(timing?.updatedAt ?? new Date()),
		status,
		modelId: constObservable(undefined),
		mode: constObservable(undefined),
		loading: constObservable(false),
		isArchived,
		isRead: constObservable(true),
		description: constObservable(undefined),
		lastTurnEnd: constObservable(undefined),
		chats: constObservable([chat]),
		mainChat: constObservable(chat),
		capabilities: constObservable({ supportsMultipleChats: false }),
	};
}

function startOptions() {
	return {
		workspace: URI.file('/workspace'),
		prompt: 'Implement the feature',
		judgeHarness: { providerId: 'judge-provider', sessionTypeId: 'judge-type', label: 'Judge', modelId: 'judge-model' },
		synthesisHarness: { providerId: 'synthesis-provider', sessionTypeId: 'synthesis-type', label: 'Synthesizer', modelId: 'synthesis-model' },
		attempts: [
			{
				id: 'attempt-one',
				harness: { providerId: 'provider-one', sessionTypeId: 'type-one', label: 'One', modelId: 'model-one' },
			},
			{
				id: 'attempt-two',
				harness: { providerId: 'provider-two', sessionTypeId: 'type-two', label: 'Two', modelId: 'model-two' },
			},
		],
	};
}

function verdict(recommendedParticipantId: string, participantIds: readonly string[]): ISessionComparisonVerdict {
	return {
		recommendedParticipantId,
		explanation: 'Attempt two is stronger.',
		conflicts: [],
		attempts: participantIds.map(participantId => ({
			participantId,
			summary: 'Summary',
			validation: {
				tests: { state: SessionComparisonValidationState.Passed, source: SessionComparisonValidationSource.JudgeRun },
				build: { state: SessionComparisonValidationState.Passed, source: SessionComparisonValidationSource.JudgeRun },
				lint: { state: SessionComparisonValidationState.Passed, source: SessionComparisonValidationSource.JudgeRun },
				diagnostics: { state: SessionComparisonValidationState.Passed, source: SessionComparisonValidationSource.JudgeRun },
			},
			unresolvedIssues: [],
			notableDifferences: [],
		})),
	};
}
