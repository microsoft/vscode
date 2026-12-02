/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { parse } from '../../../../../base/common/json.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionTagsEntry, ISessionTagsService } from '../../../../../workbench/contrib/sessions/browser/sessionTagsService.js';
import { ISessionViewsService } from '../../../../../workbench/contrib/sessions/browser/sessionViewsService.js';
import { ISessionAutoDoneService } from '../../../../../workbench/contrib/sessions/browser/sessionAutoDoneService.js';
import { SESSION_DONE_WHEN_VALUES, SessionDoneWhen } from '../../../../../workbench/contrib/sessions/common/sessionAutoDone.js';
import { IPathService } from '../../../../../workbench/services/path/common/pathService.js';
import { getMockSessionId, IMockSessionData, IMockSessionsFile, MockSessionActivity, MockSessionsProvider } from './mockSessionsProvider.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';

export const MOCK_SESSIONS_ENABLED_SETTING = 'sessions.prototype.mockSessions.enabled';
const MOCK_SESSIONS_FILE_NAME = 'mockSessions.json';
/** Set once the profile's prototype state was seeded from the mock data, so that the user's later changes stay. */
const MOCK_SESSIONS_SEEDED_KEY = 'sessions.prototype.mockSessions.seeded';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'sessionsPrototypeMockSessions',
	type: 'object',
	properties: {
		[MOCK_SESSIONS_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('mockSessions.enabled', "Lists the sessions described in `{0}` of the user data folder, for exploring the Sessions list with a reproducible catalog. Development only; takes effect after a reload.", MOCK_SESSIONS_FILE_NAME),
		},
	},
});

export const IMockSessionsService = createDecorator<IMockSessionsService>('mockSessionsService');

/** Development-only access to the mock sessions catalog, so prototypes can seed their state from its data. */
export interface IMockSessionsService {
	readonly _serviceBrand: undefined;
	/** Fires once the mock catalog has loaded. */
	readonly onDidLoad: Event<void>;
	/** The mock data of each listed session by session id, empty until loaded or when mock sessions are off. */
	readonly mockData: ReadonlyMap<string, IMockSessionData>;
	/** The provider listing the mock sessions, once loaded. */
	readonly provider: MockSessionsProvider | undefined;
}

class MockSessionsService implements IMockSessionsService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidLoad = new Emitter<void>();
	readonly onDidLoad = this._onDidLoad.event;
	private _mockData: ReadonlyMap<string, IMockSessionData> = new Map();
	get mockData(): ReadonlyMap<string, IMockSessionData> { return this._mockData; }
	private _provider: MockSessionsProvider | undefined;
	get provider(): MockSessionsProvider | undefined { return this._provider; }

	setProvider(provider: MockSessionsProvider): void {
		this._provider = provider;
		this._mockData = provider.getMockData();
		this._onDidLoad.fire();
	}
}

registerSingleton(IMockSessionsService, MockSessionsService, InstantiationType.Delayed);

class MockSessionsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'sessions.prototype.mockSessions';

	private readonly _registration = this._register(new MutableDisposable());

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IEnvironmentService private readonly _environmentService: IEnvironmentService,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@ISessionsProvidersService private readonly _sessionsProvidersService: ISessionsProvidersService,
		@IMockSessionsService private readonly _mockSessionsService: IMockSessionsService,
		@ISessionTagsService private readonly _sessionTagsService: ISessionTagsService,
		@ISessionViewsService private readonly _sessionViewsService: ISessionViewsService,
		@ISessionAutoDoneService private readonly _sessionAutoDoneService: ISessionAutoDoneService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
		@ICommandService commandService: ICommandService,
	) {
		super();
		if (configurationService.getValue<boolean>(MOCK_SESSIONS_ENABLED_SETTING)) {
			this._load();
			// Lets scripts that drive a development build over the DevTools protocol run commands, such as to simulate activity.
			const bridge = mainWindow as typeof mainWindow & { __slpCommands?: (id: string, ...args: unknown[]) => Promise<unknown> };
			bridge.__slpCommands = (id, ...args) => commandService.executeCommand(id, ...args);
			this._register(toDisposable(() => delete bridge.__slpCommands));
		}
	}

	private async _load(): Promise<void> {
		const resource = joinPath(this._environmentService.userRoamingDataHome, MOCK_SESSIONS_FILE_NAME);
		try {
			const content = await this._fileService.readFile(resource);
			const file = parse(content.value.toString()) as IMockSessionsFile;
			if (!Array.isArray(file?.sessions)) {
				this._logService.warn(`[MockSessions] ${resource.fsPath} has no 'sessions' array.`);
				return;
			}
			const userHome = await this._pathService.userHome();
			if (this._store.isDisposed) {
				return;
			}
			const provider = new MockSessionsProvider(file, userHome);
			this._registration.value = this._sessionsProvidersService.registerProvider(provider);
			this._register(provider);
			const mockData = provider.getMockData();
			if (!this._storageService.getBoolean(MOCK_SESSIONS_SEEDED_KEY, StorageScope.PROFILE, false)) {
				this._seed(mockData);
				if (file.views?.length) {
					this._sessionViewsService.seed(file.views);
				}
				this._storageService.store(MOCK_SESSIONS_SEEDED_KEY, true, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			(this._mockSessionsService as MockSessionsService).setProvider(provider);
			this._logService.info(`[MockSessions] Listing ${file.sessions.length} mock sessions from ${resource.fsPath}.`);
		} catch (error) {
			this._logService.warn(`[MockSessions] Could not load ${resource.fsPath}: ${error}`);
		}
	}

	private _seed(mockData: ReadonlyMap<string, IMockSessionData>): void {
		const tags = new Map<string, ISessionTagsEntry>();
		const doneWhen = new Map<string, SessionDoneWhen>();
		for (const [sessionId, data] of mockData) {
			const priority = /^[pP]([0-3])$/.exec(data.priority ?? '');
			const byAgent = data.tagsBy === 'agent';
			tags.set(sessionId, {
				tags: data.tags ?? [],
				...(priority ? { priority: Number(priority[1]) } : {}),
				...(byAgent ? { suggestedTags: data.tags ?? [], suggestedPriority: !!priority } : {}),
			});
			const when = SESSION_DONE_WHEN_VALUES.find(value => value === data.doneWhen);
			if (when) {
				doneWhen.set(sessionId, when);
			}
		}
		this._sessionTagsService.seed(tags);
		this._sessionAutoDoneService.seed(doneWhen);
	}
}

registerWorkbenchContribution2(MockSessionsContribution.ID, MockSessionsContribution, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'mockSessions.simulateActivity',
			title: localize2('simulateActivity', "Mock Sessions: Simulate Activity..."),
			f1: true,
			precondition: ContextKeyExpr.equals(`config.${MOCK_SESSIONS_ENABLED_SETTING}`, true),
		});
	}
	/** Arguments, for scripts: the mock id of a session (such as `s07`) and a {@link MockSessionActivity}. */
	async run(accessor: ServicesAccessor, mockId?: string, activity?: MockSessionActivity): Promise<void> {
		const mockSessionsService = accessor.get(IMockSessionsService);
		const quickInputService = accessor.get(IQuickInputService);
		const provider = mockSessionsService.provider;
		if (!provider) {
			return;
		}
		let sessionId = mockId ? getMockSessionId(mockId) : undefined;
		if (!sessionId) {
			const picked = await quickInputService.pick(provider.getSessions().map(session => ({
				label: session.title.get(),
				description: session.workspace.get()?.label,
				sessionId: session.sessionId,
			})), { placeHolder: localize('pickMockSession', "Session whose agent should do something") });
			sessionId = picked?.sessionId;
		}
		if (!sessionId) {
			return;
		}
		if (!activity) {
			const activities: { label: string; activity: MockSessionActivity }[] = [
				{ label: localize('activity.needsInput', "Ask a Question (Needs Input)"), activity: 'needsInput' },
				{ label: localize('activity.finished', "Finish with an Unread Result"), activity: 'finished' },
				{ label: localize('activity.failed', "Fail"), activity: 'failed' },
				{ label: localize('activity.working', "Start Working"), activity: 'working' },
				{ label: localize('activity.merged', "Merge Its Pull Request"), activity: 'merged' },
			];
			activity = (await quickInputService.pick(activities, { placeHolder: localize('pickActivity', "What should the agent do?") }))?.activity;
		}
		if (activity) {
			provider.simulateActivity(sessionId, activity);
		}
	}
});
