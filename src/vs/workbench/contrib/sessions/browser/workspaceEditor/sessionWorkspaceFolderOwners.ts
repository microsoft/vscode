/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionWorkspaceFolderIcon.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { DisposableStore, IDisposable } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IResolvedGitRepository, resolveGitRepositoryFromGitConfig } from '../gitHubRepositoryResolver.js';

/** The GitHub owner of a folder's repository. */
export interface ISessionWorkspaceFolderOwner {
	readonly owner: string;
	readonly repository: string;
	/** The owner's avatar on GitHub: an organization's logo, or a user's picture. */
	readonly avatar: string;
}

/** The avatar of the GitHub user or organization `owner`, as GitHub serves it by name. */
export function getGitHubOwnerAvatarUrl(owner: string): string {
	return `https://github.com/${encodeURIComponent(owner)}.png?size=64`;
}

/**
 * Tells what folders are checkouts of, from their git configuration: the GitHub owner of their repository, and which
 * repository it is. Each folder is read once.
 */
export class SessionWorkspaceFolderOwners {

	private readonly repositories = new ResourceMap<Promise<IResolvedGitRepository | undefined>>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) { }

	/** The GitHub owner of `folder`'s repository; `undefined` for a folder that is no repository of GitHub's, or that can't be read. */
	get(folder: URI): Promise<ISessionWorkspaceFolderOwner | undefined> {
		return this.resolve(folder).then(
			repository => repository?.gitHub && { owner: repository.gitHub.owner, repository: repository.gitHub.repo, avatar: getGitHubOwnerAvatarUrl(repository.gitHub.owner) },
			() => undefined);
	}

	/**
	 * What identifies the Git repository `folder` is in, the same for every folder and worktree of one repository;
	 * `undefined` for a folder that is in none, and `null` where that is not known: a folder that is not on this computer,
	 * or that can't be read.
	 */
	getRepositoryKey(folder: URI): Promise<string | undefined | null> {
		if (folder.scheme !== Schemas.file) {
			return Promise.resolve(null);
		}
		return this.resolve(folder).then(repository => repository && this.uriIdentityService.extUri.getComparisonKey(repository.configUri), () => null);
	}

	private resolve(folder: URI): Promise<IResolvedGitRepository | undefined> {
		let repository = this.repositories.get(folder);
		if (!repository) {
			repository = resolveGitRepositoryFromGitConfig(this.fileService, folder);
			this.repositories.set(folder, repository);
		}
		return repository;
	}
}

/**
 * Shows what `folder` is in `icon`: a folder, and once its repository's GitHub owner is known and the avatar has loaded,
 * that avatar, such as an organization's logo. The icon is decorative: `onOwner` tells the owner for a label or hover.
 * Disposing leaves the icon as it is.
 */
export function renderSessionWorkspaceFolderIcon(icon: HTMLElement, folder: URI, owners: SessionWorkspaceFolderOwners, onOwner?: (owner: ISessionWorkspaceFolderOwner) => void): IDisposable {
	const store = new DisposableStore();
	DOM.clearNode(icon);
	icon.className = `session-workspace-editor-folder-icon ${ThemeIcon.asClassName(Codicon.folder)}`;
	owners.get(folder).then(owner => {
		if (!owner || store.isDisposed) {
			return;
		}
		onOwner?.(owner);
		const avatar = DOM.$<HTMLImageElement>('img.session-workspace-editor-folder-avatar', { alt: '' });
		// An avatar that does not load, such as offline, leaves the folder icon
		store.add(DOM.addDisposableListener(avatar, 'load', () => {
			DOM.clearNode(icon);
			icon.className = 'session-workspace-editor-folder-icon';
			icon.appendChild(avatar);
		}));
		avatar.src = owner.avatar;
	});
	return store;
}
