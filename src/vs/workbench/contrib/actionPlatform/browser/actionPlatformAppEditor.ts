/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/actionPlatformApp.css';
import { $, append, clearNode, Dimension, EventType, getActiveElement, isHTMLElement, isHTMLInputElement, isHTMLTextAreaElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ACTION_PLATFORM_NEW_TASK_COMMAND } from '../common/actionPlatformTasks.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorExtensions, EditorInputCapabilities, IEditorFactoryRegistry, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { TreeViewItemHandleArg } from '../../../common/views.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ActionPlatformCommands } from '../common/actionPlatform.js';
import { IActionPlatformMe, nextTabIndex, scopeAccess, TOKEN_SCOPES } from '../common/actionPlatformApp.js';
import { nextPollDelay } from '../common/actionPlatformPipelines.js';
import { IActionPlatformAppView } from '../common/actionPlatformWorkspaces.js';
import { IMarkdownRendererService } from '../../../../platform/markdown/browser/markdownRenderer.js';
import { AppTab, AppUi, IAppPageHost, IAppRequestOptions } from './actionPlatformAppParts.js';
import { AppContextTab } from './actionPlatformAppContext.js';
import { IActionPlatformSession } from './actionPlatformAuthenticationProvider.js';
import { webPath } from './actionPlatformDelivery.js';
import { IActionPlatformDocuments } from './actionPlatformDocuments.js';
import { appPath } from './actionPlatformPipelines.js';
import { IActionPlatformAppIssues } from './actionPlatformAppIssues.js';
import { AppIssuesTab, AppServerOnlyTab } from './actionPlatformAppLocalTabs.js';
import { IActionPlatformBackend } from './actionPlatformBackendService.js';
import { IActionPlatformService } from './actionPlatformService.js';
import { IActionPlatformWorkspaces, IWorkspaceApp } from './actionPlatformWorkspaces.js';
import { ACTION_PLATFORM_WORKSPACES_VIEW_ID, appFromHandle } from './actionPlatformWorkspacesView.js';

export const ACTION_PLATFORM_OPEN_APP_COMMAND = 'actionPlatform.openApp';

const POLL_BACKOFF = { min: 15_000, max: 5 * 60_000 };

const appEditorIcon = registerIcon('action-platform-app-editor-icon', Codicon.package, localize('actionPlatform.appEditorIcon', "Icon of the Action Platform App editor."));

const TAB_FACTORIES: readonly ((host: IAppPageHost) => AppTab)[] = [
	host => new AppContextTab(host),
	host => new AppIssuesTab(host),
];

const LOCAL_TAB_FACTORIES: readonly ((host: IAppPageHost) => AppTab)[] = [
	...TAB_FACTORIES,
	host => new AppServerOnlyTab(host),
];

export class ActionPlatformAppInput extends EditorInput {

	static readonly ID = 'workbench.input.actionPlatformApp';

	readonly resource = undefined;

	constructor(readonly appKey: string, private readonly appName: string) {
		super();
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly;
	}

	override get typeId(): string {
		return ActionPlatformAppInput.ID;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof ActionPlatformAppInput && other.appKey === this.appKey);
	}

	override getName(): string {
		return this.appName;
	}

	override getTitle(): string {
		return localize('actionPlatform.appEditorTitle', "{0} · Action Platform App", this.appName);
	}

	override getIcon(): ThemeIcon {
		return appEditorIcon;
	}

	override async resolve(): Promise<null> {
		return null;
	}
}

export class ActionPlatformAppEditor extends EditorPane {

	static readonly ID = 'workbench.editor.actionPlatformApp';

	private root: HTMLElement | undefined;
	private session: IActionPlatformSession | undefined;
	private sessionLoaded = false;
	private app: IWorkspaceApp | undefined;
	private me: IActionPlatformMe | undefined;
	private defaultBranch: string | undefined;
	private tabs: AppTab[] = [];
	private tabIndex = 0;
	private message: string | undefined;
	private delay = POLL_BACKOFF.min;
	private readonly tabStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly renderStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly poller = this._register(new RunOnceScheduler(() => this.poll(), POLL_BACKOFF.min));
	private focusTargets = new Map<string, HTMLElement>();

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IActionPlatformService private readonly platform: IActionPlatformService,
		@IActionPlatformWorkspaces private readonly workspaces: IActionPlatformWorkspaces,
		@IActionPlatformDocuments private readonly documents: IActionPlatformDocuments,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ICommandService private readonly commandService: ICommandService,
		@IMarkdownRendererService private readonly markdownRenderer: IMarkdownRendererService,
		@IActionPlatformBackend private readonly backend: IActionPlatformBackend,
		@IActionPlatformAppIssues private readonly appIssues: IActionPlatformAppIssues,
	) {
		super(ActionPlatformAppEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.root = append(parent, $('.action-platform-app'));
		this._register(this.platform.onDidChangeSessions(() => this.loadSession()));
		this._register(this.backend.onDidChange(() => this.loadSession()));
		this._register(this.workspaces.onDidChange(() => {
			if (!this.app && this.input instanceof ActionPlatformAppInput) {
				this.bind(this.input);
			} else {
				this.render();
			}
		}));
		this.loadSession();
	}

	override async setInput(input: ActionPlatformAppInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.bind(input);
	}

	override clearInput(): void {
		this.app = undefined;
		this.tabStore.clear();
		this.tabs = [];
		this.poller.cancel();
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);

		if (visible) {
			this.poller.schedule(0);
		} else {
			this.poller.cancel();
		}
	}

	override layout(dimension: Dimension): void {
		if (!this.root) {
			return;
		}

		this.root.style.height = `${dimension.height}px`;
		this.root.classList.toggle('narrow', dimension.width < 720);
	}

	override focus(): void {
		super.focus();
		this.focusTargets.get(`tab:${this.tabIndex}`)?.focus();
	}

	private get local(): boolean {
		return this.backend.mode === 'local';
	}

	private get connected(): boolean {
		return this.local || !!this.session;
	}

	private async loadSession(): Promise<void> {
		this.session = await this.platform.session();
		this.sessionLoaded = true;

		if (this.input instanceof ActionPlatformAppInput) {
			this.bind(this.input);
		} else {
			this.render();
		}
	}

	private bind(input: ActionPlatformAppInput): void {
		const app = this.workspaces.find(input.appKey);
		const store = new DisposableStore();

		this.app = app;
		this.me = undefined;
		this.defaultBranch = undefined;
		this.message = undefined;
		this.tabStore.value = store;
		this.tabs = app && this.connected ? (this.local ? LOCAL_TAB_FACTORIES : TAB_FACTORIES).map(create => store.add(create(this.host(app)))) : [];
		this.tabIndex = Math.min(this.tabIndex, Math.max(0, this.tabs.length - 1));
		this.render();

		if (app && this.connected) {
			this.loadHeader(app);
			this.delay = POLL_BACKOFF.min;
			this.poller.schedule(0);
		}
	}

	private host(app: IWorkspaceApp): IAppPageHost {
		return {
			app,
			access: () => scopeAccess(this.me),
			backend: () => this.backend.current,
			issues: () => this.appIssues.list(app, CancellationToken.None),
			openUrl: async url => { await this.openerService.open(URI.parse(url), { openExternal: true }); },
			request: <T>(path: string, options?: IAppRequestOptions) => this.platform.request<T>(`${appPath(app)}/${path}`, { organization: app.organization.id, method: options?.method, body: options?.body }, CancellationToken.None),
			render: () => {
				if (this.app === app) {
					this.render();
				}
			},
			focus: focusId => this.focusTargets.get(focusId)?.focus(),
			toast: message => {
				this.message = message;
				this.render();
			},
			openWeb: page => this.openWeb(app, page),
			copy: text => this.clipboardService.writeText(text),
			openDocument: (path, content, languageId) => this.documents.open(path, content, languageId),
			newTask: async description => { await this.commandService.executeCommand(ACTION_PLATFORM_NEW_TASK_COMMAND, { appKey: app.key, description }); },
		};
	}

	private async loadHeader(app: IWorkspaceApp): Promise<void> {
		const organization = app.organization.id;
		const [me, view] = this.local ? await Promise.all([
			this.backend.current.identity(CancellationToken.None),
			this.backend.current.appView(app, CancellationToken.None),
		]) : await Promise.all([
			this.platform.request<IActionPlatformMe>('/api/v1/me', { organization }, CancellationToken.None).catch(() => undefined),
			this.platform.request<IActionPlatformAppView>(`${appPath(app)}/view?commits=1`, { organization }, CancellationToken.None).catch(() => undefined),
		]);

		if (this.app !== app) {
			return;
		}

		this.me = me;
		this.defaultBranch = view?.detail.default_branch;
		this.render();
	}

	private async poll(): Promise<void> {
		const tab = this.tabs[this.tabIndex];

		if (!tab || !this.isVisible()) {
			return;
		}

		try {
			const result = await tab.refresh();

			this.delay = nextPollDelay(this.delay, result, POLL_BACKOFF);
		} finally {
			if (this.isVisible() && this.tabs[this.tabIndex] === tab) {
				this.poller.schedule(this.delay);
			}
		}
	}

	private async openWeb(app: IWorkspaceApp, page: string): Promise<void> {
		const url = await this.platform.webUrl(webPath(app, page));

		if (url) {
			await this.openerService.open(URI.parse(url), { openExternal: true });
		}
	}

	private selectTab(index: number, focus: boolean): void {
		if (index === this.tabIndex) {
			return;
		}

		this.tabIndex = index;
		this.message = undefined;
		this.delay = POLL_BACKOFF.min;
		this.render();

		if (focus) {
			this.focusTargets.get(`tab:${index}`)?.focus();
		}

		this.poller.schedule(0);
	}

	private render(): void {
		if (!this.root) {
			return;
		}

		const focused = getActiveElement();
		const inside = isHTMLElement(focused) && this.root.contains(focused);
		const focusId = inside ? focused.dataset.focus : undefined;
		const selection = inside && (isHTMLInputElement(focused) || isHTMLTextAreaElement(focused)) ? [focused.selectionStart, focused.selectionEnd] : undefined;
		const store = new DisposableStore();
		const ui = new AppUi(store, this.markdownRenderer);

		this.renderStore.value = store;
		this.focusTargets = ui.focusTargets;
		clearNode(this.root);
		this.renderStrip(this.root);

		const main = append(this.root, $('.ap-app-main'));

		if (!this.sessionLoaded) {
			append(main, $('.ap-app-state')).textContent = localize('actionPlatform.app.loading', "Loading…");
		} else if (!this.connected) {
			const empty = append(main, $('.ap-app-state'));

			append(empty, $('div')).textContent = localize('actionPlatform.app.signIn', "Sign in to Action Platform to see this app.");
			ui.button(empty, '.ap-app-btn.primary', 'signIn', localize('actionPlatform.app.signInButton', "Sign In"), () => this.commandService.executeCommand(ActionPlatformCommands.ShowWelcome));
		} else if (!this.app) {
			append(main, $('.ap-app-state')).textContent = this.workspaces.loading
				? localize('actionPlatform.app.loadingApps', "Loading apps…")
				: this.workspaces.error ?? localize('actionPlatform.app.notFound', "This app is not available to this account.");
		} else {
			this.renderPage(main, this.app, ui);
		}

		if (focusId) {
			const target = this.focusTargets.get(focusId);

			target?.focus();

			if (selection && (isHTMLInputElement(target) || isHTMLTextAreaElement(target))) {
				target.setSelectionRange(selection[0], selection[1]);
			}
		}
	}

	private renderStrip(container: HTMLElement): void {
		const strip = append(container, $('.ap-app-strip'));
		const dot = append(strip, $('span.ap-app-dot'));

		dot.classList.toggle('off', !this.connected);

		if (this.local) {
			append(strip, $('span')).textContent = localize('actionPlatform.app.localMode', "Local mode, no Action Platform server");
		} else if (this.session) {
			const who = append(strip, $('span'));

			who.append(localize('actionPlatform.app.signedInAs', "Signed in as "));
			append(who, $('b')).textContent = this.session.account.label;
			append(strip, $('span.ap-app-faint')).textContent = this.session.server.replace(/^https?:\/\//, '');
		} else {
			append(strip, $('span')).textContent = localize('actionPlatform.app.signedOut', "Not signed in");
		}

		const crumb = this.app ? `${this.app.organization.name} / ${this.app.project.name} / ${this.app.app.name}` : '';

		append(strip, $('span.ap-app-faint.ap-app-end')).textContent = crumb ? localize('actionPlatform.app.brandCrumb', "Action Studio · {0}", crumb) : localize('actionPlatform.app.brand', "Action Studio");
	}

	private renderPage(container: HTMLElement, app: IWorkspaceApp, ui: AppUi): void {
		this.renderHeader(container, app, ui);

		if (this.message) {
			const toast = append(container, $('.ap-app-toast'));

			toast.setAttribute('role', 'status');
			append(toast, $('span')).textContent = this.message;

			const close = ui.button(toast, '.ap-app-close', 'toast:close', '×', () => {
				this.message = undefined;
				this.render();
			});

			close.setAttribute('aria-label', localize('actionPlatform.app.dismiss', "Dismiss message"));
		}

		const tablist = append(container, $('.ap-app-tabs'));

		tablist.setAttribute('role', 'tablist');
		tablist.setAttribute('aria-label', localize('actionPlatform.app.sections', "App sections"));

		this.tabs.forEach((tab, index) => {
			const selected = index === this.tabIndex;
			const button = ui.button(tablist, `.ap-app-tab${selected ? '.active' : ''}`, `tab:${index}`, tab.label(), () => this.selectTab(index, false));

			button.id = `ap-app-tab-${tab.id}`;
			button.setAttribute('role', 'tab');
			button.setAttribute('aria-selected', String(selected));
			button.setAttribute('aria-controls', 'ap-app-panel');
			button.tabIndex = selected ? 0 : -1;
			ui.listen(button, EventType.KEY_DOWN, e => {
				const event = new StandardKeyboardEvent(e as KeyboardEvent);
				const next = nextTabIndex(index, event.browserEvent.key, this.tabs.length);

				if (next !== undefined) {
					event.preventDefault();
					this.selectTab(next, true);
				}
			});
		});

		const tab = this.tabs[this.tabIndex];
		const panel = append(container, $('.ap-app-panel'));

		panel.id = 'ap-app-panel';
		panel.setAttribute('role', 'tabpanel');

		if (tab) {
			panel.setAttribute('aria-labelledby', `ap-app-tab-${tab.id}`);
			tab.render(panel, ui);
		}

		append(container, $('.ap-app-footer')).textContent = localize('actionPlatform.app.later', "Deploy, rollback, create release, pull requests and services arrive in later releases.");
	}

	private renderHeader(container: HTMLElement, app: IWorkspaceApp, ui: AppUi): void {
		const header = append(container, $('.ap-app-header'));
		const title = append(header, $('.ap-app-title-block'));
		const line = append(title, $('.ap-app-row'));
		const git = this.workspaces.git(app.key);
		const cloned = this.workspaces.isCloned(app);

		append(line, $('span.ap-app-title')).textContent = app.app.name;

		if (cloned && git?.repository) {
			const state = append(line, $(`span.ap-app-badge.${git.dirty ? 'warn' : 'ok'}`));

			state.textContent = git.dirty ? localize('actionPlatform.app.dirty', "Dirty") : localize('actionPlatform.app.clean', "Clean");
			state.title = git.dirty ? localize('actionPlatform.app.dirtyTitle', "The local clone has uncommitted changes") : localize('actionPlatform.app.cleanTitle', "The local clone has no uncommitted changes");
		}

		if (this.defaultBranch) {
			append(line, $('span.ap-app-badge.info.ap-app-mono')).textContent = localize('actionPlatform.app.defaultBranch', "default: {0}", this.defaultBranch);
		}

		append(title, $('.ap-app-path.ap-app-mono')).textContent = cloned ? app.folder.fsPath : `${app.project.slug || app.project.name}/${app.app.name}`;

		const access = scopeAccess(this.me);

		if (access.known) {
			const scopes = append(header, $('.ap-app-row'));

			append(scopes, $('span.ap-app-label.ap-app-inline')).textContent = localize('actionPlatform.app.tokenScopes', "Token scopes");

			for (const scope of TOKEN_SCOPES) {
				const granted = access[scope];
				const pill = append(scopes, $(`span.ap-app-scope.ap-app-mono${granted ? '.granted' : ''}`));

				pill.textContent = scope;
				pill.title = granted
					? localize('actionPlatform.app.scopeGranted', "{0} scope granted", scope)
					: localize('actionPlatform.app.scopeMissing', "Needs {0} scope", scope);
			}
		}

		const buttons = append(header, $('.ap-app-row'));
		const open = ui.button(buttons, '.ap-app-btn.primary', 'header:open', localize('actionPlatform.app.openWorkspace', "Open Workspace"), () => this.workspaces.openApp(app, false));

		ui.block(open, cloned ? undefined : localize('actionPlatform.app.notCloned', "Clone this app from the Workspaces page first"));
		const web = ui.button(buttons, '.ap-app-btn', 'header:web', localize('actionPlatform.app.openOnWeb', "Open on Web"), () => this.openWeb(app, ''));

		ui.block(web, this.local ? localize('actionPlatform.app.webRequiresServer', "Requires an Action Platform server") : undefined);

		const task = ui.button(buttons, '.ap-app-btn', 'header:task', localize('actionPlatform.app.newTask', "New Task"), () => this.commandService.executeCommand(ACTION_PLATFORM_NEW_TASK_COMMAND, { appKey: app.key }));

		ui.block(task, cloned ? undefined : localize('actionPlatform.app.notCloned', "Clone this app from the Workspaces page first"));
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(ActionPlatformAppEditor, ActionPlatformAppEditor.ID, localize('actionPlatform.appEditor', "Action Platform App")),
	[new SyncDescriptor(ActionPlatformAppInput)]
);

interface ISerializedAppInput {
	readonly key: string;
	readonly name: string;
}

class ActionPlatformAppInputSerializer implements IEditorSerializer {

	canSerialize(): boolean {
		return true;
	}

	serialize(input: EditorInput): string | undefined {
		if (!(input instanceof ActionPlatformAppInput)) {
			return undefined;
		}

		const data: ISerializedAppInput = { key: input.appKey, name: input.getName() };

		return JSON.stringify(data);
	}

	deserialize(instantiationService: IInstantiationService, raw: string): ActionPlatformAppInput | undefined {
		try {
			const data: ISerializedAppInput = JSON.parse(raw);

			return typeof data.key === 'string' ? new ActionPlatformAppInput(data.key, String(data.name ?? data.key)) : undefined;
		} catch {
			return undefined;
		}
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(ActionPlatformAppInput.ID, ActionPlatformAppInputSerializer);

export function openAppEditor(editorService: IEditorService, app: IWorkspaceApp): Promise<unknown> {
	return editorService.openEditor(new ActionPlatformAppInput(app.key, app.app.name), { pinned: true });
}

interface IAppPick extends IQuickPickItem {
	readonly app: IWorkspaceApp;
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ACTION_PLATFORM_OPEN_APP_COMMAND,
			title: localize2('actionPlatform.openApp', "Open App"),
			category: localize2('actionPlatform.category', "Action Platform"),
			icon: Codicon.package,
			f1: true,
			menu: { id: MenuId.ViewItemContext, when: ContextKeyExpr.and(ContextKeyExpr.equals('view', ACTION_PLATFORM_WORKSPACES_VIEW_ID), ContextKeyExpr.regex('viewItem', /^app-/)), group: 'inline', order: 0 }
		});
	}

	async run(accessor: ServicesAccessor, arg?: TreeViewItemHandleArg | string): Promise<unknown> {
		const workspaces = accessor.get(IActionPlatformWorkspaces);
		const editorService = accessor.get(IEditorService);
		const quickInputService = accessor.get(IQuickInputService);
		let app = typeof arg === 'string' ? workspaces.find(arg) : appFromHandle(workspaces, arg);

		if (!app) {
			const picks: IAppPick[] = workspaces.apps().map(candidate => ({
				label: candidate.app.name,
				description: `${candidate.organization.name} / ${candidate.project.name}`,
				app: candidate,
			}));
			const picked = await quickInputService.pick(picks, { placeHolder: localize('actionPlatform.pickApp', "Select an app to open"), matchOnDescription: true });

			app = picked?.app;
		}

		return app ? openAppEditor(editorService, app) : undefined;
	}
});
