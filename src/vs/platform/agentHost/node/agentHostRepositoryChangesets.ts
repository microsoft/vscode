/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SequencerByKey } from '../../../base/common/async.js';
import { toErrorMessage } from '../../../base/common/errorMessage.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ILogService } from '../../log/common/log.js';
import { getWorkingDirectoryScopeId } from '../common/agentHostWorkingDirectories.js';
import { buildBranchChangesetUri, buildFolderChangesetOwnerUri, buildUncommittedChangesetUri, ChangesetKind, parseRepositoryChangesetUri } from '../common/changesetUri.js';
import { ActionType, isChangesetAction, type ActionEnvelope } from '../common/state/sessionActions.js';
import { AhpErrorCodes } from '../common/state/sessionProtocol.js';
import { ChangesetStatus, isAhpChatChannel, type ErrorInfo, type URI as ProtocolURI } from '../common/state/sessionState.js';
import { AgentHostStateManager } from './agentHostStateManager.js';
import { IAgentHostRepositoriesService } from './agentHostRepositoriesService.js';

/** Subscribes the changesets that repository changesets show, as a client of their own would. */
export interface IRepositoryChangesetTargets {
	subscribe(target: ProtocolURI, subscriberId: string): Promise<void>;
	unsubscribe(target: ProtocolURI, subscriberId: string): void;
}

/** The subscriber id under which the changeset that `repositoryChangeset` shows is subscribed. */
export function repositoryChangesetSubscriberId(repositoryChangeset: ProtocolURI): string {
	return `repositoryChangeset:${repositoryChangeset}`;
}

/**
 * The changeset that a repository changeset (`<owner>/changeset/{branch|uncommitted}/<repositoryId>`) shows: the same
 * one that a client without the `repositoryChangesets` capability shows for the repository. In a session of several
 * folders or repositories that is the scope of the repository's folder, or of a repository nested in a folder, on its
 * own, as `ahp-folder-changeset://` owners have it. In a session of one folder and one repository it is the owner's own
 * Branch or Uncommitted changeset. `undefined` when the owner lists no repository with the id.
 */
export function resolveRepositoryChangesetTarget(stateManager: AgentHostStateManager, repositories: IAgentHostRepositoriesService, uri: ProtocolURI): ProtocolURI | undefined {
	const parsed = parseRepositoryChangesetUri(uri);
	const repository = parsed && repositories.getRepository(parsed.ownerUri, parsed.repositoryId);
	if (!parsed || !repository) {
		return undefined;
	}
	const session = isAhpChatChannel(parsed.ownerUri) ? stateManager.getChatOwner(parsed.ownerUri) : parsed.ownerUri;
	if (session === undefined) {
		return undefined;
	}
	const folders = (stateManager.getSessionSummary(session)?.workingDirectories ?? []).filter(folder => !stateManager.isScratchFolder(folder));
	const isSeveral = folders.length > 1 || (stateManager.getSessionState(session)?.repositories?.length ?? 0) > 1;
	if (!isSeveral) {
		const owned = (isAhpChatChannel(parsed.ownerUri) ? stateManager.getChatState(parsed.ownerUri) : stateManager.getSessionState(parsed.ownerUri))?.changesets
			?.find(changeset => changeset.changeKind === parsed.kind)?.uriTemplate;
		if (owned !== undefined) {
			return owned;
		}
	}
	const scopeRoot = repository.kind === 'nested' ? repository.root : repository.folders[0];
	const owner = buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([scopeRoot]));
	return parsed.kind === ChangesetKind.Branch ? buildBranchChangesetUri(owner) : buildUncommittedChangesetUri(owner);
}

interface IRepositoryChangeset {
	/** The changeset shown, while the repository is one of its owner's and that changeset is subscribed. */
	target: ProtocolURI | undefined;
	/** Whether the changeset to show was resolved once: until then, not showing one is no error yet. */
	resolved: boolean;
}

/**
 * Serves the Branch and Uncommitted changesets of one repository (see {@link resolveRepositoryChangesetTarget}): while
 * one is subscribed, its state follows that of the changeset it shows, which is subscribed meanwhile, and follows
 * another one when the repository moves, as into a worktree. A repository its owner does not list has an error state,
 * with `RepositoryNotFound`, and keeps its subscription.
 */
export class AgentHostRepositoryChangesets extends Disposable {

	private readonly _changesets = new Map<ProtocolURI, IRepositoryChangeset>();
	private readonly _retargets = new SequencerByKey<ProtocolURI>();

	constructor(
		private readonly _stateManager: AgentHostStateManager,
		private readonly _repositories: IAgentHostRepositoriesService,
		private readonly _logService: ILogService,
		private readonly _targets: IRepositoryChangesetTargets,
	) {
		super();
		this._register(this._stateManager.onDidEmitEnvelope(envelope => this._onDidEmitEnvelope(envelope)));
	}

	/** The changeset that the subscribed `repositoryChangeset` shows; `undefined` when it shows none. */
	getTarget(repositoryChangeset: ProtocolURI): ProtocolURI | undefined {
		return this._changesets.get(repositoryChangeset)?.target;
	}

	/** Starts serving `repositoryChangeset` once it is subscribed; resolves when its state has that of the changeset it shows. */
	async attach(repositoryChangeset: ProtocolURI): Promise<void> {
		if (this._changesets.has(repositoryChangeset)) {
			await this._retargets.queue(repositoryChangeset, async () => { });
			return;
		}
		const changeset: IRepositoryChangeset = { target: undefined, resolved: false };
		this._changesets.set(repositoryChangeset, changeset);
		this._stateManager.registerChangeset(repositoryChangeset);
		await this._retarget(repositoryChangeset, changeset);
	}

	/** Stops serving `repositoryChangeset` once its last subscriber left. */
	detach(repositoryChangeset: ProtocolURI): void {
		const changeset = this._changesets.get(repositoryChangeset);
		if (!changeset) {
			return;
		}
		this._changesets.delete(repositoryChangeset);
		const target = changeset.target;
		changeset.target = undefined;
		if (target !== undefined) {
			this._targets.unsubscribe(target, repositoryChangesetSubscriberId(repositoryChangeset));
		}
		this._stateManager.disposeChangeset(repositoryChangeset);
	}

	private _retarget(repositoryChangeset: ProtocolURI, changeset: IRepositoryChangeset): Promise<void> {
		return this._retargets.queue(repositoryChangeset, async () => {
			if (this._changesets.get(repositoryChangeset) !== changeset) {
				return;
			}
			const target = resolveRepositoryChangesetTarget(this._stateManager, this._repositories, repositoryChangeset);
			if (changeset.resolved && target === changeset.target) {
				return;
			}
			changeset.resolved = true;
			const subscriberId = repositoryChangesetSubscriberId(repositoryChangeset);
			if (changeset.target !== undefined) {
				this._targets.unsubscribe(changeset.target, subscriberId);
			}
			changeset.target = undefined;
			if (target === undefined) {
				const parsed = parseRepositoryChangesetUri(repositoryChangeset);
				this._setError(repositoryChangeset, {
					errorType: 'repositoryNotFound',
					errorCode: AhpErrorCodes.RepositoryNotFound,
					message: `Repository ${parsed?.repositoryId} is not one of the repositories of ${parsed?.ownerUri}`,
				});
				return;
			}
			try {
				await this._targets.subscribe(target, subscriberId);
			} catch (error) {
				this._logService.warn(`[AgentHostRepositoryChangesets] Failed to subscribe ${target} for ${repositoryChangeset}`, error);
				if (this._changesets.get(repositoryChangeset) === changeset) {
					this._setError(repositoryChangeset, { errorType: 'unavailable', message: toErrorMessage(error) });
				}
				return;
			}
			if (this._changesets.get(repositoryChangeset) !== changeset) {
				this._targets.unsubscribe(target, subscriberId);
				return;
			}
			changeset.target = target;
			const state = this._stateManager.getChangesetState(target);
			if (state) {
				this._stateManager.dispatchServerAction(repositoryChangeset, { type: ActionType.ChangesetContentChanged, files: state.files, operations: state.operations ?? [] });
				this._stateManager.dispatchServerAction(repositoryChangeset, { type: ActionType.ChangesetStatusChanged, status: state.status, ...(state.error ? { error: state.error } : {}) });
			}
		});
	}

	private _setError(repositoryChangeset: ProtocolURI, error: ErrorInfo): void {
		this._stateManager.dispatchServerAction(repositoryChangeset, { type: ActionType.ChangesetContentChanged, files: [], operations: [] });
		this._stateManager.dispatchServerAction(repositoryChangeset, { type: ActionType.ChangesetStatusChanged, status: ChangesetStatus.Error, error });
	}

	private _onDidEmitEnvelope({ channel, action }: ActionEnvelope): void {
		if (this._changesets.size === 0) {
			return;
		}
		if (isChangesetAction(action)) {
			for (const [repositoryChangeset, changeset] of this._changesets) {
				if (changeset.target === channel) {
					this._stateManager.dispatchServerAction(repositoryChangeset, action);
				}
			}
			return;
		}
		switch (action.type) {
			case ActionType.SessionRepositoriesChanged:
			case ActionType.ChatRepositoriesChanged:
			case ActionType.ChatChangesetsChanged:
			case ActionType.SessionChangesetsChanged: {
				// The repository, or the changeset that shows it, can have changed
				const session = isAhpChatChannel(channel) ? this._stateManager.getChatOwner(channel) : channel;
				for (const [repositoryChangeset, changeset] of this._changesets) {
					const owner = parseRepositoryChangesetUri(repositoryChangeset)?.ownerUri;
					if (owner !== undefined && (owner === channel || owner === session || (isAhpChatChannel(owner) && this._stateManager.getChatOwner(owner) === session))) {
						void this._retarget(repositoryChangeset, changeset);
					}
				}
				break;
			}
		}
	}
}
