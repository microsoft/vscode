/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../base/common/errors.js';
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
	private readonly currentDocument = this._register(disposableObservableValue<FocusDocument | undefined>(this, undefined));
	get document(): FocusDocument {
		const document = this.currentDocument.get();
		if (!document) {
			throw new CancellationError();
		}
		return document;
	}
	private loading = Promise.resolve();
	get ready(): Promise<void> { return this.loading; }
	private readonly pendingLinks = new Set<{ session: ISession }>();
	private readonly metadata;
	private readonly sessionsById;
	readonly focuses = derived(this, reader => {
		const document = this.currentDocument.read(reader);
		if (!document) {
			return [];
		}
		const metadata = this.metadata.read(reader);
		return document.items.read(reader).map(({ id, text, workspace }): ISessionFocus => {
			const reference = metadata[id]?.reference;
			const activity = { ...metadata[id]?.activity };
			if (workspace) {
				for (const sessionId of Object.keys(activity)) {
					const session = this.sessionsById.read(reader).get(sessionId);
					if (session && !this.eligible({ workspace }, session, reader)) {
						delete activity[sessionId];
					}
				}
			}
			if (reference) {
				const key = getPullRequestUrlKey(reference.url);
				for (const session of this.sessionsById.read(reader).values()) {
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
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IStorageService private readonly storageService: IStorageService,
		@ISessionWorkspacesService private readonly workspaces: ISessionWorkspacesService,
		@IUriIdentityService private readonly uriIdentity: IUriIdentityService,
		@INotificationService private readonly notifications: INotificationService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@ISessionsManagementService management: ISessionsManagementService,
	) {
		super();
		this.sessionsById = observableFromEvent(this, management.onDidChangeSessions, () => new Map(management.getSessions().map(session => [session.sessionId, session])));
		this.metadata = observableFromEvent(this, storageService.onDidChangeValue(StorageScope.PROFILE, storageKey, this._store), () => this.read());
		this._register(profiles.onDidChangeCurrentProfile(e => {
			if (e.previous.id !== e.profile.id && this.currentDocument.get()) {
				this.openDocument();
				e.join(this.loading);
			}
		}));
	}

	setEnabled(enabled: boolean): void {
		if (enabled && !this.currentDocument.get()) {
			this.openDocument();
		} else if (!enabled) {
			this.currentDocument.set(undefined, undefined);
		}
	}

	private openDocument(): void {
		const document = this.instantiation.createInstance(FocusDocument);
		this.currentDocument.set(document, undefined);
		this.loading = document.refresh().catch(error => {
			if (document === this.currentDocument.get()) {
				this.notifications.error(error);
			}
		});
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
		if (document !== this.currentDocument.get()) {
			throw new Error(localize('focus.profileChanged', "The active profile changed. Select the focus again."));
		}
		const id = generateUuid();
		await document.add(text, id, workspace);
		if (reference && document === this.currentDocument.get()) {
			const metadata = this.read();
			this.save({ ...metadata, [id]: { activity: metadata[id]?.activity ?? {}, reference } });
		}
	}

	async remove(id: string): Promise<boolean> {
		const document = this.document;
		const removed = await document.remove(id);
		if (removed && document === this.currentDocument.get()) {
			const metadata = this.read();
			delete metadata[id];
			this.save(metadata);
		}
		return removed && document === this.currentDocument.get();
	}

	async rename(id: string, text: string): Promise<void> {
		const document = this.document;
		const stable = await document.updateItem(id, text);
		if (!stable || document !== this.currentDocument.get()) {
			throw new Error(localize('focus.changed', "The focus list changed. Select the focus again."));
		}
	}

	private matchesWorkspace(scope: string, workspace: URI): boolean {
		const canonical = (uri: URI) => this.workspaces.getWorkspace(uri)?.uri ?? uri;
		return this.uriIdentity.extUri.isEqual(canonical(workspace), canonical(URI.parse(scope)));
	}

	private eligible(focus: Pick<IFocusDefinition, 'workspace'>, session: ISession, reader?: IReader): boolean {
		if (session.isArchived.read(reader)) {
			return false;
		}
		if (focus.workspace) {
			const workspace = session.workspace.read(reader);
			this.workspaces.workspaces.read(reader);
			if (!workspace?.workspaceConfig || !this.matchesWorkspace(focus.workspace, workspace.workspaceConfig.uri)) {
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
		let branch: string | undefined;
		let accepted: string | undefined;
		let linked = false;
		for (const focus of matches) {
			const entry = focus.activity[session.sessionId];
			if (entry?.kind !== 'linked') {
				continue;
			}
			linked = true;
			const evidence = this.referenceEvidence(focus, session, reader);
			if (evidence?.kind === 'reference') {
				return evidence.label;
			}
			branch ??= evidence?.label;
			accepted ??= entry.reason;
		}
		if (linked) {
			return branch ?? (accepted ? localize('focus.acceptedSuggestion', "Accepted suggestion: {0}", accepted) : localize('focus.linkedByYou', "Linked by you"));
		}
		const proposed = matches.find(f => f.activity[session.sessionId]?.kind === 'proposed');
		return proposed ? localize('focus.suggestedFor', "Suggested link to {0}: {1}", proposed.text, proposed.activity[session.sessionId].reason) : undefined;
	}

	private referenceEvidence(focus: ISessionFocus, session: ISession, reader?: IReader): { kind: 'reference' | 'branch'; label: string } | undefined {
		if (focus.reference) {
			const workspace = session.workspace.read(reader);
			const issue = focus.reference.kind === 'issue';
			const ref = issue ? parseGitHubIssueUrl(focus.reference.url) : parseGitHubPullRequestUrl(focus.reference.url);
			const matches = (other: typeof ref) => ref && other && ref.number === other.number && ref.owner.toLowerCase() === other.owner.toLowerCase() && ref.repo.toLowerCase() === other.repo.toLowerCase();
			if (ref && (session.artifacts?.read(reader)?.some(artifact => artifact.kind === (issue ? SessionArtifactKind.Issue : SessionArtifactKind.PullRequest) && matches(parseGitHubArtifactLink(artifact)))
				|| workspace?.folders.some(folder => {
					const info = folder.gitRepository?.gitHubInfo.read(reader);
					return (issue ? info?.issues : getGitHubPullRequestRefs(info))?.some(matches);
				}))) {
				const label = issue
					? localize('focus.issueReference', "Issue #{0} in {1}/{2}", ref.number, ref.owner, ref.repo)
					: localize('focus.prReference', "PR #{0} in {1}/{2}", ref.number, ref.owner, ref.repo);
				return { kind: 'reference', label };
			}
			const branch = !issue && focus.reference.branch;
			if (branch && workspace?.folders.some(folder => {
				const repo = getSessionFolderGitHubRepository(folder);
				return repo && `${repo.owner}/${repo.repo}`.toLowerCase() === branch.repository.toLowerCase() && folder.gitRepository?.branchName === branch.name;
			})) {
				return { kind: 'branch', label: localize('focus.branch', "On PR branch {0}", branch.name) };
			}
		}
		return undefined;
	}

	/** Evidence for the user choosing a session, not a link or an agent proposal. */
	evidence(focus: ISessionFocus, session: ISession, reader?: IReader): string | undefined {
		if (!this.eligible(focus, session, reader) || focus.activity[session.sessionId]?.kind === 'dismissed') {
			return undefined;
		}
		const reference = this.referenceEvidence(focus, session, reader);
		if (reference) {
			return reference.label;
		}
		const title = sharedPhrase(focus.text, session.title.read(reader));
		if (title) {
			return localize('focus.title', "Title mentions \"{0}\"", title);
		}
		const summary = sharedPhrase(focus.text, session.description.read(reader)?.value ?? '');
		return summary ? localize('focus.summary', "Description mentions \"{0}\"", summary) : undefined;
	}

	async setLink(id: string, session: ISession, decision: FocusDecision): Promise<boolean> {
		if (!this.forSession(session).some(focus => focus.id === id)) {
			return false;
		}
		const document = this.document;
		let stable: string | undefined = id;
		if (!isUUID(id)) {
			const pending = { session };
			this.pendingLinks.add(pending);
			try {
				stable = await document.updateItem(id);
				session = pending.session;
			} finally {
				this.pendingLinks.delete(pending);
			}
		}
		const focus = this.forSession(session).find(f => f.id === stable);
		if (!focus || document !== this.currentDocument.get()) {
			return false;
		}
		const previous = focus.activity[session.sessionId]?.kind;
		if (decision.kind === 'proposed' && previous || decision.kind === 'dismissed' && previous !== 'proposed') {
			return false;
		}
		const metadata = this.read();
		const reason = decision.kind === 'linked' ? focus.activity[session.sessionId]?.reason : undefined;
		this.save({ ...metadata, [focus.id]: { ...metadata[focus.id], activity: { ...metadata[focus.id]?.activity, [session.sessionId]: { ...decision, ...(reason ? { reason } : {}), title: session.title.get(), resource: session.resource.toString() } } } });
		return true;
	}

	unlink(id: string, sessionId: string): void {
		const entry = this.focuses.get().find(focus => focus.id === id)?.activity[sessionId];
		if (entry?.kind !== 'linked') {
			throw new Error(localize('focus.linkChanged', "The focus or session changed. Select the session again."));
		}
		const metadata = this.read();
		this.save({ ...metadata, [id]: { ...metadata[id], activity: { ...metadata[id]?.activity, [sessionId]: { kind: 'dismissed', title: entry.title, resource: entry.resource } } } });
	}

	restorePreviousIdentities(sessions: readonly ISession[]): void {
		this.migrateSessionIdentities(sessions.flatMap(to => (to.previousIdentities ?? []).map(previous => ({ from: previous.sessionId, to }))));
	}

	migrateSessionIdentities(replacements: readonly { readonly from: string; readonly to: ISession }[]): void {
		if (!replacements.length) {
			return;
		}
		const metadata = this.read();
		const items = this.currentDocument.get()?.items.get();
		let changed = false;
		for (const { from, to } of replacements) {
			if (from === to.sessionId) {
				continue;
			}
			for (const pending of this.pendingLinks) {
				if (pending.session.sessionId === from) {
					pending.session = to;
				}
			}
			for (const [id, info] of Object.entries(metadata)) {
				if (!info.activity[from]) {
					continue;
				}
				const { [from]: previous, ...activity } = info.activity;
				const current = items?.find(item => item.id === id);
				const workspace = to.workspace.get()?.workspaceConfig;
				const mismatch = current?.workspace && workspace && !this.matchesWorkspace(current.workspace, workspace.uri);
				metadata[id] = {
					...info, activity: !activity[to.sessionId] && !mismatch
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
