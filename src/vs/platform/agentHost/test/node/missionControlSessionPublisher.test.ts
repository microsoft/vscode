/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type { CopilotSession } from '@microsoft/copilot-sdk';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import sinon from 'sinon';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../base/common/observable.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { Promises } from '../../../../base/node/pfs.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import { FileChangeType, FileChangesEvent, type IFileService } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { type ITelemetryService, TelemetryLevel } from '../../../telemetry/common/telemetry.js';
import { IAgentHostGitService, type IGitRemote } from '../../common/agentHostGitService.js';
import { AgentHostTelemetryLevelConfigKey, type ISchema, type SchemaDefinition, type SchemaValue } from '../../common/agentHostSchema.js';
import { CopilotCliConfigKey } from '../../common/copilotCliConfig.js';
import type { ISessionDatabase, ISessionDataService } from '../../common/sessionDataService.js';
import { ActionType, type ActionEnvelope, type ChatDeltaAction } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, type ProjectInfo, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentHostTelemetryService } from '../../node/agentHostTelemetryService.js';
import type { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { CopilotSessionSync } from '../../node/copilot/copilotSessionSync.js';
import { MissionControlSessionMirror, type MissionControlMirrorEvent } from '../../node/missionControl/missionControlSessionMirror.js';
import { MissionControlSessionPublisher } from '../../node/missionControl/missionControlSessionPublisher.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

const session = 'ahp-session:/native';
const directory = URI.file('/workspace/checkout');
const localProject = { uri: URI.file('/workspace/repository').toString(), displayName: 'repository' };
const at = '2026-10-15T00:00:00Z';

function envelope(serverSeq = 1): ActionEnvelope & { readonly action: ChatDeltaAction } {
	return { channel: 'ahp-chat:/peer', action: { type: ActionType.ChatDelta, turnId: 'turn', partId: 'part', content: 'Peer delta' }, serverSeq, origin: undefined };
}

suite('MissionControlSessionPublisher', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let clock: sinon.SinonFakeTimers;
	let scratchTestRoot: string | undefined;
	setup(() => { clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
	teardown(async () => {
		sinon.restore();
		if (scratchTestRoot) {
			await fs.rm(scratchTestRoot, { recursive: true, force: true });
			scratchTestRoot = undefined;
		}
	});

	function fixture(options: {
		remotes?: readonly IGitRemote[] | null;
		project?: ProjectInfo;
		workingDirectories?: string[];
		root?: URI | false | null;
		gate?: Promise<void>;
		prepare?: ConstructorParameters<typeof MissionControlSessionPublisher>[3];
		resource?: string;
		repositoryMetadataEnabled?: boolean;
	} = {}) {
		const instantiation = store.add(new TestInstantiationService());
		const log = store.add(new NullLogService());
		const errors = sinon.spy(log, 'error');
		const state = store.add(new AgentHostStateManager(log));
		const resource = options.resource ?? session;
		state.restoreSession({
			resource, defaultChat: buildDefaultChatUri(resource), provider: 'copilotcli',
			title: 'Test', status: SessionStatus.Idle, createdAt: at, modifiedAt: at,
			project: options.project ?? localProject, workingDirectories: options.workingDirectories ?? [directory.toString()],
		}, [], creationTimeChatStorageResource);
		const reads: string[] = [];
		instantiation.stub(IAgentHostStateManager, state);
		instantiation.stub(IAgentHostGitService, new class extends TestAgentHostGitService {
			override async getRepositoryRoot(resource: URI) {
				reads.push(resource.toString());
				await options.gate;
				return options.root === false || options.root === null ? undefined : options.root ?? directory;
			}
			override hasGitRoot() {
				return constObservable(options.root === null ? undefined : options.root !== false);
			}
			override async getFetchRemotes() {
				if (options.remotes === null) {
					return undefined;
				}
				return options.remotes ?? [{ name: 'origin', url: 'git@github.com:microsoft/vscode.git' }];
			}
		}());
		instantiation.stub(ILogService, log);
		const mirror = store.add(instantiation.createInstance(MissionControlSessionMirror, 'environment', {}));
		const events: MissionControlMirrorEvent[] = [];
		store.add(mirror.attach(event => { events.push(event); }));
		let enabled = true;
		let repositoryMetadataEnabled = options.repositoryMetadataEnabled ?? true;
		const publisher = store.add(instantiation.createInstance(MissionControlSessionPublisher, mirror, () => enabled, () => repositoryMetadataEnabled, options.prepare ?? (() => undefined)));
		return {
			state, publisher, mirror, events, reads, errors,
			frames: () => events.flatMap(event => event.event === 'sessionEvents' ? [event.data] : []),
			setEnabled: (value: boolean) => { enabled = value; },
			setRepositoryMetadataEnabled: (value: boolean) => { repositoryMetadataEnabled = value; },
		};
	}

	for (const scenario of ['sync first', 'environment already shared', 'delayed claim', 'lost enable response', 'restart after lost enable response', 'claim mismatch', 'export refused', 'excluded repository', 'sync disabled after registration', 'sync disabled during confirmation', 'sync disabled before claim is known', 'telemetry disabled after registration', 'fork from reserved session', 'workspace opt-in', 'workspace opt-out', 'workspace exclusion before registration', 'workspace exclusion after registration', 'workspace opt-in denied by policy', 'workspace opt-in denied by telemetry', 'workspace unreadable', 'workspace policy disabled after registration', 'workspace opt-out on resume', 'desktop resume without workspace metadata', 'folderless export', 'folderless export through a symlinked scratch ancestor', 'folderless policy opt-out', 'folderless chat moved before resume', 'folderless with repository exclusions', 'folderless exclusions added during export', 'folder-backed chat without a repository', 'folder-backed chat without a repository but with exclusions', 'local repository without remotes', 'non-GitHub remote', 'Git remote lookup failed', 'GitHub remote with a trailing slash', 'excluded GitHub remote without SDK repository metadata'] as const) {
		test(`coordinates the SDK export and the existing environment mirror: ${scenario}`, async () => {
			const sdkId = 'c0fb9a4a-3f2a-4a43-995f-7492133be4e1';
			const resource = URI.parse(`ahp-session:/${sdkId}`);
			const key = resource.toString();
			{
				const folderless = scenario.startsWith('folderless ');
				const hasNoGitRoot = folderless || scenario.startsWith('folder-backed chat without a repository');
				const missingSdkRepository = hasNoGitRoot || ['local repository without remotes', 'non-GitHub remote', 'Git remote lookup failed', 'excluded GitHub remote without SDK repository metadata'].includes(scenario);
				const hasRepositoryExclusions = ['excluded repository', 'excluded GitHub remote without SDK repository metadata', 'folderless with repository exclusions', 'folder-backed chat without a repository but with exclusions'].includes(scenario);
				let scratchDirectory = URI.file('/copilot/chats/test');
				let workingDirectory = folderless ? scratchDirectory : directory;
				if (scenario === 'folderless export through a symlinked scratch ancestor') {
					scratchTestRoot = await fs.mkdtemp(join(tmpdir(), 'copilot-sync-'));
					const target = join(scratchTestRoot, 'real');
					const link = join(scratchTestRoot, 'link');
					await fs.mkdir(join(target, 'scratch'), { recursive: true });
					await fs.symlink(target, link, 'junction');
					scratchDirectory = URI.file(join(link, 'scratch'));
					workingDirectory = URI.file(await Promises.realpath(scratchDirectory.fsPath, { strict: true }));
				}
				const metadata = new Map<string, string>();
				const settings: Record<string, unknown> = {
					[CopilotCliConfigKey.SessionSyncEnabled]: scenario !== 'workspace opt-in',
					[CopilotCliConfigKey.SessionSyncPolicy]: scenario === 'workspace opt-in denied by policy' || scenario === 'folderless policy opt-out' ? 'disabled' : scenario === 'workspace opt-in denied by telemetry' ? 'enabled' : 'unmanaged',
					[CopilotCliConfigKey.SessionSyncExcludeRepositories]: hasRepositoryExclusions ? ['test-org/*'] : [],
					[AgentHostTelemetryLevelConfigKey]: scenario === 'workspace opt-in denied by telemetry' ? 'off' : 'all',
				};
				const settingsChanged = store.add(new Emitter<void>());
				const fileChanges = store.add(new Emitter<FileChangesEvent>());
				const files = store.add(new FileService(store.add(new NullLogService())));
				store.add(files.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
				const workspace = scenario.startsWith('workspace ') ? scenario === 'workspace opt-in'
					? { kind: 'workspace' as const, uri: URI.file('/workspace/test.code-workspace') }
					: { kind: 'folder' as const, uri: directory }
					: undefined;
				const settingsFile = workspace?.kind === 'workspace' ? workspace.uri : URI.file('/workspace/checkout/.vscode/settings.json');
				if (workspace && scenario !== 'workspace unreadable') {
					const contents = {
						'chat.sessionSync.enabled': scenario !== 'workspace opt-out',
						'chat.sessionSync.excludeRepositories': scenario === 'workspace exclusion before registration' ? ['test-org/*'] : [],
					};
					await files.writeFile(settingsFile, VSBuffer.fromString(JSON.stringify(workspace.kind === 'workspace' ? { settings: contents } : contents)));
				} else if (scenario === 'workspace unreadable') {
					await files.writeFile(settingsFile, VSBuffer.fromString('{ "chat.sessionSync.enabled": false,'));
				}
				const telemetry = store.add(new AgentHostTelemetryService(new class extends mock<ITelemetryService>() {
					override readonly telemetryLevel = TelemetryLevel.USAGE;
					override readonly msftInternal = false;
				}()));
				const sync = new CopilotSessionSync(
					new class extends mock<IAgentConfigurationService>() {
						override onDidRootConfigChange = settingsChanged.event;
						override getRootValue<D extends SchemaDefinition, K extends keyof D & string>(schema: ISchema<D>, name: K): SchemaValue<D[K]> | undefined {
							const value = settings[name];
							if (value === undefined) {
								return undefined;
							}
							schema.assertValid(name, value);
							return value;
						}
					}(),
					new class extends mock<ISessionDataService>() {
						override openDatabase() {
							return {
								object: new class extends mock<ISessionDatabase>() {
									override async getMetadata(name: string) { return metadata.get(name); }
									override async setMetadata(name: string, value: string) { metadata.set(name, value); }
								}(),
								dispose() { },
							};
						}
						override async tryOpenDatabase() { return this.openDatabase(); }
					}(),
					new class extends TestAgentHostGitService {
						override async getRepositoryRoot() {
							return hasNoGitRoot ? undefined : workingDirectory;
						}
						override hasGitRoot() {
							return constObservable(!hasNoGitRoot);
						}
						override async getFetchRemoteUrls() {
							switch (scenario) {
								case 'Git remote lookup failed': return undefined;
								case 'local repository without remotes': return [];
								case 'non-GitHub remote': return ['git@gitlab.com:test-org/repository.git'];
								case 'GitHub remote with a trailing slash': return ['https://github.com/test-org/repository.git/'];
								case 'excluded GitHub remote without SDK repository metadata': return ['ssh://git@github.com:2222/test-org/repository.git'];
								default: return ['https://github.com/test-org/repository'];
							}
						}
					}(),
					store.add(new NullLogService()),
					new class extends mock<IFileService>() {
						override readFile(...args: Parameters<IFileService['readFile']>) { return files.readFile(...args); }
						override createWatcher() { return { onDidChange: fileChanges.event, dispose() { } }; }
					}(),
					telemetry,
					missingSdkRepository || scenario === 'desktop resume without workspace metadata',
				);
				const scope = folderless ? { kind: 'workspaceless' as const } : workspace ?? (missingSdkRepository ? { kind: 'folder' as const, uri: directory } : undefined);
				if (scenario === 'workspace opt-out' || scenario === 'workspace unreadable') {
					const otherSession = URI.parse('ahp-session:/e0946483-b638-4255-b53b-5032962d16fb');
					assert.deepStrictEqual([await sync.reserve(resource, workspace), await sync.reserve(otherSession)], [false, true]);
					return;
				}
				if (scenario === 'workspace opt-in denied by policy' || scenario === 'workspace opt-in denied by telemetry' || scenario === 'folderless policy opt-out') {
					assert.strictEqual(await sync.reserve(resource, scope), false);
					return;
				}
				const requests: { mode?: string }[] = [];
				const exportStopped = new DeferredPromise<void>();
				const workspaceRead = new DeferredPromise<void>();
				let claim: string | undefined;
				const disable = sinon.spy(() => {
					if (scenario === 'sync disabled during confirmation') {
						claim = sdkId;
					}
					return exportStopped.complete();
				});
				const delayedClaim = ['delayed claim', 'sync disabled during confirmation', 'sync disabled before claim is known'].includes(scenario);
				const rpc = new class extends mock<CopilotSession['rpc']>() {
					override metadata = new class extends mock<CopilotSession['rpc']['metadata']>() {
						override snapshot = async () => {
							return {
								sessionId: sdkId, workspacePath: null, workingDirectory: workingDirectory.fsPath,
								workspace: missingSdkRepository ? { id: sdkId } : { id: sdkId, repository: 'test-org/repository' }, isRemote: false, alreadyInUse: false,
								startTime: at, modifiedTime: at, currentMode: 'interactive' as const, sessionLimits: null,
							};
						};
					}();
					override remote = new class extends mock<CopilotSession['rpc']['remote']>() {
						override enable = async (request: Parameters<CopilotSession['rpc']['remote']['enable']>[0]) => {
							requests.push(request);
							if (scenario === 'export refused') {
								return { started: false, remoteSteerable: false, warning: 'Org policy refused export' };
							}
							if (scenario === 'lost enable response' || (scenario === 'restart after lost enable response' && requests.length === 1)) {
								throw new Error('SDK connection lost');
							}
							if (!delayedClaim) {
								claim = scenario === 'claim mismatch' ? 'different-id' : sdkId;
							}
							return { started: true, remoteSteerable: false };
						};
						override disable = disable;
					}();
					override workspaces = new class extends mock<CopilotSession['rpc']['workspaces']>() {
						override getWorkspace = async () => {
							const workspace = claim ? { id: sdkId, mc_session_id: claim, mc_task_id: 'task' } : { id: sdkId };
							void workspaceRead.complete();
							if (scenario === 'restart after lost enable response' && !claim) {
								throw new Error('SDK connection closed');
							}
							return { workspace };
						};
					}();
				}();
				if (scenario === 'desktop resume without workspace metadata') {
					metadata.set(`copilot.historySync.${sdkId}`, 'verified');
					claim = sdkId;
				} else {
					assert.ok(await sync.reserve(resource, scope));
				}
				if (scenario === 'fork from reserved session') {
					const fork = 'ahp-session:/e0946483-b638-4255-b53b-5032962d16fb';
					// The fixture reads the same metadata for the fork as a copied database would.
					const f = fixture({ resource: fork, prepare: uri => sync.prepareForPublication(uri, CancellationToken.Cancelled) });
					f.publisher.enqueue(envelope(), fork);
					await f.publisher.registerSession(fork);
					clock.runAll();
					assert.deepStrictEqual(f.frames().map(frame => frame.session_id), [fork]);
					return;
				}
				const f = fixture({ resource: key, prepare: (uri, token) => sync.prepareForPublication(uri, token) });
				if (scenario === 'sync first') {
					f.setEnabled(false);
					f.publisher.enqueue(envelope(), key);
				} else {
					f.publisher.enqueue(envelope(), key);
					clock.runAll();
					assert.deepStrictEqual(f.events, []);
				}
				const sdk = { sessionId: sdkId, rpc };
				const lifetime = store.add(new DisposableStore());
				const start = () => sync.start(resource, sdk, lifetime, () => true, Event.None, true, folderless ? scratchDirectory : undefined);
				start();
				if (scenario === 'delayed claim' || scenario === 'lost enable response') {
					await workspaceRead.p;
					assert.deepStrictEqual(f.events, []);
					claim = sdkId;
					await clock.tickAsync(250);
				}
				if (scenario === 'sync disabled during confirmation' || scenario === 'sync disabled before claim is known') {
					await workspaceRead.p;
					settings[CopilotCliConfigKey.SessionSyncEnabled] = false;
					settingsChanged.fire();
					await exportStopped.p;
					if (scenario === 'sync disabled before claim is known') {
						await clock.tickAsync(0);
						assert.deepStrictEqual(f.frames(), []);
						return;
					}
				}
				if (scenario === 'restart after lost enable response') {
					await workspaceRead.p;
					await clock.tickAsync(0);
					assert.deepStrictEqual(f.events, []);
					lifetime.dispose();
					claim = sdkId;
					sync.start(resource, { sessionId: sdkId, rpc }, store.add(new DisposableStore()), () => true, Event.None, true);
				}
				if (scenario === 'sync first') {
					await sync.prepareForPublication(resource, CancellationToken.None);
					assert.deepStrictEqual(f.events, []);
					f.setEnabled(true);
					f.publisher.enqueue(envelope(), key);
				}
				if (scenario === 'claim mismatch') {
					await assert.rejects(f.publisher.registerSession(key), /did not confirm/);
				} else {
					await f.publisher.registerSession(key);
				}
				if (scenario === 'sync disabled after registration') {
					settings[CopilotCliConfigKey.SessionSyncEnabled] = false;
					settingsChanged.fire();
					await exportStopped.p;
				}
				if (scenario === 'telemetry disabled after registration') {
					telemetry.updateTelemetryLevel(TelemetryLevel.ERROR);
					await exportStopped.p;
				}
				if (scenario === 'workspace exclusion after registration') {
					await files.writeFile(settingsFile, VSBuffer.fromString('{ "chat.sessionSync.excludeRepositories": ["test-org/*"] }'));
					fileChanges.fire(new FileChangesEvent([{ type: FileChangeType.UPDATED, resource: settingsFile }], false));
					await exportStopped.p;
				}
				if (scenario === 'workspace policy disabled after registration') {
					settings[CopilotCliConfigKey.SessionSyncPolicy] = 'disabled';
					settingsChanged.fire();
					await exportStopped.p;
				}
				if (scenario === 'workspace opt-out on resume') {
					lifetime.dispose();
					await files.writeFile(settingsFile, VSBuffer.fromString('{ "chat.sessionSync.enabled": false }'));
					sync.start(resource, { sessionId: sdkId, rpc }, store.add(new DisposableStore()), () => true, Event.None, true);
					await clock.tickAsync(0);
				}
				if (scenario === 'folderless chat moved before resume') {
					lifetime.dispose();
					workingDirectory = directory;
					sync.start(resource, { sessionId: sdkId, rpc }, store.add(new DisposableStore()), () => true, Event.None, true, scratchDirectory);
					await clock.tickAsync(0);
				}
				if (scenario === 'folderless exclusions added during export') {
					settings[CopilotCliConfigKey.SessionSyncExcludeRepositories] = ['test-org/*'];
					settingsChanged.fire();
					await exportStopped.p;
				}
				clock.runAll();
				await clock.tickAsync(0);
				assert.deepStrictEqual({ requests, disabled: disable.callCount, mirrored: f.frames().map(frame => frame.session_id) }, {
					requests: hasRepositoryExclusions || ['workspace exclusion before registration', 'desktop resume without workspace metadata', 'Git remote lookup failed'].includes(scenario) ? [] : Array.from({ length: scenario === 'restart after lost enable response' ? 2 : 1 }, () => ({ mode: 'export' })),
					disabled: ['claim mismatch', 'sync disabled after registration', 'sync disabled during confirmation', 'telemetry disabled after registration', 'workspace exclusion after registration', 'workspace policy disabled after registration', 'folderless exclusions added during export'].includes(scenario) ? 1 : 0,
					mirrored: scenario === 'claim mismatch' ? [] : [key],
				});
			}
		});
	}

	for (const [remote, uri, displayName] of [
		['https://github.com/microsoft/vscode.git', 'https://github.com/microsoft/vscode', 'microsoft/vscode'],
		['git@github.com:microsoft/vscode.git', 'https://github.com/microsoft/vscode', 'microsoft/vscode'],
		['ssh://git@github.com:2222/microsoft/vscode.git', 'https://github.com/microsoft/vscode', 'microsoft/vscode'],
		['https://user:password@github.com:8443/microsoft/vscode.git', 'https://github.com/microsoft/vscode', 'microsoft/vscode'],
		['git@acme.ghe.com:team/repo.git', 'https://acme.ghe.com/team/repo', 'team/repo'],
		['https://other.example/team/repo.git', 'https://other.example/team/repo', 'team/repo'],
		['https://dev.azure.com/organization/project/repo', 'https://dev.azure.com/organization/project/repo', 'organization/project/repo'],
	] as const) {
		test(`projects ${remote} without rewriting its host`, async () => {
			const f = fixture({ remotes: [{ name: 'origin', url: remote }] });
			f.publisher.enqueue(envelope(), session);
			await f.publisher.registerSession(session);
			clock.runAll();
			assert.deepStrictEqual({
				projects: f.frames().map(frame => frame.project),
				localProject: f.state.getSessionSummary(session)?.project,
			}, {
				projects: [{ uri, display_name: displayName }],
				localProject,
			});
		});
	}

	test('shares one resolution across both first-frame namespaces, snapshots pending actions, and retains it for backfill', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		const ready = f.publisher.registerSession(session);
		const action = envelope();
		f.publisher.enqueue(action, session);
		if (action.action.type === ActionType.ChatDelta) {
			action.action.content = 'Mutated after dispatch';
		}
		f.publisher.enqueue(envelope(2), session);
		clock.tick(1);
		assert.deepStrictEqual(f.events, []);
		await gate.complete();
		await ready;
		f.mirror.reserveSdkSequences(session, 0, 1024);
		f.mirror.enqueueSdk(session, { type: 'session.idle', data: {} }, at);
		clock.runAll();
		f.mirror.backfill({ kind: 'backfill_request', environment_id: 'environment', session_id: session, ns: 'ahp', from_seq: 0, to_seq: 1, request_id: 'backfill' });
		clock.runAll();
		assert.deepStrictEqual({
			reads: f.reads,
			frames: f.frames().map(frame => ({
				ns: frame.ns, session: frame.session_id, project: frame.project,
				seq: frame.seq, payload: frame.payload,
			})),
		}, {
			reads: [directory.toString()],
			frames: [
				...['ahp', 'sdk', 'ahp', 'ahp', 'ahp'].map((ns, index) => ({
					ns, session,
					project: { uri: 'https://github.com/microsoft/vscode', display_name: 'microsoft/vscode' },
					seq: [0, 0, 1, 0, 1][index],
					payload: ns === 'sdk' ? { type: 'session.idle', data: {} }
						: { kind: 'message', data: JSON.parse(JSON.stringify(envelope([1, 0, 2, 1, 2][index]))) },
				})),
			],
		});
	});

	for (const project of [localProject, { uri: 'https://github.com/microsoft/vscode', displayName: 'vscode' }]) {
		test(`omits repository metadata from both namespaces and backfill without Git probes: ${project.uri}`, async () => {
			const f = fixture({ project, repositoryMetadataEnabled: false, root: null, remotes: null });
			f.publisher.enqueue(envelope(), session);
			await f.publisher.registerSession(session);
			f.setRepositoryMetadataEnabled(true);
			f.mirror.reserveSdkSequences(session, 0, 1024);
			f.mirror.enqueueSdk(session, { type: 'session.idle', data: {} }, at);
			clock.runAll();
			f.mirror.backfill({ kind: 'backfill_request', environment_id: 'environment', session_id: session, ns: 'ahp', from_seq: 0, to_seq: 0, request_id: 'backfill' });
			clock.runAll();
			assert.deepStrictEqual({
				reads: f.reads,
				frames: f.frames().map(frame => ({ ns: frame.ns, project: frame.project, payload: frame.payload })),
				localProject: f.state.getSessionSummary(session)?.project,
				errors: f.errors.callCount,
			}, {
				reads: [],
				frames: [
					{ ns: 'ahp', project: undefined, payload: { kind: 'message', data: JSON.parse(JSON.stringify(envelope())) } },
					{ ns: 'sdk', project: undefined, payload: { type: 'session.idle', data: {} } },
					{ ns: 'ahp', project: undefined, payload: { kind: 'message', data: JSON.parse(JSON.stringify(envelope())) } },
				],
				localProject: project,
				errors: 0,
			});
		});
	}

	for (const remotes of [
		[],
		[{ name: 'upstream', url: 'https://github.com/microsoft/vscode' }],
		[{ name: 'origin', url: '/local/repository.git' }],
		[{ name: 'origin', url: 'C:/repos/example.git' }],
		[{ name: 'origin', url: 'C:\\repos\\example.git' }],
	]) {
		test(`retains local checkout identity without a usable origin: ${JSON.stringify(remotes)}`, async () => {
			const f = fixture({ remotes });
			f.publisher.enqueue(envelope(), session);
			await f.publisher.registerSession(session);
			clock.runAll();
			assert.deepStrictEqual(f.frames().map(frame => frame.project), [{ uri: localProject.uri, display_name: 'repository' }]);
		});
	}

	test('omits project outside Git', async () => {
		const f = fixture({ root: false });
		f.publisher.enqueue(envelope(), session);
		await f.publisher.registerSession(session);
		clock.runAll();
		assert.deepStrictEqual(f.frames().map(frame => frame.project), [undefined]);
	});

	test('accepts an already canonical host project without a local directory', async () => {
		const f = fixture({ project: { uri: 'https://github.com/microsoft/vscode', displayName: 'vscode' }, workingDirectories: [] });
		f.publisher.enqueue(envelope(), session);
		await f.publisher.registerSession(session);
		clock.runAll();
		assert.deepStrictEqual({ reads: f.reads, projects: f.frames().map(frame => frame.project) }, {
			reads: [], projects: [{ uri: 'https://github.com/microsoft/vscode', display_name: 'microsoft/vscode' }],
		});
	});

	test('does no project work while disabled and does not publish buffered frames after withdrawal', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		f.setEnabled(false);
		f.publisher.enqueue(envelope(), session);
		assert.deepStrictEqual(f.reads, []);
		f.setEnabled(true);
		f.publisher.enqueue(envelope(), session);
		f.setEnabled(false);
		await gate.complete();
		await f.publisher.registerSession(session);
		clock.runAll();
		assert.deepStrictEqual({ frames: f.frames(), failure: f.mirror.getSessionStatus(session).failure }, {
			frames: [], failure: { namespace: 'ahp', reason: 'source_lag', skipped: 1 },
		});
	});

	test('bounds pending frames and reports integrity loss rather than publishing incomplete history', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		for (let index = 0; index < 257; index++) {
			f.publisher.enqueue(envelope(index), session);
		}
		await gate.complete();
		await f.publisher.registerSession(session);
		clock.runAll();
		assert.deepStrictEqual({
			frames: f.frames(), errors: f.errors.callCount, failure: f.mirror.getSessionStatus(session).failure,
		}, { frames: [], errors: 2, failure: { namespace: 'ahp', reason: 'source_lag', skipped: 1 } });
	});

	test('reports actions skipped during a temporary withdrawal before project resolution completes', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		f.publisher.enqueue(envelope(1), session);
		f.setEnabled(false);
		f.publisher.enqueue(envelope(2), session);
		f.setEnabled(true);
		f.publisher.enqueue(envelope(3), session);
		await gate.complete();
		await f.publisher.registerSession(session);
		clock.runAll();
		assert.deepStrictEqual({ frames: f.frames(), failure: f.mirror.getSessionStatus(session).failure }, {
			frames: [], failure: { namespace: 'ahp', reason: 'source_lag', skipped: 1 },
		});
	});

	test('reports a failed action snapshot as integrity loss before draining buffered actions', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		const circular: Record<string, object> = {};
		circular.self = circular;
		const action = envelope(2);
		f.publisher.enqueue(envelope(1), session);
		f.publisher.enqueue({ ...action, action: { ...action.action, _meta: circular } }, session);
		f.publisher.enqueue(envelope(3), session);
		await gate.complete();
		await f.publisher.registerSession(session);
		clock.runAll();
		assert.deepStrictEqual({
			frames: f.frames(), errors: f.errors.callCount, failure: f.mirror.getSessionStatus(session).failure,
		}, { frames: [], errors: 2, failure: { namespace: 'ahp', reason: 'source_lag', skipped: 1 } });
	});

	test('does not register a late resolution after disposal', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		f.publisher.enqueue(envelope(), session);
		const ready = f.publisher.registerSession(session);
		f.publisher.dispose();
		await gate.complete();
		await assert.rejects(ready, /Canceled/);
		clock.runAll();
		assert.deepStrictEqual({ events: f.events, sessions: f.mirror.statistics.sessions, errors: f.errors.callCount }, { events: [], sessions: 0, errors: 0 });
	});

	test('reports a failed repository lookup without creating an incorrectly unassociated MC record', async () => {
		const gate = new DeferredPromise<void>();
		const f = fixture({ gate: gate.p });
		f.publisher.enqueue(envelope(), session);
		const ready = f.publisher.registerSession(session);
		await gate.error(new Error('Git unavailable'));
		await assert.rejects(ready, /Git unavailable/);
		f.publisher.enqueue(envelope(2), session);
		clock.runAll();
		assert.deepStrictEqual({ events: f.events, sessions: f.mirror.statistics.sessions, errors: f.errors.callCount }, { events: [], sessions: 0, errors: 1 });
	});

	for (const probe of ['root', 'remotes'] as const) {
		test(`retries a failed repository ${probe} lookup and shares the recovered registration`, async () => {
			const options: Parameters<typeof fixture>[0] = { [probe]: null };
			const f = fixture(options);
			await assert.rejects(f.publisher.registerSession(session), /could not be resolved/);
			await assert.rejects(f.publisher.registerSession(session), /could not be resolved/);

			delete options[probe];
			const gate = new DeferredPromise<void>();
			options.gate = gate.p;
			const ready = f.publisher.registerSession(session);
			assert.strictEqual(f.publisher.registerSession(session), ready);
			f.publisher.enqueue(envelope(), session);
			await gate.complete();
			await ready;
			assert.strictEqual(f.publisher.registerSession(session), ready);
			clock.runAll();

			assert.deepStrictEqual({
				reads: f.reads,
				projects: f.frames().map(frame => frame.project),
				failure: f.mirror.getSessionStatus(session).failure,
			}, {
				reads: Array.from({ length: 3 }, () => directory.toString()),
				projects: [{ uri: 'https://github.com/microsoft/vscode', display_name: 'microsoft/vscode' }],
				failure: undefined,
			});
		});
	}

	test('retains AHP integrity loss while recovering SDK publication after a failed lookup', async () => {
		const options = { root: null as URI | null };
		const f = fixture(options);
		f.publisher.enqueue(envelope(), session);
		await assert.rejects(f.publisher.registerSession(session), /could not be resolved/);
		f.publisher.enqueue(envelope(2), session);
		assert.deepStrictEqual(f.reads, [directory.toString()]);

		options.root = directory;
		await f.publisher.registerSession(session);
		f.publisher.enqueue(envelope(3), session);
		f.mirror.reserveSdkSequences(session, 0, 1024);
		f.mirror.enqueueSdk(session, { type: 'session.idle', data: {} }, at);
		clock.runAll();

		assert.deepStrictEqual({
			reads: f.reads,
			frames: f.frames().map(frame => ({ ns: frame.ns, payload: frame.payload })),
			failure: f.mirror.getSessionStatus(session).failure,
		}, {
			reads: [directory.toString(), directory.toString()],
			frames: [{ ns: 'sdk', payload: { type: 'session.idle', data: {} } }],
			failure: { namespace: 'ahp', reason: 'source_lag', skipped: 2 },
		});
	});

	for (const options of [{ root: null }, { remotes: null }]) {
		test(`does not freeze missing repository identity after an inconclusive Git probe: ${JSON.stringify(options)}`, async () => {
			const f = fixture(options);
			f.publisher.enqueue(envelope(), session);
			await assert.rejects(f.publisher.registerSession(session), /could not be resolved/);
			clock.runAll();
			assert.deepStrictEqual({ events: f.events, sessions: f.mirror.statistics.sessions, errors: f.errors.callCount }, { events: [], sessions: 0, errors: 1 });
		});
	}
});
