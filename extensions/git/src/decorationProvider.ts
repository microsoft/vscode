/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { window, workspace, Uri, Disposable, Event, EventEmitter, FileDecoration, FileDecorationProvider, ThemeColor, l10n, SourceControlHistoryItemRef } from 'vscode';
import * as path from 'path';
import { isGitIgnoreFile, Repository, Resource } from './repository';
import { Model } from './model';
import { debounce } from './decorators';
import { filterEvent, dispose, anyEvent, PromiseSource, combinedDisposable, runAndSubscribeEvent } from './util';
import type { Change } from './api/git';
import { GitErrorCodes, Status } from './api/git.constants';

function equalSourceControlHistoryItemRefs(ref1?: SourceControlHistoryItemRef, ref2?: SourceControlHistoryItemRef): boolean {
	if (ref1 === ref2) {
		return true;
	}

	return ref1?.id === ref2?.id &&
		ref1?.name === ref2?.name &&
		ref1?.revision === ref2?.revision;
}

export class GitIgnoreDecorationProvider implements FileDecorationProvider {

	private static Decoration: FileDecoration = { color: new ThemeColor('gitDecoration.ignoredResourceForeground') };

	private readonly _onDidChangeDecorations = new EventEmitter<undefined | Uri | Uri[]>();
	readonly onDidChangeFileDecorations: Event<undefined | Uri | Uri[]> = this._onDidChangeDecorations.event;

	private queue = new Map<string, { repository: Repository; queue: Map<string, PromiseSource<FileDecoration | undefined>> }>();
	private disposables: Disposable[] = [];

	constructor(private model: Pick<Model, 'getRepository' | 'onDidOpenRepository' | 'onDidCloseRepository' | 'onDidChangeIgnoreRules'>) {
		const onDidChangeRepository = anyEvent<unknown>(
			filterEvent(workspace.onDidSaveTextDocument, e => isGitIgnoreFile(e.uri)),
			model.onDidChangeIgnoreRules,
			model.onDidOpenRepository,
			model.onDidCloseRepository
		);
		this.disposables.push(this._onDidChangeDecorations);
		this.disposables.push(onDidChangeRepository(() => this._onDidChangeDecorations.fire(undefined)));
		this.disposables.push(model.onDidCloseRepository(repository => this.onDidCloseRepository(repository)));
		this.disposables.push(window.registerFileDecorationProvider(this));
	}

	private onDidCloseRepository(repository: Repository): void {
		// Drop pending checks so the debounced `git check-ignore` does not run
		// for a closed repository, whose folder may already have been deleted.
		const item = this.queue.get(repository.root);

		if (item?.repository !== repository) {
			return;
		}

		this.queue.delete(repository.root);

		for (const [, promiseSource] of item.queue) {
			promiseSource.resolve(undefined);
		}
	}

	async provideFileDecoration(uri: Uri): Promise<FileDecoration | undefined> {
		if (uri.scheme !== 'file') {
			return;
		}

		const repository = this.model.getRepository(uri);

		if (!repository) {
			return;
		}

		let queueItem = this.queue.get(repository.root);

		if (!queueItem) {
			queueItem = { repository, queue: new Map<string, PromiseSource<FileDecoration | undefined>>() };
			this.queue.set(repository.root, queueItem);
		}

		let promiseSource = queueItem.queue.get(uri.fsPath);

		if (!promiseSource) {
			promiseSource = new PromiseSource();
			queueItem!.queue.set(uri.fsPath, promiseSource);
			this.checkIgnoreSoon();
		}

		return await promiseSource.promise;
	}

	@debounce(500)
	private checkIgnoreSoon(): void {
		const queue = new Map(this.queue.entries());
		this.queue.clear();

		for (const [, item] of queue) {
			const paths = [...item.queue.keys()];

			item.repository.checkIgnore(paths).then(ignoreSet => {
				for (const [path, promiseSource] of item.queue.entries()) {
					promiseSource.resolve(ignoreSet.has(path) ? GitIgnoreDecorationProvider.Decoration : undefined);
				}
			}, err => {
				if (err.gitErrorCode !== GitErrorCodes.IsInSubmodule) {
					console.error(err);
				}

				for (const [, promiseSource] of item.queue.entries()) {
					promiseSource.reject(err);
				}
			});
		}
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
		this.queue.clear();
	}
}

function equalFileDecorations(decoration1: FileDecoration | undefined, decoration2: FileDecoration | undefined): boolean {
	return decoration1?.badge === decoration2?.badge &&
		decoration1?.tooltip === decoration2?.tooltip &&
		decoration1?.color?.id === decoration2?.color?.id &&
		decoration1?.propagate === decoration2?.propagate;
}

/**
 * Provides the decorations of all repositories. The workbench asks each registered provider about each file that it
 * shows, so registering providers for each repository does not scale with the number of repositories.
 */
export class RepositoryDecorationProvider implements FileDecorationProvider {

	/** Events with more resources are capped, and the decorations of the other resources would not be updated. */
	private static readonly MaxEventSize = 250;

	private readonly _onDidChangeDecorations = new EventEmitter<Uri[]>();
	readonly onDidChangeFileDecorations: Event<Uri[]> = this._onDidChangeDecorations.event;

	private readonly decorations = new Map<Repository, Map<string, FileDecoration>>();
	private readonly disposables: Disposable[] = [];

	constructor() {
		this.disposables.push(this._onDidChangeDecorations, window.registerFileDecorationProvider(this));
	}

	set(repository: Repository, decorations: Map<string, FileDecoration>): void {
		const previous = this.decorations.get(repository) ?? new Map<string, FileDecoration>();
		this.decorations.set(repository, decorations);

		// This runs after each `git status`, so only report what changed
		const changed = [...decorations].filter(([uri, decoration]) => !equalFileDecorations(previous.get(uri), decoration)).map(([uri]) => uri);
		const removed = [...previous.keys()].filter(uri => !decorations.has(uri));
		this.fireDidChange([...changed, ...removed]);
	}

	delete(repository: Repository): void {
		const decorations = this.decorations.get(repository);
		this.decorations.delete(repository);
		this.fireDidChange([...decorations?.keys() ?? []]);
	}

	private fireDidChange(uris: string[]): void {
		// Do not fire `undefined` instead: it drops the decorations of all repositories, and the ones of files that are
		// not visible, which decorate their folders, would only come back with the next change.
		for (let i = 0; i < uris.length; i += RepositoryDecorationProvider.MaxEventSize) {
			this._onDidChangeDecorations.fire(uris.slice(i, i + RepositoryDecorationProvider.MaxEventSize).map(value => Uri.parse(value, true)));
		}
	}

	provideFileDecoration(uri: Uri): FileDecoration | undefined {
		// The decoration does not have to come from the repository that contains the resource: the
		// folder of a submodule is decorated by its parent repository.
		const key = uri.toString();
		for (const decorations of this.decorations.values()) {
			const decoration = decorations.get(key);
			if (decoration) {
				return decoration;
			}
		}

		return undefined;
	}

	dispose(): void {
		dispose(this.disposables);
		this.decorations.clear();
	}
}

class RepositoryStatusDecorations {

	private static SubmoduleDecorationData: FileDecoration = {
		tooltip: 'Submodule',
		badge: 'S',
		color: new ThemeColor('gitDecoration.submoduleResourceForeground')
	};

	private disposables: Disposable[] = [];

	constructor(private repository: Repository, private readonly provider: RepositoryDecorationProvider) {
		this.disposables.push(
			runAndSubscribeEvent(repository.onDidRunGitStatus, () => this.onDidRunGitStatus())
		);
	}

	private onDidRunGitStatus(): void {
		const newDecorations = new Map<string, FileDecoration>();

		this.collectDecorationData(this.repository.indexChanges, newDecorations);
		this.collectDecorationData(this.repository.untrackedChanges, newDecorations);
		this.collectDecorationData(this.repository.workingTreeChanges, newDecorations);
		this.collectDecorationData(this.repository.mergeChanges, newDecorations);
		this.collectSubmoduleDecorationData(newDecorations);

		this.provider.set(this.repository, newDecorations);
	}

	private collectDecorationData(resources: readonly Resource[], bucket: Map<string, FileDecoration>): void {
		for (const r of resources) {
			const decoration = r.resourceDecoration;

			if (decoration) {
				// not deleted and has a decoration
				bucket.set(r.original.toString(), decoration);

				if (r.type === Status.DELETED && r.rightUri) {
					bucket.set(r.rightUri.toString(), decoration);
				}

				if (r.type === Status.INDEX_RENAMED || r.type === Status.INTENT_TO_RENAME) {
					bucket.set(r.resourceUri.toString(), decoration);
				}
			}
		}
	}

	private collectSubmoduleDecorationData(bucket: Map<string, FileDecoration>): void {
		for (const submodule of this.repository.submodules) {
			bucket.set(Uri.file(path.join(this.repository.root, submodule.path)).toString(), RepositoryStatusDecorations.SubmoduleDecorationData);
		}
	}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
		this.provider.delete(this.repository);
	}
}

class RepositoryIncomingChangesDecorations {

	private _currentHistoryItemRef: SourceControlHistoryItemRef | undefined;
	private _currentHistoryItemRemoteRef: SourceControlHistoryItemRef | undefined;

	private isDisposed = false;
	private readonly disposables: Disposable[] = [];

	constructor(private readonly repository: Repository, private readonly provider: RepositoryDecorationProvider) {
		this.disposables.push(
			runAndSubscribeEvent(repository.historyProvider.onDidChangeCurrentHistoryItemRefs, () => this.onDidChangeCurrentHistoryItemRefs())
		);
	}

	private async onDidChangeCurrentHistoryItemRefs(): Promise<void> {
		const historyProvider = this.repository.historyProvider;
		const currentHistoryItemRef = historyProvider.currentHistoryItemRef;
		const currentHistoryItemRemoteRef = historyProvider.currentHistoryItemRemoteRef;

		if (equalSourceControlHistoryItemRefs(this._currentHistoryItemRef, currentHistoryItemRef) &&
			equalSourceControlHistoryItemRefs(this._currentHistoryItemRemoteRef, currentHistoryItemRemoteRef)) {
			return;
		}

		const decorations = new Map<string, FileDecoration>();
		await this.collectIncomingChangesFileDecorations(decorations);
		if (this.isDisposed) {
			return;
		}

		this._currentHistoryItemRef = currentHistoryItemRef;
		this._currentHistoryItemRemoteRef = currentHistoryItemRemoteRef;

		this.provider.set(this.repository, decorations);
	}

	private async collectIncomingChangesFileDecorations(bucket: Map<string, FileDecoration>): Promise<void> {
		for (const change of await this.getIncomingChanges()) {
			switch (change.status) {
				case Status.INDEX_ADDED:
					bucket.set(change.uri.toString(), {
						badge: '↓A',
						tooltip: l10n.t('Incoming Changes (added)'),
					});
					break;
				case Status.DELETED:
					bucket.set(change.uri.toString(), {
						badge: '↓D',
						tooltip: l10n.t('Incoming Changes (deleted)'),
					});
					break;
				case Status.INDEX_RENAMED:
					bucket.set(change.originalUri.toString(), {
						badge: '↓R',
						tooltip: l10n.t('Incoming Changes (renamed)'),
					});
					break;
				case Status.MODIFIED:
					bucket.set(change.uri.toString(), {
						badge: '↓M',
						tooltip: l10n.t('Incoming Changes (modified)'),
					});
					break;
				default: {
					bucket.set(change.uri.toString(), {
						badge: '↓~',
						tooltip: l10n.t('Incoming Changes'),
					});
					break;
				}
			}
		}
	}

	private async getIncomingChanges(): Promise<Change[]> {
		try {
			const historyProvider = this.repository.historyProvider;
			const currentHistoryItemRef = historyProvider.currentHistoryItemRef;
			const currentHistoryItemRemoteRef = historyProvider.currentHistoryItemRemoteRef;

			if (!currentHistoryItemRef || !currentHistoryItemRemoteRef) {
				return [];
			}

			const ancestor = await historyProvider.resolveHistoryItemRefsCommonAncestor([currentHistoryItemRef.id, currentHistoryItemRemoteRef.id]);
			if (!ancestor) {
				return [];
			}

			const changes = await this.repository.diffBetween(ancestor, currentHistoryItemRemoteRef.id);
			return changes;
		} catch (err) {
			return [];
		}
	}

	dispose(): void {
		this.isDisposed = true;
		dispose(this.disposables);
		this.provider.delete(this.repository);
	}
}

export class GitDecorations {

	private enabled = false;
	private disposables: Disposable[] = [];
	private modelDisposables: Disposable[] = [];
	private repositories = new Map<Repository, Disposable>();
	private statusProvider: RepositoryDecorationProvider | undefined;
	private incomingChangesProvider: RepositoryDecorationProvider | undefined;

	constructor(private model: Model) {
		this.disposables.push(new GitIgnoreDecorationProvider(model));

		const onEnablementChange = filterEvent(workspace.onDidChangeConfiguration, e => e.affectsConfiguration('git.decorations.enabled'));
		onEnablementChange(this.update, this, this.disposables);
		this.update();
	}

	private update(): void {
		const config = workspace.getConfiguration('git');
		const enabled = config.get<boolean>('decorations.enabled') === true;
		if (this.enabled === enabled) {
			return;
		}

		if (enabled) {
			this.enable();
		} else {
			this.disable();
		}

		this.enabled = enabled;
	}

	private enable(): void {
		this.modelDisposables.push(
			this.statusProvider = new RepositoryDecorationProvider(),
			this.incomingChangesProvider = new RepositoryDecorationProvider());
		this.model.onDidOpenRepository(this.onDidOpenRepository, this, this.modelDisposables);
		this.model.onDidCloseRepository(this.onDidCloseRepository, this, this.modelDisposables);
		this.model.repositories.forEach(this.onDidOpenRepository, this);
	}

	private disable(): void {
		// Unregister the providers first, so that they do not report the decorations of each repository as removed
		this.modelDisposables = dispose(this.modelDisposables);
		this.repositories.forEach(value => value.dispose());
		this.repositories.clear();
	}

	private onDidOpenRepository(repository: Repository): void {
		this.repositories.set(repository, combinedDisposable([
			new RepositoryStatusDecorations(repository, this.statusProvider!),
			new RepositoryIncomingChangesDecorations(repository, this.incomingChangesProvider!)
		]));
	}

	private onDidCloseRepository(repository: Repository): void {
		this.repositories.get(repository)?.dispose();
		this.repositories.delete(repository);
	}

	dispose(): void {
		this.disable();
		this.disposables = dispose(this.disposables);
	}
}
