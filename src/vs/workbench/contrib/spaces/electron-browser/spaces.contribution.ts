/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/spaces.css';
import { $, append } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { IManagedHover } from '../../../../base/browser/ui/hover/hover.js';
import { getDefaultHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { escapeIcons } from '../../../../base/common/iconLabels.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { getSpaceOfWindow, ISpace, ISpacesService, ISpacesSnapshot, SPACES_ENABLED_SETTING } from '../../../../platform/spaces/common/spaces.js';
import { workbenchConfigurationNodeBase } from '../../../common/configuration.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import '../../../services/spaces/electron-browser/spacesService.js';
import { AddCurrentWindowAsSpaceAction, CloseCurrentSpaceAction, ManageSpacesAction, NewEmptySpaceAction, OpenFolderAsNewSpaceAction, OpenWorkspaceAsNewSpaceAction, RenameCurrentSpaceAction, SpacesCommandId, SwitchSpaceAction, TitleBarSpacesPickerAction } from './spacesActions.js';

//#region Configuration

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	...workbenchConfigurationNodeBase,
	properties: {
		[SPACES_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			markdownDescription: localize('spaces.enabled', "Controls whether Spaces are enabled. A Space is a complete window, with its own folder or workspace, extension host and terminals, that is shown in place of the current window. Only the active Space is visible; the others keep running in the background and use as much memory as separate windows. Spaces are not restored after a restart.")
		}
	}
});

//#endregion

//#region Actions

registerAction2(NewEmptySpaceAction);
registerAction2(OpenFolderAsNewSpaceAction);
registerAction2(OpenWorkspaceAsNewSpaceAction);
registerAction2(AddCurrentWindowAsSpaceAction);
registerAction2(SwitchSpaceAction);
registerAction2(CloseCurrentSpaceAction);
registerAction2(RenameCurrentSpaceAction);
registerAction2(ManageSpacesAction);
registerAction2(TitleBarSpacesPickerAction);

//#endregion

//#region Labels

/** The label of the Spaces entry point for the given Space of this window. */
function getSpaceLabel(space: ISpace | undefined): string {
	return space ? localize('spaces.label', "Space: {0}", space.name) : localize('spaces.noSpace', "Spaces");
}

function getAttentionCount(snapshot: ISpacesSnapshot | undefined): number {
	return snapshot?.spaces.filter(space => space.needsAttention).length ?? 0;
}

function getAttentionLabel(count: number): string {
	return count === 1 ? localize('spaces.attentionOne', "1 Space needs attention") : localize('spaces.attentionMany', "{0} Spaces need attention", count);
}

function getAriaLabel(space: ISpace | undefined, attentionCount: number): string {
	const label = getSpaceLabel(space);

	return attentionCount > 0
		? localize({ key: 'spaces.ariaLabelAttention', comment: ['{0} is the label of the current Space, {1} says how many Spaces need attention'] }, "{0}, {1}", label, getAttentionLabel(attentionCount))
		: label;
}

//#endregion

//#region Title bar

/** The Spaces picker in the title bar: the current Space and whether other Spaces need attention. */
class SpacesTitleBarWidget extends BaseActionViewItem {

	private labelElement: HTMLElement | undefined;
	private attentionElement: HTMLElement | undefined;
	private hover: IManagedHover | undefined;

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions | undefined,
		@ISpacesService private readonly spacesService: ISpacesService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IHoverService private readonly hoverService: IHoverService
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);

		container.classList.add('spaces-titlebar-widget');
		container.setAttribute('role', 'button');
		this.hover = this._register(this.hoverService.setupManagedHover(this.options.hoverDelegate ?? getDefaultHoverDelegate('element'), container, localize('spaces.titleBarHover', "Switch Space")));

		append(container, $(`span.spaces-titlebar-widget-icon${ThemeIcon.asCSSSelector(Codicon.windowCompact)}`, { 'aria-hidden': 'true' }));
		this.labelElement = append(container, $('span.spaces-titlebar-widget-label'));
		this.attentionElement = append(container, $(`span.spaces-titlebar-widget-attention${ThemeIcon.asCSSSelector(Codicon.reportQuestion)}`, { 'aria-hidden': 'true' }));
		append(container, $(`span.spaces-titlebar-widget-chevron${ThemeIcon.asCSSSelector(Codicon.chevronDownCompact)}`, { 'aria-hidden': 'true' }));

		this.update(undefined);
		this._register(this.spacesService.onDidChangeSpaces(snapshot => this.update(snapshot)));
		this.refresh();
	}

	private async refresh(): Promise<void> {
		try {
			this.update(await this.spacesService.getSpaces());
		} catch (error) {
			onUnexpectedError(error);
		}
	}

	private update(snapshot: ISpacesSnapshot | undefined): void {
		if (!this.labelElement || !this.attentionElement || !this.element) {
			return;
		}

		const space = getSpaceOfWindow(snapshot?.spaces ?? [], this.nativeHostService.windowId);
		const attentionCount = getAttentionCount(snapshot);
		this.labelElement.textContent = getSpaceLabel(space);
		this.attentionElement.style.display = attentionCount > 0 ? '' : 'none';
		this.element.setAttribute('aria-label', getAriaLabel(space, attentionCount));
		this.hover?.update(attentionCount > 0
			? localize({ key: 'spaces.titleBarHoverAttention', comment: ['{0} says how many Spaces need attention'] }, "Switch Space ({0})", getAttentionLabel(attentionCount))
			: localize('spaces.titleBarHover', "Switch Space"));
	}
}

/** Renders the title bar picker action as `SpacesTitleBarWidget`. */
class SpacesTitleBarContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.spaces.titleBar';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService
	) {
		super();

		this._register(actionViewItemService.register(MenuId.TitleBarAdjacentCenter, SpacesCommandId.TitleBarPicker, (action, options) => {
			return instantiationService.createInstance(SpacesTitleBarWidget, action, options);
		}, undefined));
	}
}

// Before the title bar renders: registering the factory later does not update the toolbar
registerWorkbenchContribution2(SpacesTitleBarContribution.ID, SpacesTitleBarContribution, WorkbenchPhase.BlockRestore);

//#endregion

//#region Status bar, announcements and dialog guard

/**
 * The status bar entry while the title bar is hidden, screen reader announcements, and the
 * guard that shows or marks this window's Space when it shows a dialog while hidden.
 */
export class SpacesStatusContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.spaces.status';

	private readonly statusEntry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private readonly enablementListeners = this._register(new MutableDisposable<DisposableStore>());

	private snapshot: ISpacesSnapshot | undefined;
	private shutdownRequested = false;

	/** `undefined` until the first snapshot, which is not announced. */
	private lastAttentionCount: number | undefined;

	constructor(
		@ISpacesService private readonly spacesService: ISpacesService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IDialogService private readonly dialogService: IDialogService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService
	) {
		super();

		this.updateEnablement();
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(SPACES_ENABLED_SETTING)) {
				this.updateEnablement();
			}
		}));
	}

	private updateEnablement(): void {
		if (!this.configurationService.getValue<boolean>(SPACES_ENABLED_SETTING)) {
			this.enablementListeners.clear();
			this.statusEntry.clear();
			this.snapshot = undefined;
			this.lastAttentionCount = undefined;
			return;
		}

		if (this.enablementListeners.value) {
			return;
		}

		const store = this.enablementListeners.value = new DisposableStore();

		store.add(this.spacesService.onDidChangeSpaces(snapshot => this.updateStatus(snapshot)));
		this.refresh(store);
		store.add(this.layoutService.onDidChangePartVisibility(e => {
			if (e.partId === Parts.TITLEBAR_PART && this.snapshot) {
				this.updateStatus(this.snapshot);
			}
		}));

		store.add(this.lifecycleService.onBeforeShutdown(() => this.shutdownRequested = true));
		store.add(this.lifecycleService.onShutdownVeto(() => {
			this.shutdownRequested = false;

			// A cancelled quit must not leave only hidden windows. Asked after the veto reached the main process.
			queueMicrotask(() => this.spacesService.revealCurrentSpaceIfNoneActive().catch(onUnexpectedError));
		}));

		// After dispatch: a shutdown participant that registered earlier can show a dialog while `onBeforeShutdown` fires
		store.add(this.dialogService.onWillShowDialog(() => queueMicrotask(() => this.onWillShowDialog())));
	}

	private async refresh(store: DisposableStore): Promise<void> {
		try {
			const snapshot = await this.spacesService.getSpaces();
			if (this.enablementListeners.value === store) {
				this.updateStatus(snapshot); // not after the setting was turned off, or off and on again
			}
		} catch (error) {
			onUnexpectedError(error);
		}
	}

	/** A dialog in a hidden Space is invisible: show the Space when it is asked to shut down, otherwise mark it. */
	private onWillShowDialog(): void {
		if (getSpaceOfWindow(this.snapshot?.spaces ?? [], this.nativeHostService.windowId)?.state !== 'inactive') {
			return;
		}

		if (this.shutdownRequested) {
			this.spacesService.revealCurrentSpace().catch(onUnexpectedError);
		} else {
			this.spacesService.requestAttention().catch(onUnexpectedError);
		}
	}

	private updateStatus(snapshot: ISpacesSnapshot): void {
		if (!this.enablementListeners.value) {
			return;
		}

		const previous = getSpaceOfWindow(this.snapshot?.spaces ?? [], this.nativeHostService.windowId);
		this.snapshot = snapshot;

		const current = getSpaceOfWindow(snapshot.spaces, this.nativeHostService.windowId);
		const attentionCount = getAttentionCount(snapshot);

		if (previous?.state !== 'inactive' && current?.state === 'inactive' && this.dialogService.hasDialog) {
			this.spacesService.requestAttention().catch(onUnexpectedError); // a dialog that is open already, also before the first snapshot
		}

		// Screen readers learn about Spaces that start to need attention from the visible Space
		if (this.lastAttentionCount !== undefined && attentionCount > this.lastAttentionCount && current?.state === 'active') {
			status(getAttentionLabel(attentionCount));
		}
		this.lastAttentionCount = attentionCount;

		// The status bar entry stands in for the title bar widget while the title bar is hidden
		if (this.layoutService.isVisible(Parts.TITLEBAR_PART, mainWindow)) {
			this.statusEntry.clear();
			return;
		}

		const label = escapeIcons(getSpaceLabel(current));
		const text = attentionCount > 0
			? `$(${Codicon.window.id}) ${label} $(${Codicon.reportQuestion.id}) ${attentionCount}`
			: `$(${Codicon.window.id}) ${label}`;
		const tooltip = [
			current
				? localize('spaces.statusTooltip', "Space {0} of {1}", snapshot.spaces.indexOf(current) + 1, snapshot.spaces.length)
				: localize('spaces.statusTooltipNone', "Open a folder as a new Space to switch between workspaces in this window."),
			...(attentionCount > 0 ? [getAttentionLabel(attentionCount)] : [])
		].join('\n');
		const entry = {
			name: localize('spaces.statusName', "Spaces"),
			text,
			ariaLabel: getAriaLabel(current, attentionCount),
			tooltip,
			command: SpacesCommandId.SwitchSpace
		};

		if (this.statusEntry.value) {
			this.statusEntry.value.update(entry);
		} else {
			// Left of the folder location (10000.1) and source control (10000) entries
			this.statusEntry.value = this.statusbarService.addEntry(entry, 'status.workbench.spaces', StatusbarAlignment.LEFT, 10000.2);
		}
	}
}

registerWorkbenchContribution2(SpacesStatusContribution.ID, SpacesStatusContribution, WorkbenchPhase.AfterRestored);

//#endregion
