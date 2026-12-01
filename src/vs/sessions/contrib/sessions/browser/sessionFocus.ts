/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, disposableObservableValue, IReader, observableFromEvent } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { getPullRequestUrlKey, parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../platform/github/common/githubUrls.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { getSessionGitHubReferences, parseGitHubArtifactLink } from '../../../../workbench/contrib/sessions/common/github/sessionGitHubReferences.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionWorkspacesService } from '../../../../workbench/contrib/sessions/common/sessionWorkspaces.js';
import { getGitHubPullRequestRefs, getSessionFolderGitHubRepository, ISession, SessionArtifactKind } from '../../../../workbench/services/sessions/common/session.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { FocusDocument } from './focusDocument.js';

export interface IFocusDefinition {
	readonly text: string;
	readonly workspace?: string;
	readonly reference?: { readonly url: string; readonly kind: 'issue' | 'pr'; readonly branch?: { readonly repository: string; readonly name: string } };
}

type FocusDecision = { kind: 'linked' | 'dismissed' } | { kind: 'proposed'; reason: string };
type Activity = Readonly<Record<string, { readonly kind: 'linked' | 'proposed' | 'dismissed'; readonly title: string; readonly resource: string; readonly reason?: string }>>;
interface IFocusMetadata extends Pick<IFocusDefinition, 'reference'> {
	readonly activity: Activity;
}
export interface ISessionFocus extends IFocusDefinition, IFocusMetadata {
	readonly id: string;
}
const storageKey = 'sessions.focus.metadata';
export const ISessionFocusService = createDecorator<SessionFocusService>('sessionFocusService');
export type ISessionFocusService = SessionFocusService;

/** Match a specific shared phrase rather than incidental words like "fix" or "support". */
function sharedPhrase(focus: string, value: string): string | undefined {
	const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	const focusWords = words(focus);
	const valueWords = words(value);
	if (focusWords.length === 1 && focusWords[0].length >= 8 && valueWords.includes(focusWords[0])) {
		return focusWords[0];
	}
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

export class SessionFocusService extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly currentDocument;
	get document(): FocusDocument { return this.currentDocument.get(); }
	private loading: Promise<void>;
	get ready(): Promise<void> { return this.loading; }
	private readonly metadata;
	private readonly sessions;
	readonly focuses = derived(this, reader => {
		const metadata = this.metadata.read(reader);
		return this.currentDocument.read(reader).items.read(reader).map(({ id, text, workspace }): ISessionFocus => {
			const reference = metadata[id]?.reference;
			const activity = { ...metadata[id]?.activity };
			if (reference) {
				const key = getPullRequestUrlKey(reference.url);
				for (const session of this.sessions.read(reader)) {
					const decision = activity[session.sessionId]?.kind;
					if (decision === 'dismissed' || decision === 'linked' || !this.eligible({ workspace }, session, reader)) {
						continue;
					}
					const refs = getSessionGitHubReferences(session, reader);
					if ((reference.kind === 'issue' ? refs.issues : refs.pullRequests).some(ref => getPullRequestUrlKey(ref.uri.toString(true)) === key)) {
						activity[session.sessionId] = { kind: 'linked', title: session.title.read(reader), resource: session.resource.toString() };
					}
				}
			}
			return { id, text, workspace, reference, activity };
		});
	});

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
		@INotificationService notifications: INotificationService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@ISessionsManagementService management: ISessionsManagementService,
	) {
		super();
		this.sessions = observableFromEvent(this, management.onDidChangeSessions, () => management.getSessions());
		this.metadata = observableFromEvent(this, storageService.onDidChangeValue(StorageScope.PROFILE, storageKey, this._store), () => this.read());
		this.currentDocument = this._register(disposableObservableValue(this, instantiation.createInstance(FocusDocument)));
		this.loading = this.document.refresh().catch(error => notifications.error(error));
		this._register(profiles.onDidChangeCurrentProfile(e => {
			if (e.previous.id !== e.profile.id) {
				const document = instantiation.createInstance(FocusDocument);
				this.currentDocument.set(document, undefined);
				this.loading = document.refresh().catch(error => notifications.error(error));
				e.join(this.loading);
			}
		}));
	}

	private read(): Record<string, IFocusMetadata> {
		return this.storageService.getObject(storageKey, StorageScope.PROFILE, {});
	}

	private save(metadata: Record<string, IFocusMetadata>): void {
		this.storageService.store(storageKey, metadata, StorageScope.PROFILE, StorageTarget.MACHINE);
	}

	async add({ text, workspace, reference }: IFocusDefinition): Promise<void> {
		const document = this.document;
		await this.ready;
		if (document !== this.document) {
			throw new Error(localize('focus.profileChanged', "The active profile changed. Select the focus again."));
		}
		const id = generateUuid();
		await document.add(text, id, workspace);
		if (reference && document === this.document) {
			const metadata = this.read();
			this.save({ ...metadata, [id]: { activity: metadata[id]?.activity ?? {}, reference } });
		}
	}

	async remove(id: string): Promise<boolean> {
		const document = this.document;
		const removed = await document.remove(id);
		if (document === this.document) {
			const metadata = this.read();
			delete metadata[id];
			this.save(metadata);
		}
		return removed && document === this.document;
	}

	private eligible(focus: Pick<IFocusDefinition, 'workspace'>, session: ISession, reader?: IReader): boolean {
		if (session.isArchived.read(reader)) {
			return false;
		}
		if (focus.workspace) {
			const workspace = session.workspace.read(reader);
			this.workspaces.workspaces.read(reader);
			const canonical = (uri: URI) => this.workspaces.getWorkspace(uri)?.uri ?? uri;
			if (!workspace?.workspaceConfig || !this.uriIdentity.extUri.isEqual(canonical(workspace.workspaceConfig.uri), canonical(URI.parse(focus.workspace)))) {
				return false;
			}
		}
		return true;
	}

	forSession(session: ISession, reader?: IReader): readonly ISessionFocus[] {
		return this.focuses.read(reader).filter(focus => this.eligible(focus, session, reader));
	}

	priority(session: ISession, reader?: IReader): number | undefined {
		const index = this.focuses.read(reader).findIndex(focus => focus.activity[session.sessionId]?.kind === 'linked' && this.eligible(focus, session, reader));
		return index === -1 ? undefined : index;
	}

	reason(session: ISession, reader?: IReader): string | undefined {
		const matches = this.forSession(session, reader);
		const linked = matches.find(f => f.activity[session.sessionId]?.kind === 'linked');
		const proposed = matches.find(f => f.activity[session.sessionId]?.kind === 'proposed');
		return linked ? localize('focus.linkedTo', "Focus: {0}", linked.text) : proposed ? localize('focus.suggestedFor', "Suggested link to {0}: {1}", proposed.text, proposed.activity[session.sessionId].reason) : undefined;
	}

	/** Evidence for the user choosing a session, not a link or an agent proposal. */
	evidence(focus: ISessionFocus, session: ISession): string | undefined {
		if (!this.eligible(focus, session) || focus.activity[session.sessionId]?.kind === 'dismissed') {
			return undefined;
		}
		const workspace = session.workspace.get();
		if (focus.reference) {
			const issue = focus.reference.kind === 'issue';
			const ref = issue ? parseGitHubIssueUrl(focus.reference.url) : parseGitHubPullRequestUrl(focus.reference.url);
			const matches = (other: typeof ref) => ref && other && ref.number === other.number && ref.owner.toLowerCase() === other.owner.toLowerCase() && ref.repo.toLowerCase() === other.repo.toLowerCase();
			if (ref && (session.artifacts?.get()?.some(artifact => artifact.kind === (issue ? SessionArtifactKind.Issue : SessionArtifactKind.PullRequest) && matches(parseGitHubArtifactLink(artifact)))
				|| workspace?.folders.some(folder => {
					const info = folder.gitRepository?.gitHubInfo.get();
					return (issue ? info?.issues : getGitHubPullRequestRefs(info))?.some(matches);
				}))) {
				return localize('focus.reference', "Focus: references {0}/{1}#{2}", ref.owner, ref.repo, ref.number);
			}
			const branch = focus.reference.branch;
			if (branch && workspace?.folders.some(folder => {
				const repo = getSessionFolderGitHubRepository(folder);
				return repo && `${repo.owner}/${repo.repo}`.toLowerCase() === branch.repository.toLowerCase() && folder.gitRepository?.branchName === branch.name;
			})) {
				return localize('focus.branch', "Focus: on PR branch {0}", branch.name);
			}
		}
		const title = sharedPhrase(focus.text, session.title.get());
		if (title) {
			return localize('focus.title', "Focus: title mentions \"{0}\"", title);
		}
		const summary = sharedPhrase(focus.text, session.description.get()?.value ?? '');
		return summary ? localize('focus.summary', "Focus: description mentions \"{0}\"", summary) : undefined;
	}

	async setLink(id: string, session: ISession, decision: FocusDecision): Promise<boolean> {
		if (!this.forSession(session).some(focus => focus.id === id)) {
			return false;
		}
		const stable = isUUID(id) ? id : await this.document.identify(id);
		const focus = this.forSession(session).find(f => f.id === stable);
		if (!focus) {
			return false;
		}
		const previous = focus.activity[session.sessionId]?.kind;
		if (decision.kind === 'proposed' && previous || decision.kind === 'dismissed' && previous !== 'proposed') {
			return false;
		}
		const metadata = this.read();
		this.save({ ...metadata, [focus.id]: { ...metadata[focus.id], activity: { ...metadata[focus.id]?.activity, [session.sessionId]: { ...decision, title: session.title.get(), resource: session.resource.toString() } } } });
		return true;
	}

	restorePreviousIdentities(sessions: readonly ISession[]): void {
		this.migrateSessionIdentities(sessions.flatMap(to => (to.previousIdentities ?? []).map(previous => ({ from: previous.sessionId, to }))));
	}

	migrateSessionIdentities(replacements: readonly { readonly from: string; readonly to: ISession }[]): void {
		if (!replacements.length) {
			return;
		}
		const metadata = this.read();
		const focuses = this.focuses.get();
		let changed = false;
		for (const { from, to } of replacements) {
			for (const current of focuses) {
				const info = metadata[current.id];
				if (from === to.sessionId || !info?.activity[from]) {
					continue;
				}
				const { [from]: previous, ...activity } = info.activity;
				metadata[current.id] = {
					...info, activity: !activity[to.sessionId] && this.eligible(current, to)
						? { ...activity, [to.sessionId]: { ...previous, title: to.title.get(), resource: to.resource.toString() } } : activity
				};
				changed = true;
			}
		}
		if (changed) {
			this.save(metadata);
		}
	}
}
