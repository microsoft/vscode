/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, raceCancellationError, raceTimeout } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource, cancelOnDispose } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename, extUriBiasedIgnorePathCase, getComparisonKey, joinPath } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { AgentSession } from '../../../../platform/agentHost/common/agent.js';
import { LOCAL_AGENT_HOST_SCHEME_PREFIX } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isCopilotAgentHostProvider } from '../../../../platform/agentHost/common/agentHostSessionType.js';
import { IAgentHostService } from '../../../../platform/agentHost/common/agentService.js';
import { ChatOriginKind } from '../../../../platform/agentHost/common/state/protocol/channels-chat/state.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ICopilotHomeService } from '../../../../platform/environment/common/copilotHome.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IProgress } from '../../../../platform/progress/common/progress.js';
import { IUserDataProfilesService } from '../../../../platform/userDataProfile/common/userDataProfile.js';
import { IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { AUTO_RAW_MODEL_ID, COPILOT_VENDOR_ID, ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';
import { readRetainedChatHistory } from '../../../../workbench/contrib/chat/common/model/retainedChatHistory.js';
import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { buildLocalSessionStateUri, COPILOT_CLI_AGENT_PROVIDER } from '../../../../workbench/contrib/chat/browser/copilotCliEventsUri.js';
import { IGitHubAccountClient } from '../../../../platform/github/common/account/account.js';
import { IWorkbenchGitHubService } from '../../../../workbench/services/github/common/githubService.js';
import { localHistoryToUnwrapped, agentHistoryToUnwrapped, copilotEventsToUnwrapped, agentHarness, copilotWorkspaceProject } from '../common/unwrappedSources.js';
import { IChatPetService } from '../../../../workbench/contrib/chat/browser/chatPetService.js';
import { chatPetAchievements } from '../../../../workbench/contrib/chat/browser/chatPetAchievements.js';
import { aggregateCommits, aggregateEditorActivity, aggregateUnwrapped, IUnwrappedBlobby, IUnwrappedCommit, IUnwrappedGitActivity, IUnwrappedEditorSave, IUnwrappedEditorSnapshot, IUnwrappedEditorUsage, IUnwrappedGitHub, IUnwrappedSnapshot, IUnwrappedRanking, IUnwrappedTurn, rankUnwrappedExtensions, rankUnwrappedUsage, recordUnwrappedUsage } from '../common/unwrapped.js';
import { affectsUnwrappedEnabled, isUnwrappedEnabled } from '../common/unwrappedConfiguration.js';
import { IWorkingCopyHistoryEntry, IWorkingCopyHistoryService, MAX_PARALLEL_HISTORY_IO_OPS } from '../../../../workbench/services/workingCopy/common/workingCopyHistory.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { PLAINTEXT_LANGUAGE_ID } from '../../../../editor/common/languages/modesRegistry.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { readUnwrappedUsage, sampleUnwrappedUsage } from './unwrappedUsage.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { isRecentFile, isRecentFolder, IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ISearchService, QueryType } from '../../../services/search/common/search.js';
import { URI } from '../../../../base/common/uri.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';

// Copilot's current catalog can omit models that still appear in retained history.
const historicalCopilotModelNames = new Map([
	['claude-fable-5.2', 'Fable 5.2'],
	['claude-haiku-3.5', 'Claude Haiku 3.5'],
	['claude-haiku-4.5', 'Claude Haiku 4.5'],
	['claude-haiku-4.6', 'Claude Haiku 4.6'],
	['claude-haiku-5.5', 'Claude Haiku 5.5'],
	['claude-opus-4', 'Claude Opus 4'],
	['claude-opus-4.5', 'Claude Opus 4.5'],
	['claude-opus-4.6', 'Claude Opus 4.6'],
	['claude-opus-4.6-1m', 'Claude Opus 4.6 (1M)'],
	['claude-opus-4.8', 'Claude Opus 4.8'],
	['claude-opus-5', 'Claude Opus 5'],
	['claude-opus-5.5', 'Claude Opus 5.5'],
	['claude-sonnet-3.5', 'Claude Sonnet 3.5'],
	['claude-sonnet-4.5', 'Claude Sonnet 4.5'],
	['claude-sonnet-4.6', 'Claude Sonnet 4.6'],
	['claude-sonnet-5', 'Claude Sonnet 5'],
	['claude-sonnet-5.5', 'Claude Sonnet 5.5'],
	['claude-sonnet-5.5-fast', 'Claude Sonnet 5.5 (fast mode)'],
	['deepseek-v4-pro', 'DeepSeek V4 Pro'],
	['gemini-3.1-pro', 'Gemini 3.1 Pro'],
	['gemini-3.8-flash', 'Gemini 3.8 Flash'],
	['gemini-4-carbon', 'Gemini 4 Carbon'],
	['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
	['gemini-4-neon', 'Gemini 4 Neon'],
	['gpt-4o', 'GPT-4o'],
	['gpt-4o-mini', 'GPT-4o mini'],
	['gpt-5', 'GPT-5'],
	['gpt-5-mini', 'GPT-5 mini'],
	['gpt-5.3-codex', 'GPT-5.3-Codex'],
	['gpt-5.4-mini', 'GPT-5.4 mini'],
	['gpt-5.5', 'GPT-5.5'],
	['gpt-5.6-luna', 'GPT-5.6 Luna'],
	['gpt-5.6-sol', 'GPT-5.6 Sol'],
	['gpt-5.6-terra', 'GPT-5.6 Terra'],
	['gpt-6-astra', 'GPT-6 Astra'],
	['gpt-6-luna', 'GPT-6 Luna'],
	['gpt-6-sol', 'GPT-6 Sol'],
	['gpt-6.1-sol', 'GPT-6.1 Sol'],
	['gpt-6.1-terra', 'GPT-6.1 Terra'],
	['gpt-6.2-astra', 'GPT-6.2 Astra'],
	['gpt-6.2-sol', 'GPT-6.2 Sol'],
	['grok-4', 'Grok 4'],
	['grok-4.5', 'Grok 4.5'],
	['grok-4.6', 'Grok 4.6'],
	['grok-code-fast-1', 'Grok Code Fast 1'],
	['mai-code-2', 'MAI Code 2'],
	['mai-code-2-flash', 'MAI Code 2 Flash'],
]);

function isCopilotModelVendor(vendor: string): boolean {
	return vendor === COPILOT_VENDOR_ID || (vendor.startsWith(LOCAL_AGENT_HOST_SCHEME_PREFIX) && isCopilotAgentHostProvider(vendor.slice(LOCAL_AGENT_HOST_SCHEME_PREFIX.length)));
}

export interface IUnwrappedHistory {
	readonly snapshot: IUnwrappedSnapshot;
	/** Present only when a GitHub account is signed in and reachable. */
	readonly github: IUnwrappedGitHub | undefined;
	/** Blobby accessory progress, including when the pet is turned off. */
	readonly blobby: IUnwrappedBlobby;
	readonly sources: readonly string[];
	readonly failedRecords: number;
	readonly unavailableSources: readonly string[];
}

const unwrappedYear = 2026;
const unwrappedRecapStorageKey = 'unwrapped.recap';
/** Bump when {@link IUnwrappedHistory} changes shape so older recaps are gathered again. */
const unwrappedRecapStorageVersion = 4;

/** Caps how many folders are asked for commits, since every one spawns git processes. */
const MAX_GIT_ROOTS = 20;
const GITHUB_LOOKUP_TIMEOUT = 3000;

interface IUnwrappedFolderActivity {
	readonly resource: URI;
	/** Local midnights of the recap-year days with activity in {@link resource}. */
	readonly days: ReadonlySet<number>;
}

function localMidnight(timestamp: number): number {
	const date = new Date(timestamp);
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Ranks folders by distinct days with activity inside them. Activity counts toward the innermost containing folder,
 * and folders with the same name, such as clones and worktrees, are combined.
 */
export function rankUnwrappedProjects(folders: readonly URI[], activity: readonly IUnwrappedFolderActivity[]): IUnwrappedRanking[] {
	const byName = new Map<string, Set<number>>();
	for (const { resource, days } of activity) {
		if (!days.size) {
			continue;
		}
		let owner: URI | undefined;
		for (const folder of folders) {
			if (extUriBiasedIgnorePathCase.isEqualOrParent(resource, folder) && (!owner || folder.path.length > owner.path.length)) {
				owner = folder;
			}
		}
		const name = owner && basename(owner);
		if (!name) {
			continue;
		}
		const set = byName.get(name) ?? new Set<number>();
		days.forEach(day => set.add(day));
		byName.set(name, set);
	}
	return [...byName].map(([name, days]) => ({ name, count: days.size })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

interface IStoredUnwrappedHistory {
	readonly version: number;
	readonly history: IUnwrappedHistory;
}

export const IUnwrappedHistoryService = createDecorator<IUnwrappedHistoryService>('unwrappedHistoryService');

export interface IUnwrappedHistoryService {
	readonly _serviceBrand: undefined;
	/** Reuses the last recap, kept across reloads, unless a refresh is requested. Concurrent readers share one scan. */
	read(token: CancellationToken, progress: IProgress<number>, refresh?: boolean): Promise<IUnwrappedHistory>;
}

/** Reads local metadata only; no provider session is restored to produce a recap. */
export class UnwrappedHistory extends Disposable implements IUnwrappedHistoryService {
	declare readonly _serviceBrand: undefined;

	private cached: IUnwrappedHistory | undefined;
	private pending: { source: CancellationTokenSource; promise: Promise<IUnwrappedHistory>; readers: number } | undefined;
	private progressCount = 0;
	private readonly disposeToken = cancelOnDispose(this._store);
	private readonly scanProgress = this._register(new Emitter<number>());

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IUserDataProfilesService private readonly profilesService: IUserDataProfilesService,
		@IAgentHostService private readonly agentHostService: IAgentHostService,
		@IChatService private readonly chatService: IChatService,
		@ICopilotHomeService private readonly copilotHomeService: ICopilotHomeService,
		@ILogService private readonly logService: ILogService,
		@IWorkbenchGitHubService private readonly gitHubService: IWorkbenchGitHubService,
		@IChatPetService private readonly chatPetService: IChatPetService,
		@ILanguageModelsService private readonly languageModels: ILanguageModelsService,
		@IWorkingCopyHistoryService private readonly workingCopyHistoryService: IWorkingCopyHistoryService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IStorageService private readonly storageService: IStorageService,
		@IEditorService private readonly editorService: IEditorService,
		@IExtensionService private readonly extensionService: IExtensionService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ISearchService private readonly searchService: ISearchService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (affectsUnwrappedEnabled(event) && !isUnwrappedEnabled(this.configurationService)) {
				this.pending?.source.cancel();
			}
		}));
	}

	async read(token: CancellationToken, progress: IProgress<number>, refresh = false): Promise<IUnwrappedHistory> {
		if (token.isCancellationRequested || this.disposeToken.isCancellationRequested || !isUnwrappedEnabled(this.configurationService)) {
			throw new CancellationError();
		}
		if (!refresh) {
			this.cached ??= this.restore();
			if (this.cached) {
				return this.cached;
			}
		}
		if (!this.pending || this.pending.source.token.isCancellationRequested) {
			const source = new CancellationTokenSource(this.disposeToken);
			this.progressCount = 0;
			const promise = this.scan(source.token).finally(() => {
				if (this.pending?.source === source) {
					this.pending = undefined;
					this.progressCount = 0;
				}
				source.dispose();
			});
			this.pending = { source, promise, readers: 0 };
		}
		const pending = this.pending;
		const { promise } = pending;
		pending.readers++;
		const listener = this.scanProgress.event(count => progress.report(count));
		try {
			progress.report(this.progressCount);
			return await raceCancellationError(promise, token);
		} finally {
			listener.dispose();
			pending.readers--;
			if (pending.readers === 0 && this.pending === pending) {
				pending.source.cancel();
			}
		}
	}

	private async scan(token: CancellationToken): Promise<IUnwrappedHistory> {
		const result = await this.readHistory(token, {
			report: count => {
				if (!token.isCancellationRequested) {
					this.progressCount = count;
					this.scanProgress.fire(count);
				}
			},
		});
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		this.cached = result;
		this.persist(result);
		return result;
	}

	/** Restores the last recap gathered on this profile, so reopening or reloading does not scan again. */
	private restore(): IUnwrappedHistory | undefined {
		const raw = this.storageService.get(unwrappedRecapStorageKey, StorageScope.PROFILE)
			?? this.storageService.get('wrapped.recap', StorageScope.PROFILE);
		if (!raw) {
			return undefined;
		}
		try {
			const stored: IStoredUnwrappedHistory = JSON.parse(raw);
			if (stored.version !== unwrappedRecapStorageVersion || stored.history?.snapshot?.year !== unwrappedYear) {
				return undefined;
			}
			// Pet state can change at any time, so it is always read live.
			return { ...stored.history, blobby: this.readBlobby() };
		} catch {
			return undefined;
		}
	}

	private persist(history: IUnwrappedHistory): void {
		const stored: IStoredUnwrappedHistory = { version: unwrappedRecapStorageVersion, history };
		this.storageService.store(unwrappedRecapStorageKey, JSON.stringify(stored), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private async readHistory(token: CancellationToken, progress: IProgress<number>): Promise<IUnwrappedHistory> {
		const asOf = Date.now();
		const year = unwrappedYear;
		const gitHub = this.readGitHubWithTimeout(year, token);
		const turns = new Map<string, IUnwrappedTurn>();
		const sources = new Set<string>();
		const unavailableSources = new Set<string>();
		let failedRecords = 0;
		const failed = (error: unknown) => {
			if (isCancellationError(error)) {
				throw error;
			}
			failedRecords++;
			this.logService.warn('[Unwrapped] A retained chat record or store could not be read.');
		};
		const add = (records: readonly IUnwrappedTurn[], overwrite: boolean) => {
			for (const record of records) {
				const key = JSON.stringify([record.session, record.id]);
				const previous = turns.get(key);
				if (!previous || overwrite || !previous.tokens?.length && record.tokens?.length) {
					turns.set(key, record);
				}
			}
			progress.report(turns.size);
		};
		if (this.environmentService.workspaceStorageHome.scheme === Schemas.file) {
			for await (const data of readRetainedChatHistory(this.fileService, this.environmentService, this.profilesService, token, failed)) {
				try {
					add(localHistoryToUnwrapped(data), false);
				} catch (error) {
					failed(error);
				}
			}
			sources.add(localize('unwrapped.source.editor', "Retained editor chat history"));
			try {
				for (const item of await raceCancellationError(this.chatService.getLiveSessionItems(), token)) {
					try {
						const model = LocalChatSessionUri.isLocalSession(item.sessionResource) ? this.chatService.getSession(item.sessionResource) : undefined;
						if (model) {
							add(localHistoryToUnwrapped(model.toJSON()), true);
						}
					} catch (error) {
						failed(error);
					}
				}
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				unavailableSources.add(localize('unwrapped.source.live', "Live local editor chats"));
				this.logService.warn('[Unwrapped] Live local editor chats could not be read.');
			}
		}
		const copilotSessions = new Set<string>();
		let savedSessions: Awaited<ReturnType<IAgentHostService['listSessions']>> | undefined;
		if (this.agentHostService.readSavedChat) {
			try {
				savedSessions = await raceCancellationError(this.agentHostService.listSessions(), token);
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				unavailableSources.add(localize('unwrapped.source.localAgents', "Local agent harness history"));
				this.logService.warn('[Unwrapped] The local provider catalog could not be read.');
			}
		} else {
			unavailableSources.add(localize('unwrapped.source.localAgents', "Local agent harness history"));
		}
		const forkedCopilotSessions = new Map<string, string[]>();
		for (const session of savedSessions ?? []) {
			if (session.provider !== COPILOT_CLI_AGENT_PROVIDER) {
				continue;
			}
			const forkTurnIds = session.chats?.flatMap(chat => chat.origin?.kind === ChatOriginKind.Fork ? [chat.origin.turnId] : []) ?? [];
			if (forkTurnIds.length) {
				forkedCopilotSessions.set(AgentSession.id(session.session), forkTurnIds);
			}
		}
		if (this.copilotHomeService.home.scheme === Schemas.file) {
			try {
				const stateDir = await raceCancellationError(this.fileService.resolve(buildLocalSessionStateUri(this.copilotHomeService.home)), token);
				for (const child of stateDir.children ?? []) {
					if (!child.isDirectory) {
						continue;
					}
					let content: string;
					try {
						content = (await raceCancellationError(this.fileService.readFile(joinPath(child.resource, 'events.jsonl')), token)).value.toString();
					} catch (error) {
						if (isCancellationError(error)) {
							throw error;
						}
						continue; // Sessions without an event log have nothing to recap.
					}
					try {
						let workspace: string | undefined;
						try {
							workspace = (await raceCancellationError(this.fileService.readFile(joinPath(child.resource, 'workspace.yaml')), token)).value.toString();
						} catch (error) {
							if (isCancellationError(error)) {
								throw error;
							}
						}
						const project = copilotWorkspaceProject(workspace);
						let records = copilotEventsToUnwrapped(content, getComparisonKey(AgentSession.uri(COPILOT_CLI_AGENT_PROVIDER, child.name)), agentHarness(COPILOT_CLI_AGENT_PROVIDER));
						const forkTurnIds = forkedCopilotSessions.get(child.name);
						if (forkTurnIds) {
							if (forkTurnIds.length !== 1) {
								continue;
							}
							const inheritedThrough = records.findIndex(record => record.id === forkTurnIds[0]);
							if (inheritedThrough < 0) {
								continue;
							}
							records = records.slice(inheritedThrough + 1);
						}
						add(project ? records.map(record => ({ ...record, project })) : records, false);
						copilotSessions.add(child.name);
					} catch (error) {
						failed(error);
					}
				}
				sources.add(localize('unwrapped.source.copilot', "Copilot CLI and app session history"));
			} catch (error) {
				if (isCancellationError(error)) {
					throw error;
				}
				this.logService.trace('[Unwrapped] No local Copilot session history was found.');
			}
		}
		if (this.agentHostService.readSavedChat && savedSessions) {
			for (const session of savedSessions) {
				if (session.provider === COPILOT_CLI_AGENT_PROVIDER && copilotSessions.has(AgentSession.id(session.session))) {
					continue;
				}
				const folder = session.workingDirectories?.[0];
				const project = session.project?.displayName || (folder ? basename(folder) : undefined) || undefined;
				for (const chat of session.chats?.length ? session.chats : [undefined]) {
					try {
						const saved = await raceCancellationError(this.agentHostService.readSavedChat(session.session, chat?.chat), token);
						if (saved.availability.kind !== 'continued') {
							const records = agentHistoryToUnwrapped(saved.turns, getComparisonKey(saved.session), getComparisonKey(saved.chat), saved.provider, saved.origin);
							add(project ? records.map(record => ({ ...record, project })) : records, false);
							sources.add(agentHarness(saved.provider));
						}
					} catch (error) {
						if (isCancellationError(error)) {
							throw error;
						}
						unavailableSources.add((chat?.provider ?? session.provider) ? agentHarness(chat?.provider ?? session.provider) : localize('unwrapped.source.unknown', "Unknown local harness"));
						this.logService.warn('[Unwrapped] A saved local provider history could not be read.');
					}
				}
			}
		}
		const github = await gitHub;
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (github) {
			sources.add(localize('unwrapped.source.github', "Public GitHub search totals for {0}", github.login));
		}
		const editor = await this.readEditor(year, asOf, token, sources, unavailableSources);
		const snapshot = { ...aggregateUnwrapped(this.withModelDisplayNames(turns.values()), year, asOf), editor };
		return { snapshot, github, blobby: this.readBlobby(), sources: [...sources], failedRecords, unavailableSources: [...unavailableSources] };
	}

	/** Reads only save times and languages from Local History; file paths and contents never leave this method. */
	private async readEditor(year: number, asOf: number, token: CancellationToken, sources: Set<string>, unavailableSources: Set<string>): Promise<IUnwrappedEditorSnapshot> {
		const saves: IUnwrappedEditorSave[] = [];
		const activity: IUnwrappedFolderActivity[] = [];
		const from = new Date(year, 0, 1).getTime();
		const until = Math.min(asOf, new Date(year + 1, 0, 1).getTime());
		try {
			const resources = await this.workingCopyHistoryService.getAll(token);
			const limiter = new Limiter<void>(MAX_PARALLEL_HISTORY_IO_OPS);
			const languageNames = new Map<string, string | undefined>();
			await Promise.all(resources.map(resource => limiter.queue(async () => {
				if (token.isCancellationRequested) {
					return;
				}
				let entries: readonly IWorkingCopyHistoryEntry[];
				try {
					entries = await this.workingCopyHistoryService.getEntries(resource, token);
				} catch (error) {
					if (isCancellationError(error)) {
						throw error;
					}
					return;
				}
				if (!entries.some(entry => entry.timestamp >= from && entry.timestamp < asOf)) {
					return;
				}
				const languageId = this.languageService.guessLanguageIdByFilepathOrFirstLine(resource);
				let language = languageId ? languageNames.get(languageId) : undefined;
				if (languageId && !languageNames.has(languageId)) {
					language = languageId === PLAINTEXT_LANGUAGE_ID ? undefined : this.languageService.getLanguageName(languageId) ?? undefined;
					languageNames.set(languageId, language);
				}
				const file = getComparisonKey(resource);
				const days = new Set<number>();
				for (const entry of entries) {
					saves.push({ timestamp: entry.timestamp, file, language });
					if (entry.timestamp >= from && entry.timestamp < until) {
						days.add(localMidnight(entry.timestamp));
					}
				}
				activity.push({ resource, days });
			})));
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			sources.add(localize('unwrapped.source.localHistory', "Local file history"));
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			unavailableSources.add(localize('unwrapped.source.localHistory', "Local file history"));
			this.logService.warn('[Unwrapped] Local file history could not be read.');
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const recentFolders = await this.readRecentFolders();
		const [editor, { git, roots }] = await Promise.all([
			this.readEditorLanguages(aggregateEditorActivity(saves, year, asOf, this.readUsage(year, asOf)), token),
			this.readGit(year, asOf, token, sources, activity, [...this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri), ...recentFolders]),
		]);
		const projects = rankUnwrappedProjects([...this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri), ...roots, ...recentFolders], activity);
		return { ...editor, ...(git ? { git } : {}), ...(projects.length ? { projects } : {}) };
	}

	private async readRecentFolders(): Promise<URI[]> {
		try {
			const recent = await this.workspacesService.getRecentlyOpened();
			return recent.workspaces.filter(isRecentFolder).map(entry => entry.folderUri);
		} catch {
			return [];
		}
	}

	private async readEditorLanguages(editor: IUnwrappedEditorSnapshot, token: CancellationToken): Promise<IUnwrappedEditorSnapshot> {
		if (editor.languages.length || editor.usage?.languages.length) {
			return editor;
		}
		const recent = await this.readRecentLanguages();
		if (recent.length) {
			return { ...editor, recentLanguages: recent, recentLanguagesSource: 'recent' };
		}
		const workspace = await this.readWorkspaceLanguages(token);
		return workspace.length ? { ...editor, recentLanguages: workspace, recentLanguagesSource: 'workspace' } : editor;
	}

	private async readGitHubWithTimeout(year: number, token: CancellationToken): Promise<IUnwrappedGitHub | undefined> {
		const source = new CancellationTokenSource(token);
		try {
			return await raceTimeout(this.readGitHub(year, source.token), GITHUB_LOOKUP_TIMEOUT, () => source.cancel());
		} finally {
			source.cancel();
			source.dispose();
		}
	}

	/** Reads commit times and line counts by the configured git author from the git extension, for open repositories and local workspace or recent folders that are already trusted. Messages and paths are never requested; hashes only deduplicate and are not kept. */
	private async readGit(year: number, asOf: number, token: CancellationToken, sources: Set<string>, activity: IUnwrappedFolderActivity[], folders: readonly URI[]): Promise<{ git?: IUnwrappedGitActivity; roots: URI[] }> {
		const from = new Date(year, 0, 1).getTime();
		const until = Math.min(asOf, new Date(year + 1, 0, 1).getTime());
		try {
			const open = await raceCancellationError(Promise.resolve(this.commandService.executeCommand<string[]>('git.api.getRepositories')), token) ?? [];
			const candidates = new Map<string, URI>();
			const openRoots = open.flatMap(root => {
				try {
					const uri = URI.parse(root);
					return uri.scheme === Schemas.file ? [uri] : [];
				} catch {
					return [];
				}
			});
			for (const root of [...openRoots, ...folders.filter(folder => folder.scheme === Schemas.file)]) {
				const key = getComparisonKey(root);
				if (!candidates.has(key) && candidates.size < MAX_GIT_ROOTS) {
					candidates.set(key, root);
				}
			}
			if (!candidates.size) {
				return { roots: [] };
			}
			const commits: IUnwrappedCommit[] = [];
			const roots: URI[] = [];
			await Promise.all([...candidates.values()].map(async root => {
				try {
					const stats = await raceCancellationError(Promise.resolve(this.commandService.executeCommand<{ id: string; timestamp?: number; insertions: number; deletions: number }[] | null>('git.api.getAuthoredCommitStats', root.toString())), token);
					if (!stats) {
						return;
					}
					const days = new Set<number>();
					for (const stat of stats) {
						if (stat.timestamp !== undefined && stat.id) {
							commits.push({ id: stat.id, timestamp: stat.timestamp, insertions: stat.insertions, deletions: stat.deletions });
							if (stat.timestamp >= from && stat.timestamp < until) {
								days.add(localMidnight(stat.timestamp));
							}
						}
					}
					activity.push({ resource: root, days });
					roots.push(root);
				} catch {
					// A folder that is not a trusted repository, or has no configured author, contributes nothing.
				}
			}));
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const git = aggregateCommits(commits, year, asOf);
			if (git) {
				sources.add(localize('unwrapped.source.git', "Your commits in local git repositories"));
			}
			return { git, roots };
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			this.logService.trace('[Unwrapped] Git activity is unavailable.');
			return { roots: [] };
		}
	}

	/** Ranks languages by recently opened files, for when neither Local History nor the tracker knows any. */
	private async readRecentLanguages(): Promise<IUnwrappedRanking[]> {
		try {
			const recent = await this.workspacesService.getRecentlyOpened();
			return this.rankLanguages(recent.files.filter(isRecentFile).map(entry => entry.fileUri));
		} catch {
			return [];
		}
	}

	/** Ranks languages by files in the open workspace, for a profile that has not opened any files yet. */
	private async readWorkspaceLanguages(token: CancellationToken): Promise<IUnwrappedRanking[]> {
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (!folders.length) {
			return [];
		}
		try {
			const result = await this.searchService.fileSearch({ type: QueryType.File, folderQueries: folders.map(folder => ({ folder: folder.uri })), maxResults: 5000 }, token);
			return this.rankLanguages(result.results.map(match => match.resource));
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			this.logService.trace('[Unwrapped] Workspace files could not be searched.');
			return [];
		}
	}

	private rankLanguages(resources: readonly URI[]): IUnwrappedRanking[] {
		const counts = new Map<string, number>();
		for (const resource of resources) {
			const languageId = this.languageService.guessLanguageIdByFilepathOrFirstLine(resource);
			const language = languageId && languageId !== PLAINTEXT_LANGUAGE_ID ? this.languageService.getLanguageName(languageId) : undefined;
			if (language) {
				counts.set(language, (counts.get(language) ?? 0) + 1);
			}
		}
		return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
	}

	/** Reads tracked usage, topped up with what is in use right now so a new tracker still has something to show. */
	private readUsage(year: number, asOf: number): IUnwrappedEditorUsage | undefined {
		let usage = readUnwrappedUsage(this.storageService, year);
		if (new Date(asOf).getFullYear() === year) {
			const current = sampleUnwrappedUsage(1, this.editorService, this.languageService, this.extensionService);
			const hasMinutes = (entries: object | undefined) => !!entries && Object.keys(entries).length > 0;
			usage = recordUnwrappedUsage(usage, asOf, {
				minutes: 1,
				language: hasMinutes(usage?.languages) ? undefined : current.language,
				extensions: current.extensions,
			});
		}
		if (!usage) {
			return undefined;
		}
		return {
			since: usage.since,
			languages: rankUnwrappedUsage(usage.languages, 'minutes'),
			extensions: rankUnwrappedExtensions(usage.extensions),
		};
	}

	private *withModelDisplayNames(turns: Iterable<IUnwrappedTurn>): Iterable<IUnwrappedTurn> {
		let copilotNames: Map<string, string | null> | undefined;
		const editorCopilotPrefix = `${COPILOT_VENDOR_ID}/`;
		for (const turn of turns) {
			const model = turn.model;
			if (!model) {
				yield turn;
				continue;
			}
			const prefix = model.provider ? `${LOCAL_AGENT_HOST_SCHEME_PREFIX}${model.provider}:` : '';
			const editorCopilotModel = !model.provider && model.id.startsWith(editorCopilotPrefix);
			const rawId = editorCopilotModel ? model.id.slice(editorCopilotPrefix.length) : model.id;
			const normalizedId = model.provider && model.attribution === 'reported' ? rawId.replace(/(?<=\d)-(?=\d+$)/, '.') : rawId;
			let displayName = this.languageModels.lookupLanguageModel(`${prefix}${model.id}`)?.name.trim();
			if (!displayName && normalizedId !== rawId) {
				displayName = this.languageModels.lookupLanguageModel(`${prefix}${normalizedId}`)?.name.trim();
			}
			if ((!displayName || displayName === model.id || displayName === rawId || displayName === normalizedId) && (editorCopilotModel || isCopilotAgentHostProvider(model.provider))) {
				if (!copilotNames) {
					copilotNames = new Map();
					for (const identifier of this.languageModels.getLanguageModelIds()) {
						const candidate = this.languageModels.lookupLanguageModel(identifier);
						if (candidate && isCopilotModelVendor(candidate.vendor) && candidate.name.trim() && candidate.name.trim() !== candidate.id && !candidate.isBYOK) {
							const name = candidate.name.trim();
							const previous = copilotNames.get(candidate.id);
							copilotNames.set(candidate.id, previous === undefined || previous === name ? name : null);
						}
					}
				}
				const exactName = copilotNames.get(rawId);
				const catalogName = exactName === undefined ? copilotNames.get(normalizedId) : exactName;
				displayName = catalogName === null ? undefined : catalogName ?? historicalCopilotModelNames.get(normalizedId);
			}
			displayName ||= rawId === AUTO_RAW_MODEL_ID ? localize('unwrapped.model.auto', "Auto") : undefined;
			yield displayName ? { ...turn, model: { ...model, displayName } } : turn;
		}
	}

	private readBlobby(): IUnwrappedBlobby {
		const unlockedIds = new Set(this.chatPetService.unlockedAchievements.get());
		const withAccessories = chatPetAchievements.filter(achievement => achievement.accessories.length);
		const unlocked = withAccessories.filter(achievement => unlockedIds.has(achievement.id)).length;
		return { enabled: this.chatPetService.enabled.get(), unlocked, total: withAccessories.length };
	}

	/** Best-effort GitHub totals from public repositories only. Being signed out or offline omits them; it never blocks the local recap. */
	private async readGitHub(year: number, token: CancellationToken): Promise<IUnwrappedGitHub | undefined> {
		let client: IGitHubAccountClient | undefined;
		try {
			client = await raceCancellationError(this.gitHubService.acquireDefaultAccountApiClient(token), token);
			const search = client.search;
			const range = `${year}-01-01..${year}-12-31`;
			const total = async (query: string) => (await search.issuesAndPullRequests(query, token, { query: { per_page: 1 } })).total_count;
			const [user, opened, merged, reviewed, issuesOpened] = await Promise.all([
				client.users.getAuthenticated(token),
				search.issuesAndPullRequests(`is:pr is:public author:@me created:${range}`, token, { query: { per_page: 100 } }),
				total(`is:pr is:public author:@me is:merged merged:${range}`),
				total(`is:pr is:public reviewed-by:@me -author:@me created:${range}`),
				total(`is:issue is:public author:@me created:${range}`),
			]);
			const repositories = new Map<string, number>();
			for (const item of opened.items) {
				const name = item.repository_url.split('/').slice(-2).join('/');
				repositories.set(name, (repositories.get(name) ?? 0) + 1);
			}
			return {
				login: user.login,
				pullRequestsOpened: opened.total_count,
				pullRequestsMerged: merged,
				pullRequestsReviewed: reviewed,
				issuesOpened,
				repositories: [...repositories].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
			};
		} catch (error) {
			// Cancellation is handled by the caller; never reject so the pending lookup can't go unobserved.
			if (!token.isCancellationRequested) {
				this.logService.trace('[Unwrapped] GitHub activity is unavailable; showing local history only.', error instanceof Error ? error.name : 'unknown');
			}
			return undefined;
		} finally {
			client?.dispose();
		}
	}
}
