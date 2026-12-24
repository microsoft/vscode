/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IAgentHostGitService } from '../../common/agentHostGitService.js';

const defaultGitService = createNoopGitService();

/** The test double of {@link IAgentHostGitService}: an empty repository. Subclass it to override what a test needs. */
export class TestAgentHostGitService implements IAgentHostGitService {
	declare readonly _serviceBrand: undefined;

	getCurrentBranch(...args: Parameters<IAgentHostGitService['getCurrentBranch']>) { return defaultGitService.getCurrentBranch(...args); }
	getHEAD(...args: Parameters<IAgentHostGitService['getHEAD']>) { return defaultGitService.getHEAD(...args); }
	/** The checkout is on the branch {@link getCurrentBranch} reports, so tests set the branch once. */
	getCurrentBranchName(workingDirectory: URI): Promise<string | undefined> { return this.getCurrentBranch(workingDirectory); }
	getDefaultBranch(...args: Parameters<IAgentHostGitService['getDefaultBranch']>) { return defaultGitService.getDefaultBranch(...args); }
	getDefaultBranch2(...args: Parameters<IAgentHostGitService['getDefaultBranch2']>) { return defaultGitService.getDefaultBranch2(...args); }
	getBranch(...args: Parameters<IAgentHostGitService['getBranch']>) { return defaultGitService.getBranch(...args); }
	getRefs(...args: Parameters<IAgentHostGitService['getRefs']>) { return defaultGitService.getRefs(...args); }
	getBranches(...args: Parameters<IAgentHostGitService['getBranches']>) { return defaultGitService.getBranches(...args); }
	getBranchCreationSources(...args: Parameters<IAgentHostGitService['getBranchCreationSources']>) { return defaultGitService.getBranchCreationSources(...args); }
	hasGitRoot(...args: Parameters<IAgentHostGitService['hasGitRoot']>) { return defaultGitService.hasGitRoot(...args); }
	getRepositoryRoot(...args: Parameters<IAgentHostGitService['getRepositoryRoot']>) { return defaultGitService.getRepositoryRoot(...args); }
	getWorktreeRoots(...args: Parameters<IAgentHostGitService['getWorktreeRoots']>) { return defaultGitService.getWorktreeRoots(...args); }
	findRepositories(...args: Parameters<IAgentHostGitService['findRepositories']>) { return defaultGitService.findRepositories(...args); }
	getWorktrees(...args: Parameters<IAgentHostGitService['getWorktrees']>) { return defaultGitService.getWorktrees(...args); }
	addWorktree(...args: Parameters<IAgentHostGitService['addWorktree']>) { return defaultGitService.addWorktree(...args); }
	copyWorktreeIncludeFiles(...args: Parameters<IAgentHostGitService['copyWorktreeIncludeFiles']>) { return defaultGitService.copyWorktreeIncludeFiles(...args); }
	symlinkWorktreeFolders(...args: Parameters<IAgentHostGitService['symlinkWorktreeFolders']>) { return defaultGitService.symlinkWorktreeFolders(...args); }
	addExistingWorktree(...args: Parameters<IAgentHostGitService['addExistingWorktree']>) { return defaultGitService.addExistingWorktree(...args); }
	isWorktreeRegistered(...args: Parameters<IAgentHostGitService['isWorktreeRegistered']>) { return defaultGitService.isWorktreeRegistered(...args); }
	removeWorktree(...args: Parameters<IAgentHostGitService['removeWorktree']>) { return defaultGitService.removeWorktree(...args); }
	branchExists(...args: Parameters<IAgentHostGitService['branchExists']>) { return defaultGitService.branchExists(...args); }
	createBranch(...args: Parameters<IAgentHostGitService['createBranch']>) { return defaultGitService.createBranch(...args); }
	checkout(...args: Parameters<IAgentHostGitService['checkout']>) { return defaultGitService.checkout(...args); }
	hasUncommittedChanges(...args: Parameters<IAgentHostGitService['hasUncommittedChanges']>) { return defaultGitService.hasUncommittedChanges(...args); }
	createStash(...args: Parameters<IAgentHostGitService['createStash']>) { return defaultGitService.createStash(...args); }
	commitAll(...args: Parameters<IAgentHostGitService['commitAll']>) { return defaultGitService.commitAll(...args); }
	commit(...args: Parameters<IAgentHostGitService['commit']>) { return defaultGitService.commit(...args); }
	mergeBranch(...args: Parameters<IAgentHostGitService['mergeBranch']>) { return defaultGitService.mergeBranch(...args); }
	restore(...args: Parameters<IAgentHostGitService['restore']>) { return defaultGitService.restore(...args); }
	hasUpstream(...args: Parameters<IAgentHostGitService['hasUpstream']>) { return defaultGitService.hasUpstream(...args); }
	fetch(...args: Parameters<IAgentHostGitService['fetch']>) { return defaultGitService.fetch(...args); }
	fastForwardBranch(...args: Parameters<IAgentHostGitService['fastForwardBranch']>) { return defaultGitService.fastForwardBranch(...args); }
	pull(...args: Parameters<IAgentHostGitService['pull']>) { return defaultGitService.pull(...args); }
	push(...args: Parameters<IAgentHostGitService['push']>) { return defaultGitService.push(...args); }
	getSessionGitState(...args: Parameters<IAgentHostGitService['getSessionGitState']>) { return defaultGitService.getSessionGitState(...args); }
	resolveBaseBranch(...args: Parameters<IAgentHostGitService['resolveBaseBranch']>) { return defaultGitService.resolveBaseBranch(...args); }
	resolveMergeTargetBranch(...args: Parameters<IAgentHostGitService['resolveMergeTargetBranch']>) { return defaultGitService.resolveMergeTargetBranch(...args); }
	computeSessionFileDiffs(...args: Parameters<IAgentHostGitService['computeSessionFileDiffs']>) { return defaultGitService.computeSessionFileDiffs(...args); }
	getSubmoduleRoot(...args: Parameters<IAgentHostGitService['getSubmoduleRoot']>) { return defaultGitService.getSubmoduleRoot(...args); }
	resolveBranchBaselineCommit(...args: Parameters<IAgentHostGitService['resolveBranchBaselineCommit']>) { return defaultGitService.resolveBranchBaselineCommit(...args); }
	getBranchDiffFingerprint(...args: Parameters<IAgentHostGitService['getBranchDiffFingerprint']>) { return defaultGitService.getBranchDiffFingerprint(...args); }
	hasUnignoredPaths(...args: Parameters<IAgentHostGitService['hasUnignoredPaths']>) { return defaultGitService.hasUnignoredPaths(...args); }
	showBlob(...args: Parameters<IAgentHostGitService['showBlob']>) { return defaultGitService.showBlob(...args); }
	getBlobSize(...args: Parameters<IAgentHostGitService['getBlobSize']>) { return defaultGitService.getBlobSize(...args); }
	captureWorkingTreeAsTree(...args: Parameters<IAgentHostGitService['captureWorkingTreeAsTree']>) { return defaultGitService.captureWorkingTreeAsTree(...args); }
	commitTree(...args: Parameters<IAgentHostGitService['commitTree']>) { return defaultGitService.commitTree(...args); }
	updateRef(...args: Parameters<IAgentHostGitService['updateRef']>) { return defaultGitService.updateRef(...args); }
	deleteRefs(...args: Parameters<IAgentHostGitService['deleteRefs']>) { return defaultGitService.deleteRefs(...args); }
	listRefNamesWithOids(...args: Parameters<IAgentHostGitService['listRefNamesWithOids']>) { return defaultGitService.listRefNamesWithOids(...args); }
	revParse(...args: Parameters<IAgentHostGitService['revParse']>) { return defaultGitService.revParse(...args); }
	getEmptyTree(...args: Parameters<IAgentHostGitService['getEmptyTree']>) { return defaultGitService.getEmptyTree(...args); }
	overlayPathIntoTree(...args: Parameters<IAgentHostGitService['overlayPathIntoTree']>) { return defaultGitService.overlayPathIntoTree(...args); }
	diffTreePaths(...args: Parameters<IAgentHostGitService['diffTreePaths']>) { return defaultGitService.diffTreePaths(...args); }
	computeFileDiffsBetweenRefs(...args: Parameters<IAgentHostGitService['computeFileDiffsBetweenRefs']>) { return defaultGitService.computeFileDiffsBetweenRefs(...args); }
	getFetchRemoteUrls(...args: Parameters<IAgentHostGitService['getFetchRemoteUrls']>) { return defaultGitService.getFetchRemoteUrls(...args); }
	getFetchRemotes(...args: Parameters<IAgentHostGitService['getFetchRemotes']>) { return defaultGitService.getFetchRemotes(...args); }
	getUntrackedPaths(...args: Parameters<IAgentHostGitService['getUntrackedPaths']>) { return defaultGitService.getUntrackedPaths(...args); }
	getBranchDiffSafetyInfo(...args: Parameters<IAgentHostGitService['getBranchDiffSafetyInfo']>) { return defaultGitService.getBranchDiffSafetyInfo(...args); }
	getDiffPatchBetweenRefs(...args: Parameters<IAgentHostGitService['getDiffPatchBetweenRefs']>) { return defaultGitService.getDiffPatchBetweenRefs(...args); }
}

/** The same empty repository as {@link TestAgentHostGitService}, as a plain object to spread and override. */
export function createNoopGitService(): IAgentHostGitService {
	return {
		_serviceBrand: undefined,
		getCurrentBranch: async () => undefined,
		getHEAD: async () => undefined,
		getCurrentBranchName(workingDirectory) { return this.getCurrentBranch(workingDirectory); },
		getDefaultBranch: async () => undefined,
		getDefaultBranch2: async () => undefined,
		getBranch: async () => undefined,
		getRefs: async () => [],
		getBranches: async () => [],
		getBranchCreationSources: async () => [],
		hasGitRoot: () => constObservable(undefined),
		getRepositoryRoot: async () => undefined,
		getWorktreeRoots: async () => [],
		findRepositories: async () => [],
		getWorktrees: async () => [],
		addWorktree: async () => ({ gitLfsPointerFiles: false }),
		copyWorktreeIncludeFiles: async () => { },
		symlinkWorktreeFolders: async () => [],
		addExistingWorktree: async () => ({ gitLfsPointerFiles: false }),
		isWorktreeRegistered: async () => true,
		removeWorktree: async () => { },
		branchExists: async () => false,
		createBranch: async () => { },
		checkout: async () => { },
		hasUncommittedChanges: async () => false,
		createStash: async () => { },
		commitAll: async () => { },
		commit: async () => { },
		mergeBranch: async () => '',
		restore: async () => { },
		hasUpstream: async () => false,
		fetch: async () => { },
		fastForwardBranch: async () => false,
		pull: async () => { },
		push: async () => { },
		getSessionGitState: async () => undefined,
		resolveBaseBranch: async () => undefined,
		resolveMergeTargetBranch: async () => undefined,
		computeSessionFileDiffs: async () => undefined,
		getSubmoduleRoot: async () => undefined,
		resolveBranchBaselineCommit: async () => undefined,
		getBranchDiffFingerprint: async () => undefined,
		hasUnignoredPaths: async () => undefined,
		showBlob: async () => undefined,
		getBlobSize: async () => undefined,
		captureWorkingTreeAsTree: async () => undefined,
		commitTree: async () => undefined,
		updateRef: async () => { },
		deleteRefs: async () => { },
		listRefNamesWithOids: async () => [],
		revParse: async () => undefined,
		getEmptyTree: async () => undefined,
		overlayPathIntoTree: async () => undefined,
		diffTreePaths: async () => undefined,
		computeFileDiffsBetweenRefs: async () => undefined,
		getFetchRemoteUrls: async () => undefined,
		getFetchRemotes: async () => undefined,
		getUntrackedPaths: async () => [],
		getBranchDiffSafetyInfo: async () => undefined,
		getDiffPatchBetweenRefs: async () => undefined,
	};
}
