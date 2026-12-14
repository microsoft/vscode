/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { TestExperimentTriggerTelemetryService } from '../../../telemetry/test/common/experimentTriggerTestUtils.js';
import { buildChatCheckpointRefName, buildCheckpointRefName } from '../../common/agentHostCheckpointService.js';
import { IAgentHostGitService } from '../../common/agentHostGitService.js';
import { AgentHostGitTurnCheckpointsConfigKey, type ISchema, type SchemaDefinition, type SchemaValue } from '../../common/agentHostSchema.js';
import { IAgentHostChatRowStore, IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { AgentHostGitTurnCheckpointsSettingId, AgentSession } from '../../common/agentService.js';
import { CopilotCliVSCodeAssignmentContextKey } from '../../common/copilotCliConfig.js';
import { ISessionDataService, IWillDeleteSessionDataEvent, SESSION_CHECKPOINT_REPOSITORIES_METADATA_KEY } from '../../common/sessionDataService.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostCheckpointService } from '../../node/agentHostCheckpointService.js';
import { SessionDatabase } from '../../node/sessionDatabase.js';
import { createNoopGitService, createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';

class CheckpointTestDatabase extends TestSessionDatabase {
	private readonly checkpointRefs = new Map<string, string>();

	constructor(private readonly previousCheckpointRef: string | undefined) {
		super();
	}

	override async setTurnCheckpointRef(turnId: string, ref: string): Promise<void> {
		this.checkpointRefs.set(turnId, ref);
	}

	override async getTurnCheckpointRef(turnId: string): Promise<string | undefined> {
		return this.checkpointRefs.get(turnId);
	}

	override async getPreviousCheckpointRef(): Promise<string | undefined> {
		return this.previousCheckpointRef;
	}

	override async getAllCheckpointRefs(): Promise<string[]> {
		return [this.previousCheckpointRef, ...this.checkpointRefs.values()].filter((ref): ref is string => ref !== undefined);
	}
}

class CheckpointTestConfigurationService extends mock<IAgentConfigurationService>() {
	/** Carries the workbench's assignment context, so experiment triggers are logged immediately. */
	readonly rootConfig: Record<string, unknown>;
	override readonly onDidRootConfigChange = Event.None;

	constructor(private readonly workingDirectory: URI, gitTurnCheckpoints = true) {
		super();
		this.rootConfig = { [AgentHostGitTurnCheckpointsConfigKey]: gitTurnCheckpoints, [CopilotCliVSCodeAssignmentContextKey]: 'assignment-context' };
	}

	override getEffectiveWorkingDirectories(): string[] {
		return [this.workingDirectory.toString()];
	}

	override getRootValue<D extends SchemaDefinition, K extends keyof D & string>(schema: ISchema<D>, key: K): SchemaValue<D[K]> | undefined {
		const value = this.rootConfig[key];
		return schema.validate(key, value) ? value : undefined;
	}

	override getRootConfigValues(): Readonly<Record<string, unknown>> {
		return this.rootConfig;
	}
}

/** A chat recorded by exactly one session (e.g. one that moved there), with its own storage. */
interface IRecordedChat {
	readonly session: URI;
	readonly storage: URI;
	readonly isDefault: boolean;
}

/**
 * Central chat records: `peers` maps a peer chat to its storage; `recorded` maps a chat
 * to the one session that records it; any other chat is the default chat, stored in the
 * session database.
 */
function createCheckpointStateStore(peers: ReadonlyMap<string, URI> = new Map(), recorded: ReadonlyMap<string, IRecordedChat> = new Map()): IAgentHostSessionStateStore {
	return new class extends mock<IAgentHostSessionStateStore>() {
		override readonly chatRows = new class extends mock<IAgentHostChatRowStore>() {
			override async storageOf(session: URI, chat: URI) {
				const record = recorded.get(chat.toString());
				if (record) {
					return record.session.toString() === session.toString() ? { storage: record.storage, isDefault: record.isDefault } : undefined;
				}
				const storage = peers.get(chat.toString());
				// The recorded default chat of every fixture session is its `ahp-chat://default/…` chat; other unknown chats are not recorded.
				return storage ? { storage, isDefault: false } : chat.authority === 'default' ? { storage: session, isDefault: true } : undefined;
			}
		}();
	}();
}

suite('AgentHostCheckpointService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createTestService(captureWorkingTreeAsTree: (repositoryRoot: URI) => Promise<string | undefined>, options?: {
		baseline?: boolean;
		previous?: boolean;
		failCommitTree?: (tree: string) => boolean;
		failOpenDatabaseAt?: number;
		repositoryRootOf?: (workingDirectory: URI) => URI;
		peers?: ReadonlyMap<string, URI>;
		recorded?: ReadonlyMap<string, IRecordedChat>;
		gitTurnCheckpoints?: boolean;
		telemetryService?: ITelemetryService;
	}) {
		const session = AgentSession.uri('copilot', 'session');
		const chat = URI.parse('ahp-chat://default/session');
		const workingDirectory = URI.file('/workspace');
		const repositoryRoot = URI.file('/workspace');
		const sanitizedSessionId = AgentSession.id(session);
		const baselineRef = buildCheckpointRefName(sanitizedSessionId, 0);
		const previousRef = buildCheckpointRefName(sanitizedSessionId, 4);
		const hasBaseline = options?.baseline !== false;
		const hasPrevious = options?.previous !== false;
		const database = new CheckpointTestDatabase(hasPrevious ? previousRef : undefined);
		const refs = new Map<string, string>();
		if (hasBaseline) {
			refs.set(baselineRef, 'baseline-commit');
		}
		if (hasPrevious) {
			refs.set(previousRef, 'previous-turn-commit');
		}
		const parents = new Map<string, string>();
		const commitCalls: Array<{ tree: string; parent: string | undefined }> = [];

		const gitService: IAgentHostGitService = {
			...createNoopGitService(),
			getRepositoryRoot: async workingDirectory => options?.repositoryRootOf?.(workingDirectory) ?? repositoryRoot,
			captureWorkingTreeAsTree,
			commitTree: async (_root, tree, parent) => {
				commitCalls.push({ tree, parent });
				if (options?.failCommitTree?.(tree)) {
					return undefined;
				}
				const commit = `commit-${commitCalls.length}`;
				if (parent) {
					parents.set(commit, parent);
				}
				return commit;
			},
			updateRef: async (_root, ref, oid) => { refs.set(ref, oid); },
			revParse: async (_root, expression) => {
				if (expression.endsWith('^')) {
					const commit = refs.get(expression.slice(0, -1));
					return commit ? parents.get(commit) : undefined;
				}
				return refs.get(expression);
			},
		};
		const dataService = createSessionDataService(database);
		let openDatabaseCount = 0;
		const configurationService = new CheckpointTestConfigurationService(workingDirectory, options?.gitTurnCheckpoints);
		const service = store.add(new AgentHostCheckpointService(
			{
				...dataService,
				openDatabase: session => {
					openDatabaseCount++;
					if (openDatabaseCount === options?.failOpenDatabaseAt) {
						throw new Error('open failed');
					}
					return dataService.openDatabase(session);
				},
			},
			configurationService,
			gitService,
			new NullLogService(),
			createCheckpointStateStore(options?.peers, options?.recorded),
			options?.telemetryService ?? NullTelemetryService,
		));
		return { chat, commitCalls, configurationService, database, gitService, previousRef, refs, session, service, workingDirectory };
	}

	test('captures a shared repository once per phase and takes fresh snapshots on later turns', async () => {
		let captures = 0;
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => `tree-${++captures}`);
		const directories = [workingDirectory, URI.joinPath(workingDirectory, 'one'), URI.joinPath(workingDirectory, 'two')];

		for (const turnId of ['turn-5', 'turn-6']) {
			await service.captureTurnStartCheckpoint(session, chat, turnId, directories);
			await service.captureTurnCheckpoint(session, chat, turnId, directories);
		}

		assert.deepStrictEqual({ captures, trees: commitCalls.map(call => call.tree) }, {
			captures: 4,
			trees: ['tree-1', 'tree-2', 'tree-3', 'tree-4'],
		});
	});

	test('exposes a turn start after its queued capture completes', async () => {
		const { chat, session, service, workingDirectory } = createTestService(async () => 'start-tree');

		const capture = service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		const state = await service.getTurnStartCheckpointState(session, chat, 'turn-5');
		await capture;

		assert.deepStrictEqual(state, [{ repository: workingDirectory, tree: 'start-tree' }]);
	});

	test('waits for queued end capture before resolving a checkpoint pair', async () => {
		let capture = 0;
		const { chat, session, service, workingDirectory } = createTestService(async () => `tree-${++capture}`);
		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);

		const endCapture = service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		const pair = await service.waitForTurnCheckpointPair(session, chat, 'turn-5', workingDirectory);
		await endCapture;

		assert.deepStrictEqual(pair, {
			parent: 'commit-1',
			current: 'refs/agents/session/checkpoints/turn/5',
		});
	});

	test('checks an existing baseline once per repository in each operation', async () => {
		const { gitService, session, service, workingDirectory } = createTestService(async () => 'tree');
		let lookups = 0;
		const revParse = gitService.revParse;
		gitService.revParse = async (...args) => {
			lookups++;
			return revParse(...args);
		};
		const directories = [workingDirectory, URI.joinPath(workingDirectory, 'one'), URI.joinPath(workingDirectory, 'two')];

		await service.captureBaselineCheckpoint(session, directories);
		await service.captureBaselineCheckpoint(session, directories);

		assert.strictEqual(lookups, 2);
	});

	test('does not merge different repository roots when capturing a turn', async () => {
		const capturedRoots: string[] = [];
		const { chat, gitService, session, service } = createTestService(async root => {
			capturedRoots.push(root.path);
			return `tree-${root.path}`;
		});
		gitService.getRepositoryRoot = async directory => directory;
		const directories = [URI.file('/checkout'), URI.file('/linked-checkout')];

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', directories);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', directories);

		assert.deepStrictEqual(capturedRoots, ['/checkout', '/linked-checkout', '/checkout', '/linked-checkout']);
	});

	test('preserves case-distinct repository roots in every checkpoint phase', async () => {
		const capturedRoots: string[] = [];
		const writtenRoots: string[] = [];
		const refs = new Map<string, Map<string, string>>();
		const { chat, gitService, session, service } = createTestService(async root => {
			capturedRoots.push(root.path);
			return `tree-${root.path}`;
		}, { baseline: false, previous: false });
		gitService.getRepositoryRoot = async directory => directory;
		gitService.revParse = async (root, expression) => refs.get(root.toString())?.get(expression);
		gitService.updateRef = async (root, ref, oid) => {
			let repositoryRefs = refs.get(root.toString());
			if (!repositoryRefs) {
				repositoryRefs = new Map();
				refs.set(root.toString(), repositoryRefs);
			}
			repositoryRefs.set(ref, oid);
			writtenRoots.push(root.path);
		};
		const directories = [URI.file('/Repo'), URI.file('/repo'), URI.file('/Repo')];

		await service.captureBaselineCheckpoint(session, directories);
		await service.captureTurnStartCheckpoint(session, chat, 'turn-1', directories);
		await service.captureTurnCheckpoint(session, chat, 'turn-1', directories);

		assert.deepStrictEqual({ capturedRoots, writtenRoots }, {
			capturedRoots: ['/Repo', '/repo', '/Repo', '/repo', '/Repo', '/repo'],
			writtenRoots: ['/Repo', '/repo', '/Repo', '/repo'],
		});
	});

	test('retries turn end through a differently cased root when the first root lookup fails', async () => {
		const capturedRoots: string[] = [];
		const writtenRoots: string[] = [];
		const { chat, database, gitService, session, service } = createTestService(async root => {
			capturedRoots.push(root.path);
			return `tree-${root.path}`;
		});
		let ending = false;
		gitService.getRepositoryRoot = async directory => {
			if (ending && directory.path === '/Repo') {
				throw new Error('root lookup failed');
			}
			return directory;
		};
		const updateRef = gitService.updateRef;
		gitService.updateRef = async (root, ref, oid) => {
			await updateRef(root, ref, oid);
			writtenRoots.push(root.path);
		};
		const directories = [URI.file('/Repo'), URI.file('/repo')];

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', directories);
		ending = true;
		await service.captureTurnCheckpoint(session, chat, 'turn-5', directories);

		assert.deepStrictEqual({
			capturedRoots,
			writtenRoots,
			checkpointPresent: !!await database.getTurnCheckpointRef('turn-5'),
		}, {
			capturedRoots: ['/Repo', '/repo', '/repo'],
			writtenRoots: ['/repo'],
			checkpointPresent: true,
		});
	});

	for (const phase of ['baseline', 'turn start', 'turn end'] as const) {
		for (const failure of ['root error', 'missing tree', 'capture error', 'missing commit', 'ref error'] as const) {
			test(`${phase} retries ${failure} through another folder before deduplicating`, async () => {
				let injectFailure = false;
				let failureInjected = false;
				let successfulWrites = 0;
				const failOnce = () => {
					if (!injectFailure || failureInjected) {
						return false;
					}
					failureInjected = true;
					return true;
				};
				const { chat, database, gitService, session, service, workingDirectory } = createTestService(async () => {
					if ((failure === 'missing tree' || failure === 'capture error') && failOnce()) {
						if (failure === 'capture error') {
							throw new Error('capture failed');
						}
						return undefined;
					}
					return 'tree';
				}, {
					baseline: phase === 'turn end',
					previous: phase === 'turn end',
					failCommitTree: () => failure === 'missing commit' && failOnce(),
				});
				const getRepositoryRoot = gitService.getRepositoryRoot;
				gitService.getRepositoryRoot = async (...args) => {
					if (failure === 'root error' && failOnce()) {
						throw new Error('root lookup failed');
					}
					return getRepositoryRoot(...args);
				};
				const updateRef = gitService.updateRef;
				gitService.updateRef = async (...args) => {
					if (failure === 'ref error' && failOnce()) {
						throw new Error('ref write failed');
					}
					await updateRef(...args);
					successfulWrites++;
				};
				const directories = [workingDirectory, URI.joinPath(workingDirectory, 'one'), URI.joinPath(workingDirectory, 'two')];
				if (phase === 'turn end') {
					await service.captureTurnStartCheckpoint(session, chat, 'turn-5', directories);
				}
				injectFailure = true;
				switch (phase) {
					case 'baseline':
						await service.captureBaselineCheckpoint(session, directories);
						break;
					case 'turn start':
						await service.captureTurnStartCheckpoint(session, chat, 'turn-5', directories);
						await service.discardTurnStartCheckpoint(session, chat, 'turn-5');
						break;
					case 'turn end':
						await service.captureTurnCheckpoint(session, chat, 'turn-5', directories);
						break;
				}

				assert.deepStrictEqual({
					failureInjected,
					successfulWrites,
					checkpointPresent: !!(phase === 'turn end'
						? await database.getTurnCheckpointRef('turn-5')
						: await service.getBaselineCheckpoint(session, workingDirectory)),
				}, { failureInjected: true, successfulWrites: 1, checkpointPresent: true });
			});
		}
	}

	test('turn diff parent is the working tree captured at turn start', async () => {
		const trees = ['tree-before-turn', 'tree-after-turn'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => trees.shift());
		const currentRef = buildCheckpointRefName(AgentSession.id(session), 5);

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);

		assert.deepStrictEqual({
			commitCalls,
			pair: await service.getTurnCheckpointPair(session, chat, 'turn-5', workingDirectory),
		}, {
			commitCalls: [
				{ tree: 'tree-before-turn', parent: 'previous-turn-commit' },
				{ tree: 'tree-after-turn', parent: 'commit-1' },
			],
			pair: { parent: 'commit-1', current: currentRef },
		});
	});

	test('captures a missing baseline from the pre-turn tree before the agent can edit', async () => {
		const trees = ['tree-before-first-turn', 'tree-after-first-turn'];
		const { chat, commitCalls, gitService, session, service, workingDirectory } = createTestService(async () => trees.shift(), { baseline: false, previous: false });
		let lookups = 0;
		const revParse = gitService.revParse;
		gitService.revParse = async (...args) => {
			lookups++;
			return revParse(...args);
		};

		await service.captureTurnStartCheckpoint(session, chat, 'turn-1', [workingDirectory]);
		const turnStartLookups = lookups;
		await service.captureTurnCheckpoint(session, chat, 'turn-1', [workingDirectory]);

		assert.deepStrictEqual({ turnStartLookups, commitCalls }, {
			turnStartLookups: 1,
			commitCalls: [
				{ tree: 'tree-before-first-turn', parent: undefined },
				{ tree: 'tree-before-first-turn', parent: 'commit-1' },
				{ tree: 'tree-after-first-turn', parent: 'commit-2' },
			],
		});
	});

	test('turn start resolves before baseline publication while turn end waits for it', async () => {
		const baselineWriting = new DeferredPromise<void>();
		const releaseBaseline = new DeferredPromise<void>();
		const trees = ['tree-before-turn', 'tree-after-turn'];
		const { chat, commitCalls, gitService, session, service, workingDirectory } = createTestService(async () => trees.shift(), { baseline: false, previous: false });
		const baselineRef = buildCheckpointRefName(AgentSession.id(session), 0);
		const updateRef = gitService.updateRef;
		gitService.updateRef = async (...args) => {
			if (args[1] === baselineRef) {
				baselineWriting.complete();
				await releaseBaseline.p;
			}
			await updateRef(...args);
		};
		let startResolved = false;
		const start = service.captureTurnStartCheckpoint(session, chat, 'turn-1', [workingDirectory]).then(() => {
			startResolved = true;
		});
		await baselineWriting.p;
		const end = service.captureTurnCheckpoint(session, chat, 'turn-1', [workingDirectory]);
		await timeout(0);
		const beforePublication = { startResolved, commitCalls: [...commitCalls] };
		releaseBaseline.complete();
		await Promise.all([start, end]);

		assert.deepStrictEqual({
			beforePublication,
			commitCalls,
			pair: await service.getTurnCheckpointPair(session, chat, 'turn-1', workingDirectory),
		}, {
			beforePublication: {
				startResolved: true,
				commitCalls: [{ tree: 'tree-before-turn', parent: undefined }],
			},
			commitCalls: [
				{ tree: 'tree-before-turn', parent: undefined },
				{ tree: 'tree-before-turn', parent: 'commit-1' },
				{ tree: 'tree-after-turn', parent: 'commit-2' },
			],
			pair: { parent: 'commit-2', current: buildCheckpointRefName(AgentSession.id(session), 1) },
		});
	});

	for (const explicitChat of [false, true]) {
		test(`checkpoint reads wait for queued turn-end publication (explicit chat=${explicitChat})`, async () => {
			const { chat, gitService, session, service, workingDirectory } = createTestService(async () => 'tree', { previous: false });
			await service.captureTurnStartCheckpoint(session, chat, 'turn-1', [workingDirectory]);
			const publishing = new DeferredPromise<void>();
			const releasePublication = new DeferredPromise<void>();
			const updateRef = gitService.updateRef;
			gitService.updateRef = async (...args) => {
				publishing.complete();
				await releasePublication.p;
				await updateRef(...args);
			};
			const end = service.captureTurnCheckpoint(session, chat, 'turn-1', [workingDirectory]);
			await publishing.p;
			let readResolved = false;
			const read = service.getTurnCheckpointPair(session, explicitChat ? chat : undefined, 'turn-1', workingDirectory).then(pair => {
				readResolved = true;
				return pair;
			});
			await timeout(0);
			const resolvedBeforePublication = readResolved;
			releasePublication.complete();
			const [pair] = await Promise.all([read, end]);

			assert.deepStrictEqual({ resolvedBeforePublication, pair }, {
				resolvedBeforePublication: false,
				pair: { parent: 'commit-1', current: buildCheckpointRefName(AgentSession.id(session), 1) },
			});
		});
	}

	test('discard waits for an in-flight turn-start capture', async () => {
		const captureStarted = new DeferredPromise<void>();
		const releaseCapture = new DeferredPromise<void>();
		const trees = ['discarded-start-tree', 'tree-after-discard'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => {
			if (!captureStarted.isSettled) {
				captureStarted.complete();
				await releaseCapture.p;
			}
			return trees.shift();
		});

		const capture = service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await captureStarted.p;
		const discard = service.discardTurnStartCheckpoint(session, chat, 'turn-5');
		releaseCapture.complete();
		await Promise.all([capture, discard]);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, []);
	});

	test('missing working directories discard the pending turn start', async () => {
		const trees = ['stale-start', 'next-start', 'next-end'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => trees.shift());

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', undefined);
		await service.captureTurnStartCheckpoint(session, chat, 'turn-6', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-6', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, [
			{ tree: 'next-start', parent: 'previous-turn-commit' },
			{ tree: 'next-end', parent: 'commit-1' },
		]);
	});

	test('database open failure discards the pending turn start', async () => {
		const trees = ['stale-start', 'next-start', 'next-end'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => trees.shift(), { failOpenDatabaseAt: 2 });

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await service.captureTurnStartCheckpoint(session, chat, 'turn-6', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-6', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, [
			{ tree: 'next-start', parent: 'previous-turn-commit' },
			{ tree: 'next-end', parent: 'commit-1' },
		]);
	});

	test('turn-start database open failure is best-effort', async () => {
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => 'tree-before-turn', { failOpenDatabaseAt: 1 });

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, []);
	});

	test('start commit failure skips the repository end checkpoint', async () => {
		const trees = ['tree-before-turn', 'tree-after-turn'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => trees.shift(), {
			failCommitTree: tree => tree === 'tree-before-turn',
		});

		await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, [
			{ tree: 'tree-before-turn', parent: 'previous-turn-commit' },
		]);
	});

	test('session deletion waits for capture before clearing turn starts', async () => {
		const captureStarted = new DeferredPromise<void>();
		const releaseCapture = new DeferredPromise<void>();
		const trees = ['turn-start-tree', 'turn-end-tree'];
		const session = AgentSession.uri('copilot', 'session');
		const chat = URI.parse('ahp-chat://default/session');
		const workingDirectory = URI.file('/workspace');
		const repositoryRoot = URI.file('/workspace');
		const baselineRef = buildCheckpointRefName(AgentSession.id(session), 0);
		const database = new CheckpointTestDatabase(undefined);
		const refs = new Map<string, string>();
		const commitCalls: Array<{ tree: string; parent: string | undefined }> = [];
		const onWillDeleteSessionData = new Emitter<IWillDeleteSessionDataEvent>();
		store.add(onWillDeleteSessionData);
		const dataService: ISessionDataService = {
			...createSessionDataService(database),
			onWillDeleteSessionData: onWillDeleteSessionData.event,
		};
		const gitService: IAgentHostGitService = {
			...createNoopGitService(),
			getRepositoryRoot: async () => repositoryRoot,
			captureWorkingTreeAsTree: async () => {
				if (!captureStarted.isSettled) {
					captureStarted.complete();
					await releaseCapture.p;
				}
				return trees.shift();
			},
			commitTree: async (_root, tree, parent) => {
				const commit = `commit-${commitCalls.length + 1}`;
				commitCalls.push({ tree, parent });
				return commit;
			},
			updateRef: async (_root, ref, oid) => { refs.set(ref, oid); },
			deleteRefs: async (_root, deletedRefs) => { deletedRefs.forEach(ref => refs.delete(ref)); },
			revParse: async (_root, ref) => refs.get(ref),
		};
		const service = store.add(new AgentHostCheckpointService(
			dataService,
			new CheckpointTestConfigurationService(workingDirectory),
			gitService,
			new NullLogService(),
			createCheckpointStateStore(),
			NullTelemetryService,
		));

		const capture = service.captureTurnStartCheckpoint(session, chat, 'turn-1', [workingDirectory]);
		await captureStarted.p;
		const cleanup: Promise<unknown>[] = [];
		onWillDeleteSessionData.fire({
			session,
			workingDirectories: [workingDirectory.toString()],
			waitUntil: promise => cleanup.push(promise),
		});
		releaseCapture.complete();
		await Promise.all([capture, ...cleanup]);
		await service.captureTurnCheckpoint(session, chat, 'turn-1', [workingDirectory]);

		assert.deepStrictEqual({
			commitCalls,
			baselineExists: refs.has(baselineRef),
		}, {
			commitCalls: [{ tree: 'turn-start-tree', parent: undefined }],
			baselineExists: false,
		});
	});

	test('overlaps baseline lookups but deletes checkpoint refs serially', async () => {
		const { service, session, gitService } = createTestService(async () => undefined, { previous: false, repositoryRootOf: dir => dir });
		const directories = ['file:///a', 'file:///b', 'file:///c'];
		let reads = 0, peakReads = 0, writes = 0, peakWrites = 0;
		const deleted: string[] = [];
		gitService.revParse = async root => {
			peakReads = Math.max(peakReads, ++reads);
			await Promise.resolve();
			reads--;
			return root.path === '/b' ? undefined : 'baseline';
		};
		gitService.deleteRefs = async (root, refs) => {
			peakWrites = Math.max(peakWrites, ++writes);
			await Promise.resolve();
			writes--;
			deleted.push(...refs.map(ref => `${root.path}:${ref}`));
		};

		await service.deleteCheckpoints(session, directories);

		const ref = buildCheckpointRefName(AgentSession.id(session), 0);
		assert.deepStrictEqual({ peakReads, peakWrites, deleted: deleted.sort() }, { peakReads: 2, peakWrites: 1, deleted: [`/a:${ref}`, `/c:${ref}`] });
	});

	test('preserves a reused legacy checkpoint ref as an empty turn', async () => {
		const { database, previousRef, session, service, workingDirectory } = createTestService(async () => undefined);
		await database.setTurnCheckpointRef('turn-5', previousRef);

		assert.deepStrictEqual(await service.getTurnCheckpointPair(session, URI.parse('ahp-chat://default/session'), 'turn-5', workingDirectory), {
			parent: previousRef,
			current: previousRef,
		});
	});

	test('disables Git checkpoints for concurrent chat turns with the same id', async () => {
		const trees = ['tree-a-start', 'tree-b-start', 'tree-b-end', 'tree-a-end'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => trees.shift());
		const peerChat = URI.parse('ahp-chat://peer/session');

		await service.captureTurnStartCheckpoint(session, chat, 'turn-1', [workingDirectory]);
		await service.captureTurnStartCheckpoint(session, peerChat, 'turn-1', [workingDirectory]);
		await service.captureTurnCheckpoint(session, peerChat, 'turn-1', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-1', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, []);
	});

	test('ends a turn into the storage recorded at its start, after the chat changed owner and no session records it', async () => {
		const trees = ['tree-start', 'tree-end'];
		const laterOwner = AgentSession.uri('copilot', 'later-owner');
		const recorded = new Map<string, IRecordedChat>();
		const { chat, commitCalls, database, session, service, workingDirectory } = createTestService(async () => trees.shift(), { recorded });

		await service.captureTurnStartCheckpoint(session, chat, 'turn-moved', [workingDirectory]);
		// The chat moved while its turn ran, and no session records it when the end is reported.
		recorded.set(chat.toString(), { session: AgentSession.uri('copilot', 'not-yet-recorded'), storage: session, isDefault: false });
		await service.captureTurnCheckpoint(laterOwner, chat, 'turn-moved', [workingDirectory]);

		assert.deepStrictEqual({ trees: commitCalls.map(call => call.tree), ref: await database.getTurnCheckpointRef('turn-moved') }, {
			trees: ['tree-start', 'tree-end'],
			ref: buildCheckpointRefName(AgentSession.id(session), 5),
		});
	});

	test('ends a turn after its start capture, even when the chat changed owner while the start was still capturing', async () => {
		const startCapturing = new DeferredPromise<void>();
		const startCaptured = new DeferredPromise<string>();
		const trees = [() => { startCapturing.complete(); return startCaptured.p; }, async () => 'tree-end'];
		const laterOwner = AgentSession.uri('copilot', 'later-owner');
		const recorded = new Map<string, IRecordedChat>();
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(() => trees.shift()!(), { recorded });

		const start = service.captureTurnStartCheckpoint(session, chat, 'turn-moved', [workingDirectory]);
		await startCapturing.p;
		recorded.set(chat.toString(), { session: laterOwner, storage: session, isDefault: false });
		const end = service.captureTurnCheckpoint(laterOwner, chat, 'turn-moved', [workingDirectory]);
		// Give an end that did not wait for the start every chance to run first.
		await timeout(0);
		startCaptured.complete('tree-start');
		await Promise.all([start, end]);

		assert.deepStrictEqual(commitCalls.map(call => call.tree), ['tree-start', 'tree-end']);
	});

	test('disables Git checkpoints for concurrent turns of different sessions in one repository', async () => {
		const otherSession = AgentSession.uri('copilot', 'other-session');
		const otherChat = URI.parse('ahp-chat://other-peer/other-session');
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => 'tree', { peers: new Map([[otherChat.toString(), otherChat]]) });

		await service.captureTurnStartCheckpoint(session, chat, 'turn-a', [workingDirectory]);
		await service.captureTurnStartCheckpoint(otherSession, otherChat, 'turn-b', [workingDirectory]);
		await service.captureTurnCheckpoint(otherSession, otherChat, 'turn-b', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-a', [workingDirectory]);

		// Only the other session's baseline is written at its turn start; neither turn gets a Git checkpoint.
		assert.deepStrictEqual(commitCalls, [{ tree: 'tree', parent: undefined }]);
	});

	test('keeps no start session for a turn whose start keeps no checkpoint', async () => {
		const { chat, session, service } = createTestService(async () => 'tree');

		await service.captureTurnStartCheckpoint(session, chat, 'turn-without-folders', []);

		assert.deepStrictEqual((service as unknown as { _turnStartSessions: Map<string, URI> })._turnStartSessions.size, 0);
	});

	test('a discarded turn releases its repository, so a later turn there keeps its Git checkpoint', async () => {
		const otherSession = AgentSession.uri('copilot', 'other-session');
		const otherChat = URI.parse('ahp-chat://other-peer/other-session');
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => 'tree', { peers: new Map([[otherChat.toString(), otherChat]]) });

		await service.captureTurnStartCheckpoint(session, chat, 'turn-cancelled', [workingDirectory]);
		await service.discardTurnStartCheckpoint(session, chat, 'turn-cancelled');
		await service.captureTurnStartCheckpoint(otherSession, otherChat, 'turn-later', [workingDirectory]);
		await service.captureTurnCheckpoint(otherSession, otherChat, 'turn-later', [workingDirectory]);

		assert.deepStrictEqual(commitCalls.map(call => call.tree), ['tree', 'tree', 'tree']);
	});

	test('a turn whose start capture is skipped still disqualifies a concurrent turn in its repository until it ends', async () => {
		const unrecorded = URI.parse('ahp-chat://unrecorded-peer/session');
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => 'tree');

		// Central state does not know this chat yet: its own capture is skipped, but it still edits the repository.
		await service.captureTurnStartCheckpoint(session, unrecorded, 'turn-skipped', [workingDirectory]);
		await service.captureTurnStartCheckpoint(session, chat, 'turn-concurrent', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-concurrent', [workingDirectory]);
		const concurrentCommits = commitCalls.length;
		await service.captureTurnCheckpoint(session, unrecorded, 'turn-skipped', [workingDirectory]);
		await service.captureTurnStartCheckpoint(session, chat, 'turn-after', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-after', [workingDirectory]);

		assert.deepStrictEqual({ concurrentCommits, afterCommits: commitCalls.length - concurrentCommits }, { concurrentCommits: 0, afterCommits: 2 });
	});

	test('a turn captures Git checkpoints only while they are on, and both arms report the experiment trigger', async () => {
		const results: Record<string, unknown> = {};
		for (const gitTurnCheckpoints of [true, false]) {
			let captures = 0;
			const telemetryService = new TestExperimentTriggerTelemetryService();
			const { chat, commitCalls, database, session, service, workingDirectory } = createTestService(async () => `tree-${++captures}`, { gitTurnCheckpoints, telemetryService });

			await service.captureTurnStartCheckpoint(session, chat, 'turn-5', [workingDirectory]);
			await service.captureTurnCheckpoint(session, chat, 'turn-5', [workingDirectory]);

			results[gitTurnCheckpoints ? 'on' : 'off'] = { captures, commits: commitCalls.length, checkpointPresent: !!await database.getTurnCheckpointRef('turn-5'), triggers: telemetryService.triggers };
		}

		const triggers = [`config.${AgentHostGitTurnCheckpointsSettingId}`];
		assert.deepStrictEqual(results, {
			on: { captures: 2, commits: 2, checkpointPresent: true, triggers },
			off: { captures: 0, commits: 0, checkpointPresent: false, triggers },
		});
	});

	test('a session captures its Git baseline only while turn checkpoints are on, and both arms report the experiment trigger', async () => {
		const results: Record<string, unknown> = {};
		for (const gitTurnCheckpoints of [true, false]) {
			const telemetryService = new TestExperimentTriggerTelemetryService();
			const { commitCalls, session, service, workingDirectory } = createTestService(async () => 'tree', { baseline: false, previous: false, gitTurnCheckpoints, telemetryService });

			await service.captureBaselineCheckpoint(session, [workingDirectory]);

			results[gitTurnCheckpoints ? 'on' : 'off'] = { commits: commitCalls.length, baseline: await service.getBaselineCheckpoint(session, workingDirectory), triggers: telemetryService.triggers };
		}

		const triggers = [`config.${AgentHostGitTurnCheckpointsSettingId}`];
		assert.deepStrictEqual(results, {
			on: { commits: 1, baseline: buildCheckpointRefName(AgentSession.id(AgentSession.uri('copilot', 'session')), 0), triggers },
			off: { commits: 0, baseline: undefined, triggers },
		});
	});

	test('adopting a legacy session moves its Git checkpoints only while they are on, and deletes the legacy refs either way', async () => {
		const legacy = [{ ref: 'refs/sessions/raw/checkpoints/turn/0', oid: 'legacy-0' }, { ref: 'refs/sessions/raw/checkpoints/turn/1', oid: 'legacy-1' }];
		const results: Record<string, unknown> = {};
		for (const gitTurnCheckpoints of [true, false]) {
			const deleted: string[] = [];
			const { database, gitService, refs, session, service, workingDirectory } = createTestService(async () => 'tree', { baseline: false, previous: false, gitTurnCheckpoints });
			gitService.listRefNamesWithOids = async () => legacy;
			gitService.deleteRefs = async (_root, refNames) => { deleted.push(...refNames); };

			await service.adoptLegacyCheckpoints(session, workingDirectory, 'raw', ['turn-a']);

			results[gitTurnCheckpoints ? 'on' : 'off'] = { written: Object.fromEntries(refs), deleted, turnCheckpoint: await database.getTurnCheckpointRef('turn-a') };
		}

		const sessionId = AgentSession.id(AgentSession.uri('copilot', 'session'));
		const legacyRefs = legacy.map(l => l.ref);
		assert.deepStrictEqual(results, {
			on: { written: { [buildCheckpointRefName(sessionId, 0)]: 'legacy-0', [buildCheckpointRefName(sessionId, 1)]: 'legacy-1' }, deleted: legacyRefs, turnCheckpoint: buildCheckpointRefName(sessionId, 1) },
			off: { written: {}, deleted: legacyRefs, turnCheckpoint: undefined },
		});
	});

	test('a turn that starts while Git checkpoints are off still disqualifies a concurrent turn once they are on', async () => {
		const peerChat = URI.parse('ahp-chat://peer/session');
		const { chat, commitCalls, configurationService, session, service, workingDirectory } = createTestService(async () => 'tree', { gitTurnCheckpoints: false, peers: new Map([[peerChat.toString(), peerChat]]) });

		await service.captureTurnStartCheckpoint(session, chat, 'turn-off', [workingDirectory]);
		configurationService.rootConfig[AgentHostGitTurnCheckpointsConfigKey] = true;
		await service.captureTurnStartCheckpoint(session, peerChat, 'turn-on', [workingDirectory]);
		await service.captureTurnCheckpoint(session, peerChat, 'turn-on', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-off', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, []);
	});

	test('keeps Git checkpoints for concurrent turns of one session in different repositories', async () => {
		const peerChat = URI.parse('ahp-chat://peer/session');
		const first = URI.file('/first');
		const second = URI.file('/second');
		const { chat, commitCalls, session, service } = createTestService(async root => `tree${root.path}`, {
			repositoryRootOf: workingDirectory => workingDirectory,
			peers: new Map([[peerChat.toString(), peerChat]]),
		});

		await service.captureTurnStartCheckpoint(session, chat, 'turn-a', [first]);
		await service.captureTurnStartCheckpoint(session, peerChat, 'turn-b', [second]);
		await service.captureTurnCheckpoint(session, peerChat, 'turn-b', [second]);
		await service.captureTurnCheckpoint(session, chat, 'turn-a', [first]);

		assert.deepStrictEqual(commitCalls.map(call => call.tree), ['tree/second', 'tree/second', 'tree/first', 'tree/first']);
	});

	test('failed peer start capture still invalidates an existing turn', async () => {
		const trees = ['tree-a-start', undefined, 'tree-a-end'];
		const { chat, commitCalls, session, service, workingDirectory } = createTestService(async () => trees.shift());
		const peerChat = URI.parse('ahp-chat://peer/session');

		await service.captureTurnStartCheckpoint(session, chat, 'turn-a', [workingDirectory]);
		await service.captureTurnStartCheckpoint(session, peerChat, 'turn-b', [workingDirectory]);
		await service.captureTurnCheckpoint(session, chat, 'turn-a', [workingDirectory]);

		assert.deepStrictEqual(commitCalls, []);
	});

	test('keeps alternating terminal checkpoint ancestry per repository', async () => {
		class OrderedCheckpointDatabase extends TestSessionDatabase {
			private readonly turnOrder: string[] = [];
			private readonly checkpointRefs = new Map<string, string>();

			override async createTurn(turnId: string): Promise<void> {
				await super.createTurn(turnId);
				if (!this.turnOrder.includes(turnId)) {
					this.turnOrder.push(turnId);
				}
			}

			override async setTurnCheckpointRef(turnId: string, ref: string): Promise<void> {
				this.checkpointRefs.set(turnId, ref);
			}

			override async getTurnCheckpointRef(turnId: string): Promise<string | undefined> {
				return this.checkpointRefs.get(turnId);
			}

			override async getPreviousCheckpointRef(turnId: string): Promise<string | undefined> {
				const index = this.turnOrder.indexOf(turnId);
				for (let i = index - 1; i >= 0; i--) {
					const ref = this.checkpointRefs.get(this.turnOrder[i]);
					if (ref) {
						return ref;
					}
				}
				return undefined;
			}

			override async getAllCheckpointRefs(): Promise<string[]> {
				return this.turnOrder.map(turnId => this.checkpointRefs.get(turnId)).filter((ref): ref is string => ref !== undefined);
			}
		}

		const session = AgentSession.uri('copilot', 'session');
		const chatA = URI.parse('ahp-chat://default/session');
		const chatB = URI.parse('ahp-chat://peer/session');
		const repoA = URI.file('/repoA');
		const repoB = URI.file('/repoB');
		const baselineRef = buildCheckpointRefName(AgentSession.id(session), 0);
		const refsByRepo = new Map<string, Map<string, string>>([
			[repoA.toString(), new Map([[baselineRef, 'baseline-A']])],
			[repoB.toString(), new Map([[baselineRef, 'baseline-B']])],
		]);
		const parentsByRepo = new Map<string, Map<string, string>>();
		const treesByRepo = new Map<string, string[]>([
			[repoA.toString(), ['a1-start', 'a1-terminal-end', 'a2-start', 'a2-terminal-end']],
			[repoB.toString(), ['b1-start', 'b1-terminal-end']],
		]);
		const commitCalls: Array<{ repo: string; tree: string; parent: string | undefined }> = [];
		const gitService: IAgentHostGitService = {
			...createNoopGitService(),
			getRepositoryRoot: async workingDirectory => workingDirectory,
			captureWorkingTreeAsTree: async repository => treesByRepo.get(repository.toString())?.shift(),
			commitTree: async (repository, tree, parent) => {
				const commit = `${repository.path}:${tree}`;
				commitCalls.push({ repo: repository.path, tree, parent });
				if (parent) {
					let parents = parentsByRepo.get(repository.toString());
					if (!parents) {
						parents = new Map();
						parentsByRepo.set(repository.toString(), parents);
					}
					parents.set(commit, parent);
				}
				return commit;
			},
			updateRef: async (repository, ref, oid) => { refsByRepo.get(repository.toString())?.set(ref, oid); },
			revParse: async (repository, expression) => {
				if (expression.endsWith('^')) {
					const commit = refsByRepo.get(repository.toString())?.get(expression.slice(0, -1));
					return commit ? parentsByRepo.get(repository.toString())?.get(commit) : undefined;
				}
				return refsByRepo.get(repository.toString())?.get(expression);
			},
		};
		const service = store.add(new AgentHostCheckpointService(
			createSessionDataService(new OrderedCheckpointDatabase()),
			new CheckpointTestConfigurationService(repoA),
			gitService,
			new NullLogService(),
			// The peer is recorded; it shares the fixture's single database.
			createCheckpointStateStore(new Map([[chatB.toString(), session]])),
			NullTelemetryService,
		));

		await service.captureTurnStartCheckpoint(session, chatA, 'turn-a1', [repoA]);
		await service.captureTurnCheckpoint(session, chatA, 'turn-a1', [repoA]);
		await service.captureTurnStartCheckpoint(session, chatB, 'turn-b1', [repoB]);
		await service.captureTurnCheckpoint(session, chatB, 'turn-b1', [repoB]);
		await service.captureTurnStartCheckpoint(session, chatA, 'turn-a2', [repoA]);
		await service.captureTurnCheckpoint(session, chatA, 'turn-a2', [repoA]);

		assert.deepStrictEqual(commitCalls, [
			{ repo: '/repoA', tree: 'a1-start', parent: 'baseline-A' },
			{ repo: '/repoA', tree: 'a1-terminal-end', parent: '/repoA:a1-start' },
			{ repo: '/repoB', tree: 'b1-start', parent: 'baseline-B' },
			{ repo: '/repoB', tree: 'b1-terminal-end', parent: '/repoB:b1-start' },
			{ repo: '/repoA', tree: 'a2-start', parent: '/repoA:a1-terminal-end' },
			{ repo: '/repoA', tree: 'a2-terminal-end', parent: '/repoA:a2-start' },
		]);
	});

	test('foreign checkpoint rows are numbered and deleted but never a parent of the default chat\'s turns', async () => {
		const session = AgentSession.uri('copilot', 'session');
		const chat = URI.parse('ahp-chat://default/session');
		const repository = URI.file('/repo');
		const sessionId = AgentSession.id(session);
		const turnRef = (turn: number) => buildCheckpointRefName(sessionId, turn);
		const database = store.add(await SessionDatabase.open(':memory:'));
		// An older build recorded the peer's turn `p1` between the default chat's turns.
		await database.createTurn('d1');
		await database.setTurnEventId('d1', 'e1');
		await database.setTurnCheckpointRef('d1', turnRef(1));
		await database.createTurn('p1');
		await database.setTurnCheckpointRef('p1', turnRef(2));
		await database.setForeignRows(chat.toString(), ['p1']);
		// The default chat's own last checkpoint is gone; only the baseline and the peer's resolve.
		const refs = new Map([[turnRef(0), 'baseline-commit'], [turnRef(2), 'peer-commit']]);
		const commitCalls: Array<{ tree: string; parent: string | undefined }> = [];
		const deleted: string[] = [];
		const gitService: IAgentHostGitService = {
			...createNoopGitService(),
			getRepositoryRoot: async () => repository,
			captureWorkingTreeAsTree: async () => `tree-${commitCalls.length + 1}`,
			commitTree: async (_root, tree, parent) => {
				commitCalls.push({ tree, parent });
				return `commit-${commitCalls.length}`;
			},
			updateRef: async (_root, ref, oid) => { refs.set(ref, oid); },
			revParse: async (_root, expression) => refs.get(expression),
			deleteRefs: async (_root, deletedRefs) => { deleted.push(...deletedRefs); },
		};
		const service = store.add(new AgentHostCheckpointService(createSessionDataService(database), new CheckpointTestConfigurationService(repository), gitService, new NullLogService(), createCheckpointStateStore(), NullTelemetryService));

		await service.captureTurnStartCheckpoint(session, chat, 'd2', [repository]);
		await service.captureTurnCheckpoint(session, chat, 'd2', [repository]);
		await service.deleteCheckpoints(session, [repository.toString()]);

		assert.deepStrictEqual({
			parents: commitCalls.map(call => call.parent),
			ref: await database.getTurnCheckpointRef('d2'),
			deleted: deleted.sort(),
		}, {
			parents: ['baseline-commit', 'commit-1'],
			// Numbered above the peer's ref, so older builds reading every row never collide.
			ref: turnRef(3),
			deleted: [turnRef(0), turnRef(1), turnRef(2), turnRef(3)].sort(),
		});
	});

	suite('foreign rows per consumer', () => {
		const session = AgentSession.uri('copilot', 'session');
		const chat = URI.parse('ahp-chat://default/session');
		const peer = URI.parse('ahp-chat://peer/session');
		const repository = URI.file('/repo');
		const sessionId = AgentSession.id(session);
		const turnRef = (turn: number) => buildCheckpointRefName(sessionId, turn);

		/** The session database an older build leaves behind: `p1` is the peer's turn between the default chat's. */
		async function createDatabase() {
			const database = store.add(await SessionDatabase.open(':memory:'));
			await database.createTurn('d1');
			await database.setTurnEventId('d1', 'e1');
			await database.setTurnCheckpointRef('d1', turnRef(1));
			await database.createTurn('p1');
			await database.setTurnCheckpointRef('p1', turnRef(2));
			await database.createTurn('d2');
			await database.setTurnEventId('d2', 'e2');
			await database.setTurnCheckpointRef('d2', turnRef(3));
			await database.setForeignRows(chat.toString(), ['p1']);
			return database;
		}

		function createService(database: SessionDatabase, refs: Map<string, string>, parents: Map<string, string>, stateStore = createCheckpointStateStore(), others: ReadonlyMap<string, SessionDatabase> = new Map()) {
			const gitService: IAgentHostGitService = {
				...createNoopGitService(),
				getRepositoryRoot: async () => repository,
				revParse: async (_root, expression) => expression.endsWith('^') ? parents.get(refs.get(expression.slice(0, -1)) ?? '') : refs.get(expression),
			};
			const dataService = createSessionDataService(database);
			return store.add(new AgentHostCheckpointService({
				...dataService,
				tryOpenDatabase: async storage => others.has(storage.toString()) ? createSessionDataService(others.get(storage.toString())).openDatabase(storage) : dataService.openDatabase(storage),
			}, new CheckpointTestConfigurationService(repository), gitService, new NullLogService(), stateStore, NullTelemetryService));
		}

		test('the default chat\'s diff parent skips the foreign row, and its own turn resolves', async () => {
			const database = await createDatabase();
			const refs = new Map([[turnRef(0), 'baseline'], [turnRef(1), 'c1'], [turnRef(3), 'c3']]);
			const pair = await createService(database, refs, new Map([['c3', 'tree-parent']])).getTurnCheckpointPair(session, chat, 'd2', repository);

			assert.deepStrictEqual({ pair, previous: await database.getPreviousCheckpointRef('d2') }, {
				pair: { current: turnRef(3), parent: 'tree-parent' },
				previous: turnRef(1),
			});
		});

		test('the default chat never resolves a foreign row, and a peer asks its own database only', async () => {
			const database = await createDatabase();
			const refs = new Map([[turnRef(0), 'baseline'], [turnRef(2), 'c2']]);
			const peerDatabase = store.add(await SessionDatabase.open(':memory:'));
			const peerStorage = URI.parse('ahp-chat://peer-storage/session');
			const service = createService(database, refs, new Map([['c2', 'parent-2']]), createCheckpointStateStore(new Map([[peer.toString(), peerStorage]])), new Map([[peerStorage.toString(), peerDatabase]]));

			assert.deepStrictEqual({
				defaultChat: await service.getTurnCheckpointPair(session, chat, 'p1', repository),
				unknownChat: await service.getTurnCheckpointPair(session, undefined, 'p1', repository),
				// Without its copy (the row move copies it at load) the peer has no checkpoint for the turn.
				peerWithoutCopy: await service.getTurnCheckpointPair(session, peer, 'p1', repository),
			}, { defaultChat: undefined, unknownChat: undefined, peerWithoutCopy: undefined });
		});
	});

	suite('checkpoints are chat data', () => {
		const session = AgentSession.uri('copilot', 'session');
		const sessionId = AgentSession.id(session);
		const turnRef = (turn: number) => buildCheckpointRefName(sessionId, turn);
		const defaultChat = URI.parse('ahp-chat://default/session');
		const peerA = URI.parse('ahp-chat://peer-a/session');
		const peerB = URI.parse('ahp-chat://peer-b/session');
		// Recorded storage, deliberately unrelated to the chat URIs.
		const storageA = URI.parse('ahp-storage:/a');
		const storageB = URI.parse('ahp-storage:/b');
		const sessionFolder = URI.file('/main');
		const peerFolder = URI.file('/peer');
		const chatRef = (chat: URI, turn: number) => buildChatCheckpointRefName(createHash('sha1').update(chat.toString()).digest('hex').slice(0, 16), turn);

		/**
		 * A session an older build used: its database holds the default chat's `d1` and peer A's
		 * `p1` (flagged foreign), whose row the row move copied into peer A's database. Each folder
		 * is its own repository.
		 */
		async function createHarness() {
			const databases = new Map<string, SessionDatabase>();
			for (const storage of [session, storageA, storageB]) {
				databases.set(storage.toString(), store.add(await SessionDatabase.open(':memory:')));
			}
			const sessionDb = databases.get(session.toString())!;
			const peerADb = databases.get(storageA.toString())!;
			await sessionDb.createTurn('d1');
			await sessionDb.setTurnEventId('d1', 'e1');
			await sessionDb.setTurnCheckpointRef('d1', turnRef(1));
			await sessionDb.createTurn('p1');
			await sessionDb.setTurnCheckpointRef('p1', turnRef(2));
			await sessionDb.setForeignRows(defaultChat.toString(), ['p1']);
			await peerADb.createTurn('p1');
			await peerADb.setTurnCheckpointRef('p1', turnRef(2));

			const refsByRepository = new Map<string, Map<string, string>>([[sessionFolder.toString(), new Map([[turnRef(0), 'c0'], [turnRef(1), 'c1'], [turnRef(2), 'c2']])]]);
			const refsIn = (root: URI) => {
				let refs = refsByRepository.get(root.toString());
				if (!refs) {
					refs = new Map();
					refsByRepository.set(root.toString(), refs);
				}
				return refs;
			};
			let objects = 0;
			let captureGate: Promise<void> | undefined;
			const gitService: IAgentHostGitService = {
				...createNoopGitService(),
				getRepositoryRoot: async directory => directory,
				captureWorkingTreeAsTree: async () => {
					await captureGate;
					return `tree-${++objects}`;
				},
				commitTree: async () => `commit-${++objects}`,
				updateRef: async (root, ref, oid) => { refsIn(root).set(ref, oid); },
				revParse: async (root, expression) => refsIn(root).get(expression.endsWith('^') ? expression.slice(0, -1) : expression),
				deleteRefs: async (root, refs) => { refs.forEach(ref => refsIn(root).delete(ref)); },
			};
			const onWillDeleteSessionData = store.add(new Emitter<IWillDeleteSessionDataEvent>());
			const open = (storage: URI) => createSessionDataService(databases.get(storage.toString())).openDatabase(storage);
			const dataService: ISessionDataService = {
				...createSessionDataService(),
				openDatabase: open,
				tryOpenDatabase: async storage => databases.has(storage.toString()) ? open(storage) : undefined,
				onWillDeleteSessionData: onWillDeleteSessionData.event,
			};
			const service = store.add(new AgentHostCheckpointService(dataService, new CheckpointTestConfigurationService(sessionFolder), gitService, new NullLogService(),
				createCheckpointStateStore(new Map([[peerA.toString(), storageA], [peerB.toString(), storageB]])), NullTelemetryService));

			return {
				service,
				/** Holds every working tree capture until `gate` settles. */
				holdCaptures(gate: Promise<void> | undefined) { captureGate = gate; },
				async turn(chat: URI, turnId: string, folder: URI) {
					await service.captureTurnStartCheckpoint(session, chat, turnId, [folder]);
					await service.captureTurnCheckpoint(session, chat, turnId, [folder]);
				},
				/** Deletes a chat's or the session's data directory the way `deleteSessionData` does. */
				async deleteData(storage: URI, workingDirectories?: readonly URI[]) {
					const pending: Promise<unknown>[] = [];
					onWillDeleteSessionData.fire({ session: storage, workingDirectories: workingDirectories?.map(directory => directory.toString()), waitUntil: promise => pending.push(promise) });
					await Promise.all(pending);
				},
				refs: (folder: URI) => [...refsIn(folder).keys()].sort(),
				rows: async (storage: URI) => databases.get(storage.toString())!.getAllCheckpointRefs(),
				repositories: async (storage: URI) => databases.get(storage.toString())!.getMetadata(SESSION_CHECKPOINT_REPOSITORIES_METADATA_KEY),
			};
		}

		async function runTurns(harness: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
			await harness.turn(defaultChat, 'd2', sessionFolder);
			await harness.turn(peerA, 'a1', peerFolder);
			await harness.turn(peerA, 'shared', peerFolder);
			// Fork-inherited turn ids are shared between chats.
			await harness.turn(peerB, 'shared', peerFolder);
		}

		test('peers number per chat under chat-only names; the default chat keeps the session names and numbers over every row of its database', async () => {
			const harness = await createHarness();
			await runTurns(harness);
			const sessionRows = await harness.rows(session);

			assert.deepStrictEqual({
				session: sessionRows,
				// What an older build computes as the next number over the session database.
				oldBuildNext: Math.max(...sessionRows.map(ref => Number(ref.slice(ref.lastIndexOf('/') + 1)))) + 1,
				peerA: await harness.rows(storageA),
				peerB: await harness.rows(storageB),
				repositories: [await harness.repositories(session), await harness.repositories(storageA), await harness.repositories(storageB)],
			}, {
				// Numbered above the legacy peer row, so older builds' numbers stay unique.
				session: [turnRef(1), turnRef(2), turnRef(3)],
				oldBuildNext: 4,
				// The copied legacy row keeps its name and counts for the chat's own numbering.
				peerA: [turnRef(2), chatRef(peerA, 3), chatRef(peerA, 4)],
				peerB: [chatRef(peerB, 1)],
				repositories: [JSON.stringify([sessionFolder.toString()]), JSON.stringify([peerFolder.toString()]), JSON.stringify([peerFolder.toString()])],
			});
		});

		test('a turn resolves from the asking chat\'s own database', async () => {
			const harness = await createHarness();
			await runTurns(harness);
			const current = async (chat: URI | undefined, turnId: string, folder: URI) => (await harness.service.getTurnCheckpointPair(session, chat, turnId, folder))?.current;

			assert.deepStrictEqual({
				peerA: await current(peerA, 'shared', peerFolder),
				peerB: await current(peerB, 'shared', peerFolder),
				peerALegacy: await current(peerA, 'p1', sessionFolder),
				defaultChat: await current(defaultChat, 'd2', sessionFolder),
				defaultChatShared: await current(defaultChat, 'shared', peerFolder),
				defaultChatForeign: await current(undefined, 'p1', sessionFolder),
			}, {
				peerA: chatRef(peerA, 4),
				peerB: chatRef(peerB, 1),
				peerALegacy: turnRef(2),
				defaultChat: turnRef(3),
				defaultChatShared: undefined,
				defaultChatForeign: undefined,
			});
		});

		test('deleting a peer removes its refs in the repositories it recorded, even outside the session\'s folders, and nothing of other chats', async () => {
			const harness = await createHarness();
			await runTurns(harness);

			await harness.deleteData(storageA);

			assert.deepStrictEqual({ peerFolder: harness.refs(peerFolder), sessionFolder: harness.refs(sessionFolder) }, {
				peerFolder: [turnRef(0), chatRef(peerB, 1)].sort(),
				sessionFolder: [turnRef(0), turnRef(1), turnRef(2), turnRef(3)],
			});
		});

		test('deleting a peer waits for its capture in flight, so the ref it creates is deleted too', async () => {
			const harness = await createHarness();
			await harness.turn(peerA, 'a1', peerFolder);
			await harness.service.captureTurnStartCheckpoint(session, peerA, 'a2', [peerFolder]);
			const release = new DeferredPromise<void>();
			harness.holdCaptures(release.p);
			const capture = harness.service.captureTurnCheckpoint(session, peerA, 'a2', [peerFolder]);

			const deletion = harness.deleteData(storageA);
			release.complete();
			await Promise.all([capture, deletion]);

			assert.deepStrictEqual(harness.refs(peerFolder), [turnRef(0)]);
		});

		test('a chat central state does not know yet gets no checkpoint and is never written as the default chat', async () => {
			const harness = await createHarness();
			const racing = URI.parse('ahp-chat://racing/session');
			const sessionRowsBefore = await harness.rows(session);

			await harness.turn(racing, 'r1', sessionFolder);

			assert.deepStrictEqual({
				sessionRows: await harness.rows(session),
				sessionFolderRefs: harness.refs(sessionFolder),
				lookup: await harness.service.getTurnCheckpointPair(session, racing, 'r1', sessionFolder),
			}, {
				sessionRows: sessionRowsBefore,
				sessionFolderRefs: [turnRef(0), turnRef(1), turnRef(2)],
				lookup: undefined,
			});
		});

		test('a pending capture of an unrelated session does not hold up deleting a peer', async () => {
			const harness = await createHarness();
			const unrelated = AgentSession.uri('copilot', 'unrelated');
			const release = new DeferredPromise<void>();
			harness.holdCaptures(release.p);
			const capture = harness.service.captureTurnStartCheckpoint(unrelated, URI.parse('ahp-chat://default/unrelated'), 'u1', [peerFolder]);

			const deletion = harness.deleteData(storageA).then(() => 'deleted');
			// The held capture cannot settle before it is released, so whichever settles first tells.
			const first = await Promise.race([deletion, capture.then(() => 'captured')]);
			release.complete();
			await Promise.all([capture, deletion]);

			assert.strictEqual(first, 'deleted');
		});

		test('deleting the session after its peers leaves no turn refs; the baseline goes where the session\'s folders resolve', async () => {
			const harness = await createHarness();
			await runTurns(harness);

			await harness.deleteData(storageA);
			await harness.deleteData(storageB);
			await harness.deleteData(session, [sessionFolder]);

			assert.deepStrictEqual({ peerFolder: harness.refs(peerFolder), sessionFolder: harness.refs(sessionFolder) }, {
				// The session baseline keeps main's resolution: only the session's current folders.
				peerFolder: [turnRef(0)],
				sessionFolder: [],
			});
		});
	});
});
