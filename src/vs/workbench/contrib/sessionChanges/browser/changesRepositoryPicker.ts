/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { ActionWidgetDropdownActionViewItem } from '../../../../platform/actions/browser/actionWidgetDropdownActionViewItem.js';
import { Action2, MenuId, MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { IActionWidgetDropdownAction, IActionWidgetDropdownActionProvider } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { ISessionHost } from '../../../services/sessions/browser/sessionHost.js';
import { ISessionChangesSummary } from '../../../services/sessions/common/session.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { CHAT_CATEGORY } from '../../chat/browser/actions/chatActions.js';
import { Menus } from '../../sessions/browser/menus.js';
import { IChangesRepository } from '../../sessions/common/changesRepositories.js';
import { SessionChangesEditorDrawsHeaderContext } from '../../sessions/common/contextkeys.js';
import { getActiveSessionChanges, IChangesEditorScope, IChangesSessionObservables, IChangesSessionScope, IChangesViewService, isChangesetOfOneRepository } from '../../sessions/common/changesViewService.js';
import { ChangesPickerSummary, createChangesSessionScope, desktopChangesEditorHeader, getChangesSummaryLabel } from './changesView.js';
import { ChangesHasRepositoriesContext } from './changesViewService.js';
import './media/changesView.css';

/** Whether the changes of the active chat are in several repositories, which the Repository picker then chooses between. */

export const REPOSITORY_PICKER_ACTION_ID = 'workbench.action.sessions.changesRepositoryPicker';

/** The Repository picker of a Changes header, which renders as {@link ChangesRepositoryPickerActionItem}. */
export class ChangesRepositoryPickerAction extends Action2 {
	constructor() {
		super({
			id: REPOSITORY_PICKER_ACTION_ID,
			title: localize2('changesRepositoryPicker', "Repository"),
			category: CHAT_CATEGORY,
			icon: Codicon.repo,
			f1: false,
			// First, before the changeset picker, and only in the headers of the Changes, which the other sessions editors share
			menu: [{
				id: MenuId.ChatEditingSessionChangesFileHeaderToolbar,
				group: 'navigation',
				order: 8,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChangesHasRepositoriesContext),
			}, {
				id: Menus.SessionsEditorHeaderPrimary,
				group: 'navigation',
				order: 0,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChangesHasRepositoriesContext, desktopChangesEditorHeader),
			}, {
				// The header that the Changes editor draws itself, where the editor part around it does not
				id: Menus.SessionsEditorHeaderPrimary,
				group: 'navigation',
				order: 0,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, ChangesHasRepositoriesContext, SessionChangesEditorDrawsHeaderContext),
			}],
		});
	}

	override async run(): Promise<void> { }
}


/**
 * Chooses whether the Changes show the changes of every repository of the chat, grouped by repository, or of one, whose
 * own actions, branch and pull request the Changes then offer. The changes of Git state, such as Branch Changes, are shown
 * one repository at a time: their branches can differ.
 */
export class ChangesRepositoryPickerActionItem extends ActionWidgetDropdownActionViewItem {

	private readonly _changes: IChangesSessionObservables;
	/** The stats of the changes shown, after the repository name, in a Changes editor's header. */
	private readonly _summary: ChangesPickerSummary | undefined;
	private readonly _summaryObs: IObservable<ISessionChangesSummary | undefined> | undefined;
	private readonly _summaryLease = this._register(new MutableDisposable());
	private _iconElement: HTMLElement | undefined;
	private _nameElement: HTMLElement | undefined;

	constructor(
		action: MenuItemAction,
		scope: IChangesSessionScope | undefined,
		/** Whether it is of a Changes editor's header, where it looks like the changeset picker beside it. */
		private readonly _filled: boolean,
		@IActionWidgetService actionWidgetService: IActionWidgetService,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChangesViewService changesViewService: IChangesViewService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IUriIdentityService uriIdentityService: IUriIdentityService,
		@ILabelService labelService: ILabelService,
		@IChangesEditorScope editorScope: IChangesEditorScope,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		// Without an explicit scope the picker follows the active session
		const changes = scope?.changes ?? getActiveSessionChanges(changesViewService);
		const onDidChangeActions = new Emitter<void>();
		const select = (repository: IChangesRepository | undefined) => {
			const session = scope?.session.get();
			// An explicit scope without a session must never write to the active session
			if (scope && !session) {
				return;
			}
			changesViewService.setRepository(repository?.root, session, scope?.chat.get());
		};
		const actionProvider: IActionWidgetDropdownActionProvider = {
			onDidChangeActions: onDidChangeActions.event,
			getActions: () => {
				const selected = changes.repositoryObs.get();
				const changeset = changes.changesetObs.get();
				const failures = changeset?.folderFailures?.get() ?? [];
				// The changes of Git state are shown one repository at a time, as each repository has its own branch
				const ofOneRepository = isChangesetOfOneRepository(changeset);
				const all: IActionWidgetDropdownAction = {
					...action,
					id: `${REPOSITORY_PICKER_ACTION_ID}.all`,
					label: localize('changesRepositoryPicker.all', "All Repositories"),
					tooltip: '',
					icon: Codicon.repo,
					checked: !selected,
					enabled: !ofOneRepository,
					// Its own category, which a separator divides from the repositories'
					category: { label: 'all', order: 0, showHeader: false },
					run: async () => select(undefined),
				};
				// A folder in no Git repository is grouped on its own but can't be picked
				return [all, ...changes.repositoriesObs.get().filter(repository => repository.kind !== undefined).map((repository): IActionWidgetDropdownAction => {
					const failure = changesViewService.findRepositoryFailure(repository, failures);
					// As in the changeset picker: a second line, with where it is, after why its changes could not be loaded
					const path = labelService.getUriLabel(repository.root, { relative: false });
					return {
						...action,
						id: `${REPOSITORY_PICKER_ACTION_ID}.${repository.root.toString()}`,
						label: repository.description ?? repository.name,
						tooltip: '',
						icon: failure ? Codicon.error : this._getRepositoryIcon(repository),
						detail: failure ? localize({ key: 'changesRepositoryPicker.failureDetail', comment: ['{0} is why the changes of the repository could not be loaded. {1} is the path of the repository.'] }, "{0} · {1}", failure.message, path) : path,
						ariaDescription: failure ? localize('changesRepositoryPicker.failure', "Its changes could not be loaded: {0}", failure.message) : undefined,
						checked: !!selected && uriIdentityService.extUri.isEqual(selected.root, repository.root),
						enabled: true,
						category: { label: 'repositories', order: 1, showHeader: false },
						run: async () => select(repository),
					};
				})];
			},
		};

		// Its option ids hold repository root URIs, which the reporter must never include
		super(action, { actionProvider, listOptions: { detailItemHeight: 44 }, reporter: { id: 'ChangesRepositoryPicker', name: 'ChangesRepositoryPicker', includeOptions: false } }, actionWidgetService, keybindingService, contextKeyService, telemetryService);
		this._changes = changes;
		this._register(onDidChangeActions);
		if (_filled) {
			// The stats follow the repository they are of rather than the branch; the changeset picker beside it shows none
			const changesPendingObs = editorScope.changesPendingObs ?? constObservable(false);
			const summaryObs = this._summaryObs = derived(reader => changesPendingObs.read(reader) ? undefined : changes.changesSummaryObs.read(reader));
			this._summary = this._register(instantiationService.createInstance(ChangesPickerSummary, summaryObs));
		}
		this._register(autorun(reader => {
			changes.repositoriesObs.read(reader);
			changes.repositoryObs.read(reader);
			this._summaryObs?.read(reader);
			// A repository's row shows why its changes could not be loaded
			changes.changesetObs.read(reader)?.folderFailures?.read(reader);
			onDidChangeActions.fire();
			this._updateLabel();
		}));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('changes-picker-action-rich', 'changes-repository-picker');
		container.classList.toggle('changes-picker-action-filled', this._filled);
	}

	protected override renderLabel(element: HTMLElement): null {
		element.classList.add('changes-repository-picker-label');
		this._iconElement = dom.append(element, dom.$('span.changes-repository-picker-icon'));
		this._iconElement.setAttribute('aria-hidden', 'true');
		this._nameElement = dom.append(element, dom.$('span.changes-repository-picker-name'));
		this._summaryLease.clear();
		if (this._summary) {
			const lease = this._summary.acquire();
			this._summaryLease.value = lease;
			dom.append(element, ...lease.elements);
		}
		const chevron = dom.append(element, renderIcon(Codicon.chevronDownCompact));
		chevron.setAttribute('aria-hidden', 'true');
		this._updateLabel();
		return null;
	}

	private _updateLabel(): void {
		if (!this._iconElement || !this._nameElement) {
			return;
		}
		const repository = this._changes.repositoryObs.get();
		dom.reset(this._iconElement, renderIcon(repository ? this._getRepositoryIcon(repository) : Codicon.repo));
		this._nameElement.textContent = repository ? repository.description ?? repository.name : localize('changesRepositoryPicker.all', "All Repositories");
		this.updateTooltip();
		this.updateAriaLabel();
	}

	protected override getTooltip(): string {
		const repository = this._changes?.repositoryObs.get();
		const tooltip = repository
			? localize('changesRepositoryPicker.tooltip', "Showing the changes of {0}", repository.description ?? repository.name)
			: localize('changesRepositoryPicker.tooltipAll', "Showing the changes of all repositories");
		const summary = this._summaryObs?.get();
		return summary ? localize('changesRepositoryPicker.tooltipWithSummary', "{0}, {1}", tooltip, getChangesSummaryLabel(summary)) : tooltip;
	}

	protected override setAriaLabelAttributes(element: HTMLElement): void {
		super.setAriaLabelAttributes(element);
		const repository = this._changes?.repositoryObs.get();
		const name = repository ? repository.description ?? repository.name : localize('changesRepositoryPicker.all', "All Repositories");
		const summary = this._summaryObs?.get();
		element.ariaLabel = summary
			? localize({ key: 'changesRepositoryPicker.ariaLabelWithSummary', comment: ['{0} is the name of a repository, or All Repositories. {1} describes the changes shown, such as 1 file, 1 additions, 0 deletions'] }, "Repository: {0}, {1}", name, getChangesSummaryLabel(summary))
			: localize('changesRepositoryPicker.ariaLabel', "Repository: {0}", name);
	}

	/** The icon of a repository, or of a folder in none. */
	private _getRepositoryIcon(repository: IChangesRepository): ThemeIcon {
		return repository.kind === undefined ? Codicon.folder : Codicon.repo;
	}
}

/** Creates the Repository picker of the header it renders in: of its Changes editor, else of the session of its window. */
class ChangesRepositoryPickerActionItemFactory {

	constructor(
		@IChangesEditorScope private readonly _editorScope: IChangesEditorScope,
		@IChangesViewService private readonly _changesViewService: IChangesViewService,
		@ISessionHost private readonly _sessionHost: ISessionHost,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) { }

	create(action: MenuItemAction, filled: boolean): ChangesRepositoryPickerActionItem {
		const scope = this._editorScope.scope ?? createChangesSessionScope(this._changesViewService, this._sessionHost);
		// The main window's picker follows its active session
		return this._instantiationService.createInstance(ChangesRepositoryPickerActionItem, action, scope.isMainWindow ? undefined : scope, filled);
	}
}

/** Renders the Repository picker in the Changes headers, beside the changeset picker. */
export class ChangesRepositoryPickerActionViewItemContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.changesRepositoryPicker';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
	) {
		super();
		// The header of a Changes editor, and the files header of the Changes view
		for (const menu of [Menus.SessionsEditorHeaderPrimary, MenuId.ChatEditingSessionChangesFileHeaderToolbar]) {
			this._register(actionViewItemService.register(menu, REPOSITORY_PICKER_ACTION_ID, (action, _options, itemInstantiationService) => {
				if (!(action instanceof MenuItemAction)) {
					return undefined;
				}
				// Created where the item is, so that it injects the services of its header, such as of its Changes editor
				return itemInstantiationService.createInstance(ChangesRepositoryPickerActionItemFactory).create(action, menu === Menus.SessionsEditorHeaderPrimary);
			}));
		}
	}
}
