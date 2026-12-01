/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { cancelOnDispose } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Lazy } from '../../../../../base/common/lazy.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableFromEvent } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../../platform/github/common/githubUrls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable, descriptionForeground } from '../../../../../platform/theme/common/colorRegistry.js';
import { hasWorkspaceFileExtension } from '../../../../../platform/workspace/common/workspace.js';
import { SessionsList } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import { IInboxFocusControl, SessionsView } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import { SESSIONS_FOCUS_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspacesService } from '../../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { GitHubApiClient } from '../../../../../workbench/services/github/browser/githubApiClient.js';
import { ISession } from '../../../../../workbench/services/sessions/common/session.js';
import { IFocusDefinition, WeeklyFocus } from '../weeklyFocus.js';

export class AgentsInboxFocusView extends SessionsView {
	protected override observeInboxFocus(container: HTMLElement, list: SessionsList, available: IObservable<boolean>): IObservable<IInboxFocusControl | undefined> {
		const visible = observableFromEvent(this, this.onDidChangeBodyVisibility, () => this.isBodyVisible());
		return observeWeeklyFocus(this.configurationService, available, () => this.instantiationService.createInstance(InboxFocusControl, container, list, visible));
	}
}

export function observeWeeklyFocus(configuration: IConfigurationService, available: IObservable<boolean>, create: () => IInboxFocusControl): IObservable<IInboxFocusControl | undefined> {
	const enabled = observableConfigValue(SESSIONS_FOCUS_ENABLED_SETTING, false, configuration);
	return derived(reader => available.read(reader) && enabled.read(reader) ? reader.store.add(create()) : undefined);
}

export class InboxFocusControl extends Disposable implements IInboxFocusControl {
	private readonly token = cancelOnDispose(this._store);
	private readonly model: WeeklyFocus;
	private readonly client: Lazy<GitHubApiClient>;

	constructor(
		container: HTMLElement,
		private readonly list: SessionsList,
		visible: IObservable<boolean>,
		@IInstantiationService instantiationService: IInstantiationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
		@ISessionsManagementService management: ISessionsManagementService,
		@ISessionsService private readonly sessions: ISessionsService,
		@INotificationService notifications: INotificationService,
		@IOpenerService private readonly opener: IOpenerService,
	) {
		super();
		this.model = this._register(instantiationService.createInstance(WeeklyFocus, Date.now));
		this.client = new Lazy(() => this._register(instantiationService.createInstance(GitHubApiClient)));
		const host = DOM.append(container, DOM.$('div'));
		this._register(toDisposable(() => host.remove()));
		const button = this._register(new Button(host, { ...defaultButtonStyles, secondary: true }));
		let promptedHere: string | undefined;
		this._register(autorun(reader => {
			const period = this.model.current.read(reader);
			const expired = period && !this.model.active.read(reader);
			if (expired && !period.prompted && visible.read(reader)) {
				promptedHere = period.id;
				this.model.markPrompted(period.id);
			}
			button.label = !period ? localize('focus.set', "Set This Week’s Focus")
				: !expired ? localize('focus.active', "This week’s focus: {0}", period.text)
				: promptedHere === period.id ? localize('focus.renew', "Expired: {0}. Still your focus?", period.text)
				: localize('focus.expired', "Expired focus: {0}", period.text);
			button.element.style.color = expired ? asCssVariable(descriptionForeground) : (defaultButtonStyles.buttonSecondaryForeground ?? '');
		}));
		this._register(button.onDidClick(() => this.manage().catch(error => {
			if (!isCancellationError(error)) {
				notifications.error(error);
			}
		})));
		this._register(management.onDidSendRequest(({ session, isNewSession }) => {
			const period = this.model.active.get();
			if (isNewSession || !period) {
				return;
			}
			const previous = period.activity[session.sessionId]?.kind;
			if (previous === 'opened' || (!previous && this.list.getVisibleSessions().some(row => row.sessionId === session.sessionId) && this.reason(session))) {
				this.model.record(period.id, session, 'worked');
			}
		}));
	}

	reason(session: ISession, reader?: IReader): string | undefined {
		return this.model.reason(session, reader);
	}

	onOpeningMatch(session: ISession): (() => void) | undefined {
		const period = this.model.active.get();
		return period && this.reason(session) ? () => {
			if (!this.token.isCancellationRequested) {
				this.model.record(period.id, session, 'opened');
			}
		} : undefined;
	}

	private async manage(): Promise<void> {
		const period = this.model.current.get();
		const active = this.model.active.get();
		const items: (IQuickPickItem & { run(): void | Promise<void> })[] = [];
		if (period && !active) {
			items.push({ label: localize('focus.keep', "Keep for This Week"), run: () => this.model.start(period) });
		}
		items.push({ label: period ? localize('focus.change', "Change Focus") : localize('focus.write', "Write a Focus"), run: () => this.configure() });
		items.push({ label: localize('focus.fromLink', "Use a GitHub Issue or Pull Request"), run: () => this.fromReference() });
		if (active) {
			items.push({ label: localize('focus.dismiss', "Clear a Session Match"), run: () => this.dismiss(active.id) });
		}
		if (period) {
			if (period.reference) {
				const url = period.reference.url;
				items.push({ label: localize('focus.openReference', "Open Focus Reference"), description: url, run: async () => { await this.opener.open(URI.parse(url)); } });
			}
			items.push({ label: localize('focus.clear', "Clear Focus"), run: () => this.model.clear() });
		}
		if (this.model.history.get().periods.length) {
			items.push({ label: localize('focus.recap', "View Weekly Recap"), run: () => this.recap() });
		}
		const selected = await this.quickInput.pick(items, { title: period?.text ?? localize('focus.thisWeek', "This Week’s Focus") }, this.token);
		if (!this.token.isCancellationRequested && this.model.current.get()?.id === period?.id) {
			await selected?.run();
		}
	}

	private async configure(text?: string, reference?: IFocusDefinition['reference']): Promise<void> {
		const id = this.model.current.get()?.id;
		const value = await this.quickInput.input({
			title: localize('focus.thisWeek', "This Week’s Focus"), prompt: localize('focus.prompt', "What do you want to focus on this week?"), value: text,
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
		const selected = scopes.length === 1 ? all : await this.quickInput.pick(scopes, { title: localize('focus.scope', "Where Does This Focus Apply?"), activeItem: activeItem ?? all }, this.token);
		if (selected && !this.token.isCancellationRequested && this.model.current.get()?.id === id) {
			this.model.start({ text: value.trim(), workspace: selected.workspace, reference });
		}
	}

	private async fromReference(): Promise<void> {
		const url = (await this.quickInput.input({
			prompt: localize('focus.url', "Enter the github.com issue or pull request URL to use as your focus."),
			validateInput: async value => parseGitHubIssueUrl(value.trim()) || parseGitHubPullRequestUrl(value.trim()) ? undefined : localize('focus.invalidUrl', "Enter a GitHub issue or pull request URL."),
		}, this.token))?.trim();
		if (!url) {
			return;
		}
		const client = this.client.value;
		if (client.enterpriseHost) {
			throw new Error(localize('focus.host', "Using a github.com focus link requires a github.com account. You can write a focus instead."));
		}
		const pr = parseGitHubPullRequestUrl(url);
		const ref = pr ?? parseGitHubIssueUrl(url)!;
		const definition = await client.withClient<IFocusDefinition>(async (client, token) => {
			const options = { caller: 'inboxFocus' };
			if (pr) {
				const result = await client.pullRequests.get(pr, pr.number, token, options);
				const branch = result.head.repo ? { repository: result.head.repo.full_name, name: result.head.ref } : undefined;
				return { text: result.title, reference: { url: result.html_url, kind: 'pr', branch } };
			}
			const result = await client.issues.get(ref, ref.number, token, options);
			return { text: result.title, reference: { url: result.html_url, kind: 'issue' } };
		}, this.token);
		await this.configure(definition.text, definition.reference);
	}

	private async dismiss(id: string): Promise<void> {
		const matches = this.list.getVisibleSessions().flatMap(session => {
			const description = this.reason(session);
			return description ? [{ label: session.title.get(), description, session }] : [];
		});
		const selected = await this.quickInput.pick(matches, {
			title: localize('focus.dismiss', "Clear a Session Match"),
			placeHolder: matches.length ? localize('focus.chooseMatch', "Choose a session that doesn’t belong to this focus") : localize('focus.noMatches', "No visible sessions match this focus"),
		}, this.token);
		if (selected && !this.token.isCancellationRequested) {
			this.model.record(id, selected.session, 'dismissed');
		}
	}

	private async recap(): Promise<void> {
		const periods = this.model.history.get().periods.map(period => ({
			label: period.text, description: localize('focus.weekEnding', "Week ending {0}", new Date(period.expires - 1).toLocaleDateString()), period,
		}));
		const selection = await this.quickInput.pick(periods, { title: localize('focus.recap', "View Weekly Recap") }, this.token);
		if (!selection) {
			return;
		}
		const entries = Object.values(selection.period.activity).filter(entry => entry.kind !== 'dismissed').map(entry => ({
			label: entry.title, description: entry.kind === 'worked' ? localize('focus.worked', "Worked in") : localize('focus.opened', "Opened"), entry,
		}));
		const selected = await this.quickInput.pick(entries, {
			title: selection.label, placeHolder: entries.length ? localize('focus.inspect', "Open a session to inspect its work") : localize('focus.noActivity', "No linked sessions this week"),
		}, this.token);
		if (selected && !this.token.isCancellationRequested) {
			await this.sessions.openSession(URI.parse(selected.entry.resource));
		}
	}
}
