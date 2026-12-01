/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../../platform/github/common/githubUrls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { GitHubItemPicker, pickGitHubItem } from '../../../../../workbench/contrib/sessions/browser/github/gitHubItemPicker.js';
import { resolveGitHubRepositoryFromGitConfig } from '../../../../../workbench/contrib/sessions/browser/gitHubRepositoryResolver.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { IInboxFocusControl, SessionsView } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { SESSIONS_FOCUS_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspacesService } from '../../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { GitHubApiClient } from '../../../../../workbench/services/github/browser/githubApiClient.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { getGitHubRepositoryOfRemoteFile, getGitHubRepositoryOfUrl, ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionFolderQuickPick } from '../../../../browser/sessionFolderQuickPick.js';
import { IFocusDefinition, ISessionFocus, ISessionFocusService } from '../sessionFocus.js';

export class AgentsInboxFocusView extends SessionsView {
	protected override observeInboxFocus(container: HTMLElement, list: SessionsList, available: IObservable<boolean>): IObservable<IInboxFocusControl | undefined> {
		return observeSessionFocus(this.configurationService, available, () => this.instantiationService.createInstance(InboxFocusControl, container, list));
	}
}

export function observeSessionFocus(configuration: IConfigurationService, available: IObservable<boolean>, create: () => IInboxFocusControl): IObservable<IInboxFocusControl | undefined> {
	const enabled = observableConfigValue(SESSIONS_FOCUS_ENABLED_SETTING, false, configuration);
	return derived(reader => available.read(reader) && enabled.read(reader) ? reader.store.add(create()) : undefined);
}

export class InboxFocusControl extends Disposable implements IInboxFocusControl {
	private readonly token = cancelOnDispose(this._store);
	private readonly client: Lazy<GitHubApiClient>;
	private readonly placement: { anchor: HTMLElement; anchorPosition: 'overlay' };

	constructor(
		container: HTMLElement,
		private readonly list: SessionsList,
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
	) {
		super();
		this.client = new Lazy(() => this._register(instantiationService.createInstance(GitHubApiClient)));
		const host = DOM.append(container, DOM.$('div.session-focus'));
		this._register(toDisposable(() => host.remove()));
		const button = this._register(new Button(host, { ...defaultButtonStyles, secondary: true }));
		button.label = localize('focus.manage', "Manage Focus");
		const rows = DOM.append(host, DOM.$('ol.session-focus-list'));
		rows.ariaLabel = localize('focus.priorities', "Focus priorities, highest first");
		this.placement = { anchor: button.element, anchorPosition: 'overlay' };
		this._register(toDisposable(() => {
			const input = this.quickInput.currentQuickInput;
			if (input?.anchor === button.element) {
				input.hide();
			}
		}));
		const run = (action: Promise<void>) => action.catch(error => {
			if (!isCancellationError(error)) {
				notifications.error(error);
			}
		});
		this._register(button.onDidClick(() => run(this.manage())));
		let dragging: string | undefined;
		const rowStore = this._register(new DisposableStore());
		this._register(autorun(reader => {
			const focuses = this.model.focuses.read(reader);
			const active = DOM.getActiveElement();
			const restore = DOM.isHTMLElement(active) && rows.contains(active) ? active.dataset.focusId : undefined;
			rowStore.clear();
			DOM.clearNode(rows);
			const buttons: Button[] = [];
			for (const [index, focus] of focuses.entries()) {
				const row = DOM.append(rows, DOM.$('li'));
				const action = rowStore.add(new Button(row, { secondary: true, ...defaultButtonStyles }));
				buttons.push(action);
				action.label = Object.values(focus.activity).some(entry => entry.kind === 'proposed')
					? localize('focus.pending', "{0} (review suggested links)", focus.text) : focus.text;
				action.element.dataset.focusId = focus.id;
				action.element.draggable = true;
				rowStore.add(action.onDidClick(() => run(this.manage(focus))));
				rowStore.add(DOM.addDisposableListener(action.element, 'dragstart', event => {
					if (event.dataTransfer) {
						dragging = focus.id;
						event.dataTransfer.effectAllowed = 'move';
						event.dataTransfer.setData('application/vnd.code.focus', focus.id);
					}
				}));
				rowStore.add(DOM.addDisposableListener(row, 'dragover', event => {
					if (dragging && dragging !== focus.id) {
						event.preventDefault();
						row.classList.add('drop-target');
					}
				}));
				rowStore.add(DOM.addDisposableListener(row, 'dragleave', () => row.classList.remove('drop-target')));
				rowStore.add(DOM.addDisposableListener(row, 'dragend', () => { dragging = undefined; }));
				rowStore.add(DOM.addDisposableListener(row, 'drop', event => {
					row.classList.remove('drop-target');
					if (dragging && event.dataTransfer?.getData('application/vnd.code.focus') === dragging) {
						event.preventDefault();
						void run(this.move(dragging, focus.id));
						dragging = undefined;
					}
				}));
				rowStore.add(DOM.addDisposableListener(action.element, 'keydown', event => {
					const offset = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
					if (offset) {
						event.preventDefault();
						const target = focuses[index + offset];
						if (target && event.altKey) {
							void run(this.move(focus.id, target.id));
						} else if (target) {
							buttons[index + offset].focus();
						}
					}
				}));
				if (restore === focus.id) {
					action.focus();
				}
			}
			if (restore && !focuses.some(focus => focus.id === restore)) {
				button.focus();
			}
		}));
	}

	reason(session: ISession, reader?: IReader): string | undefined {
		return this.model.reason(session, reader);
	}

	priority(session: ISession, reader?: IReader): number | undefined {
		return this.model.priority(session, reader);
	}

	private async move(id: string, target: string): Promise<void> {
		await this.model.document.move(id, target);
		const focuses = this.model.focuses.get();
		const index = focuses.findIndex(f => f.id === id);
		if (index >= 0) {
			status(localize('focus.moved', "{0}, priority {1} of {2}", focuses[index].text, index + 1, focuses.length));
		}
	}

	private async manage(focus?: ISessionFocus): Promise<void> {
		const items: (IQuickPickItem & { run(): void | Promise<void> })[] = [];
		if (!focus) {
			items.push({ label: localize('focus.write', "Add a Focus"), run: () => this.configure() });
			items.push({ label: localize('focus.fromIssue', "Use a GitHub Issue"), run: () => this.fromReference(GitHubItemPicker.Issue) });
			items.push({ label: localize('focus.fromPullRequest', "Use a GitHub Pull Request"), run: () => this.fromReference(GitHubItemPicker.PullRequest) });
			items.push({
				label: localize('focus.editMarkdown', "Edit Focus Markdown"), run: async () => {
					await this.model.document.ensureFile();
					await this.editors.openEditor({ resource: this.model.document.resource, options: { pinned: true } });
				}
			});
		} else {
			items.push({ label: localize('focus.linkSession', "Add Session to Focus"), run: () => this.pickSession(focus.id, false) });
			if (Object.values(focus.activity).some(entry => entry.kind === 'proposed')) {
				items.push({ label: localize('focus.review', "Review Suggested Links"), run: () => this.pickSession(focus.id, true) });
			}
			if (Object.values(focus.activity).some(entry => entry.kind === 'linked')) {
				items.push({ label: localize('focus.linkedSessions', "View Linked Sessions"), run: () => this.linkedSessions(focus) });
			}
			const order = this.model.focuses.get();
			const index = order.findIndex(item => item.id === focus.id);
			if (index > 0) {
				items.push({ label: localize('focus.moveUp', "Move Up"), run: () => this.move(focus.id, order[index - 1].id) });
			}
			if (index >= 0 && index < order.length - 1) {
				items.push({ label: localize('focus.moveDown', "Move Down"), run: () => this.move(focus.id, order[index + 1].id) });
			}
			if (focus.reference) {
				const url = focus.reference.url;
				items.push({ label: localize('focus.openReference', "Open Focus Reference"), description: url, run: async () => { await this.opener.open(URI.parse(url)); } });
			}
			items.push({ label: localize('focus.remove', "Remove Focus"), run: () => this.model.remove(focus.id) });
		}
		const selected = await this.quickInput.pick(items, { ...this.placement, title: focus?.text ?? localize('focus.title', "Focus") }, this.token);
		if (!this.token.isCancellationRequested) {
			await selected?.run();
		}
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
		const scope = this.list.appliesScopeBarPick() ? this.list.filters.inboxScope.workspace : undefined;
		const activeItem = scope && scope !== 'none' && scope.workspaceRow ? scopes.find(item => item.workspace === scope.resource) : undefined;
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
		const selection = await this.quickInput.withQuickInputAnchor(this.placement.anchor, this.placement.anchorPosition, () => pickGitHubItem(this.commands, picker, `${repo.owner}/${repo.repo}`));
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
			await this.sessions.openSession(URI.parse(selected.entry.resource));
		}
	}
}
