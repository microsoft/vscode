/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IActionPlatformMe } from '../common/actionPlatform.js';
import {
	ACTION_PLATFORM_MODE_KEY,
	backendAccess,
	IBackendAccess,
	contextFileName,
	defaultBranchFrom,
	DEFAULT_LOCAL_GROUP,
	IContextNoteInput,
	ILocalApp,
	IPlatformBackend,
	isContextFileName,
	LOCAL_APPS_FILENAME,
	LOCAL_CONTEXT_FOLDER,
	LOCAL_ORGANIZATION,
	LOCAL_SCOPES,
	localAppName,
	localProjects,
	parseContextFile,
	parseLocalApps,
	parsePlatformMode,
	PlatformMode,
	remoteAppPath,
	serializeLocalApps,
} from '../common/actionPlatformBackend.js';
import { contextDocument, IActionPlatformContextEntries, IActionPlatformContextEntry } from '../common/actionPlatformContextEntries.js';
import { readJsonWithBackup, writeJsonSafely } from '../common/actionPlatformSafeJson.js';
import { PLATFORM_TOML_FILENAME } from '../common/actionPlatformToml.js';
import { IActionPlatformAppView, IActionPlatformOrganizationRow, IActionPlatformProjectRow, IWorkspaceAppRef } from '../common/actionPlatformWorkspaces.js';
import { IActionPlatformService } from './actionPlatformService.js';

export const IActionPlatformBackend = createDecorator<IActionPlatformBackend>('actionPlatformBackend');

/**
 * Picks the remote or local backend and keeps the list of local apps.
 */
export interface IActionPlatformBackend {
	readonly _serviceBrand: undefined;
	readonly mode: PlatformMode;
	readonly onDidChange: Event<void>;
	readonly current: IPlatformBackend;
	setMode(mode: PlatformMode): void;
	isConnected(): Promise<boolean>;
	access(): Promise<IBackendAccess>;
	localApps(): Promise<readonly ILocalApp[]>;
	addLocalFolders(folders: readonly URI[], group?: string): Promise<readonly ILocalApp[]>;
	removeLocalApps(paths: readonly string[]): Promise<void>;
}

class RemoteBackend implements IPlatformBackend {

	readonly mode: PlatformMode = 'remote';

	constructor(private readonly platform: IActionPlatformService) { }

	async identity(token: CancellationToken): Promise<IActionPlatformMe | undefined> {
		return await this.platform.session() ? this.platform.request<IActionPlatformMe>('/api/v1/me', {}, token) : undefined;
	}

	organizations(token: CancellationToken): Promise<IActionPlatformOrganizationRow[]> {
		return this.platform.request<IActionPlatformOrganizationRow[]>('/api/v1/organizations', {}, token);
	}

	projects(organizationId: string, token: CancellationToken): Promise<IActionPlatformProjectRow[]> {
		return this.platform.request<IActionPlatformProjectRow[]>('/api/v1/projects', { organization: organizationId }, token);
	}

	appView(ref: IWorkspaceAppRef, token: CancellationToken): Promise<IActionPlatformAppView> {
		return this.platform.request<IActionPlatformAppView>(`${remoteAppPath(ref)}/view?commits=1`, { organization: ref.organization.id }, token);
	}

	contextNotes(ref: IWorkspaceAppRef, token: CancellationToken): Promise<IActionPlatformContextEntries> {
		return this.platform.request<IActionPlatformContextEntries>(`${remoteAppPath(ref)}/context`, { organization: ref.organization.id }, token);
	}

	saveContextNote(ref: IWorkspaceAppRef, id: string | undefined, note: IContextNoteInput, token: CancellationToken): Promise<IActionPlatformContextEntry> {
		const path = id ? `${remoteAppPath(ref)}/context/${encodeURIComponent(id)}` : `${remoteAppPath(ref)}/context`;

		return this.platform.request<IActionPlatformContextEntry>(path, { organization: ref.organization.id, method: id ? 'PATCH' : 'POST', body: note }, token);
	}

	async deleteContextNote(ref: IWorkspaceAppRef, id: string, token: CancellationToken): Promise<void> {
		await this.platform.request(`${remoteAppPath(ref)}/context/${encodeURIComponent(id)}`, { organization: ref.organization.id, method: 'DELETE' }, token);
	}
}

class LocalBackend implements IPlatformBackend {

	readonly mode: PlatformMode = 'local';

	constructor(
		private readonly apps: () => Promise<readonly ILocalApp[]>,
		private readonly fileService: IFileService,
	) { }

	async identity(): Promise<IActionPlatformMe> {
		return { user: { id: 'local', name: localize('actionPlatform.local.user', "Local") }, organization: null, scope: [...LOCAL_SCOPES] };
	}

	async organizations(): Promise<IActionPlatformOrganizationRow[]> {
		return [LOCAL_ORGANIZATION];
	}

	async projects(organizationId: string): Promise<IActionPlatformProjectRow[]> {
		return organizationId === LOCAL_ORGANIZATION.id ? localProjects(await this.apps()) : [];
	}

	async appView(ref: IWorkspaceAppRef): Promise<IActionPlatformAppView> {
		return { detail: { url: ref.app.url ?? '', default_branch: ref.app.default_branch } };
	}

	async contextNotes(ref: IWorkspaceAppRef): Promise<IActionPlatformContextEntries> {
		return { items: await this.readNotes(ref), can_write: true, can_delete: true };
	}

	private async readNotes(ref: IWorkspaceAppRef): Promise<IActionPlatformContextEntry[]> {
		const folder = this.contextFolder(ref);

		if (!await this.fileService.exists(folder)) {
			return [];
		}

		const stat = await this.fileService.resolve(folder, { resolveMetadata: true });
		const files = (stat.children ?? []).filter(child => child.isFile && isContextFileName(child.name));
		const notes = await Promise.all(files.map(async file => parseContextFile(file.name, (await this.fileService.readFile(file.resource)).value.toString(), new Date(file.mtime ?? 0).toISOString())));

		return notes.sort((a, b) => a.title.localeCompare(b.title));
	}

	async saveContextNote(ref: IWorkspaceAppRef, id: string | undefined, note: IContextNoteInput): Promise<IActionPlatformContextEntry> {
		const folder = this.contextFolder(ref);
		let name = id && isContextFileName(id) ? id : undefined;

		if (!name) {
			const taken = new Set((await this.readNotes(ref)).map(entry => entry.id));

			name = contextFileName(note.title, taken);
		}

		const entry: IActionPlatformContextEntry = { id: name, title: note.title, body: note.body, tags: note.tags, updated_at: new Date().toISOString() };

		await this.fileService.writeFile(joinPath(folder, name), VSBuffer.fromString(contextDocument(entry)));

		return entry;
	}

	async deleteContextNote(ref: IWorkspaceAppRef, id: string): Promise<void> {
		if (!isContextFileName(id)) {
			throw new Error(localize('actionPlatform.local.badNote', "Unknown note {0}.", id));
		}

		await this.fileService.del(joinPath(this.contextFolder(ref), id));
	}

	private contextFolder(ref: IWorkspaceAppRef): URI {
		if (!ref.app.path) {
			throw new Error(localize('actionPlatform.local.noFolder', "{0} has no local folder.", ref.app.name));
		}

		return joinPath(URI.file(ref.app.path), ...LOCAL_CONTEXT_FOLDER);
	}
}

class ActionPlatformBackend extends Disposable implements IActionPlatformBackend {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly remote: RemoteBackend;
	private readonly local: LocalBackend;
	private readonly file: URI;
	private _mode: PlatformMode;
	private cache: Promise<readonly ILocalApp[]> | undefined;
	private writes: Promise<unknown> = Promise.resolve();

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IEnvironmentService environmentService: IEnvironmentService,
	) {
		super();
		this.file = joinPath(dirname(environmentService.userRoamingDataHome), 'actionPlatform', LOCAL_APPS_FILENAME);
		this._mode = parsePlatformMode(this.storageService.get(ACTION_PLATFORM_MODE_KEY, StorageScope.APPLICATION));
		this.remote = new RemoteBackend(platform);
		this.local = new LocalBackend(() => this.localApps(), fileService);
	}

	get mode(): PlatformMode {
		return this._mode;
	}

	get current(): IPlatformBackend {
		return this._mode === 'local' ? this.local : this.remote;
	}

	setMode(mode: PlatformMode): void {
		if (mode === this._mode) {
			return;
		}

		this._mode = mode;
		this.storageService.store(ACTION_PLATFORM_MODE_KEY, mode, StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._onDidChange.fire();
	}

	async isConnected(): Promise<boolean> {
		return (await this.access()).connected;
	}

	async access(): Promise<IBackendAccess> {
		return backendAccess(this._mode, this._mode === 'local' ? undefined : await this.platform.session().catch(() => undefined));
	}

	localApps(): Promise<readonly ILocalApp[]> {
		this.cache ??= this.read();

		return this.cache;
	}

	async addLocalFolders(folders: readonly URI[], group?: string): Promise<readonly ILocalApp[]> {
		const current = await this.localApps();
		const known = new Set(current.map(app => app.path));
		const added: ILocalApp[] = [];

		for (const folder of folders) {
			if (known.has(folder.fsPath)) {
				continue;
			}

			known.add(folder.fsPath);
			added.push(await this.describe(folder, group?.trim() || DEFAULT_LOCAL_GROUP));
		}

		if (added.length) {
			await this.write([...current, ...added]);
		}

		return added;
	}

	async removeLocalApps(paths: readonly string[]): Promise<void> {
		const drop = new Set(paths);
		const current = await this.localApps();

		await this.write(current.filter(app => !drop.has(app.path)));
	}

	private async read(): Promise<readonly ILocalApp[]> {
		try {
			return parseLocalApps(await readJsonWithBackup(async resource => (await this.fileService.readFile(resource)).value.toString(), this.file));
		} catch {
			return [];
		}
	}

	private async write(apps: readonly ILocalApp[]): Promise<void> {
		this.cache = Promise.resolve(apps);

		const write = this.writes.then(() => writeJsonSafely(this.fileService, this.file, serializeLocalApps(apps)));

		this.writes = write.catch(() => undefined);
		await write;
		this._onDidChange.fire();
	}

	private async describe(folder: URI, group: string): Promise<ILocalApp> {
		const toml = joinPath(folder, PLATFORM_TOML_FILENAME);
		const text = await this.fileService.exists(toml) ? (await this.fileService.readFile(toml)).value.toString() : undefined;
		const url = await this.git(folder, ['git', 'remote', 'get-url', 'origin']);
		const head = await this.git(folder, ['git', 'symbolic-ref', 'refs/remotes/origin/HEAD']);

		return {
			path: folder.fsPath,
			name: localAppName(text, basename(folder)),
			group,
			url: url?.trim() || undefined,
			defaultBranch: head ? defaultBranchFrom(head) : undefined,
		};
	}

	private async git(folder: URI, argv: readonly string[]): Promise<string | undefined> {
		if (!this.platform.supportsGit) {
			return undefined;
		}

		const result = await this.platform.runCommand({ cwd: folder.fsPath, argv, timeoutMs: 15_000 }).catch(() => undefined);

		return result?.code === 0 ? result.output : undefined;
	}
}

registerSingleton(IActionPlatformBackend, ActionPlatformBackend, InstantiationType.Delayed);
