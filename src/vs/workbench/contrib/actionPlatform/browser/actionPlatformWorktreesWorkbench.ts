/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceWorker } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { parse } from '../../../../base/common/glob.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename, isEqual, isEqualOrParent, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorResourceAccessor, IEditorIdentifier, SideBySideEditor } from '../../../common/editor.js';
import { IDecorationData, IDecorationsService } from '../../../services/decorations/common/decorations.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import {
	ActionPlatformAgentSettings,
	branchFromHead,
	DEFAULT_FOLLOW_MAX_PREVIEW_TABS,
	IActionPlatformWorktree,
	laneWorktrees,
	selectFollowTab,
	watcherExcludeGlobs,
	worktreeAppFromPath,
	worktreeFolderName,
	worktreeFoldersToAdd,
	worktreeFoldersToRemove,
} from '../common/actionPlatformWorktreesWorkbench.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorktrees } from './actionPlatformWorktrees.js';

const ADD_WORKTREE_COMMAND = 'actionPlatform.worktrees.add';
const REMOVE_WORKTREE_COMMAND = 'actionPlatform.worktrees.remove';
const TOGGLE_FOLLOW_COMMAND = 'actionPlatform.worktrees.toggleFollow';

const WORKING_TIMEOUT = 10_000;
const WATCH_BATCH_DELAY = 250;

const category = localize2('actionPlatform.category', "Action Platform");

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'actionPlatform',
	properties: {
		[ActionPlatformAgentSettings.FollowMode]: {
			type: 'boolean',
			default: false,
			description: localize('actionPlatform.agents.followMode', "Open each file an agent edits as a diff tab, without taking focus.")
		},
		[ActionPlatformAgentSettings.AddWorktreesToWorkspace]: {
			type: 'boolean',
			default: true,
			description: localize('actionPlatform.agents.addWorktreesToWorkspace', "Add agent worktrees to the current window as workspace folders named after the app and branch.")
		},
		[ActionPlatformAgentSettings.FollowMaxPreviewTabs]: {
			type: 'number',
			default: DEFAULT_FOLLOW_MAX_PREVIEW_TABS,
			minimum: 1,
			description: localize('actionPlatform.agents.followMaxPreviewTabs', "Maximum number of diff tabs opened by Follow agent. Follow only closes tabs it opened itself.")
		},
		[ActionPlatformAgentSettings.WatcherExcludes]: {
			type: 'array',
			items: { type: 'string' },
			default: [],
			description: localize('actionPlatform.agents.watcherExcludes', "Glob patterns ignored when watching agent worktrees, in addition to node_modules, .git, dist, build and out.")
		}
	}
});

class ActionPlatformWorktreesWorkbench extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformWorktreesWorkbench';

	private readonly watchers = this._register(new DisposableMap<string, IDisposable>());
	private readonly addedFolders = new Set<string>();
	private readonly followTabs = new Map<string, IEditorIdentifier>();
	private readonly statusEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private readonly _onDidChangeDecorations = this._register(new Emitter<readonly URI[]>());

	constructor(
		@IActionPlatformWorktrees private readonly worktrees: IActionPlatformWorktrees,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IFileService private readonly fileService: IFileService,
		@IEditorService private readonly editorService: IEditorService,
		@IDecorationsService decorationsService: IDecorationsService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IActionPlatformTasksService private readonly tasks: IActionPlatformTasksService,
		@IActionPlatformTaskEngine taskEngine: IActionPlatformTaskEngine,
	) {
		super();

		this._register(this.tasks.onDidChangeTasks(() => this.updateLanes()));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.updateLanes()));
		this._register(taskEngine.onDidChangeLane(change => {
			if (change.lane.worktreePath) {
				this.updateLanes();
				this.worktrees.setWorking(change.lane.worktreePath, change.lane.status === 'running');
			}
		}));
		void this.tasks.ready.then(() => this.updateLanes());

		this._register(decorationsService.registerDecorationsProvider({
			label: localize('actionPlatform.worktrees.decorations', "Agent Worktrees"),
			onDidChange: this._onDidChangeDecorations.event,
			provideDecorations: uri => this.provideDecoration(uri)
		}));

		this._register(this.worktrees.onDidChange(() => this.update()));
		this._register(this.editorService.onDidCloseEditor(event => this.forgetFollowTab(event.editor.resource)));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ActionPlatformAgentSettings.WatcherExcludes)) {
				this.watchers.clearAndDisposeAll();
				this.update();
			}
		}));

		this.update();
	}

	private updateLanes(): void {
		const folderPaths = this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath);

		this.worktrees.setLaneWorktrees(laneWorktrees(this.tasks.tasks, folderPaths));
	}

	private update(): void {
		const worktrees = this.worktrees.worktrees;
		const paths = new Set(worktrees.map(worktree => worktree.path));

		for (const path of [...this.watchers.keys()]) {
			if (!paths.has(path)) {
				this.watchers.deleteAndDispose(path);
			}
		}

		for (const worktree of worktrees) {
			if (!this.watchers.has(worktree.path)) {
				this.watchers.set(worktree.path, this.watch(worktree));
			}
		}

		this.updateStatus();
		this._onDidChangeDecorations.fire(worktrees.map(worktree => URI.file(worktree.path)));
		void this.syncFolders(worktrees);
	}

	private async syncFolders(worktrees: readonly IActionPlatformWorktree[]): Promise<void> {
		const folderPaths = this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri.fsPath);
		const remove = worktreeFoldersToRemove(folderPaths, [...this.addedFolders], worktrees);

		for (const path of remove) {
			this.addedFolders.delete(path);
		}

		if (remove.length) {
			await this.workspaceEditingService.removeFolders(remove.map(path => URI.file(path)), { donotNotifyError: true });
		}

		if (!this.configurationService.getValue<boolean>(ActionPlatformAgentSettings.AddWorktreesToWorkspace)) {
			return;
		}

		const add = worktreeFoldersToAdd([...folderPaths, ...this.addedFolders], worktrees);

		if (!add.length) {
			return;
		}

		for (const worktree of add) {
			this.addedFolders.add(worktree.path);
		}

		await this.workspaceEditingService.addFolders(add.map(worktree => ({ uri: URI.file(worktree.path), name: worktreeFolderName(worktree) })), true);
	}

	private watch(worktree: IActionPlatformWorktree): IDisposable {
		const store = new DisposableStore();
		const root = URI.file(worktree.path);
		const excludes = watcherExcludeGlobs(this.configurationService.getValue<string[]>(ActionPlatformAgentSettings.WatcherExcludes) ?? []);
		const excluded = excludes.map(pattern => parse(pattern));
		const idle = store.add(new MutableDisposable());
		const worker = store.add(new RunOnceWorker<URI>(resources => this.onWorktreeChanged(worktree, resources, idle), WATCH_BATCH_DELAY));
		store.add(this.fileService.watch(root, { recursive: true, excludes }));
		store.add(this.fileService.onDidFilesChange(event => {
			if (!event.affects(root)) {
				return;
			}

			for (const resource of [...event.rawAdded, ...event.rawUpdated]) {
				if (isEqualOrParent(resource, root) && !excluded.some(matches => matches(resource.path))) {
					worker.work(resource);
				}
			}
		}));

		return store;
	}

	private onWorktreeChanged(worktree: IActionPlatformWorktree, resources: URI[], idle: MutableDisposable<IDisposable>): void {
		if (!worktree.provider) {
			this.worktrees.setWorking(worktree.path, true);

			const handle = setTimeout(() => this.worktrees.setWorking(worktree.path, false), WORKING_TIMEOUT);
			idle.value = toDisposable(() => clearTimeout(handle));
		}

		if (!this.configurationService.getValue<boolean>(ActionPlatformAgentSettings.FollowMode)) {
			return;
		}

		void this.followAll(worktree, resources);
	}

	private async followAll(worktree: IActionPlatformWorktree, resources: URI[]): Promise<void> {
		const seen = new Set<string>();

		for (const resource of resources) {
			if (!seen.has(resource.toString())) {
				seen.add(resource.toString());
				await this.follow(worktree, resource);
			}
		}
	}

	private async follow(worktree: IActionPlatformWorktree, resource: URI): Promise<void> {
		const stat = await this.fileService.stat(resource).catch(() => undefined);

		if (!stat?.isFile) {
			return;
		}

		const key = resource.toString();
		const developerTabs = this.editorService.editors
			.filter(editor => ![...this.followTabs.values()].some(tab => tab.editor === editor))
			.map(editor => EditorResourceAccessor.getCanonicalUri(editor, { supportSideBySide: SideBySideEditor.PRIMARY })?.toString())
			.filter((uri): uri is string => !!uri);
		const max = this.configurationService.getValue<number>(ActionPlatformAgentSettings.FollowMaxPreviewTabs) ?? DEFAULT_FOLLOW_MAX_PREVIEW_TABS;
		const selection = selectFollowTab([...this.followTabs.keys()], developerTabs, key, max);

		if (!selection.open) {
			return;
		}

		const close = selection.close.map(tab => this.followTabs.get(tab)).filter((tab): tab is IEditorIdentifier => !!tab);

		for (const tab of selection.close) {
			this.followTabs.delete(tab);
		}

		if (close.length) {
			await this.editorService.closeEditors(close, { preserveFocus: true });
		}

		const pane = await this.editorService.openEditor({
			original: { resource: resource.with({ scheme: 'git', query: JSON.stringify({ path: resource.fsPath, ref: 'HEAD' }) }) },
			modified: { resource },
			label: localize('actionPlatform.worktrees.followLabel', "{0} ({1})", basename(resource), worktreeFolderName(worktree)),
			options: { preserveFocus: true, pinned: true, revealIfOpened: true }
		});

		if (pane?.input && pane.group) {
			this.followTabs.delete(key);
			this.followTabs.set(key, { editor: pane.input, groupId: pane.group.id });
		}
	}

	private forgetFollowTab(resource: URI | undefined): void {
		if (resource) {
			this.followTabs.delete(resource.toString());
		}
	}

	private provideDecoration(uri: URI): IDecorationData | undefined {
		const worktree = this.worktrees.worktrees.find(candidate => isEqual(uri, URI.file(candidate.path)));

		if (!worktree || !this.worktrees.isWorking(worktree.path)) {
			return undefined;
		}

		return {
			letter: Codicon.loading,
			tooltip: localize('actionPlatform.worktrees.working', "Agent working: {0}", worktree.provider ?? worktreeFolderName(worktree))
		};
	}

	private updateStatus(): void {
		const working = this.worktrees.worktrees.filter(worktree => this.worktrees.isWorking(worktree.path)).length;

		if (!working) {
			this.statusEntry.clear();

			return;
		}

		const label = working === 1
			? localize('actionPlatform.worktrees.oneWorking', "1 agent working")
			: localize('actionPlatform.worktrees.manyWorking', "{0} agents working", working);
		const text = `$(sync~spin) ${label}`;
		const entry = {
			name: localize('actionPlatform.worktrees.statusName', "Agents Working"),
			text,
			ariaLabel: label,
			command: 'actionPlatform.openMissionControl'
		};

		if (this.statusEntry.value) {
			this.statusEntry.value.update(entry);
		} else {
			this.statusEntry.value = this.statusbarService.addEntry(entry, 'actionPlatform.worktrees.working', StatusbarAlignment.LEFT, 10);
		}
	}
}

registerWorkbenchContribution2(ActionPlatformWorktreesWorkbench.ID, ActionPlatformWorktreesWorkbench, WorkbenchPhase.AfterRestored);

async function readBranch(fileService: IFileService, root: URI): Promise<string | undefined> {
	const dotGit = joinPath(root, '.git');

	try {
		const stat = await fileService.stat(dotGit);
		let gitDir = dotGit;

		if (stat.isFile) {
			const content = (await fileService.readFile(dotGit)).value.toString();
			const match = /^gitdir:\s*(?<dir>.+)$/m.exec(content);

			if (!match?.groups) {
				return undefined;
			}

			const dir = match.groups.dir.trim();
			gitDir = dir.startsWith('/') || /^[a-zA-Z]:/.test(dir) ? URI.file(dir) : joinPath(root, dir);
		}

		return branchFromHead((await fileService.readFile(joinPath(gitDir, 'HEAD'))).value.toString());
	} catch {
		return undefined;
	}
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ADD_WORKTREE_COMMAND, title: localize2('actionPlatform.worktrees.add', "Add Worktree Folder"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const fileDialogService = accessor.get(IFileDialogService);
		const fileService = accessor.get(IFileService);
		const quickInputService = accessor.get(IQuickInputService);
		const worktrees = accessor.get(IActionPlatformWorktrees);
		const picked = await fileDialogService.showOpenDialog({
			canSelectFolders: true,
			canSelectFiles: false,
			canSelectMany: false,
			title: localize('actionPlatform.worktrees.pickFolder', "Select a Worktree Folder")
		});
		const root = picked?.[0];

		if (!root) {
			return;
		}

		const branch = await quickInputService.input({
			prompt: localize('actionPlatform.worktrees.branchPrompt', "Branch of the worktree"),
			value: await readBranch(fileService, root) ?? basename(root)
		});

		if (!branch) {
			return;
		}

		worktrees.register({ path: root.fsPath, app: worktreeAppFromPath(root.fsPath), branch });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: REMOVE_WORKTREE_COMMAND, title: localize2('actionPlatform.worktrees.remove', "Remove Worktree Folder"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const worktrees = accessor.get(IActionPlatformWorktrees);
		const picked = await quickInputService.pick(worktrees.worktrees.map(worktree => ({ label: worktreeFolderName(worktree), description: worktree.path, path: worktree.path })), {
			placeHolder: localize('actionPlatform.worktrees.removePlaceholder', "Select a worktree folder to remove from the window")
		});

		if (picked) {
			worktrees.unregister(picked.path);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: TOGGLE_FOLLOW_COMMAND, title: localize2('actionPlatform.worktrees.toggleFollow', "Toggle Follow Agent"), category, f1: true });
	}

	run(accessor: ServicesAccessor): Promise<void> {
		const configurationService = accessor.get(IConfigurationService);

		return configurationService.updateValue(ActionPlatformAgentSettings.FollowMode, !configurationService.getValue<boolean>(ActionPlatformAgentSettings.FollowMode));
	}
});
