/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import assert from 'assert';
import { DeferredPromise } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IReference } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Schemas } from '../../../../base/common/network.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { IDiffComputeService } from '../../common/diffComputeService.js';
import { fixedChatOwnerRef, type IAgentChatOwnerRef } from '../../common/agent.js';
import { AgentHostClientType } from '../../common/agentHostClientInfo.js';
import { AgentHostClientConnectionKind, AgentHostLaunchKind, AgentHostTransportKind } from '../../common/agentHostTelemetry.js';
import { IAgentEditAttributionService, NullAgentEditAttributionService } from '../../common/fileEditAttribution.js';
import { ISessionDatabase, ISessionDataService } from '../../common/sessionDataService.js';
import { ToolResultContentType } from '../../common/state/sessionState.js';
import { ClaudeFileEditObserver } from '../../node/claude/claudeFileEditObserver.js';
import { ClaudeMapperState } from '../../node/claude/claudeMapSessionEvents.js';
import { IEditSurvivalReporterFactory, NullEditSurvivalReporterFactory } from '../../node/shared/editSurvivalReporter.js';
import { IEditArcReporterLaunchParams, IEditArcReporterService } from '../../node/shared/editArcReporter.js';
import { createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';
import { AgentHostFileEditCoordinator, IAgentHostFileEditCoordinator } from '../../node/agentHostFileEditCoordinator.js';
import { TestChatOwnerRef } from './agentChatContextTestUtils.js';
import { InProcessDiffComputeService } from './inProcessDiffComputeService.js';

interface IObserverHarness {
	readonly observer: ClaudeFileEditObserver;
	readonly db: TestSessionDatabase;
	readonly fileService: FileService;
	readonly mapperState: ClaudeMapperState;
	readonly arcReports: IEditArcReporterLaunchParams[];
	readonly fileEditCoordinator: AgentHostFileEditCoordinator;
}

function createObserver(disposables: Pick<import('../../../../base/common/lifecycle.js').DisposableStore, 'add'>, owner: IAgentChatOwnerRef = fixedChatOwnerRef(URI.parse('claude:/sess-1'))): IObserverHarness {
	const fileService = createInMemoryFileService(disposables, Schemas.file);

	const db = new TestSessionDatabase();
	const dbRef: IReference<ISessionDatabase> = { object: db, dispose: () => { } };
	const arcReports: IEditArcReporterLaunchParams[] = [];
	const fileEditCoordinator = disposables.add(new AgentHostFileEditCoordinator());

	const services = new ServiceCollection(
		[ILogService, new NullLogService()],
		[IFileService, fileService],
		[IAgentHostFileEditCoordinator, fileEditCoordinator],
		[ISessionDataService, createSessionDataService(db)],
		[IDiffComputeService, new InProcessDiffComputeService()],
		[IAgentEditAttributionService, new NullAgentEditAttributionService()],
		[IEditSurvivalReporterFactory, new NullEditSurvivalReporterFactory()],
		[IEditArcReporterService, {
			_serviceBrand: undefined,
			reportEdit: async (params: IEditArcReporterLaunchParams) => {
				arcReports.push(params);
			},
		}],
	);
	const instantiationService: IInstantiationService = disposables.add(new InstantiationService(services));
	const observer = disposables.add(instantiationService.createInstance(
		ClaudeFileEditObserver,
		URI.parse('claude:/sess-1'),
		URI.parse('ahp-chat:/conversation'),
		owner,
		dbRef,
	));
	return { observer, db, fileService, mapperState: new ClaudeMapperState(), arcReports, fileEditCoordinator };
}

function assistantMessage(content: unknown): Extract<SDKMessage, { type: 'assistant' }> {
	return { type: 'assistant', message: { content } } as Extract<SDKMessage, { type: 'assistant' }>;
}

function userMessage(content: unknown, parentToolUseId: string | null = null): Extract<SDKMessage, { type: 'user' }> {
	return { type: 'user', message: { content }, parent_tool_use_id: parentToolUseId } as Extract<SDKMessage, { type: 'user' }>;
}

suite('ClaudeFileEditObserver', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('replace_all preserves short unchanged gaps in the ARC edit', async () => {
		const { observer, fileService, mapperState, arcReports } = createObserver(disposables);
		const file = URI.file('/work/repeated.txt');
		await fileService.writeFile(file, VSBuffer.fromString('a a a a'));
		observer.observeAssistant(assistantMessage([
			{ type: 'tool_use', id: 'replace-all', name: 'Edit', input: { file_path: file.fsPath, old_string: 'a', new_string: 'b', replace_all: true } },
		]));
		await fileService.writeFile(file, VSBuffer.fromString('b b b b'));
		await observer.observeUser(userMessage([
			{ type: 'tool_result', tool_use_id: 'replace-all', content: 'ok' },
		]), 'turn-1', mapperState);
		assert.deepStrictEqual(arcReports.map(report => report.initialEdit), [{
			replacements: [0, 2, 4, 6].map(start => ({ start, endExclusive: start + 1, text: 'b' })),
		}]);
	});

	test('attributes edits to the live owner after the chat moves', async () => {
		const owner = disposables.add(new TestChatOwnerRef(URI.parse('claude:/original')));
		const { observer, fileService, mapperState, arcReports } = createObserver(disposables, owner);
		const file = URI.file('/work/moved.txt');
		await fileService.writeFile(file, VSBuffer.fromString('before'));
		observer.observeAssistant(assistantMessage([
			{ type: 'tool_use', id: 'moved-edit', name: 'Write', input: { file_path: file.fsPath, content: 'after' } },
		]));
		await fileService.writeFile(file, VSBuffer.fromString('after'));
		owner.set(URI.parse('claude:/new-owner'));
		await observer.observeUser(userMessage([
			{ type: 'tool_result', tool_use_id: 'moved-edit', content: 'ok' },
		]), 'turn-1', mapperState);
		assert.deepStrictEqual(arcReports.map(report => ({ storage: report.sessionUri, owner: report.ownerSessionUri })), [
			{ storage: 'claude:/sess-1', owner: 'claude:/new-owner' },
		]);
	});

	test('shares editing state through snapshot persistence without advertising a pre-write barrier', async () => {
		const { observer, fileService, mapperState, db, fileEditCoordinator } = createObserver(disposables);
		const resource = URI.file('/work/coordinated.txt');
		await fileService.writeFile(resource, VSBuffer.fromString('before'));
		const gate = { started: new DeferredPromise<void>(), release: new DeferredPromise<void>() };
		db.storeFileEdit = async edit => {
			gate.started.complete();
			await gate.release.p;
			db.addEdit(edit);
		};
		observer.observeAssistant(assistantMessage([
			{ type: 'tool_use', id: 'edit', name: 'Write', input: { file_path: resource.fsPath, content: 'after' } },
		]));
		const afterStart = fileEditCoordinator.isEditing(resource);
		await fileService.writeFile(resource, VSBuffer.fromString('after'));
		const completion = observer.observeUser(userMessage([
			{ type: 'tool_result', tool_use_id: 'edit', content: 'ok' },
		]), 'turn-1', mapperState);
		await gate.started.p;
		const whilePersisting = fileEditCoordinator.isEditing(resource);
		gate.release.complete();
		await completion;

		assert.deepStrictEqual({ afterStart, whilePersisting, afterCompletion: fileEditCoordinator.isEditing(resource), coordinated: fileEditCoordinator.isCoordinatedProvider('claude'), cachedType: mapperState.takeFileEdit('edit')?.type }, {
			afterStart: true, whilePersisting: true, afterCompletion: false, coordinated: false, cachedType: ToolResultContentType.FileEdit,
		});
	});

	test('observe assistant→user round-trip caches a file edit on the mapper state', async () => {
		const { observer, fileService, mapperState, arcReports } = createObserver(disposables);
		await fileService.writeFile(URI.file('/work/a.txt'), VSBuffer.fromString('before'));

		const clientContext = {
			clientType: AgentHostClientType.EditorWindow,
			connectionKind: AgentHostClientConnectionKind.RemoteExtensionHost,
			transportKind: AgentHostTransportKind.MessagePort,
			hostLaunchKind: AgentHostLaunchKind.VSCodeMainProcess,
			machineId: 'client-machine-id',
			devDeviceId: 'client-dev-device-id',
		};
		observer.observeAssistant(assistantMessage([
			{ type: 'tool_use', id: 'tu-1', name: 'Write', input: { file_path: '/work/a.txt', content: 'after' } },
		]), 'plan', clientContext);

		// Tool runs (we simulate it here): file content changes.
		await fileService.writeFile(URI.file('/work/a.txt'), VSBuffer.fromString('after'));

		await observer.observeUser(userMessage([
			{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok' },
		]), 'turn-1', mapperState);

		const cached = mapperState.takeFileEdit('tu-1');
		assert.deepStrictEqual({
			cachedType: cached?.type,
			arcMode: arcReports[0]?.mode,
			clientContext: arcReports[0]?.clientContext,
		}, {
			cachedType: ToolResultContentType.FileEdit,
			arcMode: 'plan',
			clientContext,
		});
	});

	test('reports whether the edit was made by a subagent chat', async () => {
		const { observer, fileService, mapperState, arcReports } = createObserver(disposables);
		await fileService.writeFile(URI.file('/work/s.txt'), VSBuffer.fromString('before'));
		const chatUri = 'ahp-chat:/00000000-0000-4000-8000-000000000001';
		for (const [toolUseId, isSubagent] of [['tu-root', false], ['tu-sub', true]] as const) {
			observer.observeAssistant(assistantMessage([
				{ type: 'tool_use', id: toolUseId, name: 'Write', input: { file_path: '/work/s.txt', content: 'after' } },
			]), undefined, undefined, { uri: chatUri, turnId: 'turn-1' });
			await fileService.writeFile(URI.file('/work/s.txt'), VSBuffer.fromString('after-' + toolUseId));
			await observer.observeUser(userMessage([
				{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' },
			], isSubagent ? 'task' : null), 'turn-1', mapperState, chatUri);
		}
		assert.deepStrictEqual(arcReports.map(r => r.isSubagent), [false, true]);
	});

	test('observeAssistant ignores non-edit tools and tools with no path', () => {
		const { observer, mapperState } = createObserver(disposables);

		observer.observeAssistant(assistantMessage([
			{ type: 'tool_use', id: 'tu-bash', name: 'Bash', input: { command: 'ls' } },
			{ type: 'tool_use', id: 'tu-bad', name: 'Write', input: {} }, // missing file_path
			{ type: 'text', text: 'hi' },
		]));

		// No tool_result for either id should produce a cached edit.
		assert.strictEqual(mapperState.takeFileEdit('tu-bash'), undefined);
		assert.strictEqual(mapperState.takeFileEdit('tu-bad'), undefined);
	});

	test('observeUser ignores tool_result for unknown tool_use_id', async () => {
		const { observer, mapperState } = createObserver(disposables);

		await observer.observeUser(userMessage([
			{ type: 'tool_result', tool_use_id: 'never-tracked', content: 'ok' },
		]), 'turn-1', mapperState);

		assert.strictEqual(mapperState.takeFileEdit('never-tracked'), undefined);
	});

	test('observe* tolerate non-array message content', async () => {
		const { observer, mapperState } = createObserver(disposables);

		observer.observeAssistant(assistantMessage('plain string body'));
		await observer.observeUser(userMessage('plain string body'), 'turn-1', mapperState);

		// No throws, no cached edits.
		assert.strictEqual(mapperState.takeFileEdit('any'), undefined);
	});
});
