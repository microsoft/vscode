/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ITreeItem, TreeViewItemHandleArg } from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import {
	CiState,
	ciStateOf,
	IActionPlatformLogChunk,
	IActionPlatformPipelineRun,
	IActionPlatformPipelines,
	IActionPlatformPullRequest,
	IActionPlatformPullRequestPage,
	latestRunFor,
	nextPollDelay,
	openPullRequestFor,
} from '../common/actionPlatformPipelines.js';
import { githubRepository } from '../common/actionPlatformAppIssues.js';
import { ACTION_PLATFORM_LOCAL_MODE_CONTEXT, ghRunsArgv, parseGhRuns, remoteAppPath } from '../common/actionPlatformBackend.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { AppSyncStatus } from '../common/actionPlatformWorkspaces.js';
import { IActionPlatformDocuments } from './actionPlatformDocuments.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';
import { ACTION_PLATFORM_CLONED_APP_ITEM, appFromHandle, appTreeContributors } from './actionPlatformWorkspacesView.js';

const POLL_BACKOFF = { min: 30_000, max: 10 * 60_000 };
const MAX_APPS_PER_POLL = 25;

export interface IAppCi {
	readonly branch?: string;
	readonly run?: IActionPlatformPipelineRun;
	readonly pullRequest?: IActionPlatformPullRequest;
	readonly error?: string;
}

export const enum ActionPlatformPipelineCommands {
	ShowActions = 'actionPlatform.pipelines.showActions',
	OpenLog = 'actionPlatform.pipelines.openLog',
	OpenRun = 'actionPlatform.pipelines.openRun',
	Rerun = 'actionPlatform.pipelines.rerun',
	OpenPullRequest = 'actionPlatform.pipelines.openPullRequest',
	Refresh = 'actionPlatform.pipelines.refresh',
}

export const IActionPlatformPipelinesService = createDecorator<IActionPlatformPipelinesService>('actionPlatformPipelines');

export interface IActionPlatformPipelinesService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	state(key: string): IAppCi | undefined;
	currentApp(): IWorkspaceApp | undefined;
	refresh(apps?: readonly IWorkspaceApp[]): Promise<void>;
	resolveApp(arg: TreeViewItemHandleArg | undefined): IWorkspaceApp | undefined;
}

export function appPath(app: IWorkspaceApp): string {
	return remoteAppPath(app);
}

export class ActionPlatformPipelinesService extends Disposable implements IActionPlatformPipelinesService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly states = new Map<string, IAppCi>();
	private readonly poller: RunOnceScheduler;
	private delay = POLL_BACKOFF.min;
	private polling = false;

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IEditorService private readonly editorService: IEditorService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
	) {
		super();
		this.poller = this._register(new RunOnceScheduler(() => this.poll(), this.delay));
		this._register(this.workspaces.onDidChange(() => {
			if (!this.workspaces.loading && !this.poller.isScheduled() && !this.polling) {
				this.poller.schedule(1000);
			}
		}));
		this._register(this.editorService.onDidActiveEditorChange(() => this._onDidChange.fire()));
		this._register(this.contextService.onDidChangeWorkspaceFolders(() => this.poller.schedule(500)));
	}

	state(key: string): IAppCi | undefined {
		return this.states.get(key);
	}

	resolveApp(arg: TreeViewItemHandleArg | undefined): IWorkspaceApp | undefined {
		return appFromHandle(this.workspaces, arg) ?? this.currentApp();
	}

	currentApp(): IWorkspaceApp | undefined {
		const active = this.editorService.activeEditor;
		const appKey = (active as { readonly appKey?: unknown } | undefined)?.appKey;
		const shown = typeof appKey === 'string' ? this.workspaces.apps().find(app => app.key === appKey) : undefined;

		if (shown) {
			return shown;
		}

		const resource = active?.resource;
		const folder = resource ? this.contextService.getWorkspaceFolder(resource) : undefined;
		const folders = folder ? [folder.uri] : this.contextService.getWorkspace().folders.map(f => f.uri);

		for (const uri of folders) {
			const app = this.workspaces.findByFolder(uri);

			if (app) {
				return app;
			}
		}

		return undefined;
	}

	async refresh(apps?: readonly IWorkspaceApp[]): Promise<void> {
		const targets = apps ?? this.pollTargets();
		let changed = false;

		await Promise.all(targets.map(async app => {
			const next = await this.fetch(app);
			const previous = this.states.get(app.key);

			if (JSON.stringify(previous) !== JSON.stringify(next)) {
				changed = true;
				this.states.set(app.key, next);
			}
		}));

		if (changed) {
			this._onDidChange.fire();
		}

		const running = targets.some(app => ciStateOf(this.states.get(app.key)?.run) === CiState.Running);
		const failed = targets.some(app => !!this.states.get(app.key)?.error);

		this.delay = nextPollDelay(this.delay, { running, changed, failed }, POLL_BACKOFF);
	}

	private async poll(): Promise<void> {
		this.polling = true;

		try {
			if (await this.backend.isConnected()) {
				await this.refresh();
			}
		} finally {
			this.polling = false;
			this.poller.schedule(this.delay);
		}
	}

	private async fetchLocal(app: IWorkspaceApp, branch: string | undefined): Promise<IAppCi> {
		if (!branch || !githubRepository(app.app.url)) {
			return { branch };
		}

		try {
			const result = await this.platform.runCommand({ cwd: app.folder.fsPath, argv: ghRunsArgv(branch), timeoutMs: 30_000 });

			return result.code === 0 ? { branch, run: latestRunFor(parseGhRuns(result.output), branch) } : { branch, error: result.output.trim().split('\n')[0] };
		} catch (err) {
			return { branch, error: toErrorMessage(err) };
		}
	}

	private pollTargets(): IWorkspaceApp[] {
		const current = this.currentApp();
		const cloned = this.workspaces.apps().filter(app => this.workspaces.status(app.key) !== AppSyncStatus.NotCloned && app.key !== current?.key);

		return (current ? [current, ...cloned] : cloned).slice(0, MAX_APPS_PER_POLL);
	}

	private async fetch(app: IWorkspaceApp): Promise<IAppCi> {
		const branch = this.workspaces.git(app.key)?.branch;
		const organization = app.organization.id;

		if (this.backend.mode === 'local') {
			return this.fetchLocal(app, branch);
		}

		try {
			const [pipelines, pulls] = await Promise.all([
				this.platform.request<IActionPlatformPipelines>(`${appPath(app)}/ci/runs?limit=20`, { organization }, CancellationToken.None),
				branch ? this.platform.request<IActionPlatformPullRequestPage>(`${appPath(app)}/pull-requests?per=10&head=${encodeURIComponent(branch)}`, { organization }, CancellationToken.None).catch(() => undefined) : undefined
			]);

			return { branch, run: latestRunFor(pipelines.runs, branch), pullRequest: openPullRequestFor(pulls?.items ?? [], branch) };
		} catch (err) {
			return { branch, error: toErrorMessage(err) };
		}
	}
}

registerSingleton(IActionPlatformPipelinesService, ActionPlatformPipelinesService, InstantiationType.Delayed);

const ciIcons: Record<CiState, ThemeIcon | undefined> = {
	[CiState.None]: undefined,
	[CiState.Running]: { id: Codicon.loading.id, color: { id: 'charts.blue' } },
	[CiState.Success]: { id: Codicon.passFilled.id, color: { id: 'charts.green' } },
	[CiState.Failure]: { id: Codicon.error.id, color: { id: 'charts.red' } },
	[CiState.Cancelled]: { id: Codicon.circleSlash.id, color: { id: 'descriptionForeground' } },
	[CiState.Unknown]: { id: Codicon.question.id, color: { id: 'descriptionForeground' } },
};

export function ciLabel(state: CiState): string {
	switch (state) {
		case CiState.None: return localize('actionPlatform.ci.none', "No pipeline runs");
		case CiState.Running: return localize('actionPlatform.ci.running', "Pipeline running");
		case CiState.Success: return localize('actionPlatform.ci.success', "Pipeline passed");
		case CiState.Failure: return localize('actionPlatform.ci.failure', "Pipeline failed");
		case CiState.Cancelled: return localize('actionPlatform.ci.cancelled', "Pipeline cancelled");
		case CiState.Unknown: return localize('actionPlatform.ci.unknown', "Pipeline status unknown");
	}
}

class ActionPlatformPipelinesContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformPipelines';

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IActionPlatformPipelinesService private readonly pipelines: IActionPlatformPipelinesService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
	) {
		super();
		this._register(appTreeContributors.register({
			onDidChange: pipelines.onDidChange,
			decorate: (app, item) => this.decorate(app, item)
		}));
		this._register(pipelines.onDidChange(() => this.updateEntry()));
		this.updateEntry();
	}

	private decorate(app: IWorkspaceApp, item: ITreeItem): void {
		const ci = this.pipelines.state(app.key);
		const state = ciStateOf(ci?.run);
		const icon = ciIcons[state];

		if (!ci || !icon) {
			return;
		}

		item.themeIcon = icon;

		if (item.tooltip instanceof MarkdownString) {
			item.tooltip.appendMarkdown('\n\n');
			item.tooltip.appendText(ci.run ? localize('actionPlatform.ci.tooltip', "{0}: #{1} on {2}", ciLabel(state), ci.run.number, ci.run.branch ?? '') : ciLabel(state));

			if (ci.pullRequest) {
				item.tooltip.appendMarkdown('\n\n');
				item.tooltip.appendText(localize('actionPlatform.pr.tooltip', "Pull request #{0}: {1}", ci.pullRequest.number, ci.pullRequest.title));
			}
		}
	}

	private updateEntry(): void {
		const app = this.pipelines.currentApp();
		const ci = app ? this.pipelines.state(app.key) : undefined;

		if (!app || !ci) {
			this.entry.clear();

			return;
		}

		const state = ciStateOf(ci.run);
		const icon = state === CiState.Running ? '$(loading~spin)' : `$(${ciIcons[state]?.id ?? Codicon.circleLargeOutline.id})`;
		const parts = [`${icon} ${ci.branch ? `${app.app.name} \u00b7 ${ci.branch}` : app.app.name}`];

		if (ci.pullRequest) {
			parts.push(`$(git-pull-request) #${ci.pullRequest.number}`);
		}

		const tooltip = [ciLabel(state), ci.pullRequest ? localize('actionPlatform.pr.status', "Pull request #{0} ({1})", ci.pullRequest.number, ci.pullRequest.state) : undefined, ci.error].filter(Boolean).join('\n');
		const entry = {
			name: localize('actionPlatform.ci.statusName', "Action Platform Pipeline"),
			text: parts.join('  '),
			ariaLabel: tooltip,
			tooltip,
			command: ActionPlatformPipelineCommands.ShowActions,
			kind: state === CiState.Failure ? 'error' as const : undefined
		};

		if (this.entry.value) {
			this.entry.value.update(entry);
		} else {
			this.entry.value = this.statusbarService.addEntry(entry, 'actionPlatform.ci', StatusbarAlignment.LEFT, -1);
		}
	}
}

registerWorkbenchContribution2(ActionPlatformPipelinesContribution.ID, ActionPlatformPipelinesContribution, WorkbenchPhase.AfterRestored);

const category = localize2('actionPlatform.category', "Action Platform");

function requireApp(accessor: ServicesAccessor, arg: TreeViewItemHandleArg | undefined): IWorkspaceApp | undefined {
	const app = accessor.get(IActionPlatformPipelinesService).resolveApp(arg);

	if (!app) {
		accessor.get(INotificationService).info(localize('actionPlatform.noApp', "Open an Action Platform app folder first."));
	}

	return app;
}

async function latestRun(accessor: ServicesAccessor, app: IWorkspaceApp): Promise<IActionPlatformPipelineRun | undefined> {
	const pipelines = accessor.get(IActionPlatformPipelinesService);
	const notificationService = accessor.get(INotificationService);

	await pipelines.refresh([app]);

	const run = pipelines.state(app.key)?.run;

	if (!run) {
		notificationService.info(localize('actionPlatform.noRun', "{0} has no pipeline run for this branch.", app.app.name));
	}

	return run;
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformPipelineCommands.ShowActions, title: localize2('actionPlatform.ci.showActions', "Pipeline and Pull Request"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInputService = accessor.get(IQuickInputService);
		const commandService = accessor.get(ICommandService);
		const items: (IQuickPickItem & { command: string })[] = [
			{ label: localize('actionPlatform.ci.openLog', "Open Run Log"), command: ActionPlatformPipelineCommands.OpenLog },
			{ label: localize('actionPlatform.ci.openRun', "Open Pipeline"), command: ActionPlatformPipelineCommands.OpenRun },
			{ label: localize('actionPlatform.ci.rerun', "Rerun Pipeline"), command: ActionPlatformPipelineCommands.Rerun },
			{ label: localize('actionPlatform.ci.openPr', "Open Pull Request"), command: ActionPlatformPipelineCommands.OpenPullRequest },
			{ label: localize('actionPlatform.ci.refresh', "Refresh Pipeline Status"), command: ActionPlatformPipelineCommands.Refresh }
		];
		const picked = await quickInputService.pick(items, { canPickMany: false });

		if (picked) {
			await commandService.executeCommand(picked.command);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ActionPlatformPipelineCommands.Refresh, title: localize2('actionPlatform.ci.refreshTitle', "Refresh Pipeline Status"), category, f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IActionPlatformPipelinesService).refresh();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformPipelineCommands.OpenLog,
			title: localize2('actionPlatform.ci.openLogTitle', "Open Run Log"),
			category,
			f1: true,
			menu: { id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: '3_ci', order: 1 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const app = requireApp(accessor, arg);
		const platform = accessor.get(IActionPlatformService);
		const backend = accessor.get(IActionPlatformBackend);
		const documents = accessor.get(IActionPlatformDocuments);
		const notificationService = accessor.get(INotificationService);
		const run = app && await latestRun(accessor, app);

		if (!app || !run) {
			return;
		}

		try {
			if (backend.mode === 'local') {
				const log = await platform.runCommand({ cwd: app.folder.fsPath, argv: ['gh', 'run', 'view', String(run.number), '--log'], timeoutMs: 60_000 });

				await documents.open(`${app.app.name}/runs/${run.number}.log`, log.output, 'log');

				return;
			}

			const chunk = await platform.request<IActionPlatformLogChunk>(
				`${appPath(app)}/ci/runs/${run.number}/log?tail=true&job=${encodeURIComponent(run.job)}`,
				{ organization: app.organization.id },
				CancellationToken.None
			);

			await documents.open(`${app.app.name}/runs/${run.job || 'run'}-${run.number}.log`, chunk.text, 'log');
		} catch (err) {
			notificationService.error(localize('actionPlatform.ci.logFailed', "Could not read the run log: {0}", toErrorMessage(err)));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformPipelineCommands.OpenRun,
			title: localize2('actionPlatform.ci.openRunTitle', "Open Pipeline"),
			category,
			f1: true,
			menu: { id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: '3_ci', order: 2 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const app = requireApp(accessor, arg);
		const platform = accessor.get(IActionPlatformService);
		const openerService = accessor.get(IOpenerService);
		const run = app && await latestRun(accessor, app);
		const url = run?.url ?? (app && await platform.webUrl(`/projects/${encodeURIComponent(app.project.id)}/apps/${encodeURIComponent(app.app.id)}/pipelines`));

		if (url) {
			await openerService.open(URI.parse(url), { openExternal: true });
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformPipelineCommands.Rerun,
			title: localize2('actionPlatform.ci.rerunTitle', "Rerun Pipeline"),
			category,
			f1: true,
			precondition: ContextKeyExpr.not(ACTION_PLATFORM_LOCAL_MODE_CONTEXT),
			menu: { id: MenuId.ViewItemContext, when: ContextKeyExpr.and(ACTION_PLATFORM_CLONED_APP_ITEM, ContextKeyExpr.not(ACTION_PLATFORM_LOCAL_MODE_CONTEXT)), group: '3_ci', order: 3 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const app = requireApp(accessor, arg);
		const platform = accessor.get(IActionPlatformService);
		const pipelines = accessor.get(IActionPlatformPipelinesService);
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const dialogService = accessor.get(IDialogService);
		const notificationService = accessor.get(INotificationService);

		if (!app) {
			return;
		}

		const ref = workspaces.git(app.key)?.branch;

		if (!ref) {
			notificationService.info(localize('actionPlatform.ci.noBranch', "{0} has no checked out branch to run the pipeline on.", app.app.name));

			return;
		}

		const { confirmed } = await dialogService.confirm({
			message: localize('actionPlatform.ci.rerunConfirm', "Run the pipeline of {0} on {1}?", app.app.name, ref),
			primaryButton: localize({ key: 'actionPlatform.ci.rerunButton', comment: ['&& denotes a mnemonic'] }, "&&Run")
		});

		if (!confirmed) {
			return;
		}

		try {
			await platform.request(`${appPath(app)}/ci/run`, { organization: app.organization.id, method: 'POST', body: { ref } }, CancellationToken.None);
			await pipelines.refresh([app]);
		} catch (err) {
			notificationService.error(localize('actionPlatform.ci.rerunFailed', "Could not start the pipeline: {0}", toErrorMessage(err)));
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ActionPlatformPipelineCommands.OpenPullRequest,
			title: localize2('actionPlatform.ci.openPrTitle', "Open Pull Request"),
			category,
			f1: true,
			menu: { id: MenuId.ViewItemContext, when: ACTION_PLATFORM_CLONED_APP_ITEM, group: '3_ci', order: 4 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg): Promise<void> {
		const app = requireApp(accessor, arg);
		const pipelines = accessor.get(IActionPlatformPipelinesService);
		const openerService = accessor.get(IOpenerService);
		const notificationService = accessor.get(INotificationService);

		if (!app) {
			return;
		}

		await pipelines.refresh([app]);

		const pullRequest = pipelines.state(app.key)?.pullRequest;

		if (!pullRequest) {
			notificationService.info(localize('actionPlatform.ci.noPr', "{0} has no open pull request for this branch.", app.app.name));

			return;
		}

		await openerService.open(URI.parse(pullRequest.url), { openExternal: true });
	}
});
