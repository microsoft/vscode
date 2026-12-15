/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformTasks.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { AGENT_CLIS, IToolDetection } from '../../../../platform/actionPlatformRequest/common/actionPlatformAgentProcess.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import {
	ActionPlatformTaskSettings,
	ISetupCheck,
	ITaskDefaults,
	QUICK_SETUP_DONE_KEY,
	resetToRecommended,
	resolveDefaults,
	SetupCheckId,
	setupChecks,
} from '../common/actionPlatformDefaults.js';
import { ActionPlatformWorkspaceSettings } from '../common/actionPlatformWorkspaces.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces } from './actionPlatformWorkspaces.js';

export const ACTION_PLATFORM_QUICK_SETUP_COMMAND = 'actionPlatform.quickSetup';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'actionPlatformTasks',
	title: localize('actionPlatform.tasksConfigurationTitle', "Action Platform Tasks and Agents"),
	type: 'object',
	properties: {
		[ActionPlatformTaskSettings.AppRefreshInterval]: { type: 'number', default: 15, minimum: 5, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.app.refreshInterval', "Seconds between refreshes of the App page.") },
		[ActionPlatformTaskSettings.PipelinesLogMaxLines]: { type: 'number', default: 20000, minimum: 100, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.pipelines.logMaxLines', "Maximum lines kept from a pipeline log.") },
		[ActionPlatformTaskSettings.BaseBranch]: { type: 'string', default: 'develop', scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.baseBranch', "Branch that task branches start from.") },
		[ActionPlatformTaskSettings.BranchPattern]: { type: 'string', default: 'feature/{issue}-{slug}', scope: ConfigurationScope.APPLICATION, markdownDescription: localize('actionPlatform.tasks.branchPattern', "Name of task branches. `{issue}` is the issue number and `{slug}` comes from the task title.") },
		[ActionPlatformTaskSettings.WorktreeFolder]: { type: 'string', default: '.worktrees', scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.worktreeFolder', "Folder inside each app where task worktrees are created.") },
		[ActionPlatformTaskSettings.MaxRetries]: { type: 'number', default: 6, minimum: 0, maximum: 20, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.maxRetries', "Automatic retries after failing tests or CI before a lane is blocked.") },
		[ActionPlatformTaskSettings.CiPollInterval]: { type: 'number', default: 20, minimum: 5, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.ciPollInterval', "Seconds between CI checks of a task branch.") },
		[ActionPlatformTaskSettings.QualityChecks]: { type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.qualityChecks', "Run the lint, type check and format check scripts of the project before a task is pushed.") },
		[ActionPlatformTaskSettings.Autonomous]: { type: 'boolean', default: false, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.autonomous', "Run tasks end to end without asking: agents never ask permission, quality checks and the automatic review are on, and the pull request is merged and deployed to the deploy scope when one is set.") },
		[ActionPlatformTaskSettings.AutoReview]: { type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.autoReview', "After CI passes, the agent reviews its own pull request (smart-review-pr) and fixes what it finds.") },
		[ActionPlatformTaskSettings.AutoDeploy]: { type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.autoDeploy', "After CI, create a test release from the task branch, deploy it to the test scope, merge the pull request and then release and deploy to production, all through the platform and without asking.") },
		[ActionPlatformTaskSettings.DeployScope]: { type: 'string', default: '', scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.deployScope', "Test scope that automatic deploys go to, for example dev. Empty uses the platform's non-production scope.") },
		[ActionPlatformTaskSettings.TokenBudget]: { type: 'number', default: 0, minimum: 0, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.tokenBudget', "Input and output tokens a task may use across its agent runs. At 80% a warning is logged; at the limit no new agent run starts and the lane is blocked. 0 turns the budget off.") },
		[ActionPlatformTaskSettings.DefaultProvider]: { type: 'string', default: '', enum: ['', ...AGENT_CLIS], scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.defaultProvider', "Agent used for new tasks. Empty uses the first detected of claude, codex, gemini and copilot.") },
		[ActionPlatformTaskSettings.Models]: { type: 'object', default: {}, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.models', "Model per agent provider, for example {\"claude\": \"sonnet\"}.") },
		[ActionPlatformTaskSettings.MaxParallel]: { type: 'number', default: 3, minimum: 1, maximum: 16, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.maxParallel', "Agents that run at the same time.") },
		[ActionPlatformTaskSettings.PermissionPolicy]: { type: 'string', default: 'recommended', enum: ['recommended', 'strict', 'allowAll'], scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.permissionPolicy', "What agents may do without asking. Strict also asks before running commands. Allow All never asks and lets agents run any tool and command.") },
		[ActionPlatformTaskSettings.TimeoutMinutes]: { type: 'number', default: 60, minimum: 1, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.timeoutMinutes', "Minutes an agent run may take before it is stopped.") },
		[ActionPlatformTaskSettings.BriefingTokenBudget]: { type: 'number', default: 12000, minimum: 500, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.briefingTokenBudget', "Estimated tokens above which a briefing shows a warning.") },
		[ActionPlatformTaskSettings.OutputMaxLines]: { type: 'number', default: 10000, minimum: 100, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.outputMaxLines', "Maximum raw output lines kept per agent run.") },
		[ActionPlatformTaskSettings.FollowMode]: { type: 'boolean', default: false, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.followMode', "Open files as agents edit them.") },
		[ActionPlatformTaskSettings.CreateIssue]: { type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.tasks.createIssue', "Create a platform issue for each new task. Each task can override it.") },
		[ActionPlatformTaskSettings.BranchPatternNoIssue]: { type: 'string', default: 'feature/{slug}', scope: ConfigurationScope.APPLICATION, markdownDescription: localize('actionPlatform.tasks.branchPatternNoIssue', "Name of task branches when the task has no issue. `{slug}` comes from the task title.") },
		[ActionPlatformTaskSettings.AddWorktreesToWorkspace]: { type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.addWorktreesToWorkspace', "Add task worktrees to the workspace.") },
		[ActionPlatformTaskSettings.FollowMaxPreviewTabs]: { type: 'number', default: 3, minimum: 1, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.followMaxPreviewTabs', "Preview tabs opened by follow mode.") },
		[ActionPlatformTaskSettings.WatcherExcludes]: { type: 'array', items: { type: 'string' }, default: ['node_modules', '.git', 'dist', 'build', 'out'], scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.watcherExcludes', "Folders ignored when watching task worktrees.") },
		[ActionPlatformTaskSettings.ExecutionGuard]: { type: 'boolean', default: true, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.executionGuard', "Warn when an agent repeats the same command, file or error 3 times in a row, and stop the run at 5.") },
		[ActionPlatformTaskSettings.AutoRoute]: { type: 'boolean', default: false, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.agents.autoRoute', "When a task keeps the default provider and sets no model, pick the agent and model from the installed CLIs by task complexity and estimated cost.") },
		[ActionPlatformTaskSettings.OutputRetentionLines]: { type: 'number', default: 5000, minimum: 100, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.output.retentionLines', "Lines of agent events kept per task.") },
		[ActionPlatformTaskSettings.OutputRetentionDays]: { type: 'number', default: 14, minimum: 1, scope: ConfigurationScope.APPLICATION, description: localize('actionPlatform.output.retentionDays', "Days agent events are kept.") },
	}
});

export const IActionPlatformAgentDetection = createDecorator<IActionPlatformAgentDetection>('actionPlatformAgentDetection');

/**
 * Detection of agent CLIs, git and the platform CLI, plus the resolved task defaults.
 */
export interface IActionPlatformAgentDetection {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly current: IToolDetection | undefined;
	detect(force?: boolean): Promise<IToolDetection | undefined>;
	defaults(): ITaskDefaults;
	resetToRecommended(): Promise<void>;
}

class ActionPlatformAgentDetection extends Disposable implements IActionPlatformAgentDetection {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private pending: Promise<IToolDetection | undefined> | undefined;
	current: IToolDetection | undefined;

	constructor(
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('actionPlatform.agents') || e.affectsConfiguration('actionPlatform.tasks')) {
				this._onDidChange.fire();
			}
		}));
	}

	detect(force = false): Promise<IToolDetection | undefined> {
		if (!this.platform.supportsGit) {
			return Promise.resolve(undefined);
		}

		if (!this.pending || force) {
			this.pending = this.platform.detectTools().then(tools => {
				this.current = tools;
				this._onDidChange.fire();

				return tools;
			}, () => undefined);
		}

		return this.pending;
	}

	defaults(): ITaskDefaults {
		return resolveDefaults(key => this.configurationService.getValue(key), this.current?.clis ?? []);
	}

	async resetToRecommended(): Promise<void> {
		for (const [key] of resetToRecommended()) {
			await this.configurationService.updateValue(key, undefined, ConfigurationTarget.USER);
		}
	}
}

registerSingleton(IActionPlatformAgentDetection, ActionPlatformAgentDetection, InstantiationType.Delayed);

const quickSetupIcon = registerIcon('action-platform-quick-setup-icon', Codicon.checklist, localize('actionPlatform.quickSetupIcon', "Icon of the Action Platform Quick Setup editor."));

export class ActionPlatformQuickSetupInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformQuickSetup';

	readonly resource = undefined;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformQuickSetupInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof ActionPlatformQuickSetupInput;
	}

	override getName(): string {
		return localize('actionPlatform.quickSetupName', "Quick Setup");
	}

	override getIcon(): ThemeIcon {
		return quickSetupIcon;
	}
}

const checkNames: Record<SetupCheckId, string> = {
	[SetupCheckId.SignedIn]: localize('actionPlatform.setup.signedIn', "Signed in"),
	[SetupCheckId.Workspace]: localize('actionPlatform.setup.workspace', "Workspace and apps"),
	[SetupCheckId.Agents]: localize('actionPlatform.setup.agents', "Agent CLIs"),
	[SetupCheckId.Mcp]: localize('actionPlatform.setup.mcp', "Platform MCP"),
	[SetupCheckId.Git]: localize('actionPlatform.setup.git', "Git worktrees"),
};

const checkTexts = {
	notSignedIn: () => localize('actionPlatform.setup.notSignedIn', "Sign in first."),
	signedIn: (scopes: string) => localize('actionPlatform.setup.scopes', "Token scopes: {0}.", scopes),
	readOnly: () => localize('actionPlatform.setup.readOnly', "Read-only token: push and pull request steps will stop at \"Needs write scope\"."),
	noRoot: () => localize('actionPlatform.setup.noRoot', "Set the workspace root in the Workspaces page."),
	noApps: (root: string) => localize('actionPlatform.setup.noApps', "No app is cloned under {0} yet. Clone apps from the Workspaces page.", root),
	apps: (count: number, root: string) => localize('actionPlatform.setup.apps', "{0} cloned apps under {1}.", count, root),
	noAgents: () => localize('actionPlatform.setup.noAgents', "No agent CLI found. Install Claude Code, Codex, Gemini CLI or GitHub Copilot CLI."),
	agents: (list: string) => localize('actionPlatform.setup.agentsFound', "Found: {0}.", list),
	noMcp: () => localize('actionPlatform.setup.noMcp', "The action-platform CLI was not found. Agents get platform data in the briefing instead."),
	mcp: (version: string, providers: string) => localize('actionPlatform.setup.mcpFound', "action-platform {0}; its MCP server is configured in each task worktree for {1}.", version, providers),
	noGit: () => localize('actionPlatform.setup.noGit', "Git was not found."),
	oldGit: (version: string) => localize('actionPlatform.setup.oldGit', "{0} is too old. Install git 2.17 or newer.", version),
	git: (version: string) => localize('actionPlatform.setup.gitFound', "{0}.", version),
};

export class ActionPlatformQuickSetupEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformQuickSetup';

	private root: HTMLElement | undefined;
	private checks: ISetupCheck[] | undefined;
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformAgentDetection private readonly detection: IActionPlatformAgentDetection,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super(ActionPlatformQuickSetupEditor.ID, group, telemetryService, themeService, storage);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-tasks'));
		this._register(this.detection.onDidChange(() => this.render()));
	}

	override async setInput(input: ActionPlatformQuickSetupInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.run(false);
	}

	override layout(dimension: Dimension): void {
		if (this.root) {
			this.root.style.height = `${dimension.height}px`;
		}
	}

	private async run(force: boolean): Promise<void> {
		this.checks = undefined;
		this.render();

		const [access, tools] = await Promise.all([this.backend.access(), this.detection.detect(force)]);
		const root = this.configurationService.getValue<string>(ActionPlatformWorkspaceSettings.Root);

		this.checks = setupChecks({
			signedIn: access.connected,
			scopes: access.scopes,
			root: root || (this.workspaces.apps().length ? '~' : undefined),
			clonedApps: this.workspaces.apps().filter(app => this.workspaces.isCloned(app)).length,
			tools
		}, checkTexts);
		this.storage.store(QUICK_SETUP_DONE_KEY, true, StorageScope.APPLICATION, StorageTarget.USER);
		this.render();
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		const store = new DisposableStore();

		this.renderStore.value = store;
		clearNode(this.root);

		const page = append(this.root, $('.ap-t-page'));
		const header = append(page, $('.ap-t-header'));

		append(header, $('h1')).textContent = localize('actionPlatform.setup.title', "Quick Setup");
		append(header, $('span.ap-t-muted')).textContent = localize('actionPlatform.setup.subtitle', "Checks what tasks and local agents need. Nothing here blocks Studio.");

		const retry = append(header, $('button.ap-t-btn.ap-t-end')) as HTMLButtonElement;

		retry.textContent = localize('actionPlatform.setup.retry', "Retry");
		retry.disabled = !this.checks;
		store.add(addDisposableListener(retry, EventType.CLICK, () => this.run(true)));

		const card = append(page, $('.ap-t-card'));

		if (!this.checks) {
			append(card, $('div.ap-t-muted')).textContent = localize('actionPlatform.setup.loading', "Running checks…");
		} else {
			for (const check of this.checks) {
				const row = append(card, $('.ap-t-check'));

				append(row, $(`span.ap-t-status.${check.status}`)).textContent = check.status === 'pass' ? localize('actionPlatform.setup.pass', "Pass") : check.status === 'warn' ? localize('actionPlatform.setup.warn', "Warning") : localize('actionPlatform.setup.fail', "Fail");
				append(row, $('span.ap-t-check-name')).textContent = checkNames[check.id];
				append(row, $('span.ap-t-muted')).textContent = check.detail;
			}
		}

		this.renderDefaults(page, store);
	}

	private renderDefaults(page: HTMLElement, store: DisposableStore): void {
		const details = append(page, $('details.ap-t-card'));
		const defaults = this.detection.defaults();

		append(details, $('summary')).textContent = localize('actionPlatform.setup.defaults', "Defaults");

		const grid = append(details, $('.ap-t-grid'));
		const field = (label: string, key: ActionPlatformTaskSettings, value: string | number | boolean, options?: readonly string[]) => {
			append(grid, $('label')).textContent = label;

			if (typeof value === 'boolean') {
				const input = append(grid, $('input')) as HTMLInputElement;

				input.type = 'checkbox';
				input.checked = value;
				input.setAttribute('aria-label', label);
				store.add(addDisposableListener(input, EventType.CHANGE, () => this.configurationService.updateValue(key, input.checked, ConfigurationTarget.USER)));

				return;
			}

			if (options) {
				const select = append(grid, $('select')) as HTMLSelectElement;

				for (const option of options) {
					const element = append(select, $('option')) as HTMLOptionElement;

					element.value = option;
					element.textContent = option || localize('actionPlatform.setup.firstDetected', "First detected");
					element.selected = option === value;
				}

				select.setAttribute('aria-label', label);
				store.add(addDisposableListener(select, EventType.CHANGE, () => this.configurationService.updateValue(key, select.value, ConfigurationTarget.USER)));

				return;
			}

			const input = append(grid, $('input.ap-t-input')) as HTMLInputElement;

			input.value = String(value);
			input.setAttribute('aria-label', label);
			store.add(addDisposableListener(input, EventType.CHANGE, () => {
				const next = typeof value === 'number' ? Number(input.value) : input.value;

				this.configurationService.updateValue(key, next, ConfigurationTarget.USER);
			}));
		};

		field(localize('actionPlatform.setup.provider', "Provider"), ActionPlatformTaskSettings.DefaultProvider, this.configurationService.getValue<string>(ActionPlatformTaskSettings.DefaultProvider) ?? '', ['', ...AGENT_CLIS]);
		field(localize('actionPlatform.setup.parallel', "Run up to"), ActionPlatformTaskSettings.MaxParallel, defaults.maxParallel);
		field(localize('actionPlatform.setup.branchPattern', "Branch pattern"), ActionPlatformTaskSettings.BranchPattern, defaults.branchPattern);
		field(localize('actionPlatform.setup.createIssue', "Create platform issue"), ActionPlatformTaskSettings.CreateIssue, defaults.createIssue);
		field(localize('actionPlatform.setup.branchPatternNoIssue', "Branch pattern without issue"), ActionPlatformTaskSettings.BranchPatternNoIssue, defaults.branchPatternNoIssue);
		field(localize('actionPlatform.setup.baseBranch', "Base branch"), ActionPlatformTaskSettings.BaseBranch, defaults.baseBranch);
		field(localize('actionPlatform.setup.retries', "Retries"), ActionPlatformTaskSettings.MaxRetries, defaults.maxRetries);
		field(localize('actionPlatform.setup.policy', "Permission policy"), ActionPlatformTaskSettings.PermissionPolicy, defaults.permissionPolicy, ['recommended', 'strict', 'allowAll']);
		field(localize('actionPlatform.setup.follow', "Follow mode"), ActionPlatformTaskSettings.FollowMode, defaults.followMode);
		field(localize('actionPlatform.setup.addWorktrees', "Add worktrees to workspace"), ActionPlatformTaskSettings.AddWorktreesToWorkspace, defaults.addWorktreesToWorkspace);

		const reset = append(details, $('button.ap-t-btn')) as HTMLButtonElement;

		reset.style.marginTop = '12px';
		reset.textContent = localize('actionPlatform.setup.reset', "Reset to Recommended");
		store.add(addDisposableListener(reset, EventType.CLICK, async () => {
			try {
				await this.detection.resetToRecommended();
			} catch (err) {
				reset.title = toErrorMessage(err);
			}

			this.render();
		}));
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformQuickSetupEditor, ActionPlatformQuickSetupEditor.ID, localize('actionPlatform.quickSetupEditor', "Action Platform Quick Setup")),
	[new SyncDescriptor(ActionPlatformQuickSetupInput)]
);

class ActionPlatformQuickSetupSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(): string {
		return '';
	}

	deserialize(): ActionPlatformQuickSetupInput {
		return new ActionPlatformQuickSetupInput();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformQuickSetupInput.ID, ActionPlatformQuickSetupSerializer);

export function isQuickSetupDone(storage: IStorageService): boolean {
	return storage.getBoolean(QUICK_SETUP_DONE_KEY, StorageScope.APPLICATION, false);
}

registerAction2(class extends Action2 {
	constructor() {
		super({ id: ACTION_PLATFORM_QUICK_SETUP_COMMAND, title: localize2('actionPlatform.quickSetup', "Quick Setup"), category: localize2('actionPlatform.category', "Action Platform"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new ActionPlatformQuickSetupInput(), { pinned: true });
	}
});
