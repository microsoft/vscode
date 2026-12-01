/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { IMouseEvent } from '../../../../../base/browser/mouseEvent.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { captureAnimationTarget, triggerConfettiAnimation } from '../../../../../base/browser/ui/animations/animations.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { createInstantHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IconLabel } from '../../../../../base/browser/ui/iconLabel/iconLabel.js';
import { IListRenderer, ListDragOverEffectPosition, ListDragOverEffectType } from '../../../../../base/browser/ui/list/list.js';
import { ElementsDragAndDropData } from '../../../../../base/browser/ui/list/listView.js';
import { IAction, Separator, toAction } from '../../../../../base/common/actions.js';
import { cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../../platform/github/common/githubUrls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { GitHubItemPicker, pickGitHubItem } from '../../../../../workbench/contrib/sessions/browser/github/gitHubItemPicker.js';
import { resolveGitHubRepositoryFromGitConfig } from '../../../../../workbench/contrib/sessions/browser/gitHubRepositoryResolver.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspacesService } from '../../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { GitHubApiClient } from '../../../../../workbench/services/github/browser/githubApiClient.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { getGitHubRepositoryOfRemoteFile, getGitHubRepositoryOfUrl } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionFolderQuickPick } from '../../../../browser/sessionFolderQuickPick.js';
import { IFocusDefinition, ISessionFocus, ISessionFocusService } from '../sessionFocus.js';

function focusLabel(focus: ISessionFocus): string {
	return Object.values(focus.activity).some(entry => entry.kind === 'proposed')
		? localize('focus.pending', "{0} (review suggested links)", focus.text) : focus.text;
}

export class FocusManager extends Disposable {
	private readonly token = cancelOnDispose(this._store);
	private readonly client: Lazy<GitHubApiClient>;
	private readonly placement: { anchor: HTMLElement; anchorPosition: 'overlay' };
	private readonly list: WorkbenchList<ISessionFocus>;
	private readonly listContainer: HTMLElement;
	private readonly completing = new Set<string>();

	constructor(
		container: HTMLElement,
		private readonly preferredWorkspace: string | undefined,
		private readonly close: () => Promise<void>,
		@ISessionFocusService private readonly model: ISessionFocusService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IFileService private readonly files: IFileService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionsService private readonly sessions: ISessionsService,
		@INotificationService notifications: INotificationService,
		@IOpenerService private readonly opener: IOpenerService,
		@IEditorService private readonly editors: IEditorService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IAccessibilitySignalService private readonly accessibilitySignals: IAccessibilitySignalService,
		@ITelemetryService private readonly telemetry: ITelemetryService,
	) {
		super();
		this.client = new Lazy(() => this._register(instantiationService.createInstance(GitHubApiClient)));
		const host = DOM.append(container, DOM.$('.session-focus-manager'));
		this._register(toDisposable(() => host.remove()));
		const tools = DOM.append(host, DOM.$('.session-focus-tools'));
		const button = this._register(new Button(tools, defaultButtonStyles));
		button.label = localize('focus.add', "Add Focus...");
		const markdown = this._register(new Button(tools, { ...defaultButtonStyles, secondary: true }));
		markdown.label = localize('focus.editMarkdown', "Edit Focus Markdown");
		const hint = DOM.append(host, DOM.$('p.session-focus-hint'));
		this.listContainer = DOM.append(host, DOM.$('.session-focus-list'));
		this.placement = { anchor: button.element, anchorPosition: 'overlay' };
		const run = (action: Promise<void>) => action.catch(error => {
			if (!isCancellationError(error)) {
				notifications.error(error);
			}
		});
		this._register(button.onDidClick(() => run(this.add())));
		this._register(markdown.onDidClick(() => run(this.editMarkdown())));
		const hoverDelegate = this._register(createInstantHoverDelegate());
		const rendered = new Map<ISessionFocus, { row: HTMLElement; actionBar: ActionBar; complete: IAction }>();
		const renderTemplate = (container: HTMLElement) => {
			const store = new DisposableStore();
			const row = DOM.append(container, DOM.$('.session-focus-row'));
			const label = store.add(new IconLabel(row));
			const actions = DOM.append(row, DOM.$('.session-focus-actions'));
			const actionBar = store.add(new ActionBar(actions, { hoverDelegate, allowContextMenu: true }));
			return { store, row, label, actions, actionBar };
		};
		const renderer: IListRenderer<ISessionFocus, ReturnType<typeof renderTemplate>> = {
			templateId: 'focus',
			renderTemplate,
			renderElement: (focus, index, { row, label, actions, actionBar }) => {
				const text = focusLabel(focus);
				label.setLabel(text, undefined, { title: text });
				const complete = toAction({
					id: 'focus.complete', label: localize('focus.complete', "Mark as Done"),
					tooltip: localize('focus.completeItem', "Mark {0} as done", focus.text), class: ThemeIcon.asClassName(Codicon.check),
					run: () => run(this.complete(focus, actions)),
				});
				rendered.set(focus, { row, actionBar, complete });
				actionBar.clear();
				actionBar.push(complete, { icon: true, label: false });
				actionBar.setFocusable(this.list.getFocus()[0] === index);
			},
			disposeElement: focus => { rendered.delete(focus); },
			disposeTemplate: template => template.store.dispose(),
		};
		const rowHeight = 28;
		this.list = this._register(instantiationService.createInstance(WorkbenchList<ISessionFocus>, 'FocusPriorities', this.listContainer,
			{ getHeight: () => rowHeight, getTemplateId: () => renderer.templateId }, [renderer], {
				multipleSelectionSupport: false, horizontalScrolling: false, openOnSingleClick: true,
				identityProvider: { getId: focus => focus.id },
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: focus => focus.text },
				accessibilityProvider: { getWidgetAriaLabel: () => localize('focus.priorities', "Focus priorities, highest first"), getAriaLabel: focusLabel },
				dnd: {
					getDragURI: focus => focus.id,
					getDragLabel: focuses => focuses[0]?.text,
					onDragOver: (data, target, index) => {
						if (!(data instanceof ElementsDragAndDropData) || !target || index === undefined) {
							return false;
						}
						const from = this.list.indexOf(data.elements[0]);
						return from >= 0 && from !== index && { accept: true, effect: { type: ListDragOverEffectType.Move, position: from < index ? ListDragOverEffectPosition.After : ListDragOverEffectPosition.Before } };
					},
					drop: (data, target) => {
						if (data instanceof ElementsDragAndDropData && target) {
							const from = this.list.indexOf(data.elements[0]);
							if (from >= 0) {
								void run(this.move(this.list.element(from).id, target.id));
							}
						}
					},
					dispose: () => { },
				},
			}));
		this._register(this.list.onDidChangeFocus(({ elements }) => {
			for (const [focus, { actionBar }] of rendered) {
				actionBar.setFocusable(elements[0] === focus);
			}
		}));
		const showMenu = (focus: ISessionFocus, anchor?: HTMLElement | IMouseEvent) => {
			const index = this.list.indexOf(focus);
			this.list.reveal(index);
			const template = rendered.get(focus);
			if (!template) {
				return;
			}
			this.list.domFocus();
			this.contextMenus.showContextMenu({
				getAnchor: () => anchor ?? template.row,
				getActions: () => this.actions(focus, this.model.focuses.get(), index, template.complete),
				onHide: cancelled => { if (cancelled) { this.list.domFocus(); } },
			});
		};
		this._register(this.list.onDidOpen(({ element }) => { if (element) { showMenu(element); } }));
		this._register(this.list.onContextMenu(({ element, anchor, browserEvent }) => {
			if (element) {
				DOM.EventHelper.stop(browserEvent);
				showMenu(element, anchor);
			}
		}));
		this._register(this.list.onKeyDown(event => {
			if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
				return;
			}
			DOM.EventHelper.stop(event, true);
			const index = this.list.getFocus()[0];
			const next = index + (event.key === 'ArrowUp' ? -1 : 1);
			if (index !== undefined && next >= 0 && next < this.list.length) {
				void run(this.move(this.list.element(index).id, this.list.element(next).id));
			}
		}));
		this._register(autorun(reader => {
			const focuses = this.model.focuses.read(reader);
			hint.textContent = focuses.length
				? localize('focus.reorderHint', "Highest priority first. Drag to reorder, or select a focus for more actions.")
				: localize('focus.emptyList', "No focus priorities yet. Add a focus to get started.");
			const hadFocus = DOM.isAncestorOfActiveElement(this.listContainer);
			const oldIndex = this.list.getFocus()[0] ?? 0;
			this.list.splice(0, this.list.length, focuses);
			this.listContainer.hidden = !focuses.length;
			this.listContainer.style.height = `${focuses.length * rowHeight}px`;
			this.layout();
			if (focuses.length && !this.list.getFocus().length) {
				this.list.setFocus([Math.min(oldIndex, focuses.length - 1)]);
			}
			if (hadFocus) {
				if (focuses.length) {
					this.list.reveal(this.list.getFocus()[0]);
					this.list.domFocus();
				} else {
					button.focus();
				}
			}
		}));
	}

	layout(): void {
		this.list.layout(this.listContainer.clientHeight, this.listContainer.clientWidth);
	}

	focus(): void {
		this.placement.anchor.focus();
	}

	private async complete(focus: ISessionFocus, anchor: HTMLElement): Promise<void> {
		if (this.completing.has(focus.id)) {
			return;
		}
		const target = captureAnimationTarget(anchor);
		this.completing.add(focus.id);
		try {
			if (!await this.model.remove(focus.id) || this.token.isCancellationRequested) {
				return;
			}
		} finally {
			this.completing.delete(focus.id);
		}
		this.accessibility.status(localize('focus.completed', "Completed {0}.", focus.text));
		if (!this.accessibility.isMotionReduced()) {
			logSettingExperimentTrigger(this.telemetry, SESSIONS_MARK_AS_DONE_CONFETTI_SETTING);
			if (this.configuration.getValue<boolean>(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING)) {
				triggerConfettiAnimation(target);
				void this.accessibilitySignals.playSignal(AccessibilitySignal.confetti);
			}
		}
	}

	private async move(id: string, target: string): Promise<void> {
		await this.model.document.move(id, target);
		const focuses = this.model.focuses.get();
		const index = focuses.findIndex(f => f.id === id);
		if (index >= 0) {
			status(localize('focus.moved', "{0}, priority {1} of {2}", focuses[index].text, index + 1, focuses.length));
		}
	}

	private async editMarkdown(): Promise<void> {
		await this.model.document.ensureFile();
		if (!this.token.isCancellationRequested) {
			const resource = this.model.document.resource;
			await this.close();
			await this.editors.openEditor({ resource, options: { pinned: true } });
		}
	}

	private async add(): Promise<void> {
		const selected = await this.quickInput.pick([
			{ label: localize('focus.write', "Write a Focus"), run: () => this.configure() },
			{ label: localize('focus.fromIssue', "Use a GitHub Issue"), run: () => this.fromReference(GitHubItemPicker.Issue) },
			{ label: localize('focus.fromPullRequest', "Use a GitHub Pull Request"), run: () => this.fromReference(GitHubItemPicker.PullRequest) },
		], { ...this.placement, title: localize('focus.addTitle', "Add Focus") }, this.token);
		if (!this.token.isCancellationRequested) {
			await selected?.run();
		}
	}

	private actions(focus: ISessionFocus, order: readonly ISessionFocus[], index: number, complete: IAction): IAction[] {
		const navigation: IAction[] = [];
		if (Object.values(focus.activity).some(entry => entry.kind === 'linked')) {
			navigation.push(toAction({ id: 'focus.linkedSessions', label: localize('focus.linkedSessions', "View Linked Sessions"), run: () => this.linkedSessions(focus) }));
		}
		if (focus.reference) {
			const url = URI.parse(focus.reference.url);
			navigation.push(toAction({ id: 'focus.openReference', label: localize('focus.openReference', "Open Focus Reference"), run: () => this.opener.open(url) }));
		}
		const links = [toAction({ id: 'focus.addSession', label: localize('focus.linkSessionMenu', "Add Session to Focus..."), run: () => this.pickSession(focus.id, false) })];
		if (Object.values(focus.activity).some(entry => entry.kind === 'proposed')) {
			links.push(toAction({ id: 'focus.review', label: localize('focus.review', "Review Suggested Links"), run: () => this.pickSession(focus.id, true) }));
		}
		return Separator.join(navigation, [complete], links, [
			toAction({ id: 'focus.moveUp', label: localize('focus.moveUp', "Move Up"), enabled: index > 0, run: () => this.move(focus.id, order[index - 1].id) }),
			toAction({ id: 'focus.moveDown', label: localize('focus.moveDown', "Move Down"), enabled: index < order.length - 1, run: () => this.move(focus.id, order[index + 1].id) }),
		], [toAction({ id: 'focus.remove', label: localize('focus.remove', "Remove Focus"), run: () => this.model.remove(focus.id) })]);
	}

	private async configure(text?: string, reference?: IFocusDefinition['reference']): Promise<void> {
		const value = await this.quickInput.input({
			...this.placement,
			title: localize('focus.title', "Focus"), prompt: localize('focus.prompt', "What do you want to focus on?"), value: text,
			validateInput: async value => value.trim() ? undefined : localize('focus.empty', "Enter a focus."),
		}, this.token);
		if (!value?.trim()) {
			return;
		}
		const all = { label: localize('focus.all', "All Workspaces"), workspace: undefined };
		const scopes: { label: string; workspace: string | undefined; description?: string }[] = [all];
		if (this.workspaces.enabled.get()) {
			for (const workspace of this.workspaces.workspaces.get()) {
				if (hasWorkspaceFileExtension(workspace.uri) && !workspace.missing) {
					scopes.push({ label: workspace.name, workspace: workspace.uri.toString(), description: workspace.uri.path });
				}
			}
		}
		const activeItem = scopes.find(item => item.workspace === this.preferredWorkspace);
		const selected = scopes.length === 1 ? all : await this.quickInput.pick(scopes, { ...this.placement, title: localize('focus.scope', "Where Does This Focus Apply?"), activeItem: activeItem ?? all }, this.token);
		if (selected && !this.token.isCancellationRequested) {
			await this.model.add({ text: value.trim(), workspace: selected.workspace, reference });
		}
	}

	private async fromReference(picker: GitHubItemPicker): Promise<void> {
		const folder = await this.instantiationService.createInstance(SessionFolderQuickPick).pick({
			...this.placement,
			placeHolder: picker === GitHubItemPicker.Issue ? localize('focus.issueFolder', "Select a workspace folder to search for issues") : localize('focus.prFolder', "Select a workspace folder to search for pull requests"),
		}, this.token, this.workspaces);
		if (!folder || this.token.isCancellationRequested) {
			return;
		}
		const repo = getGitHubRepositoryOfRemoteFile(folder.folderUri) ?? getGitHubRepositoryOfUrl(folder.folderUri) ?? await resolveGitHubRepositoryFromGitConfig(this.files, folder.folderUri, ['github.com']);
		if (this.token.isCancellationRequested) {
			return;
		}
		if (!repo) {
			throw new Error(localize('focus.noGitHubRepository', "The selected folder has no github.com repository. Choose another folder or write a focus instead."));
		}
		const client = this.client.value;
		if (client.enterpriseHost) {
			throw new Error(localize('focus.host', "Using a github.com focus link requires a github.com account. You can write a focus instead."));
		}
		const selection = await this.quickInput.withQuickInputAnchor(this.placement.anchor, this.placement.anchorPosition, async () => {
			const cancellation = this.token.onCancellationRequested(() => {
				const input = this.quickInput.currentQuickInput;
				if (input?.anchor === this.placement.anchor) {
					input.hide();
				}
			});
			try {
				return await pickGitHubItem(this.commands, picker, `${repo.owner}/${repo.repo}`, 'assignedToMe');
			} finally {
				cancellation.dispose();
			}
		});
		if (!selection || this.token.isCancellationRequested) {
			return;
		}
		const ref = picker === GitHubItemPicker.PullRequest ? parseGitHubPullRequestUrl(selection.url) : parseGitHubIssueUrl(selection.url);
		if (!ref) {
			throw new Error(localize('focus.invalidReference', "The selected item does not have a valid github.com URL."));
		}
		await client.authenticate(['repo'], this.token);
		const definition = await client.withClient<IFocusDefinition>(async (client, token) => {
			const options = { caller: 'inboxFocus' };
			if (picker === GitHubItemPicker.PullRequest) {
				const result = await client.pullRequests.get(ref, ref.number, token, options);
				const branch = result.head.repo ? { repository: result.head.repo.full_name, name: result.head.ref } : undefined;
				return { text: result.title, reference: { url: result.html_url, kind: 'pr', branch } };
			}
			const result = await client.issues.get(ref, ref.number, token, options);
			return { text: result.title, reference: { url: result.html_url, kind: 'issue' } };
		}, this.token);
		if (!this.token.isCancellationRequested) {
			await this.configure(definition.text, definition.reference);
		}
	}

	private async pickSession(id: string, review: boolean): Promise<void> {
		const choices = this.management.getSessions().flatMap(session => {
			const focus = this.model.forSession(session).find(f => f.id === id);
			const entry = focus?.activity[session.sessionId];
			if (!focus || (review ? entry?.kind !== 'proposed' : entry?.kind === 'linked')) {
				return [];
			}
			return [{ label: session.title.get(), description: session.workspace.get()?.label, detail: entry?.reason ?? this.model.evidence(focus, session), session }];
		});
		const selected = await this.quickInput.pick(choices, {
			...this.placement,
			title: review ? localize('focus.review', "Review Suggested Links") : localize('focus.linkSession', "Add Session to Focus"),
			placeHolder: choices.length ? localize('focus.chooseSession', "Choose a session") : localize('focus.noSessions', "No eligible sessions"),
		}, this.token);
		if (!selected || this.token.isCancellationRequested) {
			return;
		}
		const decision = review ? await this.quickInput.pick([
			{ label: localize('focus.accept', "Accept Link"), kind: 'linked' as const },
			{ label: localize('focus.dismiss', "Dismiss for This Focus"), kind: 'dismissed' as const },
		], { ...this.placement, title: selected.label, placeHolder: selected.detail }, this.token) : { kind: 'linked' as const };
		if (decision && !this.token.isCancellationRequested) {
			if (!await this.model.setLink(id, selected.session, decision)) {
				throw new Error(localize('focus.linkChanged', "The focus or session changed. Select the session again."));
			}
		}
	}

	private async linkedSessions(focus: ISessionFocus): Promise<void> {
		const entries = Object.values(focus.activity).filter(entry => entry.kind === 'linked').map(entry => ({ label: entry.title, entry }));
		const selected = await this.quickInput.pick(entries, {
			...this.placement,
			title: focus.text, placeHolder: localize('focus.inspect', "Open a linked session"),
		}, this.token);
		if (selected && !this.token.isCancellationRequested) {
			await this.close();
			await this.sessions.openSession(URI.parse(selected.entry.resource));
		}
	}
}
