/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { TreeView, TreeViewPane } from '../../../browser/parts/views/treeView.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import {
	Extensions as ViewExtensions,
	ITreeItem,
	ITreeViewDataProvider,
	ITreeViewDescriptor,
	IViewContainersRegistry,
	IViewsRegistry,
	TreeItemCollapsibleState,
	TreeViewItemHandleArg,
} from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { agentChangeHandle, changeCountLabel, parseAgentChangeHandle } from '../common/actionPlatformAgentChanges.js';
import { IDiffFile, parseDiffStat } from '../common/actionPlatformMissionControl.js';
import { worktreeFolderName } from '../common/actionPlatformWorktreesWorkbench.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformTaskEngine } from './actionPlatformTaskEngineService.js';
import { IActionPlatformTasksService } from './actionPlatformTasksService.js';
import { IActionPlatformWorktrees } from './actionPlatformWorktrees.js';
import { ACTION_PLATFORM_VIEW_CONTAINER_ID } from './actionPlatformWorkspacesView.js';

export const ACTION_PLATFORM_AGENT_CHANGES_VIEW_ID = 'actionPlatform.agentChanges';

const OPEN_DIFF_COMMAND = 'actionPlatform.agentChanges.openDiff';
const OPEN_FILE_COMMAND = 'actionPlatform.agentChanges.openFile';
const SHOW_SCM_COMMAND = 'actionPlatform.agentChanges.showInSourceControl';
const POLL_INTERVAL = 5_000;

const viewIcon = registerIcon('action-platform-agent-changes-view-icon', Codicon.gitCompare, localize('actionPlatform.agentChangesViewIcon', "View icon of the Agent Changes view."));

interface IWorktreeChanges {
	readonly base: string;
	readonly ref: string;
	readonly files: readonly IDiffFile[];
	readonly error?: string;
}

class AgentChangesDataProvider implements ITreeViewDataProvider {

	constructor(
		private readonly worktrees: IActionPlatformWorktrees,
		private readonly platform: IActionPlatformService,
		private readonly engine: IActionPlatformTaskEngine,
		private readonly tasks: IActionPlatformTasksService,
	) { }

	async getChildren(element?: ITreeItem): Promise<ITreeItem[]> {
		if (!element) {
			return this.worktrees.worktrees.map(worktree => ({
				handle: agentChangeHandle(worktree.path),
				label: { label: worktreeFolderName(worktree) },
				description: worktree.provider,
				tooltip: worktree.path,
				themeIcon: this.worktrees.isWorking(worktree.path) ? Codicon.loading : Codicon.sourceControl,
				collapsibleState: TreeItemCollapsibleState.Expanded,
				contextValue: 'agentChangeWorktree'
			}));
		}

		const parsed = parseAgentChangeHandle(element.handle);
		const worktree = this.worktrees.worktrees.find(candidate => candidate.path === parsed?.worktree);

		if (!parsed || parsed.path !== undefined || !worktree) {
			return [];
		}

		const changes = await this.load(worktree.path, worktree.taskId);

		if (!changes) {
			return [];
		}

		if (changes.error) {
			return [{
				handle: `${element.handle}:error`,
				label: { label: changes.error },
				themeIcon: Codicon.warning,
				collapsibleState: TreeItemCollapsibleState.None
			}];
		}

		return changes.files.map(file => {
			const resource = joinPath(URI.file(worktree.path), file.path);
			const label = localize('actionPlatform.agentChanges.diffLabel', "{0} ({1} against {2})", file.path, worktreeFolderName(worktree), changes.base);

			return {
				handle: agentChangeHandle(worktree.path, file.path),
				label: { label: basename(resource) },
				description: `${dirname(URI.file(file.path)).path.replace(/^\/$/, '')} ${changeCountLabel(file.added, file.removed)}`.trim(),
				tooltip: file.path,
				resourceUri: resource,
				collapsibleState: TreeItemCollapsibleState.None,
				contextValue: 'agentChangeFile',
				command: { id: OPEN_DIFF_COMMAND, title: label, arguments: [worktree.path, file.path, changes.ref, label] }
			};
		});
	}

	private async load(path: string, taskId: string | undefined): Promise<IWorktreeChanges | undefined> {
		if (!this.platform.supportsGit) {
			return undefined;
		}

		const lane = taskId ? this.tasks.get(taskId)?.apps.find(candidate => candidate.worktreePath === path) : undefined;
		const repository = taskId && lane ? this.engine.laneRepository(taskId, lane.appId) : undefined;

		if (!repository) {
			return this.loadSinceUpstream(path);
		}

		const base = repository.defaultBranch;
		const ref = `origin/${base}`;

		try {
			const diff = await this.platform.taskGit({ op: 'diffStat', repo: repository.repo, path, base });

			return { base, ref, files: parseDiffStat(diff.stdout), error: diff.ok ? undefined : diff.stderr.trim() };
		} catch (err) {
			return { base, ref, files: [], error: toErrorMessage(err) };
		}
	}

	private async loadSinceUpstream(path: string): Promise<IWorktreeChanges> {
		try {
			const upstream = await this.platform.taskGit({ op: 'diffStatSince', repo: path, since: 'upstream' });

			if (upstream.ok) {
				return { base: localize('actionPlatform.agentChanges.upstream', "upstream"), ref: '@{upstream}', files: parseDiffStat(upstream.stdout) };
			}

			const parent = await this.platform.taskGit({ op: 'diffStatSince', repo: path, since: 'parent' });
			const base = localize('actionPlatform.agentChanges.parent', "previous commit");

			return { base, ref: 'HEAD~', files: parseDiffStat(parent.stdout), error: parent.ok ? undefined : parent.stderr.trim() };
		} catch (err) {
			return { base: '', ref: 'HEAD', files: [], error: toErrorMessage(err) };
		}
	}
}

class ActionPlatformAgentChangesContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformAgentChanges';

	private readonly poll = this._register(new MutableDisposable<IntervalTimer>());

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IActionPlatformWorktrees worktrees: IActionPlatformWorktrees,
		@IActionPlatformService platform: IActionPlatformService,
		@IActionPlatformTaskEngine engine: IActionPlatformTaskEngine,
		@IActionPlatformTasksService tasks: IActionPlatformTasksService,
	) {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).get(ACTION_PLATFORM_VIEW_CONTAINER_ID);

		if (!container) {
			return;
		}

		const treeView = this._register(instantiationService.createInstance(TreeView, ACTION_PLATFORM_AGENT_CHANGES_VIEW_ID, localize('actionPlatform.agentChangesView', "Agent Changes")));

		treeView.showCollapseAllAction = true;
		treeView.dataProvider = new AgentChangesDataProvider(worktrees, platform, engine, tasks);

		this._register(worktrees.onDidChange(() => treeView.refresh()));
		this._register(treeView.onDidChangeVisibility(visible => this.updatePolling(visible, () => treeView.refresh())));

		if (treeView.visible) {
			this.updatePolling(true, () => treeView.refresh());
		}

		const descriptor: ITreeViewDescriptor = {
			id: ACTION_PLATFORM_AGENT_CHANGES_VIEW_ID,
			name: localize2('actionPlatform.agentChangesView', "Agent Changes"),
			ctorDescriptor: new SyncDescriptor(TreeViewPane),
			containerIcon: viewIcon,
			canToggleVisibility: true,
			canMoveView: true,
			treeView,
			order: 10
		};
		const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);

		viewsRegistry.registerViews([descriptor], container);
		viewsRegistry.registerViewWelcomeContent(ACTION_PLATFORM_AGENT_CHANGES_VIEW_ID, {
			content: localize('actionPlatform.agentChangesEmpty', "No agent worktrees yet. Changes made by agents appear here.")
		});
	}

	private updatePolling(visible: boolean, refresh: () => void): void {
		if (!visible) {
			this.poll.clear();

			return;
		}

		const timer = new IntervalTimer();

		timer.cancelAndSet(refresh, POLL_INTERVAL);
		this.poll.value = timer;
	}
}

registerWorkbenchContribution2(ActionPlatformAgentChangesContribution.ID, ActionPlatformAgentChangesContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");
const inView = ContextKeyExpr.equals('view', ACTION_PLATFORM_AGENT_CHANGES_VIEW_ID);
const onFile = ContextKeyExpr.and(inView, ContextKeyExpr.equals('viewItem', 'agentChangeFile'));
const onWorktree = ContextKeyExpr.and(inView, ContextKeyExpr.equals('viewItem', 'agentChangeWorktree'));

registerAction2(class extends Action2 {
	constructor() {
		super({ id: OPEN_DIFF_COMMAND, title: localize2('actionPlatform.agentChanges.openDiff', "Open Diff"), category, f1: false });
	}

	async run(accessor: ServicesAccessor, worktree: string, path: string, ref: string, label: string): Promise<void> {
		const resource = joinPath(URI.file(worktree), path);

		await accessor.get(IEditorService).openEditor({
			original: { resource: resource.with({ scheme: 'git', query: JSON.stringify({ path: resource.fsPath, ref }) }) },
			modified: { resource },
			label,
			options: { pinned: true },
		});
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: OPEN_FILE_COMMAND,
			title: localize2('actionPlatform.agentChanges.openFile', "Open File"),
			category,
			f1: false,
			menu: { id: MenuId.ViewItemContext, when: onFile, group: '1_open', order: 1 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const parsed = parseAgentChangeHandle(arg?.$treeItemHandle);

		if (parsed?.path !== undefined) {
			await accessor.get(IEditorService).openEditor({ resource: joinPath(URI.file(parsed.worktree), parsed.path) });
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: SHOW_SCM_COMMAND,
			title: localize2('actionPlatform.agentChanges.showScm', "Show in Source Control"),
			category,
			f1: false,
			menu: [
				{ id: MenuId.ViewItemContext, when: onFile, group: '2_scm', order: 1 },
				{ id: MenuId.ViewItemContext, when: onWorktree, group: '2_scm', order: 1 }
			]
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(ICommandService).executeCommand('workbench.view.scm');
	}
});
