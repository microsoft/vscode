/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostSavedChat } from '../../../../../platform/agentHost/common/agentHostSavedChat.js';
import { ChatOriginKind, MessageKind, TurnState } from '../../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ICopilotHomeService } from '../../../../../platform/environment/common/copilotHome.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../platform/extensions/common/extensions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IUserDataProfilesService, toUserDataProfile } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ILanguageModelChatMetadata, ILanguageModelsService } from '../../../../../workbench/contrib/chat/common/languageModels.js';
import { IChatPetService } from '../../../../../workbench/contrib/chat/browser/chatPetService.js';
import { IWorkbenchGitHubService } from '../../../../../workbench/services/github/common/githubService.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkingCopyHistoryEntry, IWorkingCopyHistoryService } from '../../../../../workbench/services/workingCopy/common/workingCopyHistory.js';
import { rankWrappedProjects, WrappedHistory } from '../../browser/wrappedHistory.js';
import { wrappedUsageStorageKey } from '../../browser/wrappedUsage.js';
import { recordWrappedUsage } from '../../common/wrapped.js';
import { wrappedEnabledSetting } from '../../common/wrappedConfiguration.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IExtensionService, IExtensionsStatus } from '../../../../services/extensions/common/extensions.js';
import { IRecentlyOpened, IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { IWorkspace, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IFileQuery, ISearchComplete, ISearchService } from '../../../../services/search/common/search.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';

suite('VS Code Wrapped history loading', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const workspaceStorageHome = URI.file('/workspaceStorage');
	const profile = toUserDataProfile('default', 'Default', URI.file('/user'), URI.file('/cache'));
	const environment = new class extends mock<IEnvironmentService>() { override workspaceStorageHome = workspaceStorageHome; };
	const profiles = new class extends mock<IUserDataProfilesService>() { override profiles = [profile]; };
	const startedAt = new Date(2026, 3, 10, 12).getTime();
	const progress = { report: (_count: number) => { } };
	const copilotHome = new class extends mock<ICopilotHomeService>() { override home = URI.file('/copilot'); };
	const gitHub = new class extends mock<IWorkbenchGitHubService>() {
		override async acquireDefaultAccountApiClient(): Promise<never> { throw new Error('Not signed in'); }
	};
	const chatPet = new class extends mock<IChatPetService>() {
		override enabled = constObservable(false);
		override unlockedAchievements = constObservable([]);
	};

	const languages = new class extends mock<ILanguageService>() {
		override guessLanguageIdByFilepathOrFirstLine(resource: URI) { return resource.path.endsWith('.ts') ? 'typescript' : 'plaintext'; }
		override getLanguageName(languageId: string) { return languageId === 'typescript' ? 'TypeScript' : null; }
	};
	function localHistory(saves: Record<string, number[]> = {}) {
		return new class extends mock<IWorkingCopyHistoryService>() {
			override async getAll() { return Object.keys(saves).map(path => URI.file(path)); }
			override async getEntries(resource: URI) {
				return saves[resource.path].map(timestamp => new class extends mock<IWorkingCopyHistoryEntry>() { override timestamp = timestamp; });
			}
		};
	}

	let current: { extensions: IExtensionDescription[]; recentFiles: string[]; recentFolders: string[]; workspaceFiles: string[]; openRepositories: string[]; commits: Record<string, { id: string; timestamp: number; insertions: number; deletions: number }[]> } = { extensions: [], recentFiles: [], recentFolders: [], workspaceFiles: [], openRepositories: [], commits: {} };
	let pendingGitStats: Promise<{ id: string; timestamp: number; insertions: number; deletions: number }[] | null> | undefined;
	let gitStatsRequested: DeferredPromise<void> | undefined;
	setup(() => {
		current = { extensions: [], recentFiles: [], recentFolders: [], workspaceFiles: [], openRepositories: [], commits: {} };
		pendingGitStats = undefined;
		gitStatsRequested = undefined;
	});
	const editors = new class extends mock<IEditorService>() { override activeTextEditorLanguageId = undefined; };
	const extensions = new class extends mock<IExtensionService>() {
		override get extensions() { return current.extensions; }
		override getExtensionsStatus() {
			return Object.fromEntries(current.extensions.map(extension => [extension.identifier.value, { activationTimes: {} } as IExtensionsStatus]));
		}
	};
	const workspaces = new class extends mock<IWorkspacesService>() {
		override async getRecentlyOpened(): Promise<IRecentlyOpened> { return { workspaces: current.recentFolders.map(path => ({ folderUri: URI.file(path) })), files: current.recentFiles.map(path => ({ fileUri: URI.file(path) })) }; }
	};

	const workspaceContext = new class extends mock<IWorkspaceContextService>() {
		override getWorkspace() { return { folders: current.workspaceFiles.length ? [{ uri: URI.file('/project') }] : [] } as unknown as IWorkspace; }
	};
	const search = new class extends mock<ISearchService>() {
		override async fileSearch(_query: IFileQuery): Promise<ISearchComplete> { return { results: current.workspaceFiles.map(path => ({ resource: URI.file(path) })), messages: [] }; }
	};

	const commands = new class extends mock<ICommandService>() {
		override async executeCommand<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
			if (id === 'git.api.getRepositories') {
				return current.openRepositories as R;
			}
			if (id === 'git.api.getAuthoredCommitStats') {
				gitStatsRequested?.complete();
				return (await pendingGitStats ?? current.commits[URI.parse(args[0] as string).path] ?? null) as R;
			}
			return undefined;
		}
	};

	function createHistory(agent = new class extends mock<IAgentHostService>() { }, chat = new class extends mock<IChatService>() {
		override async getLiveSessionItems() { return []; }
	}, languageModels: ILanguageModelsService = new class extends mock<ILanguageModelsService>() {
		override getLanguageModelIds() { return []; }
		override lookupLanguageModel(_id: string) { return undefined; }
	}, workingCopyHistory: IWorkingCopyHistoryService = localHistory(), storage = store.add(new InMemoryStorageService()), githubService: IWorkbenchGitHubService = gitHub) {
		const log = store.add(new NullLogService());
		const files = store.add(new FileService(log));
		store.add(files.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
		const configuration = new TestConfigurationService({ [wrappedEnabledSetting]: true });
		store.add(configuration.onDidChangeConfigurationEmitter);
		const history = store.add(new WrappedHistory(files, environment, profiles, agent, chat, copilotHome, log, githubService, chatPet, languageModels, workingCopyHistory, languages, storage, editors, extensions, workspaces, workspaceContext, search, commands, configuration));
		return { files, history, configuration };
	}

	test('reuses the collected snapshot until Refresh requests newer history', async () => {
		let scans = 0;
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems() {
				scans++;
				return [];
			}
		};
		const { files, history } = createHistory(undefined, chat);
		const first = await history.read(CancellationToken.None, progress);
		const root = joinPath(workspaceStorageHome, 'workspace', 'chatSessions');
		await files.writeFile(joinPath(root, 'new.json'), VSBuffer.fromString(JSON.stringify({
			version: 3, sessionId: 'new', creationDate: startedAt,
			requests: [{ requestId: 'turn', timestamp: startedAt, message: '', response: [] }],
		})));
		const cached = await history.read(CancellationToken.None, progress);
		const refreshed = await history.read(CancellationToken.None, progress, true);
		const reopened = await history.read(CancellationToken.None, progress);
		assert.deepStrictEqual({
			scans, reused: cached === first, refreshedReused: reopened === refreshed,
			turns: [first.snapshot.turns, cached.snapshot.turns, refreshed.snapshot.turns],
		}, { scans: 2, reused: true, refreshedReused: true, turns: [0, 0, 1] });
	});

	test('a new window reuses the recap saved by an earlier one without scanning again', async () => {
		let scans = 0;
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems() {
				scans++;
				return [];
			}
		};
		const storage = store.add(new InMemoryStorageService());
		const first = createHistory(undefined, chat, undefined, undefined, storage);
		await first.history.read(CancellationToken.None, progress);
		const root = joinPath(workspaceStorageHome, 'workspace', 'chatSessions');
		const second = createHistory(undefined, chat, undefined, undefined, storage);
		await second.files.writeFile(joinPath(root, 'new.json'), VSBuffer.fromString(JSON.stringify({
			version: 3, sessionId: 'new', creationDate: startedAt,
			requests: [{ requestId: 'turn', timestamp: startedAt, message: '', response: [] }],
		})));
		const restored = await second.history.read(CancellationToken.None, progress);
		const refreshed = await second.history.read(CancellationToken.None, progress, true);
		const third = await createHistory(undefined, chat, undefined, undefined, storage).history.read(CancellationToken.None, progress);
		assert.deepStrictEqual({ scans, turns: [restored.snapshot.turns, refreshed.snapshot.turns, third.snapshot.turns] }, { scans: 2, turns: [0, 1, 1] });
	});

	test('opening and closing Wrapped shares the first scan without cancelling it', async () => {
		const reached = new DeferredPromise<void>();
		const released = new DeferredPromise<[]>();
		let scans = 0;
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems() {
				scans++;
				reached.complete();
				return released.p;
			}
		};
		const { history } = createHistory(undefined, chat);
		const firstOpen = history.read(CancellationToken.None, progress);
		await reached.p;
		const cancellation = store.add(new CancellationTokenSource());
		const cancelled = history.read(cancellation.token, progress);
		const foregroundProgress: number[] = [];
		const foreground = history.read(CancellationToken.None, { report: count => foregroundProgress.push(count) });
		cancellation.cancel();
		await assert.rejects(cancelled, /Canceled/);
		await released.complete([]);
		const [backgroundResult, foregroundResult] = await Promise.all([firstOpen, foreground]);
		assert.deepStrictEqual({
			scans, shared: backgroundResult === foregroundResult,
			cached: await history.read(CancellationToken.None, progress) === backgroundResult,
			progressReported: foregroundProgress.length > 0,
		}, { scans: 1, shared: true, cached: true, progressReported: true });
	});

	test('disabling Wrapped cancels a shared refresh and prevents further reads until re-enabled', async () => {
		const reached = new DeferredPromise<void>();
		const released = new DeferredPromise<[]>();
		let scans = 0;
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems() {
				if (++scans === 2) {
					await reached.complete();
					return released.p;
				}
				return [];
			}
		};
		const { history, configuration } = createHistory(undefined, chat);
		const cached = await history.read(CancellationToken.None, progress);
		const refresh = history.read(CancellationToken.None, progress, true);
		await reached.p;
		await configuration.setUserConfiguration(wrappedEnabledSetting, false);
		configuration.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([wrappedEnabledSetting]),
			change: { keys: [wrappedEnabledSetting], overrides: [] },
			affectsConfiguration: key => key === wrappedEnabledSetting,
		});

		await Promise.all([
			assert.rejects(refresh, CancellationError),
			assert.rejects(history.read(CancellationToken.None, progress), CancellationError),
		]);
		await released.complete([]);
		await configuration.setUserConfiguration(wrappedEnabledSetting, true);
		const reopened = await history.read(CancellationToken.None, progress);
		const refreshed = await history.read(CancellationToken.None, progress, true);

		assert.deepStrictEqual({ scans, cachePreserved: reopened === cached, refreshSucceeded: refreshed !== cached },
			{ scans: 3, cachePreserved: true, refreshSucceeded: true });
	});

	test('a failed refresh preserves the last snapshot and can be retried', async () => {
		let fail = false;
		const workingCopyHistory = new class extends mock<IWorkingCopyHistoryService>() {
			override async getAll() {
				if (fail) {
					throw new CancellationError();
				}
				return [];
			}
		};
		const { history } = createHistory(undefined, undefined, undefined, workingCopyHistory);
		const first = await history.read(CancellationToken.None, progress);
		fail = true;
		await assert.rejects(history.read(CancellationToken.None, progress, true), /Canceled/);
		const cached = await history.read(CancellationToken.None, progress);
		fail = false;
		const retried = await history.read(CancellationToken.None, progress, true);
		assert.deepStrictEqual({ preserved: cached === first, refreshed: retried !== first }, { preserved: true, refreshed: true });
	});

	test('disposing the history service cancels its shared scan', async () => {
		const reached = new DeferredPromise<void>();
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems(): Promise<never> {
				reached.complete();
				return new Promise(() => { });
			}
		};
		const { history } = createHistory(undefined, chat);
		const reading = history.read(CancellationToken.None, progress);
		await reached.p;
		history.dispose();
		await assert.rejects(reading, /Canceled/);
	});

	test('preserves readable records when a parsed record or the live catalog fails', async () => {
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems(): Promise<never> { throw new Error('Unavailable'); }
		};
		const { files, history } = createHistory(undefined, chat);
		const session = { version: 3, sessionId: 'good', creationDate: startedAt, requests: [{ requestId: 'turn', timestamp: startedAt, message: '', response: [] }] };
		const root = joinPath(workspaceStorageHome, 'workspace', 'chatSessions');
		await files.writeFile(joinPath(root, 'good.json'), VSBuffer.fromString(JSON.stringify(session)));
		await files.writeFile(joinPath(root, 'bad.json'), VSBuffer.fromString(JSON.stringify({ ...session, sessionId: 'bad', requests: [{ ...session.requests[0], response: 7 }] })));
		const result = await history.read(CancellationToken.None, progress);
		assert.deepStrictEqual({ turns: result.snapshot.turns, failed: result.failedRecords, unavailable: result.unavailableSources }, {
			turns: 1, failed: 1, unavailable: ['Live local editor chats', 'Local agent harness history'],
		});
	});

	test('reads every advertised saved chat, including archives, but excludes continued copies', async () => {
		const session = URI.parse('claude:/session');
		const requested: string[] = [];
		const agent = new class extends mock<IAgentHostService>() {
			override async listSessions() {
				return [{ session, startTime: startedAt, modifiedTime: startedAt, provider: 'claude', chats: ['main', 'archive', 'continued', 'unavailable'].map(id => ({
					chat: URI.parse(`claude:/${id}`), kind: 'peer' as const,
				})) }];
			}
			override async readSavedChat(_session: URI, chat: URI): Promise<IAgentHostSavedChat> {
				requested.push(chat.path);
				if (chat.path === '/unavailable') {
					throw new Error('Unavailable');
				}
				return {
					session, chat, provider: 'claude', identity: chat.path, title: 'Private title', workspace: { kind: 'none' },
					availability: chat.path === '/continued' ? { kind: 'continued', destination: session } : chat.path === '/archive' ? { kind: 'archived' } : { kind: 'available' },
					turns: [{ id: 'turn', startedAt: new Date(startedAt).toISOString(), duration: 100, message: { text: 'Private prompt', origin: { kind: MessageKind.User } }, responseParts: [], usage: undefined, state: TurnState.Complete }],
				};
			}
		};
		const { history } = createHistory(agent);
		const result = await history.read(CancellationToken.None, progress);
		assert.deepStrictEqual({ requested, sessions: result.snapshot.sessions, turns: result.snapshot.turns, unavailable: result.unavailableSources }, {
			requested: ['/main', '/archive', '/continued', '/unavailable'], sessions: 1, turns: 2, unavailable: ['Claude'],
		});
	});

	test('names exact catalog models and provider matches without guessing unknown or ambiguous models', async () => {
		const model = (vendor: string, id: string, name: string): ILanguageModelChatMetadata => ({
			vendor, id, name, family: id, version: '', extension: new ExtensionIdentifier('test.models'),
			maxInputTokens: 100, maxOutputTokens: 100, isDefaultForLocation: {},
		});
		const catalogue = new Map([
			['copilot/editor-model', model('copilot', 'editor-model', 'Editor Model')],
			['copilot/catalog-model', model('copilot', 'catalog-model', 'Catalog Model')],
			['agent-host-copilot:picker-only', model('agent-host-copilot', 'picker-only', 'Picker Model')],
			['agent-host-copilotcli:gpt-6.1-sol', model('agent-host-copilotcli', 'gpt-6.1-sol', 'gpt-6.1-sol')],
			['agent-host-copilotcli:gpt-6-luna', model('agent-host-copilotcli', 'gpt-6-luna', 'GPT-6 Luna (Preview)')],
			['agent-host-copilotcli:reported-4.6', model('agent-host-copilotcli', 'reported-4.6', 'Copilot Model')],
			['agent-host-claude:reported-4.6', model('agent-host-claude', 'reported-4.6', 'Claude Model')],
			['copilot/ambiguous-a', model('copilot', 'ambiguous', 'One')],
			['copilot/ambiguous-b', model('copilot', 'ambiguous', 'Two')],
			['other/unknown', model('other', 'unknown', 'Wrong Provider')],
		]);
		const languageModels = new class extends mock<ILanguageModelsService>() {
			override getLanguageModelIds() { return [...catalogue.keys()]; }
			override lookupLanguageModel(id: string) { return catalogue.get(id); }
		};
		const { files, history } = createHistory(undefined, undefined, languageModels);
		const session = { version: 3, sessionId: 'editor', creationDate: startedAt, requests: ['copilot/editor-model', 'copilot/gemini-3.8-flash', 'other/gemini-3.8-flash'].map((modelId, index) => ({ requestId: `turn-${index}`, timestamp: startedAt, message: '', response: [], modelId })) };
		await files.writeFile(joinPath(workspaceStorageHome, 'workspace', 'chatSessions', 'editor.json'), VSBuffer.fromString(JSON.stringify(session)));
		const events = ['reported-4-6', 'catalog-model', 'ambiguous', 'unknown', 'claude-opus-5.5', 'gpt-5.6-luna', 'gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.1-terra', 'picker-only', 'gpt-6.2-astra', 'grok-4.6'].flatMap((model, index) => [
			{ type: 'user.message', timestamp: new Date(startedAt).toISOString(), data: { interactionId: String(index) } },
			{ type: 'assistant.message', data: { model } },
		]).map(event => JSON.stringify(event)).join('\n');
		await files.writeFile(joinPath(copilotHome.home, 'session-state', 'test', 'events.jsonl'), VSBuffer.fromString(events));
		const { snapshot } = await history.read(CancellationToken.None, progress);
		assert.deepStrictEqual(snapshot.models, [
			{ id: 'ambiguous', attribution: 'reported', count: 1 },
			{ id: 'catalog-model', attribution: 'reported', count: 1, displayName: 'Catalog Model' },
			{ id: 'claude-opus-5.5', attribution: 'reported', count: 1, displayName: 'Claude Opus 5.5' },
			{ id: 'copilot/editor-model', attribution: 'selected', count: 1, displayName: 'Editor Model' },
			{ id: 'copilot/gemini-3.8-flash', attribution: 'selected', count: 1, displayName: 'Gemini 3.8 Flash' },
			{ id: 'gpt-5.6-luna', attribution: 'reported', count: 1, displayName: 'GPT-5.6 Luna' },
			{ id: 'gpt-6-luna', attribution: 'reported', count: 1, displayName: 'GPT-6 Luna (Preview)' },
			{ id: 'gpt-6.1-sol', attribution: 'reported', count: 1, displayName: 'GPT-6.1 Sol' },
			{ id: 'gpt-6.1-terra', attribution: 'reported', count: 1, displayName: 'GPT-6.1 Terra' },
			{ id: 'gpt-6.2-astra', attribution: 'reported', count: 1, displayName: 'GPT-6.2 Astra' },
			{ id: 'grok-4.6', attribution: 'reported', count: 1, displayName: 'Grok 4.6' },
			{ id: 'other/gemini-3.8-flash', attribution: 'selected', count: 1 },
			{ id: 'picker-only', attribution: 'reported', count: 1, displayName: 'Picker Model' },
			{ id: 'reported-4-6', attribution: 'reported', count: 1, displayName: 'Copilot Model' },
			{ id: 'unknown', attribution: 'reported', count: 1 },
		]);
	});

	test('uses saved fork ancestry instead of counting the inherited Copilot event log again', async () => {
		const session = URI.parse('copilotcli:/fork');
		const chat = URI.parse('copilotcli:/fork/chat');
		const origin = { kind: ChatOriginKind.Fork as const, chat: URI.parse('copilotcli:/source').toString(), turnId: 'inherited' };
		const makeTurn = (id: string) => ({
			id, startedAt: new Date(startedAt).toISOString(), duration: 100,
			message: { text: 'Not used by the recap', origin: { kind: MessageKind.User } },
			responseParts: [], usage: undefined, state: TurnState.Complete,
		});
		const agent = new class extends mock<IAgentHostService>() {
			override async listSessions() {
				return [{
					session, startTime: startedAt, modifiedTime: startedAt, provider: 'copilotcli',
					chats: [{ chat, kind: 'default' as const, origin }],
				}];
			}
			override async readSavedChat(): Promise<IAgentHostSavedChat> {
				return {
					session, chat, provider: 'copilotcli', identity: 'fork', title: 'Fork', workspace: { kind: 'none' },
					origin, availability: { kind: 'available' }, turns: [makeTurn('inherited'), makeTurn('new')],
				};
			}
		};
		const { files, history } = createHistory(agent);
		const events = [
			{ type: 'user.message', timestamp: new Date(startedAt).toISOString(), data: { interactionId: 'inherited', source: 'user' } },
			{ type: 'session.usage_record', timestamp: new Date(startedAt).toISOString(), data: { interactionId: 'inherited', usage: { model: 'copied-model', inputTokens: 100 } } },
			{ type: 'assistant.turn_end', timestamp: new Date(startedAt + 100).toISOString(), data: { interactionId: 'inherited' } },
			{ type: 'user.message', timestamp: new Date(startedAt + 200).toISOString(), data: { interactionId: 'new', source: 'user' } },
			{ type: 'session.usage_record', timestamp: new Date(startedAt + 200).toISOString(), data: { interactionId: 'new', usage: { model: 'new-model', inputTokens: 10 } } },
			{ type: 'assistant.turn_end', timestamp: new Date(startedAt + 300).toISOString(), data: { interactionId: 'new' } },
		].map(event => JSON.stringify(event)).join('\n');
		await files.writeFile(joinPath(copilotHome.home, 'session-state', 'fork', 'events.jsonl'), VSBuffer.fromString(events));

		const { snapshot } = await history.read(CancellationToken.None, progress);
		assert.deepStrictEqual({ turns: snapshot.turns, tokens: snapshot.inputTokens, models: snapshot.models.map(model => model.id) }, {
			turns: 1, tokens: 10, models: ['new-model'],
		});
	});

	test('cancels a pending live-history read instead of waiting for that service', async () => {
		const reached = new DeferredPromise<void>();
		const chat = new class extends mock<IChatService>() {
			override async getLiveSessionItems(): Promise<never> {
				reached.complete();
				return new Promise(() => { });
			}
		};
		const { history } = createHistory(undefined, chat);
		const cancellation = store.add(new CancellationTokenSource());
		const reading = history.read(cancellation.token, progress);
		await reached.p;
		cancellation.cancel();
		await assert.rejects(reading, /Canceled/);
	});

	test('summarizes Local History saves without exposing file names', async () => {
		const now = Date.now();
		const lastYear = new Date(new Date(now).getFullYear() - 1, 5, 1).getTime();
		const storage = store.add(new InMemoryStorageService());
		const usage = recordWrappedUsage(undefined, startedAt, { minutes: 5, extensions: [{ id: 'a.b', name: 'AB' }] });
		storage.store(wrappedUsageStorageKey(2026), JSON.stringify(usage), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const { history } = createHistory(undefined, undefined, undefined, localHistory({
			'/project/a.ts': [now - 2000, now - 1000],
			'/project/b.ts': [now - 3000],
			'/project/notes.txt': [now - 4000],
			'/project/old.ts': [lastYear],
		}), storage);
		const { editor } = (await history.read(CancellationToken.None, progress)).snapshot;
		assert.deepStrictEqual({ saves: editor?.saves, files: editor?.files, languages: editor?.languages, usage: editor?.usage }, {
			saves: 4, files: 3, languages: [{ name: 'TypeScript', count: 2 }],
			usage: { since: startedAt, languages: [], extensions: [{ name: 'AB', count: 1 }] },
		});
	});

	test('shows active extensions and recent languages before anything is tracked', async () => {
		current = {
			extensions: [{ identifier: new ExtensionIdentifier('vscode.git'), name: 'git', displayName: 'Git', isBuiltin: true } as IExtensionDescription],
			recentFiles: ['/project/a.ts', '/project/b.ts', '/project/notes.txt'],
			recentFolders: [],
			workspaceFiles: [],
			openRepositories: [],
			commits: {},
		};
		const { editor } = (await createHistory().history.read(CancellationToken.None, progress)).snapshot;
		assert.deepStrictEqual({ usage: editor?.usage && { ...editor.usage, since: undefined }, recentLanguages: editor?.recentLanguages, source: editor?.recentLanguagesSource }, {
			usage: { since: undefined, languages: [], extensions: [{ name: 'Git', count: 1 }] },
			recentLanguages: [{ name: 'TypeScript', count: 2 }], source: 'recent',
		});
	});

	test('ranks languages from workspace files when no file was ever opened', async () => {
		current = { ...current, workspaceFiles: ['/project/a.ts', '/project/readme.txt'] };
		const { editor } = (await createHistory().history.read(CancellationToken.None, progress)).snapshot;
		assert.deepStrictEqual({ recentLanguages: editor?.recentLanguages, source: editor?.recentLanguagesSource }, { recentLanguages: [{ name: 'TypeScript', count: 1 }], source: 'workspace' });
	});

	test('reads commits from recently opened folders that are not open in this window', async () => {
		const now = Date.now();
		const commit = { id: 'c1', timestamp: now - 1000, insertions: 12, deletions: 3 };
		current = { ...current, recentFolders: ['/code/app', '/code/plain'], commits: { '/code/app': [commit] } };
		const { editor } = (await createHistory().history.read(CancellationToken.None, progress)).snapshot;
		assert.deepStrictEqual({ commits: editor?.git?.commits, insertions: editor?.git?.insertions, projects: editor?.projects?.map(project => project.name) }, { commits: 1, insertions: 12, projects: ['app'] });
	});

	test('parses serialized URIs returned for open Git repositories', async () => {
		const root = URI.file('/code/open');
		const commit = { id: 'open-commit', timestamp: Date.now() - 1000, insertions: 12, deletions: 3 };
		current = { ...current, openRepositories: [root.toString()], commits: { [root.path]: [commit] } };
		const { editor } = (await createHistory().history.read(CancellationToken.None, progress)).snapshot;
		assert.deepStrictEqual({ commits: editor?.git?.commits, projects: editor?.projects?.map(project => project.name) }, { commits: 1, projects: ['open'] });
	});

	test('cancels a pending Git stats request with the shared history scan', async () => {
		const reached = new DeferredPromise<void>();
		gitStatsRequested = reached;
		pendingGitStats = new Promise(() => { });
		current = { ...current, openRepositories: [URI.file('/code/open').toString()] };
		const { history } = createHistory();
		const cancellation = store.add(new CancellationTokenSource());
		const reading = history.read(cancellation.token, progress);
		await reached.p;
		cancellation.cancel();
		await assert.rejects(reading, /Canceled/);
	});

	test('shows the local recap when optional GitHub enrichment does not respond', async () => {
		const reached = new DeferredPromise<void>();
		const slowGitHub = new class extends mock<IWorkbenchGitHubService>() {
			override acquireDefaultAccountApiClient(): Promise<never> {
				reached.complete();
				return new Promise(() => { });
			}
		};
		const { history } = createHistory(undefined, undefined, undefined, undefined, undefined, slowGitHub);
		const reading = history.read(CancellationToken.None, progress);
		await reached.p;
		const result = await reading;
		assert.deepStrictEqual({ turns: result.snapshot.turns, github: result.github }, { turns: 0, github: undefined });
	});

	test('ranks projects by active days in the innermost folder, combining folders with the same name', () => {
		const folders = [URI.file('/code/app'), URI.file('/code/app/packages/ui'), URI.file('/worktrees/app'), URI.file('/code/idle')];
		assert.deepStrictEqual(rankWrappedProjects(folders, [
			{ resource: URI.file('/code/app/src/a.ts'), days: new Set([1, 2]) },
			{ resource: URI.file('/worktrees/app/b.ts'), days: new Set([2, 3]) },
			{ resource: URI.file('/code/app/packages/ui/c.ts'), days: new Set([4]) },
			{ resource: URI.file('/elsewhere/d.ts'), days: new Set([5]) },
		]), [{ name: 'app', count: 3 }, { name: 'ui', count: 1 }]);
	});
});