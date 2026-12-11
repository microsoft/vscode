/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived, derivedObservableWithCache, IObservable, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { MicrotaskDelay } from '../../../../../base/common/symbols.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { Parts } from '../../../../../workbench/services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { HasDockedDetailsContext } from '../../../../common/agentsWindowContextKeys.js';
import { CHANGES_VIEW_CONTAINER_ID } from '../../../../../workbench/contrib/sessions/common/changes.js';
import { IChangesViewService } from '../../../../../workbench/contrib/sessions/common/changesViewService.js';
import { IGitHubService } from '../../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPullRequestCIModel } from '../../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestCIModel.js';
import { getChangesViewChecksObs } from '../../../../../workbench/contrib/sessionChanges/browser/checksViewModel.js';
import { SESSIONS_FILES_CONTAINER_ID } from '../../../../../workbench/contrib/files/common/files.js';
import { getMainWindowHost, ISessionHostService } from '../../../../../workbench/services/sessions/browser/sessionHost.js';

export const enum DetailPanelTarget {
	Hidden,
	EditorHidden,
	Changes,
	ChangesForced,
	Files,
	FilesHidden,
	FilesForced,
	Preserve
}

/**
 * Shared mechanics for selecting the desktop detail content.
 */
export class DesktopDetailPanelCoordinator extends Disposable {

	private readonly _hasDockedDetailsContext: IContextKey<boolean>;
	private readonly _sequencer = new Sequencer();
	private _generation = 0;
	private _target = DetailPanelTarget.Preserve;
	private _transientHide: 'editor' | 'layout' | undefined;
	private _changingVisibility = false;

	private readonly _hasChanges = derivedObservableWithCache<boolean>(this, (reader, lastValue) => {
		if (this._changesViewService.activeSessionChangesetLoadingObs.read(reader)) {
			return lastValue ?? true;
		}
		return this._changesViewService.activeSessionChangesObs.read(reader).length > 0;
	});

	private readonly _checks: IObservable<GitHubPullRequestCIModel | undefined>;

	readonly hasChangesDetails = derived(this, reader => this._hasChanges.read(reader)
		|| (this._checks.read(reader)?.checks.read(reader).length ?? 0) > 0);
	readonly detailsRevealed: IObservable<void>;

	get hiddenTransiently(): boolean { return this._transientHide !== undefined; }
	get hiddenByEditor(): boolean { return this._transientHide === 'editor'; }
	get changingVisibility(): boolean { return this._changingVisibility; }

	get intendedVisible(): boolean {
		return this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)
			|| (this.hiddenTransiently && this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow));
	}

	constructor(
		@IAgentWorkbenchLayoutService private readonly _layoutService: IAgentWorkbenchLayoutService,
		@IViewsService private readonly _viewsService: IViewsService,
		@ISessionHostService sessionHostService: ISessionHostService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChangesViewService private readonly _changesViewService: IChangesViewService,
		@IGitHubService gitHubService: IGitHubService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		// A reveal can precede hiding Editor in the same synchronous layout transition.
		this.detailsRevealed = observableSignalFromEvent(this, Event.debounce(
			Event.filter(this._layoutService.onDidChangePartVisibility, event => event.partId === Parts.AUXILIARYBAR_PART && event.visible),
			(_, event) => event,
			MicrotaskDelay,
			false, false, undefined, this._store,
		));
		const mainWindowHost = getMainWindowHost(sessionHostService);
		this._checks = getChangesViewChecksObs(gitHubService, configurationService, mainWindowHost.session, _changesViewService.activeSessionRepositoryObs);
		this._hasDockedDetailsContext = HasDockedDetailsContext.bindTo(contextKeyService);
		this._register(this._layoutService.onDidChangePartVisibility(event => {
			if (event.partId === Parts.AUXILIARYBAR_PART && event.source !== 'resize') {
				this.resetTransientVisibility();
			}
			if (event.partId === Parts.AUXILIARYBAR_PART && event.visible) {
				this._queueTarget(this._target);
			}
		}));
		this._register(autorun(reader => {
			const activeSession = mainWindowHost.session.read(reader);
			const activeChat = mainWindowHost.chat.read(reader);
			if (!activeSession || (!(activeSession.isQuickChat?.read(reader) ?? false) && !activeChat?.workspace.read(reader))) {
				this.sync(DetailPanelTarget.Preserve);
			}
		}));
	}

	resetTransientVisibility(): void {
		this._transientHide = undefined;
	}

	setHiddenTransiently(hidden: boolean, byEditor = false): void {
		const returnFocusToEditor = hidden && byEditor && this._layoutService.hasFocus(Parts.AUXILIARYBAR_PART)
			&& this._layoutService.isVisible(Parts.EDITOR_PART, mainWindow);
		this._transientHide = hidden ? (byEditor ? 'editor' : 'layout') : undefined;
		this._changingVisibility = true;
		try {
			this._layoutService.setAuxiliaryBarHiddenForResize(hidden);
		} finally {
			this._changingVisibility = false;
		}
		if (returnFocusToEditor) {
			this._layoutService.focusPart(Parts.EDITOR_PART, mainWindow);
		}
	}

	/**
	 * Publishes the target context and serializes Changes/Files container selection.
	 */
	sync(target: DetailPanelTarget): void {
		this._target = target;
		this._hasDockedDetailsContext.set(target === DetailPanelTarget.Changes || target === DetailPanelTarget.ChangesForced
			|| target === DetailPanelTarget.Files || target === DetailPanelTarget.FilesHidden || target === DetailPanelTarget.FilesForced);
		this._queueTarget(target);
	}

	private _queueTarget(target: DetailPanelTarget): void {
		const generation = ++this._generation;
		void this._sequencer.queue(() => this._syncTarget(target, generation)).catch(onUnexpectedError);
	}

	private async _syncTarget(target: DetailPanelTarget, generation: number): Promise<void> {
		if (generation !== this._generation || !this._layoutService.isVisible(Parts.AUXILIARYBAR_PART)) {
			return;
		}

		switch (target) {
			case DetailPanelTarget.Changes:
			case DetailPanelTarget.ChangesForced:
				await this._viewsService.openViewContainer(CHANGES_VIEW_CONTAINER_ID, false);
				return;
			case DetailPanelTarget.Files:
			case DetailPanelTarget.FilesHidden:
			case DetailPanelTarget.FilesForced:
				await this._viewsService.openViewContainer(SESSIONS_FILES_CONTAINER_ID, false);
				return;
			case DetailPanelTarget.Hidden:
			case DetailPanelTarget.EditorHidden:
			case DetailPanelTarget.Preserve:
				return;
		}
	}
}
