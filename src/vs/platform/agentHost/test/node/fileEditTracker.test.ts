/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { stub } from 'sinon';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { EditArcTracker } from '../../../../base/common/editArcTracker.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { isLinux } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Schemas } from '../../../../base/common/network.js';
import { FileService } from '../../../files/common/fileService.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../files/common/files.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { IDiffComputeService } from '../../common/diffComputeService.js';
import { createFileEditContentDigest, getFileEditAttributionMarker, IAgentEditAttribution, IAgentEditAttributionService, NullAgentEditAttributionService } from '../../common/fileEditAttribution.js';
import { normalizeFileEdit } from '../../common/fileEditDiff.js';
import { parseSessionDbUri } from '../../common/sessionDbUri.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { buildChatUri, ToolResultContentType } from '../../common/state/sessionState.js';
import { createSessionDataService, TestDiffComputeService } from '../common/sessionTestHelpers.js';
import { SessionDatabase } from '../../node/sessionDatabase.js';
import { SessionDataService } from '../../node/sessionDataService.js';
import { IEditSurvivalReporterFactory, NullEditSurvivalReporterFactory, type IEditSurvivalReporterLaunchParams } from '../../node/shared/editSurvivalReporter.js';
import { FileEditTracker } from '../../node/shared/fileEditTracker.js';
import { IEditArcReporterLaunchParams, IEditArcReporterService, NullEditArcReporterService } from '../../node/shared/editArcReporter.js';
import { AgentHostFileEditCoordinator, IAgentHostFileEditCoordinator } from '../../node/agentHostFileEditCoordinator.js';
import { computeDiffCounts } from '../../node/diffWorkerMain.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';

suite('FileEditTracker', () => {

	const disposables = new DisposableStore();
	let fileService: FileService;
	let db: SessionDatabase;
	let tracker: FileEditTracker;
	const location = { storage: URI.parse('copilot:/test-session'), chat: URI.parse('ahp-chat:/conversation') };
	let diffComputeService: TestDiffComputeService;
	let fileEditCoordinator: AgentHostFileEditCoordinator;
	let instantiationService: IInstantiationService;

	test('attributes each edit to the session that owns the chat when the edit lands', async () => {
		const owners: string[] = [];
		const services = new ServiceCollection(
			[ILogService, new NullLogService()],
			[IFileService, fileService],
			[IAgentHostFileEditCoordinator, fileEditCoordinator],
			[ISessionDataService, createSessionDataService(db)],
			[IDiffComputeService, diffComputeService],
			[IAgentEditAttributionService, new NullAgentEditAttributionService()],
			[IEditSurvivalReporterFactory, { _serviceBrand: undefined, launch: (params: IEditSurvivalReporterLaunchParams) => { owners.push(`survival ${params.ownerSessionUri}`); return Disposable.None; } }],
			[IEditArcReporterService, { _serviceBrand: undefined, reportEdit: async (params: IEditArcReporterLaunchParams) => { owners.push(`arc ${params.ownerSessionUri}`); } }],
		);
		const instantiationService = disposables.add(new InstantiationService(services));
		let owner = 'copilot:/first-owner';
		const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, { ...location, storage: URI.parse('copilot:/storage') }, () => owner, undefined, undefined));
		for (const [index, path] of ['/workspace/first.txt', '/workspace/second.txt'].entries()) {
			if (index === 1) {
				// The chat changed owner between the two edits.
				owner = 'copilot:/second-owner';
			}
			await fileService.writeFile(URI.file(path), VSBuffer.fromString('before'));
			await localTracker.trackEditStart(path);
			await fileService.writeFile(URI.file(path), VSBuffer.fromString('after'));
			await localTracker.completeEdit(path);
			await localTracker.takeCompletedEdit('turn-1', `tc-${index}`, path, 'edit', undefined, 'model', false);
		}

		assert.deepStrictEqual(owners.sort(), ['arc copilot:/first-owner', 'arc copilot:/second-owner', 'survival copilot:/first-owner', 'survival copilot:/second-owner']);
	});

	for (const provider of ['copilotcli', 'codex', 'claude']) {
		test(`standard sessions forward explicit ${provider} edit attribution and telemetry`, async () => {
			const providers: (string | undefined)[] = [];
			const services = new ServiceCollection(
				[ILogService, new NullLogService()],
				[IFileService, fileService],
				[IAgentHostFileEditCoordinator, fileEditCoordinator],
				[ISessionDataService, createSessionDataService(db)],
				[IDiffComputeService, diffComputeService],
				[IAgentEditAttributionService, new class extends NullAgentEditAttributionService {
					override async recordEdit(edit: IAgentEditAttribution) { providers.push(edit.provider); return undefined; }
				}()],
				[IEditSurvivalReporterFactory, { _serviceBrand: undefined, launch: (params: IEditSurvivalReporterLaunchParams) => { providers.push(params.provider); return Disposable.None; } }],
				[IEditArcReporterService, { _serviceBrand: undefined, reportEdit: async (params: IEditArcReporterLaunchParams) => { providers.push(params.provider); } }],
			);
			const instantiationService = disposables.add(new InstantiationService(services));
			const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, { ...location, storage: URI.parse('ahp-session:/standard') }, () => 'ahp-session:/standard', provider, undefined));
			await fileService.writeFile(URI.file('/workspace/standard.txt'), VSBuffer.fromString('before'));
			await localTracker.trackEditStart('/workspace/standard.txt');
			const afterStart = fileEditCoordinator.isEditing(URI.file('/workspace/standard.txt'));
			await fileService.writeFile(URI.file('/workspace/standard.txt'), VSBuffer.fromString('after'));
			await localTracker.completeEdit('/workspace/standard.txt');
			const afterSnapshot = fileEditCoordinator.isEditing(URI.file('/workspace/standard.txt'));
			await localTracker.takeCompletedEdit('turn-1', 'tc-standard', '/workspace/standard.txt', 'edit', undefined, 'model', false);
			assert.deepStrictEqual({ providers, afterStart, afterSnapshot, afterPersistence: fileEditCoordinator.isEditing(URI.file('/workspace/standard.txt')) }, {
				providers: [provider, provider, provider], afterStart: true, afterSnapshot: true, afterPersistence: false,
			});
		});
	}

	setup(async () => {
		fileEditCoordinator = disposables.add(new AgentHostFileEditCoordinator());
		fileService = createInMemoryFileService(disposables, Schemas.file);

		db = disposables.add(await SessionDatabase.open(':memory:'));
		await db.createTurn('turn-1');

		const services = new ServiceCollection();
		services.set(ILogService, new NullLogService());
		services.set(IFileService, fileService);
		services.set(IAgentHostFileEditCoordinator, fileEditCoordinator);
		services.set(ISessionDataService, createSessionDataService(db));
		diffComputeService = new TestDiffComputeService();
		services.set(IDiffComputeService, diffComputeService);
		services.set(IAgentEditAttributionService, new NullAgentEditAttributionService());
		services.set(IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory());
		services.set(IEditArcReporterService, new NullEditArcReporterService());
		instantiationService = disposables.add(new InstantiationService(services));
		tracker = disposables.add(instantiationService.createInstance(FileEditTracker, location, () => 'copilot:/test-session', undefined, undefined));
	});

	teardown(async () => {
		disposables.clear();
		await db.close();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('releases an unsuccessful tool without requiring a post-tool snapshot', async () => {
		const resource = URI.file('/workspace/failed.txt');
		await tracker.trackEditStart(resource.fsPath);
		const beforeCompletion = fileEditCoordinator.isEditing(resource);
		const result = await tracker.takeCompletedEdit('turn-1', 'failed', resource.fsPath, 'edit', undefined, 'model', false);

		assert.deepStrictEqual({ beforeCompletion, result, afterCompletion: fileEditCoordinator.isEditing(resource) }, {
			beforeCompletion: true, result: undefined, afterCompletion: false,
		});
	});

	test('disposing a tracker releases an edit acquired after waiting for an exclusive change', async () => {
		const resource = URI.file('/workspace/waiting.txt');
		disposables.add(fileEditCoordinator.registerCoordinatedProvider('copilotcli'));
		const coordinated = disposables.add(instantiationService.createInstance(FileEditTracker, location, () => 'copilot:/test-session', 'copilotcli', undefined));
		const release = new DeferredPromise<void>();
		const exclusive = fileEditCoordinator.runExclusive(resource, () => release.p);
		const started = coordinated.trackEditStart(resource.fsPath);
		const rejected = assert.rejects(started, CancellationError);
		coordinated.dispose();
		release.complete();
		await Promise.all([exclusive, rejected]);

		assert.strictEqual(fileEditCoordinator.isEditing(resource), false);
	});

	test('retains independent leases for the next edit while the previous edit is persisting', async () => {
		const resource = URI.file('/workspace/sequential.txt');
		const gate = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		const compute = stub(diffComputeService, 'computeDiffCounts').callsFake(async () => {
			gate.started.complete();
			await gate.release.p;
			return { added: 1, removed: 1, changes: [] };
		});
		try {
			await fileService.writeFile(resource, VSBuffer.fromString('before'));
			await tracker.trackEditStart(resource.fsPath);
			await fileService.writeFile(resource, VSBuffer.fromString('first'));
			await tracker.completeEdit(resource.fsPath);
			const first = tracker.takeCompletedEdit('turn-1', 'first', resource.fsPath, 'edit', undefined, 'model', false);
			await gate.started.p;
			await tracker.trackEditStart(resource.fsPath);
			gate.release.complete();
			await first;
			const afterFirst = fileEditCoordinator.isEditing(resource);
			await fileService.writeFile(resource, VSBuffer.fromString('second'));
			await tracker.completeEdit(resource.fsPath);
			await tracker.takeCompletedEdit('turn-1', 'second', resource.fsPath, 'edit', undefined, 'model', false);

			assert.deepStrictEqual({ afterFirst, afterSecond: fileEditCoordinator.isEditing(resource) }, { afterFirst: true, afterSecond: false });
		} finally {
			gate.release.complete();
			compute.restore();
		}
	});

	// Linux tells paths apart by their case, so there these edits are of two files.
	(isLinux ? test.skip : test)('records the edits of a file in the order they completed when they spell its path differently', async () => {
		const paths = ['/workspace/Order.txt', '/workspace/order.txt'];
		const gate = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		const compute = stub(diffComputeService, 'computeDiffCounts').callsFake(async () => {
			if (compute.callCount === 1) {
				gate.started.complete();
				await gate.release.p;
			}
			return { added: 1, removed: 1, changes: [] };
		});
		try {
			const taken: Promise<unknown>[] = [];
			for (const [index, path] of paths.entries()) {
				await fileService.writeFile(URI.file(path), VSBuffer.fromString('before'));
				await tracker.trackEditStart(path);
				await fileService.writeFile(URI.file(path), VSBuffer.fromString('after'));
				await tracker.completeEdit(path);
				taken.push(tracker.takeCompletedEdit('turn-1', `tc-${index}`, path, 'edit', undefined, 'model', false));
				await gate.started.p;
			}
			// The second edit would be recorded now if it didn't wait for the first.
			await timeout(0);
			const computedWhileFirstPersists = compute.callCount;
			gate.release.complete();
			await Promise.all(taken);

			assert.deepStrictEqual({ computedWhileFirstPersists, recorded: (await db.getAllFileEdits()).map(edit => edit.toolCallId) }, {
				computedWhileFirstPersists: 1,
				recorded: ['tc-0', 'tc-1'],
			});
		} finally {
			gate.release.complete();
			compute.restore();
		}
	});

	/** The contents an edit recorded, as `before -> after`. */
	async function readRecordedEdit(toolCallId: string, filePath: string): Promise<string> {
		const content = await db.readFileEditContent(toolCallId, filePath);
		const decoder = new TextDecoder();
		return content ? `${decoder.decode(content.beforeContent)} -> ${decoder.decode(content.afterContent)}` : 'not recorded';
	}

	for (const withToolInput of [true, false]) {
		test(`records each edit of a file in a batch of tool calls, which all start before any runs (tool input: ${withToolInput})`, async () => {
			const resource = URI.file('/workspace/batch.txt');
			await fileService.writeFile(resource, VSBuffer.fromString('original'));
			const calls = ['a', 'b', 'c'].map(id => ({ id, input: withToolInput ? { path: resource.fsPath, new_str: id } : undefined }));
			await Promise.all(calls.map(call => tracker.trackEditStart(resource.fsPath, undefined, call.input)));
			const recorded: string[] = [];
			for (const call of calls) {
				await fileService.writeFile(resource, VSBuffer.fromString(`after ${call.id}`));
				await tracker.completeEdit(resource.fsPath, call.input);
				await tracker.takeCompletedEdit('turn-1', call.id, resource.fsPath, 'edit', call.input, 'model', false);
				recorded.push(await readRecordedEdit(call.id, resource.fsPath));
			}

			assert.deepStrictEqual({ recorded, editing: fileEditCoordinator.isEditing(resource) }, {
				recorded: ['original -> after a', 'after a -> after b', 'after b -> after c'],
				editing: false,
			});
		});
	}

	test('starts an edit of a batch from what its last completed edit wrote, and releases edits whose completion was missed', async () => {
		const resource = URI.file('/workspace/batch.txt');
		await fileService.writeFile(resource, VSBuffer.fromString('original'));
		const [completed, failed, missed, last] = ['completed', 'failed', 'missed', 'last'].map(id => ({ path: resource.fsPath, new_str: id }));
		await Promise.all([completed, failed, missed, last].map(input => tracker.trackEditStart(resource.fsPath, undefined, input)));
		await fileService.writeFile(resource, VSBuffer.fromString('first'));
		await tracker.completeEdit(resource.fsPath, completed);
		await tracker.takeCompletedEdit('turn-1', 'completed', resource.fsPath, 'edit', completed, 'model', false);
		// A tool that fails is taken without completing, and the completion of `missed` never arrives.
		const failedEdit = await tracker.takeCompletedEdit('turn-1', 'failed', resource.fsPath, 'edit', failed, 'model', false);
		await fileService.writeFile(resource, VSBuffer.fromString('last'));
		await tracker.completeEdit(resource.fsPath, last);
		await tracker.takeCompletedEdit('turn-1', 'last', resource.fsPath, 'edit', last, 'model', false);

		assert.deepStrictEqual({ failedEdit, last: await readRecordedEdit('last', resource.fsPath), editing: fileEditCoordinator.isEditing(resource) }, {
			failedEdit: undefined,
			last: 'first -> last',
			editing: false,
		});
	});

	test('tracks edit start and complete for existing file', async () => {
		await fileService.writeFile(URI.file('/workspace/test.txt'), VSBuffer.fromString('original content\nline 2'));

		await tracker.trackEditStart('/workspace/test.txt');
		await fileService.writeFile(URI.file('/workspace/test.txt'), VSBuffer.fromString('modified content\nline 2\nline 3'));
		await tracker.completeEdit('/workspace/test.txt');

		const fileEdit = await tracker.takeCompletedEdit('turn-1', 'tc-1', '/workspace/test.txt', '', undefined, undefined, false);
		assert.ok(fileEdit);
		assert.strictEqual(fileEdit.type, ToolResultContentType.FileEdit);
		assert.strictEqual(diffComputeService.callCount, 1);

		// URIs are parseable session-db: URIs
		const beforeFields = parseSessionDbUri(fileEdit.before!.content.uri);
		assert.ok(beforeFields);
		assert.strictEqual(beforeFields.sessionUri, 'copilot:/test-session');
		assert.strictEqual(beforeFields.toolCallId, 'tc-1');
		assert.strictEqual(beforeFields.filePath, '/workspace/test.txt');
		assert.strictEqual(beforeFields.part, 'before');

		const afterFields = parseSessionDbUri(fileEdit.after!.content.uri);
		assert.ok(afterFields);
		assert.strictEqual(afterFields.part, 'after');

		// Content is persisted in the database (wait for fire-and-forget write)
		await new Promise(r => setTimeout(r, 50));

		const content = await db.readFileEditContent('tc-1', '/workspace/test.txt');
		assert.ok(content);
		assert.strictEqual(new TextDecoder().decode(content.beforeContent), 'original content\nline 2');
		assert.strictEqual(new TextDecoder().decode(content.afterContent), 'modified content\nline 2\nline 3');
	});

	test('tracks edit for newly created file (no before content)', async () => {
		await tracker.trackEditStart('/workspace/new-file.txt');
		await fileService.writeFile(URI.file('/workspace/new-file.txt'), VSBuffer.fromString('new file\ncontent'));
		await tracker.completeEdit('/workspace/new-file.txt');

		const fileEdit = await tracker.takeCompletedEdit('turn-1', 'tc-2', '/workspace/new-file.txt', '', undefined, undefined, false);
		assert.ok(fileEdit);

		// Wait for the fire-and-forget DB write to complete
		await new Promise(r => setTimeout(r, 50));

		const content = await db.readFileEditContent('tc-2', '/workspace/new-file.txt');
		assert.ok(content);
		assert.strictEqual(new TextDecoder().decode(content.beforeContent), '');
		assert.strictEqual(new TextDecoder().decode(content.afterContent), 'new file\ncontent');
	});

	test('decodes the snapshots of a file in another encoding, like Windows-1252, for its counts and attribution, and without a decoder counts its lines byte for byte', async () => {
		const attributedTexts: string[] = [];
		const services = new ServiceCollection(
			[ILogService, new NullLogService()],
			[IFileService, fileService],
			[IAgentHostFileEditCoordinator, fileEditCoordinator],
			[IDiffComputeService, new InProcessDiffComputeService()],
			[ISessionDataService, createSessionDataService(db)],
			[IAgentEditAttributionService, new class extends NullAgentEditAttributionService {
				override async recordEdit(edit: IAgentEditAttribution) { attributedTexts.push(edit.beforeText, edit.afterText); return undefined; }
			}],
			[IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory()],
			[IEditArcReporterService, new NullEditArcReporterService()],
		);
		const instantiationService = disposables.add(new InstantiationService(services));
		const file = URI.file('/workspace/notes.txt');
		const editAccent = async (toolCallId: string, decodeTexts?: (contents: readonly VSBuffer[]) => Promise<string[]>) => {
			const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, location, () => 'copilot:/test-session', undefined, decodeTexts ? { toUri: URI.file, toFileServiceUri: URI.file, decodeTexts } : undefined));
			await fileService.writeFile(file, VSBuffer.wrap(new Uint8Array([0xE9, 0x6C, 0xE8, 0x76, 0x65, 0x0A]))); // "élève" in Windows-1252
			await localTracker.trackEditStart(file.fsPath);
			await fileService.writeFile(file, VSBuffer.wrap(new Uint8Array([0xE8, 0x6C, 0xE8, 0x76, 0x65, 0x0A]))); // "èlève"
			await localTracker.completeEdit(file.fsPath);
			const fileEdit = await localTracker.takeCompletedEdit('turn-1', toolCallId, file.fsPath, '', undefined, undefined, false);
			const record = (await db.getAllFileEdits()).find(r => r.toolCallId === toolCallId);
			return { diff: fileEdit?.diff, addedLines: record?.addedLines, removedLines: record?.removedLines, attributedTexts: attributedTexts.splice(0) };
		};

		const decoded = await editAccent('tc-decoded', async contents => contents.map(content => String.fromCharCode(...content.buffer)));
		const undecoded = await editAccent('tc-undecoded');

		assert.deepStrictEqual({ decoded, undecoded }, {
			decoded: { diff: { added: 1, removed: 1 }, addedLines: 1, removedLines: 1, attributedTexts: ['élève\n', 'èlève\n'] },
			undecoded: { diff: { added: 1, removed: 1 }, addedLines: 1, removedLines: 1, attributedTexts: ['\uFFFDl\uFFFDve\n', '\uFFFDl\uFFFDve\n'] },
		});
	});

	test('takeCompletedEdit returns undefined for unknown file path', async () => {
		const result = await tracker.takeCompletedEdit('turn-1', 'tc-x', '/nonexistent', '', undefined, undefined, false);
		assert.strictEqual(result, undefined);
	});

	test('acquires its own database reference after the owner is disposed during diff computation', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'file-edit-reference-'));
		const resource = URI.parse('copilot:/edit-reference');
		const dataService = new SessionDataService(URI.file(directory), fileService, new NullLogService());
		const owner = dataService.openDatabase(resource);
		const computing = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const compute = stub(diffComputeService, 'computeDiffCounts').callsFake(async () => {
			computing.complete();
			await release.p;
			return { added: 1, removed: 1, changes: [] };
		});
		const services = new ServiceCollection(
			[ILogService, new NullLogService()],
			[IFileService, fileService],
			[IAgentHostFileEditCoordinator, fileEditCoordinator],
			[ISessionDataService, dataService],
			[IDiffComputeService, diffComputeService],
			[IAgentEditAttributionService, new NullAgentEditAttributionService()],
			[IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory()],
			[IEditArcReporterService, new NullEditArcReporterService()],
		);
		const instantiationService = disposables.add(new InstantiationService(services));
		const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, { ...location, storage: resource }, () => resource.toString(), undefined, undefined));
		let processing: ReturnType<FileEditTracker['takeCompletedEdit']> | undefined;
		try {
			await owner.object.createTurn('turn-1');
			const path = '/workspace/reference.txt';
			await fileService.writeFile(URI.file(path), VSBuffer.fromString('before'));
			await localTracker.trackEditStart(path);
			await fileService.writeFile(URI.file(path), VSBuffer.fromString('after'));
			await localTracker.completeEdit(path);
			processing = localTracker.takeCompletedEdit('turn-1', 'tc-reference', path, 'edit', undefined, 'model', false);
			await computing.p;
			owner.dispose();
			await owner.object.close();
			release.complete();
			await processing;
			const persisted = dataService.openDatabase(resource);
			try {
				const content = await persisted.object.readFileEditContent('tc-reference', path);
				assert.deepStrictEqual(content && {
					before: content.beforeContent && VSBuffer.wrap(content.beforeContent).toString(),
					after: content.afterContent && VSBuffer.wrap(content.afterContent).toString(),
				}, { before: 'before', after: 'after' });
			} finally {
				persisted.dispose();
				await persisted.object.close();
			}
		} finally {
			release.complete();
			await processing;
			owner.dispose();
			await owner.object.close();
			compute.restore();
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test('attaches Agent attribution marker to the file edit result', async () => {
		const services = new ServiceCollection();
		let arcReportCount = 0;
		let recordedEdit: IAgentEditAttribution | undefined;
		services.set(ILogService, new NullLogService());
		services.set(IFileService, fileService);
		services.set(IAgentHostFileEditCoordinator, fileEditCoordinator);
		services.set(IDiffComputeService, new TestDiffComputeService());
		services.set(ISessionDataService, createSessionDataService(db));
		services.set(IAgentEditAttributionService, {
			_serviceBrand: undefined,
			setEnabled: () => { },
			recordEdit: async edit => {
				recordedEdit = edit;
				return {
					version: 1,
					editId: 'edit-1',
					sequence: 1,
					beforeDigest: createFileEditContentDigest(edit.beforeText),
					afterDigest: createFileEditContentDigest(edit.afterText),
				};
			},
			flushSession: async () => { },
			prepareFlush: async () => undefined,
			commitFlush: async () => ({ outcome: 'missing', agentModifiedCount: 0 }),
			cancelFlush: async () => ({ outcome: 'missing', agentModifiedCount: 0 }),
		});
		services.set(IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory());
		services.set(IEditArcReporterService, {
			_serviceBrand: undefined,
			reportEdit: async () => { arcReportCount++; },
		});
		const instantiationService: IInstantiationService = disposables.add(new InstantiationService(services));
		const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, location, () => 'copilot:/test-session', undefined, undefined));
		await fileService.writeFile(URI.file('/workspace/marker.txt'), VSBuffer.fromString('before'));

		await localTracker.trackEditStart('/workspace/marker.txt');
		await fileService.writeFile(URI.file('/workspace/marker.txt'), VSBuffer.fromString('after'));
		await localTracker.completeEdit('/workspace/marker.txt');
		const chatUri = buildChatUri('copilot:/test-session', 'side');
		const result = await localTracker.takeCompletedEdit('turn-1', 'tc-marker', '/workspace/marker.txt', 'edit', undefined, 'model', false, undefined, chatUri, undefined, undefined, 'edit-account');

		assert.deepStrictEqual({
			marker: result && getFileEditAttributionMarker(result),
			arcReportCount,
			sessionUri: recordedEdit?.sessionUri,
			chatUri: recordedEdit?.chatUri,
			copilotTrackingId: recordedEdit?.copilotTrackingId,
		}, {
			marker: {
				version: 1,
				editId: 'edit-1',
				sequence: 1,
				beforeDigest: createFileEditContentDigest('before'),
				afterDigest: createFileEditContentDigest('after'),
			},
			arcReportCount: 1,
			sessionUri: 'copilot:/test-session',
			chatUri,
			copilotTrackingId: 'edit-account',
		});
	});

	test('returns the file edit result when attribution fails', async () => {
		const services = new ServiceCollection();
		services.set(ILogService, new NullLogService());
		services.set(IFileService, fileService);
		services.set(IAgentHostFileEditCoordinator, fileEditCoordinator);
		services.set(IDiffComputeService, new TestDiffComputeService());
		services.set(ISessionDataService, createSessionDataService(db));
		services.set(IAgentEditAttributionService, {
			_serviceBrand: undefined,
			setEnabled: () => { },
			recordEdit: async () => {
				throw new Error('Attribution failed');
			},
			flushSession: async () => { },
			prepareFlush: async () => undefined,
			commitFlush: async () => ({ outcome: 'missing', agentModifiedCount: 0 }),
			cancelFlush: async () => ({ outcome: 'missing', agentModifiedCount: 0 }),
		});
		services.set(IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory());
		services.set(IEditArcReporterService, new NullEditArcReporterService());
		const instantiationService: IInstantiationService = disposables.add(new InstantiationService(services));
		const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, location, () => 'copilot:/test-session', undefined, undefined));
		await fileService.writeFile(URI.file('/workspace/fallback.txt'), VSBuffer.fromString('before'));

		await localTracker.trackEditStart('/workspace/fallback.txt');
		await fileService.writeFile(URI.file('/workspace/fallback.txt'), VSBuffer.fromString('after'));
		await localTracker.completeEdit('/workspace/fallback.txt');
		const result = await localTracker.takeCompletedEdit('turn-1', 'tc-fallback', '/workspace/fallback.txt', 'edit', undefined, 'model', false);

		assert.deepStrictEqual({
			type: result?.type,
			marker: result && getFileEditAttributionMarker(result),
		}, {
			type: ToolResultContentType.FileEdit,
			marker: undefined,
		});
	});

	test('reuses the existing diff and does not wait for ARC reporting', async () => {
		const reportStarted = new DeferredPromise<IEditArcReporterLaunchParams>();
		const releaseReport = new DeferredPromise<void>();
		const services = new ServiceCollection();
		const localDiffComputeService = new TestDiffComputeService();
		services.set(ILogService, new NullLogService());
		services.set(IFileService, fileService);
		services.set(IAgentHostFileEditCoordinator, fileEditCoordinator);
		services.set(IDiffComputeService, localDiffComputeService);
		services.set(ISessionDataService, createSessionDataService(db));
		services.set(IAgentEditAttributionService, new NullAgentEditAttributionService());
		services.set(IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory());
		services.set(IEditArcReporterService, {
			_serviceBrand: undefined,
			reportEdit: async params => {
				reportStarted.complete(params);
				await releaseReport.p;
			},
		});
		const instantiationService: IInstantiationService = disposables.add(new InstantiationService(services));
		const localTracker = disposables.add(instantiationService.createInstance(FileEditTracker, location, () => 'copilot:/test-session', undefined, undefined));
		await fileService.writeFile(URI.file('/workspace/non-blocking.txt'), VSBuffer.fromString('before'));

		await localTracker.trackEditStart('/workspace/non-blocking.txt', 'plan');
		await fileService.writeFile(URI.file('/workspace/non-blocking.txt'), VSBuffer.fromString('after'));
		await localTracker.completeEdit('/workspace/non-blocking.txt');
		const resultPromise = localTracker.takeCompletedEdit('turn-1', 'tc-non-blocking', '/workspace/non-blocking.txt', 'apply_patch', undefined, 'model', false, undefined, undefined, 'hydrafusion-max', 'hydrafusion-max');
		const report = await reportStarted.p;
		let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
		const completion = await Promise.race([
			resultPromise.then(() => 'complete' as const),
			new Promise<'timeout'>(resolve => {
				timeoutHandle = setTimeout(() => resolve('timeout'), 100);
			}),
		]);
		if (timeoutHandle) {
			clearTimeout(timeoutHandle);
		}
		releaseReport.complete();
		const result = await resultPromise;

		assert.deepStrictEqual({
			completion,
			resultType: result?.type,
			diffCallCount: localDiffComputeService.callCount,
			detailedDiffCallCount: localDiffComputeService.detailedCallCount,
			initialEdit: report.initialEdit,
			mode: report.mode,
			autoTier: report.autoTier,
			fusionModel: report.fusionModel,
		}, {
			completion: 'complete',
			resultType: ToolResultContentType.FileEdit,
			diffCallCount: 1,
			detailedDiffCallCount: 0,
			initialEdit: {
				replacements: [{ start: 0, endExclusive: 6, text: 'after' }]
			},
			mode: 'plan',
			autoTier: 'hydrafusion-max',
			fusionModel: 'hydrafusion-max',
		});
	});

	for (const toolName of ['Write', 'create', 'Edit', 'edit', 'str_replace', 'str_replace_editor', 'apply_patch']) {
		test(`ARC uses the precise diff rather than broad ${toolName} replacement ranges`, async () => {
			const before = ['const first = 1;', ...Array.from({ length: 100 }, (_, i) => `// unchanged line ${i}`), 'const last = 2;'].join('\n');
			const after = before.replace('= 1;', '= 3;').replace('= 2;', '= 4;');
			const toolInput = {
				content: after, file_text: after,
				old_string: before, new_string: after,
				old_str: before, new_str: after,
				command: 'str_replace',
			};
			const localDiffComputeService = new TestDiffComputeService(computeDiffCounts(before, after, 5000));
			const reports: IEditArcReporterLaunchParams[] = [];
			const child = disposables.add(instantiationService.createChild(new ServiceCollection(
				[IDiffComputeService, localDiffComputeService],
				[IEditArcReporterService, { _serviceBrand: undefined, reportEdit: async (params: IEditArcReporterLaunchParams) => { reports.push(params); } }],
			)));
			const localTracker = disposables.add(child.createInstance(FileEditTracker, location, () => 'copilot:/test-session', 'copilotcli', undefined));
			const resource = URI.file('/workspace/precise.txt');
			await fileService.writeFile(resource, VSBuffer.fromString(before));
			await localTracker.trackEditStart(resource.fsPath, undefined, toolInput);
			await fileService.writeFile(resource, VSBuffer.fromString(after));
			await localTracker.completeEdit(resource.fsPath, toolInput);
			await localTracker.takeCompletedEdit('turn-1', 'precise', resource.fsPath, toolName, toolInput, 'model', false);

			assert.deepStrictEqual({
				diffCallCount: localDiffComputeService.callCount,
				detailedDiffCallCount: localDiffComputeService.detailedCallCount,
				reports: reports.map(report => {
					const arc = new EditArcTracker(report.beforeText, report.initialEdit);
					return { originalCharCount: arc.getOriginalCharacterCount(), ...arc.getValues() };
				}),
			}, {
				diffCallCount: 1,
				detailedDiffCallCount: 0,
				reports: [{ originalCharCount: 2, arc: 2, insertedLineCounts: 2, deletedLineCounts: 2 }],
			});
		});
	}

	for (const failure of ['timeout', 'error', 'non-reconstructing'] as const) {
		test(`skips ARC without disrupting file edits when the diff is ${failure}`, async () => {
			const before = 'aaa\nunchanged\nzzz';
			const after = 'AAA\nunchanged\nZZZ';
			const warnings: string[] = [];
			let arcReports = 0;
			let survivalReports = 0;
			let attributionReports = 0;
			const child = disposables.add(instantiationService.createChild(new ServiceCollection(
				[ILogService, new class extends NullLogService {
					override warn(message: string) { warnings.push(message); }
				}()],
				[IDiffComputeService, new class extends TestDiffComputeService {
					override async computeDiffCounts() {
						if (failure === 'error') {
							throw new Error('Diff failed');
						}
						return {
							added: 2, removed: 2, hitTimeout: failure === 'timeout',
							changes: failure === 'timeout' ? [{ startOffset: 0, endOffsetExclusive: before.length, newText: after }] : [],
						};
					}
				}()],
				[IEditArcReporterService, { _serviceBrand: undefined, reportEdit: async () => { arcReports++; } }],
				[IEditSurvivalReporterFactory, { _serviceBrand: undefined, launch: () => { survivalReports++; return Disposable.None; } }],
				[IAgentEditAttributionService, new class extends NullAgentEditAttributionService {
					override async recordEdit() { attributionReports++; return undefined; }
				}()],
			)));
			const localTracker = disposables.add(child.createInstance(FileEditTracker, location, () => 'copilot:/test-session', 'copilotcli', undefined));
			const resource = URI.file('/workspace/imprecise.txt');
			await fileService.writeFile(resource, VSBuffer.fromString(before));
			await localTracker.trackEditStart(resource.fsPath);
			await fileService.writeFile(resource, VSBuffer.fromString(after));
			await localTracker.completeEdit(resource.fsPath);
			const result = await localTracker.takeCompletedEdit('turn-1', 'imprecise', resource.fsPath, 'Write', { content: after }, 'model', false);

			assert.deepStrictEqual({
				arcReports, survivalReports, attributionReports,
				resultType: result?.type,
				persisted: await readRecordedEdit('imprecise', resource.fsPath),
				warned: warnings.some(message => message.includes('Skipping ARC telemetry: no precise diff')),
				editing: fileEditCoordinator.isEditing(resource),
			}, {
				arcReports: 0, survivalReports: 1, attributionReports: 1,
				resultType: ToolResultContentType.FileEdit,
				persisted: `${before} -> ${after}`,
				warned: true,
				editing: false,
			});
		});
	}

	test('Write to non-existent file records kind=create with removed=0', async () => {
		const services = new ServiceCollection();
		services.set(ILogService, new NullLogService());
		services.set(IFileService, fileService);
		services.set(IAgentHostFileEditCoordinator, fileEditCoordinator);
		services.set(IDiffComputeService, new TestDiffComputeService(computeDiffCounts('', 'fresh', 5000)));
		services.set(ISessionDataService, createSessionDataService(db));
		services.set(IAgentEditAttributionService, new NullAgentEditAttributionService());
		services.set(IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory());
		services.set(IEditArcReporterService, new NullEditArcReporterService());
		const inst: IInstantiationService = disposables.add(new InstantiationService(services));
		const localTracker = disposables.add(inst.createInstance(FileEditTracker, location, () => 'copilot:/test-session', undefined, undefined));

		await localTracker.trackEditStart('/workspace/brand-new.txt');
		await fileService.writeFile(URI.file('/workspace/brand-new.txt'), VSBuffer.fromString('fresh'));
		await localTracker.completeEdit('/workspace/brand-new.txt');

		const fileEdit = await localTracker.takeCompletedEdit('turn-1', 'tc-create', '/workspace/brand-new.txt', '', undefined, undefined, false);
		assert.ok(fileEdit);

		const records = await db.getAllFileEdits();
		const created = records.find(r => r.toolCallId === 'tc-create');
		assert.deepStrictEqual({
			diff: fileEdit.diff,
			kind: created?.kind,
			addedLines: created?.addedLines,
			removedLines: created?.removedLines,
		}, {
			diff: { added: 1, removed: 0 },
			kind: 'create',
			addedLines: 1,
			removedLines: 0,
		});
	});

	test('reports a created file without a before state, and an edited empty file with one', async () => {
		const cases = {
			created: { before: undefined, after: 'created' },
			createdEmpty: { before: undefined, after: '' },
			existingEmpty: { before: '', after: 'filled' },
			neverWritten: { before: undefined, after: undefined },
		};
		const actual: Record<string, object> = {};
		for (const [name, { before, after }] of Object.entries(cases)) {
			const path = `/workspace/${name}.txt`;
			if (before !== undefined) {
				await fileService.writeFile(URI.file(path), VSBuffer.fromString(before));
			}
			await tracker.trackEditStart(path);
			if (after !== undefined) {
				await fileService.writeFile(URI.file(path), VSBuffer.fromString(after));
			}
			await tracker.completeEdit(path);
			const fileEdit = await tracker.takeCompletedEdit('turn-1', name, path, '', undefined, undefined, false);
			// The edit as a client receives it.
			const live = normalizeFileEdit(JSON.parse(JSON.stringify(fileEdit)));
			const persisted = (await db.getAllFileEdits()).find(record => record.toolCallId === name);
			actual[name] = { live: live?.kind, hasBefore: live?.beforeContentUri !== undefined, persisted: persisted?.kind };
		}

		assert.deepStrictEqual(actual, {
			created: { live: 'create', hasBefore: false, persisted: 'create' },
			createdEmpty: { live: 'create', hasBefore: false, persisted: 'create' },
			existingEmpty: { live: 'edit', hasBefore: true, persisted: 'edit' },
			neverWritten: { live: 'edit', hasBefore: true, persisted: 'edit' },
		});
	});

	for (const unreadable of ['before', 'after'] as const) {
		test(`does not report the edit of an existing file that could not be read ${unreadable} the edit`, async () => {
			const resource = URI.file('/workspace/unreadable.txt');
			await fileService.writeFile(resource, VSBuffer.fromString('existing'));
			const read = stub(fileService, 'readFile').callThrough();
			read.onCall(unreadable === 'before' ? 0 : 1).rejects(new FileOperationError('denied', FileOperationResult.FILE_PERMISSION_DENIED));
			try {
				await tracker.trackEditStart(resource.fsPath);
				const editingWhileRunning = fileEditCoordinator.isEditing(resource);
				await fileService.writeFile(resource, VSBuffer.fromString(''));
				await tracker.completeEdit(resource.fsPath);
				const editingOnceCompleted = fileEditCoordinator.isEditing(resource);
				const fileEdit = await tracker.takeCompletedEdit('turn-1', 'unreadable', resource.fsPath, '', undefined, undefined, false);

				assert.deepStrictEqual({ editingWhileRunning, editingOnceCompleted, fileEdit, persisted: await db.getAllFileEdits() }, {
					editingWhileRunning: true, editingOnceCompleted: false, fileEdit: undefined, persisted: [],
				});
			} finally {
				read.restore();
			}
		});
	}

	for (const [unreadable, expected] of [['first', ['second: existing -> second']], ['second', ['first: existing -> first', 'second: first -> second']]] as const) {
		test(`records the edits of a batch whose starting content is known when the file could not be read before the ${unreadable} one`, async () => {
			const resource = URI.file('/workspace/batch-unreadable.txt');
			await fileService.writeFile(resource, VSBuffer.fromString('existing'));
			const read = stub(fileService, 'readFile').callThrough();
			read.onCall(unreadable === 'first' ? 0 : 1).rejects(new FileOperationError('denied', FileOperationResult.FILE_PERMISSION_DENIED));
			try {
				await tracker.trackEditStart(resource.fsPath, undefined, 'first');
				await tracker.trackEditStart(resource.fsPath, undefined, 'second');
				for (const edit of ['first', 'second']) {
					await fileService.writeFile(resource, VSBuffer.fromString(edit));
					await tracker.completeEdit(resource.fsPath, edit);
				}
				const editingBeforeTaken = fileEditCoordinator.isEditing(resource);
				const reported: string[] = [];
				for (const edit of ['first', 'second']) {
					if (await tracker.takeCompletedEdit('turn-1', edit, resource.fsPath, '', edit, undefined, false)) {
						reported.push(edit);
					}
				}
				const persisted: string[] = [];
				for (const record of await db.getAllFileEdits()) {
					const content = await db.readFileEditContent(record.toolCallId, record.filePath);
					persisted.push(`${record.toolCallId}: ${VSBuffer.wrap(content!.beforeContent!)} -> ${VSBuffer.wrap(content!.afterContent!)}`);
				}

				assert.deepStrictEqual({ editingBeforeTaken, reported, persisted, editing: fileEditCoordinator.isEditing(resource) }, {
					editingBeforeTaken: true, reported: expected.map(edit => edit.split(':')[0]), persisted: expected, editing: false,
				});
			} finally {
				read.restore();
			}
		});
	}

	test('before and after content can be read from database', async () => {
		await fileService.writeFile(URI.file('/workspace/file.ts'), VSBuffer.fromString('original'));

		await tracker.trackEditStart('/workspace/file.ts');
		await fileService.writeFile(URI.file('/workspace/file.ts'), VSBuffer.fromString('modified'));
		await tracker.completeEdit('/workspace/file.ts');

		await tracker.takeCompletedEdit('turn-1', 'tc-3', '/workspace/file.ts', '', undefined, undefined, false);

		const content = await db.readFileEditContent('tc-3', '/workspace/file.ts');
		assert.ok(content);
		assert.strictEqual(new TextDecoder().decode(content.beforeContent), 'original');
		assert.strictEqual(new TextDecoder().decode(content.afterContent), 'modified');
	});
});
