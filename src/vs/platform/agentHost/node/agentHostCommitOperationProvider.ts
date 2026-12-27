/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import type { IChangesetOperationContribution, IChangesetOperationContext, IChangesetOperationRegistry } from '../common/agentHostChangesetOperationService.js';
import { ChangesetKind, parseChangesetUri } from '../common/changesetUri.js';
import { ChangesetOperationScope, ChangesetOperationStatus, type ChangesetOperation } from '../common/state/sessionState.js';
import { getWorkingDirectoryKey } from '../common/agentHostWorkingDirectories.js';
import { readSessionRepositories } from '../common/meta/agentSessionRepositoriesMeta.js';
import { resolveChangesetOwnerScope } from './agentHostBranchChangesetScope.js';
import { AgentHostCommitOperationHandler } from './agentHostCommitOperationHandler.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';

export class AgentHostCommitOperationContribution extends Disposable implements IChangesetOperationContribution {

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super();
	}

	registerHandlers(registry: IChangesetOperationRegistry): IDisposable {
		const store = new DisposableStore();
		const getSessionState = (sessionKey: string) => this._stateManager.getSessionState(sessionKey);
		const handler = this._instantiationService.createInstance(AgentHostCommitOperationHandler, getSessionState);
		store.add(registry.registerChangesetOperationHandler(AgentHostCommitOperationHandler.OPERATION_COMMIT, handler));
		return store;
	}

	getOperations({ sessionKey, ownerKey, changesetUri, changesetKind, gitState }: IChangesetOperationContext): ChangesetOperation[] {
		// Commit always commits every uncommitted change in the working directory,
		// so it is only advertised on the uncommitted changeset of an owner of one
		// repository. The changesets of several repositories show the changes of
		// every repository, while Commit, like the git state, covers only the first.
		if (changesetKind !== ChangesetKind.Uncommitted
			|| !this._hasSingleRepository(ownerKey ?? parseChangesetUri(changesetUri)?.ownerUri ?? sessionKey)) {
			return [];
		}

		const isNewSession = this._stateManager.isUnusedDraft(sessionKey) === true;
		if (!isNewSession && (gitState?.uncommittedChanges ?? 0) <= 0) {
			return [];
		}

		return [{
			id: AgentHostCommitOperationHandler.OPERATION_COMMIT,
			label: localize('agentHost.changeset.commit', "Commit"),
			icon: 'git-commit',
			group: 'commit',
			scopes: [ChangesetOperationScope.Changeset],
			status: ChangesetOperationStatus.Idle,
		} satisfies ChangesetOperation];
	}

	/** Whether the changesets of `owner` show one repository: one folder, with no repositories found inside it. */
	private _hasSingleRepository(owner: string): boolean {
		const { sessionUri, workingDirectories } = resolveChangesetOwnerScope(this._stateManager, owner);
		if (workingDirectories.length > 1) {
			return false;
		}
		const folder = workingDirectories[0];
		const repositories = folder === undefined ? undefined : readSessionRepositories(this._stateManager.getSessionState(sessionUri)?._meta)?.[getWorkingDirectoryKey(folder)];
		return !repositories?.some(repository => repository.kind !== 'folder');
	}
}
