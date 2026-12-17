/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, MockInstance, vi } from 'vitest';
import * as vscode from 'vscode';
import type { AgentTask, AgentTaskCreateRequest, AgentTaskGetResponse, AgentTaskListEventsResponse, AgentTaskListResponse, AgentTaskSessionEvent, AgentTaskState, AgentTaskSteerRequest, AgentTaskCreatePullRequestResponse, CCAModel } from '@vscode/copilot-api';
import { DefaultsOnlyConfigurationService } from '../../../../platform/configuration/common/defaultsOnlyConfigurationService';
import { InMemoryConfigurationService } from '../../../../platform/configuration/test/common/inMemoryConfigurationService';
import { IAuthenticationService } from '../../../../platform/authentication/common/authentication';
import { ICAPIClientService } from '../../../../platform/endpoint/common/capiClient';
import { IDomainService } from '../../../../platform/endpoint/common/domainService';
import { IVSCodeExtensionContext } from '../../../../platform/extContext/common/extensionContext';
import { FileType } from '../../../../platform/filesystem/common/fileTypes';
import { MockFileSystemService } from '../../../../platform/filesystem/node/test/mockFileSystemService';
import { IGitExtensionService } from '../../../../platform/git/common/gitExtensionService';
import { GithubRepoId, IGitService, RepoContext } from '../../../../platform/git/common/gitService';
import { PullRequestSearchItem } from '../../../../platform/github/common/githubAPI';
import { CustomAgentListItem, IGithubRepositoryService, IOctoKitService } from '../../../../platform/github/common/githubService';
import { OctoKitService } from '../../../../platform/github/common/octoKitServiceImpl';
import { FetchOptions, HeadersImpl, IFetcherService, Response } from '../../../../platform/networking/common/fetcherService';
import { NoopOTelService, resolveOTelConfig } from '../../../../platform/otel/common/index';
import { IExperimentationService } from '../../../../platform/telemetry/common/nullExperimentationService';
import { NullTelemetryService } from '../../../../platform/telemetry/common/nullTelemetryService';
import { TestLogService } from '../../../../platform/testing/common/testLogService';
import { MockExtensionContext } from '../../../../platform/test/node/extensionContext';
import { mock } from '../../../../util/common/test/simpleMock';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../util/common/test/testUtils';
import { DeferredPromise } from '../../../../util/vs/base/common/async';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { Emitter, Event } from '../../../../util/vs/base/common/event';
import { DisposableStore } from '../../../../util/vs/base/common/lifecycle';
import { observableValue } from '../../../../util/vs/base/common/observable';
import { IInstantiationService } from '../../../../util/vs/platform/instantiation/common/instantiation';
import { ChatRequestTurn2, ChatResponseMarkdownPart, ChatResponseTurn2, ChatToolInvocationPart } from '../../../../vscodeTypes';
import { ITaskApiClient, ListTaskEventsOptions, ListTasksOptions } from '../../common/taskApiTypes';
import { ChatSessionContentBuilder, extractTaskErrorDetail, formatTaskStoppedMessage } from '../copilotCloudSessionContentBuilder';
import { CopilotCloudSessionsProvider, ExternalSessionsMode, filterCloudSessions, formatNewSessionContextReference, getCloudSessionItemMetadata, getCloudSessionResources, getRecentInternalActivityCutoff, ICloudSessionVisibilityOptions, normalizeInitialSessionOptions, parseGitHubContextUrl, readExternalSessionsMode, resolveGitHubContextRepository, resolveOrPickGitHubContextRepository, SHOW_EXTERNAL_SESSIONS_SETTING, taskStateToChatSessionStatus } from '../copilotCloudSessionsProvider';
import { CloudTaskOwnership } from '../cloudTaskOwnership';
import { TaskApiBackend, TaskApiError, TaskApiHttpClient, parseRepoFromTaskUrl, isCloudCodingAgentTask } from '../taskApiBackend';
import { CloudSessionData } from '../../vscode/cloudAgentBackend';
import { IChatDelegationSummaryService } from '../../common/delegationSummaryService';
import { IPullRequestFileChangesService } from '../pullRequestFileChangesService';
import { isActiveTaskState, isFailedTaskState } from '../../vscode/copilotCodingAgentUtils';
import { NullCloudBackendInstrumentation, type ICloudBackendInstrumentation } from '../cloudBackendTelemetry';
import { MockOctoKitService } from '../../../agents/vscode-node/test/mockOctoKitService';
import { MockChatResponseStream } from '../../../test/node/testHelpers';
import { TaskTurnStreamer } from '../taskTurnStreamer';

vi.mock('vscode', async () => {
	const actual = await import('../../../../vscodeTypes');
	return {
		...actual,
		FileSystemError: class extends Error {
			readonly code = 'FileNotFound';
		},
		workspace: {
			get workspaceFolders() { return []; },
			get isAgentManaged() { return false; },
			asRelativePath: vi.fn((uri: vscode.Uri) => uri.path),
		},
		window: {
			onDidChangeWindowState: vi.fn(() => ({ dispose() { } })),
		},
		chat: {
			createChatParticipant: vi.fn(() => ({ dispose() { } })),
		},
		commands: {
			registerCommand: vi.fn(() => ({ dispose() { } })),
			executeCommand: vi.fn(async () => undefined),
		},
	};
});

class RecordingLogService extends TestLogService {
	override readonly trace = vi.fn();
	override readonly warn = vi.fn();
	override readonly error = vi.fn();
}

class TestGitService extends mock<IGitService>() {
	declare readonly _serviceBrand: undefined;
	override activeRepository = observableValue<RepoContext | undefined>(this, undefined);
	override initialize = vi.fn(async () => { });
	override repositories = [];
}

describe('copilotCloudSessionsProvider helpers', () => {
	it('formats every redesigned new-session context pill for the cloud request', () => {
		const references = [
			{ id: 'github-context:https://github.com/microsoft/vscode/issues/332805', name: 'Issue', value: 'GitHub context' },
			{ id: 'github-context:https://github.com/microsoft/vscode/pull/332825', name: 'Pull request', value: 'GitHub context' },
			{ id: 'sessions-additional-repository:https://github.com/microsoft/typescript', name: 'Repository', value: 'GitHub context' },
			{ id: 'sessions-additional-folder:file:///workspace/docs', name: 'Folder', value: vscode.Uri.file('/workspace/docs') },
			{ id: 'unrelated', name: 'Unrelated', value: 'Other context' },
		] satisfies vscode.ChatPromptReference[];

		expect(references.map(formatNewSessionContextReference)).toEqual([
			'GitHub resource: https://github.com/microsoft/vscode/issues/332805',
			'GitHub resource: https://github.com/microsoft/vscode/pull/332825',
			'GitHub repository: https://github.com/microsoft/typescript',
			`Folder: ${vscode.Uri.file('/workspace/docs').fsPath}`,
			undefined,
		]);
	});

	it('parses pasted GitHub issue and pull request URLs for the matching picker', () => {
		expect({
			issue: parseGitHubContextUrl(' https://github.com/microsoft/vscode/ISSUES/333149#issuecomment-1 ', 'issue'),
			pullRequest: parseGitHubContextUrl('https://www.github.com/microsoft/vscode/pull/333149/', 'pullRequest'),
			wrongPicker: parseGitHubContextUrl('https://github.com/microsoft/vscode/pull/333149', 'issue'),
			unrelated: parseGitHubContextUrl('https://example.com/microsoft/vscode/issues/333149', 'issue'),
		}).toEqual({
			issue: {
				repoId: 'microsoft/vscode',
				url: 'https://github.com/microsoft/vscode/issues/333149',
				label: 'microsoft/vscode#333149',
			},
			pullRequest: {
				repoId: 'microsoft/vscode',
				url: 'https://github.com/microsoft/vscode/pull/333149',
				label: 'microsoft/vscode#333149',
			},
			wrongPicker: undefined,
			unrelated: undefined,
		});
	});

	it('resolves a GitHub context repository from the selected workspace folder', async () => {
		const gitService = new TestGitService();
		gitService.getRepositoryFetchUrls = vi.fn(async () => ({
			rootUri: vscode.Uri.file('/workspace/docs'),
			remoteFetchUrls: ['https://github.com/microsoft/vscode-docs.git'],
		}));

		expect({
			folder: await resolveGitHubContextRepository(gitService, vscode.Uri.file('/workspace/docs')),
			repository: await resolveGitHubContextRepository(gitService, 'microsoft/vscode'),
		}).toEqual({
			folder: 'microsoft/vscode-docs',
			repository: 'microsoft/vscode',
		});
	});

	it('offers repository selection only when a selected folder cannot be resolved', async () => {
		const gitService = new TestGitService();
		gitService.getRepositoryFetchUrls = vi.fn(async () => undefined);
		const pickRepository = vi.fn(async () => 'microsoft/vscode');

		expect({
			selectedFolder: await resolveOrPickGitHubContextRepository(gitService, vscode.Uri.file('/workspace/vscode'), pickRepository),
			noFolder: await resolveOrPickGitHubContextRepository(gitService, undefined, pickRepository),
		}).toEqual({
			selectedFolder: 'microsoft/vscode',
			noFolder: undefined,
		});
		expect(pickRepository).toHaveBeenCalledTimes(1);
	});

	it('coerces object-shaped initialSessionOptions into option entries', () => {
		const logService = new RecordingLogService();
		const sessionResource = vscode.Uri.parse('copilot-cloud-agent:/1');

		const result = normalizeInitialSessionOptions({
			models: { id: 'gpt-4.1', name: 'GPT-4.1' },
			repositories: 'microsoft/vscode',
		}, logService, sessionResource);

		expect(result).toEqual([
			{ optionId: 'models', value: { id: 'gpt-4.1', name: 'GPT-4.1' } },
			{ optionId: 'repositories', value: 'microsoft/vscode' },
		]);
		expect(logService.warn).toHaveBeenCalledWith(expect.stringContaining('Coerced object-shaped initialSessionOptions'));
	});

	it('ignores unsupported initialSessionOptions payloads and logs a warning', () => {
		const logService = new RecordingLogService();

		const result = normalizeInitialSessionOptions({
			models: { foo: 'bar' },
		}, logService);

		expect(result).toEqual([]);
		expect(logService.warn).toHaveBeenCalledWith(expect.stringContaining('Ignoring unsupported initialSessionOptions'));
	});

	it('includes the task branch in PR-less cloud session metadata', () => {
		expect(getCloudSessionItemMetadata(
			{ owner: 'microsoft', name: 'vscode', host: 'github.com' },
			{ owner: 'microsoft', repo: 'vscode', baseRef: 'main', headRef: 'copilot/task-branch' },
		)).toEqual({
			owner: 'microsoft',
			name: 'vscode',
			host: 'github.com',
			branch: 'copilot/task-branch',
		});
	});

	it('reports only verified PR-closing issues in cloud session metadata', () => {
		const linkedIssues = [{
			url: 'https://github.com/microsoft/vscode/issues/335868',
			title: 'Info spotlight not screen reader accessible',
		}];
		const pullRequest: PullRequestSearchItem = {
			id: 'PR_example',
			number: 336399,
			title: 'Make spotlight info cards accessible',
			state: 'OPEN',
			url: 'https://github.com/microsoft/vscode/pull/336399',
			createdAt: '2026-09-01T00:00:00Z',
			updatedAt: '2026-09-02T00:00:00Z',
			author: null,
			repository: { owner: { login: 'microsoft' }, name: 'vscode' },
			additions: 1,
			deletions: 0,
			files: { totalCount: 1 },
			fullDatabaseId: 123,
			headRefOid: 'head',
			headRefName: 'copilot/fix-spotlight',
			baseRefName: 'main',
			body: 'Fixes #335868. Also mentions #123.',
			closingIssuesReferences: { nodes: linkedIssues },
		};

		expect({
			linked: getCloudSessionItemMetadata(undefined, undefined, pullRequest),
			unlinked: getCloudSessionItemMetadata(undefined, undefined, { ...pullRequest, closingIssuesReferences: { nodes: [] } })?.linkedIssues,
			unavailable: getCloudSessionItemMetadata(undefined, undefined, { ...pullRequest, closingIssuesReferences: undefined })?.linkedIssues,
		}).toEqual({
			linked: {
				owner: 'microsoft',
				name: 'vscode',
				branch: 'copilot/fix-spotlight',
				baseBranch: 'main',
				pullRequestUrl: 'https://github.com/microsoft/vscode/pull/336399',
				pullRequestState: 'open',
				linkedIssues,
			},
			unlinked: undefined,
			unavailable: undefined,
		});
	});

	it('keeps the task resource stable and reports the pull request URI for state migration', () => {
		// A task keeps its `/task/<id>` identity for its whole life. Once it has a pull request
		// it also reports the `/<prNumber>` URI it used to be listed under, so archive/pin/read
		// state recorded against that URI migrates forward instead of being orphaned.
		expect({
			prLess: getCloudSessionResources('abc-123', undefined),
			prBacked: getCloudSessionResources('abc-123', 325),
		}).toEqual({
			prLess: {
				resource: vscode.Uri.parse('copilot-cloud-agent:/task/abc-123'),
			},
			prBacked: {
				resource: vscode.Uri.parse('copilot-cloud-agent:/task/abc-123'),
				legacyResource: vscode.Uri.parse('copilot-cloud-agent:/325'),
			},
		});
	});
});

describe('cloud session visibility', () => {
	const now = Date.parse('2026-09-16T12:00:00Z');
	const day = 24 * 60 * 60 * 1000;
	const logService = new TestLogService();
	const session = (taskId: string, lastActivity: number): CloudSessionData => ({
		taskId,
		title: taskId,
		state: 'idle',
		createdAt: new Date(now - 120 * day).toISOString(),
		updatedAt: new Date(lastActivity).toISOString(),
	});
	const ownedTasks = (...taskIds: string[]) => (taskId: string) => !taskIds.includes(taskId);
	const visibility = (mode: ExternalSessionsMode, isExternal = ownedTasks(), recentInternalActivityCutoff?: number): ICloudSessionVisibilityOptions => ({ mode, isExternal, recentInternalActivityCutoff });

	it('reads the shared external sessions setting and defaults to recent', () => {
		expect(['none', 'recent', 'last24Hours', 'last7Days', 'last30Days', 'all', undefined, 'invalid'].map(readExternalSessionsMode))
			.toEqual(['none', 'recent', 'last24Hours', 'last7Days', 'last30Days', 'last30Days', 'recent', 'recent']);
	});

	it.each([
		['last24Hours', 1],
		['last7Days', 7],
		['last30Days', 30],
	] satisfies [ExternalSessionsMode, number][])('uses an inclusive most-recent-activity cutoff for external sessions under %s', (mode, days) => {
		const cutoff = now - days * day;
		const sessions = [session('older', cutoff - 1), session('boundary', cutoff), session('newer', cutoff + 1)];
		const result = filterCloudSessions(sessions, visibility(mode), logService, now);
		expect({
			visible: result.sessions.map(s => s.taskId),
			expiresAt: result.expiresAt,
		}).toEqual({ visible: ['boundary', 'newer'], expiresAt: now });
	});

	it('always shows sessions started or adopted from VS Code and hides external ones under none', () => {
		const sessions = [session('owned-old', now - 365 * day), session('external', now)];
		expect(filterCloudSessions(sessions, visibility('none', ownedTasks('owned-old')), logService, now))
			.toEqual({ sessions: [sessions[0]], expiresAt: Infinity });
	});

	it('shows only the two most recent external sessions of the last 7 days under recent', () => {
		const sessions = [
			session('third', now - 3 * day),
			session('first', now - day),
			session('tied-b', now - 2 * day),
			session('tied-a', now - 2 * day),
			session('stale', now - 7 * day - 1),
			session('owned', now - 30 * day),
		];
		expect(filterCloudSessions(sessions, visibility('recent', ownedTasks('owned')), logService, now).sessions.map(s => s.taskId))
			.toEqual(['first', 'tied-a', 'owned']);
	});

	it('hides external sessions superseded by the two most recent sessions started from VS Code under recent', () => {
		const sessions = [session('newest-owned', now), session('second-owned', now - 2 * day), session('superseded', now - 3 * day), session('recent', now - day)];
		const isExternal = ownedTasks('newest-owned', 'second-owned');
		const cutoff = getRecentInternalActivityCutoff(sessions, isExternal);
		expect({
			cutoff,
			cutoffWithOneOwnedSession: getRecentInternalActivityCutoff(sessions, ownedTasks('newest-owned')),
			visible: filterCloudSessions(sessions, visibility('recent', isExternal, cutoff), logService, now).sessions.map(s => s.taskId),
		}).toEqual({
			cutoff: now - 2 * day,
			cutoffWithOneOwnedSession: undefined,
			visible: ['newest-owned', 'second-owned', 'recent'],
		});
	});

	it('records tasks started or adopted from VS Code and evicts the least recently recorded ones', async () => {
		const ownership = new CloudTaskOwnership(new MockExtensionContext().globalState, 2);
		const results = [
			await ownership.record('oldest', 1),
			await ownership.record('touched', 2),
			await ownership.record('newer', 3),
			await ownership.record('touched', 4),
			await ownership.record('newest', 5),
		];
		expect({ results, owned: [...ownership.getOwnedTaskIds()] })
			.toEqual({ results: [true, true, true, false, true], owned: ['newest', 'touched'] });
	});

	it('retains an adopted task application across reload and repeated adoption', async () => {
		const state = new MockExtensionContext().globalState;
		const ownership = new CloudTaskOwnership(state);
		await ownership.record('cli', 1, 'github/cli');
		await new CloudTaskOwnership(state).record('cli', 2, 'vscode');
		expect(new CloudTaskOwnership(state).getApplication('cli')).toBe('github/cli');
	});

	describe('CopilotCloudSessionsProvider discovery', () => {
		ensureNoDisposablesAreLeakedInTestSuite();

		const now = Date.parse('2026-09-16T12:00:00Z');
		const day = 24 * 60 * 60 * 1000;
		let store: DisposableStore;
		let configurationService: InMemoryConfigurationService;
		let extensionContext: IVSCodeExtensionContext;
		let fetchSessionList: MockInstance<TaskApiBackend['fetchSessionList']>;
		let getComparisonChangedFiles: ReturnType<typeof vi.fn<IPullRequestFileChangesService['getComparisonChangedFiles']>>;
		let authenticationChanged: Emitter<void>;
		let logService: RecordingLogService;
		let gitService: TestGitService;
		let fileSystemService: MockFileSystemService;
		let telemetry: NullTelemetryService;

		const session = (taskId: string, lastActivity = now): CloudSessionData => ({
			taskId,
			title: taskId,
			state: 'idle',
			createdAt: new Date(now - 120 * day).toISOString(),
			updatedAt: new Date(lastActivity).toISOString(),
			repo: { owner: 'microsoft', name: 'vscode' },
			diffRefs: { owner: 'microsoft', repo: 'vscode', baseRef: 'main', headRef: taskId },
		});

		beforeEach(async () => {
			vi.mocked(vscode.commands.registerCommand).mockClear();
			vi.mocked(vscode.commands.executeCommand).mockReset();
			vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			vi.setSystemTime(now);
			store = new DisposableStore();
			authenticationChanged = store.add(new Emitter<void>());
			logService = new RecordingLogService();
			gitService = new TestGitService();
			fileSystemService = new MockFileSystemService();
			telemetry = new NullTelemetryService();
			configurationService = store.add(new InMemoryConfigurationService(store.add(new DefaultsOnlyConfigurationService())));
			await configurationService.setNonExtensionConfig(SHOW_EXTERNAL_SESSIONS_SETTING, 'last30Days');
			extensionContext = new class extends mock<IVSCodeExtensionContext>() {
				override readonly globalState = {
					...new MockExtensionContext().globalState,
					setKeysForSync: () => { },
				};
			}();
			fetchSessionList = vi.spyOn(TaskApiBackend.prototype, 'fetchSessionList').mockResolvedValue([]);
			getComparisonChangedFiles = vi.fn(async () => []);
		});

		afterEach(async () => {
			await new Promise<void>(resolve => setImmediate(resolve));
			store.dispose();
			vi.useRealTimers();
			vi.restoreAllMocks();
		});

		function createProvider(octoKitService: IOctoKitService = new MockOctoKitService(), context: IVSCodeExtensionContext = extensionContext): CopilotCloudSessionsProvider {
			return store.add(new CopilotCloudSessionsProvider(
				octoKitService,
				gitService,
				telemetry,
				logService,
				new class extends mock<IGitExtensionService>() { }(),
				new class extends mock<IPullRequestFileChangesService>() {
					override getComparisonChangedFiles = getComparisonChangedFiles;
				}(),
				new class extends mock<IAuthenticationService>() {
					override readonly onDidAuthenticationChange = authenticationChanged.event;
				}(),
				context,
				new class extends mock<IInstantiationService>() { }(),
				new class extends mock<IGithubRepositoryService>() { }(),
				new class extends mock<IChatDelegationSummaryService>() { }(),
				new class extends mock<IExperimentationService>() {
					override getTreatmentVariable = () => undefined;
				}(),
				new class extends mock<IDomainService>() {
					override readonly onDidChangeDomains = Event.None;
				}(),
				new NoopOTelService(resolveOTelConfig({ env: {}, extensionVersion: '0.0.0', sessionId: 'test' })),
				fileSystemService,
				new class extends mock<ICAPIClientService>() { }(),
				configurationService,
			));
		}

		describe('existing task telemetry', () => {
			const { resource } = getCloudSessionResources('task-1', undefined);
			let provider: CopilotCloudSessionsProvider;
			let sent: MockInstance<NullTelemetryService['sendMSFTTelemetryEvent']>;
			let mark: (...args: unknown[]) => unknown;
			let detail: MockInstance<TaskApiHttpClient['getTask']>;
			let events: MockInstance<TaskApiHttpClient['getTaskEvents']>;
			let steer: MockInstance<TaskApiHttpClient['steerTask']>;

			beforeEach(() => {
				sent = vi.spyOn(telemetry, 'sendMSFTTelemetryEvent');
				detail = vi.spyOn(TaskApiHttpClient.prototype, 'getTask').mockResolvedValue(makeTask());
				events = vi.spyOn(TaskApiHttpClient.prototype, 'getTaskEvents').mockResolvedValue({ events: [], total: 0 });
				steer = vi.spyOn(TaskApiHttpClient.prototype, 'steerTask').mockResolvedValue(undefined);
				provider = createProvider();
				mark = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.markTaskOpen')![1];
			});

			const operationEvents = () => sent.mock.calls.filter(([name]) => name === 'copilotcloud.chat.taskOperation').map(([, properties]) => properties);
			const expected = (operation: string, outcome: string, entryPoint: string, taskOrigin: string) => ({ handler: 'extension', operation, outcome, entryPoint, taskOrigin });
			const invokeOrigins = () => sent.mock.calls.filter(([name]) => name === 'copilotcloud.chat.invoke').map(([, properties]) => properties?.taskOrigin);
			const open = (token = CancellationToken.None) => provider.provideChatSessionContent(resource, token);
			function reply(prompt: string, token = CancellationToken.None) {
				const handler = vi.mocked(vscode.chat.createChatParticipant).mock.calls.at(-1)![1];
				return handler(new class extends mock<vscode.ChatRequest>() {
					override readonly sessionResource = resource;
					override readonly prompt = prompt;
				}(), new class extends mock<vscode.ChatContext>() {
					override readonly chatSessionContext = {
						chatSessionItem: { resource, label: 'Task' }, isUntitled: false,
						inputState: new class extends mock<vscode.ChatSessionInputState>() { }(),
					};
				}(), new MockChatResponseStream(), token);
			}

			it.each([
				{ fields: { automation_id: 'private/id' }, origin: 'automation' },
				{ fields: { custom_agent: { is_automation: true } }, origin: 'automation' },
				{ fields: { custom_agent: { is_automation: false }, automation_revision_id: 'revision' }, origin: 'regular' },
			])('classifies existing invokes from $fields without inferring their opening surface', async ({ fields, origin }) => {
				const task = { ...makeTask(), ...fields };
				detail.mockResolvedValue(task);
				await open();
				await reply(' ');
				expect({ operations: operationEvents(), invokes: invokeOrigins(), reads: detail.mock.calls, writes: steer.mock.calls }).toEqual({
					operations: [
						expected('open', 'attempted', 'other', 'unknown'), expected('open', 'loaded', 'other', origin),
						expected('reply', 'attempted', 'other', origin), expected('reply', 'failed', 'other', origin),
					],
					invokes: [origin], reads: [['task-1']], writes: [],
				});
			});

			it('only records valid markers in memory; snapshots the source per attempt and accepts explicit other', async () => {
				const changed = vi.fn();
				store.add(provider.onDidChangeChatSessionItems(changed));
				const update = vi.spyOn(extensionContext.globalState, 'update');
				const create = vi.spyOn(TaskApiHttpClient.prototype, 'createTask');
				await mark(resource, 'automationHistory');
				await mark(resource, 'not-an-entry-point');
				for (const uri of [resource.with({ query: 'x' }), resource.with({ fragment: 'x' }), resource.with({ authority: 'host' }), resource.with({ scheme: 'file' }), resource.with({ path: '/task/task-1/extra' })]) {
					await mark(uri, 'other');
				}
				expect([detail, events, fetchSessionList, create, steer, update, changed].map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0]);
				expect(operationEvents()).toEqual([]);
				const pending = new DeferredPromise<AgentTaskGetResponse>();
				detail.mockReturnValueOnce(pending.p);
				const opening = open();
				await mark(resource, 'sessionsList');
				await pending.complete(makeTask());
				await opening;
				await reply(' ');
				await mark(resource, 'other');
				await reply(' ');
				expect(operationEvents()).toEqual([
					expected('open', 'attempted', 'automationHistory', 'unknown'), expected('open', 'loaded', 'automationHistory', 'regular'),
					expected('reply', 'attempted', 'sessionsList', 'regular'), expected('reply', 'failed', 'sessionsList', 'regular'),
					expected('reply', 'attempted', 'other', 'regular'), expected('reply', 'failed', 'other', 'regular'),
				]);
			});

			it('uses exact-resolution detail, not discovery or a stale read, to classify an invoke', async () => {
				fetchSessionList.mockResolvedValue([{ ...session('task-1'), automationId: 'private/id' }]);
				await provider.provideChatSessionItems(CancellationToken.None);
				await reply(' ');
				const pending = new DeferredPromise<AgentTaskGetResponse>();
				detail.mockReturnValueOnce(pending.p);
				const opening = open();
				const task = { ...makeTask(), custom_agent: { is_automation: true }, agent_collaborators: [{ slug: 'copilot-developer' }] };
				detail.mockResolvedValueOnce(task);
				const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
				await resolve(resource);
				await pending.complete(makeTask());
				await opening;
				await reply(' ');
				expect({ origins: invokeOrigins(), reads: detail.mock.calls, writes: steer.mock.calls, operations: operationEvents() }).toEqual({
					origins: ['unknown', 'automation'], reads: [['task-1'], ['task-1']], writes: [],
					operations: [
						expected('reply', 'attempted', 'other', 'unknown'), expected('reply', 'failed', 'other', 'unknown'),
						expected('open', 'attempted', 'other', 'unknown'), expected('open', 'loaded', 'other', 'automation'),
						expected('reply', 'attempted', 'other', 'automation'), expected('reply', 'failed', 'other', 'automation'),
					],
				});
			});

			it.each(['account change', 'LRU eviction'])('does not reinsert the source or origin of an in-flight read after %s', async reason => {
				const pending = new DeferredPromise<AgentTaskGetResponse>();
				detail.mockReturnValueOnce(pending.p);
				await mark(resource, 'automationHistory');
				const opening = open();
				if (reason === 'account change') {
					authenticationChanged.fire();
				} else {
					for (let i = 0; i < 50; i++) {
						await mark(getCloudSessionResources(`other-${i}`, undefined).resource, 'sessionsList');
					}
				}
				const task = { ...makeTask(), custom_agent: { is_automation: true } };
				await pending.complete(task);
				await opening;
				await reply(' ');
				expect({ operations: operationEvents().slice(2), invokes: invokeOrigins() }).toEqual({
					operations: [expected('reply', 'attempted', 'other', 'unknown'), expected('reply', 'failed', 'other', 'unknown')], invokes: ['unknown'],
				});
			});

			it('renders the available history but reports a single partial outcome after a page failure', async () => {
				const firstPage = Array.from({ length: 100 }, (_, i) => userMessage(`Prompt ${i}`));
				events.mockResolvedValueOnce({ events: firstPage, total: 101 }).mockRejectedValueOnce(new Error('private read error'));
				const history = (await open()).history;
				expect({ first: history[0], requests: events.mock.calls, operations: operationEvents() }).toEqual({
					first: expect.objectContaining({ prompt: 'Prompt 0' }),
					requests: [['task-1', { page: 1, per_page: 100 }], ['task-1', { page: 2, per_page: 100 }]],
					operations: [expected('open', 'attempted', 'other', 'unknown'), expected('open', 'partial', 'other', 'regular')],
				});
			});

			it('counts empty-session fallback and pre-send failures without assuming a regular task or posting a steer', async () => {
				detail.mockRejectedValue(new Error('private detail error'));
				await mark(resource, 'automationHistory');
				expect((await open()).history).toEqual([]);
				await open(CancellationToken.Cancelled);
				await reply('Continue');
				await reply('Continue', CancellationToken.Cancelled);
				expect({ operations: operationEvents(), invokes: invokeOrigins(), reads: detail.mock.calls.length, writes: steer.mock.calls }).toEqual({
					operations: [
						expected('open', 'attempted', 'automationHistory', 'unknown'), expected('open', 'failed', 'automationHistory', 'unknown'),
						expected('open', 'attempted', 'automationHistory', 'unknown'), expected('open', 'cancelled', 'automationHistory', 'unknown'),
						expected('reply', 'attempted', 'automationHistory', 'unknown'), expected('reply', 'failed', 'automationHistory', 'unknown'),
						expected('reply', 'attempted', 'automationHistory', 'unknown'), expected('reply', 'cancelled', 'automationHistory', 'unknown'),
					],
					invokes: ['unknown'], reads: 3, writes: [],
				});
			});

			it('reports both steer acknowledgements exactly once even if subsequent progress fails', async () => {
				const started = new DeferredPromise<void>();
				const poll = new DeferredPromise<void>();
				vi.spyOn(TaskTurnStreamer.prototype, 'stream').mockImplementation(async () => {
					started.complete();
					await poll.p;
					throw new Error('private progress error');
				});
				await mark(resource, 'sessionsList');
				const first = reply('First');
				await started.p;
				expect(operationEvents().at(-1)).toEqual(expected('reply', 'accepted', 'sessionsList', 'regular'));
				await reply('Second');
				await poll.complete();
				await expect(first).rejects.toThrow('private progress error');
				expect({ operations: operationEvents(), writes: steer.mock.calls, invokes: invokeOrigins() }).toEqual({
					operations: [
						expected('reply', 'attempted', 'sessionsList', 'unknown'), expected('reply', 'accepted', 'sessionsList', 'regular'),
						expected('reply', 'attempted', 'sessionsList', 'regular'), expected('reply', 'accepted', 'sessionsList', 'regular'),
					],
					writes: ['First', 'Second'].map(content => ['task-1', { type: 'user_message', content }]), invokes: ['unknown', 'regular'],
				});
			});
		});

		describe('automation task history', () => {
			const raw = 'Execution context for the agent';
			const initialSession = { id: 'first', state: 'completed' as const, created_at: '2026-03-27T00:00:00Z', prompt: raw };
			const task = {
				...makeTask(), automation_id: 'example/id', name: 'Internal task title',
				repository: { id: 42, full_name: 'example/repo' }, sessions: [initialSession],
			};

			async function open(detail: Parameters<TaskApiBackend['getInitialAutomationPrompt']>[0], events: AgentTaskSessionEvent[], body: object = {}, status = 200) {
				const auth = new class extends mock<IAuthenticationService>() {
					override getGitHubSession = vi.fn(async () => ({ id: 'test', scopes: [], account: { id: 'test', label: 'Test' }, accessToken: 'test-token' }));
				}();
				const capi = new class extends mock<ICAPIClientService>() {
					override get dotcomAPIURL() { return 'https://api.example.test'; }
				}();
				const fetcher = new class extends mock<IFetcherService>() {
					override fetch = vi.fn(async (_url: string, _options: FetchOptions) => Response.fromText(status, '', new HeadersImpl({}), JSON.stringify(body), 'test-stub'));
				}();
				const provider = createProvider(new OctoKitService(auth, capi, fetcher, logService, new NullTelemetryService()));
				vi.spyOn(TaskApiBackend.prototype, 'fetchTaskContent').mockResolvedValue({ task: detail, turns: [] });
				vi.spyOn(TaskApiBackend.prototype, 'fetchTaskEvents').mockResolvedValue({ events, complete: true });
				const { history } = await provider.provideChatSessionContent(vscode.Uri.parse(`copilot-cloud-agent:/task/${detail.id}`), CancellationToken.None);
				return { history, fetch: fetcher.fetch, auth: auth.getGitHubSession };
			}

			it.each([
				{ revision: 'r#1', suffix: '/revisions/r%231', expected: 'Recorded prompt' },
				{ revision: 'unknown', suffix: '', expected: 'Current prompt' },
				{ revision: undefined, suffix: '', expected: 'Current prompt' },
			])('loads the correct authored prompt for revision $revision', async ({ revision, suffix, expected }) => {
				const { history, fetch, auth } = await open({ ...task, automation_revision_id: revision }, [], {
					prompt: 'Current prompt', snapshot: { prompt: 'Recorded prompt' },
				});
				expect(history[0]).toMatchObject({ prompt: expected });
				expect(auth.mock.calls).toEqual([['permissive', { silent: true }]]);
				expect(fetch.mock.calls).toEqual([[`https://api.example.test/agents/repos/example/repo/automations/example%2Fid${suffix}`, expect.objectContaining({
					method: 'GET', headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
				})]]);
			});

			it.each([true, false])('uses event content only for confirmed automation tasks (is_automation=%s) without a lookup', async isAutomation => {
				const { history, fetch } = await open({
					...task, automation_id: undefined, automation_revision_id: 'r1', custom_agent: { is_automation: isAutomation },
					sessions: [{ ...initialSession, event_content: '  Display prompt\n' }],
				}, [evt('session.start', { sessionId: initialSession.id }), userMessage(raw), userMessage('Follow-up')]);
				expect(history.filter(t => t instanceof ChatRequestTurn2).map(t => [t.prompt, t.isRequestHidden])).toEqual([
					[isAutomation ? '  Display prompt\n' : raw, undefined], ['Follow-up', undefined],
				]);
				expect(fetch).not.toHaveBeenCalled();
			});

			it.each([404, 200])('hides only the initial request when the revision is missing or has no display prompt (HTTP %s)', async status => {
				const { history, fetch } = await open({ ...task, automation_revision_id: 'r1' }, [
					evt('session.start', { sessionId: initialSession.id }),
					evt('user.message', { content: raw, transformedContent: raw }),
					evt('assistant.message', { messageId: 'first', content: 'Initial reply' }),
					userMessage('Follow-up'),
					evt('assistant.message', { messageId: 'second', content: 'Follow-up reply' }),
				], { prompt: 'Not the revision prompt', snapshot: { prompt: ' ' } }, status);
				expect(history).toMatchObject([
					{ prompt: '', isRequestHidden: true }, { response: [{ value: { value: 'Initial reply' } }] },
					{ prompt: 'Follow-up' }, { response: [{ value: { value: 'Follow-up reply' } }] },
				]);
				expect(fetch).toHaveBeenCalledTimes(1);
			});

			it('does not substitute the title or a later session prompt when the initial event is absent', async () => {
				const { history, fetch } = await open({
					...task, automation_id: undefined, custom_agent: { is_automation: true },
					sessions: [initialSession, { ...initialSession, id: 'second', prompt: 'Follow-up', event_content: 'Later event content' }],
				}, [evt('assistant.message', { messageId: 'first', content: 'Initial reply' }), userMessage('Follow-up')]);
				expect(history).toMatchObject([
					{ prompt: '', isRequestHidden: true }, { response: [{ value: { value: 'Initial reply' } }] }, { prompt: 'Follow-up' }, { response: [] },
				]);
				expect(fetch).not.toHaveBeenCalled();
			});

			it.each([true, false])('preserves a repeated follow-up in a partial log (has session.start: %s)', async hasStart => {
				const { history } = await open({
					...task, sessions: [{ ...initialSession, event_content: 'Scheduled instructions' }, { ...initialSession, id: 'second' }],
				}, [
					...(hasStart ? [evt('session.start', { sessionId: 'second' })] : []),
					userMessage(raw),
					evt('assistant.message', { messageId: 'answer', content: 'Follow-up answer' }),
				]);
				expect(summarise(history)).toEqual([
					{ kind: 'request', prompt: 'Scheduled instructions' }, { kind: 'response', parts: [] },
					{ kind: 'request', prompt: raw }, { kind: 'response', parts: [{ type: 'markdown', value: 'Follow-up answer' }] },
				]);
			});

			it('recognizes an explicitly automation-sourced input without a session start', async () => {
				const { history } = await open({ ...task, sessions: [{ ...initialSession, event_content: 'Scheduled instructions' }] }, [
					evt('user.message', { source: 'automation', content: raw }),
					evt('assistant.message', { messageId: 'first-answer', content: 'Opening answer' }),
					userMessage(raw),
					evt('assistant.message', { messageId: 'next-answer', content: 'Next answer' }),
				]);
				expect(summarise(history)).toEqual([
					{ kind: 'request', prompt: 'Scheduled instructions' }, { kind: 'response', parts: [{ type: 'markdown', value: 'Opening answer' }] },
					{ kind: 'request', prompt: raw }, { kind: 'response', parts: [{ type: 'markdown', value: 'Next answer' }] },
				]);
			});

			it.each([true, false])('keeps an unrecorded follow-up separate from the opening response (has opening session.start: %s)', async hasStart => {
				const { history } = await open({ ...task, sessions: [{ ...initialSession, event_content: 'Scheduled instructions' }] }, [
					...(hasStart ? [evt('session.start', { sessionId: initialSession.id })] : []),
					evt('assistant.message', { messageId: 'first-answer', content: 'Opening answer' }),
					...(hasStart ? [evt('assistant.turn_end', { turnId: 'first' })] : []),
					userMessage('Continue from here'),
					evt('assistant.message', { messageId: 'next-answer', content: 'Next answer' }),
				]);
				expect(summarise(history)).toEqual([
					{ kind: 'request', prompt: 'Scheduled instructions' }, { kind: 'response', parts: [{ type: 'markdown', value: 'Opening answer' }] },
					{ kind: 'request', prompt: 'Continue from here' }, { kind: 'response', parts: [{ type: 'markdown', value: 'Next answer' }] },
				]);
			});

			it.each([raw, `Expanded: ${raw}`])('ignores plain-text bootstrap before the opening input (%s)', async transformedContent => {
				const { history } = await open({ ...task, sessions: [{ ...initialSession, event_content: 'Scheduled instructions' }] }, [
					evt('session.start', { sessionId: initialSession.id }),
					evt('assistant.message', { messageId: 'setup', content: 'Cloning repo…' }),
					evt('user.message', { content: raw, transformedContent }),
					evt('assistant.message', { messageId: 'answer', content: 'Done' }),
				]);
				expect(summarise(history)).toEqual([
					{ kind: 'request', prompt: 'Scheduled instructions' }, { kind: 'response', parts: [{ type: 'markdown', value: 'Done' }] },
				]);
			});
		});

		describe('session provider options', () => {
			const workspaceUri = vscode.Uri.file('/workspace');
			const agentsDir = vscode.Uri.joinPath(workspaceUri, '.github/agents');
			const defaultAgent = {
				id: '___vscode_default___',
				default: true,
				name: 'Agent',
				icon: new vscode.ThemeIcon('agent'),
			};
			let octoKitService: MockOctoKitService;

			beforeEach(() => {
				vi.spyOn(vscode.workspace, 'workspaceFolders', 'get').mockReturnValue([{ uri: workspaceUri, name: 'workspace', index: 0 }]);
				gitService.activeRepository.set(new class extends mock<RepoContext>() {
					override readonly rootUri = workspaceUri;
					override readonly remoteFetchUrls = ['https://github.com/microsoft/vscode.git'];
				}(), undefined);
				octoKitService = new MockOctoKitService();
			});

			function remoteAgent(name: string, overrides: Partial<CustomAgentListItem> = {}): CustomAgentListItem {
				return {
					name,
					display_name: name,
					description: '',
					repo_owner_id: 1,
					repo_owner: 'microsoft',
					repo_id: 2,
					repo_name: '.github-private',
					tools: [],
					version: '1',
					...overrides,
				};
			}

			function mockLocalAgents(files: Record<string, string>): void {
				fileSystemService.mockDirectory(agentsDir, Object.keys(files).map(name => [name, FileType.File]));
				for (const [name, content] of Object.entries(files)) {
					fileSystemService.mockFile(vscode.Uri.joinPath(agentsDir, name), content);
				}
			}

			it('updates Cloud model options after sign-in while initial session discovery is pending', async () => {
				const discovery = new DeferredPromise<CloudSessionData[]>();
				fetchSessionList.mockReturnValueOnce(discovery.p);
				const github: IOctoKitService = octoKitService;
				const getModels = vi.spyOn(github, 'getCopilotAgentModels').mockResolvedValue([]);
				const provider = createProvider(github);
				const readModels = async () => {
					const options = await provider.provideChatSessionProviderOptions(CancellationToken.None);
					return options.optionGroups?.find(group => group.id === 'models')?.items.map(item => item.id) ?? [];
				};
				let models = readModels();
				expect(await models).toEqual([]);
				store.add(provider.onDidChangeChatSessionProviderOptions(() => { models = readModels(); }));

				getModels.mockResolvedValue([new class extends mock<CCAModel>() {
					override readonly id = 'test-model';
					override readonly name = 'Test Model';
				}()]);
				authenticationChanged.fire();
				await discovery.complete([]);
				await vi.advanceTimersByTimeAsync(500);

				expect(await models).toEqual(['auto', 'test-model']);
			});

			it('hides non-user-invocable remote agents without hiding manual-only or default-visible agents', async () => {
				octoKitService.setCustomAgents([
					remoteAgent('hidden', { user_invocable: false }),
					remoteAgent('visible', { user_invocable: true, display_name: 'Visible Agent' }),
					remoteAgent('default-visible', { display_name: '' }),
					remoteAgent('manual-only', { disable_model_invocation: true }),
				]);

				const options = await createProvider(octoKitService).provideChatSessionProviderOptions(CancellationToken.None);

				expect(options.optionGroups?.find(group => group.id === 'customAgents')?.items).toEqual([
					defaultAgent,
					{ id: 'visible', name: 'Visible Agent' },
					{ id: 'default-visible', name: 'default-visible' },
					{ id: 'manual-only', name: 'manual-only' },
				]);
			});

			it('omits the custom agent group when every remote agent is hidden', async () => {
				octoKitService.setCustomAgents([remoteAgent('hidden', { user_invocable: false })]);
				mockLocalAgents({ 'hidden.agent.md': '---\nuser-invocable: true\n---\nLocal copy' });

				const options = await createProvider(octoKitService).provideChatSessionProviderOptions(CancellationToken.None);

				expect(options.optionGroups).toEqual([]);
			});

			it('keeps remote visibility authoritative when matching local files', async () => {
				octoKitService.setCustomAgents([
					remoteAgent('hidden', { user_invocable: false }),
					remoteAgent('visible'),
				]);
				mockLocalAgents({
					'HiDdEn.AGENT.MD': '---\nuser-invocable: true\n---\nLocal copy',
					'visible.agent.md': '---\nuser-invocable: false\n---\nLocal changes',
				});

				const options = await createProvider(octoKitService).provideChatSessionProviderOptions(CancellationToken.None);

				expect(options.optionGroups?.find(group => group.id === 'customAgents')?.items).toEqual([
					defaultAgent,
					{ id: 'visible', name: 'visible', description: 'visible.md' },
				]);
			});

			it.each([false, true])('honors local frontmatter for warning entries (remote fetch fails: %s)', async remoteFetchFails => {
				if (remoteFetchFails) {
					vi.spyOn(octoKitService, 'getCustomAgents').mockRejectedValue(new Error('Remote unavailable'));
				}
				mockLocalAgents({
					'hidden.agent.md': '---\nuser-invocable: false\n---\nHidden agent',
					'hidden-plain.md': '---\r\nuser-invocable: false # subagent only\r\n---\r\nHidden agent',
					'visible.agent.md': '---\nuser-invocable: true\n---\nVisible agent',
					'default.md': '---\ndescription: Visible by default\n---\nAgent',
					'body-only.md': 'The body mentions user-invocable: false, not frontmatter.',
					'nested.md': '---\nmetadata:\n  user-invocable: false\n---\nAgent',
				});

				const options = await createProvider(octoKitService).provideChatSessionProviderOptions(CancellationToken.None);

				expect(options.optionGroups?.find(group => group.id === 'customAgents')?.items).toEqual([
					defaultAgent,
					...['visible', 'default', 'body-only', 'nested'].map(name => ({
						id: name,
						name,
						description: 'Missing from microsoft/vscode',
						locked: true,
						icon: new vscode.ThemeIcon('warning'),
					})),
				]);
			});

			it.each([
				{ reason: 'deleted', error: new vscode.FileSystemError('File not found') },
				{ reason: 'unreadable', error: new Error('Read denied') },
			])('logs a $reason local file and continues discovering other agents', async ({ error }) => {
				mockLocalAgents({
					'unreadable.agent.md': 'Agent',
					'visible.md': 'Agent',
				});
				fileSystemService.mockError(vscode.Uri.joinPath(agentsDir, 'unreadable.agent.md'), error);

				const options = await createProvider(octoKitService).provideChatSessionProviderOptions(CancellationToken.None);

				expect({
					items: options.optionGroups?.find(group => group.id === 'customAgents')?.items,
					warnings: logService.warn.mock.calls,
				}).toEqual({
					items: [
						defaultAgent,
						{ id: 'visible', name: 'visible', description: 'Missing from microsoft/vscode', locked: true, icon: new vscode.ThemeIcon('warning') },
					],
					warnings: [[expect.stringContaining('unreadable.agent.md')]],
				});
			});
		});

		it('uses the shared workbench repository picker and preserves repository, clone, and cancellation results', async () => {
			createProvider();
			const registration = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.openRepository');
			expect(registration).toBeDefined();
			const openRepository = registration![1];
			vi.mocked(vscode.commands.executeCommand)
				.mockResolvedValueOnce({ repository: 'microsoft/vscode' })
				.mockResolvedValueOnce({ cloneUrl: 'https://gitlab.com/example/project.git' })
				.mockResolvedValueOnce(undefined);

			const results = [
				await openRepository(undefined, { allowRepositoryUrl: false }),
				await openRepository(undefined, { allowRepositoryUrl: true }),
				await openRepository(),
			];

			expect({
				results,
				commands: vi.mocked(vscode.commands.executeCommand).mock.calls,
			}).toEqual({
				results: ['microsoft/vscode', 'https://gitlab.com/example/project.git', undefined],
				commands: [
					['_chat.pickRepository', '_github.copilot.chat.cloudSessions.searchRepositories', { allowRepositoryUrl: false }],
					['_chat.pickRepository', '_github.copilot.chat.cloudSessions.searchRepositories', { allowRepositoryUrl: true }],
					['_chat.pickRepository', '_github.copilot.chat.cloudSessions.searchRepositories', undefined],
				],
			});
		});

		it('preserves automation provenance and hydrates an exact unlisted task without replacing discovery', async () => {
			fetchSessionList.mockResolvedValue([{ ...session('listed'), automationId: 'automation' }]);
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue({ ...session('unlisted', now - 120 * day), automationId: 'automation' });
			const provider = createProvider();
			await provider.provideChatSessionItems(CancellationToken.None);
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/unlisted'));
			provider.refresh();
			const items = await provider.provideChatSessionItems(CancellationToken.None);
			expect({
				fetched: fetchSession.mock.calls,
				items: items.map(item => ({ path: item.resource.path, automation: item.metadata?.isAutomation })),
			}).toEqual({
				fetched: [['unlisted'], ['unlisted']],
				items: [{ path: '/task/listed', automation: true }, { path: '/task/unlisted', automation: true }],
			});
		});

		it('bounds published exact tasks to the LRU while preserving ordinary discovery', async () => {
			fetchSessionList.mockResolvedValue([session('ordinary')]);
			vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			const provider = createProvider();
			await provider.provideChatSessionItems(CancellationToken.None);
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			const sizes: number[] = [];
			for (let i = 0; i < 52; i++) {
				await resolve(vscode.Uri.parse(`copilot-cloud-agent:/task/exact-${i}`));
				sizes.push((await provider.provideChatSessionItems(CancellationToken.None)).length);
			}
			const items = await provider.provideChatSessionItems(CancellationToken.None);
			expect({
				sizes,
				labels: items.map(item => item.label),
			}).toEqual({
				sizes: Array.from({ length: 52 }, (_, i) => 1 + Math.min(i + 1, 50)),
				labels: ['ordinary', ...Array.from({ length: 50 }, (_, i) => `exact-${i + 2}`)],
			});
		});

		it('publishes exact resolutions without refetching them or older retained tasks', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			fetchSessionList.mockResolvedValue([session('ordinary')]);
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/older'));
			await provider.provideChatSessionItems(CancellationToken.None);
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/current'));
			const items = await provider.provideChatSessionItems(CancellationToken.None);
			expect({
				exactFetches: fetchSession.mock.calls,
				discoveries: fetchSessionList.mock.calls.length,
				items: items.map(item => item.label),
			}).toEqual({ exactFetches: [['older'], ['current']], discoveries: 1, items: ['ordinary', 'older', 'current'] });
		});

		it('keeps an evicted exact task published when ordinary discovery also returned it', async () => {
			fetchSessionList.mockResolvedValue([session('exact-0'), session('ordinary')]);
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			const provider = createProvider();
			await provider.provideChatSessionItems(CancellationToken.None);
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			for (let i = 0; i < 52; i++) {
				await resolve(vscode.Uri.parse(`copilot-cloud-agent:/task/exact-${i}`));
			}
			expect({
				labels: (await provider.provideChatSessionItems(CancellationToken.None)).map(item => item.label),
				fetches: fetchSession.mock.calls.length,
			}).toEqual({ labels: ['ordinary', 'exact-0', ...Array.from({ length: 50 }, (_, i) => `exact-${i + 2}`)], fetches: 52 });

			fetchSessionList.mockResolvedValue([session('ordinary')]);
			provider.refresh();
			expect((await provider.provideChatSessionItems(CancellationToken.None)).some(item => item.label === 'exact-0')).toBe(false);
		});

		it.each([false, true])('publishes and refreshes exact tasks in a non-GitHub workspace without ordinary discovery (warm: %s)', async warm => {
			vi.spyOn(vscode.workspace, 'workspaceFolders', 'get').mockReturnValue([{ uri: vscode.Uri.file('/local-folder'), name: 'local-folder', index: 0 }]);
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			const provider = createProvider();
			if (warm) {
				expect(await provider.provideChatSessionItems(CancellationToken.None)).toEqual([]);
			}
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			const initial = await provider.provideChatSessionItems(CancellationToken.None);
			const afterOpenFetches = fetchSession.mock.calls.length;
			provider.refresh();
			const refreshed = await provider.provideChatSessionItems(CancellationToken.None);
			authenticationChanged.fire();
			expect({
				initial: initial.map(item => item.label), refreshed: refreshed.map(item => item.label),
				afterOpenFetches, fetches: fetchSession.mock.calls.length, discoveryCalls: fetchSessionList.mock.calls.length,
				afterAccountChange: await provider.provideChatSessionItems(CancellationToken.None),
			}).toEqual({ initial: ['exact'], refreshed: ['exact'], afterOpenFetches: 1, fetches: 2, discoveryCalls: 0, afterAccountChange: [] });
		});

		it('updates the empty-catalogue context when exact resolution populates a warm cache', async () => {
			const provider = createProvider();
			await provider.provideChatSessionItems(CancellationToken.None);
			vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue(session('exact'));
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			expect(vi.mocked(vscode.commands.executeCommand).mock.calls.filter(args => args[1] === 'github.copilot.chat.cloudSessionsEmpty')).toEqual([
				['setContext', 'github.copilot.chat.cloudSessionsEmpty', true],
				['setContext', 'github.copilot.chat.cloudSessionsEmpty', false],
			]);
		});

		it('rejects malformed task resources and discards hydration after an account change', async () => {
			const pending = new DeferredPromise<CloudSessionData>();
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockReturnValue(pending.p);
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await expect(resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact/other'))).rejects.toThrow('Invalid Copilot cloud task resource');
			const resolving = resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			authenticationChanged.fire();
			await pending.complete(session('exact'));
			await expect(resolving).rejects.toThrow();
			expect({ fetched: fetchSession.mock.calls, items: await provider.provideChatSessionItems(CancellationToken.None) }).toEqual({ fetched: [['exact']], items: [] });
		});

		it('merges exact resolution racing initial discovery without losing ordinary sessions', async () => {
			const discovery = new DeferredPromise<CloudSessionData[]>();
			fetchSessionList.mockReturnValueOnce(discovery.p).mockResolvedValue([session('ordinary')]);
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue(session('exact'));
			const provider = createProvider();
			const listing = provider.provideChatSessionItems(CancellationToken.None);
			await vi.waitFor(() => expect(fetchSessionList).toHaveBeenCalled());
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			await discovery.complete([session('ordinary')]);
			const items = await listing;
			expect(items.map(item => ({ path: item.resource.path, external: item.metadata?.external }))).toEqual([
				{ path: '/task/ordinary', external: true }, { path: '/task/exact', external: true },
			]);
			expect(fetchSession.mock.calls).toEqual([['exact']]);
		});

		it('keeps a fresh exact result when an older in-flight discovery contains the same task', async () => {
			const discovery = new DeferredPromise<CloudSessionData[]>();
			fetchSessionList.mockReturnValueOnce(discovery.p);
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue({ ...session('exact'), title: 'Fresh title' });
			const provider = createProvider();
			const listing = provider.provideChatSessionItems(CancellationToken.None);
			await vi.waitFor(() => expect(fetchSessionList).toHaveBeenCalled());
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			await discovery.complete([session('ordinary'), { ...session('exact'), title: 'Old title' }]);
			expect({ labels: (await listing).map(item => item.label), requests: fetchSession.mock.calls }).toEqual({
				labels: ['ordinary', 'Fresh title'], requests: [['exact']],
			});
		});

		it('preserves a fresh discovered task resolved while another exact task refresh is pending', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/slow'));
			await provider.provideChatSessionItems(CancellationToken.None);
			const pending = new DeferredPromise<CloudSessionData>();
			fetchSession.mockImplementation(async taskId => taskId === 'slow' ? pending.p : { ...session(taskId), title: 'Fresh title' });
			fetchSessionList.mockResolvedValue([{ ...session('exact'), title: 'Old title' }]);
			provider.refresh();
			const listing = provider.provideChatSessionItems(CancellationToken.None);
			await vi.waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			await pending.complete(session('slow'));
			expect({ labels: (await listing).map(item => item.label), calls: fetchSession.mock.calls }).toEqual({
				labels: ['Fresh title', 'slow'], calls: [['slow'], ['slow'], ['exact']],
			});
		});

		it('refreshes unlisted exact tasks and removes deleted tasks rather than replaying stale snapshots', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue({ ...session('exact'), state: 'in_progress' });
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			const running = await provider.provideChatSessionItems(CancellationToken.None);
			fetchSession.mockResolvedValue({ ...session('exact'), state: 'idle', completedAt: new Date(now).toISOString() });
			provider.refresh();
			const completed = await provider.provideChatSessionItems(CancellationToken.None);
			fetchSession.mockRejectedValue(new TaskApiError('Gone', 404, 'getTask'));
			provider.refresh();
			const removed = await provider.provideChatSessionItems(CancellationToken.None);
			expect({ running: running[0].status, completed: completed[0].status, end: completed[0].timing?.endTime, removed }).toEqual({
				running: vscode.ChatSessionStatus.InProgress, completed: vscode.ChatSessionStatus.Completed, end: now, removed: [],
			});
		});

		it('isolates exact-task failures while retaining its latest item and publishing ordinary updates', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue(session('exact'));
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			fetchSessionList.mockResolvedValue([{ ...session('exact'), title: 'Latest known exact task' }, session('ordinary')]);
			provider.refresh();
			await provider.provideChatSessionItems(CancellationToken.None);

			const failure = new TaskApiError('Unavailable', 503, 'getTask');
			fetchSession.mockRejectedValue(failure);
			fetchSessionList.mockResolvedValue([{ ...session('ordinary'), title: 'Ordinary update' }, session('new')]);
			provider.refresh();
			const first = await provider.provideChatSessionItems(CancellationToken.None);
			provider.refresh();
			const second = await provider.provideChatSessionItems(CancellationToken.None);
			expect({
				first: first.map(item => item.label),
				second: second.map(item => item.label),
				warnings: logService.warn.mock.calls.filter(([message]) => String(message).includes('explicitly resolved cloud task')).length,
			}).toEqual({
				first: ['Ordinary update', 'new', 'Latest known exact task'],
				second: ['Ordinary update', 'new', 'Latest known exact task'],
				warnings: 2,
			});
			fetchSession.mockRejectedValue(new TaskApiError('Gone', 404, 'getTask'));
			provider.refresh();
			expect((await provider.provideChatSessionItems(CancellationToken.None)).map(item => item.label)).toEqual(['Ordinary update', 'new']);
		});

		it('refreshes exact tasks with four concurrent slots including metadata and publishes in stable order', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			const ids = Array.from({ length: 6 }, (_, i) => `exact-${i}`);
			for (const id of ids) {
				await resolve(vscode.Uri.parse(`copilot-cloud-agent:/task/${id}`));
			}
			await provider.provideChatSessionItems(CancellationToken.None);
			const pending = ids.map(() => new DeferredPromise<CloudSessionData>());
			const metadata = new DeferredPromise<vscode.ChatSessionChangedFile[]>();
			const started: string[] = [];
			let active = 0;
			let maximum = 0;
			fetchSession.mockImplementation(taskId => {
				started.push(taskId);
				maximum = Math.max(maximum, ++active);
				return pending[ids.indexOf(taskId)].p;
			});
			getComparisonChangedFiles.mockImplementation(async refs => {
				const changes = refs.headRef === ids[3] ? await metadata.p : [];
				active--;
				return changes;
			});
			provider.refresh();
			const refreshing = provider.provideChatSessionItems(CancellationToken.None);
			await vi.waitFor(() => expect(started).toHaveLength(4));
			await pending[3].complete({ ...session(ids[3]), title: 'Updated 3' });
			await vi.waitFor(() => expect(getComparisonChangedFiles).toHaveBeenLastCalledWith(expect.objectContaining({ headRef: ids[3] })));
			expect(started).toEqual(ids.slice(0, 4));
			await metadata.complete([]);
			await vi.waitFor(() => expect(started).toHaveLength(5));
			await pending[4].complete({ ...session(ids[4]), title: 'Updated 4' });
			await vi.waitFor(() => expect(started).toHaveLength(6));
			for (const i of [5, 2, 1, 0]) {
				await pending[i].complete({ ...session(ids[i]), title: `Updated ${i}` });
			}
			expect({
				labels: (await refreshing).map(item => item.label),
				maximum, active, started,
			}).toEqual({ labels: ids.map((_, i) => `Updated ${i}`), maximum: 4, active: 0, started: ids });
		});

		it('account invalidation prevents queued exact-task reads and discards in-flight results', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockImplementation(async taskId => session(taskId));
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			const ids = Array.from({ length: 6 }, (_, i) => `exact-${i}`);
			for (const id of ids) {
				await resolve(vscode.Uri.parse(`copilot-cloud-agent:/task/${id}`));
			}
			await provider.provideChatSessionItems(CancellationToken.None);
			const pending = new DeferredPromise<CloudSessionData>();
			fetchSession.mockClear().mockReturnValue(pending.p);
			provider.refresh();
			const refreshing = provider.provideChatSessionItems(CancellationToken.None);
			await vi.waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(4));
			authenticationChanged.fire();
			await pending.complete(session('old-account'));
			expect({ items: await refreshing, requests: fetchSession.mock.calls }).toEqual({
				items: [], requests: ids.slice(0, 4).map(id => [id]),
			});
		});

		it('does not retain an exact item from a refresh invalidated by an account change', async () => {
			const fetchSession = vi.spyOn(TaskApiBackend.prototype, 'fetchSession').mockResolvedValue(session('exact'));
			const provider = createProvider();
			const resolve = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.resolveTask')![1];
			await resolve(vscode.Uri.parse('copilot-cloud-agent:/task/exact'));
			const pending = new DeferredPromise<CloudSessionData>();
			fetchSession.mockReturnValue(pending.p);
			provider.refresh();
			const refresh = provider.provideChatSessionItems(CancellationToken.None);
			await vi.waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));
			authenticationChanged.fire();
			await pending.error(new TaskApiError('Unavailable', 503, 'getTask'));
			expect(await refresh).toEqual([]);
		});

		it('supplies the existing repository search to the shared picker', async () => {
			const octoKitService: IOctoKitService = new MockOctoKitService();
			const search = vi.spyOn(octoKitService, 'getUserRepositories').mockResolvedValue([{ owner: 'microsoft', name: 'vscode' }]);
			createProvider(octoKitService);
			const registration = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === '_github.copilot.chat.cloudSessions.searchRepositories');
			expect(registration).toBeDefined();
			const repositories = await registration![1]('vscode');

			expect({ repositories, searches: search.mock.calls }).toEqual({
				repositories: ['microsoft/vscode'],
				searches: [[{}, 'vscode']],
			});
		});

		it('keeps session-option updates in the extension and does not apply clone URLs or cancelled picks', async () => {
			const extensionContext = new class extends mock<IVSCodeExtensionContext>() {
				override readonly globalState = {
					...new MockExtensionContext().globalState,
					setKeysForSync: () => { },
				};
			}();
			const updates = vi.spyOn(extensionContext.globalState, 'update');
			const provider = createProvider(new MockOctoKitService(), extensionContext);
			const changes: vscode.ChatSessionOptionChangeEvent[] = [];
			store.add(provider.onDidChangeChatSessionOptions(event => changes.push(event)));
			const registration = vi.mocked(vscode.commands.registerCommand).mock.calls.find(([id]) => id === 'github.copilot.chat.cloudSessions.openRepository');
			expect(registration).toBeDefined();
			const resource = vscode.Uri.parse('copilot-cloud-agent:/untitled-repository-test');
			vi.mocked(vscode.commands.executeCommand)
				.mockResolvedValueOnce({ repository: 'microsoft/vscode' })
				.mockResolvedValueOnce({ cloneUrl: 'https://gitlab.com/example/project.git' })
				.mockResolvedValueOnce(undefined);

			await registration![1](resource);
			await registration![1](resource, { allowRepositoryUrl: true });
			await registration![1](resource);

			expect({
				changes,
				storedValues: updates.mock.calls.map(([, value]) => value),
			}).toEqual({
				changes: [{
					resource,
					updates: [{
						optionId: 'repositories',
						value: { id: 'microsoft/vscode', name: 'microsoft/vscode', icon: new vscode.ThemeIcon('repo') },
					}],
				}],
				storedValues: [[{ name: 'microsoft/vscode', timestamp: now }]],
			});
		});

		it('filters external sessions before fetching changes and refreshes when visibility changes', async () => {
			await new CloudTaskOwnership(extensionContext.globalState).record('owned');
			fetchSessionList.mockResolvedValue([session('recent', now - 2 * day), session('old', now - 31 * day), session('owned', now - 90 * day)]);
			const provider = createProvider();
			const changes = vi.fn();
			store.add(provider.onDidChangeChatSessionItems(changes));

			const last30DaysItems = await provider.provideChatSessionItems(CancellationToken.None);
			const last30DaysChangeRequests = getComparisonChangedFiles.mock.calls.length;
			await configurationService.setNonExtensionConfig(SHOW_EXTERNAL_SESSIONS_SETTING, 'last24Hours');
			const lastDayItems = await provider.provideChatSessionItems(CancellationToken.None);
			const fetchesWithLastDayFilter = fetchSessionList.mock.calls.length;
			await configurationService.setNonExtensionConfig(SHOW_EXTERNAL_SESSIONS_SETTING, 'none');
			const noneItems = await provider.provideChatSessionItems(CancellationToken.None);

			expect({
				last30DaysItems: last30DaysItems.map(item => item.label),
				last30DaysChangeRequests,
				lastDayItems: lastDayItems.map(item => item.label),
				fetchesWithLastDayFilter,
				noneItems: noneItems.map(item => item.label),
				changeEvents: changes.mock.calls.length,
			}).toEqual({
				last30DaysItems: ['recent', 'owned'],
				last30DaysChangeRequests: 2,
				lastDayItems: ['owned'],
				fetchesWithLastDayFilter: 2,
				noneItems: ['owned'],
				changeEvents: 2,
			});
		});

		it('publishes raw application event types for each discovered cloud session', async () => {
			fetchSessionList.mockResolvedValue(['github/cli', 'slack', 'teams', 'CUSTOM_EVENT'].map(eventType => ({ ...session(eventType), eventType })));
			const items = await createProvider().provideChatSessionItems(CancellationToken.None);
			expect(items.map(item => item.metadata?.event_type)).toEqual(['github/cli', 'slack', 'teams', 'CUSTOM_EVENT']);
		});

		it('publishes task client provenance without changing event types or external ownership', async () => {
			await new CloudTaskOwnership(extensionContext.globalState).record('started-here');
			fetchSessionList.mockResolvedValue([
				{ ...session('started-here'), application: 'copilot-cli', eventType: 'slack' },
				{ ...session('external'), application: 'copilot-vscode', eventType: 'teams' },
			]);
			const items = await createProvider().provideChatSessionItems(CancellationToken.None);
			expect(items.map(item => ({
				application: item.metadata?.application, eventType: item.metadata?.event_type, external: item.metadata?.external,
			}))).toEqual([
				{ application: 'copilot-cli', eventType: 'slack', external: undefined },
				{ application: 'copilot-vscode', eventType: 'teams', external: true },
			]);
		});

		it('marks unrecorded tasks as external until a message adopts them, even when the message fails', async () => {
			await new CloudTaskOwnership(extensionContext.globalState).record('started-here');
			fetchSessionList.mockResolvedValue([session('started-here'), session('external')]);
			vi.spyOn(TaskApiBackend.prototype, 'fetchTaskContent').mockResolvedValue(undefined);
			vi.spyOn(TaskApiBackend.prototype, 'fetchTaskEvents').mockResolvedValue({ events: [], complete: true });
			const provider = createProvider();
			const changes = vi.fn();
			store.add(provider.onDidChangeChatSessionItems(changes));
			const externalByLabel = (items: vscode.ChatSessionItem[]) => items.map(item => [item.label, item.metadata?.external, item.metadata?.event_type]);
			const before = externalByLabel(await provider.provideChatSessionItems(CancellationToken.None));

			const handler = vi.mocked(vscode.chat.createChatParticipant).mock.calls.at(-1)![1];
			const { resource } = getCloudSessionResources('external', undefined);
			const stream = new MockChatResponseStream();
			const result = await handler(
				{ prompt: 'Continue', sessionResource: resource } as vscode.ChatRequest,
				{ history: [], chatSessionContext: { chatSessionItem: { resource, label: 'external' }, isUntitled: false } } as unknown as vscode.ChatContext,
				stream,
				CancellationToken.None,
			);
			const after = externalByLabel(await provider.provideChatSessionItems(CancellationToken.None));

			expect({ before, after, changeEvents: changes.mock.calls.length, output: stream.output, result }).toEqual({
				before: [['started-here', undefined, 'vscode'], ['external', true, 'github/autopilot']],
				after: [['started-here', undefined, 'vscode'], ['external', undefined, 'github/autopilot']],
				changeEvents: 1,
				output: [],
				result: { errorDetails: { message: 'Could not find the task for this chat session.' } },
			});
		});

		it.each([false, true])('returns failed steering as a chat error with an active stream: %s', async active => {
			const telemetryEvents = vi.spyOn(telemetry, 'sendMSFTTelemetryEvent');
			vi.spyOn(TaskApiBackend.prototype, 'fetchTaskContent').mockResolvedValue({ task: makeTask(), turns: [], pullArtifact: undefined });
			vi.spyOn(TaskApiBackend.prototype, 'fetchTaskEvents').mockResolvedValue({ events: [], complete: true });
			const send = vi.spyOn(TaskApiBackend.prototype, 'sendFollowUpToTask').mockResolvedValue(false);
			createProvider();
			const started = new DeferredPromise<void>();
			const finished = new DeferredPromise<void>();
			vi.spyOn(TaskTurnStreamer.prototype, 'stream').mockImplementation(async () => {
				started.complete();
				await finished.p;
			});
			const handler = vi.mocked(vscode.chat.createChatParticipant).mock.calls.at(-1)![1];
			const { resource } = getCloudSessionResources('task-1', undefined);
			const context = new class extends mock<vscode.ChatContext>() {
				override readonly history = [];
				override readonly chatSessionContext = {
					chatSessionItem: { resource, label: 'Task' }, isUntitled: false,
					inputState: new class extends mock<vscode.ChatSessionInputState>() { }(),
				};
			}();
			const request = new class extends mock<vscode.ChatRequest>() {
				override readonly prompt = 'Continue the existing task';
				override readonly sessionResource = resource;
			}();
			const stream = new MockChatResponseStream();
			let background: ReturnType<vscode.ChatRequestHandler> | undefined;
			if (active) {
				send.mockResolvedValueOnce(true);
				background = handler(request, context, new MockChatResponseStream(), CancellationToken.None);
				await started.p;
			}
			const result = await handler(request, context, stream, CancellationToken.None);
			finished.complete();
			await background;
			const outcomes = telemetryEvents.mock.calls.filter(([name]) => name === 'copilotcloud.chat.taskOperation').map(([, properties]) => properties?.outcome);
			expect({ result, sent: send.mock.calls, outcomes }).toEqual({
				result: { errorDetails: { message: 'Failed to send follow-up to the task.' } },
				sent: Array.from({ length: active ? 2 : 1 }, () => ['task-1', 'Continue the existing task']),
				outcomes: active ? ['attempted', 'accepted', 'attempted', 'failed'] : ['attempted', 'failed'],
			});
		});

		it('keeps the recent superseding cutoff from the first listing', async () => {
			await configurationService.setNonExtensionConfig(SHOW_EXTERNAL_SESSIONS_SETTING, 'recent');
			const ownership = new CloudTaskOwnership(extensionContext.globalState);
			await ownership.record('owned-a');
			await ownership.record('owned-b');
			fetchSessionList.mockResolvedValue([session('owned-a', now - 3 * day), session('owned-b', now - 3 * day), session('external', now - 2 * day)]);
			const provider = createProvider();
			const first = await provider.provideChatSessionItems(CancellationToken.None);
			fetchSessionList.mockResolvedValue([session('owned-a', now), session('owned-b', now), session('external', now - 2 * day)]);
			provider.refresh();
			const afterNewActivity = await provider.provideChatSessionItems(CancellationToken.None);

			expect({ first: first.map(item => item.label), afterNewActivity: afterNewActivity.map(item => item.label) }).toEqual({
				first: ['owned-a', 'owned-b', 'external'],
				afterNewActivity: ['owned-a', 'owned-b', 'external'],
			});
		});

		it('expires cached sessions at the activity cutoff even if the backend count is unchanged', async () => {
			fetchSessionList.mockResolvedValue([session('expiring', now - 30 * day + 1)]);
			const provider = createProvider();
			const before = await provider.provideChatSessionItems(CancellationToken.None);
			vi.setSystemTime(now + 2);
			const after = await provider.provideChatSessionItems(CancellationToken.None);

			expect({ before: before.map(item => item.label), after, fetches: fetchSessionList.mock.calls.length })
				.toEqual({ before: ['expiring'], after: [], fetches: 2 });
		});

		it.each([false, true])('refreshes at the cutoff without another catalog request (Agents Window: %s)', async isAgentManaged => {
			vi.spyOn(vscode.workspace, 'isAgentManaged', 'get').mockReturnValue(isAgentManaged);
			fetchSessionList.mockResolvedValue([session('expiring', now - 30 * day + 1000)]);
			const provider = createProvider();
			const changes = vi.fn();
			store.add(provider.onDidChangeChatSessionItems(changes));
			await provider.provideChatSessionItems(CancellationToken.None);

			await vi.advanceTimersByTimeAsync(1000);
			const eventsAtCutoff = changes.mock.calls.length;
			await vi.advanceTimersByTimeAsync(1);
			const afterExpiry = { events: changes.mock.calls.length, fetches: fetchSessionList.mock.calls.length };
			const items = await provider.provideChatSessionItems(CancellationToken.None);

			expect({ eventsAtCutoff, afterExpiry, items, timers: vi.getTimerCount() }).toEqual({
				eventsAtCutoff: 0,
				afterExpiry: { events: 1, fetches: 1 },
				items: [],
				timers: 0,
			});
		});

		it('handles last30Days expiry beyond the native timeout limit', async () => {
			fetchSessionList.mockResolvedValue([session('recent')]);
			const provider = createProvider();
			const changes = vi.fn();
			store.add(provider.onDidChangeChatSessionItems(changes));
			await provider.provideChatSessionItems(CancellationToken.None);

			const maxTimeoutDelay = 2 ** 31 - 1;
			await vi.advanceTimersByTimeAsync(maxTimeoutDelay);
			const afterFirstChunk = { events: changes.mock.calls.length, timers: vi.getTimerCount() };
			await vi.advanceTimersByTimeAsync(30 * day - maxTimeoutDelay);
			const eventsAtCutoff = changes.mock.calls.length;
			await vi.advanceTimersByTimeAsync(1);

			expect({ afterFirstChunk, eventsAtCutoff, eventsAfterExpiry: changes.mock.calls.length, timers: vi.getTimerCount() }).toEqual({
				afterFirstChunk: { events: 0, timers: 1 },
				eventsAtCutoff: 0,
				eventsAfterExpiry: 1,
				timers: 0,
			});
		});

		it('cancels and reschedules expiry when the cache is refreshed', async () => {
			fetchSessionList.mockResolvedValue([session('original', now - 30 * day + 1000)]);
			const provider = createProvider();
			const changes = vi.fn();
			store.add(provider.onDidChangeChatSessionItems(changes));
			await provider.provideChatSessionItems(CancellationToken.None);

			provider.refresh();
			const timersAfterRefresh = vi.getTimerCount();
			fetchSessionList.mockResolvedValue([session('replacement', now - 30 * day + 2000)]);
			await provider.provideChatSessionItems(CancellationToken.None);
			changes.mockClear();
			await vi.advanceTimersByTimeAsync(1001);
			const eventsAtOldExpiry = changes.mock.calls.length;
			await vi.advanceTimersByTimeAsync(1000);

			expect({ timersAfterRefresh, eventsAtOldExpiry, eventsAtNewExpiry: changes.mock.calls.length }).toEqual({
				timersAfterRefresh: 0,
				eventsAtOldExpiry: 0,
				eventsAtNewExpiry: 1,
			});
		});

		it('cancels expiry when external sessions are hidden', async () => {
			fetchSessionList.mockResolvedValue([session('expiring', now - 30 * day + 1000)]);
			const provider = createProvider();
			const changes = vi.fn();
			store.add(provider.onDidChangeChatSessionItems(changes));
			await provider.provideChatSessionItems(CancellationToken.None);
			const timersBeforeChange = vi.getTimerCount();

			await configurationService.setNonExtensionConfig(SHOW_EXTERNAL_SESSIONS_SETTING, 'none');
			const timersAfterChange = vi.getTimerCount();
			await provider.provideChatSessionItems(CancellationToken.None);
			changes.mockClear();
			await vi.advanceTimersByTimeAsync(90 * day);

			expect({ timersBeforeChange, timersAfterChange, timers: vi.getTimerCount(), events: changes.mock.calls.length }).toEqual({
				timersBeforeChange: 1,
				timersAfterChange: 0,
				timers: 0,
				events: 0,
			});
		});

		it('disposes the pending cache expiry timer', async () => {
			fetchSessionList.mockResolvedValue([session('recent')]);
			const provider = createProvider();
			await provider.provideChatSessionItems(CancellationToken.None);
			const timersBeforeDisposal = vi.getTimerCount();
			provider.dispose();

			expect({ timersBeforeDisposal, timersAfterDisposal: vi.getTimerCount() }).toEqual({
				timersBeforeDisposal: 1,
				timersAfterDisposal: 0,
			});
		});

		it('does not schedule an expiry when an in-flight fetch completes after disposal', async () => {
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<CloudSessionData[]>();
			fetchSessionList.mockImplementationOnce(() => {
				started.complete();
				return pending.p;
			});
			const provider = createProvider();
			const items = provider.provideChatSessionItems(CancellationToken.None);
			await started.p;
			provider.dispose();
			pending.complete([session('recent')]);
			await items;

			expect(vi.getTimerCount()).toBe(0);
		});

		it('does not let an obsolete fetch replace newer results after a setting change', async () => {
			const started = new DeferredPromise<void>();
			const pending = new DeferredPromise<CloudSessionData[]>();
			fetchSessionList.mockImplementationOnce(() => {
				started.complete();
				return pending.p;
			});
			const provider = createProvider();
			const obsolete = provider.provideChatSessionItems(CancellationToken.None);
			await started.p;
			await configurationService.setNonExtensionConfig(SHOW_EXTERNAL_SESSIONS_SETTING, 'last7Days');
			fetchSessionList.mockResolvedValue([session('fresh')]);
			const current = await provider.provideChatSessionItems(CancellationToken.None);
			pending.complete([session('stale')]);
			const previous = await obsolete;
			const cached = await provider.provideChatSessionItems(CancellationToken.None);

			expect({
				current: current.map(item => item.label),
				previous: previous.map(item => item.label),
				cached: cached.map(item => item.label),
				fetches: fetchSessionList.mock.calls.length,
			}).toEqual({ current: ['fresh'], previous: ['fresh'], cached: ['fresh'], fetches: 2 });
		});
	});

	it('falls back to completion and creation times when the update time is absent', () => {
		const sessions: CloudSessionData[] = [
			{ ...session('completed-recently', now), updatedAt: undefined, completedAt: new Date(now - day).toISOString() },
			{ ...session('created-recently', now), updatedAt: undefined, createdAt: new Date(now - day).toISOString() },
			{ ...session('created-long-ago', now), updatedAt: undefined },
		];
		expect(filterCloudSessions(sessions, visibility('last30Days'), logService, now).sessions.map(s => s.taskId))
			.toEqual(['completed-recently', 'created-recently']);
	});

	it('expires the cache when the oldest visible external session ages out', () => {
		const sessions = [session('recent', now), session('expiring', now - 30 * day + 1), session('old', now - 31 * day)];
		const result = filterCloudSessions(sessions, visibility('last30Days'), logService, now);
		expect({
			expiresAt: result.expiresAt,
			visibleAfterExpiry: filterCloudSessions(result.sessions, visibility('last30Days'), logService, result.expiresAt + 1).sessions.map(s => s.taskId),
		}).toEqual({ expiresAt: now + 1, visibleAfterExpiry: ['recent'] });
	});

	it('keeps external sessions with unparseable activity visible and logs the missing age information', () => {
		const log = new RecordingLogService();
		const sessions = [{ ...session('invalid-date', now), updatedAt: 'not a timestamp' }];
		expect(filterCloudSessions(sessions, visibility('last30Days'), log, now)).toEqual({ sessions, expiresAt: Infinity });
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Cannot determine the last activity'));
	});
});

// --- Task API history rendering ------------------------------------------------------------

interface MakeEventOpts {
	readonly id?: string;
	readonly dismissed?: boolean;
	readonly parentId?: string | null;
}

function evt(type: string, data: Record<string, unknown>, opts: MakeEventOpts = {}): AgentTaskSessionEvent {
	return {
		id: opts.id ?? `${type}-${Math.random().toString(36).slice(2, 8)}`,
		timestamp: '2026-03-27T00:00:00Z',
		parentId: opts.parentId ?? null,
		dismissed: opts.dismissed,
		type,
		data,
	} as unknown as AgentTaskSessionEvent;
}

function userMessage(content: string): AgentTaskSessionEvent {
	// Real user input: agent host rewrites content into transformedContent (longer), so
	// they differ. The builder uses this divergence to identify user-authored messages.
	return evt('user.message', { content, transformedContent: `${content}\n\n<context>...</context>` });
}

function makeTask(sessions: Array<{ state: string; prompt?: string }> = [], taskState: string = 'completed'): AgentTaskGetResponse {
	return {
		id: 'task-1',
		state: taskState,
		created_at: '2026-03-27T00:00:00Z',
		sessions: sessions.map((s, i) => ({
			id: `s-${i}`,
			state: s.state,
			created_at: '2026-03-27T00:00:00Z',
			prompt: s.prompt,
		})),
	} as unknown as AgentTaskGetResponse;
}

/** Summarise a chat history into a comparable shape: turn kind + content snippets. */
function summarise(history: ReadonlyArray<vscode.ChatRequestTurn | ChatResponseTurn2>): unknown {
	return history.map(turn => {
		if (turn instanceof ChatRequestTurn2) {
			return { kind: 'request', prompt: turn.prompt };
		}
		if (turn instanceof ChatResponseTurn2) {
			return {
				kind: 'response',
				parts: turn.response.map(p => {
					if (p instanceof ChatResponseMarkdownPart) {
						return { type: 'markdown', value: p.value.value };
					}
					if (p instanceof ChatToolInvocationPart) {
						return { type: 'tool', toolName: p.toolName, toolCallId: p.toolCallId };
					}
					return { type: p.constructor.name };
				}),
			};
		}
		return { kind: 'other' };
	});
}

describe('ChatSessionContentBuilder Task API history', () => {
	const newBuilder = () =>
		new ChatSessionContentBuilder('copilot-cloud-agent', new TestGitService(), new TestLogService());

	it('suppresses bootstrap events before the first user-authored message and splits turns at user-authored boundaries', async () => {
		const events: AgentTaskSessionEvent[] = [
			evt('session.requested', {}),
			evt('session.start', {}),
			evt('assistant.message', { messageId: 'boot-1', content: 'Cloning repo…' }), // bootstrap — suppressed
			evt('tool.execution_start', { toolCallId: 'tc-boot', name: 'clone_repo' }), // bootstrap — suppressed
			userMessage('First user prompt'),
			evt('assistant.message', { messageId: 'turn-1', content: 'First reply' }),
			userMessage('Follow-up prompt'),
			evt('assistant.message', { messageId: 'turn-2', content: 'Second reply' }),
		];

		const history = await newBuilder().buildTaskHistory(makeTask([{ state: 'completed' }]), events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'First user prompt' },
			{ kind: 'response', parts: [{ type: 'markdown', value: 'First reply' }] },
			{ kind: 'request', prompt: 'Follow-up prompt' },
			{ kind: 'response', parts: [{ type: 'markdown', value: 'Second reply' }] },
		]);
	});

	it('eager-renders tool requests from assistant.message.toolRequests and dedupes the matching tool.execution_complete', async () => {
		const events: AgentTaskSessionEvent[] = [
			userMessage('Edit something'),
			evt('assistant.message', {
				messageId: 'm-1',
				content: 'Here is the raw diff the model would dump', // intermediate narration — suppressed
				toolRequests: [{ toolCallId: 'tc-edit', name: 'edit', arguments: { path: '/tmp/workspace/owner/repo/src/foo.ts' } }],
			}),
			evt('tool.execution_complete', { toolCallId: 'tc-edit', success: true, result: '' }),
			evt('assistant.message', { messageId: 'turn-1', content: 'Done.' }),
		];

		const history = await newBuilder().buildTaskHistory(makeTask([{ state: 'completed' }]), events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'Edit something' },
			{
				kind: 'response',
				parts: [
					{ type: 'tool', toolName: 'Edit', toolCallId: 'tc-edit' }, // only one card despite both events
					{ type: 'markdown', value: 'Done.' },
				],
			},
		]);
	});

	it('suppresses intermediate narration but renders the final pure-text assistant message', async () => {
		const events: AgentTaskSessionEvent[] = [
			userMessage('Run a tool'),
			evt('assistant.message', {
				messageId: 'm-1',
				content: 'About to commit and push:', // intermediate (has toolRequests)
				toolRequests: [{ toolCallId: 'tc-prog', name: 'report_progress', arguments: {} }],
			}),
			// Final reply: pure text, no toolRequests.
			evt('assistant.message', { messageId: 'turn-1', content: 'All done!' }),
		];

		const history = await newBuilder().buildTaskHistory(makeTask([{ state: 'completed' }]), events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'Run a tool' },
			{
				kind: 'response',
				parts: [
					{ type: 'tool', toolName: 'Progress Update', toolCallId: 'tc-prog' },
					{ type: 'markdown', value: 'All done!' },
				],
			},
		]);
	});

	it('synthesises a single turn from the first session prompt when no user.message has arrived yet', async () => {
		const events: AgentTaskSessionEvent[] = [
			evt('session.requested', {}),
			evt('session.start', {}),
			// No user.message — task still bootstrapping.
		];
		const task = makeTask([{ state: 'in_progress', prompt: 'Original prompt from creation' }]);

		const history = await newBuilder().buildTaskHistory(task, events, undefined, Promise.resolve([]));

		// First turn uses the session prompt, not the AI-generated task title.
		expect(history[0]).toBeInstanceOf(ChatRequestTurn2);
		const req = history[0] as ChatRequestTurn2;
		expect(req.prompt).toBe('Original prompt from creation');
	});

	it('renders a stopped notice (not a progress spinner) when the task terminally failed but its latest session state is still active', async () => {
		// "Failed to launch agent": the task ends in `failed` while its only session's state is
		// stuck at `in_progress` and no renderable events were ever emitted. Keying off the task
		// state must surface the stop instead of a perpetual "Session is in progress…" spinner.
		const events: AgentTaskSessionEvent[] = [
			evt('session.requested', {}),
			evt('session.start', {}),
		];
		const task = makeTask([{ state: 'in_progress', prompt: 'Do the thing' }], 'failed');

		const history = await newBuilder().buildTaskHistory(task, events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'Do the thing' },
			{ kind: 'response', parts: [{ type: 'markdown', value: 'Copilot stopped: an error occurred' }] },
		]);
	});

	it('renders a cancellation reason (not an error) when the task was cancelled with no error event', async () => {
		// A cancelled task emits no session.error/session.shutdown; the reason comes from the state.
		const events: AgentTaskSessionEvent[] = [
			evt('session.requested', {}),
			evt('session.start', {}),
			userMessage('one more'),
		];
		const task = makeTask([{ state: 'cancelled', prompt: 'Do the thing' }], 'cancelled');

		const history = await newBuilder().buildTaskHistory(task, events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'one more' },
			{ kind: 'response', parts: [{ type: 'markdown', value: 'Copilot stopped: cancelled' }] },
		]);
	});

	it('includes the concrete error detail from a bootstrap session.error in the stopped notice', async () => {
		// A `session.error` emitted during bootstrap (before any user.message) is suppressed from
		// the rendered turn, but its detail is still surfaced in the terminal-stopped notice.
		const events: AgentTaskSessionEvent[] = [
			evt('session.requested', {}),
			evt('session.start', {}),
			evt('session.error', { errorType: 'launch_failed', message: 'Failed to launch agent' }),
		];
		const task = makeTask([{ state: 'in_progress', prompt: 'Do the thing' }], 'failed');

		const history = await newBuilder().buildTaskHistory(task, events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'Do the thing' },
			{ kind: 'response', parts: [{ type: 'markdown', value: 'Copilot stopped: (launch_failed) Failed to launch agent' }] },
		]);
	});

	it('still shows the in-progress spinner when the task is active with no renderable events yet', async () => {
		const events: AgentTaskSessionEvent[] = [
			evt('session.requested', {}),
			evt('session.start', {}),
		];
		const task = makeTask([{ state: 'in_progress', prompt: 'Do the thing' }], 'in_progress');

		const history = await newBuilder().buildTaskHistory(task, events, undefined, Promise.resolve([]));

		expect(summarise(history)).toEqual([
			{ kind: 'request', prompt: 'Do the thing' },
			{ kind: 'response', parts: [{ type: 'ChatResponseProgressPart' }] },
		]);
	});
});

describe('extractTaskErrorDetail / formatTaskStoppedMessage', () => {
	it('prefers the last session.error message, falls back to session.shutdown errorReason, else undefined', () => {
		expect(extractTaskErrorDetail([
			evt('session.error', { errorType: 'launch_failed', message: 'Failed to launch agent' }),
		])).toBe('(launch_failed) Failed to launch agent');

		expect(extractTaskErrorDetail([
			evt('session.error', { message: 'boom' }),
		])).toBe('boom');

		expect(extractTaskErrorDetail([
			evt('session.error', { errorType: 'x', message: 'first' }, { dismissed: true }),
			evt('session.shutdown', { shutdownType: 'error', errorReason: 'agent crashed' }),
		])).toBe('agent crashed');

		expect(extractTaskErrorDetail([
			evt('session.shutdown', { shutdownType: 'routine' }),
			evt('session.start', {}),
		])).toBeUndefined();
	});

	it('uses the detail when present, else a state-derived reason', () => {
		expect(formatTaskStoppedMessage('failed', '(launch_failed) Failed to launch agent'))
			.toBe('Copilot stopped: (launch_failed) Failed to launch agent');
		expect(formatTaskStoppedMessage('cancelled', undefined)).toBe('Copilot stopped: cancelled');
		expect(formatTaskStoppedMessage('timed_out', undefined)).toBe('Copilot stopped: timed out');
		expect(formatTaskStoppedMessage('failed', undefined)).toBe('Copilot stopped: an error occurred');
	});
});

// --- TaskApiBackend ------------------------------------------------------------------------

class FakeTaskApiClient implements ITaskApiClient {
	public lastCreateRequest: AgentTaskCreateRequest | undefined;
	public createPRCalls: Array<{ owner: string; repo: string; taskId: string }> = [];
	public listForRepoCalls: Array<{ owner: string; repo: string; options?: ListTasksOptions }> = [];
	public listCalls: Array<{ options?: ListTasksOptions }> = [];
	private readonly _createPRResult: AgentTaskCreatePullRequestResponse;
	private readonly _createResult: AgentTask;
	private readonly _repoTasks: readonly AgentTask[];
	private readonly _globalTasks: readonly AgentTask[];

	constructor(opts?: { createResult?: AgentTask; createPRResult?: AgentTaskCreatePullRequestResponse; repoTasks?: readonly AgentTask[]; globalTasks?: readonly AgentTask[] }) {
		this._createResult = opts?.createResult ?? ({
			id: 'task-created',
			state: 'queued',
			created_at: '2026-03-27T00:00:00Z',
			html_url: 'https://github.com/octocat/hello-world/agents/tasks/task-created',
		} as unknown as AgentTask);
		this._createPRResult = opts?.createPRResult ?? { id: 1, number: 42, repository_id: 1 };
		this._repoTasks = opts?.repoTasks ?? [];
		this._globalTasks = opts?.globalTasks ?? [];
	}

	async createTask(_owner: string, _repo: string, request: AgentTaskCreateRequest): Promise<AgentTask> {
		this.lastCreateRequest = request;
		return this._createResult;
	}
	async listTasksForRepo(owner: string, repo: string, options?: ListTasksOptions): Promise<AgentTaskListResponse> {
		this.listForRepoCalls.push({ owner, repo, options });
		return { tasks: this._repoTasks } as unknown as AgentTaskListResponse;
	}
	async listTasks(options?: ListTasksOptions): Promise<AgentTaskListResponse> {
		this.listCalls.push({ options });
		return { tasks: this._globalTasks } as unknown as AgentTaskListResponse;
	}
	async getTask(_taskId: string): Promise<AgentTaskGetResponse> {
		return { id: _taskId } as unknown as AgentTaskGetResponse;
	}
	async getTaskEvents(_taskId: string, _options?: ListTaskEventsOptions): Promise<AgentTaskListEventsResponse> {
		return { events: [] } as unknown as AgentTaskListEventsResponse;
	}
	async steerTask(_taskId: string, _request: AgentTaskSteerRequest): Promise<void> { }
	async createPRForTask(owner: string, repo: string, taskId: string): Promise<AgentTaskCreatePullRequestResponse> {
		this.createPRCalls.push({ owner, repo, taskId });
		return this._createPRResult;
	}
}

describe('TaskApiBackend', () => {
	it.each([['completed', '2026-04-01T00:00:00Z'], ['idle', undefined], ['failed', undefined], ['timed_out', undefined], ['cancelled', undefined]] as const)('lists and resolves %s with the same completion time', async (state, completedAt) => {
		const task = { ...makeTask([], state), updated_at: '2026-04-01T00:00:00Z', agent_collaborators: [{ slug: 'copilot-developer' }] };
		const client = new FakeTaskApiClient({ globalTasks: [task] });
		vi.spyOn(client, 'getTask').mockResolvedValue(task);
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);
		expect({ listed: (await backend.fetchSessionList(undefined, true))[0].completedAt, resolved: (await backend.fetchSession(task.id)).completedAt }).toEqual({
			listed: completedAt, resolved: completedAt,
		});
	});

	it('preserves automation IDs in discovery and exact reads outside the discovery page', async () => {
		const task = { ...makeTask([], 'completed'), id: 'exact', automation_id: 'automation', html_url: 'https://github.com/owner/private/tasks/exact', agent_collaborators: [{ slug: 'copilot-developer' }] };
		const client = new FakeTaskApiClient({ globalTasks: [task] });
		const getTask = vi.spyOn(client, 'getTask').mockResolvedValue(task);
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);
		const listed = await backend.fetchSessionList(undefined, true);
		const resolved = await backend.fetchSession('exact');
		expect({ listed: listed[0].automationId, resolved: resolved.automationId, id: resolved.taskId, repo: resolved.repo, requested: getTask.mock.calls }).toEqual({
			listed: 'automation', resolved: 'automation', id: 'exact', repo: { owner: 'owner', name: 'private', host: 'github.com' }, requested: [['exact']],
		});
	});

	it('rejects mismatched and non-cloud task identities without searching by title', async () => {
		const client = new FakeTaskApiClient();
		const getTask = vi.spyOn(client, 'getTask');
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);
		getTask.mockResolvedValue({ ...makeTask([]), id: 'different', agent_collaborators: [{ slug: 'copilot-developer' }] });
		await expect(backend.fetchSession('requested')).rejects.toThrow('not a Copilot cloud session');
		getTask.mockResolvedValue({ ...makeTask([]), id: 'requested', agent_collaborators: [{ slug: 'copilot-developer-cli' }] });
		await expect(backend.fetchSession('requested')).rejects.toThrow('not a Copilot cloud session');
		expect(client.listCalls).toEqual([]);
	});

	it('resolves an exact task without repository details when the repository lookup fails', async () => {
		const client = new FakeTaskApiClient();
		const task = { ...makeTask([]), id: 'exact', repository: { id: 42 }, agent_collaborators: [{ slug: 'copilot-developer' }] };
		vi.spyOn(client, 'getTask').mockResolvedValue(task);
		const octoKitService = new MockOctoKitService();
		octoKitService.getRepositoryById = async () => { throw new Error('rate limited'); };
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);
		const resolved = await backend.fetchSession('exact');
		expect({ id: resolved.taskId, repo: resolved.repo }).toEqual({ id: 'exact', repo: undefined });
	});

	it.each([true, false])('fetchSessionList excludes sandbox and local environments when isAgentSessionsWorkspace=%s', async isAgentSessionsWorkspace => {
		const task = {
			...makeTask([], 'in_progress'),
			name: 'New task',
			agent_collaborators: [{ slug: 'copilot-developer' }],
		};
		const tasks = [
			{ ...task, id: 'cloud', compute: { provider: 'actions' } },
			{ ...task, id: 'legacy' },
			{ ...task, id: 'sandbox', current_environment: { id: 'sandbox-env', kind: 'managed-sandbox' } },
			{ ...task, id: 'local', current_environment: { id: 'local-env', kind: 'user-local' } },
			{ ...task, id: 'sandbox-compute', compute: { provider: 'sandboxes' } },
		];
		const client = new FakeTaskApiClient({ globalTasks: tasks, repoTasks: tasks });
		const octoKitService = new MockOctoKitService();
		octoKitService.getCurrentAuthedUser = async () => ({ id: 4242, login: 'octocat', name: 'The Octocat', avatar_url: '' });
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		const result = await backend.fetchSessionList([new GithubRepoId('octocat', 'hello-world')], isAgentSessionsWorkspace);

		expect(result.map(({ taskId, title, state }) => ({ taskId, title, state }))).toEqual([
			{ taskId: 'cloud', title: 'New task', state: 'in_progress' },
			{ taskId: 'legacy', title: 'New task', state: 'in_progress' },
		]);
	});

	it('maps event_type from task responses into session application metadata', async () => {
		const eventTypes = ['github/cli', 'github/autopilot', 'slack', 'teams', 'CUSTOM_EVENT', undefined];
		const tasks = eventTypes.map((event_type, index) => ({
			...makeTask([], 'idle'),
			id: `task-${index}`,
			event_type,
			html_url: `https://github.com/microsoft/vscode/agents/tasks/task-${index}`,
			agent_collaborators: [{ slug: 'copilot-developer' }],
		}));
		const backend = new TaskApiBackend(new FakeTaskApiClient({ globalTasks: tasks }), new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);
		const sessions = await backend.fetchSessionList(undefined, true);
		expect(sessions.map(session => session.eventType)).toEqual(eventTypes);
	});

	it.each([
		{ clients: undefined, application: undefined },
		{ clients: [], application: undefined },
		{ clients: [{ integration_id: 'vscode-chat', slug: 'copilot-vscode', creator: false }], application: undefined },
		{
			clients: [
				{ integration_id: 'vscode-chat', slug: 'copilot-vscode', creator: false },
				{ integration_id: 'copilot-developer-cli', slug: 'copilot-cli', creator: true },
			],
			application: 'copilot-cli',
		},
		{ clients: [{ integration_id: 'future-client', slug: 'future-client', creator: true }], application: 'future-client' },
	])('uses task creator attribution in list and detail responses: $application', async ({ clients, application }) => {
		const task = {
			...makeTask([], 'idle'),
			event_type: 'slack',
			agent_collaborators: [{ slug: 'copilot-developer' }],
			clients,
			sessions: [{
				id: 'session-1', state: 'idle' as const, created_at: '2026-04-01T00:00:00Z',
				clients: [{ integration_id: 'copilot-developer', slug: 'copilot-web', creator: true }],
			}],
		};
		const client = new FakeTaskApiClient({ globalTasks: [task] });
		vi.spyOn(client, 'getTask').mockResolvedValue(task);
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);
		const listed = await backend.fetchSessionList(undefined, true);
		const resolved = await backend.fetchSession(task.id);
		expect([listed[0], resolved].map(({ application, eventType }) => ({ application, eventType }))).toEqual([
			{ application, eventType: 'slack' },
			{ application, eventType: 'slack' },
		]);
	});

	it('preserves most recent activity for every task lifecycle state', async () => {
		const states: AgentTaskState[] = ['queued', 'in_progress', 'idle', 'waiting_for_user', 'completed', 'failed', 'cancelled', 'timed_out'];
		const tasks = states.map(state => ({
			...makeTask([], state),
			id: state,
			updated_at: '2026-09-16T00:00:00Z',
			html_url: `https://github.com/microsoft/vscode/agents/tasks/${state}`,
			agent_collaborators: [{ slug: 'copilot-developer' }],
		}));
		const client = new FakeTaskApiClient({ globalTasks: tasks });
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);
		const sessions = await backend.fetchSessionList(undefined, true);
		expect(sessions.map(({ taskId, createdAt, updatedAt }) => ({ taskId, createdAt, updatedAt }))).toEqual(
			states.map(taskId => ({ taskId, createdAt: '2026-03-27T00:00:00Z', updatedAt: '2026-09-16T00:00:00Z' })),
		);
	});

	it('createSession sends create_pull_request: false so tasks do not auto-create PRs', async () => {
		const client = new FakeTaskApiClient();
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);

		await backend.createSession({
			owner: 'octocat',
			repo: 'hello-world',
			title: 'New task',
			prompt: 'Do the thing',
			problemStatement: 'Statement',
			baseRef: 'main',
		});

		expect(client.lastCreateRequest?.create_pull_request).toBe(false);
	});

	it('createPullRequestForTask resolves owner/repo from the task html_url and delegates to createPRForTask', async () => {
		const client = new FakeTaskApiClient();
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);

		const result = await backend.createPullRequestForTask({ id: 'task-1', html_url: 'https://github.com/octocat/hello-world/agents/tasks/task-1' } as AgentTaskGetResponse);

		expect(client.createPRCalls).toEqual([{ owner: 'octocat', repo: 'hello-world', taskId: 'task-1' }]);
		expect(result).toEqual({ id: 1, number: 42, repository_id: 1 });
	});

	it('createPullRequestForTask resolves the repo by id when the task has no html_url', async () => {
		const client = new FakeTaskApiClient();
		const octoKitService = new MockOctoKitService();
		octoKitService.getRepositoryById = async () => ({ owner: 'octocat', name: 'hello-world' });
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		await backend.createPullRequestForTask({ id: 'task-2', repository: { id: 123 } } as unknown as AgentTaskGetResponse);

		expect(client.createPRCalls).toEqual([{ owner: 'octocat', repo: 'hello-world', taskId: 'task-2' }]);
	});

	it('createPullRequestForTask throws when the repository cannot be resolved', async () => {
		const client = new FakeTaskApiClient();
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);

		await expect(backend.createPullRequestForTask({ id: 'task-3' } as AgentTaskGetResponse)).rejects.toThrow();
		expect(client.createPRCalls).toEqual([]);
	});

	it('fetchSessionList scopes the repo task list to the current user via creator_id', async () => {
		const client = new FakeTaskApiClient();
		const octoKitService = new MockOctoKitService();
		octoKitService.getCurrentAuthedUser = async () => ({ id: 4242, login: 'octocat', name: 'The Octocat', avatar_url: '' });
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		await backend.fetchSessionList([new GithubRepoId('octocat', 'hello-world')], false);

		expect(client.listForRepoCalls).toEqual([
			{ owner: 'octocat', repo: 'hello-world', options: { per_page: 100, creator_id: 4242 } },
		]);
	});

	it('fetchSessionList fails closed (no repo fetch, empty result) when the current user id cannot be resolved', async () => {
		const client = new FakeTaskApiClient({ repoTasks: [{ id: 't1', state: 'completed', created_at: '2026-03-27T00:00:00Z', creator: { id: 999 } } as unknown as AgentTask] });
		const octoKitService = new MockOctoKitService();
		octoKitService.getCurrentAuthedUser = async () => undefined;
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		const result = await backend.fetchSessionList([new GithubRepoId('octocat', 'hello-world')], false);

		expect(client.listForRepoCalls).toEqual([]);
		expect(result).toEqual([]);
	});

	it('fetchSessionList degrades gracefully when the global list request fails', async () => {
		// A transient Task API failure (e.g. HTTP 500) on the global user-scoped list must not
		// escape as an unhandled rejection: it should be logged, routed through structured
		// instrumentation, and surface as an empty session list.
		const client = new FakeTaskApiClient();
		client.listTasks = async () => { throw new Error('Task API request failed: 500'); };
		const failures: unknown[] = [];
		const instrumentation: ICloudBackendInstrumentation = {
			...NullCloudBackendInstrumentation,
			operationFailed: (_operation, error) => { failures.push(error); },
		};
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), instrumentation);

		const result = await backend.fetchSessionList(undefined, true);

		expect({ result, failures: failures.map(e => (e as Error).message) })
			.toEqual({ result: [], failures: ['Task API request failed: 500'] });
	});

	it('fetchSessionList does not send creator_id on the user-scoped global list', async () => {
		const client = new FakeTaskApiClient();
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);

		await backend.fetchSessionList(undefined, false);

		expect(client.listForRepoCalls).toEqual([]);
		expect(client.listCalls).toEqual([{ options: { per_page: 100 } }]);
	});

	it('fetchSessionList uses the global user-scoped list in the agents window even when repoIds are present', async () => {
		// The agents window surfaces all of the user's sessions rather than scoping to the active
		// workspace's repositories, so it must hit the global list and never the repo-scoped one.
		const client = new FakeTaskApiClient();
		const backend = new TaskApiBackend(client, new TestLogService(), new MockOctoKitService(), NullCloudBackendInstrumentation);

		await backend.fetchSessionList([new GithubRepoId('octocat', 'hello-world')], true);

		expect(client.listForRepoCalls).toEqual([]);
		expect(client.listCalls).toEqual([{ options: { per_page: 100 } }]);
	});

	it('fetchSessionList resolves a global-list task repo by numeric id when it has no html_url', async () => {
		// Global-list (repoIds undefined) tasks may carry only `repository.id` and no `html_url`.
		// Without resolving it the session has no repo metadata and groups under "Unknown".
		const client = new FakeTaskApiClient({
			globalTasks: [
				{ id: 'g1', state: 'completed', created_at: '2026-03-27T00:00:00Z', agent_collaborators: [{ slug: 'copilot-developer' }], repository: { id: 123 } } as unknown as AgentTask,
				{ id: 'g2', state: 'completed', created_at: '2026-03-27T00:00:00Z', agent_collaborators: [{ slug: 'copilot-developer' }], repository: { id: 123 } } as unknown as AgentTask,
			],
		});
		const octoKitService = new MockOctoKitService();
		let getRepositoryByIdCalls = 0;
		octoKitService.getRepositoryById = async () => { getRepositoryByIdCalls++; return { owner: 'octocat', name: 'hello-world' }; };
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		const result = await backend.fetchSessionList(undefined, false);

		expect(result.map(r => r.repo)).toEqual([
			{ owner: 'octocat', name: 'hello-world' },
			{ owner: 'octocat', name: 'hello-world' },
		]);
		// Same repo id across both tasks resolves via a single cached lookup.
		expect(getRepositoryByIdCalls).toBe(1);
	});

	it('fetchSessionList preserves the task lifecycle state', async () => {
		const client = new FakeTaskApiClient({ repoTasks: [{ id: 't-idle', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 }, agent_collaborators: [{ slug: 'copilot-developer' }] } as unknown as AgentTask] });
		const octoKitService = new MockOctoKitService();
		octoKitService.getCurrentAuthedUser = async () => ({ id: 4242, login: 'octocat', name: 'The Octocat', avatar_url: '' });
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		const result = await backend.fetchSessionList([new GithubRepoId('octocat', 'hello-world')], false);

		expect(result.map(r => ({ taskId: r.taskId, state: r.state }))).toEqual([
			{ taskId: 't-idle', state: 'idle' },
		]);
	});

	it('fetchSessionList shows only cloud coding agent tasks and excludes local-client tasks (CLI / VS Code / JetBrains)', async () => {
		const repoTasks = [
			{ id: 'cloud-dev', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 }, agent_collaborators: [{ slug: 'copilot-developer' }] },
			{ id: 'cloud-swe', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 }, agent_collaborators: [{ slug: 'copilot-swe-agent' }] },
			{ id: 'cli', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 }, agent_collaborators: [{ slug: 'copilot-developer-cli' }] },
			{ id: 'vscode', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 }, agent_collaborators: [{ slug: 'vscode-chat' }] },
			{ id: 'jetbrains', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 }, agent_collaborators: [{ slug: 'jetbrains-chat' }] },
			{ id: 'no-collaborators', state: 'idle', created_at: '2026-03-27T00:00:00Z', creator: { id: 4242 } },
		] as unknown as readonly AgentTask[];
		const client = new FakeTaskApiClient({ repoTasks });
		const octoKitService = new MockOctoKitService();
		octoKitService.getCurrentAuthedUser = async () => ({ id: 4242, login: 'octocat', name: 'The Octocat', avatar_url: '' });
		const backend = new TaskApiBackend(client, new TestLogService(), octoKitService, NullCloudBackendInstrumentation);

		const result = await backend.fetchSessionList([new GithubRepoId('octocat', 'hello-world')], false);

		expect(result.map(r => r.taskId)).toEqual(['cloud-dev', 'cloud-swe']);
	});
});

describe('isCloudCodingAgentTask', () => {
	it.each(['copilot-developer', 'copilot-swe-agent'])('rejects sandbox and local environments even with the %s slug', slug => {
		const task = {
			...makeTask(),
			agent_collaborators: [{ slug }],
		};

		expect({
			'missing-environment': isCloudCodingAgentTask(task),
			'null-environment': isCloudCodingAgentTask({ ...task, current_environment: null }),
			'unknown-environment': isCloudCodingAgentTask({ ...task, current_environment: { kind: 'future-environment' } }),
			'sandbox-environment': isCloudCodingAgentTask({ ...task, current_environment: { kind: 'managed-sandbox' } }),
			'local-environment': isCloudCodingAgentTask({ ...task, current_environment: { kind: 'user-local' } }),
			'sandbox-compute': isCloudCodingAgentTask({ ...task, compute: { provider: 'sandboxes' } }),
		}).toEqual({
			'missing-environment': true,
			'null-environment': true,
			'unknown-environment': true,
			'sandbox-environment': false,
			'local-environment': false,
			'sandbox-compute': false,
		});
	});

	it('keeps cloud coding agent slugs and rejects local-client / missing / malformed slugs', () => {
		const classify = (agent_collaborators?: Array<{ slug?: unknown }>) =>
			isCloudCodingAgentTask({ id: 't', state: 'idle', created_at: '2026-03-27T00:00:00Z', ...(agent_collaborators && { agent_collaborators }) } as unknown as AgentTask);

		expect({
			'copilot-developer': classify([{ slug: 'copilot-developer' }]),
			'copilot-swe-agent': classify([{ slug: 'copilot-swe-agent' }]),
			'copilot-developer-cli': classify([{ slug: 'copilot-developer-cli' }]),
			'vscode-chat': classify([{ slug: 'vscode-chat' }]),
			'jetbrains-chat': classify([{ slug: 'jetbrains-chat' }]),
			'missing-slug': classify([{}]),
			'null-slug': classify([{ slug: null }]),
			'no-collaborators': classify(undefined),
			'empty-collaborators': classify([]),
		}).toEqual({
			'copilot-developer': true,
			'copilot-swe-agent': true,
			'copilot-developer-cli': false,
			'vscode-chat': false,
			'jetbrains-chat': false,
			'missing-slug': false,
			'null-slug': false,
			'no-collaborators': false,
			'empty-collaborators': false,
		});
	});
});

describe('taskStateToChatSessionStatus', () => {
	it('maps each Task API lifecycle state to the right ChatSessionStatus', () => {
		const states: readonly AgentTaskState[] = ['queued', 'in_progress', 'idle', 'waiting_for_user', 'completed', 'failed', 'timed_out', 'cancelled'];
		const mapped = Object.fromEntries(states.map(state => [state, taskStateToChatSessionStatus(state)]));

		expect(mapped).toEqual({
			queued: vscode.ChatSessionStatus.InProgress,
			in_progress: vscode.ChatSessionStatus.InProgress,
			// Agent finished its turn / is waiting — must not look like active work.
			idle: vscode.ChatSessionStatus.Completed,
			waiting_for_user: vscode.ChatSessionStatus.NeedsInput,
			completed: vscode.ChatSessionStatus.Completed,
			failed: vscode.ChatSessionStatus.Failed,
			timed_out: vscode.ChatSessionStatus.Failed,
			cancelled: vscode.ChatSessionStatus.Failed,
		});
	});

	it('falls back to InProgress for an unknown/forward-compat state instead of returning undefined', () => {
		expect(taskStateToChatSessionStatus('some_new_server_state' as AgentTaskState)).toBe(vscode.ChatSessionStatus.InProgress);
	});
});

describe('isActiveTaskState / isFailedTaskState', () => {
	it('classifies each Task API lifecycle state and falls back to active for unknown states', () => {
		const states: readonly AgentTaskState[] = ['queued', 'in_progress', 'idle', 'waiting_for_user', 'completed', 'failed', 'timed_out', 'cancelled'];
		const active = Object.fromEntries(states.map(state => [state, isActiveTaskState(state)]));
		const failed = Object.fromEntries(states.map(state => [state, isFailedTaskState(state)]));

		expect({ active, failed }).toEqual({
			active: {
				queued: true,
				in_progress: true,
				idle: true,
				waiting_for_user: true,
				completed: false,
				failed: false,
				timed_out: false,
				cancelled: false,
			},
			failed: {
				queued: false,
				in_progress: false,
				idle: false,
				waiting_for_user: false,
				completed: false,
				failed: true,
				timed_out: true,
				cancelled: true,
			},
		});
	});

	it('treats an unknown/forward-compat state as active (never undefined) so the streamer keeps polling', () => {
		expect(isActiveTaskState('some_new_server_state' as AgentTaskState)).toBe(true);
		expect(isFailedTaskState('some_new_server_state' as AgentTaskState)).toBe(false);
	});
});

describe('parseRepoFromTaskUrl', () => {
	it('extracts owner and name from a task html_url', () => {
		expect(parseRepoFromTaskUrl('https://github.example.com/octocat/hello-world/agents/tasks/abc')).toEqual({ owner: 'octocat', name: 'hello-world', host: 'github.example.com' });
	});

	it('returns undefined for an unparseable URL', () => {
		expect(parseRepoFromTaskUrl('not-a-url')).toBeUndefined();
	});

	it('returns undefined when the path does not start with owner/repo', () => {
		expect(parseRepoFromTaskUrl('https://github.com/')).toBeUndefined();
	});

	it('returns undefined when the URL is undefined', () => {
		expect(parseRepoFromTaskUrl(undefined)).toBeUndefined();
	});
});
