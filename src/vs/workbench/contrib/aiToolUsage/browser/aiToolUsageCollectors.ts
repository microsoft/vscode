/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { joinPath } from '../../../../base/common/resources.js';
import { isDefined } from '../../../../base/common/types.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { ISCMService } from '../../scm/common/scm.js';
import { ISCMHistoryProvider } from '../../scm/common/history.js';
import { aiToolExtensions, aiToolWorkspaceFiles, getBranchTool, getCommitAttributionTools, getWorktreeTool } from '../common/aiToolFingerprints.js';
import { AiTool, AiToolSignal, IAiToolEvidence, IAiToolSnapshot, IAiToolSnapshotCollector, IAiToolSnapshotOptions } from '../common/aiToolUsage.js';

const MAX_WORKSPACE_FOLDERS = 10;
const MAX_REPOSITORIES = 10;
const MAX_COMMITS = 50;
const COMMIT_WINDOW = 7 * 24 * 60 * 60 * 1000;

/**
 * Tool configuration files in the workspace folders.
 */
export class WorkspaceConfigCollector implements IAiToolSnapshotCollector {

	constructor(
		@IWorkspaceContextService private readonly _contextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
	) { }

	async collect(): Promise<IAiToolSnapshot> {
		const folders = this._contextService.getWorkspace().folders.slice(0, MAX_WORKSPACE_FOLDERS);
		const found = await Promise.all(folders.flatMap(folder => aiToolWorkspaceFiles.map(async file => {
			return await this._fileService.exists(joinPath(folder.uri, file.path)) ? file : undefined;
		})));
		return { evidence: found.filter(isDefined).map(({ tool, signal }) => ({ tool, signal, strength: 1 })) };
	}
}

/**
 * Worktree folders, branch names and commit attribution of the open git repositories.
 */
export class ScmCollector implements IAiToolSnapshotCollector {

	constructor(
		@ISCMService private readonly _scmService: ISCMService,
	) { }

	async collect({ since }: IAiToolSnapshotOptions, token: CancellationToken): Promise<IAiToolSnapshot> {
		const evidence: IAiToolEvidence[] = [];
		const attributedCommits = new Map<AiTool, number>();
		const cutoff = Math.max(Date.now() - COMMIT_WINDOW, since ?? 0);
		const repositories = [...this._scmService.repositories].filter(r => r.provider.providerId === 'git').slice(0, MAX_REPOSITORIES);

		await Promise.all(repositories.map(async ({ provider }) => {
			const worktreeTool = provider.rootUri && getWorktreeTool(provider.rootUri.path);
			if (worktreeTool) {
				evidence.push({ tool: worktreeTool, signal: AiToolSignal.Worktree, strength: 1 });
			}

			const historyProvider = provider.historyProvider.get();
			const ref = historyProvider?.historyItemRef.get();
			if (!historyProvider || !ref) {
				return;
			}
			const branchTool = getBranchTool(ref.name);
			if (branchTool) {
				evidence.push({ tool: branchTool, signal: AiToolSignal.Branch, strength: 1 });
			}

			for (const tool of await this._getOwnCommitAttributions(historyProvider, ref.id, cutoff, token)) {
				attributedCommits.set(tool, (attributedCommits.get(tool) ?? 0) + 1);
			}
		}));

		for (const [tool, count] of attributedCommits) {
			evidence.push({ tool, signal: AiToolSignal.CommitAttribution, strength: count });
		}
		return { evidence };
	}

	/**
	 * Attributions of recent commits that exist only on the checked out branch,
	 * not on its base or upstream branch. Those are the user's own (or their
	 * agent's) work; commits that teammates merged into a shared branch are not.
	 * Without a base or upstream branch, the user's own commits cannot be told
	 * apart, so none are counted.
	 */
	private async _getOwnCommitAttributions(historyProvider: ISCMHistoryProvider, refId: string, cutoff: number, token: CancellationToken): Promise<AiTool[]> {
		const baseRef = historyProvider.historyItemBaseRef.get() ?? historyProvider.historyItemRemoteRef.get();
		if (!baseRef || baseRef.id === refId) {
			return [];
		}
		const commonAncestor = await historyProvider.resolveHistoryItemRefsCommonAncestor([refId, baseRef.id], token);
		if (!commonAncestor) {
			return [];
		}
		const commits = await historyProvider.provideHistoryItems({ historyItemRefs: [refId], limit: MAX_COMMITS }, token) ?? [];
		// History lists every commit before its parents, so one pass finds the
		// listed commits that the base branch shares, even when merges interleave
		// them with the branch's own commits.
		const shared = new Set([commonAncestor]);
		const tools: AiTool[] = [];
		for (const commit of commits) {
			if (shared.has(commit.id)) {
				for (const parentId of commit.parentIds) {
					shared.add(parentId);
				}
			} else if (commit.timestamp !== undefined && commit.timestamp >= cutoff) {
				tools.push(...getCommitAttributionTools(commit));
			}
		}
		return tools;
	}
}

/**
 * Companion VS Code extensions of AI coding tools that are installed and enabled.
 */
export class ExtensionCollector implements IAiToolSnapshotCollector {

	constructor(
		@IExtensionService private readonly _extensionService: IExtensionService,
	) { }

	async collect(): Promise<IAiToolSnapshot> {
		await this._extensionService.whenInstalledExtensionsRegistered();
		const installed = new Set(this._extensionService.extensions.map(e => e.identifier.value.toLowerCase()));
		const evidence = aiToolExtensions
			.filter(({ id }) => installed.has(id))
			.map(({ tool }) => ({ tool, signal: AiToolSignal.Extension, strength: 1 }));
		return { evidence };
	}
}
