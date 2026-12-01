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
import { CancellationToken, cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { logSettingExperimentTrigger } from '../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { DEFAULT_EDITOR_ASSOCIATION } from '../../../../../workbench/common/editor.js';
import { resolveGitHubRepositoryFromGitConfig } from '../../../../../workbench/contrib/sessions/browser/gitHubRepositoryResolver.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspacesService } from '../../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { GitHubApiClient } from '../../../../../workbench/services/github/browser/githubApiClient.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { getGitHubRepositoryOfRemoteFile, getGitHubRepositoryOfUrl } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionFolderQuickPick } from '../../../../browser/sessionFolderQuickPick.js';
import { IFocusDefinition, ISessionFocus, ISessionFocusService } from '../sessionFocus.js';
import { pickFocusGitHubItem } from './focusGitHubPicker.js';

function focusLabel(focus: ISessionFocus): string {
	return Object.values(focus.activity).some(entry => entry.kind === 'proposed')
		? localize('focus.pending', "{0} (review suggested links)", focus.text) : focus.text;
}

export class FocusManager extends Disposable {
	private readonly token = cancelOnDispose(this._store);
	private readonly addButton: Button;
	private readonly placement: FocusPickerPlacement;
	private readonly pickers: FocusPickers;
	private readonly list: WorkbenchList<ISessionFocus>;
	private readonly listContainer: HTMLElement;
	private readonly completing = new Set<string>();

	constructor(
		container: HTMLElement,
		private readonly preferredWorkspace: string | undefined,
		private readonly close: () => Promise<void>,
		@ISessionFocusService private readonly model: ISessionFocusService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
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
		this.pickers = this._register(instantiationService.createInstance(FocusPickers));
		const host = DOM.append(container, DOM.$('.session-focus-manager'));
		this._register(toDisposable(() => host.remove()));
		const tools = DOM.append(host, DOM.$('.session-focus-tools'));
		this.addButton = this._register(new Button(tools, defaultButtonStyles));
		this.addButton.label = localize('focus.add', "Add Focus...");
		const markdown = this._register(new Button(tools, { ...defaultButtonStyles, secondary: true }));
		markdown.label = localize('focus.editMarkdown', "Edit Focus Markdown");
		const hint = DOM.append(host, DOM.$('p.session-focus-hint'));
		this.listContainer = DOM.append(host, DOM.$('.session-focus-list'));
		this.placement = { anchor: tools, anchorPosition: 'overlay' };
		const run = (action: Promise<void>) => action.catch(error => {
			if (!isCancellationError(error)) {
				notifications.error(error);
			}
		});
		this._register(this.addButton.onDidClick(() => run(this.add())));
		this._register(markdown.onDidClick(() => run(this.editMarkdown())));
		const scopeLabel = (focus: ISessionFocus) => focus.workspace ? this.pickers.workspaceLabel(focus.workspace) : this.pickers.scopes.get()[0].label;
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
				label.setLabel(text, scopeLabel(focus), { title: text });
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
			accessibilityProvider: {
				getWidgetAriaLabel: () => localize('focus.priorities', "Focus priorities, highest first"),
				getAriaLabel: focus => localize('focus.labelWithScope', "{0}, {1}", focusLabel(focus), scopeLabel(focus)),
			},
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
			this.pickers.scopes.read(reader);
			hint.textContent = focuses.length
				? localize('focus.reorderHint', "Focus groups linked sessions by priority in your Inbox. Drag to put your highest priority first, or select a focus to link sessions.")
				: localize('focus.emptyList', "Focus groups linked sessions by priority in your Inbox. Add a focus for something you're working on.");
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
					this.addButton.focus();
				}
			}
		}));
	}

	layout(): void {
		this.list.layout(this.listContainer.clientHeight, this.listContainer.clientWidth);
	}

	focus(): void {
		this.addButton.focus();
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
			await this.editors.openEditor({ resource, options: { pinned: true, override: DEFAULT_EDITOR_ASSOCIATION.id } });
		}
	}

	private async add(): Promise<void> {
		const selected = await this.quickInput.pick([
			{ label: localize('focus.write', "Write a Focus"), run: () => this.configure() },
			{ label: localize('focus.fromIssue', "Use a GitHub Issue"), run: () => this.fromReference('issue') },
			{ label: localize('focus.fromPullRequest', "Use a GitHub Pull Request"), run: () => this.fromReference('pr') },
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
		if (Object.values(focus.activity).some(entry => entry.kind === 'linked')) {
			links.push(toAction({ id: 'focus.unlinkSession', label: localize('focus.unlinkSession', "Remove Session from Focus..."), run: () => this.linkedSessions(focus, true) }));
		}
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
		const selected = await this.pickers.pickWorkspace(this.preferredWorkspace, this.placement, this.token);
		if (selected && !this.token.isCancellationRequested) {
			await this.model.add({ text: value.trim(), workspace: selected.workspace, reference });
		}
	}

	private async fromReference(kind: 'issue' | 'pr'): Promise<void> {
		const focus = await this.pickers.pickReference(kind, this.placement, this.token);
		if (focus && !this.token.isCancellationRequested) {
			await this.configure(focus.text, focus.reference);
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

	private async linkedSessions(focus: ISessionFocus, unlink = false): Promise<void> {
		const entries = Object.entries(focus.activity).filter(([, entry]) => entry.kind === 'linked').map(([id, entry]) => ({ label: entry.title, entry, id }));
		const selected = await this.quickInput.pick(entries, {
			...this.placement,
			title: focus.text, placeHolder: unlink ? localize('focus.chooseUnlink', "Choose a session to remove from this focus") : localize('focus.inspect', "Open a linked session"),
		}, this.token);
		if (selected && !this.token.isCancellationRequested) {
			if (unlink) {
				this.model.unlink(focus.id, selected.id);
				return;
			}
			await this.close();
			await this.sessions.openSession(URI.parse(selected.entry.resource));
		}
	}
}

type FocusPickerPlacement = { readonly anchor: HTMLElement; readonly anchorPosition: 'overlay' };

/** The inline composer and manager offer the same scopes and repository-scoped GitHub search. */
export class FocusPickers extends Disposable {
	private readonly client = new Lazy(() => this._register(this.instantiationService.createInstance(GitHubApiClient)));
	readonly scopes = derived(this, reader => {
		const scopes: { label: string; workspace: string | undefined; description?: string }[] = [{ label: localize('focus.all', "All Workspaces"), workspace: undefined }];
		if (this.workspaces.enabled.read(reader)) {
			for (const workspace of this.workspaces.workspaces.read(reader)) {
				if (hasWorkspaceFileExtension(workspace.uri) && !workspace.missing) {
					scopes.push({ label: workspace.name, workspace: workspace.uri.toString(), description: workspace.uri.path });
				}
			}
		}
		return scopes;
	});

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IFileService private readonly files: IFileService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
	) { super(); }

	workspaceLabel(scope: string): string {
		const uri = URI.parse(scope);
		return this.workspaces.getWorkspace(uri)?.name ?? uri.path;
	}

	async pickWorkspace(preferred: string | undefined, placement: FocusPickerPlacement, token: CancellationToken) {
		const scopes = this.scopes.get();
		const activeItem = scopes.find(item => item.workspace === preferred) ?? scopes[0];
		return scopes.length === 1 ? activeItem : this.quickInput.pick(scopes, { ...placement, title: localize('focus.scope', "Where Does This Focus Apply?"), activeItem }, token);
	}

	async pickReference(kind: 'issue' | 'pr', placement: FocusPickerPlacement, token: CancellationToken): Promise<IFocusDefinition | undefined> {
		const folder = await this.instantiationService.createInstance(SessionFolderQuickPick).pick({
			...placement,
			placeHolder: kind === 'issue' ? localize('focus.issueFolder', "Select a workspace folder to search for issues") : localize('focus.prFolder', "Select a workspace folder to search for pull requests"),
		}, token);
		if (!folder || token.isCancellationRequested) {
			return undefined;
		}
		const repo = getGitHubRepositoryOfRemoteFile(folder) ?? getGitHubRepositoryOfUrl(folder) ?? await resolveGitHubRepositoryFromGitConfig(this.files, folder, ['github.com']);
		CancellationToken.throwIfCanceled(token);
		if (!repo) {
			throw new Error(localize('focus.noGitHubRepository', "The selected folder has no github.com repository. Choose another folder or write a focus instead."));
		}
		const client = this.client.value;
		if (client.enterpriseHost) {
			throw new Error(localize('focus.host', "Using a github.com focus link requires a github.com account. You can write a focus instead."));
		}
		const selection = await pickFocusGitHubItem(this.quickInput, client, repo, kind, placement, token);
		if (!selection || token.isCancellationRequested) {
			return undefined;
		}
		const pr = kind === 'pr' ? await client.withClient((client, t) => client.pullRequests.get(repo, selection.number, t, { caller: 'inboxFocus' }), token) : undefined;
		CancellationToken.throwIfCanceled(token);
		const branch = pr?.head.repo ? { repository: pr.head.repo.full_name, name: pr.head.ref } : undefined;
		return { text: selection.title, reference: { url: selection.url, kind, branch } };
	}
}
