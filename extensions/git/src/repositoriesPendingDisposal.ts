/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IPendingDisposalContext<T> {
	/** Whether the repository is still open. */
	isOpen(repository: T): boolean;
	/** Whether the repository is inside one of the workspace folders. */
	isInWorkspaceFolder(repository: T): boolean;
	/** Whether one of the visible editors shows a file of the repository. */
	hasVisibleEditor(repository: T): boolean;
}

/**
 * Repositories whose workspace folder was removed while one of their files was open in an editor.
 * Such a repository stays open at first, and is closed as soon as no editor shows one of its files anymore,
 * unless its folder is added back to the workspace in the meantime.
 */
export class RepositoriesPendingDisposal<T> {

	private readonly repositories = new Set<T>();

	get size(): number {
		return this.repositories.size;
	}

	add(repository: T): void {
		this.repositories.add(repository);
	}

	has(repository: T): boolean {
		return this.repositories.has(repository);
	}

	/**
	 * Stops waiting for the repositories that `isRestored` accepts, for example because their folder was added back.
	 */
	cancel(isRestored: (repository: T) => boolean): void {
		for (const repository of this.repositories) {
			if (isRestored(repository)) {
				this.repositories.delete(repository);
			}
		}
	}

	/**
	 * Takes the repositories that are ready to be closed out of the pending ones. Repositories that are gone or back
	 * in the workspace are dropped without being returned.
	 */
	takeReady(context: IPendingDisposalContext<T>): T[] {
		const ready: T[] = [];

		for (const repository of [...this.repositories]) {
			if (!context.isOpen(repository) || context.isInWorkspaceFolder(repository)) {
				this.repositories.delete(repository);
			} else if (!context.hasVisibleEditor(repository)) {
				this.repositories.delete(repository);
				ready.push(repository);
			}
		}

		return ready;
	}
}
