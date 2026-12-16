/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type picomatch from 'picomatch';
import { Disposable, Event, EventEmitter, LogOutputChannel, Uri, workspace } from 'vscode';
import type { Branch, BranchProtection, BranchProtectionProvider } from './api/git';
import { dispose, filterEvent } from './util';

export interface BranchProtectionMatcher {
	include?: picomatch.Matcher;
	exclude?: picomatch.Matcher;
}

/**
 * Checks whether a branch is protected by the given matchers, which are keyed by
 * remote name (the empty string holds the matchers from the `git.branchProtection`
 * setting). A branch is protected when its name or, if it has one, the name of its
 * upstream branch matches.
 */
export function isBranchProtectedByMatchers(branch: Branch | undefined, matchers: ReadonlyMap<string, BranchProtectionMatcher[]>): boolean {
	if (!branch?.name) {
		return false;
	}

	const branchNames = branch.upstream?.name && branch.upstream.name !== branch.name
		? [branch.name, branch.upstream.name]
		: [branch.name];

	// Default branch protection (settings)
	const defaultBranchProtectionMatcher = matchers.get('');
	if (defaultBranchProtectionMatcher?.length === 1 &&
		defaultBranchProtectionMatcher[0].include &&
		branchNames.some(name => defaultBranchProtectionMatcher[0].include!(name))) {
		return true;
	}

	if (branch.upstream?.remote) {
		// Branch protection (contributed)
		const remoteBranchProtectionMatcher = matchers.get(branch.upstream.remote);
		if (remoteBranchProtectionMatcher && remoteBranchProtectionMatcher.length !== 0) {
			return branchNames.some(name => remoteBranchProtectionMatcher.some(matcher => {
				const include = matcher.include ? matcher.include(name) : true;
				const exclude = matcher.exclude ? matcher.exclude(name) : false;

				return include && !exclude;
			}));
		}
	}

	return false;
}

export interface IBranchProtectionProviderRegistry {
	readonly onDidChangeBranchProtectionProviders: Event<Uri>;

	getBranchProtectionProviders(root: Uri): BranchProtectionProvider[];
	registerBranchProtectionProvider(root: Uri, provider: BranchProtectionProvider): Disposable;
}

export class GitBranchProtectionProvider implements BranchProtectionProvider {

	private readonly _onDidChangeBranchProtection = new EventEmitter<Uri>();
	onDidChangeBranchProtection = this._onDidChangeBranchProtection.event;

	private branchProtection!: BranchProtection;

	private disposables: Disposable[] = [];

	constructor(
		private readonly repositoryRoot: Uri,
		private readonly logger: LogOutputChannel
	) {
		const onDidChangeBranchProtectionEvent = filterEvent(workspace.onDidChangeConfiguration, e => e.affectsConfiguration('git.branchProtection', repositoryRoot));
		onDidChangeBranchProtectionEvent(this.updateBranchProtection, this, this.disposables);

		// Update default branch protection when the workspace folders change
		workspace.onDidChangeWorkspaceFolders(this.updateBranchProtection, this, this.disposables);

		this.updateBranchProtection();
	}

	provideBranchProtection(): BranchProtection[] {
		return [this.branchProtection];
	}

	private updateBranchProtection(): void {
		const scopedConfig = workspace.getConfiguration('git', this.repositoryRoot);
		const branchProtectionConfig = scopedConfig.get<unknown>('branchProtection') ?? [];
		const branchProtectionValues = Array.isArray(branchProtectionConfig) ? branchProtectionConfig : [branchProtectionConfig];

		this.logger.trace('[GitBranchProtectionProvider][updateBranchProtection] Updating branch protection for repository:', this.repositoryRoot.fsPath);
		this.logger.trace('[GitBranchProtectionProvider][updateBranchProtection] Workspace folders:', workspace.workspaceFolders?.map(folder => folder.uri.fsPath));
		this.logger.trace('[GitBranchProtectionProvider][updateBranchProtection] BranchProtection configuration values:', branchProtectionValues);

		const branches = branchProtectionValues
			.map(bp => typeof bp === 'string' ? bp.trim() : '')
			.filter(bp => bp !== '');

		this.branchProtection = { remote: '', rules: [{ include: branches }] };
		this._onDidChangeBranchProtection.fire(this.repositoryRoot);
	}

	dispose(): void {
		this.disposables = dispose(this.disposables);
	}
}
