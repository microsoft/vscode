/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../base/common/buffer.js';
import { URI as ResourceURI } from '../../../base/common/uri.js';
import { getBaseBranchLabel } from './agentHostGitService.js';
import { readAgentMergeFolderState } from './agentMerge.js';
import { getWorkingDirectoryKey } from './agentHostWorkingDirectories.js';
import { isAgentMergeMessage } from './meta/agentMergeMessageMeta.js';
import { AgentSystemNotificationKind, readAgentSystemNotificationMeta } from './meta/agentSystemNotificationMeta.js';
import { isAhpChatChannel, MessageKind, readSessionGitState, ResponsePartKind, SessionLifecycle, type Changeset, type ISessionWithDefaultChat, type URI, getTurnResponseParts } from './state/sessionState.js';

/**
 * Helpers for building / parsing the URI clients subscribe to in order to
 * receive a {@link import('./state/protocol/state.js').ChangesetState}.
 *
 * Shapes recognised by this module:
 *
 *     <ownerUri>/changeset/uncommitted
 *     <ownerUri>/changeset/branch/<repositoryId>
 *     <ownerUri>/changeset/uncommitted/<repositoryId>
 *     <ownerUri>/changeset/session
 *     <ownerUri>/changeset/working-set
 *     <chatUri>/changeset/turn/<turnId>
 *     <ownerUri>/changeset/compare/<originalTurnId>/<modifiedTurnId>
 *
 * Catalogue entries may also advertise the
 * URI-template forms `<chatUri>/changeset/turn/{turnId}` and
 * `<ownerUri>/changeset/compare/{originalTurnId}/{modifiedTurnId}`;
 * clients expand the template before subscribing.
 *
 * Keeping changeset URIs nested under the owner URI namespace lets the server
 * cleanly tear down every changeset for a session or chat when that owner
 * is disposed (the reverse-lookup is just a string-prefix scan).
 */

/** /** Stable id of the catalogue entry for the branch changeset. */
const BRANCH_CHANGESET_ID = 'branch';

/** Stable id of the catalogue entry for the uncommitted-changes changeset. */
const UNCOMMITTED_CHANGESET_ID = 'uncommitted';

/** Stable id of the catalogue entry for the session-wide changeset. */
const SESSION_CHANGESET_ID = 'session';

/** Stable id of the catalogue entry for the working-set changeset. */
const WORKING_SET_CHANGESET_ID = 'working-set';

/** Stable id and change kind of the Agent Merge changeset. */
export const AGENT_MERGE_CHANGESET_ID = 'agent-merge';

/** Path prefix used by per-turn changeset URIs (`turn/<turnId>`). */
const TURN_CHANGESET_PREFIX = 'turn/';

/** Template variable name used inside the per-turn URI template. */
const TURN_TEMPLATE_VARIABLE = '{turnId}';

/** Path prefix used by compare-turns changeset URIs (`compare/<originalTurnId>/<modifiedTurnId>`). */
const COMPARE_CHANGESET_PREFIX = 'compare/';

/** Template variable name for the original turn in the compare-turns URI template. */
const COMPARE_ORIGINAL_TEMPLATE_VARIABLE = '{originalTurnId}';

/** Template variable name for the modified turn in the compare-turns URI template. */
const COMPARE_MODIFIED_TEMPLATE_VARIABLE = '{modifiedTurnId}';

/** Localized human-readable label for the branch changeset entry. */
export const branchChangesetLabel = (): string => localize('branchChangeset.label', "Branch");

/** Localized description of the Branch Changes entry of every repository, which names no branch of its own. */
export const repositoryBranchChangesetDescription = (): string => localize('repositoryBranchChangeset.description', "Show changes on the branch");

/** Localized human-readable label for the session-wide changeset entry. */
export const sessionChangesetLabel = (): string => localize('sessionChangeset.label', "Session");

/** Localized human-readable description for the session-wide changeset entry. */
export const sessionChangesetDescription = (): string => localize('sessionChangeset.description', "Show all changes made in this session");

/** Localized human-readable label for the working-set changeset entry. */
const workingSetChangesetLabel = (): string => localize('workingSetChangeset.label', "Working Set");

/** Localized human-readable description for the working-set changeset entry. */
const workingSetChangesetDescription = (): string => localize('workingSetChangeset.description', "Show changes made in this session that have not been accepted");

/** Localized human-readable label for the uncommitted-changes changeset entry. */
export const uncommittedChangesetLabel = (): string => localize('uncommittedChangeset.label', "Uncommitted");

/** Localized human-readable description for the uncommitted-changes changeset entry. */
export const uncommittedChangesetDescription = (): string => localize('uncommittedChangeset.description', "Show uncommitted changes in this session");

/** Localized human-readable label for the per-turn changeset template entry. */
export const thisTurnChangesetLabel = (): string => localize('thisTurnChangeset.label', "This Turn");

/** Localized human-readable description for the per-turn changeset template entry. */
export const thisTurnChangesetDescription = (): string => localize('thisTurnChangeset.description', "Show changes made in this turn");

/** Localized human-readable label for the compare-turns changeset template entry. */
export const compareTurnsChangesetLabel = (): string => localize('compareTurnsChangeset.label', "Compare Turns");

/** Localized human-readable description for the compare-turns changeset template entry. */
export const compareTurnsChangesetDescription = (): string => localize('compareTurnsChangeset.description', "Show changes made between different turns");

/** Localized human-readable label for the Agent Merge changeset entry. */
const agentMergeChangesetLabel = (): string => localize('agentMergeChangeset.label', "Agent Merge");

/** Localized human-readable description for the Agent Merge changeset entry. */
const agentMergeChangesetDescription = (): string => localize('agentMergeChangeset.description', "Show changes made by Agent Merge since the last user message");

/**
 * Describes Branch Changes using the explicitly resolved base rather than inferring it from Git state, shown as
 * {@link getBaseBranchLabel} shows it.
 */
export function formatBranchChangesetDescription(branchName: string | undefined, baseBranch: string | undefined): string | undefined {
	return branchName && baseBranch ? `${branchName} → ${getBaseBranchLabel(baseBranch)}` : branchName;
}

/** Marker injected into a changeset URI's path. */
const CHANGESET_PATH_SEGMENT = '/changeset/';

/** Discriminates the well-known changeset URI shapes. */
export const enum ChangesetKind {
	Branch = 'branch',
	Uncommitted = 'uncommitted',
	Session = 'session',
	Turn = 'turn',
	Compare = 'compare-turns',
	WorkingSet = 'working-set',
	/** Producer-defined id we don't recognise (single-segment only). */
	Unknown = 'unknown',
}

/**
 * Resolves the selectable catalogue for a chat and the owner of each entry.
 *
 * A chat that advertises its own Session Changes entry keeps it, scoping
 * Session Changes to that chat. Otherwise the session's cumulative Session
 * Changes entry is projected into the chat catalogue. The session's Working Set
 * entry is not projected. `defaultChatUri` is the session's advertised default
 * chat (`SessionState.defaultChat`).
 */
export function resolveChatChangesetCatalogue(chatUri: URI, chatChangesets: readonly Changeset[] | undefined, allSessionChangesets: readonly Changeset[] | undefined, defaultChatUri: URI | undefined): readonly { readonly changeset: Changeset; readonly owner: 'chat' | 'session' }[] | undefined {
	if (allSessionChangesets === undefined) {
		return chatChangesets?.map(changeset => ({ changeset, owner: 'chat' as const }));
	}

	// Older hosts don't advertise the Working Set, so it doesn't tell their catalogues apart either.
	const sessionChangesets = allSessionChangesets.filter(changeset => changeset.changeKind !== ChangesetKind.WorkingSet);
	const sessionChangeset = sessionChangesets.find(changeset => changeset.changeKind === ChangesetKind.Session);
	if (chatChangesets === undefined) {
		const legacyChangesets = sessionChangesets.filter(changeset => changeset.changeKind !== ChangesetKind.Session);
		if (legacyChangesets.length === 0) {
			return undefined;
		}
		// Older hosts compute per-turn changes from session-keyed checkpoints, so
		// peer chats share the session's Turn and Compare entries; its Branch and
		// Uncommitted entries describe the session folder only.
		const isDefaultChat = chatUri === defaultChatUri;
		const changesets = isDefaultChat
			? sessionChangesets
			: sessionChangesets.filter(changeset => changeset.changeKind === ChangesetKind.Session || changeset.changeKind === ChangesetKind.Turn || changeset.changeKind === ChangesetKind.Compare);
		return changesets.map(changeset => ({ changeset, owner: 'session' as const }));
	}

	const resolved: { changeset: Changeset; owner: 'chat' | 'session' }[] = chatChangesets
		.map(changeset => ({ changeset, owner: 'chat' as const }));
	if (sessionChangeset && !chatChangesets.some(changeset => changeset.changeKind === ChangesetKind.Session)) {
		const turnIndex = resolved.findIndex(({ changeset }) => changeset.changeKind === ChangesetKind.Turn);
		resolved.splice(turnIndex < 0 ? resolved.length : turnIndex, 0, { changeset: sessionChangeset, owner: 'session' });
	}
	return resolved;
}

/** Changeset kinds that can represent a session's default changes view. */
export type DefaultChangesetKind = ChangesetKind.Branch | ChangesetKind.Uncommitted | ChangesetKind.Session;

/** Selects the configured default changeset, falling back to the first catalogue entry. */
export function selectDefaultChangeset<T extends Pick<Changeset, 'changeKind'>>(
	changesets: readonly T[] | undefined,
	defaultKind: DefaultChangesetKind = ChangesetKind.Branch,
): T | undefined {
	return changesets?.find(changeset => changeset.changeKind === defaultKind) ?? changesets?.[0];
}

/** RFC 3986 scheme prefix, e.g. the `ahp-session:` in `ahp-session:/abc`. */
const URI_SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.\-]*:/;

const AHP_FOLDER_CHANGESET_SCHEME = 'ahp-folder-changeset';
const AHP_FOLDER_CHANGESET_AUTHORITY = 'scope';

/**
 * Resolve a {@link Changeset.uriTemplate} from a session's catalogue into a
 * subscribable URI template.
 *
 * A host may publish the template relative to the session channel
 * (`changeset/branch`); used verbatim that addresses the client's own
 * filesystem. Templates that already carry a scheme are returned unchanged.
 */
export function resolveChangesetUriTemplate(sessionUri: URI, uriTemplate: string): string {
	if (URI_SCHEME_PREFIX.test(uriTemplate)) {
		return uriTemplate;
	}
	return `${sessionUri.replace(/\/+$/, '')}/${uriTemplate.replace(/^\/+/, '')}`;
}

export function buildBranchChangesetUri(sessionUri: URI): URI {
	return `${sessionUri}${CHANGESET_PATH_SEGMENT}${BRANCH_CHANGESET_ID}`;
}

/** Builds the session-scoped owner URI for one effective folder/worktree scope. */
export function buildFolderChangesetOwnerUri(sessionUri: URI, scopeId: string): URI {
	if (!scopeId || scopeId.includes('/')) {
		throw new Error(`buildFolderChangesetOwnerUri: scopeId must be non-empty and not contain '/' (got ${JSON.stringify(scopeId)})`);
	}
	const encodedSession = encodeBase64(VSBuffer.fromString(sessionUri), false, true);
	return `${AHP_FOLDER_CHANGESET_SCHEME}://${AHP_FOLDER_CHANGESET_AUTHORITY}/${encodedSession}/${scopeId}`;
}

/** Parses a folder changeset owner URI into its containing session and opaque scope id. */
export function parseFolderChangesetOwnerUri(ownerUri: URI): { sessionUri: URI; scopeId: string } | undefined {
	let parsed: ResourceURI;
	try {
		parsed = ResourceURI.parse(ownerUri);
	} catch {
		return undefined;
	}
	if (parsed.scheme !== AHP_FOLDER_CHANGESET_SCHEME || parsed.authority !== AHP_FOLDER_CHANGESET_AUTHORITY) {
		return undefined;
	}
	const [encodedSession, scopeId, ...extra] = parsed.path.replace(/^\//, '').split('/');
	if (!encodedSession || !scopeId || extra.length > 0) {
		return undefined;
	}
	try {
		return { sessionUri: decodeBase64(encodedSession).toString(), scopeId };
	} catch {
		return undefined;
	}
}

/** Returns the subscribable URI for the session-wide changeset. */
export function buildSessionChangesetUri(sessionUri: URI): URI {
	return `${sessionUri}${CHANGESET_PATH_SEGMENT}${SESSION_CHANGESET_ID}`;
}

/** Returns the subscribable URI for the working-set changeset of a session or chat. */
export function buildWorkingSetChangesetUri(ownerUri: URI): URI {
	return `${ownerUri}${CHANGESET_PATH_SEGMENT}${WORKING_SET_CHANGESET_ID}`;
}

/** Returns the subscribable URI for the uncommitted-changes changeset. */
export function buildUncommittedChangesetUri(sessionUri: URI): URI {
	return `${sessionUri}${CHANGESET_PATH_SEGMENT}${UNCOMMITTED_CHANGESET_ID}`;
}

/** Returns the catalogue entry of the uncommitted-changes changeset of a session, chat or folder scope. */
export function buildUncommittedChangeset(ownerUri: URI): Changeset {
	return {
		label: uncommittedChangesetLabel(),
		description: uncommittedChangesetDescription(),
		uriTemplate: buildUncommittedChangesetUri(ownerUri),
		changeKind: ChangesetKind.Uncommitted,
	};
}

/**
 * Returns the URI _template_ that catalogue entries advertise for the
 * per-turn changeset; clients expand `{turnId}` to build the
 * subscribable URI via {@link buildTurnChangesetUri}.
 */
export function buildTurnChangesetUriTemplate(chatUri: URI): URI {
	return `${chatUri}${CHANGESET_PATH_SEGMENT}${TURN_CHANGESET_PREFIX}${TURN_TEMPLATE_VARIABLE}`;
}

/** Returns the subscribable URI for the per-turn changeset of `turnId`. */
export function buildTurnChangesetUri(chatUri: URI, turnId: string): URI {
	if (!turnId || turnId.includes('/')) {
		throw new Error(`buildTurnChangesetUri: turnId must be non-empty and not contain '/' (got ${JSON.stringify(turnId)})`);
	}
	return `${chatUri}${CHANGESET_PATH_SEGMENT}${TURN_CHANGESET_PREFIX}${turnId}`;
}

/**
 * Returns the URI _template_ that catalogue entries advertise for the
 * compare-turns changeset; clients expand both `{originalTurnId}` and
 * `{modifiedTurnId}` to build the subscribable URI via
 * {@link buildCompareTurnsChangesetUri}.
 */
export function buildCompareTurnsChangesetUriTemplate(sessionUri: URI): URI {
	return `${sessionUri}${CHANGESET_PATH_SEGMENT}${COMPARE_CHANGESET_PREFIX}${COMPARE_ORIGINAL_TEMPLATE_VARIABLE}/${COMPARE_MODIFIED_TEMPLATE_VARIABLE}`;
}

/**
 * Returns the subscribable URI for the compare-turns changeset between
 * `originalTurnId` (the "from" endpoint) and `modifiedTurnId` (the "to"
 * endpoint). Diff direction is `originalTurnId → modifiedTurnId`.
 */
export function buildCompareTurnsChangesetUri(sessionUri: URI, originalTurnId: string, modifiedTurnId: string): URI {
	if (!originalTurnId || originalTurnId.includes('/')) {
		throw new Error(`buildCompareTurnsChangesetUri: originalTurnId must be non-empty and not contain '/' (got ${JSON.stringify(originalTurnId)})`);
	}
	if (!modifiedTurnId || modifiedTurnId.includes('/')) {
		throw new Error(`buildCompareTurnsChangesetUri: modifiedTurnId must be non-empty and not contain '/' (got ${JSON.stringify(modifiedTurnId)})`);
	}
	return `${sessionUri}${CHANGESET_PATH_SEGMENT}${COMPARE_CHANGESET_PREFIX}${originalTurnId}/${modifiedTurnId}`;
}

/**
 * Returns the subscribable URI for an opaque, producer-defined
 * `changesetId`. The id must not contain `/` — well-known multi-segment
 * shapes have dedicated builders (e.g. {@link buildTurnChangesetUri}).
 */
export function buildChangesetUri(sessionUri: URI, changesetId: string): URI {
	if (!changesetId) {
		throw new Error('buildChangesetUri: changesetId must be non-empty');
	}
	if (changesetId.includes('/')) {
		throw new Error(`buildChangesetUri: changesetId must not contain '/' (got ${JSON.stringify(changesetId)})`);
	}
	return `${sessionUri}${CHANGESET_PATH_SEGMENT}${changesetId}`;
}

interface IChangesetAddress {
	readonly ownerUri: URI;
	readonly sessionUri: URI | undefined;
	readonly changesetId: string;
}

type ParsedChangesetUri = IChangesetAddress & (
	| { readonly kind: ChangesetKind.Turn; readonly sessionUri: undefined; readonly turnId: string }
	| { readonly kind: ChangesetKind.Compare; readonly originalTurnId: string; readonly modifiedTurnId: string }
	| { readonly kind: Exclude<ChangesetKind, ChangesetKind.Turn | ChangesetKind.Compare> }
);

/** Whether the URI is in the changeset namespace, even if it is not a valid changeset. */
export function hasChangesetPath(uri: URI): boolean {
	return uri.includes(CHANGESET_PATH_SEGMENT);
}

/** Parses a changeset URI. For a turn, `ownerUri` is always a chat URI. */
export function parseChangesetUri(uri: URI): ParsedChangesetUri | undefined {
	const idx = uri.lastIndexOf(CHANGESET_PATH_SEGMENT);
	if (idx < 0) {
		return undefined;
	}
	const changesetId = uri.slice(idx + CHANGESET_PATH_SEGMENT.length);
	if (!changesetId) {
		return undefined;
	}
	const ownerUri = uri.slice(0, idx);
	if (changesetId.startsWith(TURN_CHANGESET_PREFIX)) {
		const turnId = changesetId.slice(TURN_CHANGESET_PREFIX.length);
		if (!turnId || turnId.includes('/') || turnId === TURN_TEMPLATE_VARIABLE
			|| !isAhpChatChannel(ownerUri) || ResourceURI.parse(ownerUri).path.length <= 1) {
			return undefined;
		}
		return { ownerUri, sessionUri: undefined, changesetId, kind: ChangesetKind.Turn, turnId };
	}
	const sessionUri = parseFolderChangesetOwnerUri(ownerUri)?.sessionUri ?? (isAhpChatChannel(ownerUri) ? undefined : ownerUri);
	if (changesetId === BRANCH_CHANGESET_ID) {
		return { ownerUri, sessionUri, changesetId, kind: ChangesetKind.Branch };
	}
	if (changesetId === UNCOMMITTED_CHANGESET_ID) {
		return { ownerUri, sessionUri, changesetId, kind: ChangesetKind.Uncommitted };
	}
	if (changesetId === SESSION_CHANGESET_ID) {
		return { ownerUri, sessionUri, changesetId, kind: ChangesetKind.Session };
	}
	if (changesetId === WORKING_SET_CHANGESET_ID) {
		return { ownerUri, sessionUri, changesetId, kind: ChangesetKind.WorkingSet };
	}
	if (changesetId.startsWith(COMPARE_CHANGESET_PREFIX)) {
		const tail = changesetId.slice(COMPARE_CHANGESET_PREFIX.length);
		const parts = tail.split('/');
		// Reject anything that isn't exactly `<originalTurnId>/<modifiedTurnId>`,
		// and reject unexpanded template variables on either side.
		if (parts.length !== 2) {
			return undefined;
		}
		const [originalTurnId, modifiedTurnId] = parts;
		if (!originalTurnId || !modifiedTurnId
			|| originalTurnId === COMPARE_ORIGINAL_TEMPLATE_VARIABLE
			|| modifiedTurnId === COMPARE_MODIFIED_TEMPLATE_VARIABLE) {
			return undefined;
		}
		return { ownerUri, sessionUri, changesetId, kind: ChangesetKind.Compare, originalTurnId, modifiedTurnId };
	}
	if (changesetId.includes('/')) {
		return undefined;
	}
	return { ownerUri, sessionUri, changesetId, kind: ChangesetKind.Unknown };
}

/** The session containing a parsed changeset's owner, resolving a chat owner through its recorded owner. */
export function changesetSession(parsed: { readonly ownerUri: URI; readonly sessionUri: URI | undefined }, getChatOwner: (chat: URI) => URI | undefined): URI | undefined {
	return parsed.sessionUri ?? getChatOwner(parsed.ownerUri);
}

/** Template variable that a repository-scoped Branch or Uncommitted changeset expands with a `Repository.id`. */
const REPOSITORY_TEMPLATE_VARIABLE = '{repositoryId}';

/** The change kinds whose changeset is about one repository, and whose template carries {@link REPOSITORY_TEMPLATE_VARIABLE}. */
export type RepositoryChangesetKind = ChangesetKind.Branch | ChangesetKind.Uncommitted;

/** Whether `uriTemplate` needs a `Repository.id` (`<owner>/changeset/{branch|uncommitted}/{repositoryId}`). */
export function isRepositoryChangesetUriTemplate(uriTemplate: string): boolean {
	return uriTemplate.endsWith(`/${REPOSITORY_TEMPLATE_VARIABLE}`);
}

/** The catalogue template of the Branch or Uncommitted changeset of each repository of `ownerUri`. */
export function buildRepositoryChangesetUriTemplate(ownerUri: URI, kind: RepositoryChangesetKind): URI {
	return `${ownerUri}${CHANGESET_PATH_SEGMENT}${kind === ChangesetKind.Branch ? BRANCH_CHANGESET_ID : UNCOMMITTED_CHANGESET_ID}/${REPOSITORY_TEMPLATE_VARIABLE}`;
}

/** Expands a repository changeset template with `repositoryId`, percent-encoded. */
export function expandRepositoryChangesetUriTemplate(uriTemplate: string, repositoryId: string): URI {
	return uriTemplate.replace(REPOSITORY_TEMPLATE_VARIABLE, encodeURIComponent(repositoryId));
}

/** Parses `<owner>/changeset/{branch|uncommitted}/<repositoryId>`; `undefined` for any other URI, including an unexpanded template. */
export function parseRepositoryChangesetUri(uri: URI): { readonly ownerUri: URI; readonly kind: RepositoryChangesetKind; readonly repositoryId: string } | undefined {
	const idx = uri.lastIndexOf(CHANGESET_PATH_SEGMENT);
	if (idx < 0) {
		return undefined;
	}
	const [changesetId, encodedId, ...extra] = uri.slice(idx + CHANGESET_PATH_SEGMENT.length).split('/');
	const kind = changesetId === BRANCH_CHANGESET_ID ? ChangesetKind.Branch : changesetId === UNCOMMITTED_CHANGESET_ID ? ChangesetKind.Uncommitted : undefined;
	if (!kind || !encodedId || extra.length > 0 || encodedId === REPOSITORY_TEMPLATE_VARIABLE) {
		return undefined;
	}
	let repositoryId: string;
	try {
		repositoryId = decodeURIComponent(encodedId);
	} catch {
		return undefined;
	}
	return repositoryId && !repositoryId.includes('/') ? { ownerUri: uri.slice(0, idx), kind, repositoryId } : undefined;
}

/**
 * The catalogue of a session or chat as a client that declares the `repositoryChangesets` capability sees it: its Branch
 * and Uncommitted entries, each about one repository, are templates under the owner that the client expands with an id
 * from the owner's `repositories`. A Branch entry describes no branch, as each repository has its own. A session, which
 * lists every repository of its chats, offers both for each of them, as long as it has changes of its own.
 */
export function withRepositoryChangesetTemplates(ownerUri: URI, changesets: readonly Changeset[]): Changeset[] {
	const templates = changesets.map(changeset => changeset.changeKind === ChangesetKind.Branch || changeset.changeKind === ChangesetKind.Uncommitted
		? {
			...changeset,
			uriTemplate: buildRepositoryChangesetUriTemplate(ownerUri, changeset.changeKind),
			...(changeset.changeKind === ChangesetKind.Branch ? { description: repositoryBranchChangesetDescription() } : {}),
		}
		: changeset);
	if (isAhpChatChannel(ownerUri) || !changesets.some(changeset => changeset.changeKind === ChangesetKind.Session)) {
		return templates;
	}
	return [
		...templates,
		...(templates.some(changeset => changeset.changeKind === ChangesetKind.Branch) ? [] : [{
			label: branchChangesetLabel(),
			description: repositoryBranchChangesetDescription(),
			uriTemplate: buildRepositoryChangesetUriTemplate(ownerUri, ChangesetKind.Branch),
			changeKind: ChangesetKind.Branch,
			capabilities: { review: {} },
		}]),
		...(templates.some(changeset => changeset.changeKind === ChangesetKind.Uncommitted) ? [] : [{
			...buildUncommittedChangeset(ownerUri),
			uriTemplate: buildRepositoryChangesetUriTemplate(ownerUri, ChangesetKind.Uncommitted),
		}]),
	];
}

/** Returns `true` iff `uri` looks like a changeset URI we recognise. */
export function isChangesetUri(uri: URI): boolean {
	return parseChangesetUri(uri) !== undefined;
}

/** Returns `true` iff `uri` is the session-wide changeset URI. */
export function isSessionChangesetUri(uri: URI): boolean {
	return parseChangesetUri(uri)?.kind === ChangesetKind.Session;
}

/** Returns `true` iff `uri` is the uncommitted-changes changeset URI. */
export function isUncommittedChangesetUri(uri: URI): boolean {
	return parseChangesetUri(uri)?.kind === ChangesetKind.Uncommitted;
}

/** Returns the chat URI and turn id when `uri` is a per-turn changeset URI. */
export function parseTurnChangesetUri(uri: URI): { chatUri: URI; turnId: string } | undefined {
	const parsed = parseChangesetUri(uri);
	return parsed?.kind === ChangesetKind.Turn ? { chatUri: parsed.ownerUri, turnId: parsed.turnId } : undefined;
}

/** Returns the parsed turn ids when `uri` is a compare-turns changeset URI. */
export function parseCompareTurnsChangesetUri(uri: URI): { ownerUri: URI; originalTurnId: string; modifiedTurnId: string } | undefined {
	const parsed = parseChangesetUri(uri);
	if (parsed?.kind !== ChangesetKind.Compare) {
		return undefined;
	}
	return { ownerUri: parsed.ownerUri, originalTurnId: parsed.originalTurnId, modifiedTurnId: parsed.modifiedTurnId };
}

/**
 * Builds the ordered changeset catalogue for a session or chat channel.
 * Aggregate counts are filled in later by the diff producer as compute passes
 * complete.
 *
 * Ready session channels advertise the cumulative Session Changes entry, and
 * the Working Set entry with the session's changes that the user hasn't
 * accepted. The default chat is created together with the session and owns the temporary
 * uncommitted entry while the session is being created, as well as its
 * repository and turn catalogue after materialization. Peer chats additionally
 * advertise their own Session Changes entry, scoped to the edits made in that
 * chat, in place of the session's cumulative entry.
 *
 * The first two chat entries (`Branch`, `Uncommitted`) are
 * included only when Git state is available. An owner without Git state of its
 * own whose folders have repositories inside them (`hasNestedRepositories`)
 * lists their `Uncommitted` changes, after its checkpoint entries. The backing
 * per-changeset states are still registered for every owner; only the
 * catalogue advertisement is conditional.
 *
 * The Agent Merge entry is advertised by the chat that owns the enabled folder.
 * It uses the chat-owned compare-turns URI template because the repair range
 * belongs to that chat, and remains available after Agent Merge is disabled.
 * When chats share the folder, `resolveAgentMergeOwner` picks the one chat
 * whose transcript the repairs run in.
 * `branchChangesetOwnerUri` lets matching chat catalogues share one repository-level Branch Changes resource.
 * `isDefaultChat` is whether `ownerUri` is its session's recorded default chat.
 * `workspaceless` is the owner's own decision: the per-chat decision for a chat channel, the session marker for the session channel.
 * `branchChangesetBaseBranch` is resolved by the host using the same precedence as the branch diff.
 */
export function buildDefaultChangesetCatalog(ownerUri: URI, isDefaultChat: boolean, workspaceless: boolean, state?: ISessionWithDefaultChat, branchChangesetOwnerUri: URI = ownerUri, resolveAgentMergeOwner?: (folderKey: string, recordedChat: URI | undefined) => URI | undefined, branchChangesetBaseBranch?: string, hasNestedRepositories = false): Changeset[] {
	// Session that failed to create
	if (!state || state.lifecycle === SessionLifecycle.Failed) {
		return [];
	}

	if (!isAhpChatChannel(ownerUri.toString())) {
		if (state.lifecycle === SessionLifecycle.Creating || workspaceless) {
			return [];
		}
		return [{
			label: sessionChangesetLabel(),
			description: sessionChangesetDescription(),
			uriTemplate: buildSessionChangesetUri(ownerUri),
			changeKind: ChangesetKind.Session,
		}, {
			label: workingSetChangesetLabel(),
			description: workingSetChangesetDescription(),
			uriTemplate: buildWorkingSetChangesetUri(ownerUri),
			changeKind: ChangesetKind.WorkingSet,
		}];
	}

	// New Session
	if (state.lifecycle === SessionLifecycle.Creating) {
		if (workspaceless) {
			// Quick chat
			return [];
		}

		// Uncommitted changes
		return [buildUncommittedChangeset(ownerUri)];
	}

	const gitState = readSessionGitState(state._meta);
	const agentMergeChangeset = shouldAdvertiseAgentMergeChangeset(ownerUri, state, isDefaultChat, resolveAgentMergeOwner)
		? [{
			label: agentMergeChangesetLabel(),
			description: agentMergeChangesetDescription(),
			uriTemplate: buildCompareTurnsChangesetUriTemplate(ownerUri),
			changeKind: AGENT_MERGE_CHANGESET_ID,
		}] satisfies Changeset[]
		: [];
	const chatSessionChangeset = !isDefaultChat && !workspaceless
		? [{
			label: sessionChangesetLabel(),
			description: sessionChangesetDescription(),
			uriTemplate: buildSessionChangesetUri(ownerUri),
			changeKind: ChangesetKind.Session,
		}] satisfies Changeset[]
		: [];

	if (!gitState) {
		// No git repository, or only repositories inside its folders
		return [...chatSessionChangeset, {
			label: thisTurnChangesetLabel(),
			description: thisTurnChangesetDescription(),
			uriTemplate: buildTurnChangesetUriTemplate(ownerUri),
			changeKind: ChangesetKind.Turn
		},
		...(hasNestedRepositories ? [buildUncommittedChangeset(ownerUri)] : []),
		...agentMergeChangeset] satisfies Changeset[];
	}

	return [
		{
			label: branchChangesetLabel(),
			description: formatBranchChangesetDescription(gitState.branchName, branchChangesetBaseBranch),
			uriTemplate: buildBranchChangesetUri(branchChangesetOwnerUri),
			changeKind: ChangesetKind.Branch,
			capabilities: { review: {} }
		},
		buildUncommittedChangeset(ownerUri),
		...chatSessionChangeset,
		{
			label: thisTurnChangesetLabel(),
			description: thisTurnChangesetDescription(),
			uriTemplate: buildTurnChangesetUriTemplate(ownerUri),
			changeKind: ChangesetKind.Turn
		},
		{
			label: compareTurnsChangesetLabel(),
			description: compareTurnsChangesetDescription(),
			uriTemplate: buildCompareTurnsChangesetUriTemplate(ownerUri),
			changeKind: ChangesetKind.Compare
		},
		...agentMergeChangeset
	] satisfies Changeset[];
}

function shouldAdvertiseAgentMergeChangeset(ownerUri: URI, state: ISessionWithDefaultChat, isDefaultChat: boolean, resolveAgentMergeOwner: ((folderKey: string, recordedChat: URI | undefined) => URI | undefined) | undefined): boolean {
	const folderKey = state.workingDirectories?.[0] ? getWorkingDirectoryKey(state.workingDirectories[0]) : undefined;
	if (!isDefaultChat && folderKey === undefined) {
		return false;
	}
	const sessionFolderKey = isDefaultChat ? folderKey : undefined;
	const folderState = readAgentMergeFolderState(state.config?.values, folderKey, sessionFolderKey);
	const ownsEnabledFolder = folderState?.enabled === true
		&& (folderKey === undefined || !resolveAgentMergeOwner || resolveAgentMergeOwner(folderKey, folderState.chat) === ownerUri);
	if (ownsEnabledFolder || state.changesets?.some(changeset => changeset.changeKind === AGENT_MERGE_CHANGESET_ID)) {
		return true;
	}

	return state.turns.some(turn =>
		(turn.message.origin.kind === MessageKind.SystemNotification && isAgentMergeMessage(turn.message))
		|| getTurnResponseParts(turn).some(part =>
			part.kind === ResponsePartKind.SystemNotification
			&& readAgentSystemNotificationMeta(part).kind === AgentSystemNotificationKind.AgentMergeEnabled));
}
