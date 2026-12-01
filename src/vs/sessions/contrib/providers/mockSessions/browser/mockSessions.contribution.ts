/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { parse } from '../../../../../base/common/json.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionTagsEntry, ISessionTagsService } from '../../../../../workbench/contrib/sessions/browser/sessionTagsService.js';
import { IPathService } from '../../../../../workbench/services/path/common/pathService.js';
import { IMockSessionData, IMockSessionsFile, MockSessionsProvider } from './mockSessionsProvider.js';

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
}

class MockSessionsService implements IMockSessionsService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidLoad = new Emitter<void>();
	readonly onDidLoad = this._onDidLoad.event;
	private _mockData: ReadonlyMap<string, IMockSessionData> = new Map();
	get mockData(): ReadonlyMap<string, IMockSessionData> { return this._mockData; }

	setMockData(mockData: ReadonlyMap<string, IMockSessionData>): void {
		this._mockData = mockData;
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
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		if (configurationService.getValue<boolean>(MOCK_SESSIONS_ENABLED_SETTING)) {
			this._load();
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
				this._storageService.store(MOCK_SESSIONS_SEEDED_KEY, true, StorageScope.PROFILE, StorageTarget.MACHINE);
			}
			(this._mockSessionsService as MockSessionsService).setMockData(mockData);
			this._logService.info(`[MockSessions] Listing ${file.sessions.length} mock sessions from ${resource.fsPath}.`);
		} catch (error) {
			this._logService.warn(`[MockSessions] Could not load ${resource.fsPath}: ${error}`);
		}
	}

	private _seed(mockData: ReadonlyMap<string, IMockSessionData>): void {
		const tags = new Map<string, ISessionTagsEntry>();
		for (const [sessionId, data] of mockData) {
			const priority = /^[pP]([0-3])$/.exec(data.priority ?? '');
			tags.set(sessionId, { tags: data.tags ?? [], ...(priority ? { priority: Number(priority[1]) } : {}) });
		}
		this._sessionTagsService.seed(tags);
	}
}

registerWorkbenchContribution2(MockSessionsContribution.ID, MockSessionsContribution, WorkbenchPhase.AfterRestored);
