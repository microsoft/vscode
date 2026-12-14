/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isEqual, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IActionPlatformGitStatus } from '../../../../platform/actionPlatformRequest/common/actionPlatformGit.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { IActionPlatformMe } from '../common/actionPlatform.js';
import {
	ActionPlatformWorkspaceSettings,
	appFolderSegments,
	appKey,
	AppSyncStatus,
	expandRoot,
	IActionPlatformAppView,
	IActionPlatformOrganizationRow,
	IActionPlatformProjectRow,
	IWorkspaceAppRef,
	newAppKeys,
	syncStatusOf,
	visibleOrganizations,
} from '../common/actionPlatformWorkspaces.js';
import {
	organizationWorkspaceFolders,
	organizationWorkspaceSegments,
	projectWorkspaceFolders,
	projectWorkspaceSegments,
	workspaceFileContent,
} from '../common/actionPlatformWorkspaceFile.js';
import { IActionPlatformService } from './actionPlatformService.js';

const SELECTED_KEY = 'actionPlatform.workspaces.selected';
const KNOWN_KEY = 'actionPlatform.workspaces.known';
const LAST_SYNC_KEY = 'actionPlatform.workspaces.lastSync';

export interface IWorkspaceApp extends IWorkspaceAppRef {
	readonly key: string;
	readonly folder: URI;
}

export interface IWorkspaceProject {
	readonly organization: IActionPlatformOrganizationRow;
	readonly project: IActionPlatformProjectRow;
	readonly apps: readonly IWorkspaceApp[];
}

export interface IWorkspaceOrganization {
	readonly organization: IActionPlatformOrganizationRow;
	readonly projects: readonly IWorkspaceProject[];
	readonly error?: string;
}

export const IActionPlatformWorkspaces = createDecorator<IActionPlatformWorkspaces>('actionPlatformWorkspaces');

export interface IActionPlatformWorkspaces {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly organizations: readonly IWorkspaceOrganization[];
	readonly loading: boolean;
	readonly error: string | undefined;
	readonly selectedOrganizationId: string | undefined;
	selectOrganization(id: string): void;
	apps(): IWorkspaceApp[];
	find(key: string): IWorkspaceApp | undefined;
	findByFolder(folder: URI): IWorkspaceApp | undefined;
	status(key: string): AppSyncStatus;
	git(key: string): IActionPlatformGitStatus | undefined;
	lastSync(key: string): number | undefined;
	isSelected(key: string): boolean;
	setSelected(keys: readonly string[], selected: boolean): void;
	refresh(fetch: boolean): Promise<void>;
	sync(apps: readonly IWorkspaceApp[], onProgress?: (done: number, total: number) => void): Promise<void>;
	clone(app: IWorkspaceApp): Promise<void>;
	pull(apps: readonly IWorkspaceApp[], onEach?: () => void): Promise<void>;
	isCloned(app: IWorkspaceApp): boolean;
	openApp(app: IWorkspaceApp, newWindow: boolean): Promise<void>;
	openProject(project: IWorkspaceProject, newWindow: boolean): Promise<void>;
	openOrganization(organization: IWorkspaceOrganization, newWindow: boolean): Promise<void>;
}

export class ActionPlatformWorkspaces extends Disposable implements IActionPlatformWorkspaces {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _organizations: IWorkspaceOrganization[] = [];
	private readonly gitStatus = new Map<string, IActionPlatformGitStatus>();
	private readonly busy = new Set<string>();
	private readonly selected: Set<string>;
	private readonly known: Set<string>;
	private readonly synced: Map<string, number>;
	private readonly loadCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly timer = this._register(new IntervalTimer());
	private _loading = false;
	private _error: string | undefined;
	private startupDone = false;
	private _selectedOrganizationId: string | undefined;

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IStorageService private readonly storageService: IStorageService,
		@IPathService private readonly pathService: IPathService,
		@INotificationService private readonly notificationService: INotificationService,
		@IProgressService private readonly progressService: IProgressService,
		@ILogService private readonly logService: ILogService,
		@IFileService private readonly fileService: IFileService,
		@IHostService private readonly hostService: IHostService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		this.selected = new Set(this.readList(SELECTED_KEY));
		this.known = new Set(this.readList(KNOWN_KEY));
		this.synced = new Map(parseTimes(this.storageService.get(LAST_SYNC_KEY, StorageScope.PROFILE)));
		this._register(this.platform.onDidChangeSessions(() => this.refresh(false)));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ActionPlatformWorkspaceSettings.Root) || e.affectsConfiguration(ActionPlatformWorkspaceSettings.IncludeArchived)) {
				this.refresh(false);
			}

			if (e.affectsConfiguration(ActionPlatformWorkspaceSettings.RefreshInterval)) {
				this.schedule();
			}
		}));
		this.schedule();
		this.refresh(false);
	}

	get organizations(): readonly IWorkspaceOrganization[] {
		return this._organizations;
	}

	get loading(): boolean {
		return this._loading;
	}

	get error(): string | undefined {
		return this._error;
	}

	get selectedOrganizationId(): string | undefined {
		return this._selectedOrganizationId;
	}

	selectOrganization(id: string): void {
		this._selectedOrganizationId = id;
		this._onDidChange.fire();
	}

	apps(): IWorkspaceApp[] {
		return this._organizations.flatMap(o => o.projects.flatMap(p => p.apps));
	}

	find(key: string): IWorkspaceApp | undefined {
		return this.apps().find(app => app.key === key);
	}

	findByFolder(folder: URI): IWorkspaceApp | undefined {
		return this.apps().find(app => app.folder.toString() === folder.toString());
	}

	status(key: string): AppSyncStatus {
		return syncStatusOf(this.gitStatus.get(key), this.busy.has(key));
	}

	git(key: string): IActionPlatformGitStatus | undefined {
		return this.gitStatus.get(key);
	}

	lastSync(key: string): number | undefined {
		return this.synced.get(key);
	}

	isSelected(key: string): boolean {
		return this.selected.has(key);
	}

	setSelected(keys: readonly string[], selected: boolean): void {
		for (const key of keys) {
			if (selected) {
				this.selected.add(key);
			} else {
				this.selected.delete(key);
			}
		}

		this.writeList(SELECTED_KEY, this.selected);
		this._onDidChange.fire();
	}

	async refresh(fetch: boolean): Promise<void> {
		const cts = new CancellationTokenSource();

		this.loadCts.value = cts;
		this._loading = true;
		this._onDidChange.fire();

		try {
			await this.load(cts.token);
			await this.updateGit(this.apps(), fetch);
			this._error = undefined;

			if (!cts.token.isCancellationRequested) {
				await this.updateWorkspaceFiles(this.apps());
			}
		} catch (err) {
			if (!cts.token.isCancellationRequested) {
				this._error = toErrorMessage(err);
				this.logService.warn('[actionPlatform] workspaces', this._error);
			}
		} finally {
			if (this.loadCts.value === cts) {
				this._loading = false;
				this._onDidChange.fire();
			}
		}

		if (!cts.token.isCancellationRequested) {
			await this.afterLoad();
		}
	}

	async sync(apps: readonly IWorkspaceApp[], onProgress?: (done: number, total: number) => void): Promise<void> {
		const toClone = apps.filter(app => this.status(app.key) === AppSyncStatus.NotCloned);
		const toPull = apps.filter(app => this.status(app.key) !== AppSyncStatus.NotCloned && !this.busy.has(app.key));
		const total = toClone.length + toPull.length;
		let done = 0;
		const step = () => onProgress?.(++done, total);

		onProgress?.(0, total);

		await this.progressService.withProgress({
			location: ProgressLocation.Window,
			title: localize('actionPlatform.syncing', "Syncing {0} apps", apps.length)
		}, async () => {
			for (const app of toClone) {
				await this.clone(app);
				step();
			}

			await this.pull(toPull, step);
		});
	}

	async clone(app: IWorkspaceApp): Promise<void> {
		if (this.busy.has(app.key)) {
			return;
		}

		this.setBusy(app.key, true);

		try {
			const view = await this.platform.request<IActionPlatformAppView>(
				`/api/v1/projects/${encodeURIComponent(app.project.id)}/apps/${encodeURIComponent(app.app.id)}/view?commits=1`,
				{ organization: app.organization.id },
				CancellationToken.None
			);

			this.gitStatus.set(app.key, await this.platform.gitClone(view.detail.url, app.folder.fsPath));
			this.markSynced(app.key);
			await this.updateWorkspaceFiles([app]);
		} catch (err) {
			this.notificationService.error(localize('actionPlatform.cloneFailed', "Could not clone {0}: {1}", app.app.name, toErrorMessage(err)));
		} finally {
			this.setBusy(app.key, false);
		}
	}

	async pull(apps: readonly IWorkspaceApp[], onEach?: () => void): Promise<void> {
		const skipped: string[] = [];

		for (const app of apps) {
			if (this.busy.has(app.key)) {
				onEach?.();
				continue;
			}

			this.setBusy(app.key, true);

			try {
				const result = await this.platform.gitPull(app.folder.fsPath);

				this.gitStatus.set(app.key, result.status);

				if (result.outcome === 'updated' || result.outcome === 'upToDate') {
					this.markSynced(app.key);
				}

				if (result.outcome === 'dirty') {
					skipped.push(localize('actionPlatform.skipDirty', "{0} (local changes)", app.app.name));
				} else if (result.outcome === 'diverged') {
					skipped.push(localize('actionPlatform.skipDiverged', "{0} (diverged from origin)", app.app.name));
				}
			} catch (err) {
				skipped.push(localize('actionPlatform.skipError', "{0} ({1})", app.app.name, toErrorMessage(err)));
			} finally {
				this.setBusy(app.key, false);
				onEach?.();
			}
		}

		if (skipped.length) {
			this.notificationService.warn(localize('actionPlatform.pullSkipped', "Not pulled: {0}", skipped.join(', ')));
		}

		await this.updateWorkspaceFiles(apps);
	}

	isCloned(app: IWorkspaceApp): boolean {
		return !!this.gitStatus.get(app.key)?.repository;
	}

	async openApp(app: IWorkspaceApp, newWindow: boolean): Promise<void> {
		if (this.configurationService.getValue<boolean>(ActionPlatformWorkspaceSettings.MultiRoot) === false) {
			await this.hostService.openWindow([{ folderUri: app.folder }], newWindow ? { forceNewWindow: true } : { forceReuseWindow: true });

			return;
		}

		const project = this.projectOf(app);

		if (!project) {
			return;
		}

		const file = await this.projectWorkspaceFile(project);
		const workspace = this.contextService.getWorkspace();

		if (!newWindow && isEqual(workspace.configuration ?? undefined, file)) {
			if (!workspace.folders.some(folder => isEqual(folder.uri, app.folder))) {
				await this.workspaceEditingService.addFolders([{ uri: app.folder, name: app.app.name }]);
			}

			await this.commandService.executeCommand('revealInExplorer', app.folder);

			return;
		}

		await this.openProject(project, newWindow);
	}

	async openProject(project: IWorkspaceProject, newWindow: boolean): Promise<void> {
		const file = await this.writeProjectWorkspace(project);

		if (file) {
			await this.openWorkspaceFile(file, newWindow);
		} else {
			this.notificationService.info(localize('actionPlatform.projectNotCloned', "No app of {0} is cloned on this machine yet.", project.project.name));
		}
	}

	async openOrganization(organization: IWorkspaceOrganization, newWindow: boolean): Promise<void> {
		const file = await this.writeOrganizationWorkspace(organization, true);

		if (file) {
			await this.openWorkspaceFile(file, newWindow);
		} else {
			this.notificationService.info(localize('actionPlatform.organizationNotCloned', "No app of {0} is cloned on this machine yet.", organization.organization.name));
		}
	}

	private projectOf(app: IWorkspaceApp): IWorkspaceProject | undefined {
		return this._organizations.find(o => o.organization.id === app.organization.id)?.projects.find(p => p.project.id === app.project.id);
	}

	private async openWorkspaceFile(file: URI, newWindow: boolean): Promise<void> {
		if (!newWindow && isEqual(this.contextService.getWorkspace().configuration ?? undefined, file)) {
			return;
		}

		await this.hostService.openWindow([{ workspaceUri: file }], newWindow ? { forceNewWindow: true } : { forceReuseWindow: true });
	}

	private async projectWorkspaceFile(project: IWorkspaceProject): Promise<URI> {
		return joinPath(await this.rootFolder(), ...projectWorkspaceSegments(project.organization, project.project));
	}

	private async writeProjectWorkspace(project: IWorkspaceProject): Promise<URI | undefined> {
		const apps = project.apps.filter(app => this.isCloned(app));

		if (!apps.length) {
			return undefined;
		}

		const file = await this.projectWorkspaceFile(project);

		await this.writeIfChanged(file, workspaceFileContent(projectWorkspaceFolders(apps)));

		return file;
	}

	private async writeOrganizationWorkspace(organization: IWorkspaceOrganization, create: boolean): Promise<URI | undefined> {
		const apps = organization.projects.flatMap(p => p.apps).filter(app => this.isCloned(app));
		const file = joinPath(await this.rootFolder(), ...organizationWorkspaceSegments(organization.organization));

		if (!apps.length || (!create && !await this.fileService.exists(file))) {
			return undefined;
		}

		await this.writeIfChanged(file, workspaceFileContent(organizationWorkspaceFolders(apps)));

		return file;
	}

	private async writeIfChanged(file: URI, content: string): Promise<void> {
		const current = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value.toString() : undefined;

		if (current !== content) {
			await this.fileService.writeFile(file, VSBuffer.fromString(content));
		}
	}

	private async updateWorkspaceFiles(apps: readonly IWorkspaceApp[]): Promise<void> {
		const projects = new Set(apps.map(app => this.projectOf(app)).filter((p): p is IWorkspaceProject => !!p));
		const organizations = this._organizations.filter(o => [...projects].some(p => p.organization.id === o.organization.id));

		try {
			for (const project of projects) {
				await this.writeProjectWorkspace(project);
			}

			for (const organization of organizations) {
				await this.writeOrganizationWorkspace(organization, false);
			}
		} catch (err) {
			this.logService.warn('[actionPlatform] workspace files', toErrorMessage(err));
		}
	}

	private async load(token: CancellationToken): Promise<void> {
		const session = await this.platform.session();

		if (!session) {
			this._organizations = [];

			return;
		}

		const [me, rows] = await Promise.all([
			this.platform.request<IActionPlatformMe>('/api/v1/me', {}, token),
			this.platform.request<IActionPlatformOrganizationRow[]>('/api/v1/organizations', {}, token)
		]);
		const root = await this.rootFolder();
		const organizations = visibleOrganizations(rows, me.organization);
		const archived = !!this.configurationService.getValue<boolean>(ActionPlatformWorkspaceSettings.IncludeArchived);

		this._organizations = await Promise.all(organizations.map(async organization => {
			try {
				const projects = await this.platform.request<IActionPlatformProjectRow[]>('/api/v1/projects', { organization: organization.id }, token);

				return {
					organization,
					projects: projects.filter(p => !p.tearing_down).map(project => ({
						organization,
						project,
						apps: project.apps.filter(a => !a.tearing_down && (archived || !a.archived)).map(app => {
							const ref = { organization, project, app };

							return { ...ref, key: appKey(organization.id, project.id, app.id), folder: joinPath(root, ...appFolderSegments(ref)) };
						})
					}))
				};
			} catch (err) {
				return { organization, projects: [], error: toErrorMessage(err) };
			}
		}));
	}

	private async updateGit(apps: readonly IWorkspaceApp[], fetch: boolean): Promise<void> {
		if (!this.platform.supportsGit) {
			return;
		}

		await Promise.all(apps.map(async app => {
			try {
				this.gitStatus.set(app.key, await this.platform.gitStatus(app.folder.fsPath, fetch));
			} catch (err) {
				this.logService.trace('[actionPlatform] git status', app.key, toErrorMessage(err));
			}
		}));
	}

	private async afterLoad(): Promise<void> {
		const keys = this.apps().map(app => app.key);
		const fresh = newAppKeys(keys, this.known);
		const firstRun = !this.startupDone;

		this.startupDone = true;

		for (const key of keys) {
			this.known.add(key);
		}

		this.writeList(KNOWN_KEY, this.known);

		if (!this.platform.supportsGit) {
			return;
		}

		if (firstRun && this.configurationService.getValue<boolean>(ActionPlatformWorkspaceSettings.SyncOnOpen)) {
			await this.pull(this.apps().filter(app => this.status(app.key) !== AppSyncStatus.NotCloned));
		}

		if (fresh.length && this.configurationService.getValue<boolean>(ActionPlatformWorkspaceSettings.SyncNewApps)) {
			this.setSelected(fresh, true);
			await this.sync(fresh.map(key => this.find(key)).filter((app): app is IWorkspaceApp => !!app));
		}
	}

	private schedule(): void {
		const minutes = Math.max(1, this.configurationService.getValue<number>(ActionPlatformWorkspaceSettings.RefreshInterval) || 5);

		this.timer.cancelAndSet(() => {
			if (!this._loading) {
				this.refresh(false);
			}
		}, minutes * 60_000);
	}

	private async rootFolder(): Promise<URI> {
		const home = await this.pathService.userHome();

		return URI.file(expandRoot(this.configurationService.getValue<string>(ActionPlatformWorkspaceSettings.Root), home.fsPath));
	}

	private markSynced(key: string): void {
		this.synced.set(key, Date.now());
		this.storageService.store(LAST_SYNC_KEY, JSON.stringify(Object.fromEntries(this.synced)), StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	private setBusy(key: string, busy: boolean): void {
		if (busy) {
			this.busy.add(key);
		} else {
			this.busy.delete(key);
		}

		this._onDidChange.fire();
	}

	private readList(key: string): string[] {
		return parseList(this.storageService.get(key, StorageScope.PROFILE));
	}

	private writeList(key: string, values: ReadonlySet<string>): void {
		this.storageService.store(key, JSON.stringify([...values]), StorageScope.PROFILE, StorageTarget.MACHINE);
	}
}

function parseList(raw: string | undefined): string[] {
	try {
		const parsed = raw ? JSON.parse(raw) : [];

		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

function parseTimes(raw: string | undefined): [string, number][] {
	try {
		const parsed = raw ? JSON.parse(raw) : {};

		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return [];
		}

		return Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === 'number');
	} catch {
		return [];
	}
}

registerSingleton(IActionPlatformWorkspaces, ActionPlatformWorkspaces, InstantiationType.Delayed);
