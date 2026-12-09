/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { arrayEqualsC, structuralEquals } from '../../../../../../base/common/equals.js';
import { Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { constObservable, derived, derivedObservableWithCache, derivedOpts, IObservable, IReader, mapObservableArrayCached, observableFromEvent, observableValue } from '../../../../../../base/common/observable.js';
import { basename, extUriBiasedIgnorePathCase, isEqual, type IExtUri } from '../../../../../../base/common/resources.js';
import { format } from '../../../../../../base/common/strings.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { isDefined } from '../../../../../../base/common/types.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { isMultiRootSession } from '../../../../../../platform/agentHost/common/agentHostWorkingDirectories.js';
import { AGENT_MERGE_CHANGESET_ID, ChangesetKind, expandRepositoryChangesetUriTemplate, isRepositoryChangesetUriTemplate, resolveChangesetUriTemplate, resolveChatChangesetCatalogue, selectDefaultChangeset, type DefaultChangesetKind } from '../../../../../../platform/agentHost/common/changesetUri.js';
import { SET_BASE_BRANCH_OPERATION_ID } from '../../../../../../platform/agentHost/common/meta/agentBaseBranchOperationMeta.js';
import { isAgentMergeMessage } from '../../../../../../platform/agentHost/common/meta/agentMergeMessageMeta.js';
import { ChangesetOperationTargetKind, InvokeChangesetOperationResult } from '../../../../../../platform/agentHost/common/state/protocol/channels-changeset/commands.js';
import { ChangesetOperation, ChangesetOperationScope, type ChangesetFile, ChangesetOperationStatus } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ChangesetStatus, Changeset, isHostNoticeTurn, lastAttributableTurnId, MessageKind, StateComponents, TurnState, type ChangesetState, type ChatState, type ChatSummary, type Repository, type SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { ISessionChangeset, ISessionChangesetBaseBranchSelection, ISessionChangesetCapabilities, ISessionChangesetFolderFailure, ISessionChangesetOperation, ISessionChangesetOperationTarget, ISessionFileChange, ISessionTurnFileChange, SessionChangesetOperationScope, SessionChangesetOperationStatus, sessionFileChangesEqual } from '../../../../../services/sessions/common/session.js';
import { AgentHostBaseBranchSelection } from './agentHostBaseBranchSelection.js';
import { readSessionChangesetFolderFailures } from './agentHostSessionFolders.js';
import { changesetFileToChange } from './agentHostDiffs.js';
import { AgentHostPullRequestCreation } from './agentHostPullRequestCreation.js';
import { IAgentHostAdapterOptions } from './baseAgentHostSessionsProvider.js';
import { isIChatSessionFileChange2 } from '../../../../../common/chatSessionFileChange.js';

export interface IAgentHostChangeset extends Changeset {
	/** Provider-neutral identity when it differs from the protocol change kind. */
	readonly id?: string;
	/**
	 * Optional authoritative changes. `undefined` falls back to the changeset
	 * channel; an array, including an empty one, is used as-is.
	 */
	readonly changes?: IObservable<readonly ISessionFileChange[] | undefined>;
	/** Live changes layered over the authoritative changeset until its next cached `Recomputing` or `Ready` snapshot. */
	readonly streamingChanges?: IObservable<IAgentHostCurrentTurnChanges | undefined>;
}

/** File changes published by one active turn. */
export interface IAgentHostCurrentTurnChanges {
	readonly id: string;
	readonly changes: readonly ISessionTurnFileChange[];
}

/**
 * Returns the workspace file URI that identifies a change, matching the
 * convention used by {@link sessionFileChangesEqual}: the `uri` of a
 * {@link IChatSessionFileChange2} (always present, including for deletions) or
 * the `modifiedUri` of a legacy `IChatSessionFileChange`. Using `uri` — rather
 * than `modifiedUri ?? originalUri` — is important for deletions, whose
 * `modifiedUri` is absent and whose `originalUri` points at a pre-edit content
 * snapshot rather than the workspace path.
 */
function sessionFileChangeUri(change: ISessionFileChange): URI {
	return isIChatSessionFileChange2(change) ? change.uri : change.modifiedUri;
}

function mergeStreamingChanges(changes: readonly ISessionFileChange[], streamingChanges: readonly ISessionTurnFileChange[]): readonly ISessionFileChange[] {
	const result = [...changes];
	for (const streamingChange of streamingChanges) {
		let insertionIndex = result.length;
		let existing: ISessionFileChange | undefined;

		if (streamingChange.renamedFromUri) {
			const renamedIndex = result.findIndex(change => isEqual(sessionFileChangeUri(change), streamingChange.renamedFromUri));
			if (renamedIndex !== -1) {
				insertionIndex = renamedIndex;
				[existing] = result.splice(renamedIndex, 1);
			}
		}

		const index = result.findIndex(change => isEqual(sessionFileChangeUri(change), sessionFileChangeUri(streamingChange)));
		if (index !== -1) {
			insertionIndex = Math.min(insertionIndex, index);
			const [sameResource] = result.splice(index, 1);
			existing ??= sameResource;
		}

		if (!existing) {
			result.push(streamingChange);
			continue;
		}

		if (existing.originalUri === undefined && streamingChange.modifiedUri === undefined) {
			continue;
		}
		const merged = isIChatSessionFileChange2(streamingChange)
			? {
				...streamingChange,
				originalUri: existing.originalUri,
				insertions: existing.insertions,
				deletions: existing.deletions,
				reviewed: existing.reviewed ?? streamingChange.reviewed,
			}
			: streamingChange;
		result.splice(insertionIndex, 0, merged);
	}
	return result;
}

/**
 * For multi-root sessions, keeps only changes under the primary working
 * directory (`workingDirectories[0]`); single-root/empty/`undefined` inputs are
 * returned unchanged. Paths are compared on the primary's `file:` scheme so
 * `agent-host:`-wrapped changes still match and OS path-casing is respected.
 */
export function filterChangesToPrimaryWorkingDirectory(
	changes: readonly ISessionFileChange[],
	workingDirectories: readonly string[] | undefined
): readonly ISessionFileChange[] {
	if (!isMultiRootSession(workingDirectories)) {
		return changes;
	}

	const primary = workingDirectories?.[0];
	if (!primary) {
		return changes;
	}

	const primaryWorkingDirectory = URI.parse(primary);
	return changes.filter(change =>
		extUriBiasedIgnorePathCase.isEqualOrParent(
			primaryWorkingDirectory.with({ path: sessionFileChangeUri(change).path }),
			primaryWorkingDirectory));
}

/**
 * The host repository that `root`, a repository root in the client's URI space, is: the one with that root, else the
 * deepest whose root contains it, as for a folder below its repository's root. Host roots are mapped to the client's URI
 * space with `mapHostUri` first; a root is only matched, never used as an identity.
 */
export function findHostRepository<T extends Repository>(repositories: readonly T[], root: URI, mapHostUri: (uri: URI) => URI, extUri: IExtUri): T | undefined {
	let deepest: { readonly repository: T; readonly root: URI } | undefined;
	for (const repository of repositories) {
		const candidate = mapHostUri(URI.parse(repository.root));
		if (extUri.isEqual(candidate, root)) {
			return repository;
		}
		if (extUri.isEqualOrParent(root, candidate) && (!deepest || extUri.isEqualOrParent(candidate, deepest.root))) {
			deepest = { repository, root: candidate };
		}
	}
	return deepest?.repository;
}

/**
 * The Branch or Uncommitted catalogue entry of one repository, from the host's template (see
 * `ClientCapabilities.repositoryChangesets`) expanded with the id that `repositories` has for it. `undefined` when the
 * entry is no template, or when the owner lists no repositories.
 */
export function expandRepositoryChangeset<T extends Changeset>(changeset: T, ownerUri: URI, repository: Repository | undefined): T | undefined {
	if (!isRepositoryChangesetUriTemplate(changeset.uriTemplate) || !repository) {
		return undefined;
	}
	return { ...changeset, uriTemplate: expandRepositoryChangesetUriTemplate(resolveChangesetUriTemplate(ownerUri.toString(), changeset.uriTemplate), repository.id) };
}

export function createChangesets(
	sessionUri: URI,
	options: IAgentHostAdapterOptions,
	isActiveSessionObs: IObservable<boolean>,
	changesets: readonly IAgentHostChangeset[] | undefined,
	chatUri?: URI,
	defaultChangesetKind: DefaultChangesetKind | undefined = options.defaultChangesetKind,
): readonly ISessionChangeset[] {
	if (!changesets) {
		return [];
	}

	const sessionChangesets: ISessionChangeset[] = [];

	const defaultChangeset = selectDefaultChangeset(changesets, defaultChangesetKind);

	for (const catalogueEntry of changesets) {
		const isDefault = chatUri !== undefined && catalogueEntry === defaultChangeset;
		// A relative template parses to a local filesystem path, so resolve before use.
		const changeset = {
			...catalogueEntry,
			uriTemplate: resolveChangesetUriTemplate((chatUri ?? sessionUri).toString(), catalogueEntry.uriTemplate),
		};

		if (
			changeset.changeKind === ChangesetKind.Branch ||
			changeset.changeKind === ChangesetKind.Uncommitted ||
			changeset.changeKind === ChangesetKind.Session
		) {
			// Branch Changes, Uncommitted Changes, and Session Changes
			sessionChangesets.push(options.instantiationService.createInstance(AgentHostChangeset, sessionUri, options, isActiveSessionObs, {
				...changeset, isDefault
			}));
		} else if (changeset.changeKind === ChangesetKind.Turn) {
			// Last Turn Changes
			sessionChangesets.push(options.instantiationService.createInstance(AgentHostLastTurnChangeset, sessionUri, chatUri, options, isActiveSessionObs, {
				...changeset, isDefault
			}));
		} else if (changeset.changeKind === AGENT_MERGE_CHANGESET_ID) {
			sessionChangesets.push(options.instantiationService.createInstance(AgentHostAgentMergeChangeset, sessionUri, chatUri, options, isActiveSessionObs, {
				...changeset, isDefault
			}));
		}
	}

	return sessionChangesets;
}

export function createChatChangesets(
	sessionUri: URI,
	chatUriObs: IObservable<URI | undefined>,
	options: IAgentHostAdapterOptions,
	isActiveSessionObs: IObservable<boolean>,
	currentTurnChanges?: IObservable<IAgentHostCurrentTurnChanges | undefined>,
	defaultChangesetKindObs: IObservable<DefaultChangesetKind | undefined> = constObservable(options.defaultChangesetKind),
): IObservable<readonly ISessionChangeset[] | undefined> {
	const chatStateObs = createActiveSessionSubscriptionObs<ChatState>(
		options,
		isActiveSessionObs,
		StateComponents.Chat,
		chatUriObs,
	);
	const sessionStateObs = createActiveSessionSubscriptionObs<SessionState>(
		options,
		isActiveSessionObs,
		StateComponents.Session,
		constObservable(sessionUri),
	);
	let lastChatCatalogue: readonly Changeset[] | undefined;
	let lastSessionCatalogue: readonly Changeset[] | undefined;
	let lastChatRepositories: readonly Repository[] | undefined;
	let lastSessionRepositories: readonly Repository[] | undefined;
	let lastChatUri: URI | undefined;
	let lastDefaultChatUri: string | undefined;
	let lastDefaultChangesetKind: DefaultChangesetKind | undefined;
	let lastChangesets: readonly ISessionChangeset[] | undefined;
	const currentTurnFileChanges = currentTurnChanges
		? derived(reader => currentTurnChanges.read(reader)?.changes)
		: undefined;
	return derived(reader => {
		const chatUri = chatUriObs.read(reader);
		const chatState = chatStateObs.read(reader).read(reader);
		const sessionState = sessionStateObs.read(reader).read(reader);
		if (!chatUri || !chatState || chatState instanceof Error || sessionState instanceof Error) {
			return undefined;
		}
		const defaultChatUri = sessionState?.defaultChat;
		const defaultChangesetKind = defaultChangesetKindObs.read(reader);
		if (isEqual(chatUri, lastChatUri) && defaultChatUri === lastDefaultChatUri && defaultChangesetKind === lastDefaultChangesetKind
			&& chatState.changesets === lastChatCatalogue && sessionState?.changesets === lastSessionCatalogue
			&& chatState.repositories === lastChatRepositories && sessionState?.repositories === lastSessionRepositories && lastChangesets !== undefined) {
			return lastChangesets;
		}
		const resolvedCatalogue = resolveChatChangesetCatalogue(chatUri.toString(), chatState.changesets, sessionState?.changesets, defaultChatUri);
		if (resolvedCatalogue === undefined) {
			lastChatCatalogue = undefined;
			lastSessionCatalogue = undefined;
			lastChangesets = undefined;
			return undefined;
		}
		lastChatCatalogue = chatState.changesets;
		lastSessionCatalogue = sessionState?.changesets;
		lastChatRepositories = chatState.repositories;
		lastSessionRepositories = sessionState?.repositories;
		lastChatUri = chatUri;
		lastDefaultChatUri = defaultChatUri;
		lastDefaultChangesetKind = defaultChangesetKind;
		// A changeset of one repository, which the host offers for each, shows the owner's first repository: its default
		const catalogue = resolvedCatalogue.flatMap(({ changeset, owner }): Changeset[] => {
			const ownerUri = owner === 'session' ? sessionUri : chatUri;
			if (!isRepositoryChangesetUriTemplate(changeset.uriTemplate)) {
				return [{ ...changeset, uriTemplate: resolveChangesetUriTemplate(ownerUri.toString(), changeset.uriTemplate) }];
			}
			const expanded = expandRepositoryChangeset(changeset, ownerUri, (owner === 'session' ? sessionState?.repositories : chatState.repositories)?.[0]);
			return expanded ? [expanded] : [];
		});
		lastChangesets = createChangesets(sessionUri, options, isActiveSessionObs, catalogue.map(changeset => ({
			...changeset,
			changes: changeset.changeKind === ChangesetKind.Turn ? currentTurnFileChanges : undefined,
			streamingChanges: changeset.changeKind === ChangesetKind.Branch
				|| changeset.changeKind === ChangesetKind.Uncommitted
				|| changeset.changeKind === ChangesetKind.Session
				? currentTurnChanges
				: undefined,
		})), chatUri, defaultChangesetKind);
		return lastChangesets;
	});
}

export function createActiveSessionSubscriptionObs<T>(
	options: IAgentHostAdapterOptions,
	isActiveSessionObs: IObservable<boolean>,
	component: StateComponents,
	resourceObs: IObservable<URI | undefined>,
): IObservable<IObservable<T | Error | undefined | null>> {
	return derived(reader => {
		const connection = options.getConnection(reader);
		if (!connection) {
			return constObservable(null);
		}

		const resource = resourceObs.read(reader);
		if (!resource) {
			return constObservable(null);
		}

		const isActiveSession = isActiveSessionObs.read(reader);
		if (!isActiveSession) {
			return constObservable(null);
		}

		const subscriptionRef = reader.store.add(connection.getSubscription(component, resource, 'AgentHostSessionChangesets'));

		return observableFromEvent(Event.any(subscriptionRef.object.onDidChange, subscriptionRef.object.onDidError ?? Event.None),
			() => subscriptionRef.object.value as T | Error | undefined);
	});
}

/**
 * Selects the URI of the session's most recently modified chat — the one that
 * holds the session's "last turn". Falls back to the session's advertised
 * default chat (`defaultChat`) when the
 * state is absent/errored or lists no chat.
 *
 * Shared by {@link AgentHostLastTurnChangeset} and the output-stream-derived
 * last-turn changes so the "Last Turn Changes" changeset and the chat input
 * status pills always resolve the same chat.
 */
export function selectMostRecentChatUri(sessionState: SessionState | Error | undefined | null, defaultChat: string | undefined): URI | undefined {
	if (!sessionState || sessionState instanceof Error) {
		return defaultChat !== undefined ? URI.parse(defaultChat) : undefined;
	}

	// `modifiedAt` is ISO 8601, so lexicographic compare is chronological.
	const mostRecentChat = sessionState.chats.reduce<ChatSummary | undefined>(
		(best, c) => !best || c.modifiedAt > best.modifiedAt ? c : best,
		undefined
	);
	const chat = mostRecentChat?.resource ?? defaultChat;
	return chat !== undefined ? URI.parse(chat) : undefined;
}

function toUri(resource: string | undefined): URI | undefined {
	return resource !== undefined ? URI.parse(resource) : undefined;
}

function toSessionChangesetOperationScope(scope: ChangesetOperationScope): SessionChangesetOperationScope {
	switch (scope) {
		case ChangesetOperationScope.Changeset: return SessionChangesetOperationScope.Changeset;
		case ChangesetOperationScope.Resource: return SessionChangesetOperationScope.Resource;
		case ChangesetOperationScope.Range: return SessionChangesetOperationScope.Range;
		default: throw new Error(`Unknown ChangesetOperationScope: ${scope}`);
	}
}

function toSessionChangesetOperationStatus(status: ChangesetOperationStatus): SessionChangesetOperationStatus {
	switch (status) {
		case ChangesetOperationStatus.Idle: return SessionChangesetOperationStatus.Idle;
		case ChangesetOperationStatus.Running: return SessionChangesetOperationStatus.Running;
		case ChangesetOperationStatus.Error: return SessionChangesetOperationStatus.Error;
		case ChangesetOperationStatus.Disabled: return SessionChangesetOperationStatus.Disabled;
		default: throw new Error(`Unknown ChangesetOperationStatus: ${status}`);
	}
}

function toSessionChangesetOperation(operation: ChangesetOperation): ISessionChangesetOperation {
	return {
		id: operation.id,
		label: operation.label,
		description: operation.description,
		icon: operation.icon
			? ThemeIcon.fromId(operation.icon)
			: undefined,
		group: operation.group,
		confirmation: operation.confirmation
			? typeof operation.confirmation === 'string'
				? operation.confirmation
				: new MarkdownString(operation.confirmation.markdown, {
					isTrusted: false, supportThemeIcons: true
				})
			: undefined,
		scopes: operation.scopes.map(toSessionChangesetOperationScope),
		status: toSessionChangesetOperationStatus(operation.status),
	};
}

abstract class AbstractAgentHostChangeset implements ISessionChangeset {
	abstract readonly id: string;
	abstract readonly label: string;
	abstract readonly description: string | undefined;

	abstract readonly isEnabled: IObservable<boolean>;
	abstract readonly isDefault: IObservable<boolean>;

	readonly originalCheckpointRef = observableValue(this, undefined);
	readonly modifiedCheckpointRef = observableValue(this, undefined);

	readonly isLoadingChanges: IObservable<boolean>;
	readonly changes: IObservable<readonly ISessionFileChange[]>;
	readonly operations: IObservable<readonly ISessionChangesetOperation[]>;
	readonly baseBranchSelection: IObservable<ISessionChangesetBaseBranchSelection | undefined>;
	readonly folderFailures: IObservable<readonly ISessionChangesetFolderFailure[]>;

	readonly capabilities: ISessionChangesetCapabilities;

	private readonly _locallyRunningOperationCounts = observableValue<ReadonlyMap<string, number>>(this, new Map());

	protected abstract readonly channelUriObs: IObservable<URI | undefined>;
	protected abstract readonly changesetStateObs: IObservable<IObservable<ChangesetState | Error | undefined | null>>;
	private readonly _changesetFilesObs: IObservable<readonly ChangesetFile[] | undefined>;

	constructor(
		sessionUri: URI,
		isActiveSessionObs: IObservable<boolean>,
		changeset: IAgentHostChangeset & { isDefault: boolean },
		private readonly _options: IAgentHostAdapterOptions,
		private readonly _dialogService: IDialogService,
	) {
		this.capabilities = {
			review: changeset.capabilities?.review !== undefined
		} satisfies ISessionChangesetCapabilities;

		// The host records the folders it could not compute in the session's metadata, by changeset
		const folderFailuresSessionStateObs = createActiveSessionSubscriptionObs<SessionState>(_options, isActiveSessionObs, StateComponents.Session, constObservable(sessionUri));
		this.folderFailures = derivedOpts<readonly ISessionChangesetFolderFailure[]>({ owner: this, equalsFn: arrayEqualsC((a, b) => isEqual(a.workingDirectory, b.workingDirectory) && a.message === b.message && a.detail === b.detail) }, reader => {
			const sessionState = folderFailuresSessionStateObs.read(reader).read(reader);
			const channel = this.channelUriObs.read(reader);
			if (!sessionState || sessionState instanceof Error || !channel) {
				return [];
			}
			return readSessionChangesetFolderFailures(sessionState._meta, channel.toString(), uri => _options.mapWorkingDirectoryUri?.(uri) ?? uri);
		});

		const retainUntilChangesetFilesPublished = <T extends readonly ISessionFileChange[]>(source: IObservable<T | undefined> | undefined) => {
			let changesetStateWithProvidedChanges: ChangesetState | Error | undefined | null;
			return derivedObservableWithCache<T | undefined>(this, (reader, lastValue) => {
				const providedChanges = source?.read(reader);
				if (providedChanges !== undefined) {
					changesetStateWithProvidedChanges = this.changesetStateObs.read(reader).read(reader);
					return providedChanges;
				}
				if (lastValue === undefined) {
					return undefined;
				}
				const changesetState = this.changesetStateObs.read(reader).read(reader);
				if (changesetState === changesetStateWithProvidedChanges
					|| !changesetState
					|| changesetState instanceof Error
					|| (changesetState.status !== ChangesetStatus.Ready && changesetState.status !== ChangesetStatus.Recomputing)) {
					return lastValue;
				}
				changesetStateWithProvidedChanges = undefined;
				return undefined;
			});
		};
		const providedChangesObs = retainUntilChangesetFilesPublished(changeset.changes);
		const streamingChangesObs = (() => {
			let publishedTurnId: string | undefined;
			let changesetStateWithProvidedChanges: ChangesetState | Error | undefined | null;
			return derivedObservableWithCache<readonly ISessionTurnFileChange[] | undefined>(this, (reader, lastValue) => {
				const streamingChanges = changeset.streamingChanges?.read(reader);
				if (streamingChanges !== undefined) {
					if (streamingChanges.changes.length > 0) {
						publishedTurnId = streamingChanges.id;
					}
					if (publishedTurnId !== streamingChanges.id) {
						return undefined;
					}
					changesetStateWithProvidedChanges = this.changesetStateObs.read(reader).read(reader);
					return streamingChanges.changes;
				}
				if (lastValue === undefined) {
					return undefined;
				}
				const changesetState = this.changesetStateObs.read(reader).read(reader);
				if (changesetState === changesetStateWithProvidedChanges
					|| !changesetState
					|| changesetState instanceof Error
					|| (changesetState.status !== ChangesetStatus.Ready && changesetState.status !== ChangesetStatus.Recomputing)) {
					return lastValue;
				}
				publishedTurnId = undefined;
				changesetStateWithProvidedChanges = undefined;
				return undefined;
			});
		})();

		/**
		 * How far a base branch change this client started got: from the pick until the host reports the Branch changeset
		 * `Computing` against the new base, then `computing`, during which loading follows the host, whose `Ready` shows
		 * the new files while the operation still refreshes the Git state.
		 */
		const baseBranchChangeObs = derivedObservableWithCache<'none' | 'awaitingComputation' | 'computing'>(this, (reader, lastValue) => {
			if (!this._locallyRunningOperationCounts.read(reader).has(SET_BASE_BRANCH_OPERATION_ID)) {
				return 'none';
			}
			const changesetState = this.changesetStateObs.read(reader).read(reader);
			const computing = !!changesetState && !(changesetState instanceof Error) && changesetState.status === ChangesetStatus.Computing;
			return computing || lastValue === 'computing' ? 'computing' : 'awaitingComputation';
		});

		this.isLoadingChanges = derived(reader => {
			if (providedChangesObs.read(reader) !== undefined || streamingChangesObs.read(reader) !== undefined) {
				return false;
			}

			if (baseBranchChangeObs.read(reader) === 'awaitingComputation') {
				return true;
			}

			const changesetState = this.changesetStateObs.read(reader).read(reader);

			// If the changeset state is `undefined`, it means that the first snapshot
			// has not yet arrived, so in order to avoid any flickering in the Changes
			// view, we consider this temporary state as if the changes are still being
			// computed.
			if (changesetState === undefined) {
				return true;
			}

			if (changesetState === null || changesetState instanceof Error) {
				return false;
			}

			// There is no cached file list, so we are doing the initial computation
			return changesetState.status === ChangesetStatus.Computing;
		});

		const mapDiffUri = this._options.mapDiffUri;
		const useModifiedSnapshot = changeset.changeKind === ChangesetKind.Session || changeset.changeKind === ChangesetKind.Turn;

		// Hold the raw `ChangesetFile[]` (with last-value semantics) so unchanged
		// files keep their reference across reducer updates, enabling the
		// per-file cache below to skip rebuilding them.
		this._changesetFilesObs = derivedObservableWithCache<readonly ChangesetFile[] | undefined>(this, (reader, lastValue) => {
			const changesetState = this.changesetStateObs.read(reader).read(reader);
			if (changesetState === null || changesetState instanceof Error) {
				return [];
			}

			if (changesetState === undefined) {
				return lastValue;
			}

			return changesetState.files;
		});

		// Build one change per file, reusing the cached result for files whose
		// `ChangesetFile` reference is unchanged so only changed files are
		// re-parsed and re-mapped.
		const mappedChangesObs = mapObservableArrayCached(this,
			this._changesetFilesObs.map(files => files ?? []),
			file => changesetFileToChange(file, mapDiffUri, useModifiedSnapshot));

		const changesObs = derived<readonly ISessionFileChange[] | undefined>(this, reader => {
			return mappedChangesObs.read(reader).filter(isDefined);
		});

		this.changes = derivedOpts({ equalsFn: sessionFileChangesEqual }, reader => {
			const changes = providedChangesObs.read(reader) ?? changesObs.read(reader) ?? [];
			const streamingChanges = streamingChangesObs.read(reader);
			return this._filterChanges(streamingChanges ? mergeStreamingChanges(changes, streamingChanges) : changes, reader);
		});

		const operationsObs = derivedObservableWithCache<readonly ISessionChangesetOperation[]>(this, (reader, lastValue) => {
			const changesetState = this.changesetStateObs.read(reader).read(reader);
			if (changesetState === null || changesetState instanceof Error) {
				return [];
			}

			if (changesetState === undefined) {
				return lastValue ?? [];
			}

			return changesetState.operations?.map(toSessionChangesetOperation) ?? [];
		});

		const pullRequestCreation = new AgentHostPullRequestCreation(
			() => this._options.getConnection(),
			() => this.channelUriObs.get(),
			(operationId, metadata) => this._invokeOperation(operationId, undefined, metadata),
			chat => this._options.getBackendChatResource?.(chat),
			this._options.signIn,
		);
		const baseBranchSelection = new AgentHostBaseBranchSelection(
			() => this._options.getConnection(),
			() => this.channelUriObs.get(),
			(operationId, metadata) => this._invokeOperation(operationId, undefined, metadata),
		);
		this.baseBranchSelection = derived(this, reader => baseBranchSelection.isAvailable(operationsObs.read(reader)) ? baseBranchSelection : undefined);
		this.operations = derivedOpts({ equalsFn: arrayEqualsC(structuralEquals) }, reader => {
			const locallyRunningOperationCounts = this._locallyRunningOperationCounts.read(reader);
			return pullRequestCreation.mapOperations(baseBranchSelection.mapOperations(operationsObs.read(reader)))
				.map(operation => locallyRunningOperationCounts.has(operation.id) && operation.status !== SessionChangesetOperationStatus.Running
					? { ...operation, status: SessionChangesetOperationStatus.Running }
					: operation);
		});
	}

	/**
	 * Hook applied to the computed changes before they are published on
	 * {@link changes}. The base implementation performs no filtering; subclasses
	 * may override to restrict the set (e.g. the "Last Turn Changes" changeset
	 * limits multi-root sessions to their primary working directory). Runs inside
	 * the {@link changes} derived, so overrides may read observables via `reader`.
	 */
	protected _filterChanges(changes: readonly ISessionFileChange[], reader: IReader): readonly ISessionFileChange[] {
		return changes;
	}

	async invokeOperation(operationId: string, target?: ISessionChangesetOperationTarget, _meta?: Record<string, unknown>): Promise<void> {
		await this._invokeOperation(operationId, target, _meta);
	}

	private async _invokeOperation(operationId: string, target?: ISessionChangesetOperationTarget, _meta?: Record<string, unknown>): Promise<InvokeChangesetOperationResult | undefined> {
		const connection = this._options.getConnection();
		if (!connection) {
			throw new Error(`Cannot invoke changeset operation '${operationId}' because the agent host connection is unavailable.`);
		}

		const channel = this.channelUriObs.get();
		if (!channel) {
			throw new Error(`Cannot invoke changeset operation '${operationId}' because the changeset channel is unavailable.`);
		}

		const operation = this.operations.get().find(o => o.id === operationId);
		if (operation?.confirmation) {
			const message = typeof operation.confirmation === 'string'
				? operation.confirmation
				: operation.confirmation.value;
			const { confirmed } = await this._dialogService.confirm({
				type: 'warning',
				message: target?.kind === 'resource'
					? format(message, basename(target.resource))
					: message,
				primaryButton: operation.label,
			});
			if (!confirmed) {
				return;
			}
		}

		// Every user invocation (button bar, toolbars, Sync Changes, Create PR
		// form, branch checkout) funnels through here, so this is the single
		// place it is reported: after a confirmation was accepted and before the
		// operation runs, so cancellations are excluded but failures are not.
		this._options.onDidInvokeChangesetOperation?.(operationId, _meta);

		this._setOperationLocallyRunning(operationId, true);
		try {
			return await connection.invokeChangesetOperation({
				operationId,
				channel: channel.toString(),
				target: target?.kind === 'resource'
					? {
						kind: ChangesetOperationTargetKind.Resource,
						resource: connection.resourceUris.toAgentHost(target.resource).toString()
					}
					: undefined,
				_meta
			});
		} finally {
			this._setOperationLocallyRunning(operationId, false);
		}
	}

	private _setOperationLocallyRunning(operationId: string, running: boolean): void {
		const counts = new Map(this._locallyRunningOperationCounts.get());
		const count = counts.get(operationId) ?? 0;
		if (running) {
			counts.set(operationId, count + 1);
		} else if (count <= 1) {
			counts.delete(operationId);
		} else {
			counts.set(operationId, count - 1);
		}
		this._locallyRunningOperationCounts.set(counts, undefined);
	}

	setReviewState(resources: readonly URI[], reviewed: boolean): void {
		if (!this.capabilities.review) {
			return;
		}

		const connection = this._options.getConnection();
		const channel = this.channelUriObs.get();
		if (!connection || !channel) {
			return;
		}

		const files = resources.map(resource => {
			const file = this._changesetFilesObs.get()?.find(candidate => {
				const change = changesetFileToChange(candidate, this._options.mapDiffUri);
				return isEqual(change?.uri, resource) || isEqual(change?.modifiedUri, resource) || isEqual(change?.originalUri, resource);
			});
			if (!file) {
				throw new Error(`Resource '${resource.toString()}' is not part of changeset '${this.id}'`);
			}
			return file.id;
		});

		if (files.length === 0) {
			return;
		}

		connection.dispatch(channel.toString(), {
			type: ActionType.ChangesetFilesReviewChanged,
			files,
			reviewed,
		});
	}
}

class AgentHostChangeset extends AbstractAgentHostChangeset {
	readonly id: string;
	readonly resource: URI;

	private _label: string;
	get label(): string { return this._label; }

	private _description?: string;
	get description(): string | undefined { return this._description; }

	readonly isEnabled = constObservable(true);
	readonly isDefault: IObservable<boolean>;

	protected override readonly channelUriObs: IObservable<URI | undefined>;
	protected override readonly changesetStateObs: IObservable<IObservable<ChangesetState | Error | undefined | null>>;

	constructor(
		sessionUri: URI,
		options: IAgentHostAdapterOptions,
		isActiveSessionObs: IObservable<boolean>,
		changesetSummary: IAgentHostChangeset & { isDefault: boolean },
		@IDialogService dialogService: IDialogService,
	) {
		super(sessionUri, isActiveSessionObs, changesetSummary, options, dialogService);

		this.resource = URI.parse(changesetSummary.uriTemplate);
		this.channelUriObs = constObservable(this.resource);

		this.changesetStateObs = createActiveSessionSubscriptionObs<ChangesetState>(
			options,
			isActiveSessionObs,
			StateComponents.Changeset,
			this.channelUriObs,
		);

		this.id = changesetSummary.id ?? changesetSummary.changeKind;
		this._label = changesetSummary.label;
		this._description = changesetSummary.description;

		this.isDefault = constObservable(changesetSummary.isDefault);
	}
}

class AgentHostLastTurnChangeset extends AbstractAgentHostChangeset {
	readonly id: string;
	readonly label = localize('lastTurnChanges', "Last Turn");
	readonly description = localize('lastTurnChangesDescription', "Show only changes made in the last turn");

	readonly isDefault = observableValue(this, false);
	readonly isEnabled: IObservable<boolean>;

	protected override readonly channelUriObs: IObservable<URI | undefined>;
	protected readonly changesetStateObs: IObservable<IObservable<ChangesetState | Error | undefined | null>>;

	/**
	 * The session's ordered working directories (index 0 is the primary), read
	 * from the existing session-state subscription. Used to filter the last-turn
	 * changes to the primary working directory for multi-root sessions.
	 */
	private readonly _workingDirectoriesObs: IObservable<readonly string[] | undefined>;

	constructor(
		sessionUri: URI,
		chatUri: URI | undefined,
		options: IAgentHostAdapterOptions,
		isActiveSessionObs: IObservable<boolean>,
		changesetSummary: IAgentHostChangeset & { isDefault: boolean },
		@IDialogService dialogService: IDialogService,
	) {
		super(sessionUri, isActiveSessionObs, changesetSummary, options, dialogService);

		this.id = changesetSummary.changeKind;

		const sessionStateObs = chatUri
			? undefined
			: createActiveSessionSubscriptionObs<SessionState>(
				options,
				isActiveSessionObs,
				StateComponents.Session,
				constObservable(sessionUri),
			);

		const mostRecentChatUriObs = chatUri
			? constObservable(chatUri)
			: derivedOpts({ equalsFn: isEqual }, reader => {
				const sessionState = sessionStateObs?.read(reader).read(reader);
				const advertised = sessionState && !(sessionState instanceof Error) ? sessionState.defaultChat : undefined;
				return selectMostRecentChatUri(sessionState, advertised);
			});

		const chatStateObs = createActiveSessionSubscriptionObs<ChatState>(
			options,
			isActiveSessionObs,
			StateComponents.Chat,
			mostRecentChatUriObs,
		);

		this._workingDirectoriesObs = derived(reader => {
			const ownerState = chatUri
				? chatStateObs.read(reader).read(reader)
				: sessionStateObs?.read(reader).read(reader);
			if (!ownerState || ownerState instanceof Error) {
				return undefined;
			}
			return ownerState.workingDirectories;
		});

		const lastTurnIdObs = derived(reader => {
			const chatState = chatStateObs.read(reader).read(reader);
			if (!chatState || chatState instanceof Error) {
				return undefined;
			}
			// Prefer the in-progress turn so the "last turn" reflects streaming
			// edits live; once it completes it moves into `turns` under the same
			// id, so the tracked changeset transitions seamlessly.
			if (chatState.activeTurn && !isHostNoticeTurn(chatState.activeTurn)) {
				return chatState.activeTurn.id;
			}
			return lastAttributableTurnId(chatState.turns);
		});

		// Last turn changes
		this.channelUriObs = derivedOpts({ equalsFn: isEqual }, reader => {
			const lastTurnId = lastTurnIdObs.read(reader);
			if (!lastTurnId) {
				return undefined;
			}

			const uri = changesetSummary.uriTemplate.replace('{turnId}', lastTurnId);
			return uri ? URI.parse(uri) : undefined;
		});

		// Subscribe to last turn changes
		this.changesetStateObs = createActiveSessionSubscriptionObs<ChangesetState>(
			options,
			isActiveSessionObs,
			StateComponents.Changeset,
			this.channelUriObs,
		);

		this.isEnabled = derived(reader => this.channelUriObs.read(reader) !== undefined);
	}

	/**
	 * For multi-root sessions, restrict the last-turn changes to files under the
	 * session's primary working directory so the single-root Changes tree in the
	 * Agents Window stays renderable. Single-root sessions are unaffected —
	 * {@link filterChangesToPrimaryWorkingDirectory} returns the input unchanged.
	 */
	protected override _filterChanges(changes: readonly ISessionFileChange[], reader: IReader): readonly ISessionFileChange[] {
		return filterChangesToPrimaryWorkingDirectory(changes, this._workingDirectoriesObs.read(reader));
	}
}

class AgentHostAgentMergeChangeset extends AbstractAgentHostChangeset {
	readonly id = AGENT_MERGE_CHANGESET_ID;
	readonly label: string;
	readonly description: string | undefined;

	readonly isEnabled = constObservable(true);
	readonly isDefault: IObservable<boolean>;

	protected override readonly channelUriObs: IObservable<URI | undefined>;
	protected readonly changesetStateObs: IObservable<IObservable<ChangesetState | Error | undefined | null>>;

	constructor(
		sessionUri: URI,
		chatUri: URI | undefined,
		options: IAgentHostAdapterOptions,
		isActiveSessionObs: IObservable<boolean>,
		changesetSummary: IAgentHostChangeset & { isDefault: boolean },
		@IDialogService dialogService: IDialogService,
	) {
		super(sessionUri, isActiveSessionObs, changesetSummary, options, dialogService);

		this.label = changesetSummary.label;
		this.description = changesetSummary.description;
		this.isDefault = constObservable(changesetSummary.isDefault);

		const chatStateObs = createActiveSessionSubscriptionObs<ChatState>(
			options,
			isActiveSessionObs,
			StateComponents.Chat,
			constObservable(chatUri ?? toUri(options.getBackendDefaultChat(sessionUri, undefined))),
		);

		this.channelUriObs = derivedOpts({ equalsFn: isEqual }, reader => {
			const range = getAgentMergeChangesetRange(chatStateObs.read(reader).read(reader));
			if (!range) {
				return undefined;
			}
			return URI.parse(changesetSummary.uriTemplate
				.replace('{originalTurnId}', range.originalTurnId)
				.replace('{modifiedTurnId}', range.modifiedTurnId));
		});

		this.changesetStateObs = createActiveSessionSubscriptionObs<ChangesetState>(
			options,
			isActiveSessionObs,
			StateComponents.Changeset,
			this.channelUriObs,
		);
	}
}

function getAgentMergeChangesetRange(chatState: ChatState | Error | undefined | null): { readonly originalTurnId: string; readonly modifiedTurnId: string } | undefined {
	if (!chatState || chatState instanceof Error || chatState.activeTurn?.message.origin.kind === MessageKind.User) {
		return undefined;
	}

	let originalTurnId: string | undefined;
	let modifiedTurnId: string | undefined;
	for (const turn of chatState.turns) {
		if (turn.message.origin.kind === MessageKind.User) {
			originalTurnId = turn.state === TurnState.Cancelled ? undefined : turn.id;
			modifiedTurnId = undefined;
		} else if (originalTurnId
			&& turn.state !== TurnState.Cancelled
			&& turn.message.origin.kind === MessageKind.SystemNotification
			&& isAgentMergeMessage(turn.message)) {
			modifiedTurnId = turn.id;
		}
	}

	return originalTurnId && modifiedTurnId ? { originalTurnId, modifiedTurnId } : undefined;
}
