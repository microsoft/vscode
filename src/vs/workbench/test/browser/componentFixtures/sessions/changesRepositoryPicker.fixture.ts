/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { ActionWidgetService, IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IChangesEditorScope, IChangesSessionObservables, IChangesSessionScope, IChangesViewService } from '../../../../contrib/sessions/common/changesViewService.js';
import { extUriBiasedIgnorePathCase, isEqual } from '../../../../../base/common/resources.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IChangesRepository } from '../../../../contrib/sessions/common/changesRepositories.js';
import { ChangesRepositoryPickerActionItem } from '../../../../contrib/sessionChanges/browser/changesRepositoryPicker.js';
import { ChangesPickerActionItem, ChangesPickerSummary } from '../../../../contrib/sessionChanges/browser/changesView.js';
import { IGitHubInfo, ISession, ISessionChangeset, ISessionChangesetFolderFailure, ISessionChangesSummary, SessionRepositoryKind } from '../../../../services/sessions/common/session.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup } from '../fixtureUtils.js';

const VSCODE = URI.file('/workspace/vscode');
const DOCS = URI.file('/workspace/vscode-docs');

const REPOSITORIES: readonly IChangesRepository[] = [
	{ root: VSCODE, folder: VSCODE, folders: [VSCODE], name: 'vscode', description: undefined, kind: SessionRepositoryKind.Folder, gitRepository: { uri: VSCODE, workTreeUri: undefined, branchName: 'feature/projects', baseBranchName: 'main', gitHubInfo: constObservable<IGitHubInfo | undefined>(undefined) } },
	{ root: DOCS, folder: DOCS, folders: [DOCS], name: 'vscode-docs', description: undefined, kind: SessionRepositoryKind.Folder, gitRepository: { uri: DOCS, workTreeUri: undefined, branchName: 'docs/projects', baseBranchName: 'main', gitHubInfo: constObservable<IGitHubInfo | undefined>(undefined) } },
];

/**
 * Renders the Repository picker of the files header of the Changes view, as it shows all repositories or one, or open
 * with its list, or of a Changes editor's header, beside the changeset picker it looks like there.
 */
function renderPicker({ container, disposableStore, theme }: ComponentFixtureContext, selected: IChangesRepository | undefined, { open = false, inEditorHeader = false } = {}): void {
	container.style.padding = '8px';
	container.style.backgroundColor = 'var(--vscode-editor-background)';
	if (open) {
		container.style.position = 'relative';
		container.style.width = '320px';
		container.style.height = '180px';
	}

	const instantiationService = createEditorServices(disposableStore, {
		colorTheme: theme,
		additionalServices: reg => {
			if (!open) {
				reg.defineInstance(IActionWidgetService, new class extends mock<IActionWidgetService>() { }());
			}
			reg.defineInstance(IUriIdentityService, new class extends mock<IUriIdentityService>() { override readonly extUri = extUriBiasedIgnorePathCase; }());
			reg.defineInstance(ILabelService, new class extends mock<ILabelService>() { override getUriLabel(uri: URI) { return uri.path; } }());
			reg.defineInstance(IChangesEditorScope, new class extends mock<IChangesEditorScope>() { override readonly scope = undefined; }());
			// The fixture's repositories are each a folder's own, whose failures the host reports by the folder
			reg.defineInstance(IChangesViewService, new class extends mock<IChangesViewService>() {
				override findRepositoryFailure(repository: IChangesRepository, failures: readonly ISessionChangesetFolderFailure[]) {
					return failures.find(failure => isEqual(failure.workingDirectory, repository.folder));
				}
			}());
		},
	});
	if (open) {
		instantiationService.set(ILayoutService, new class extends mock<ILayoutService>() {
			override readonly mainContainer = container;
			override readonly activeContainer = container;
			override readonly onDidLayoutContainer = Event.None;
			override getContainer() { return container; }
		}());
		instantiationService.set(IContextViewService, disposableStore.add(instantiationService.createInstance(ContextViewService)));
		instantiationService.set(IActionWidgetService, disposableStore.add(instantiationService.createInstance(ActionWidgetService)));
	}

	// The second repository's changes could not be loaded, which its row says when the list is open
	const changeset = new class extends mock<ISessionChangeset>() {
		override readonly id = 'uncommitted';
		override readonly label = 'Uncommitted Changes';
		override readonly isEnabled = constObservable(true);
		override readonly folderFailures = constObservable<readonly ISessionChangesetFolderFailure[]>(open ? [{ workingDirectory: DOCS, message: 'Git failed: not a repository' }] : []);
	}();
	const changes = new class extends mock<IChangesSessionObservables>() {
		override readonly repositoriesObs = constObservable(REPOSITORIES);
		override readonly repositoryObs: IObservable<IChangesRepository | undefined> = constObservable(selected);
		override readonly changesetObs: IObservable<ISessionChangeset | undefined> = constObservable(changeset);
		override readonly changesetsObs = constObservable<readonly ISessionChangeset[] | undefined>([changeset]);
		override readonly changesetsLoadingObs = constObservable(false);
		override readonly changesSummaryObs = constObservable<ISessionChangesSummary | undefined>({ files: 3, additions: 42, deletions: 7 });
	}();
	const scope: IChangesSessionScope = {
		session: constObservable(new class extends mock<ISession>() { }()),
		chat: constObservable(undefined),
		changes,
		isMainWindow: false,
	};
	const createAction = (id: string, title: string, icon: ThemeIcon) => new MenuItemAction({ id, title, icon }, undefined, undefined, undefined, undefined, instantiationService.get(IContextKeyService), new class extends mock<ICommandService>() { }());
	const repositoryAction = createAction('fixture.repositoryPicker', 'Repository', Codicon.repo);
	if (!inEditorHeader) {
		const item = disposableStore.add(instantiationService.createInstance(ChangesRepositoryPickerActionItem, repositoryAction, scope, false));
		item.render(dom.append(container, dom.$('.changes-repository-picker-fixture')));
		if (open) {
			item.show();
			disposableStore.add(toDisposable(() => instantiationService.get(IActionWidgetService).hide()));
		}
		return;
	}

	// The toolbar of a Changes editor's header shows the changeset picker, with its summary, after the Repository picker
	const changesetAction = createAction('fixture.changesetPicker', 'Versions', Codicon.listFilter);
	const summary = disposableStore.add(instantiationService.createInstance(ChangesPickerSummary, changes.changesSummaryObs));
	const actionBar = disposableStore.add(new ActionBar(container, {
		actionViewItemProvider: action => action === repositoryAction
			? instantiationService.createInstance(ChangesRepositoryPickerActionItem, repositoryAction, scope, true)
			: action === changesetAction
				? instantiationService.createInstance(ChangesPickerActionItem, changesetAction, summary, constObservable({ label: changeset.label, isNonDefault: false }), scope)
				: undefined,
	}));
	actionBar.push([repositoryAction, changesetAction]);
	actionBar.getContainer().querySelector<HTMLElement>('.actions-container')!.style.gap = 'var(--vscode-spacing-size40)';
}

export default defineThemedFixtureGroup({ path: 'sessions/changes/repositoryPicker/' }, {
	AllRepositories: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A compact picker shows a repository icon, the label "All Repositories" and a chevron.'],
		render: ctx => renderPicker(ctx, undefined),
	}),
	Open: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The picker is open below its trigger: "All Repositories" disabled with a repository icon, as Uncommitted Changes are shown one repository at a time, a separator, then "vscode" selected with its branch and path on a second line, then "vscode-docs" with an error icon and its failure message and path on a second line.'],
		render: ctx => renderPicker(ctx, REPOSITORIES[0], { open: true }),
	}),
	OneRepository: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A compact picker shows a repository icon, the label "vscode-docs" and a chevron.'],
		render: ctx => renderPicker(ctx, REPOSITORIES[1]),
	}),
	InEditorHeader: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Two pickers side by side on the same filled, rounded background: the repository picker shows a repository icon, "vscode-docs" and a chevron; the changeset picker shows "Uncommitted Changes", a dot, "3 files", "+42", "-7" and a chevron.'],
		render: ctx => renderPicker(ctx, REPOSITORIES[1], { inEditorHeader: true }),
	}),
});
