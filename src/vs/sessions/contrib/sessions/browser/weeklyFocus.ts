/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorun, derived, IObservable, IReader, observableFromEvent, observableSignal } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../platform/github/common/githubUrls.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { parseGitHubArtifactLink } from '../../../../workbench/contrib/sessions/common/github/sessionGitHubReferences.js';
import { ISessionWorkspacesService } from '../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { getGitHubPullRequestRefs, getSessionFolderGitHubRepository, ISession, SessionArtifactKind } from '../../../../workbench/services/sessions/common/session.js';

export interface IFocusDefinition {
	readonly text: string;
	readonly workspace?: string;
	readonly reference?: { readonly url: string; readonly kind: 'issue' | 'pr'; readonly branch?: { readonly repository: string; readonly name: string } };
}

type FocusActivity = 'opened' | 'worked' | 'dismissed';

interface IFocusPeriod extends IFocusDefinition {
	readonly id: string;
	readonly expires: number;
	readonly prompted?: boolean;
	readonly activity: Readonly<Record<string, { readonly kind: FocusActivity; readonly title: string; readonly resource: string }>>;
}

interface IFocusHistory {
	readonly current?: string;
	readonly periods: readonly IFocusPeriod[];
}

const storageKey = 'sessions.inbox.weeklyFocus';
const emptyHistory: IFocusHistory = { periods: [] };

function nextMonday(now: number): number {
	const end = new Date(now);
	end.setDate(end.getDate() + 7 - (end.getDay() + 6) % 7);
	end.setHours(0, 0, 0, 0);
	return end.getTime();
}

/** Match a specific shared phrase rather than incidental words like "fix" or "support". */
function sharedPhrase(focus: string, value: string): string | undefined {
	const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	const focusWords = words(focus);
	const valueWords = words(value);
	for (let length = Math.min(4, focusWords.length); length >= 2; length--) {
		for (let i = 0; i <= focusWords.length - length; i++) {
			const phrase = focusWords.slice(i, i + length);
			if (phrase.join('').length >= 8 && valueWords.some((_, j) => phrase.every((word, k) => valueWords[j + k] === word))) {
				return phrase.join(' ');
			}
		}
	}
	return undefined;
}

export class WeeklyFocus extends Disposable {
	private readonly clock = observableSignal(this);
	readonly history: IObservable<IFocusHistory>;
	readonly current: IObservable<IFocusPeriod | undefined>;
	readonly active: IObservable<IFocusPeriod | undefined>;

	constructor(
		private readonly now: () => number,
		@IStorageService private readonly storageService: IStorageService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
	) {
		super();
		this.history = observableFromEvent(this, storageService.onDidChangeValue(StorageScope.PROFILE, storageKey, this._store), () => this.read());
		this.current = this.history.map(history => history.periods.find(period => period.id === history.current));
		this.active = derived(this, reader => {
			this.clock.read(reader);
			const period = this.current.read(reader);
			return period && this.now() < period.expires ? period : undefined;
		});
		const rollover = this._register(new RunOnceScheduler(() => this.clock.trigger(undefined), 0));
		this._register(autorun(reader => {
			const period = this.current.read(reader);
			rollover.cancel();
			if (period && period.expires > this.now()) {
				rollover.schedule(period.expires - this.now());
			}
		}));
	}

	private read(): IFocusHistory {
		return this.storageService.getObject<IFocusHistory>(storageKey, StorageScope.PROFILE, emptyHistory);
	}

	private save(history: IFocusHistory): void {
		this.storageService.store(storageKey, history, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	start(definition: IFocusDefinition): void {
		const { text, workspace, reference } = definition;
		const period: IFocusPeriod = { id: generateUuid(), text, workspace, reference, expires: nextMonday(this.now()), activity: {} };
		this.save({ current: period.id, periods: [period, ...this.read().periods] });
	}

	clear(): void {
		this.save({ periods: this.read().periods });
	}

	markPrompted(id: string): void {
		this.update(id, period => period.prompted ? period : { ...period, prompted: true });
	}

	private update(id: string, change: (period: IFocusPeriod) => IFocusPeriod): void {
		const history = this.read();
		const current = history.periods.find(period => period.id === id);
		if (!current || current.id !== history.current) {
			return;
		}
		const updated = change(current);
		if (current !== updated) {
			this.save({ ...history, periods: history.periods.map(period => period === current ? updated : period) });
		}
	}

	reason(session: ISession, reader?: IReader): string | undefined {
		const focus = this.active.read(reader);
		if (!focus || this.now() >= focus.expires || focus.activity[session.sessionId]?.kind === 'dismissed' || session.isArchived.read(reader)) {
			return undefined;
		}
		const workspace = session.workspace.read(reader);
		if (focus.workspace) {
			this.workspaces.workspaces.read(reader);
			const canonical = (uri: URI) => this.workspaces.getWorkspace(uri)?.uri ?? uri;
			if (!workspace?.workspaceConfig || !this.uriIdentity.extUri.isEqual(canonical(workspace.workspaceConfig.uri), canonical(URI.parse(focus.workspace)))) {
				return undefined;
			}
		}
		if (focus.reference) {
			const issue = focus.reference.kind === 'issue';
			const ref = issue ? parseGitHubIssueUrl(focus.reference.url) : parseGitHubPullRequestUrl(focus.reference.url);
			const matches = (other: typeof ref) => ref && other && ref.number === other.number && ref.owner.toLowerCase() === other.owner.toLowerCase() && ref.repo.toLowerCase() === other.repo.toLowerCase();
			if (ref && (session.artifacts?.read(reader)?.some(artifact => artifact.kind === (issue ? SessionArtifactKind.Issue : SessionArtifactKind.PullRequest) && matches(parseGitHubArtifactLink(artifact)))
				|| workspace?.folders.some(folder => {
					const info = folder.gitRepository?.gitHubInfo.read(reader);
					return (issue ? info?.issues : getGitHubPullRequestRefs(info))?.some(matches);
				}))) {
				return localize('focus.reference', "Focus: references {0}/{1}#{2}", ref.owner, ref.repo, ref.number);
			}
			const branch = focus.reference.branch;
			if (branch && workspace?.folders.some(folder => {
				folder.gitRepository?.gitHubInfo.read(reader);
				const repo = getSessionFolderGitHubRepository(folder);
				return repo && `${repo.owner}/${repo.repo}`.toLowerCase() === branch.repository.toLowerCase() && folder.gitRepository?.branchName === branch.name;
			})) {
				return localize('focus.branch', "Focus: on PR branch {0}", branch.name);
			}
		}
		const title = sharedPhrase(focus.text, session.title.read(reader));
		if (title) {
			return localize('focus.title', "Focus: title mentions “{0}”", title);
		}
		const summary = sharedPhrase(focus.text, session.description.read(reader)?.value ?? '');
		return summary ? localize('focus.summary', "Focus: description mentions “{0}”", summary) : undefined;
	}

	record(id: string, session: ISession, kind: FocusActivity): void {
		this.update(id, period => {
			const previous = period.activity[session.sessionId]?.kind;
			if (this.now() >= period.expires || previous === 'dismissed' || previous === kind || (previous === 'worked' && kind === 'opened')) {
				return period;
			}
			return { ...period, activity: { ...period.activity, [session.sessionId]: { kind, title: session.title.get(), resource: session.resource.toString() } } };
		});
	}
}
