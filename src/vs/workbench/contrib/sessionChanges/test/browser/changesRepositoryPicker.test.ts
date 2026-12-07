/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../base/common/codicons.js';
import { constObservable, IObservable, observableValue } from '../../../../../base/common/observable.js';
import { ExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { MenuId, MenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { ActionListItemKind, IActionListDelegate, IActionListItem } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionWidgetDropdownAction } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { BRANCH_CHANGES_CHANGESET_ID, ISession, ISessionChangeset, ISessionGitRepository, SessionRepositoryKind } from '../../../../services/sessions/common/session.js';
import { IChangesRepository } from '../../../sessions/common/changesRepositories.js';
import { IChangesSessionObservables, IChangesSessionScope, IChangesViewService } from '../../../sessions/common/changesViewService.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { TEXT_FILE_EDITOR_ID } from '../../../files/common/files.js';
import { EmptyFileEditorInput } from '../../../sessions/browser/emptyFileEditorInput.js';
import { Menus } from '../../../sessions/browser/menus.js';
import { ActiveSessionContextKeys } from '../../../sessions/common/changes.js';
import { DesktopLayoutContext, SessionChangesEditorDrawsHeaderContext } from '../../../sessions/common/contextkeys.js';
import { ChangesRepositoryPickerAction, ChangesRepositoryPickerActionItem } from '../../browser/changesRepositoryPicker.js';
import { VersionsPickerAction } from '../../browser/changesView.js';
import { ChangesHasRepositoriesContext } from '../../browser/changesViewService.js';
import { SessionChangesEditorInput } from '../../browser/sessionChangesEditorInput.js';

suite('ChangesRepositoryPicker', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('the Repository picker comes first in the Changes headers, before the changeset picker, and is not in the header of other sessions editors such as the Files', () => {
		const context = disposables.add(new MockContextKeyService());
		ChatContextKeys.enabled.bindTo(context).set(true);
		ChangesHasRepositoriesContext.bindTo(context).set(true);
		ActiveSessionContextKeys.HasGitRepository.bindTo(context).set(true);
		DesktopLayoutContext.bindTo(context).set(true);
		const activeEditor = ActiveEditorContext.bindTo(context);
		const drawsHeader = SessionChangesEditorDrawsHeaderContext.bindTo(context);
		const entries = [new ChangesRepositoryPickerAction(), new VersionsPickerAction()].flatMap(action => {
			const menu = action.desc.menu;
			return (Array.isArray(menu) ? menu : menu ? [menu] : []).map(item => ({ ...item, title: action.desc.id === VersionsPickerAction.ID ? 'changesets' : 'repositories' }));
		});
		const shown = (menu: MenuId, editor: string | undefined, drawn = false) => {
			activeEditor.set(editor ?? null);
			drawsHeader.set(drawn);
			return entries
				.filter(entry => entry.id === menu && (!entry.when || entry.when.evaluate({ getValue: key => context.getContextKeyValue(key) })))
				.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
				.map(entry => entry.title);
		};

		assert.deepStrictEqual({
			changesEditor: shown(Menus.SessionsEditorHeaderPrimary, SessionChangesEditorInput.EDITOR_ID),
			changesEditorDrawingItsHeader: shown(Menus.SessionsEditorHeaderPrimary, undefined, true),
			changesView: shown(MenuId.ChatEditingSessionChangesFileHeaderToolbar, undefined),
			filesEditor: shown(Menus.SessionsEditorHeaderPrimary, TEXT_FILE_EDITOR_ID),
			emptyFilesEditor: shown(Menus.SessionsEditorHeaderPrimary, EmptyFileEditorInput.EDITOR_ID),
		}, {
			changesEditor: ['repositories', 'changesets'],
			changesEditorDrawingItsHeader: ['repositories', 'changesets'],
			changesView: ['repositories', 'changesets'],
			filesEditor: [],
			emptyFilesEditor: [],
		});
	});

	const repository = (path: string, isRepository = true): IChangesRepository => {
		const root = URI.file(path).with({ scheme: 'vscode-agent-host', authority: 'remote' });
		return { root, folder: root, folders: [root], name: path.split('/').pop()!, description: undefined, kind: isRepository ? SessionRepositoryKind.Folder : undefined, gitRepository: undefined };
	};

	function createPicker(repositories: readonly IChangesRepository[], changeset?: ISessionChangeset) {
		const selected = observableValue<IChangesRepository | undefined>('test.selected', undefined);
		let shown: readonly IActionListItem<IActionWidgetDropdownAction>[] = [];
		let delegate: IActionListDelegate<IActionWidgetDropdownAction> | undefined;
		const events: { readonly name: string; readonly data: unknown }[] = [];

		const instantiationService = disposables.add(new TestInstantiationService());
		const contextKeyService = disposables.add(new MockContextKeyService());
		instantiationService.stub(IContextKeyService, contextKeyService);
		instantiationService.stub(IKeybindingService, new class extends mock<IKeybindingService>() { override lookupKeybinding() { return undefined; } }());
		instantiationService.stub(ITelemetryService, new class extends mock<ITelemetryService>() { override publicLog2(name: string, data?: unknown) { events.push({ name, data }); } }());
		instantiationService.stub(IChangesViewService, new class extends mock<IChangesViewService>() {
			override findRepositoryFailure() { return undefined; }
			override setRepository(root: URI | undefined) { selected.set(repositories.find(repository => repository.root === root), undefined); }
		}());
		instantiationService.stub(IUriIdentityService, new class extends mock<IUriIdentityService>() { override readonly extUri = new ExtUri(() => false); }());
		instantiationService.stub(ILabelService, new class extends mock<ILabelService>() { override getUriLabel(uri: URI) { return uri.path; } }());
		const capture = <T>(items: readonly IActionListItem<T>[]) => { shown = items as readonly IActionListItem<unknown>[] as readonly IActionListItem<IActionWidgetDropdownAction>[]; };
		instantiationService.stub(IActionWidgetService, new class extends mock<IActionWidgetService>() {
			override show<T>(_user: string, _supportsPreview: boolean, items: readonly IActionListItem<T>[], listDelegate: IActionListDelegate<T>) {
				capture(items);
				delegate = listDelegate as IActionListDelegate<unknown> as IActionListDelegate<IActionWidgetDropdownAction>;
			}
			override updateItems<T>(items: readonly IActionListItem<T>[]) { capture(items); }
			override hide() { }
		}());
		const changes = new class extends mock<IChangesSessionObservables>() {
			override readonly repositoriesObs = constObservable(repositories);
			override readonly repositoryObs: IObservable<IChangesRepository | undefined> = selected;
			override readonly changesetObs = constObservable(changeset);
		}();
		const scope: IChangesSessionScope = { session: constObservable(new class extends mock<ISession>() { }()), chat: constObservable(undefined), changes, isMainWindow: false };
		const action = new MenuItemAction({ id: 'test.repositoryPicker', title: 'Repository', icon: Codicon.repo }, undefined, undefined, undefined, undefined, contextKeyService, new class extends mock<ICommandService>() { }());
		const item = disposables.add(instantiationService.createInstance(ChangesRepositoryPickerActionItem, action, scope, false));
		item.render(document.createElement('div'));
		const show = () => {
			item.show();
			return shown;
		};
		/** Opens the picker and picks the row labeled `label`, as a click on it does. */
		const pick = (label: string) => {
			const row = show().find(candidate => candidate.label === label)?.item;
			assert.ok(row && delegate);
			delegate.onSelect(row);
			delegate.onHide();
		};
		return { selected, show, pick, events };
	}

	test('checks only the picked repository of those whose roots differ only in case on a file system that compares paths by case', () => {
		const repositories = [repository('/work/Mono'), repository('/work/mono')];
		const { selected, show } = createPicker(repositories);

		const checkedRows = (picked: IChangesRepository) => {
			selected.set(picked, undefined);
			return show().filter(row => row.item?.checked).map(row => row.label);
		};
		assert.deepStrictEqual({ upper: checkedRows(repositories[0]), lower: checkedRows(repositories[1]) }, { upper: ['Mono'], lower: ['mono'] });
	});

	test('does not offer a folder in no Git repository', () => {
		const { show } = createPicker([repository('/work/api'), repository('/work/notes', false), repository('/work/web')]);
		assert.deepStrictEqual(show().filter(row => row.item).map(row => row.label), ['All Repositories', 'api', 'web']);
	});

	test('offers all repositories at once, apart from the repositories with their branch and path, but not for Branch Changes, which are shown one repository at a time', () => {
		const repositories = [{ ...repository('/work/api'), gitRepository: upcastPartial<ISessionGitRepository>({ branchName: 'feature/api' }) }, repository('/work/web')];
		const rowsOf = (changesetId?: string) => createPicker(repositories, changesetId ? upcastPartial<ISessionChangeset>({ id: changesetId, label: 'Branch Changes', folderFailures: undefined }) : undefined)
			.show().map(row => row.item ? `${row.label}${row.disabled ? ' (disabled)' : ''}${row.detail ? `, ${row.detail}` : ''}` : row.kind);
		assert.deepStrictEqual({ session: rowsOf(), branch: rowsOf(BRANCH_CHANGES_CHANGESET_ID) }, {
			session: ['All Repositories', ActionListItemKind.Separator, 'api, feature/api · /work/api', 'web, /work/web'],
			branch: ['All Repositories (disabled)', ActionListItemKind.Separator, 'api, feature/api · /work/api', 'web, /work/web'],
		});
	});

	test('reports picking a repository, and picking the same one again, without the repositories\' roots or names', () => {
		const { pick, events } = createPicker([repository('/work/api'), repository('/work/web')]);
		pick('web');
		pick('web');
		const closed = (selectionChanged: boolean) => ({
			name: 'actionWidgetDropdownClosed',
			data: { id: 'ChangesRepositoryPicker', name: 'ChangesRepositoryPicker', selectionChanged, optionIdBefore: undefined, optionIdAfter: undefined, optionLabelBefore: undefined, optionLabelAfter: undefined },
		});
		assert.deepStrictEqual(events, [closed(true), closed(false)]);
	});
});
