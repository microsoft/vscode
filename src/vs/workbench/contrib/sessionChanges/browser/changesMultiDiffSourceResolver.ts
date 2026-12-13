/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, derivedObservableWithCache, derivedOpts, IObservable, observableFromEvent, ValueWithChangeEventFromObservable } from '../../../../base/common/observable.js';
import { equals as arraysEqual } from '../../../../base/common/arrays.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IMultiDiffSourceResolver, IMultiDiffSourceResolverService, IResolvedMultiDiffSource, MultiDiffEditorItem } from '../../multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { sortMultiDiffEditorFileListItems } from '../../multiDiffEditor/common/multiDiffEditor.js';
import { ISessionFileChange } from '../../../services/sessions/common/session.js';
import { ChangesViewMode } from '../../sessions/common/changes.js';
import type { IChangesRepository } from '../../sessions/common/changesRepositories.js';
import { getActiveSessionChanges, IChangesSessionObservables, IChangesViewService } from '../../sessions/common/changesViewService.js';
import { getMainWindowHost, getWindowHost, ISessionHostService, SessionHostKind } from '../../../services/sessions/browser/sessionHost.js';
import { ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { ISessionChangesService } from './sessionChangesService.js';
import { getChangesEditorFileResource } from './changesEditorLabels.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { getChangesetWorkingDirectories, SessionChangesTestFileSeparator } from './sessionChangesTestFiles.js';

/**
 * Global context key holding the URIs (as strings) of every file the user has
 * marked as reviewed in the active session. Combined with
 * {@link SessionChangesFileResourceContext} via the `in` / `not in` operators,
 * file toolbar menu items can toggle between "Mark as Reviewed" and
 * "Unmark as Reviewed".
 */
export const SessionChangesReviewedFilesContext = new RawContextKey<string[]>('sessions.changesReviewedFiles', []);

/**
 * Per-file context key set on each entry in the changes multi-diff editor.
 * Holds the URI (as a string) of the file shown in that diff row, so it can be
 * tested for membership in {@link SessionChangesReviewedFilesContext}.
 */
export const SessionChangesFileResourceContext = new RawContextKey<string>('sessions.changesFileResource', undefined);

export class ChangesMultiDiffSourceResolver extends Disposable implements IMultiDiffSourceResolver {

	private readonly _testFileSeparator: SessionChangesTestFileSeparator;

	constructor(
		@IChangesViewService private readonly changesViewService: IChangesViewService,
		@IMultiDiffSourceResolverService multiDiffSourceResolverService: IMultiDiffSourceResolverService,
		@ISessionChangesService private readonly _sessionChangesService: ISessionChangesService,
		@ISessionHostService private readonly _sessionHostService: ISessionHostService,
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IConfigurationService configurationService: IConfigurationService,
		@IStorageService storageService: IStorageService,
	) {
		super();
		this._testFileSeparator = this._register(new SessionChangesTestFileSeparator(configurationService, storageService));
		this._register(multiDiffSourceResolverService.registerResolver(this));
	}

	canHandleUri(uri: URI): boolean {
		return this._sessionChangesService.getSessionResource(uri) !== undefined;
	}

	async resolveDiffSource(uri: URI): Promise<IResolvedMultiDiffSource> {
		const sessionResource = this._sessionChangesService.getSessionResource(uri)!;
		const chatResource = this._sessionChangesService.getChatResource(uri);
		const {
			changes: changesObs,
			workingDirectories: workingDirectoriesObs,
			repositories: repositoriesObs,
			repository: repositoryObs,
		} = getChangesEditorChanges(this, this.changesViewService, this._sessionHostService, this._sessionsManagementService, sessionResource, chatResource);

		const resourcesObs = derivedOpts<readonly MultiDiffEditorItem[]>({
			owner: this,
			equalsFn: (a, b) => arraysEqual(a, b, (x, y) =>
				isEqual(x.originalUri, y.originalUri) &&
				isEqual(x.modifiedUri, y.modifiedUri)),
		}, reader => {
			// Order the diffs like the Changes view: grouped by repository with Other Changes last,
			// sorted like the Source Control view, with separated test files last in each group.
			const allChanges = changesObs.read(reader);
			const viewMode = this.changesViewService.viewModeObs.read(reader) === ChangesViewMode.Tree ? 'tree' : 'list';
			const repositories = repositoriesObs.read(reader);
			const repository = repositoryObs.read(reader);
			const groups: readonly { readonly items: readonly ISessionFileChange[]; readonly mode: 'list' | 'tree' }[] = repositories.length > 0 && !repository
				? this.changesViewService.groupByRepository(allChanges, getChangesEditorFileResource, repositories)
					.map(group => ({ items: group.items, mode: group.repository ? viewMode : 'list' }))
				: [{ items: allChanges, mode: viewMode }];
			return groups.flatMap(({ items, mode }) => {
				const { files, testFiles } = this._testFileSeparator.separate(items, workingDirectoriesObs, reader);
				return [files, testFiles].flatMap(bucket => sortMultiDiffEditorFileListItems(bucket, getChangesEditorFileResource, mode));
			}).map(change => {
				const resource = getChangesEditorFileResource(change);
				return new MultiDiffEditorItem(change.originalUri, change.modifiedUri, resource, undefined, {
					[SessionChangesFileResourceContext.key]: resource.toString(),
				}, resource.toString());
			});
		});

		return { resources: new ValueWithChangeEventFromObservable(resourcesObs) };
	}
}

/** The changes a Changes editor shows, whether those of the chat it names are still loading, and its active changeset's working directories and repository scope. */
export interface IChangesEditorChanges {
	readonly changes: IObservable<readonly ISessionFileChange[]>;
	/** Always `false` for an editor that names no chat, which waits for the changes of the active session instead. */
	readonly loading: IObservable<boolean>;
	readonly workingDirectories: IObservable<readonly URI[]>;
	readonly repositories: IObservable<readonly IChangesRepository[]>;
	readonly repository: IObservable<IChangesRepository | undefined>;
}

interface IChangesEditorSnapshot {
	readonly changes: readonly ISessionFileChange[];
	readonly workingDirectories: readonly URI[];
	readonly repositories: readonly IChangesRepository[];
	readonly repository: IChangesRepository | undefined;
	/** The chat and changeset of the main window's active session the changes are of, if they are of that session. */
	readonly ofActiveSession?: { readonly chat: URI | undefined; readonly changesetId: string | undefined };
}

const emptyChangesEditorSnapshot: IChangesEditorSnapshot = {
	changes: [],
	workingDirectories: [],
	repositories: [],
	repository: undefined,
};

/**
 * The changes a Changes editor of `sessionResource` shows. With `chatResource`, from that chat only: whichever chat or
 * session is active, and whichever window has focus, such as for two editors of two chats of a session. Without, the
 * main window's editor of the session: of the chat the main window shows for it, as its active session or a session of
 * its grid, never of a session another window shows or has focus; once the main window does not show the session, such as
 * when the editor moved into a window that shows the session, of the chat that window shows.
 *
 * The chat a session of the grid shows comes from its pane host, so it relies on every session of the grid having a
 * mounted pane host; the editor of a grid session without one shows no changes until it has one.
 */
export function getChangesEditorChanges(owner: object, changesViewService: IChangesViewService, sessionHostService: ISessionHostService, sessionsManagementService: ISessionsManagementService, sessionResource: URI, chatResource: URI | undefined): IChangesEditorChanges {
	if (chatResource) {
		const sessionObs = observableFromEvent(owner, sessionsManagementService.onDidChangeSessions, () => sessionsManagementService.getSession(sessionResource));
		const chatObs = derived(owner, reader => sessionObs.read(reader)?.chats.read(reader).find(chat => isEqual(chat.resource, chatResource)));
		const changes = changesViewService.getSessionChanges(sessionObs, chatObs);
		const snapshot = derivedObservableWithCache<IChangesEditorSnapshot>(owner, (reader, lastValue) => {
			const chat = chatObs.read(reader);
			if (!chat) {
				return lastValue ?? emptyChangesEditorSnapshot;
			}
			return {
				changes: changes.changesObs.read(reader),
				workingDirectories: getChangesetWorkingDirectories(sessionObs.read(reader), chat, changes.changesetObs?.read(reader), reader),
				repositories: changes.repositoriesObs?.read(reader) ?? [],
				repository: changes.repositoryObs?.read(reader),
			};
		});
		return {
			changes: derived(owner, reader => snapshot.read(reader).changes),
			loading: derived(owner, reader => !!chatObs.read(reader) && changes.changesetLoadingObs.read(reader)),
			workingDirectories: derived(owner, reader => snapshot.read(reader).workingDirectories),
			repositories: derived(owner, reader => snapshot.read(reader).repositories),
			repository: derived(owner, reader => snapshot.read(reader).repository),
		};
	}

	// The per-session chain is created once; the derived below only selects between it and the shared active one. A
	// session the main window does not show, such as one moved into a window of its own with its editors, is the session
	// of that window, whichever window has focus.
	const hostObs = derived(owner, reader => {
		const hosts = sessionHostService.getHostsOfSession(sessionResource, reader);
		return hosts.find(host => getWindowHost(host).kind === SessionHostKind.MainWindow) ?? hosts[0];
	});
	const sessionObs = derived(owner, reader => hostObs.read(reader)?.session.read(reader));
	const chatObs = derived(owner, reader => hostObs.read(reader)?.chat.read(reader));
	const mainWindowHost = getMainWindowHost(sessionHostService);
	let sessionChanges: IChangesSessionObservables | undefined;
	const snapshot = derivedObservableWithCache<IChangesEditorSnapshot>(owner, (reader, lastValue) => {
		const host = hostObs.read(reader);
		const isActive = !host || (getWindowHost(host).kind === SessionHostKind.MainWindow && isEqual(mainWindowHost.session.read(reader)?.resource, sessionResource));
		const changes = isActive ? getActiveSessionChanges(changesViewService) : (sessionChanges ??= changesViewService.getSessionChanges(sessionObs, chatObs));
		const resource = changes.resourceObs.read(reader);
		if (!resource || !isEqual(resource, sessionResource)) {
			return lastValue ?? emptyChangesEditorSnapshot;
		}

		const session = (isActive ? mainWindowHost.session.read(reader) : undefined) ?? sessionObs.read(reader);
		const chat = (isActive ? mainWindowHost.chat.read(reader) : undefined) ?? chatObs.read(reader);
		const changeset = changes.changesetObs?.read(reader);
		// Once the main window shows another session, the session's own changes load from scratch. Until they did, keep
		// the main window's changes of the same chat and changeset: reporting none would drop the diffs, and the view state
		// the editor saves of them, such as which files are collapsed. Later loads, such as of another changeset, show what
		// the session's own changes report.
		const handoff = !isActive ? lastValue?.ofActiveSession : undefined;
		if (lastValue && handoff && isEqual(handoff.chat, chat?.resource) && (!changeset || changeset.id === handoff.changesetId) && changes.loadingObs.read(reader)) {
			return lastValue;
		}

		return {
			changes: changes.changesObs.read(reader),
			workingDirectories: getChangesetWorkingDirectories(session, chat, changeset, reader),
			repositories: changes.repositoriesObs?.read(reader) ?? [],
			repository: changes.repositoryObs?.read(reader),
			ofActiveSession: isActive ? { chat: chat?.resource, changesetId: changeset?.id } : undefined,
		};
	});
	return {
		changes: derived(owner, reader => snapshot.read(reader).changes),
		loading: constObservable(false),
		workingDirectories: derived(owner, reader => snapshot.read(reader).workingDirectories),
		repositories: derived(owner, reader => snapshot.read(reader).repositories),
		repository: derived(owner, reader => snapshot.read(reader).repository),
	};
}

/**
 * Keeps the changes of `chatResource` of `sessionResource` observed, so that a Changes editor of the chat shows them while
 * no window shows its session, until disposed.
 */
export function observeChangesEditorChat(sessionsManagementService: ISessionsManagementService, sessionResource: URI, chatResource: URI): IDisposable {
	const sessionObs = observableFromEvent(sessionsManagementService.onDidChangeSessions, () => sessionsManagementService.getSession(sessionResource));
	const chatObs = derived(reader => sessionObs.read(reader)?.chats.read(reader).find(chat => isEqual(chat.resource, chatResource)));
	return autorun(reader => {
		const observation = chatObs.read(reader)?.observeChanges?.();
		if (observation) {
			reader.store.add(observation);
		}
	});
}
