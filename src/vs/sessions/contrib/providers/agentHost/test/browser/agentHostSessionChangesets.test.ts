/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ActionRunner } from '../../../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { IReference, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { isLinux } from '../../../../../../base/common/platform.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { NullActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { MenuService } from '../../../../../../platform/actions/common/menuService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { MockKeybindingService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { AGENT_HOST_SYNC_CHANGESET_OPERATION_ID } from '../../../../../../platform/agentHost/common/agentHostChangesetOperationService.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { type AgentHostUriMapper, createAgentHostResourceUriMapper, fromAgentHostUri, toAgentHostContentUri, toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { AGENT_MERGE_CHANGESET_ID, buildCompareTurnsChangesetUriTemplate, buildTurnChangesetUri, buildUncommittedChangesetUri, ChangesetKind } from '../../../../../../platform/agentHost/common/changesetUri.js';
import { createBaseBranchCandidatesResult, createSetBaseBranchMeta, LIST_BASE_BRANCHES_OPERATION_ID, SET_BASE_BRANCH_OPERATION_ID } from '../../../../../../platform/agentHost/common/meta/agentBaseBranchOperationMeta.js';
import { toAgentMergeMessageMeta } from '../../../../../../platform/agentHost/common/meta/agentMergeMessageMeta.js';
import { createPullRequestDetailsResult, createPullRequestOperationMeta, IPullRequestDetails, PREPARE_PULL_REQUEST_OPERATION_ID } from '../../../../../../platform/agentHost/common/meta/agentPullRequestOperationMeta.js';
import { ChatStateSubscription, IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../../../../../../platform/agentHost/common/state/protocol/channels-changeset/commands.js';
import { ChangesetOperationScope, ChangesetOperationStatus, type ChangesetFile } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ActionType, type ChatAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { buildChatUri, buildDefaultChatUri, createChatState, ChangesetStatus, MessageKind, ResponsePartKind, SessionLifecycle, SessionStatus, StateComponents, ToolResultContentType, TurnState, type Changeset, type ChangesetState, type ChatState, type ChatSummary, type ComponentToState, type SessionState, type Turn } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { chatToolCallComplete, chatToolCallReady, chatToolCallStart, chatTurnComplete, chatTurnStarted } from '../../../../../../platform/agentHost/test/common/chatActionBuilders.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService, NotificationMessage } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { CommandsRegistry, ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IsSessionsWindowContext } from '../../../../../../workbench/common/contextkeys.js';
import { ChatContextKeys } from '../../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { TestStorageService } from '../../../../../../workbench/test/common/workbenchTestServices.js';
import { Menus } from '../../../../../../workbench/contrib/sessions/browser/menus.js';
import { SessionActiveChatResourceContext, SessionIdContext } from '../../../../../../workbench/contrib/sessions/common/contextkeys.js';
import { IChat, ISessionChangeset, ISessionFileChange, ISessionFolder, ISessionGitRepository, ISessionTurnFileChange, ISessionWorkspace, SESSION_CHANGES_CHANGESET_ID, SessionChangesetOperationStatus } from '../../../../../../workbench/services/sessions/common/session.js';
import { ISessionHost, SessionHostKind } from '../../../../../../workbench/services/sessions/browser/sessionHost.js';
import { SessionInputPickerVisibility } from '../../../../../../workbench/contrib/sessions/common/sessionPickerVisibility.js';
import { ISessionsPartService } from '../../../../../../workbench/services/sessions/browser/sessionsPartService.js';
import { ISessionsService } from '../../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ITestSessionWithChat, testGridPanes } from '../../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ISessionsManagementService } from '../../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionSyncChangesActionViewItem, SessionSyncChangesContribution } from '../../../../changes/browser/sessionSyncChanges.js';
import { isSessionPullRequestOperation } from '../../../../../../workbench/contrib/sessions/common/pullRequestCreation.js';
import { createChangesets, createChatChangesets, createChatCurrentTurnChangesObservable, filterChangesToPrimaryWorkingDirectory, IAgentHostChangeset } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostSessionChangesets.js';
import { createSessionOutputObs } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostSessionFiles.js';
import { IAgentHostAdapterOptions } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/baseAgentHostSessionsProvider.js';
import { changesetFileToChange } from '../../../../../../workbench/contrib/sessions/providers/agentHost/browser/agentHostDiffs.js';
import { requireMintedTestChatOwner } from '../../../../../../platform/agentHost/test/common/mintedChatUri.js';
import { IChatWidgetService } from '../../../../../../workbench/contrib/chat/browser/chat.js';
import { IChatSessionFileChange2, isIChatSessionFileChange2 } from '../../../../../../workbench/common/chatSessionFileChange.js';

suite('AgentHostSessionChangesets', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	for (const kind of ['create', 'edit', 'delete', 'rename'] as const) {
		test(`preserves file labels and opaque snapshot addresses for ${kind} changes`, () => {
			const beforeFile = kind === 'create' ? undefined : URI.file('/repo/original.ts');
			const afterFile = kind === 'delete' ? undefined : URI.file(kind === 'rename' ? '/repo/renamed.ts' : '/repo/original.ts');
			const beforeContent = URI.parse('opaque-content://store/a1?revision=1');
			const afterContent = URI.parse('opaque-content://store/b2?revision=2');
			const file: ChangesetFile = {
				id: 'changed-file',
				edit: {
					before: beforeFile && { uri: beforeFile.toString(), content: { uri: beforeContent.toString() } },
					after: afterFile && { uri: afterFile.toString(), content: { uri: afterContent.toString() } },
				},
			};
			const mapUri: AgentHostUriMapper = (uri, options) => options?.contentRef
				? toAgentHostContentUri(uri, 'remote', options.fileUri)
				: toAgentHostUri(uri, 'remote');
			const change = changesetFileToChange(file, mapUri, true)!;

			assert.deepStrictEqual({
				file: change.uri.path,
				before: change.originalUri?.path,
				after: change.modifiedUri?.path,
				beforeContent: change.originalUri && fromAgentHostUri(change.originalUri).toString(),
				afterContent: change.modifiedUri && fromAgentHostUri(change.modifiedUri).toString(),
			}, {
				file: (afterFile ?? beforeFile)!.path,
				before: beforeFile?.path,
				after: afterFile?.path,
				beforeContent: beforeFile && beforeContent.toString(),
				afterContent: afterFile && afterContent.toString(),
			});
		});
	}

	// Fixtures mirror what `changesetFileToChange` produces: an
	// `IChatSessionFileChange2` whose `uri` always identifies the file (even for
	// deletions, where `modifiedUri` is absent).
	function makeChange(uri: string, modifiedUri: string | undefined = uri): ISessionFileChange {
		return {
			uri: URI.parse(uri),
			modifiedUri: modifiedUri === undefined ? undefined : URI.parse(modifiedUri),
			originalUri: undefined,
			insertions: 1,
			deletions: 0,
		} satisfies IChatSessionFileChange2;
	}

	// A deletion genuinely omits `modifiedUri` (the file no longer exists), so it
	// is identified solely by `uri`. `makeChange(uri, undefined)` cannot express
	// this because the `= uri` default fires for an `undefined` argument.
	function makeDeletion(uri: string): ISessionFileChange {
		return {
			uri: URI.parse(uri),
			modifiedUri: undefined,
			originalUri: URI.parse(uri),
			insertions: 0,
			deletions: 1,
		} satisfies IChatSessionFileChange2;
	}

	function uris(changes: readonly ISessionFileChange[]): string[] {
		return changes.map(change => (change as IChatSessionFileChange2).uri.toString());
	}

	function createMutableSubscription<T>(initialValue: T): { readonly object: IAgentSubscription<T>; set(value: T): void } {
		let value = initialValue;
		const onDidChange = disposables.add(new Emitter<T>());
		return {
			object: {
				get value() { return value; },
				get verifiedValue() { return value; },
				onDidChange: onDidChange.event,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			},
			set: newValue => {
				value = newValue;
				onDidChange.fire(newValue);
			},
		};
	}

	suite('changeset snapshots', () => {
		const cachedFiles: ChangesetState['files'] = [{
			id: 'file:///repo/a.ts',
			edit: {
				after: { uri: 'file:///repo/a.ts', content: { uri: 'file:///repo/a.ts' } },
				diff: { added: 57, removed: 45 },
			},
		}];

		function createHarness(
			changeKind = ChangesetKind.Branch,
			streamingChanges?: IObservable<readonly ISessionTurnFileChange[] | undefined>,
			changes?: IObservable<readonly ISessionFileChange[] | undefined>,
		) {
			const isActiveSession = observableValue('isActiveSession', false);
			const subscription = createMutableSubscription<ChangesetState | undefined>(undefined);
			let acquired = 0;
			let released = 0;
			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
					acquired++;
					return {
						object: subscription.object as IAgentSubscription<ComponentToState[T]>,
						dispose: () => released++,
					};
				}
			}();
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const changeset = createChangesets(URI.parse('ahp-session:/session-1'), {
				icon: Codicon.copilot,
				environment: 'local',
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => connection,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
				mapDiffUri: (resource, options) => options?.contentRef ? resource.with({ scheme: 'readonly-content' }) : resource,
			}, isActiveSession, [{
				label: 'Changes',
				changeKind,
				uriTemplate: `changeset/${changeKind}`,
				changes,
				streamingChanges: streamingChanges
					? derived(reader => {
						const value = streamingChanges.read(reader);
						return value === undefined ? undefined : { id: 'turn', changes: value };
					})
					: undefined,
			}])[0];
			disposables.add(autorun(reader => changeset.changes.read(reader)));

			return {
				isActiveSession,
				subscription,
				snapshot: () => ({
					changes: changeset.changes.get().map(change => ({ insertions: change.insertions, deletions: change.deletions })),
					loading: changeset.isLoadingChanges.get(),
					acquired,
					released,
				}),
				modifiedUris: () => changeset.changes.get().map(change => change.modifiedUri?.toString()),
				changes: () => changeset.changes.get(),
			};
		}

		test('uses a computing snapshot after being observed while inactive', () => {
			const { isActiveSession, subscription, snapshot } = createHarness();
			isActiveSession.set(true, undefined);
			subscription.set({ status: ChangesetStatus.Computing, files: cachedFiles });

			assert.deepStrictEqual(snapshot(), {
				changes: [{ insertions: 57, deletions: 45 }], loading: true, acquired: 1, released: 0,
			});
		});

		test('uses a cached snapshot when returning to a session without retaining its subscription', () => {
			const { isActiveSession, subscription, snapshot } = createHarness();
			isActiveSession.set(true, undefined);
			subscription.set({ status: ChangesetStatus.Ready, files: cachedFiles });
			isActiveSession.set(false, undefined);
			const inactive = snapshot();
			subscription.set(undefined);
			isActiveSession.set(true, undefined);
			subscription.set({ status: ChangesetStatus.Computing, files: cachedFiles });

			assert.deepStrictEqual({ inactive, reactivated: snapshot() }, {
				inactive: { changes: [], loading: false, acquired: 1, released: 1 },
				reactivated: { changes: [{ insertions: 57, deletions: 45 }], loading: true, acquired: 2, released: 1 },
			});
		});

		test('uses every available snapshot and keeps the cache while waiting for a snapshot', () => {
			const { isActiveSession, subscription, snapshot } = createHarness();
			isActiveSession.set(true, undefined);
			subscription.set({ status: ChangesetStatus.Ready, files: [] });
			subscription.set({ status: ChangesetStatus.Computing, files: cachedFiles });
			const populated = snapshot();
			subscription.set(undefined);
			const pending = snapshot();
			subscription.set({ status: ChangesetStatus.Computing, files: [] });
			const empty = snapshot();
			subscription.set({ status: ChangesetStatus.Ready, files: [] });

			assert.deepStrictEqual({ populated, pending, empty, ready: snapshot() }, {
				populated: { changes: [{ insertions: 57, deletions: 45 }], loading: true, acquired: 1, released: 0 },
				pending: { changes: [{ insertions: 57, deletions: 45 }], loading: true, acquired: 1, released: 0 },
				empty: { changes: [], loading: true, acquired: 1, released: 0 },
				ready: { changes: [], loading: false, acquired: 1, released: 0 },
			});
		});

		test('uses cached recomputing files when switching to a restored session', () => {
			const restoredChanges = observableValue<readonly ISessionFileChange[] | undefined>('restoredChanges', []);
			const harness = createHarness(ChangesetKind.Branch, undefined, restoredChanges);
			harness.isActiveSession.set(true, undefined);
			restoredChanges.set(undefined, undefined);
			harness.subscription.set({ status: ChangesetStatus.Computing, files: [] });
			const computing = harness.snapshot();
			harness.subscription.set({ status: ChangesetStatus.Recomputing, files: cachedFiles });
			const recomputing = harness.snapshot();
			harness.subscription.set({ status: ChangesetStatus.Ready, files: cachedFiles });

			assert.deepStrictEqual({ computing, recomputing, ready: harness.snapshot() }, {
				computing: { changes: [], loading: false, acquired: 1, released: 0 },
				recomputing: { changes: [{ insertions: 57, deletions: 45 }], loading: false, acquired: 1, released: 0 },
				ready: { changes: [{ insertions: 57, deletions: 45 }], loading: false, acquired: 1, released: 0 },
			});
		});

		test('uses active turn edits while Branch Changes computes, then switches to the authoritative snapshot', () => {
			const streamingChanges = observableValue<readonly ISessionTurnFileChange[] | undefined>('streamingChanges', []);
			const harness = createHarness(ChangesetKind.Branch, streamingChanges);
			harness.isActiveSession.set(true, undefined);
			harness.subscription.set({ status: ChangesetStatus.Computing, files: [] });
			const computing = harness.snapshot();
			streamingChanges.set([{
				uri: URI.file('/repo/live.ts'),
				originalUri: URI.parse('readonly-content:/before/live.ts'),
				modifiedUri: URI.file('/repo/live.ts'),
				insertions: 2,
				deletions: 1,
				isOutsideWorkspace: false,
			}], undefined);
			const streaming = harness.snapshot();
			streamingChanges.set([], undefined);
			const cleared = harness.snapshot();
			streamingChanges.set(undefined, undefined);
			const retained = harness.snapshot();
			harness.subscription.set({ status: ChangesetStatus.Ready, files: cachedFiles });

			assert.deepStrictEqual({ computing, streaming, cleared, retained, ready: harness.snapshot() }, {
				computing: { changes: [], loading: true, acquired: 1, released: 0 },
				streaming: { changes: [{ insertions: 2, deletions: 1 }], loading: false, acquired: 1, released: 0 },
				cleared: { changes: [], loading: false, acquired: 1, released: 0 },
				retained: { changes: [], loading: false, acquired: 1, released: 0 },
				ready: { changes: [{ insertions: 57, deletions: 45 }], loading: false, acquired: 1, released: 0 },
			});
		});

		test('uses edit-tracking snapshots for Session and Chat Changes but keeps Branch Changes editable', () => {
			const branch = createHarness(ChangesetKind.Branch);
			const session = createHarness(ChangesetKind.Session);
			const files: ChangesetState['files'] = [{
				id: 'file:///repo/a.ts',
				edit: {
					before: { uri: 'file:///repo/a.ts', content: { uri: 'session-db:///before/a.ts' } },
					after: { uri: 'file:///repo/a.ts', content: { uri: 'session-db:///after/a.ts' } },
				},
			}];

			for (const harness of [branch, session]) {
				harness.isActiveSession.set(true, undefined);
				harness.subscription.set({ status: ChangesetStatus.Ready, files });
			}

			assert.deepStrictEqual({
				branch: branch.modifiedUris(),
				sessionOrChat: session.modifiedUris(),
			}, {
				branch: ['file:///repo/a.ts'],
				sessionOrChat: ['readonly-content:/after/a.ts'],
			});
		});

		test('uses the cached recomputing snapshot after active turn streaming ends', () => {
			const streamingChanges = observableValue<readonly ISessionTurnFileChange[] | undefined>('streamingChanges', undefined);
			const harness = createHarness(ChangesetKind.Session, streamingChanges);
			const changesetFile = (afterAuthority: string, added: number, removed: number): ChangesetFile => ({
				id: 'file:///repo/a.ts',
				edit: {
					before: { uri: 'file:///repo/a.ts', content: { uri: 'session-db://baseline/a.ts' } },
					after: { uri: 'file:///repo/a.ts', content: { uri: `session-db://${afterAuthority}/a.ts` } },
					diff: { added, removed },
				},
			});
			const describe = () => harness.changes().map(change => ({
				uri: isIChatSessionFileChange2(change) ? change.uri.toString() : undefined,
				original: change.originalUri?.toString(),
				modified: change.modifiedUri?.toString(),
				insertions: change.insertions,
				deletions: change.deletions,
			}));

			harness.isActiveSession.set(true, undefined);
			harness.subscription.set({ status: ChangesetStatus.Ready, files: [changesetFile('before-stream', 5, 2)] });
			streamingChanges.set([{
				uri: URI.file('/repo/a.ts'),
				originalUri: URI.parse('readonly-content://turn-before/repo/a.ts'),
				modifiedUri: URI.parse('readonly-content://live/repo/a.ts'),
				insertions: 2,
				deletions: 1,
				isOutsideWorkspace: false,
			} satisfies ISessionTurnFileChange], undefined);
			const streaming = describe();
			streamingChanges.set(undefined, undefined);
			harness.subscription.set({ status: ChangesetStatus.Recomputing, files: [changesetFile('before-stream', 5, 2)] });
			const recomputing = describe();
			harness.subscription.set({ status: ChangesetStatus.Ready, files: [changesetFile('final', 7, 3)] });

			assert.deepStrictEqual({
				streaming,
				recomputing,
				ready: describe(),
			}, {
				streaming: [{
					uri: 'file:///repo/a.ts',
					original: 'readonly-content://baseline/a.ts',
					modified: 'readonly-content://live/repo/a.ts',
					insertions: 5,
					deletions: 2,
				}],
				recomputing: [{
					uri: 'file:///repo/a.ts',
					original: 'readonly-content://baseline/a.ts',
					modified: 'readonly-content://before-stream/a.ts',
					insertions: 5,
					deletions: 2,
				}],
				ready: [{
					uri: 'file:///repo/a.ts',
					original: 'readonly-content://baseline/a.ts',
					modified: 'readonly-content://final/a.ts',
					insertions: 7,
					deletions: 3,
				}],
			});
		});

		test('streaming Session Changes removes session-created files deleted in the active turn', () => {
			const streamingChanges = observableValue<readonly ISessionTurnFileChange[] | undefined>('streamingChanges', undefined);
			const harness = createHarness(ChangesetKind.Session, streamingChanges);
			harness.isActiveSession.set(true, undefined);
			harness.subscription.set({
				status: ChangesetStatus.Ready,
				files: [{
					id: 'file:///repo/created.ts',
					edit: {
						after: { uri: 'file:///repo/created.ts', content: { uri: 'session-db://created/created.ts' } },
					},
				}],
			});
			streamingChanges.set([{
				uri: URI.file('/repo/created.ts'),
				originalUri: URI.parse('readonly-content:/before-delete/created.ts'),
				modifiedUri: undefined,
				insertions: 0,
				deletions: 3,
				isOutsideWorkspace: false,
			}, {
				uri: URI.file('/repo/new.ts'),
				originalUri: undefined,
				modifiedUri: URI.parse('readonly-content:/after/new.ts'),
				insertions: 4,
				deletions: 0,
				isOutsideWorkspace: false,
			}] satisfies readonly ISessionTurnFileChange[], undefined);

			assert.deepStrictEqual(harness.changes().map(change => ({
				uri: isIChatSessionFileChange2(change) ? change.uri.toString() : undefined,
				original: change.originalUri?.toString(),
				modified: change.modifiedUri?.toString(),
			})), [{
				uri: 'file:///repo/new.ts',
				original: undefined,
				modified: 'readonly-content:/after/new.ts',
			}]);
		});

		test('streaming Session Changes replaces a cumulative source path when the active turn renames it', () => {
			const streamingChanges = observableValue<readonly ISessionTurnFileChange[] | undefined>('streamingChanges', undefined);
			const harness = createHarness(ChangesetKind.Session, streamingChanges);
			harness.isActiveSession.set(true, undefined);
			harness.subscription.set({
				status: ChangesetStatus.Ready,
				files: [{
					id: 'file:///repo/old.ts',
					edit: {
						before: { uri: 'file:///repo/old.ts', content: { uri: 'session-db://baseline/old.ts' } },
						after: { uri: 'file:///repo/old.ts', content: { uri: 'session-db://previous/old.ts' } },
						diff: { added: 3, removed: 1 },
					},
				}],
			});
			streamingChanges.set([{
				uri: URI.file('/repo/new.ts'),
				renamedFromUri: URI.file('/repo/old.ts'),
				originalUri: URI.parse('readonly-content:/turn-before/old.ts'),
				modifiedUri: URI.parse('readonly-content:/turn-after/new.ts'),
				insertions: 1,
				deletions: 1,
				isOutsideWorkspace: false,
			} satisfies ISessionTurnFileChange], undefined);

			assert.deepStrictEqual(harness.changes().map(change => ({
				uri: isIChatSessionFileChange2(change) ? change.uri.toString() : undefined,
				original: change.originalUri?.toString(),
				modified: change.modifiedUri?.toString(),
			})), [{
				uri: 'file:///repo/new.ts',
				original: 'readonly-content://baseline/old.ts',
				modified: 'readonly-content:/turn-after/new.ts',
			}]);
		});
	});

	suite('filterChangesToPrimaryWorkingDirectory', () => {
		test('(a) multi-root: keeps only changes under the primary working directory', () => {
			const changes = [
				makeChange('file:///repo/primary/src/a.ts'),
				makeChange('file:///repo/primary/deep/nested/b.ts'),
				makeChange('file:///repo/other/c.ts'),
			];

			const result = filterChangesToPrimaryWorkingDirectory(changes, ['file:///repo/primary', 'file:///repo/other']);

			assert.deepStrictEqual(uris(result), [
				'file:///repo/primary/src/a.ts',
				'file:///repo/primary/deep/nested/b.ts',
			]);
		});

		test('(b) single-root: returns the input list unchanged (same reference)', () => {
			const changes = [
				makeChange('file:///repo/primary/a.ts'),
				makeChange('file:///repo/other/b.ts'),
			];

			assert.strictEqual(filterChangesToPrimaryWorkingDirectory(changes, ['file:///repo/primary']), changes);
		});

		test('(b) undefined working directories: returns the input list unchanged', () => {
			const changes = [makeChange('file:///repo/primary/a.ts')];

			assert.strictEqual(filterChangesToPrimaryWorkingDirectory(changes, undefined), changes);
		});

		test('(b) empty working directories: returns the input list unchanged', () => {
			const changes = [makeChange('file:///repo/primary/a.ts')];

			assert.strictEqual(filterChangesToPrimaryWorkingDirectory(changes, []), changes);
		});

		test('(c) boundary: a change exactly at the primary directory is kept; a sibling with a shared prefix is excluded', () => {
			const changes = [
				makeChange('file:///repo/primary'),
				makeChange('file:///repo/primary/x.ts'),
				makeChange('file:///repo/primary-sibling/y.ts'),
			];

			const result = filterChangesToPrimaryWorkingDirectory(changes, ['file:///repo/primary', 'file:///repo/second']);

			assert.deepStrictEqual(uris(result), [
				'file:///repo/primary',
				'file:///repo/primary/x.ts',
			]);
		});

		test('deletions (no modifiedUri) are classified by their file uri', () => {
			const changes = [
				makeDeletion('file:///repo/primary/gone.ts'),
				makeDeletion('file:///repo/other/gone.ts'),
			];

			// Guard the fixture itself: a real deletion must omit `modifiedUri`.
			assert.strictEqual((changes[0] as IChatSessionFileChange2).modifiedUri, undefined);

			const result = filterChangesToPrimaryWorkingDirectory(changes, ['file:///repo/primary', 'file:///repo/other']);

			assert.deepStrictEqual(uris(result), ['file:///repo/primary/gone.ts']);
		});

		test('compares mapped (agent-host) changes by their preserved file path', () => {
			// Simulates a remote provider: changes have already been mapped
			// (`file:` -> `agent-host:`) while the working directories remain the
			// host's raw `file:` URIs. The path is preserved through the mapping, so
			// the in-scope change still matches without any mapper being threaded in.
			const changes = [
				makeChange('agent-host://server/repo/primary/a.ts'),
				makeChange('agent-host://server/repo/other/b.ts'),
			];

			const result = filterChangesToPrimaryWorkingDirectory(changes, ['file:///repo/primary', 'file:///repo/other']);

			assert.deepStrictEqual(uris(result), ['agent-host://server/repo/primary/a.ts']);
		});

		test('case-differing sibling roots are not conflated (file-path case semantics)', () => {
			// A change under `/repo/app` must NOT be treated as under the primary
			// `/repo/App`. Comparing on the `file:` scheme keeps platform case
			// semantics rather than the case-insensitive bias applied to non-`file:`
			// schemes. (Assertion holds on case-sensitive platforms.)
			if (isLinux) {
				const changes = [makeChange('agent-host://server/repo/app/x.ts')];

				const result = filterChangesToPrimaryWorkingDirectory(changes, ['file:///repo/App', 'file:///repo/other']);

				assert.deepStrictEqual(uris(result), []);
			}
		});
	});

	suite('createChangesets default selection', () => {
		const sessionUri = URI.parse('ahp-session:/session-1');

		/** Kinds whose advertised template carries RFC 6570 variables. */
		const TEMPLATED_KINDS: Record<string, string> = {
			turn: 'changeset/turn/{turnId}',
			'compare-turns': 'changeset/compare-turns/{originalTurnId}/{modifiedTurnId}',
		};

		function entry(changeKind: string): IAgentHostChangeset {
			return {
				label: changeKind,
				changeKind,
				uriTemplate: TEMPLATED_KINDS[changeKind] ?? `changeset/${changeKind}`,
			};
		}

		/** Each surviving changeset as `<changeKind>`, with `*` marking the default. */
		function selectDefault(changeKinds: readonly string[], defaultChangesetKind?: IAgentHostAdapterOptions['defaultChangesetKind']): string[] {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });

			const options: IAgentHostAdapterOptions = {
				environment: 'local',
				icon: Codicon.copilot,
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => undefined,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
				defaultChangesetKind,
			};

			return createChangesets(sessionUri, options, constObservable(false), changeKinds.map(entry), URI.parse(buildDefaultChatUri(sessionUri.toString())))
				.map(changeset => `${changeset.id}${changeset.isDefault.get() ? '*' : ''}`);
		}

		/** The catalogue a Copilot host advertises for a git-backed session. */
		const gitBackedCatalogue = ['session', 'branch', 'uncommitted', 'all', 'turn', 'compare-turns'];

		test('a host that asks for `session` gets it, over the `branch` it also advertises', () => {
			assert.deepStrictEqual(
				selectDefault(gitBackedCatalogue, ChangesetKind.Session),
				['session*', 'branch', 'uncommitted', 'turn']);
		});

		test('the same catalogue without a declared preference keeps the `branch` default', () => {
			assert.deepStrictEqual(
				selectDefault(gitBackedCatalogue),
				['session', 'branch*', 'uncommitted', 'turn']);
		});

		test('a git catalogue from a host with no preference defaults to `branch`', () => {
			assert.deepStrictEqual(
				selectDefault(['branch', 'uncommitted', 'session', 'turn', 'compare-turns']),
				['branch*', 'uncommitted', 'session', 'turn']);
		});

		test('a declared preference the catalogue does not advertise falls back to the first entry', () => {
			assert.deepStrictEqual(
				selectDefault(['session', 'branch', 'turn'], ChangesetKind.Uncommitted),
				['session*', 'branch', 'turn']);
		});

		test('a non-git catalogue defaults to `session` with or without a preference', () => {
			assert.deepStrictEqual(
				[selectDefault(['session', 'turn']), selectDefault(['session', 'turn'], ChangesetKind.Session)],
				[['session*', 'turn'], ['session*', 'turn']]);
		});

		test('a session still being created defaults to its only entry', () => {
			assert.deepStrictEqual(
				selectDefault(['uncommitted'], ChangesetKind.Session),
				['uncommitted*']);
		});

		test('projects Session Changes with the same identity in every chat', () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const options: IAgentHostAdapterOptions = {
				environment: 'local',
				icon: Codicon.copilot,
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => undefined,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
			};
			const catalogue = [entry(ChangesetKind.Session)];
			const sessionChangeset = createChangesets(sessionUri, options, constObservable(false), catalogue)[0];
			const chatChangeset = createChangesets(sessionUri, options, constObservable(false), catalogue, URI.parse(buildDefaultChatUri(sessionUri.toString())))[0];

			assert.deepStrictEqual({
				session: { id: sessionChangeset.id, isDefault: sessionChangeset.isDefault.get() },
				chat: { id: chatChangeset.id, isDefault: chatChangeset.isDefault.get() },
			}, {
				session: { id: SESSION_CHANGES_CHANGESET_ID, isDefault: false },
				chat: { id: SESSION_CHANGES_CHANGESET_ID, isDefault: true },
			});
		});

		test('rejects operation invocation while disconnected', async () => {
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const options: IAgentHostAdapterOptions = {
				environment: 'local',
				icon: Codicon.copilot,
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => undefined,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
			};
			const [changeset] = createChangesets(sessionUri, options, constObservable(false), [entry(ChangesetKind.Uncommitted)]);

			await assert.rejects(
				() => changeset.invokeOperation('checkout'),
				/agent host connection is unavailable/,
			);
		});
	});

	test('prefers chat-owned Session Changes and otherwise projects the session-owned entry', () => {
		const chatUri = URI.parse('ahp-chat://default/c2Vzc2lvbg');
		const chatSummary: ChatSummary = {
			resource: chatUri.toString(),
			title: 'Chat',
			status: SessionStatus.Idle,
			modifiedAt: new Date(0).toISOString(),
		};
		const sessionCatalogue: Changeset[] = [{
			label: 'Session Changes',
			changeKind: ChangesetKind.Session,
			uriTemplate: 'changeset/session',
		}];
		const initialState: ChatState = createChatState(chatSummary);
		const chatSubscription = createMutableSubscription(initialState);
		const sessionSubscription = createMutableSubscription({ defaultChat: chatUri.toString(), changesets: sessionCatalogue } as SessionState);
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(component: T): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = component === StateComponents.Chat ? chatSubscription : sessionSubscription;
				return { object: subscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const options: IAgentHostAdapterOptions = {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const projected = createChatChangesets(URI.parse(requireMintedTestChatOwner(chatUri)), constObservable(chatUri), options, constObservable(true));
		let current: readonly ISessionChangeset[] | undefined;
		disposables.add(autorun(reader => current = projected.read(reader)));
		const absentCatalogue = current;

		chatSubscription.set({ ...initialState, changesets: sessionCatalogue });
		const initial = current;

		chatSubscription.set({ ...initialState, title: 'Updated', changesets: sessionCatalogue });
		const afterUnrelatedUpdate = current;
		chatSubscription.set({
			...initialState,
			changesets: [{
				label: 'Branch Changes',
				changeKind: ChangesetKind.Branch,
				uriTemplate: 'changeset/branch',
			}],
		});
		const updated = current;
		chatSubscription.set({ ...initialState, changesets: [] });

		assert.deepStrictEqual({
			absentCatalogue,
			initial: initial?.map(changeset => changeset.id),
			initialResource: initial?.map(changeset => changeset.resource?.toString()),
			preservedIdentity: initial === afterUnrelatedUpdate,
			updated: updated?.map(changeset => changeset.id),
			updatedResource: updated?.map(changeset => changeset.resource?.toString()),
			emptyCatalogue: current?.map(changeset => changeset.id),
			emptyCatalogueResource: current?.map(changeset => changeset.resource?.toString()),
		}, {
			absentCatalogue: undefined,
			initial: ['session'],
			initialResource: [`${chatUri}/changeset/session`],
			preservedIdentity: true,
			updated: ['branch', 'session'],
			updatedResource: [`${chatUri}/changeset/branch`, 'file:///session/changeset/session'],
			emptyCatalogue: ['session'],
			emptyCatalogueResource: ['file:///session/changeset/session'],
		});
	});

	test('projects current turn changes into cumulative changesets while the turn is active', () => {
		const sessionUri = URI.parse('ahp-session:/session');
		const chatUri = URI.parse(buildDefaultChatUri(sessionUri.toString()));
		const chatSubscription = createMutableSubscription({
			...createChatState({
				resource: chatUri.toString(),
				title: 'Chat',
				status: SessionStatus.InProgress,
				modifiedAt: new Date(0).toISOString(),
			}),
			changesets: [{
				label: 'Branch Changes',
				changeKind: ChangesetKind.Branch,
				uriTemplate: 'changeset/branch',
			}, {
				label: 'Uncommitted Changes',
				changeKind: ChangesetKind.Uncommitted,
				uriTemplate: 'changeset/uncommitted',
			}],
		});
		const sessionSubscription = createMutableSubscription({
			defaultChat: chatUri.toString(),
			changesets: [{
				label: 'Session Changes',
				changeKind: ChangesetKind.Session,
				uriTemplate: 'changeset/session',
			}],
		} as SessionState);
		const changesetSubscription = createMutableSubscription<ChangesetState>({
			status: ChangesetStatus.Computing,
			files: [],
		});
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(component: T): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = component === StateComponents.Chat
					? chatSubscription
					: component === StateComponents.Session
						? sessionSubscription
						: changesetSubscription;
				return { object: subscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const currentTurnChanges = observableValue('currentTurnChanges', {
			id: 'turn',
			changes: [{
				uri: URI.file('/repo/live.ts'),
				originalUri: URI.parse('readonly-content:/before/live.ts'),
				modifiedUri: URI.parse('readonly-content:/after/live.ts'),
				insertions: 2,
				deletions: 1,
				isOutsideWorkspace: false,
			} satisfies ISessionTurnFileChange],
		});
		const projected = createChatChangesets(sessionUri, constObservable(chatUri), {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		}, constObservable(true), currentTurnChanges);
		let changes: Readonly<Record<string, {
			readonly loading: boolean;
			readonly files: readonly ISessionFileChange[];
		}>> | undefined;
		disposables.add(autorun(reader => {
			changes = Object.fromEntries(projected.read(reader)?.map(changeset => [
				changeset.id,
				{
					loading: changeset.isLoadingChanges.read(reader),
					files: changeset.changes.read(reader),
				},
			]) ?? []);
		}));

		assert.deepStrictEqual(Object.fromEntries(Object.entries(changes ?? {}).map(([id, value]) => [
			id,
			{
				loading: value.loading,
				files: value.files.map(change => ({
					uri: isIChatSessionFileChange2(change) ? change.uri.toString() : undefined,
					original: change.originalUri?.toString(),
					modified: change.modifiedUri?.toString(),
				})),
			},
		])), {
			branch: {
				loading: false,
				files: [{
					uri: 'file:///repo/live.ts',
					original: 'readonly-content:/before/live.ts',
					modified: 'readonly-content:/after/live.ts',
				}],
			},
			uncommitted: {
				loading: false,
				files: [{
					uri: 'file:///repo/live.ts',
					original: 'readonly-content:/before/live.ts',
					modified: 'readonly-content:/after/live.ts',
				}],
			},
			session: {
				loading: false,
				files: [{
					uri: 'file:///repo/live.ts',
					original: 'readonly-content:/before/live.ts',
					modified: 'readonly-content:/after/live.ts',
				}],
			},
		});

		currentTurnChanges.set({ id: 'next-turn', changes: [] }, undefined);

		assert.deepStrictEqual(Object.fromEntries(Object.entries(changes ?? {}).map(([id, value]) => [
			id,
			{ loading: value.loading, files: value.files },
		])), {
			branch: { loading: true, files: [] },
			uncommitted: { loading: true, files: [] },
			session: { loading: true, files: [] },
		});
	});

	test('projects legacy Session and turn changes into every chat', () => {
		const sessionUri = URI.parse('ahp-session:/session');
		const defaultChatUri = URI.parse(buildDefaultChatUri(sessionUri.toString()));
		const peerChatUri = URI.parse(buildChatUri(sessionUri.toString(), 'peer'));
		const legacyCatalogue: readonly Changeset[] = [
			{ label: 'Branch Changes', changeKind: ChangesetKind.Branch, uriTemplate: 'changeset/branch' },
			{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: 'changeset/session' },
			{ label: 'Last Turn Changes', changeKind: ChangesetKind.Turn, uriTemplate: 'changeset/turn/{turnId}' },
		];
		const sessionSubscription = createMutableSubscription({
			defaultChat: defaultChatUri.toString(),
			chats: [],
			changesets: legacyCatalogue,
		} as unknown as SessionState);
		const chatSubscriptions = new Map([
			[defaultChatUri.toString(), createMutableSubscription(createChatState({
				resource: defaultChatUri.toString(),
				title: 'Default',
				status: SessionStatus.Idle,
				modifiedAt: new Date(0).toISOString(),
			}))],
			[peerChatUri.toString(), createMutableSubscription(createChatState({
				resource: peerChatUri.toString(),
				title: 'Peer',
				status: SessionStatus.Idle,
				modifiedAt: new Date(0).toISOString(),
			}))],
		]);
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(component: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = component === StateComponents.Session
					? sessionSubscription
					: chatSubscriptions.get(resource.toString());
				assert.ok(subscription);
				return { object: subscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const options: IAgentHostAdapterOptions = {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const defaultProjected = createChatChangesets(sessionUri, constObservable(defaultChatUri), options, constObservable(true));
		const peerProjected = createChatChangesets(sessionUri, constObservable(peerChatUri), options, constObservable(true));
		let defaultChangesets: readonly ISessionChangeset[] | undefined;
		let peerChangesets: readonly ISessionChangeset[] | undefined;
		disposables.add(autorun(reader => defaultChangesets = defaultProjected.read(reader)));
		disposables.add(autorun(reader => peerChangesets = peerProjected.read(reader)));

		assert.deepStrictEqual({
			defaultIds: defaultChangesets?.map(changeset => changeset.id),
			defaultBranchResource: defaultChangesets?.[0].resource?.toString(),
			peerIds: peerChangesets?.map(changeset => changeset.id),
			peerResource: peerChangesets?.[0].resource?.toString(),
		}, {
			defaultIds: ['branch', 'session', 'turn'],
			defaultBranchResource: `${sessionUri.toString()}/changeset/branch`,
			peerIds: ['session', 'turn'],
			peerResource: `${sessionUri.toString()}/changeset/session`,
		});
	});

	test('projects session folder changes only onto the advertised default chat, never onto the first chat', () => {
		const sessionUri = URI.parse('ahp-session:/session');
		const firstChatUri = URI.parse(buildChatUri(sessionUri.toString(), 'first'));
		const legacyCatalogue: readonly Changeset[] = [
			{ label: 'Branch Changes', changeKind: ChangesetKind.Branch, uriTemplate: 'changeset/branch' },
			{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: 'changeset/session' },
			{ label: 'Last Turn Changes', changeKind: ChangesetKind.Turn, uriTemplate: 'changeset/turn/{turnId}' },
		];
		const firstChat = { resource: firstChatUri.toString(), title: 'First', status: SessionStatus.Idle, modifiedAt: new Date(0).toISOString() };
		const project = (defaultChat: string | undefined) => {
			const sessionSubscription = createMutableSubscription({
				...(defaultChat !== undefined ? { defaultChat } : {}),
				chats: [firstChat],
				changesets: legacyCatalogue,
			} as unknown as SessionState);
			const chatSubscription = createMutableSubscription(createChatState(firstChat));
			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T extends StateComponents>(component: T): IReference<IAgentSubscription<ComponentToState[T]>> {
					const subscription = component === StateComponents.Session ? sessionSubscription : chatSubscription;
					return { object: subscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
				}
			}();
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const projected = createChatChangesets(sessionUri, constObservable(firstChatUri), {
				environment: 'local',
				icon: Codicon.copilot,
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => connection,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: () => defaultChat,
			}, constObservable(true));
			let ids: readonly string[] | undefined;
			disposables.add(autorun(reader => ids = projected.read(reader)?.map(changeset => changeset.id)));
			return ids;
		};

		assert.deepStrictEqual({
			advertisedDefault: project(firstChatUri.toString()),
			noAdvertisedDefault: project(undefined),
		}, {
			advertisedDefault: ['branch', 'session', 'turn'],
			noAdvertisedDefault: ['session', 'turn'],
		});
	});

	test('subscribes Last Turn Changes directly to the owning chat while live edits are provided', () => {
		const chatUri = URI.parse('ahp-chat://peer/c2Vzc2lvbg');
		const chatSummary: ChatSummary = {
			resource: chatUri.toString(),
			title: 'Chat',
			status: SessionStatus.Idle,
			modifiedAt: new Date(0).toISOString(),
		};
		const chatState: ChatState = {
			...createChatState(chatSummary),
			workingDirectories: ['file:///chat'],
			turns: [],
			activeTurn: {
				id: 'turn-1',
				startedAt: new Date(0).toISOString(),
				message: { text: 'Edit', origin: { kind: MessageKind.User } },
				responseParts: [],
				usage: undefined,
			},
			changesets: [{
				label: 'Last Turn Changes',
				changeKind: ChangesetKind.Turn,
				uriTemplate: 'changeset/turn/{turnId}',
			}],
		};
		const chatSubscription = createMutableSubscription(chatState);
		const sessionSubscription = createMutableSubscription({} as SessionState);
		const changesetSubscription = createMutableSubscription<ChangesetState>({
			status: ChangesetStatus.Ready,
			files: [],
		});
		const subscriptions: Array<{ component: StateComponents; resource: string }> = [];
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(component: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
				subscriptions.push({ component, resource: resource.toString() });
				switch (component) {
					case StateComponents.Session:
						return { object: sessionSubscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
					case StateComponents.Chat:
						return { object: chatSubscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
					case StateComponents.Changeset:
						return { object: changesetSubscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
					default:
						throw new Error(`Unexpected subscription component: ${component}`);
				}
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const options: IAgentHostAdapterOptions = {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const projected = createChatChangesets(URI.parse(requireMintedTestChatOwner(chatUri)), constObservable(chatUri), options, constObservable(true), constObservable({ id: 'turn', changes: [] }));
		let label: string | undefined;
		let enabled: boolean | undefined;
		disposables.add(autorun(reader => {
			const changeset = projected.read(reader)?.[0];
			label = changeset?.label;
			enabled = changeset?.isEnabled.read(reader);
			changeset?.changes.read(reader);
		}));

		assert.deepStrictEqual({
			label,
			enabled,
			sessionSubscriptions: subscriptions.filter(subscription => subscription.component === StateComponents.Session),
			chatSubscriptions: subscriptions.filter(subscription => subscription.component === StateComponents.Chat),
			changesetSubscriptions: subscriptions.filter(subscription => subscription.component === StateComponents.Changeset),
		}, {
			label: 'Last Turn',
			enabled: true,
			sessionSubscriptions: [{
				component: StateComponents.Session,
				resource: URI.parse(requireMintedTestChatOwner(chatUri)).toString(),
			}],
			chatSubscriptions: [
				{ component: StateComponents.Chat, resource: chatUri.toString() },
				{ component: StateComponents.Chat, resource: chatUri.toString() },
			],
			changesetSubscriptions: [{
				component: StateComponents.Changeset,
				resource: buildTurnChangesetUri(chatUri.toString(), 'turn-1'),
			}],
		});
	});

	test('binds Agent Merge changes to completed repair turns after the owning chat user turn', () => {
		const sessionUri = URI.parse('ahp-session:/session-1');
		const defaultChatUri = URI.parse(buildDefaultChatUri(sessionUri));
		const peerChatUri = URI.parse(buildChatUri(sessionUri.toString(), 'peer'));
		const modifiedAt = new Date(0).toISOString();
		const chatSummary: ChatSummary = {
			resource: peerChatUri.toString(),
			title: 'Peer',
			status: SessionStatus.Idle,
			modifiedAt,
		};
		const sessionState: SessionState = {
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			lifecycle: SessionLifecycle.Ready,
			activeClients: [],
			chats: [{ ...chatSummary, resource: defaultChatUri.toString(), title: 'Default' }, chatSummary],
			defaultChat: defaultChatUri.toString(),
		};
		const makeTurn = (id: string, kind: MessageKind, agentMerge = false): Turn => ({
			id,
			message: {
				text: id,
				origin: { kind },
				...(agentMerge ? { _meta: toAgentMergeMessageMeta() } : {}),
			},
			responseParts: [],
			usage: undefined,
			state: TurnState.Complete,
		});
		const user1 = makeTurn('user-1', MessageKind.User);
		const merge2 = makeTurn('merge-2', MessageKind.SystemNotification, true);
		const user3 = makeTurn('user-3', MessageKind.User);
		const merge4 = makeTurn('merge-4', MessageKind.SystemNotification, true);
		const notice = makeTurn('notice', MessageKind.SystemNotification);
		const automation = makeTurn('automation', MessageKind.Automation);
		const tool = makeTurn('tool', MessageKind.Tool);
		const merge5 = makeTurn('merge-5', MessageKind.SystemNotification, true);
		const user6 = makeTurn('user-6', MessageKind.User);
		const merge7 = makeTurn('merge-7', MessageKind.SystemNotification, true);

		const sessionSubscription = createMutableSubscription(sessionState);
		const chatSubscription = createMutableSubscription<ChatState>({
			...createChatState(chatSummary),
			turns: [user1, merge2, user3],
		});
		const changesetSubscription = createMutableSubscription<ChangesetState>({
			status: ChangesetStatus.Ready,
			files: [],
		});
		const acquiredChangesets: string[] = [];
		const releasedChangesets: string[] = [];
		const acquiredChats: string[] = [];
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(component: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
				switch (component) {
					case StateComponents.Session:
						return { object: sessionSubscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
					case StateComponents.Chat:
						acquiredChats.push(resource.toString());
						return { object: chatSubscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
					case StateComponents.Changeset: {
						const key = resource.toString();
						acquiredChangesets.push(key);
						return {
							object: changesetSubscription.object as IAgentSubscription<ComponentToState[T]>,
							dispose: () => releasedChangesets.push(key),
						};
					}
					default:
						throw new Error(`Unexpected subscription component: ${component}`);
				}
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const options: IAgentHostAdapterOptions = {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const changeset = createChangesets(sessionUri, options, constObservable(true), [{
			label: 'Agent Merge Changes',
			changeKind: AGENT_MERGE_CHANGESET_ID,
			uriTemplate: buildCompareTurnsChangesetUriTemplate(peerChatUri.toString()),
		}], peerChatUri)[0];
		if (!changeset) {
			throw new Error('Expected Agent Merge changeset');
		}

		let visibleChangeCount = -1;
		disposables.add(autorun(reader => {
			visibleChangeCount = changeset.changes.read(reader).length;
		}));

		const repairsAfterUser3 = [user1, merge2, user3, notice, merge4, automation, tool, merge5];
		chatSubscription.set({ ...createChatState(chatSummary), turns: repairsAfterUser3 });
		chatSubscription.set({
			...createChatState(chatSummary),
			turns: repairsAfterUser3,
			activeTurn: {
				id: user6.id,
				startedAt: modifiedAt,
				message: user6.message,
				responseParts: [],
				usage: undefined,
			},
		});
		chatSubscription.set({ ...createChatState(chatSummary), turns: [...repairsAfterUser3, user6] });
		chatSubscription.set({ ...createChatState(chatSummary), turns: [...repairsAfterUser3, user6, merge7] });

		const compareFromUser3 = `${peerChatUri.toString()}/changeset/compare/user-3/merge-5`;
		const compareFromUser6 = `${peerChatUri.toString()}/changeset/compare/user-6/merge-7`;
		assert.deepStrictEqual({
			id: changeset.id,
			enabled: changeset.isEnabled.get(),
			visibleChangeCount,
			acquiredChats,
			acquiredChangesets,
			releasedChangesets,
		}, {
			id: AGENT_MERGE_CHANGESET_ID,
			enabled: true,
			visibleChangeCount: 0,
			acquiredChats: [peerChatUri.toString()],
			acquiredChangesets: [compareFromUser3, compareFromUser6],
			releasedChangesets: [compareFromUser3],
		});
	});

	test('dispatches deleted file review state using the host file id', () => {
		const fileResource = URI.parse('host-workspace://cluster/project/deleted.ts');
		const changesetResource = URI.parse('host-changeset://cluster/session-1/branch');
		const changesetState: ChangesetState = {
			status: ChangesetStatus.Ready,
			files: [{
				id: 'opaque-deleted-file-id',
				edit: {
					before: {
						uri: fileResource.toString(),
						content: { uri: 'host-content://cluster/snapshots/deleted.ts' },
					},
					diff: { added: 0, removed: 3 },
				},
			}],
		};
		let dispatchedChannel: string | undefined;
		let dispatchedAction: Parameters<IAgentConnection['dispatch']>[1] | undefined;
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = new class extends mock<IAgentSubscription<ComponentToState[T]>>() {
					override readonly value = changesetState as ComponentToState[T];
					override readonly verifiedValue = changesetState as ComponentToState[T];
					override readonly onDidChange = Event.None;
					override readonly onWillApplyAction = Event.None;
					override readonly onDidApplyAction = Event.None;
				}();
				return {
					object: subscription,
					dispose: () => { },
				};
			}

			override dispatch(channel: string, action: Parameters<IAgentConnection['dispatch']>[1]): void {
				dispatchedChannel = channel;
				dispatchedAction = action;
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const options: IAgentHostAdapterOptions = {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const [changeset] = createChangesets(
			URI.parse('host-session://cluster/session-1'),
			options,
			constObservable(true),
			[{
				label: 'Branch Changes',
				changeKind: ChangesetKind.Branch,
				uriTemplate: changesetResource.toString(),
				capabilities: { review: {} },
			}],
		);

		changeset.setReviewState?.([fileResource], true);

		assert.deepStrictEqual({
			channel: dispatchedChannel,
			action: dispatchedAction,
		}, {
			channel: changesetResource.toString(),
			action: {
				type: ActionType.ChangesetFilesReviewChanged,
				files: ['opaque-deleted-file-id'],
				reviewed: true,
			},
		});
	});

	test('reports user invocations once any confirmation is accepted, before they run', async () => {
		const toOperation = (id: string, confirmation?: string) => ({
			id, label: id, confirmation, scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle,
		});
		const changesetState: ChangesetState = {
			status: ChangesetStatus.Ready,
			files: [],
			operations: [toOperation('merge', 'Merge the changes?'), toOperation('sync'), toOperation('create-pr'), toOperation(PREPARE_PULL_REQUEST_OPERATION_ID)],
		};
		const invoked: string[] = [];
		const subscription = createMutableSubscription(changesetState);
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
				return { object: subscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
			}
			override async invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
				invoked.push(params.operationId);
				if (params.operationId === 'sync') {
					throw new Error('Push rejected');
				}
				return params.operationId === PREPARE_PULL_REQUEST_OPERATION_ID
					? createPullRequestDetailsResult({ title: 'Title', description: '', branchName: 'feature', baseBranchName: 'main', repository: 'microsoft/vscode', autoMergeAllowed: false, mergeMethods: [], agentMergeAvailable: false })
					: {};
			}
		}();
		const confirmations = [false, true];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: confirmations.shift() ?? false }) });
		const reported: { operationId: string; metadata: Record<string, unknown> | undefined }[] = [];
		const changeset = createChangesets(URI.parse('ahp-session:/session-1'), {
			icon: Codicon.copilot,
			environment: 'local',
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
			onDidInvokeChangesetOperation: (operationId, metadata) => reported.push({ operationId, metadata }),
		}, constObservable(true), [{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: 'changeset:/session-1' }])[0];

		await changeset.invokeOperation('merge');
		await changeset.invokeOperation('merge');
		await assert.rejects(() => changeset.invokeOperation('sync'), /Push rejected/);
		const creation = changeset.operations.get().find(isSessionPullRequestOperation)?.pullRequestCreation;
		assert.ok(creation);
		await creation.prepare(CancellationToken.None);
		const pullRequest = { title: 'Title', description: '', draft: true, agentMerge: false };
		await creation.create(pullRequest);

		assert.deepStrictEqual({ reported, invoked }, {
			// The first merge was cancelled at its confirmation; preparing the
			// Create PR form is not a user invocation.
			reported: [
				{ operationId: 'merge', metadata: undefined },
				{ operationId: 'sync', metadata: undefined },
				{ operationId: 'create-pr', metadata: createPullRequestOperationMeta(pullRequest) },
			],
			invoked: ['merge', 'sync', PREPARE_PULL_REQUEST_OPERATION_ID, 'create-pr'],
		});
	});

	test('marks an invoked operation running locally until the host request settles', async () => {
		const operationId = 'create-pr-auto-merge';
		const operationResult = new DeferredPromise<InvokeChangesetOperationResult>();
		const changesetState: ChangesetState = {
			status: ChangesetStatus.Ready,
			files: [],
			operations: [{
				id: operationId,
				label: 'Create PR (Auto-Merge)',
				scopes: [ChangesetOperationScope.Changeset],
				status: ChangesetOperationStatus.Idle,
			}],
		};
		const connection = new class extends mock<IAgentConnection>() {
			override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = new class extends mock<IAgentSubscription<ComponentToState[T]>>() {
					override readonly value = changesetState as ComponentToState[T];
					override readonly verifiedValue = changesetState as ComponentToState[T];
					override readonly onDidChange = Event.None;
					override readonly onWillApplyAction = Event.None;
					override readonly onDidApplyAction = Event.None;
				}();
				return {
					object: subscription,
					dispose: () => { },
				};
			}

			override invokeChangesetOperation(): Promise<InvokeChangesetOperationResult> {
				return operationResult.p;
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
		const options: IAgentHostAdapterOptions = {
			environment: 'local',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const changeset = createChangesets(
			URI.parse('ahp-session:/session-1'),
			options,
			constObservable(true),
			[{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: 'changeset:/session-1' }],
		)[0];

		const invocation = changeset.invokeOperation(operationId);
		const whileRunning = changeset.operations.get().map(operation => ({ id: operation.id, status: operation.status }));
		operationResult.complete({});
		await invocation;
		const afterCompletion = changeset.operations.get().map(operation => ({ id: operation.id, status: operation.status }));

		assert.deepStrictEqual({ whileRunning, afterCompletion }, {
			whileRunning: [{ id: operationId, status: SessionChangesetOperationStatus.Running }],
			afterCompletion: [{ id: operationId, status: SessionChangesetOperationStatus.Idle }],
		});
	});

	test('sends a remote resource operation target in the host URI space', async () => {
		const operationId = 'discard-changes';
		const remoteAuthority = 'remote-host';
		const hostResource = URI.file('/repo/src/file.ts');
		const invocations: InvokeChangesetOperationParams[] = [];
		const confirmations: string[] = [];
		const changesetState: ChangesetState = {
			status: ChangesetStatus.Ready,
			files: [],
			operations: [{
				id: operationId,
				label: 'Discard Changes',
				confirmation: 'Discard the changes in \'{0}\'?',
				scopes: [ChangesetOperationScope.Resource],
				status: ChangesetOperationStatus.Idle,
			}],
		};
		const connection = new class extends mock<IAgentConnection>() {
			override readonly resourceUris = createAgentHostResourceUriMapper(remoteAuthority);

			override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
				const subscription = new class extends mock<IAgentSubscription<ComponentToState[T]>>() {
					override readonly value = changesetState as ComponentToState[T];
					override readonly verifiedValue = changesetState as ComponentToState[T];
					override readonly onDidChange = Event.None;
					override readonly onWillApplyAction = Event.None;
					override readonly onDidApplyAction = Event.None;
				}();
				return {
					object: subscription,
					dispose: () => { },
				};
			}

			override async invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
				invocations.push(params);
				return {};
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IDialogService, {
			confirm: async ({ message }: { message: string }) => {
				confirmations.push(message);
				return { confirmed: true };
			},
		});
		const options: IAgentHostAdapterOptions = {
			environment: 'remote',
			icon: Codicon.copilot,
			loading: constObservable(false),
			buildWorkspace: () => undefined,
			instantiationService,
			getConnection: () => connection,
			agentCapabilities: constObservable(undefined),
			mapBackendSessionResource: resource => resource,
			getBackendDefaultChat: session => buildDefaultChatUri(session),
		};
		const changeset = createChangesets(
			URI.parse('ahp-session:/session-1'),
			options,
			constObservable(true),
			[{ label: 'Branch Changes', changeKind: ChangesetKind.Branch, uriTemplate: 'changeset:/session-1/branch' }],
		)[0];

		await changeset.invokeOperation(operationId, { kind: 'resource', resource: toAgentHostUri(hostResource, remoteAuthority) });

		assert.deepStrictEqual({
			confirmations,
			targets: invocations.map(invocation => invocation.target),
		}, {
			confirmations: ['Discard the changes in \'file.ts\'?'],
			targets: [{ kind: 'resource', resource: hostResource.toString() }],
		});
	});

	suite('pull request creation', () => {
		const details: IPullRequestDetails = {
			title: 'Generated title',
			description: 'Generated description',
			branchName: 'feature',
			baseBranchName: 'main',
			repository: 'microsoft/vscode',
			autoMergeAllowed: true,
			mergeMethods: ['SQUASH'],
			agentMergeAvailable: true,
			agentMergeOptions: { addressReviews: false, fixCI: true, resolveConflicts: true, mergePullRequest: 'ifUnchanged' },
		};

		function createPullRequestChangeset(operationIds: string[], invoke: (params: InvokeChangesetOperationParams) => Promise<InvokeChangesetOperationResult>) {
			const toOperations = (ids: string[]) => ids.map(id => ({
				id, label: id, scopes: [ChangesetOperationScope.Changeset], status: ChangesetOperationStatus.Idle,
			}));
			const changesetState: ChangesetState = {
				status: ChangesetStatus.Ready,
				files: [],
				operations: toOperations(operationIds),
			};
			const subscription = createMutableSubscription(changesetState);
			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
					return {
						object: subscription.object as IAgentSubscription<ComponentToState[T]>,
						dispose: () => { },
					};
				}
				override invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
					return invoke(params);
				}
			}();
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const changeset = createChangesets(URI.parse('ahp-session:/session-1'), {
				icon: Codicon.copilot,
				environment: 'local',
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => connection,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
			}, constObservable(true), [{ label: 'Session Changes', changeKind: ChangesetKind.Session, uriTemplate: 'changeset:/session-1' }])[0];
			return {
				changeset,
				setOperations: (ids: string[]) => subscription.set({ ...changesetState, operations: toOperations(ids) }),
			};
		}

		test('hides preparation from buttons and round-trips confirmed metadata', async () => {
			const invocations: InvokeChangesetOperationParams[] = [];
			const { changeset } = createPullRequestChangeset(['commit', 'create-pr', PREPARE_PULL_REQUEST_OPERATION_ID], async params => {
				invocations.push(params);
				return params.operationId === PREPARE_PULL_REQUEST_OPERATION_ID ? createPullRequestDetailsResult(details) : {};
			});
			const creation = changeset.operations.get().find(isSessionPullRequestOperation)?.pullRequestCreation;
			assert.ok(creation);
			const prepared = await creation.prepare(CancellationToken.None);
			const options = { title: 'Edited title', description: '', draft: true, agentMerge: true, agentMergeOptions: details.agentMergeOptions };
			await creation.create(options);
			assert.deepStrictEqual({
				operations: changeset.operations.get().map(operation => ({ id: operation.id, configurable: isSessionPullRequestOperation(operation) })),
				changesetHasPullRequestCreation: Object.hasOwn(changeset, 'pullRequestCreation'),
				prepared,
				invocations,
			}, {
				operations: [{ id: 'commit', configurable: false }, { id: 'create-pr', configurable: true }],
				changesetHasPullRequestCreation: false,
				prepared: details,
				invocations: [
					{ channel: 'changeset:/session-1', operationId: PREPARE_PULL_REQUEST_OPERATION_ID },
					{ channel: 'changeset:/session-1', operationId: 'create-pr', target: undefined, _meta: createPullRequestOperationMeta(options) },
				],
			});
		});

		test('does not send preparation metadata to older hosts', () => {
			const { changeset } = createPullRequestChangeset(['create-pr', 'create-draft-pr'], async () => ({}));
			assert.deepStrictEqual({
				creation: changeset.operations.get().find(isSessionPullRequestOperation),
				operations: changeset.operations.get().map(operation => operation.id),
			}, { creation: undefined, operations: ['create-pr', 'create-draft-pr'] });
		});

		test('does not invoke preparation after cancellation', async () => {
			let invoked = false;
			const { changeset } = createPullRequestChangeset(['create-pr', PREPARE_PULL_REQUEST_OPERATION_ID], async () => {
				invoked = true;
				return createPullRequestDetailsResult(details);
			});
			const cancellation = disposables.add(new CancellationTokenSource());
			cancellation.cancel();
			const operation = changeset.operations.get().find(isSessionPullRequestOperation);
			assert.ok(operation);
			await assert.rejects(() => operation.pullRequestCreation.prepare(cancellation.token), /Canceled/);
			assert.strictEqual(invoked, false);
		});

		test('tracks preparation support on the operation without replacing the changeset', () => {
			const { changeset, setOperations } = createPullRequestChangeset(['create-pr', PREPARE_PULL_REQUEST_OPERATION_ID], async () => ({}));
			const snapshots: { id: string; configurable: boolean }[][] = [];
			disposables.add(autorun(reader => {
				snapshots.push(changeset.operations.read(reader).map(operation => ({
					id: operation.id, configurable: isSessionPullRequestOperation(operation),
				})));
			}));
			setOperations(['create-pr']);
			setOperations([PREPARE_PULL_REQUEST_OPERATION_ID]);
			setOperations(['create-pr', PREPARE_PULL_REQUEST_OPERATION_ID]);
			assert.deepStrictEqual(snapshots, [
				[{ id: 'create-pr', configurable: true }],
				[{ id: 'create-pr', configurable: false }],
				[],
				[{ id: 'create-pr', configurable: true }],
			]);
		});

		for (const outcome of ['success', 'error'] as const) {
			test(`keeps the creation capability while the operation runs until ${outcome}`, async () => {
				const result = new DeferredPromise<InvokeChangesetOperationResult>();
				const { changeset } = createPullRequestChangeset(['create-pr', PREPARE_PULL_REQUEST_OPERATION_ID], () => result.p);
				const snapshots: { status: SessionChangesetOperationStatus; configurable: boolean }[][] = [];
				disposables.add(autorun(reader => {
					snapshots.push(changeset.operations.read(reader).map(operation => ({
						status: operation.status, configurable: isSessionPullRequestOperation(operation),
					})));
				}));
				const operation = changeset.operations.get().find(isSessionPullRequestOperation);
				assert.ok(operation);
				const invocation = operation.pullRequestCreation.create({ title: 'Title', description: '', draft: false, agentMerge: false });
				if (outcome === 'success') {
					await result.complete({ message: 'Created' });
					assert.strictEqual(await invocation, 'Created');
				} else {
					const rejected = assert.rejects(invocation, /Creation failed/);
					await result.error(new Error('Creation failed'));
					await rejected;
				}
				assert.deepStrictEqual(snapshots, [
					[{ status: SessionChangesetOperationStatus.Idle, configurable: true }],
					[{ status: SessionChangesetOperationStatus.Running, configurable: true }],
					[{ status: SessionChangesetOperationStatus.Idle, configurable: true }],
				]);
			});
		}
	});

	suite('base branch selection', () => {
		const channel = 'changeset:/session-1/branch';
		const toOperation = (id: string, status = ChangesetOperationStatus.Idle) => ({ id, label: id, scopes: [ChangesetOperationScope.Changeset], status });

		function createBranchChangeset(operations: ChangesetState['operations'], invoke: (params: InvokeChangesetOperationParams) => Promise<InvokeChangesetOperationResult>) {
			const changesetState: ChangesetState = { status: ChangesetStatus.Ready, files: [], operations };
			const subscription = createMutableSubscription(changesetState);
			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
					return { object: subscription.object as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
				}
				override invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
					return invoke(params);
				}
			}();
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const changeset = createChangesets(URI.parse('ahp-session:/session-1'), {
				icon: Codicon.copilot,
				environment: 'local',
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => connection,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
			}, constObservable(true), [{ label: 'Branch Changes', changeKind: ChangesetKind.Branch, uriTemplate: channel }])[0];
			return {
				changeset,
				setOperations: (operations: ChangesetState['operations']) => subscription.set({ ...changesetState, operations }),
				setStatus: (status: ChangesetStatus) => subscription.set({ ...changesetState, status }),
			};
		}

		test('hides the base branch operations from buttons and offers the selection only while the host can set the base', () => {
			const { changeset, setOperations } = createBranchChangeset([toOperation('commit'), toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID)], async () => ({}));
			const snapshots: { operations: string[]; selectable: boolean }[] = [];
			disposables.add(autorun(reader => {
				snapshots.push({
					operations: changeset.operations.read(reader).map(operation => operation.id),
					selectable: changeset.baseBranchSelection?.read(reader) !== undefined,
				});
			}));
			setOperations([toOperation('commit'), toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID, ChangesetOperationStatus.Disabled)]);
			setOperations([toOperation('commit'), toOperation(SET_BASE_BRANCH_OPERATION_ID)]);
			setOperations([toOperation('commit'), toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID)]);

			assert.deepStrictEqual(snapshots, [
				{ operations: ['commit'], selectable: true },
				{ operations: ['commit'], selectable: false },
				{ operations: ['commit'], selectable: true },
			]);
		});

		test('lists the candidates without changing anything and sets the exact ref', async () => {
			const invocations: InvokeChangesetOperationParams[] = [];
			const { changeset } = createBranchChangeset([toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID)], async params => {
				invocations.push(params);
				return params.operationId === LIST_BASE_BRANCHES_OPERATION_ID
					? createBaseBranchCandidatesResult({ refs: ['refs/remotes/origin/main', 'refs/heads/main', 'refs/remotes/origin/release/1.108'], defaultRef: 'refs/remotes/origin/main' })
					: {};
			});
			const selection = changeset.baseBranchSelection?.get();
			assert.ok(selection);
			const candidates = await selection.getCandidates(CancellationToken.None);
			await selection.setBaseBranch('refs/heads/main');

			assert.deepStrictEqual({ candidates, invocations }, {
				candidates: { refs: ['refs/remotes/origin/main', 'refs/heads/main', 'refs/remotes/origin/release/1.108'], defaultRef: 'refs/remotes/origin/main' },
				invocations: [
					{ channel, operationId: LIST_BASE_BRANCHES_OPERATION_ID },
					{ channel, operationId: SET_BASE_BRANCH_OPERATION_ID, target: undefined, _meta: createSetBaseBranchMeta('refs/heads/main') },
				],
			});
		});

		test('reports its changes loading while it sets the base branch, before the host reports the computation', async () => {
			const result = new DeferredPromise<InvokeChangesetOperationResult>();
			const { changeset } = createBranchChangeset([toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID)], () => result.p);
			const loading: boolean[] = [];
			disposables.add(autorun(reader => {
				loading.push(changeset.isLoadingChanges.read(reader));
			}));
			const selection = changeset.baseBranchSelection?.get();
			assert.ok(selection);

			const setting = selection.setBaseBranch('refs/heads/main');
			const whileSetting = [...loading];
			await result.complete({});
			await setting;

			// The changeset state stays `Ready` throughout.
			assert.deepStrictEqual({ whileSetting, settled: loading }, { whileSetting: [false, true], settled: [false, true, false] });
		});

		test('hands its loading off to the host once the host computes against the new base, whose result shows while the operation still runs', async () => {
			const result = new DeferredPromise<InvokeChangesetOperationResult>();
			const { changeset, setOperations, setStatus } = createBranchChangeset([toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID)], () => result.p);
			const loading: boolean[] = [];
			disposables.add(autorun(reader => {
				loading.push(changeset.isLoadingChanges.read(reader));
			}));
			const selection = changeset.baseBranchSelection?.get();
			assert.ok(selection);

			const setting = selection.setBaseBranch('refs/heads/main');
			// The host reports the operation running before it computes against the new base.
			setOperations([toOperation(LIST_BASE_BRANCHES_OPERATION_ID), toOperation(SET_BASE_BRANCH_OPERATION_ID, ChangesetOperationStatus.Running)]);
			const beforeComputation = [...loading];
			setStatus(ChangesetStatus.Computing);
			setStatus(ChangesetStatus.Ready);
			const whileOperationRuns = [...loading];
			await result.complete({});
			await setting;

			assert.deepStrictEqual({ beforeComputation, whileOperationRuns, settled: loading }, {
				beforeComputation: [false, true],
				whileOperationRuns: [false, true, false],
				settled: [false, true, false],
			});
		});
	});

	for (const outcome of ['success', 'error'] as const) {
		test(`sync button invokes an unlisted draft's operation and spins until ${outcome}`, async () => {
			const commandId = 'workbench.action.sessions.syncChanges';
			const sessionUri = URI.parse('ahp-session:/draft');
			const channel = buildUncommittedChangesetUri(sessionUri.toString());
			const operationResult = new DeferredPromise<InvokeChangesetOperationResult>();
			const invocations: InvokeChangesetOperationParams[] = [];
			const changesetState: ChangesetState = {
				status: ChangesetStatus.Ready,
				files: [],
				operations: [{
					id: AGENT_HOST_SYNC_CHANGESET_OPERATION_ID,
					label: 'Sync Changes',
					scopes: [ChangesetOperationScope.Changeset],
					status: ChangesetOperationStatus.Idle,
				}],
			};
			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T extends StateComponents>(): IReference<IAgentSubscription<ComponentToState[T]>> {
					return {
						object: {
							value: changesetState as ComponentToState[T],
							verifiedValue: changesetState as ComponentToState[T],
							onDidChange: Event.None,
							onWillApplyAction: Event.None,
							onDidApplyAction: Event.None,
						},
						dispose: () => { },
					};
				}
				override invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult> {
					invocations.push(params);
					return operationResult.p;
				}
			}();
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const reportedErrors: NotificationMessage[] = [];
			instantiationService.stub(INotificationService, new class extends TestNotificationService {
				override error(error: NotificationMessage) {
					reportedErrors.push(error);
					return super.error(error);
				}
			}());
			const changesets = createChangesets(sessionUri, {
				environment: 'local',
				icon: Codicon.copilot,
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => connection,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
			}, constObservable(true), [{ label: 'Uncommitted Changes', changeKind: ChangesetKind.Uncommitted, uriTemplate: channel }]);
			const workspace = constObservable(upcastPartial<ISessionWorkspace>({
				folders: [upcastPartial<ISessionFolder>({
					gitRepository: upcastPartial<ISessionGitRepository>({ incomingChanges: 1 }),
				})],
			}));
			const chat = upcastPartial<IChat>({
				resource: sessionUri,
				changesets: constObservable(changesets),
				workspace,
			});
			const session = upcastPartial<ITestSessionWithChat>({
				sessionId: 'draft',
				resource: sessionUri,
				activeChat: constObservable(chat),
				mainChat: constObservable(chat),
				workspace,
			});
			const sessionsService = new class extends mock<ISessionsService>() {
				readonly activeSession = constObservable(session);
				readonly windowSessions = constObservable<readonly ITestSessionWithChat[]>([]);
				readonly gridShown = constObservable([session]);
				override readonly slotPanes = testGridPanes(this.gridShown);
				override readonly panes = testGridPanes(constObservable([session]));
			}();
			instantiationService.stub(ISessionsService, sessionsService);
			instantiationService.stub(ISessionsManagementService, new class extends mock<ISessionsManagementService>() {
				override getSession(): undefined { return undefined; }
			}());
			disposables.add(new SessionSyncChangesContribution(sessionsService, new NullActionViewItemService()));
			const commandService = new class extends mock<ICommandService>() {
				override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
					await instantiationService.invokeFunction(CommandsRegistry.getCommand(id)!.handler, ...args);
					return undefined;
				}
			}();
			const contextKeyService = disposables.add(new ContextKeyService(new TestConfigurationService()));
			SessionIdContext.bindTo(contextKeyService).set(session.sessionId);
			SessionActiveChatResourceContext.bindTo(contextKeyService).set(chat.resource.toString());
			IsSessionsWindowContext.bindTo(contextKeyService).set(true);
			ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
			const menuService = disposables.add(new MenuService(commandService, new MockKeybindingService(), disposables.add(new TestStorageService())));
			const menu = disposables.add(menuService.createMenu(Menus.NewSessionRepositoryConfig, contextKeyService, { eventDebounceDelay: 0 }));
			const item = disposables.add(new MutableDisposable<SessionSyncChangesActionViewItem>());
			const actionRunner = disposables.add(new ActionRunner());
			const container = document.createElement('div');
			const renderMenu = () => {
				const action = menu.getActions({ arg: { session, chat } }).flatMap(([, actions]) => actions).find(action => action.id === commandId)!;
				const viewItem = new SessionSyncChangesActionViewItem(action, {}, upcastPartial<ISessionHost>({ kind: SessionHostKind.Pane, session: constObservable(session), chat: session.activeChat }), new class extends mock<ISessionsPartService>() { }(), disposables.add(new SessionInputPickerVisibility()), new MockKeybindingService(), upcastPartial<IChatWidgetService>({}));
				item.value = viewItem;
				viewItem.actionRunner = actionRunner;
				container.replaceChildren();
				viewItem.render(container);
			};
			disposables.add(menu.onDidChange(renderMenu));
			renderMenu();
			const label = () => container.querySelector<HTMLElement>('.action-label')!;
			const presentation = () => ({
				spinning: !!label().querySelector('.codicon-modifier-spin'),
				enabled: item.value!.action.enabled,
				busy: label().getAttribute('aria-busy'),
			});
			const completed = Event.toPromise(actionRunner.onDidRun);
			const runningMenuChanged = Event.toPromise(menu.onDidChange);
			label().click();
			await runningMenuChanged;
			const whileRunning = presentation();
			label().click();
			const invocationCountWhileRunning = invocations.length;
			const failure = new Error('Sync failed');
			const idleMenuChanged = Event.toPromise(menu.onDidChange);
			if (outcome === 'error' && invocations.length > 0) {
				operationResult.error(failure);
			} else {
				operationResult.complete({});
			}
			const result = await completed;
			await idleMenuChanged;

			assert.deepStrictEqual({
				invocations,
				invocationCountWhileRunning,
				whileRunning,
				afterCompletion: presentation(),
				error: result.error,
				reportedErrors,
			}, {
				invocations: [{ operationId: AGENT_HOST_SYNC_CHANGESET_OPERATION_ID, channel, target: undefined, _meta: undefined }],
				invocationCountWhileRunning: 1,
				whileRunning: { spinning: true, enabled: false, busy: 'true' },
				afterCompletion: { spinning: false, enabled: true, busy: 'false' },
				error: outcome === 'error' ? failure : undefined,
				reportedErrors: outcome === 'error' ? [failure] : [],
			});
		});
	}

	suite('createChatCurrentTurnChangesObservable', () => {
		test('suppresses streaming ChatDelta and outside-workspace churn while propagating turn edits, renames, and turn-id changes', () => {
			const sessionUri = URI.parse('ahp-session:/streaming-turn-changes');
			const chatUri = URI.parse(buildDefaultChatUri(sessionUri));
			const sessionChangesetUri = `${chatUri.toString()}/changeset/session`;
			const turnChangesetUriTemplate = `${chatUri.toString()}/changeset/turn/{turnId}`;
			const isActiveSession = observableValue('isActiveSession', true);

			const chatSummary: ChatSummary = {
				resource: chatUri.toString(),
				title: 'Main',
				status: SessionStatus.Idle,
				modifiedAt: new Date(0).toISOString(),
			};
			const chatChangesets: Changeset[] = [
				{ label: 'Session Changes', uriTemplate: sessionChangesetUri, changeKind: ChangesetKind.Session },
				{ label: 'Last Turn Changes', uriTemplate: turnChangesetUriTemplate, changeKind: ChangesetKind.Turn },
			];
			const chatSub = disposables.add(new ChatStateSubscription(chatUri.toString(), 'client', () => 1, () => { }));
			chatSub.handleSnapshot({ ...chatSummary, turns: [], changesets: chatChangesets }, 1);
			const sessionSub = createMutableSubscription<SessionState>({
				provider: 'copilotcli',
				title: 'Streaming Turn Changes',
				status: SessionStatus.Idle,
				lifecycle: SessionLifecycle.Ready,
				activeClients: [],
				chats: [chatSummary],
				defaultChat: chatUri.toString(),
			});
			const baseFile: ChangesetFile = {
				id: 'file:///repo/base.ts',
				edit: {
					before: { uri: 'file:///repo/base.ts', content: { uri: 'session-db://baseline/base.ts' } },
					after: { uri: 'file:///repo/base.ts', content: { uri: 'session-db://previous/base.ts' } },
					diff: { added: 3, removed: 1 },
				},
			};
			const sessionChangesetSub = createMutableSubscription<ChangesetState>({ status: ChangesetStatus.Ready, files: [baseFile] });
			const turnChangesetSub = createMutableSubscription<ChangesetState>({ status: ChangesetStatus.Ready, files: [] });

			const connection = new class extends mock<IAgentConnection>() {
				override getSubscription<T extends StateComponents>(component: T, resource: URI): IReference<IAgentSubscription<ComponentToState[T]>> {
					const sub = component === StateComponents.Chat
						? chatSub
						: component === StateComponents.Session
							? sessionSub.object
							: resource.toString() === sessionChangesetUri
								? sessionChangesetSub.object
								: turnChangesetSub.object;
					return { object: sub as IAgentSubscription<ComponentToState[T]>, dispose: () => { } };
				}
			}();

			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IDialogService, { confirm: async () => ({ confirmed: true }) });
			const options: IAgentHostAdapterOptions = {
				icon: Codicon.copilot,
				environment: 'local',
				loading: constObservable(false),
				buildWorkspace: () => undefined,
				instantiationService,
				getConnection: () => connection,
				agentCapabilities: constObservable(undefined),
				mapBackendSessionResource: resource => resource,
				getBackendDefaultChat: session => buildDefaultChatUri(session),
				mapDiffUri: (resource, opts) => opts?.contentRef ? resource.with({ scheme: 'readonly-content' }) : resource,
			};
			const workspaceObs = constObservable<ISessionWorkspace | undefined>(upcastPartial<ISessionWorkspace>({
				folders: [upcastPartial<ISessionFolder>({ root: URI.file('/repo') })],
			}));
			const sessionOutput = createSessionOutputObs(sessionUri, options, isActiveSession, constObservable(false), workspaceObs, new Map());

			let lastTurnReads = 0;
			const currentTurnChanges = createChatCurrentTurnChangesObservable(
				options,
				isActiveSession,
				constObservable(chatUri),
				uri => {
					lastTurnReads++;
					return sessionOutput.getLastTurnChanges(uri);
				},
			);
			const changesetsObs = createChatChangesets(sessionUri, constObservable(chatUri), options, isActiveSession, currentTurnChanges);

			let currentTurnEmissions = 0;
			disposables.add(autorun(reader => {
				currentTurnChanges.read(reader);
				currentTurnEmissions++;
			}));
			let sessionChangeset: ISessionChangeset | undefined;
			let turnChangeset: ISessionChangeset | undefined;
			disposables.add(autorun(reader => {
				const list = changesetsObs.read(reader);
				sessionChangeset = list?.find(candidate => candidate.id === ChangesetKind.Session);
				turnChangeset = list?.find(candidate => candidate.id === ChangesetKind.Turn);
				sessionChangeset?.changes.read(reader);
				turnChangeset?.changes.read(reader);
			}));

			let seq = 2;
			const send = (action: ChatAction) => chatSub.receiveEnvelope({ channel: chatUri.toString(), action, serverSeq: seq++, origin: undefined });
			const measure = (action: () => void) => {
				const before = { currentTurnEmissions, lastTurnReads };
				action();
				return {
					currentTurnEmissions: currentTurnEmissions - before.currentTurnEmissions,
					lastTurnReads: lastTurnReads - before.lastTurnReads,
				};
			};
			const describeChanges = (changeset: ISessionChangeset | undefined) => changeset?.changes.get().map(change => ({
				uri: isIChatSessionFileChange2(change) ? change.uri.toString() : change.modifiedUri.toString(),
				original: change.originalUri?.toString(),
				insertions: change.insertions,
				deletions: change.deletions,
			}));

			// 1. Turn starts with no edits, followed by streaming text deltas.
			const turnStart = measure(() => send(chatTurnStarted('t1', 'Edit files')));
			const deltasBeforeEdit = measure(() => {
				send({ type: ActionType.ChatResponsePart, turnId: 't1', part: { kind: ResponsePartKind.Markdown, id: 'p1', content: '' } });
				for (let i = 0; i < 5; i++) {
					send({ type: ActionType.ChatDelta, turnId: 't1', partId: 'p1', content: `chunk-${i} ` });
				}
			});

			// 2. First in-workspace file edit propagates, then further streaming deltas do not churn.
			const firstEdit = measure(() => {
				send(chatToolCallStart('t1', 'tc-1', 'edit', 'Edit File'));
				send(chatToolCallReady('t1', 'tc-1', 'Editing live.ts'));
				send(chatToolCallComplete('t1', 'tc-1', {
					success: true,
					pastTenseMessage: 'Edited live.ts',
					content: [{
						type: ToolResultContentType.FileEdit,
						after: { uri: 'file:///repo/live.ts', content: { uri: 'session-db://live/1' } },
						diff: { added: 2, removed: 0 },
					}],
				}));
			});
			const afterFirstEdit = {
				session: describeChanges(sessionChangeset),
				turn: describeChanges(turnChangeset),
			};
			const deltasAfterEdit = measure(() => {
				for (let i = 0; i < 5; i++) {
					send({ type: ActionType.ChatDelta, turnId: 't1', partId: 'p1', content: `more-${i} ` });
				}
			});

			// 3. Outside-workspace-only edit does not emit downstream because filtered changes are unchanged.
			const outsideWorkspaceEdit = measure(() => {
				send(chatToolCallStart('t1', 'tc-outside', 'edit', 'Edit File'));
				send(chatToolCallReady('t1', 'tc-outside', 'Editing scratch.ts'));
				send(chatToolCallComplete('t1', 'tc-outside', {
					success: true,
					pastTenseMessage: 'Edited scratch.ts',
					content: [{
						type: ToolResultContentType.FileEdit,
						after: { uri: 'file:///outside/scratch.ts', content: { uri: 'session-db://outside/1' } },
						diff: { added: 4, removed: 0 },
					}],
				}));
			});

			// 4. Subsequent edit update and rename (renamedFromUri) propagate to streaming-change merging.
			const editUpdate = measure(() => {
				send(chatToolCallStart('t1', 'tc-2', 'edit', 'Edit File'));
				send(chatToolCallReady('t1', 'tc-2', 'Editing live.ts again'));
				send(chatToolCallComplete('t1', 'tc-2', {
					success: true,
					pastTenseMessage: 'Edited live.ts',
					content: [{
						type: ToolResultContentType.FileEdit,
						after: { uri: 'file:///repo/live.ts', content: { uri: 'session-db://live/2' } },
						diff: { added: 5, removed: 1 },
					}],
				}));
			});
			const renameEdit = measure(() => {
				send(chatToolCallStart('t1', 'tc-3', 'rename', 'Rename File'));
				send(chatToolCallReady('t1', 'tc-3', 'Renaming base.ts'));
				send(chatToolCallComplete('t1', 'tc-3', {
					success: true,
					pastTenseMessage: 'Renamed base.ts',
					content: [{
						type: ToolResultContentType.FileEdit,
						before: { uri: 'file:///repo/base.ts', content: { uri: 'session-db://turn-before/base.ts' } },
						after: { uri: 'file:///repo/renamed.ts', content: { uri: 'session-db://turn-after/renamed.ts' } },
						diff: { added: 1, removed: 1 },
					}],
				}));
			});
			const afterUpdateAndRename = {
				session: describeChanges(sessionChangeset),
				turn: describeChanges(turnChangeset),
			};

			// 5. Turn completion emits undefined and retains live changes until authoritative snapshot arrives;
			//    new turn IDs (even with empty changes) still emit.
			const turnComplete = measure(() => send(chatTurnComplete('t1', 10)));
			const retainedAfterComplete = describeChanges(sessionChangeset);
			sessionChangesetSub.set({ status: ChangesetStatus.Ready, files: [baseFile] });
			const afterAuthoritativeReady = describeChanges(sessionChangeset);

			const nextTurnStart = measure(() => send(chatTurnStarted('t2', 'Second turn')));
			const directTurnIdSwitch = measure(() => {
				chatSub.handleSnapshot({
					...chatSub.verifiedValue!,
					activeTurn: {
						id: 't3',
						startedAt: new Date(0).toISOString(),
						message: { text: 'Third turn', origin: { kind: MessageKind.User } },
						responseParts: [],
						usage: undefined,
					},
				}, seq++);
			});

			assert.deepStrictEqual({
				turnStart,
				deltasBeforeEdit,
				firstEdit,
				afterFirstEdit,
				deltasAfterEdit,
				outsideWorkspaceEdit: outsideWorkspaceEdit.currentTurnEmissions,
				editUpdate,
				renameEdit,
				afterUpdateAndRename,
				turnComplete,
				retainedAfterComplete,
				afterAuthoritativeReady,
				nextTurnStart,
				directTurnIdSwitch,
				finalTurnId: currentTurnChanges.get()?.id,
			}, {
				turnStart: { currentTurnEmissions: 1, lastTurnReads: 1 },
				deltasBeforeEdit: { currentTurnEmissions: 0, lastTurnReads: 0 },
				firstEdit: { currentTurnEmissions: 1, lastTurnReads: 1 },
				afterFirstEdit: {
					session: [
						{ uri: 'file:///repo/base.ts', original: 'readonly-content://baseline/base.ts', insertions: 3, deletions: 1 },
						{ uri: 'file:///repo/live.ts', original: undefined, insertions: 2, deletions: 0 },
					],
					turn: [
						{ uri: 'file:///repo/live.ts', original: undefined, insertions: 2, deletions: 0 },
					],
				},
				deltasAfterEdit: { currentTurnEmissions: 0, lastTurnReads: 0 },
				outsideWorkspaceEdit: 0,
				editUpdate: { currentTurnEmissions: 1, lastTurnReads: 1 },
				renameEdit: { currentTurnEmissions: 1, lastTurnReads: 1 },
				afterUpdateAndRename: {
					session: [
						{ uri: 'file:///repo/renamed.ts', original: 'readonly-content://baseline/base.ts', insertions: 3, deletions: 1 },
						{ uri: 'file:///repo/live.ts', original: undefined, insertions: 7, deletions: 1 },
					],
					turn: [
						{ uri: 'file:///repo/live.ts', original: undefined, insertions: 7, deletions: 1 },
						{ uri: 'file:///repo/renamed.ts', original: 'readonly-content://turn-before/base.ts', insertions: 1, deletions: 1 },
					],
				},
				turnComplete: { currentTurnEmissions: 1, lastTurnReads: 0 },
				retainedAfterComplete: [
					{ uri: 'file:///repo/renamed.ts', original: 'readonly-content://baseline/base.ts', insertions: 3, deletions: 1 },
					{ uri: 'file:///repo/live.ts', original: undefined, insertions: 7, deletions: 1 },
				],
				afterAuthoritativeReady: [
					{ uri: 'file:///repo/base.ts', original: 'readonly-content://baseline/base.ts', insertions: 3, deletions: 1 },
				],
				nextTurnStart: { currentTurnEmissions: 1, lastTurnReads: 1 },
				directTurnIdSwitch: { currentTurnEmissions: 1, lastTurnReads: 1 },
				finalTurnId: 't3',
			});
		});
	});
});
