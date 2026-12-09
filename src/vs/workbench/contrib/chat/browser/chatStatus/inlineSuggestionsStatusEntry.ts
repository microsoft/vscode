/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/inlineSuggestionsStatus.css';
import { $ as h, disposableWindowInterval, getWindow } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { getCodeEditor, isCompositeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { IInlineCompletionsService } from '../../../../../editor/browser/services/inlineCompletionsService.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { isCompletionsEnabled } from '../../../../../editor/common/services/completionsEnablement.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import product from '../../../../../platform/product/common/product.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ChatEntitlement, IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment, ToggleTooltipCommand } from '../../../../services/statusbar/browser/statusbar.js';
import { ChatConfiguration } from '../../common/constants.js';
import { INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID, INLINE_SUGGESTIONS_STATUS_ENTRY_IDS, isAccountsPanelEnabled, isNewUser } from './chatStatus.js';
import { ChatStatusDashboard, IChatStatusDashboardOptions } from './chatStatusDashboard.js';

// Prototype-only: there is no slashed keyboard-tab-above codicon yet, so media/inlineSuggestionsStatus.css draws it
const INLINE_SUGGESTIONS_OFF_ICON = 'keyboard-tab-above-slash';

/**
 * The status bar renders this inside the inline suggestions item, so its parent is the item, like the anchor
 * of the Copilot status bar entry.
 */
const itemAnchor = h('span');

/** The inline suggestions item while it is on screen in `targetWindow`, to anchor UI to it. */
export function getInlineSuggestionsStatusBarItem(targetWindow: Window): HTMLElement | undefined {
	const item = itemAnchor.parentElement;
	return item?.isConnected && item.getClientRects().length > 0 && getWindow(item) === targetWindow ? item : undefined;
}

/**
 * Opens the panel of inline suggestions on their status bar item in `targetWindow`, the same way as clicking
 * the item does. Returns whether the item was on screen there to open it from.
 */
export function openInlineSuggestionsPanel(hoverService: IHoverService, targetWindow: Window): boolean {
	const item = getInlineSuggestionsStatusBarItem(targetWindow);
	if (!item) {
		return false;
	}
	hoverService.showManagedHover(item);
	return true;
}

/** Whether inline suggestions show in the active file: `off` for its language or everywhere, or `snoozed` for a while. */
export type InlineSuggestionsState = 'on' | 'off' | 'snoozed';

export function getInlineSuggestionsState(configurationService: IConfigurationService, languageId: string | undefined, snoozed: boolean): InlineSuggestionsState {
	if (!isCompletionsEnabled(configurationService, languageId)) {
		return 'off';
	}
	return snoozed ? 'snoozed' : 'on';
}

/**
 * The icon of inline suggestions, by its codicon id: the Tab key with text continuing into it, as in the
 * gutter of next edit suggestions, and slashed while they are off for the active file.
 */
export function getInlineSuggestionsIcon(state: InlineSuggestionsState): string {
	return state === 'off' ? INLINE_SUGGESTIONS_OFF_ICON : Codicon.keyboardTabAbove.id;
}

/** The inline suggestions item shows once Copilot is set up, while its plan and usage live in the Accounts panel. */
export function isInlineSuggestionsEntryVisible(accountsPanelEnabled: boolean, chatEntitlementService: IChatEntitlementService): boolean {
	const { sentiment, entitlement } = chatEntitlementService;
	if (!accountsPanelEnabled || sentiment.hidden || sentiment.disabled || sentiment.untrusted) {
		return false;
	}
	return !isNewUser(chatEntitlementService) && entitlement !== ChatEntitlement.Unknown;
}

/** The inline suggestion settings, then Session Sync and the Codebase Semantic Index, without the plan. */
export function getInlineSuggestionsDashboardOptions(): IChatStatusDashboardOptions {
	return {
		disableUsage: true,
		disableSetup: true,
		disableQuickSettingsCollapsible: true,
		title: localize('inlineSuggestionsTitle', "Inline Suggestions"),
		contributedEntryFilter: entry => INLINE_SUGGESTIONS_STATUS_ENTRY_IDS.has(entry.id),
	};
}

/**
 * The status bar item of inline suggestions while {@link ChatConfiguration.AccountsPanel} moves Copilot's
 * plan and usage out of the Copilot status bar item. Its icon is slashed while inline suggestions are
 * off for the active file, and its hover holds the inline suggestion settings, Session Sync and the
 * Codebase Semantic Index. While the setting is off, it only waits for the setting.
 */
export class InlineSuggestionsStatusBarEntry extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.inlineSuggestionsStatusBarEntry';

	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());
	private readonly listeners = this._register(new MutableDisposable<DisposableStore>());
	private readonly dashboardTooltip: IStatusbarEntry['tooltip'];

	constructor(
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IEditorService private readonly editorService: IEditorService,
		@IInlineCompletionsService private readonly completionsService: IInlineCompletionsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
	) {
		super();

		this.dashboardTooltip = {
			element: (token: CancellationToken) => {
				const store = new DisposableStore();
				store.add(token.onCancellationRequested(() => store.dispose()));
				const element = ChatStatusDashboard.instantiateInContents(this.instantiationService, store, getInlineSuggestionsDashboardOptions());

				// Like the Copilot status entry, while hover disposal is not guaranteed when its element is removed, see #257923
				store.add(disposableWindowInterval(mainWindow, () => {
					if (!element.isConnected) {
						store.dispose();
					}
				}, 2000));

				return element;
			}
		};

		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatConfiguration.AccountsPanel)) {
				this.update();
			}
		}));
		this.update();
	}

	private registerListeners(): DisposableStore {
		const store = new DisposableStore();
		store.add(this.chatEntitlementService.onDidChangeSentiment(() => this.update()));
		store.add(this.chatEntitlementService.onDidChangeEntitlement(() => this.update()));
		store.add(this.completionsService.onDidChangeIsSnoozing(() => this.update()));
		store.add(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(product.defaultChatAgent?.completionsEnablementSetting)) {
				this.update();
			}
		}));

		// The icon follows the language of the active editor, which is the active cell in a notebook
		const languageListener = store.add(new MutableDisposable());
		const cellListener = store.add(new MutableDisposable());
		const followActiveCodeEditor = () => {
			languageListener.value = getCodeEditor(this.editorService.activeTextEditorControl)?.onDidChangeModelLanguage(() => this.update());
		};
		const followActiveEditor = () => {
			const control = this.editorService.activeEditorPane?.getControl();
			cellListener.value = isCompositeEditor(control) ? control.onDidChangeActiveEditor(() => {
				followActiveCodeEditor();
				this.update();
			}) : undefined;
			followActiveCodeEditor();
		};
		store.add(this.editorService.onDidActiveEditorChange(() => {
			followActiveEditor();
			this.update();
		}));
		followActiveEditor();

		return store;
	}

	private update(): void {
		const enabled = isAccountsPanelEnabled(this.configurationService);
		if (!enabled) {
			this.listeners.clear();
		} else if (!this.listeners.value) {
			this.listeners.value = this.registerListeners();
		}

		if (!isInlineSuggestionsEntryVisible(enabled, this.chatEntitlementService)) {
			this.entry.clear();
			return;
		}

		const props = this.getEntryProps();
		if (this.entry.value) {
			this.entry.value.update(props);
		} else {
			// Where the Copilot status bar item is, which goes away while this item shows
			this.entry.value = this.statusbarService.addEntry(props, INLINE_SUGGESTIONS_STATUS_BAR_ENTRY_ID, StatusbarAlignment.RIGHT, { location: { id: 'status.editor.mode', priority: 100.1 }, alignment: StatusbarAlignment.RIGHT });
		}
	}

	private getEntryProps(): IStatusbarEntry {
		const languageId = this.editorService.activeTextEditorLanguageId;
		const state = getInlineSuggestionsState(this.configurationService, languageId, this.completionsService.isSnoozing());

		let ariaLabel: string;
		switch (state) {
			case 'off':
				ariaLabel = languageId && isCompletionsEnabled(this.configurationService)
					? localize('inlineSuggestionsOffForLanguage', "Inline suggestions disabled for {0}", this.languageService.getLanguageName(languageId) ?? languageId)
					: localize('inlineSuggestionsOff', "Inline suggestions disabled");
				break;
			case 'snoozed':
				ariaLabel = localize('inlineSuggestionsSnoozed', "Inline suggestions snoozed");
				break;
			default:
				ariaLabel = localize('inlineSuggestionsOn', "Inline suggestions");
		}

		return {
			name: localize('inlineSuggestionsStatus', "Inline Suggestions"),
			text: `$(${getInlineSuggestionsIcon(state)})`,
			ariaLabel,
			command: ToggleTooltipCommand,
			showInAllWindows: true,
			content: itemAnchor,
			tooltip: this.dashboardTooltip,
		};
	}
}
