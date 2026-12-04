/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ResourceSet } from '../../../../../base/common/map.js';
import { IReader } from '../../../../../base/common/observable.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { parseGitHubIssueUrl, parseGitHubPullRequestUrl } from '../../../../../platform/github/common/githubUrls.js';
import { linkKey } from '../sessionLinks.js';
import { getChatSessionArtifacts, getGitHubPullRequestRefs, IChat, IGitHubIssueRef, IGitHubPullRequestRef, ISession, ISessionArtifact, SessionArtifactKind } from '../../../../services/sessions/common/session.js';

export interface ISessionGitHubReferences {
	readonly pullRequests: readonly IGitHubPullRequestRef[];
	readonly issues: readonly IGitHubIssueRef[];
}

/** Recognizes recorded links supported by the dedicated GitHub surfaces. */
export function parseGitHubArtifactLink(artifact: ISessionArtifact): Pick<IGitHubIssueRef, 'owner' | 'repo' | 'number'> | undefined {
	if (artifact.isGitHub !== true || !artifact.link) {
		return undefined;
	}
	const link = artifact.link.toString(true);
	if (artifact.kind === SessionArtifactKind.PullRequest) {
		// URI serialization lowercases hosts, but PR promotion requires the canonical spelling.
		return artifact.link.authority === 'github.com' ? parseGitHubPullRequestUrl(link) : undefined;
	}
	return artifact.kind === SessionArtifactKind.Issue ? parseGitHubIssueUrl(link) : undefined;
}

/** Drops entries repeated across folders or chats, keeping the first entry for each link. */
function dedupeByLink<T extends { readonly uri: URI }>(refs: readonly T[]): readonly T[] {
	const seen = new Set<string>();
	return refs.filter(ref => {
		const key = linkKey(ref.uri.toString());
		if (seen.has(key)) {
			return false;
		}
		seen.add(key);
		return true;
	});
}

function parseRecordedPullRequest(artifact: ISessionArtifact): ReturnType<typeof parseGitHubArtifactLink> {
	return artifact.kind === SessionArtifactKind.PullRequest && artifact.isArtifact ? parseGitHubArtifactLink(artifact) : undefined;
}

/** GitHub pull requests recorded as artifacts, in recording order. */
export function getSessionRecordedPullRequests(session: ISession | undefined, reader: IReader | undefined): readonly IGitHubPullRequestRef[] {
	const pullRequests: IGitHubPullRequestRef[] = [];
	for (const artifact of session?.artifacts?.read(reader) ?? []) {
		const parsed = parseRecordedPullRequest(artifact);
		if (parsed && artifact.link) {
			pullRequests.push({ ...parsed, uri: artifact.link, ...(artifact.label ? { title: artifact.label } : {}), recordedReferenceId: artifact.id, createdByThisSession: true });
		}
	}
	return dedupeByLink(pullRequests);
}

/** Every chat that recorded one of the given PRs; a folder PR with no recording belongs to the main chat. */
export function getSessionPullRequestChatOwners(session: ISession, pullRequestKeys: ReadonlySet<string>, reader: IReader): ReadonlySet<URI> {
	const main = session.mainChat.read(reader).resource;
	const owners = new ResourceSet();
	const unrecorded = new Set(pullRequestKeys);
	for (const artifact of session.artifacts?.read(reader) ?? []) {
		const key = artifact.link && linkKey(artifact.link.toString());
		if (key && pullRequestKeys.has(key) && parseRecordedPullRequest(artifact)) {
			unrecorded.delete(key);
			owners.add(artifact.chat ?? main);
		}
	}
	if (unrecorded.size) {
		owners.add(main);
	}
	return owners;
}

/**
 * The pull requests `session` produced: the session folder's primary pull request, then those
 * {@link getSessionRecordedPullRequests recorded as its artifacts}. A folder's GitHub info keeps only pull requests of
 * its own repository, so only the recorded ones include pull requests of other repositories.
 */
export function getSessionPullRequests(session: ISession | undefined, reader: IReader | undefined): readonly IGitHubPullRequestRef[] {
	const gitHubInfo = session?.workspace.read(reader)?.folders[0]?.gitRepository?.gitHubInfo.read(reader);
	const primary = gitHubInfo?.pullRequest;
	return dedupeByLink([
		...(primary ? [{ owner: gitHubInfo.owner, repo: gitHubInfo.repo, number: primary.number, uri: primary.uri, icon: primary.icon, state: primary.state, liveState: primary.liveState, title: primary.title }] : []),
		...getSessionRecordedPullRequests(session, reader),
	]);
}

function mergeGitHubReferences<T extends IGitHubIssueRef>(recorded: readonly T[], associated: readonly T[], merge: (recorded: T, associated: T) => T): readonly T[] {
	const uniqueRecorded = dedupeByLink(recorded);
	const recordedLinks = new Set(uniqueRecorded.map(ref => linkKey(ref.uri.toString())));
	return [
		...uniqueRecorded.map(ref => {
			const match = associated.find(candidate => candidate.recordedReferenceId === ref.recordedReferenceId)
				?? associated.find(candidate => linkKey(candidate.uri.toString()) === linkKey(ref.uri.toString()));
			return match ? merge(ref, match) : ref;
		}),
		...associated.filter(ref => !recordedLinks.has(linkKey(ref.uri.toString()))),
	];
}

/**
 * Resolves dedicated GitHub pills from artifacts and workspace associations, scoped to `chat` when supplied.
 * A chat shows only the records it created, where unowned legacy records belong to the main chat. Without
 * automatic PR association, chats show no pull requests beyond their own.
 */
export function getSessionGitHubReferences(session: ISession | undefined, reader: IReader | undefined, chat?: IChat, autoAssociatePullRequests = true): ISessionGitHubReferences {
	const chatWorkspace = chat?.workspace?.read(reader);
	// A chat reports the repository associations of each of its folders.
	const folderGitHubInfos = chatWorkspace
		? chatWorkspace.folders.map(folder => folder.gitRepository?.gitHubInfo.read(reader)).filter(isDefined)
		: [];
	const gitHubInfo = chatWorkspace ? folderGitHubInfos[0] : session?.workspace.read(reader)?.folders[0]?.gitRepository?.gitHubInfo.read(reader);
	const artifacts = getChatSessionArtifacts(session, chat, reader);
	const restrictPullRequestsToChat = !!chat && !autoAssociatePullRequests;
	const chatPullRequestArtifacts = artifacts.filter(parseRecordedPullRequest);
	const chatPullRequestLinks = new Set(chatPullRequestArtifacts.flatMap(artifact => artifact.link ? [linkKey(artifact.link.toString())] : []));
	// Providers echo every chat's records into their associations; only the chat that recorded one shows it.
	const shownRecordIds = new Set(artifacts.map(artifact => artifact.id));
	const otherRecordIds = new Set(chat ? (session?.artifacts?.read(reader) ?? []).filter(artifact => !shownRecordIds.has(artifact.id)).map(artifact => artifact.id) : []);
	const isOtherRecord = (ref: { readonly recordedReferenceId?: string }) => !!ref.recordedReferenceId && otherRecordIds.has(ref.recordedReferenceId);
	// Providers may echo recorded references into their associations; those stay out of the dedicated pills too.
	const recordedReferenceIds = new Set(artifacts.filter(artifact => !artifact.isArtifact).map(artifact => artifact.id));
	const isRecordedReference = (ref: { readonly recordedReferenceId?: string }) => !!ref.recordedReferenceId && recordedReferenceIds.has(ref.recordedReferenceId);
	const associatedPullRequests = (chatWorkspace ? folderGitHubInfos.flatMap(info => getGitHubPullRequestRefs(info)) : getGitHubPullRequestRefs(gitHubInfo)).flatMap(ref => {
		if (isOtherRecord(ref) || (restrictPullRequestsToChat && !chatPullRequestLinks.has(linkKey(ref.uri.toString())))) {
			return [];
		}
		if (!isRecordedReference(ref)) {
			return [ref];
		}
		// A referenced pull request the session also produced remains, as an association rather than as the reference.
		const { recordedReferenceId: _, ...association } = ref;
		return ref.createdByThisSession ? [association] : [];
	});
	const associatedIssues = (chatWorkspace ? folderGitHubInfos.flatMap(info => info.issues ?? []) : gitHubInfo?.issues ?? []).filter(ref => !isOtherRecord(ref) && !isRecordedReference(ref));
	const pullRequests: IGitHubPullRequestRef[] = [];
	const issues: IGitHubIssueRef[] = [];
	for (const artifact of artifacts) {
		const parsed = artifact.isArtifact ? parseGitHubArtifactLink(artifact) : undefined;
		if (!parsed || !artifact.link) {
			continue;
		}
		const ref = {
			...parsed,
			uri: artifact.link,
			...(artifact.label ? { title: artifact.label } : {}),
			recordedReferenceId: artifact.id,
		};
		if (artifact.kind === SessionArtifactKind.PullRequest) {
			pullRequests.push({ ...ref, createdByThisSession: true });
		} else {
			issues.push(ref);
		}
	}
	return {
		pullRequests: mergeGitHubReferences(pullRequests, dedupeByLink(associatedPullRequests), (recorded, associated) => ({
			...associated,
			...recorded,
			title: associated.title ?? recorded.title,
			createdByThisSession: recorded.createdByThisSession || associated.createdByThisSession === true,
		})),
		issues: mergeGitHubReferences(issues, dedupeByLink(associatedIssues), (recorded, associated) => ({
			...associated,
			...recorded,
			title: associated.title ?? recorded.title,
		})),
	};
}
