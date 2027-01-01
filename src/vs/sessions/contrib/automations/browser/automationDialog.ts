/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { raceCancellationError, raceTimeout } from '../../../../base/common/async.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Button, IButton, unthemedButtonStyles } from '../../../../base/browser/ui/button/button.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { Switch } from '../../../../base/browser/ui/toggle/switch.js';
import { Radio } from '../../../../base/browser/ui/radio/radio.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { ISelectBoxDelegate, ISelectBoxOptions, ISelectOptionItem, SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { IAction } from '../../../../base/common/actions.js';
import { cancelOnDispose, CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { getErrorMessage, isCancellationError, onUnexpectedError } from '../../../../base/common/errors.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derived, IObservable, IReader, observableSignalFromEvent, observableValue, transaction, waitForState } from '../../../../base/common/observable.js';
import { extUriIgnorePathCase, getComparisonKey, isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { isStringArray } from '../../../../base/common/types.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorOptions } from '../../../../editor/common/config/editorOptions.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { SuggestController } from '../../../../editor/contrib/suggest/browser/suggestController.js';
import { Context as SuggestContext } from '../../../../editor/contrib/suggest/browser/suggest.js';
import { State as SuggestState } from '../../../../editor/contrib/suggest/browser/suggestModel.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ActionListItemKind, IActionListItem, IActionListOptions } from '../../../../platform/actionWidget/browser/actionList.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { isAutomationAfterDate, isAutomationAfterDateExpired } from '../../../../platform/agentHost/common/automationDisableConditions.js';
import { AutomationDisableConditionKind, type AutomationAfterDateCondition } from '../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { HoverStyle } from '../../../../base/browser/ui/hover/hover.js';
import { createInstantHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IQuickInputService, IQuickTreeItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultSelectBoxStyles, getInputBoxStyle } from '../../../../platform/theme/browser/defaultStyles.js';
import { asCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { selectBorder } from '../../../../platform/theme/common/colors/inputColors.js';
import { hasNativeContextMenu } from '../../../../platform/window/common/window.js';
import { IResolvedFolderWorkspace, IWorkspacePickerItem, WorkspacePicker } from '../../../../workbench/contrib/sessions/browser/chat/sessionWorkspacePicker.js';
import { BranchPicker, IBranchPickerBranch, NEW_WORKTREE_LABEL } from '../../../../workbench/contrib/sessions/browser/chat/branchPicker.js';
import { MobileSessionTypePicker } from '../../../../workbench/contrib/sessions/browser/chat/mobile/mobileSessionTypePicker.js';
import { isMobilePickerSheetTarget } from '../../../../workbench/contrib/sessions/browser/mobile/mobilePickerSheet.js';
import { GITHUB_REMOTE_FILE_SCHEME, ISession, ISessionWorkspaceBrowseAction, SESSION_WORKSPACE_GROUP_LOCAL } from '../../../../workbench/services/sessions/common/session.js';
import { DEFAULT_SESSION_WORKSPACE_ICON } from '../../../../workbench/services/sessions/common/sessionWorkspaceAppearance.js';
import { AutomationInterval, AutomationTarget, IAutomationDescriptor } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationToolCatalog, IAutomationCustomizationChoice, IAutomationProviderConfiguration, IAutomationService, IAutomationTool } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { automationScheduleToUTC, DAYS_OF_WEEK, getAutomationCronValidationError } from '../../../../workbench/contrib/chat/common/automations/schedule.js';
import { describeAutomationCron } from '../../../../platform/agentHost/common/automationCron.js';
import { automationTriggerFamily, AutomationTriggerFamily } from '../../../../workbench/contrib/chat/common/automations/automationTriggers.js';
import { CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';
import { SessionType } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { AgentSessionTarget } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessions.js';
import { IChatWidget, ISessionTypePickerDelegate } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatInputPart, IChatInputPartOptions, IChatInputStyles } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ChatInputPickerResponsiveLayout, IChatInputPickerResponsiveLayoutItem } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPickerResponsiveLayout.js';
import { settingsTextInputBackground, settingsTextInputBorder, settingsTextInputForeground } from '../../../../workbench/contrib/preferences/common/settingsEditorColorRegistry.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { AutomationIsolationModel, normalizeAutomationBranchNames } from '../common/isolationGroupModel.js';
import { IProviderSessionType, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAutomationSessionConfiguration, IFolderBranchInfo } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { showMobileWorkspacePickerSheet, shouldUseMobileWorkspacePickerSheet } from '../../../../workbench/contrib/sessions/browser/chat/mobile/mobileWorkspacePickerSheet.js';
import { AutomationInputCompletions } from './automationInputCompletions.js';
import { AutomationTriggerEditor, IAutomationTriggerFormState } from './automationTriggerEditor.js';
import { AutomationCronInput } from './automationCronInput.js';
import { AUTOMATIONS_MODAL_SETTING } from './automationsEditorInput.js';
import { NewChatModelPickerService, INewChatModelPickerService } from '../../../../workbench/contrib/sessions/browser/chat/newChatModelPicker.js';
import { createNewSessionControlToolbar } from '../../../../workbench/contrib/sessions/browser/chat/newSessionConfigToolbars.js';
import { ISessionModelSelection, SessionModelSelection } from '../../../../workbench/contrib/sessions/browser/chat/sessionModelSelection.js';
import { createSessionHostServices, getMainWindowHost, ISessionHostService, SessionHost, SessionHostKind } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { setHostSessionContextKeys } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionUsesCombinedConfigPickerContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentsWindowMenus } from '../../../browser/agentsWindowMenus.js';
import { pickDateTime, pickDateTimeAtAnchor } from '../../../../workbench/contrib/sessions/browser/scheduledChatTimePicker.js';
import { isPhoneLayout } from '../../../../workbench/browser/parts/sessions/mobileLayout.js';

const $ = DOM.$;

const automationNameInputBoxStyles = getInputBoxStyle({
	inputBackground: settingsTextInputBackground,
	inputForeground: settingsTextInputForeground,
	inputBorder: settingsTextInputBorder,
});

const INTERVALS: { readonly value: AutomationInterval; readonly label: string }[] = [
	{ value: 'manual', label: localize('automation.interval.manual', "Manual") },
	{ value: 'hourly', label: localize('automation.interval.hourly', "Hourly") },
	{ value: 'daily', label: localize('automation.interval.daily', "Daily") },
	{ value: 'weekdays', label: localize('automation.interval.weekdays', "Weekdays") },
	{ value: 'weekly', label: localize('automation.interval.weekly', "Weekly") },
	{ value: 'cron', label: localize('automation.interval.cron', "Cron") },
];

// Picker popups mount outside the dialog, so allow their focus targets through its focus trap.
export function isAutomationDialogPopupTarget(relatedTarget: HTMLElement): boolean {
	return isMobilePickerSheetTarget(relatedTarget) || !!relatedTarget.closest(
		'.context-view, .quick-input-widget, .monaco-menu-container, .monaco-hover, .monaco-hover-content, .suggest-widget'
	);
}

export function shouldPassThroughAutomationDialogCommand(commandId: string, target: HTMLElement): boolean {
	return commandId === 'acceptSelectedSuggestion'
		|| ((commandId === 'undo' || commandId === 'redo') && DOM.isEditableElement(target));
}

export async function canSelectAutomationWorkspace(
	folderUri: URI,
	preferredProviderId: string | undefined,
	sessionsManagementService: ISessionsManagementService,
	workspaceTrustRequestService: IWorkspaceTrustRequestService,
): Promise<boolean> {
	const resolved = sessionsManagementService.resolveWorkspace(folderUri, preferredProviderId);
	if (!resolved) {
		return false;
	}
	if (!resolved.workspace.requiresWorkspaceTrust) {
		return true;
	}
	return !!await workspaceTrustRequestService.requestResourcesTrust({
		uri: folderUri,
		message: localize('automation.form.trustFolderMessage', "An agent session will be able to read files, run commands, and make changes in this folder."),
		remoteHostLabel: sessionsManagementService.getRemoteHostLabel(resolved.workspace, resolved.providerId),
	});
}

interface IAutomationDialogKeyboardNavigation extends IDisposable {
	focusFirst(): void;
}

/**
 * Orders Tab through the Automations form and lets owned popups handle Escape first. A dialog keeps focus within the
 * form. Inline, with `isInScope`, the form is part of its surface, so Tab past its first or last control continues
 * in the surface's order.
 */
export function registerAutomationDialogKeyboardNavigation(
	targetWindow: Window & typeof globalThis,
	getFocusableElements: () => readonly HTMLElement[],
	isPopupTarget: (target: HTMLElement) => boolean,
	acceptPromptSuggestion: () => boolean = () => false,
	cancelInputPopup: () => boolean = () => false,
	isInScope?: (target: HTMLElement) => boolean,
): IAutomationDialogKeyboardNavigation {
	const store = new DisposableStore();
	let suppressPopupEscapeKeyUp = false;

	const visibleFocusableElements = (): readonly HTMLElement[] => getFocusableElements().filter(element => {
		if (!element.isConnected || element.tabIndex < 0 || element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') {
			return false;
		}
		for (let current: HTMLElement | null = element; current; current = current.parentElement) {
			if (current.hidden || current.hasAttribute('inert') || current.getAttribute('aria-hidden') === 'true') {
				return false;
			}
			const style = targetWindow.getComputedStyle(current);
			if (style.display === 'none' || style.visibility === 'hidden') {
				return false;
			}
		}
		return true;
	});

	store.add(DOM.addDisposableListener(targetWindow, DOM.EventType.KEY_DOWN, (event: KeyboardEvent) => {
		const target = event.target;
		const isPopup = target instanceof targetWindow.HTMLElement && isPopupTarget(target);
		if (isInScope && !isPopup && !(target instanceof targetWindow.HTMLElement && isInScope(target))) {
			return;
		}
		// Keep ownership of the Escape press when the popup closes and key repeat targets the form.
		if (event.key === 'Escape' && !event.repeat) {
			const inputPopupCancelled = !isPopup && !event.altKey && !event.ctrlKey && !event.metaKey && cancelInputPopup();
			suppressPopupEscapeKeyUp = isPopup || inputPopupCancelled;
			if (inputPopupCancelled) {
				event.preventDefault();
				event.stopImmediatePropagation();
				return;
			}
		}
		if (isPopup) {
			return;
		}
		if (event.key !== 'Tab') {
			return;
		}
		if (!event.shiftKey && acceptPromptSuggestion()) {
			event.preventDefault();
			event.stopImmediatePropagation();
			return;
		}

		const focusableElements = visibleFocusableElements();
		if (focusableElements.length === 0) {
			return;
		}
		const activeElement = targetWindow.document.activeElement;
		let focusedIndex = focusableElements.findIndex(element => element === activeElement);
		if (focusedIndex < 0) {
			focusedIndex = focusableElements.findIndex(element => !!activeElement && element.contains(activeElement));
		}
		if (focusedIndex < 0) {
			focusedIndex = event.shiftKey ? 0 : -1;
		}
		const nextIndex = event.shiftKey ? focusedIndex - 1 : focusedIndex + 1;
		if (isInScope && (nextIndex < 0 || nextIndex >= focusableElements.length)) {
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
		focusableElements[(nextIndex + focusableElements.length) % focusableElements.length].focus();
	}, true));

	store.add(DOM.addDisposableListener(targetWindow, DOM.EventType.KEY_UP, (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			if (suppressPopupEscapeKeyUp) {
				event.stopImmediatePropagation();
			}
			suppressPopupEscapeKeyUp = false;
		}
	}, true));

	return {
		focusFirst: () => visibleFocusableElements()[0]?.focus(),
		dispose: () => store.dispose(),
	};
}

export interface IFormState extends IAutomationTriggerFormState {
	name: string;
	ownership?: 'user' | 'repository';
	interval: AutomationInterval;
	cronExpression?: string;
	cronTimeZone?: string;
	hour: number;
	minute: number;
	day: number;
	isQuickChat: boolean;
	folderUri: URI | undefined;
	providerId: string | undefined;
	sessionTypeId: string | undefined;
	isolationMode: string | undefined;
	branch: string | undefined;
	readonly enabled: boolean;
	endDate?: string;
	continueSession?: boolean;
	timeZone?: 'UTC';
	timezoneOffset?: number;
	resolvedFolderUri?: URI;
	targetDisabledReason?: string;
	targetPending?: { readonly message: string };
	triggerExternalResource?: URI;
}

export interface IValidationState {
	endDateError?: string;
	scheduleError?: string;
	cronError?: string;
	nameError: string | undefined;
	promptError: string | undefined;
	folderError: string | undefined;
	sessionTypeError: string | undefined;
	branchError: string | undefined;
}

export function getAutomationDialogProviders(automationService: IAutomationService, existing: IAutomationDescriptor | undefined): IObservable<readonly string[]> {
	return derived(reader => {
		if (existing === undefined) {
			return automationService.availableProviders.read(reader).map(provider => provider.id);
		}
		automationService.automations.read(reader);
		automationService.catalogueState.read(reader);
		const providerId = existing.target.providerId;
		if (providerId === undefined || !automationService.canUpdateAutomation(existing.id)) {
			return [];
		}
		return [providerId];
	});
}

export function buildAutomationDisableConditions(endDate: string | undefined): AutomationAfterDateCondition[] {
	return endDate === undefined ? [] : [{ kind: AutomationDisableConditionKind.AfterDate, date: endDate }];
}

export function getAutomationEndDateError(endDate: string | undefined, initial: string | undefined): string | undefined {
	if (endDate === undefined) {
		return undefined;
	}
	if (!isAutomationAfterDate(endDate)) {
		return localize('automation.form.invalidEndDate', "The saved end date is invalid. In Advanced Settings, change or clear End date.");
	}
	return endDate !== initial && Date.parse(endDate) <= Date.now()
		? localize('automation.form.futureEndDate', "The end date has passed. In Advanced Settings, change or clear End date.")
		: undefined;
}

/**
 * Presentation choices that a workbench entry makes for the Automations form
 * and its fields. Every field is optional; omitting one keeps the default presentation.
 */
export interface IAutomationFormPresentation {
	/** Creates the trigger, time, and day selects. Defaults to the themed {@link SelectBox}. */
	readonly createScheduleSelect?: (options: ISelectOptionItem[], selected: number, ariaLabel: string) => ISelectBoxDelegate;
	/** Shows a visible label above the prompt editor. */
	readonly showPromptLabel?: boolean;
	/** Shows the platform's scroll indicator when the form scrolls. Defaults to the VS Code scrollbar. */
	readonly nativeScrollbar?: boolean;
}

interface IRenderFormHandle {
	readonly getPrompt: () => string;
	readonly getSessionConfiguration: (token: CancellationToken) => Promise<AutomationSessionConfigurationCapture>;
	readonly getBranch: () => string | undefined;
	readonly waitForAutomationSessionSync: (token: CancellationToken) => Promise<void>;
	readonly setSaving: (saving: boolean, committing?: boolean) => void;
	readonly setOwnership: (ownership: IFormState['ownership']) => void;
	readonly getCustomizationIds: () => readonly string[] | undefined;
	readonly waitForCustomizationChoices: (token: CancellationToken) => Promise<void>;
	readonly showTargetValidationError: (message: string | undefined) => void;
	/** Returns the reason Create is blocked, with the id of the element showing it. */
	readonly getSaveBlockedReason: (targetMessage: string | undefined, scheduleMessage: string | undefined) => { readonly message: string; readonly elementId: string } | undefined;
	readonly showScheduleValidationError: (message: string | undefined) => void;
	readonly showSaveError: (message: string | undefined) => void;
	readonly focusSaveError: () => void;
	readonly getFocusableElements: () => readonly HTMLElement[];
	readonly acceptPromptSuggestion: () => boolean;
	readonly cancelInputPopup: () => boolean;
	readonly refreshDisableConditionsWarning: () => void;
}

export type AutomationDialogMessageSource = 'immutableSettings' | 'repositoryWarning' | 'targetValidation' | 'scheduleValidation' | 'toolCatalogError' | 'customizationsError' | 'operationError' | 'saveError';

export interface IAutomationDialogMessage {
	readonly severity: 'info' | 'warning' | 'error';
	readonly text: string;
	readonly action?: {
		readonly label: string;
		readonly run: () => void;
	};
}

export type AutomationSessionDraftTarget =
	| { readonly kind: 'workspace'; readonly folderUri: URI; readonly providerId: string | undefined; readonly sessionTypeId: string; readonly sessionConfiguration?: IAutomationSessionConfiguration }
	| { readonly kind: 'quickChat'; readonly providerId: string; readonly sessionTypeId: string; readonly sessionConfiguration?: IAutomationSessionConfiguration };

type AutomationSessionDraftService = Pick<
	ISessionsManagementService,
	'automationSession' | 'createAutomationSession' | 'createAutomationQuickChat' | 'discardAutomationSession' | 'getAutomationSessionConfiguration' | 'supportsAutomationSessionConfiguration' | 'isNewSessionTargetAvailable' | 'isQuickChatTargetAvailable'
>;

export type AutomationSessionConfigurationCapture =
	| { readonly kind: 'captured'; readonly configuration: IAutomationSessionConfiguration }
	| { readonly kind: 'preserved'; readonly configuration: IAutomationSessionConfiguration | undefined }
	| { readonly kind: 'failed'; readonly error: unknown };

const AUTOMATION_CONFIGURATION_CAPTURE_TIMEOUT_MS = 5_000;
const AUTOMATION_CONFIGURATION_RETARGET_CAPTURE_TIMEOUT_MS = 1_000;
const CLOUD_CONNECT_TIMEOUT_MS = 15_000;

export class AutomationSessionDraftSynchronizer extends Disposable {
	readonly availability = observableValue<'idle' | 'pending' | 'available' | 'unavailable'>(this, 'idle');
	private readonly configurationsByTarget = new Map<string, IAutomationSessionConfiguration>();
	private requestedTarget: AutomationSessionDraftTarget | undefined;
	private appliedTarget: AutomationSessionDraftTarget | undefined;
	private appliedConfiguration: IAutomationSessionConfiguration | undefined;
	private session: ISession | undefined;
	private generation = 0;
	private syncScheduled = false;
	private syncInProgress = false;
	private syncPromise = Promise.resolve();
	private disposed = false;
	private synchronizationError: unknown | undefined;

	constructor(
		private readonly sessionsManagementService: AutomationSessionDraftService,
		private readonly canSelectWorkspace: (folderUri: URI, preferredProviderId: string | undefined) => Promise<boolean>,
		private readonly onError: (error: unknown) => void,
		private readonly configurationCaptureTimeoutMs = AUTOMATION_CONFIGURATION_CAPTURE_TIMEOUT_MS,
		private readonly retargetConfigurationCaptureTimeoutMs = AUTOMATION_CONFIGURATION_RETARGET_CAPTURE_TIMEOUT_MS,
	) {
		super();
	}

	update(target: AutomationSessionDraftTarget | undefined): void {
		if (this.targetsEqual(this.requestedTarget, target)
			&& (!target || this.syncScheduled || this.syncInProgress || !!this.session && this.sessionsManagementService.automationSession.get()?.sessionId === this.session.sessionId)) {
			return;
		}
		if (target?.sessionConfiguration) {
			const key = this.targetKey(target);
			if (!this.configurationsByTarget.has(key)) {
				this.configurationsByTarget.set(key, target.sessionConfiguration);
			}
		}
		this.requestedTarget = target;
		this.generation++;
		this.synchronizationError = undefined;
		this.availability.set(target ? 'pending' : 'idle', undefined);
		this.scheduleSync();
	}

	async waitForSync(token: CancellationToken = CancellationToken.None): Promise<void> {
		let pendingSync: Promise<void>;
		do {
			pendingSync = this.syncPromise;
			await raceCancellationError(pendingSync, token);
		} while (pendingSync !== this.syncPromise);
	}

	async getSessionConfiguration(token: CancellationToken = CancellationToken.None): Promise<AutomationSessionConfigurationCapture> {
		const deadline = Date.now() + this.configurationCaptureTimeoutMs;
		while (!this.disposed) {
			const synchronized = await this.waitForResultBeforeDeadline(this.waitForSync(token), deadline, token);
			if (!synchronized) {
				return this.captureFailed(new Error(`Timed out after ${this.configurationCaptureTimeoutMs}ms while synchronizing the Automation session configuration.`));
			}
			const generation = this.generation;
			const session = this.session;
			const target = this.requestedTarget;
			if (!session || !target) {
				if (this.synchronizationError) {
					return { kind: 'failed', error: this.synchronizationError };
				}
				return { kind: 'preserved', configuration: this.configurationForTarget(target) };
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				return this.captureFailed(new Error(`Timed out after ${this.configurationCaptureTimeoutMs}ms while capturing the Automation session configuration.`));
			}
			const captured = await this.captureSessionConfiguration(session, target, remaining, token);
			if (generation !== this.generation || session !== this.session) {
				continue;
			}
			return captured;
		}
		return { kind: 'preserved', configuration: this.configurationForTarget(this.requestedTarget) };
	}

	private scheduleSync(): void {
		this.syncScheduled = true;
		if (this.syncInProgress) {
			return;
		}
		this.syncInProgress = true;
		this.syncPromise = (async () => {
			try {
				while (this.syncScheduled && !this.disposed) {
					this.syncScheduled = false;
					await this.sync(this.generation);
				}
			} finally {
				this.syncInProgress = false;
			}
		})();
	}

	private async sync(generation: number): Promise<void> {
		const target = this.requestedTarget;
		if (!target) {
			this.discardSession();
			this.availability.set('idle', undefined);
			return;
		}
		if (this.matchesAppliedTarget(target)) {
			this.availability.set('available', undefined);
			return;
		}
		try {
			if (target.kind === 'workspace' && !await this.canSelectWorkspace(target.folderUri, target.providerId)) {
				if (generation === this.generation) {
					this.discardSession();
					this.availability.set('unavailable', undefined);
				}
				return;
			}
			if (this.disposed || generation !== this.generation) {
				return;
			}
			if (this.session && this.appliedTarget) {
				await this.captureSessionConfiguration(this.session, this.appliedTarget, this.retargetConfigurationCaptureTimeoutMs);
				if (this.disposed || generation !== this.generation) {
					return;
				}
			}
			const targetAvailable = target.kind === 'quickChat'
				? this.sessionsManagementService.isQuickChatTargetAvailable({
					providerId: target.providerId,
					sessionTypeId: target.sessionTypeId,
				})
				: this.sessionsManagementService.isNewSessionTargetAvailable(target.folderUri, {
					providerId: target.providerId,
					sessionTypeId: target.sessionTypeId,
				});
			if (!targetAvailable) {
				this.discardSession();
				this.availability.set('unavailable', undefined);
				return;
			}
			const sessionConfiguration = this.configurationForTarget(target);
			this.session = target.kind === 'quickChat'
				? this.sessionsManagementService.createAutomationQuickChat({
					providerId: target.providerId,
					sessionTypeId: target.sessionTypeId,
					sessionTemplate: sessionConfiguration?.sessionTemplate,
					automationConfiguration: sessionConfiguration,
				})
				: this.sessionsManagementService.createAutomationSession(target.folderUri, {
					providerId: target.providerId,
					sessionTypeId: target.sessionTypeId,
					sessionTemplate: sessionConfiguration?.sessionTemplate,
					automationConfiguration: sessionConfiguration,
				});
			this.appliedTarget = target;
			this.appliedConfiguration = sessionConfiguration;
			this.availability.set(this.sessionsManagementService.supportsAutomationSessionConfiguration(this.session) ? 'available' : 'unavailable', undefined);
		} catch (error) {
			if (!this.disposed && generation === this.generation) {
				this.synchronizationError = error;
				this.discardSession();
				this.availability.set('unavailable', undefined);
				this.onError(error);
			}
		}
	}

	private matchesAppliedTarget(target: AutomationSessionDraftTarget): boolean {
		if (!this.session
			|| !this.appliedTarget
			|| this.sessionsManagementService.automationSession.get()?.sessionId !== this.session.sessionId
			|| this.appliedTarget.kind !== target.kind
			|| this.appliedTarget.providerId !== target.providerId
			|| this.appliedTarget.sessionTypeId !== target.sessionTypeId
			|| this.appliedConfiguration !== this.configurationForTarget(target)) {
			return false;
		}
		return target.kind === 'quickChat'
			|| (this.appliedTarget.kind === 'workspace' && isEqual(this.appliedTarget.folderUri, target.folderUri));
	}

	private discardSession(): void {
		if (this.session) {
			this.sessionsManagementService.discardAutomationSession(this.session);
		}
		this.session = undefined;
		this.appliedTarget = undefined;
		this.appliedConfiguration = undefined;
	}

	private async captureSessionConfiguration(session: ISession, target: AutomationSessionDraftTarget, timeoutMs: number, token: CancellationToken = CancellationToken.None): Promise<AutomationSessionConfigurationCapture> {
		try {
			const result = await raceTimeout(
				raceCancellationError(this.sessionsManagementService.getAutomationSessionConfiguration(session).then(configuration => ({ configuration })), token),
				timeoutMs,
			);
			if (!result) {
				throw new Error(`Timed out after ${timeoutMs}ms while capturing Automation session configuration.`);
			}
			if (result.configuration === null) {
				return { kind: 'preserved', configuration: this.configurationForTarget(target) };
			}
			if (result.configuration === undefined) {
				throw new Error('The Automation session draft was replaced before its configuration could be captured.');
			}
			this.configurationsByTarget.set(this.targetKey(target), result.configuration);
			return { kind: 'captured', configuration: result.configuration };
		} catch (error) {
			if (token.isCancellationRequested) {
				throw error;
			}
			return this.captureFailed(error);
		}
	}

	private captureFailed(error: unknown): AutomationSessionConfigurationCapture {
		this.onError(error);
		return { kind: 'failed', error };
	}

	private async waitForResultBeforeDeadline(promise: Promise<void>, deadline: number, token: CancellationToken): Promise<boolean> {
		const remaining = deadline - Date.now();
		if (remaining <= 0) {
			return false;
		}
		return await raceTimeout(raceCancellationError(promise.then(() => true), token), remaining) ?? false;
	}

	private configurationForTarget(target: AutomationSessionDraftTarget | undefined): IAutomationSessionConfiguration | undefined {
		return target ? this.configurationsByTarget.get(this.targetKey(target)) ?? target.sessionConfiguration : undefined;
	}

	private targetsEqual(first: AutomationSessionDraftTarget | undefined, second: AutomationSessionDraftTarget | undefined): boolean {
		if (first === second) {
			return true;
		}
		if (!first || !second || first.kind !== second.kind || first.providerId !== second.providerId || first.sessionTypeId !== second.sessionTypeId || first.sessionConfiguration !== second.sessionConfiguration) {
			return false;
		}
		return first.kind === 'quickChat' || (second.kind === 'workspace' && isEqual(first.folderUri, second.folderUri));
	}

	private targetKey(target: AutomationSessionDraftTarget): string {
		return target.kind === 'quickChat'
			? `quickChat:${target.providerId}:${target.sessionTypeId}`
			: `workspace:${target.folderUri.toString()}:${target.providerId ?? ''}:${target.sessionTypeId}`;
	}

	override dispose(): void {
		this.disposed = true;
		this.generation++;
		this.discardSession();
		super.dispose();
	}
}

const AUTOMATIONS_HARNESS_CHIP_ACTION_ID = 'workbench.action.chat.renderAutomationsHarnessChip';
const AUTOMATIONS_WORKSPACE_PICKER_ACTION_ID = 'workbench.action.chat.renderAutomationsWorkspacePicker';
const AUTOMATIONS_ISOLATION_GROUP_ACTION_ID = 'workbench.action.chat.renderAutomationsIsolationGroup';

type BranchLoadState = 'noFolder' | 'loading' | 'noRepository' | 'ready' | 'empty' | 'error';

function setAutomationControlVisible(container: HTMLElement, visible: boolean): void {
	container.style.display = visible ? '' : 'none';
	if (visible) {
		container.removeAttribute('aria-hidden');
	} else {
		container.setAttribute('aria-hidden', 'true');
	}
}

function getAutomationToolbarResponsiveItems(toolbar: MenuWorkbenchToolBar, options: { readonly canShrink?: boolean } = {}): IChatInputPickerResponsiveLayoutItem[] {
	const items: IChatInputPickerResponsiveLayoutItem[] = [];
	for (let index = 0; index < toolbar.getItemsLength(); index++) {
		const element = toolbar.getItemElement(index);
		const action = toolbar.getItemAction(index);
		if (!element || !action) {
			continue;
		}
		items.push({
			element,
			canShrink: options.canShrink ?? true,
			isCompact: () => element.classList.contains('compact-picker'),
			setCompact: compact => {
				element.classList.toggle('compact-picker', compact);
			},
		});
	}
	return items;
}

export class AutomationIsolationGroupActionViewItem extends BaseActionViewItem {
	private readonly renderDisposables = this._register(new DisposableStore());
	private readonly branchRequest = this._register(new MutableDisposable<CancellationTokenSource>());
	private branchRequestId = 0;
	private lastBranchResolutionKey: string | undefined;
	private readonly branchPicker: BranchPicker;
	private branchLoadState: BranchLoadState = 'noFolder';
	private branches: readonly string[] = [];
	private detachedCommit: string | undefined;
	private worktreeCapabilityResolved = false;
	private container: HTMLElement | undefined;
	private visibleFromInput = true;

	constructor(
		action: IAction,
		private readonly state: IFormState,
		private readonly isolationModel: AutomationIsolationModel,
		private readonly workspaceFolder: IObservable<URI | undefined>,
		private readonly onDidChangeTarget: Event<void>,
		private readonly revalidate: () => void,
		options: IBaseActionViewItemOptions | undefined,
		private readonly visible: IObservable<boolean> | undefined,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@ILogService private readonly pickerLogService: ILogService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(undefined, action, options);
		this.branchPicker = this._register(instantiationService.createInstance(BranchPicker, {
			user: 'automationBranchPicker',
			hoverDelegate: options?.hoverDelegate,
			slotClassName: 'automation-form-branch-picker-slot',
			triggerClassName: 'automation-form-branch-slot',
			labelClassName: 'automation-form-branch-name',
			descriptionClassName: 'automation-form-branch-description',
			keepDisabledFocusable: true,
			renderDisabledAsStatic: true,
			ariaLive: 'polite',
			onSelectBranch: branch => {
				this.isolationModel.selectBranch(branch);
				this.renderBranchControl();
			},
			onRetry: () => {
				void this.reloadRepository(this.isolationModel.folderUri);
			},
			isolation: {
				label: NEW_WORKTREE_LABEL,
				ariaLabel: localize('automation.form.isolation.checkboxAriaLabel', "Worktree isolation"),
				onToggle: checked => {
					this.isolationModel.selectIsolationMode(checked ? 'worktree' : 'workspace');
					this.renderBranchControl();
				},
			},
		}));
	}

	override render(container: HTMLElement): void {
		this.renderDisposables.clear();
		this.cancelBranchRequest();
		DOM.clearNode(container);
		container.style.marginLeft = 'auto';
		this.container = container;
		const visible = this.visible;
		if (visible) {
			this.renderDisposables.add(autorun(reader => {
				this.visibleFromInput = visible.read(reader);
				this.updateVisibility();
			}));
		}

		const isolationGroup = DOM.append(container, $('span.automation-form-isolation-group'));
		this.branchPicker.render(isolationGroup);

		this.refreshTargetCapability();
		this.renderBranchControl();
		this.renderDisposables.add(autorun(reader => {
			const folderUri = this.workspaceFolder.read(reader);
			this.refreshTargetCapability();
			void this.reloadRepository(folderUri);
		}));
		const handleTargetChange = () => {
			this.refreshTargetCapability();
			const folderUri = this.isolationModel.folderUri;
			if (this.getBranchResolutionKey(folderUri) !== this.lastBranchResolutionKey) {
				void this.reloadRepository(folderUri);
				return;
			}
			this.renderBranchControl();
		};
		this.renderDisposables.add(this.onDidChangeTarget(handleTargetChange));
		this.renderDisposables.add(this.sessionsManagementService.onDidChangeSessionTypes(handleTargetChange));
		this.renderDisposables.add({
			dispose: () => {
				this.cancelBranchRequest();
			}
		});
	}

	showPicker(anchor: HTMLElement): void {
		this.branchPicker.showPicker(anchor);
	}

	/** Worktree and branch pickers only apply to Git repositories, so hide them once the folder is known not to be one. */
	private updateVisibility(): void {
		if (this.container) {
			setAutomationControlVisible(this.container, this.visibleFromInput && this.branchLoadState !== 'noRepository');
		}
	}

	private getResolvedTarget(folderUri: URI | undefined): IProviderSessionType | undefined {
		const sessionTypeId = this.state.sessionTypeId;
		if (!folderUri || !sessionTypeId) {
			return undefined;
		}
		return this.sessionsManagementService.getSessionTypesForFolder(folderUri).find(candidate =>
			candidate.sessionType.id === sessionTypeId
			&& (this.state.providerId === undefined || candidate.providerId === this.state.providerId)
		);
	}

	private getBranchResolutionOptions(folderUri: URI): { readonly providerId?: string; readonly sessionTypeId?: string } {
		const target = this.getResolvedTarget(folderUri);
		return {
			providerId: target?.providerId ?? this.state.providerId,
			sessionTypeId: target?.sessionType.id ?? this.state.sessionTypeId,
		};
	}

	private getBranchResolutionKey(folderUri: URI | undefined): string | undefined {
		if (!folderUri) {
			return undefined;
		}
		const folderKey = folderUri.toString();
		if (!this.worktreeCapabilityResolved) {
			return `pending:${folderKey}`;
		}
		const options = this.getBranchResolutionOptions(folderUri);
		const canUseProvider = this.sessionsManagementService.canResolveFolderBranches?.(folderUri, options)
			?? (this.sessionsManagementService.resolveFolderBranches !== undefined);
		if (canUseProvider) {
			return `provider:${options.providerId ?? ''}:${options.sessionTypeId ?? ''}:${folderKey}`;
		}
		return `unsupported:${folderKey}`;
	}

	private refreshTargetCapability(): void {
		const sessionType = this.getResolvedTarget(this.isolationModel.folderUri)?.sessionType;
		if (!sessionType) {
			this.worktreeCapabilityResolved = false;
			this.isolationModel.setSupportsWorktreeConfiguration(false);
			return;
		}
		this.worktreeCapabilityResolved = true;
		const supportsWorktreeConfiguration = sessionType.supportsWorktreeConfiguration === true;
		this.isolationModel.setSupportsWorktreeConfiguration(supportsWorktreeConfiguration);
		if (!supportsWorktreeConfiguration && this.isolationModel.isolationMode === 'worktree') {
			this.isolationModel.selectIsolationMode('workspace');
		}
	}

	private renderBranchControl(): void {
		const presentation = this.getBranchPresentation();
		const canOpen = this.canOpenBranchPicker();
		const selectedBranch = this.isolationModel.selectedBranch ?? this.isolationModel.headBranch;
		const branches: IBranchPickerBranch[] = this.branches.map(branch => ({
			name: branch,
			selected: branch === selectedBranch,
		}));
		if (selectedBranch && !this.branches.includes(selectedBranch)) {
			branches.unshift({
				name: selectedBranch,
				selected: true,
				unavailable: true,
			});
		}
		const worktreeUnavailableReason = this.getWorktreeUnavailableReason();
		const isolationState: 'enabled' | 'disabled' | 'hidden' =
			worktreeUnavailableReason === undefined ? 'enabled' : 'disabled';

		this.branchPicker.update({
			label: presentation.label,
			branches,
			status: this.branchLoadState === 'loading'
				? 'loading'
				: this.branchLoadState === 'error'
					? 'error'
					: this.branchLoadState === 'ready'
						? 'ready'
						: 'empty',
			canOpen,
			disabledReason: presentation.reason,
			missing: presentation.missing,
			showChevron: this.isolationModel.branchPickerAvailable || this.branchLoadState === 'error',
			isolation: {
				checked: this.isolationModel.isolationMode === 'worktree',
				state: isolationState,
				disabledReason: worktreeUnavailableReason,
			},
		});
		this.updateVisibility();
		this.revalidate();
	}

	private getBranchPresentation(): { readonly label: string; readonly reason: string; readonly missing: boolean } {
		const displayBranch = this.isolationModel.displayBranch;
		if (!this.isolationModel.folderUri) {
			return {
				label: localize('automation.form.branch.unknown', "—"),
				reason: localize('automation.form.branch.noFolderReason', "Select a folder to determine its Git branch."),
				missing: true,
			};
		}
		if (!this.worktreeCapabilityResolved) {
			return {
				label: displayBranch ?? localize('automation.form.branch.unknown', "—"),
				reason: localize('automation.form.branch.capabilityLoadingReason', "Session capabilities are loading."),
				missing: !displayBranch,
			};
		}
		if (!this.isolationModel.supportsWorktreeConfiguration) {
			return {
				label: displayBranch ?? localize('automation.form.branch.unknown', "—"),
				reason: localize('automation.form.branch.unsupportedReason', "The selected session type does not support Worktree branch configuration."),
				missing: !displayBranch,
			};
		}
		if (this.branchLoadState === 'error') {
			return {
				label: displayBranch ?? localize('automation.form.branch.loadError', "Unable to load branches"),
				reason: localize('automation.form.branch.loadErrorReason', "Open the branch picker to retry loading local branches."),
				missing: !displayBranch,
			};
		}
		if (this.isolationModel.isolationMode !== 'worktree') {
			return {
				label: displayBranch ?? this.detachedCommit ?? localize('automation.form.branch.unknown', "—"),
				reason: localize('automation.form.branch.folderModeReason', "Select Worktree to choose a branch."),
				missing: !displayBranch && !this.detachedCommit,
			};
		}
		switch (this.branchLoadState) {
			case 'loading':
				return {
					label: displayBranch ?? localize('automation.form.branch.loading', "Loading branches…"),
					reason: localize('automation.form.branch.loadingReason', "Local branches are loading."),
					missing: !displayBranch,
				};
			case 'noRepository':
				return {
					label: displayBranch ?? localize('automation.form.branch.noRepo', "no git repo"),
					reason: localize('automation.form.branch.noRepoReason', "No Git repository was found for the selected folder."),
					missing: !displayBranch,
				};
			case 'empty':
				return {
					label: displayBranch ?? localize('automation.form.branch.noBranches', "No local branches"),
					reason: localize('automation.form.branch.noBranchesReason', "No local branches were found in this repository."),
					missing: !displayBranch,
				};
			case 'ready':
				return {
					label: displayBranch ?? localize('automation.form.branch.select', "Select branch"),
					reason: localize('automation.form.branch.chooseReason', "Choose the local branch to use as the Worktree base."),
					missing: !displayBranch,
				};
			case 'noFolder':
				return {
					label: localize('automation.form.branch.unknown', "—"),
					reason: localize('automation.form.branch.noFolderReason', "Select a folder to determine its Git branch."),
					missing: true,
				};
		}
	}

	private canOpenBranchPicker(): boolean {
		if (this.branchLoadState === 'error') {
			return !!this.isolationModel.folderUri && this.worktreeCapabilityResolved && this.isolationModel.supportsWorktreeConfiguration;
		}
		return this.isolationModel.branchPickerAvailable
			&& this.branchLoadState !== 'noFolder'
			&& this.branchLoadState !== 'noRepository'
			&& this.branchLoadState !== 'loading';
	}

	private getWorktreeUnavailableReason(): string | undefined {
		if (!this.isolationModel.folderUri) {
			return localize('automation.form.isolation.worktreeNoFolder', "Select a folder to use Worktree isolation.");
		}
		if (!this.worktreeCapabilityResolved) {
			return localize('automation.form.branch.capabilityLoadingReason', "Session capabilities are loading.");
		}
		if (!this.isolationModel.supportsWorktreeConfiguration) {
			return localize('automation.form.isolation.worktreeUnavailable', "Not supported by the selected session type");
		}
		if (this.isolationModel.selectedBranch) {
			return undefined;
		}
		switch (this.branchLoadState) {
			case 'loading':
				return localize('automation.form.branch.loadingReason', "Local branches are loading.");
			case 'noRepository':
				return localize('automation.form.branch.noRepoReason', "No Git repository was found for the selected folder.");
			case 'error':
				return localize('automation.form.branch.loadErrorReason', "Open the branch picker to retry loading local branches.");
			case 'empty':
				return localize('automation.form.branch.noBranchesReason', "No local branches were found in this repository.");
			case 'ready':
				return this.branches.length > 0
					? undefined
					: localize('automation.form.branch.noBranchesReason', "No local branches were found in this repository.");
			case 'noFolder':
				return localize('automation.form.isolation.worktreeNoFolder', "Select a folder to use Worktree isolation.");
		}
	}

	private cancelBranchRequest(): void {
		this.branchRequest.value?.cancel();
		this.branchRequest.clear();
	}

	private applyHead(headBranch: string | undefined, detachedCommit: string | undefined): void {
		if (headBranch) {
			this.detachedCommit = undefined;
			this.isolationModel.setHeadBranch(headBranch);
		} else if (detachedCommit) {
			this.detachedCommit = localize('automation.form.branch.detached', "({0})", detachedCommit.slice(0, 7));
			this.isolationModel.setHeadBranch(undefined);
		} else {
			this.detachedCommit = undefined;
			this.isolationModel.setHeadBranch(undefined);
		}
	}

	private setNoRepository(): void {
		this.branchLoadState = 'noRepository';
		this.isolationModel.setHeadBranch(undefined);
		if (this.isolationModel.isolationMode === 'worktree') {
			this.isolationModel.selectIsolationMode('workspace');
		}
		this.renderBranchControl();
	}

	private async reloadRepository(folder: URI | undefined): Promise<void> {
		const requestId = ++this.branchRequestId;
		this.cancelBranchRequest();
		this.lastBranchResolutionKey = this.getBranchResolutionKey(folder);
		this.branches = [];
		this.detachedCommit = undefined;
		this.isolationModel.setHeadBranch(undefined);
		if (!folder) {
			this.branchLoadState = 'noFolder';
			this.renderBranchControl();
			return;
		}
		this.branchLoadState = 'loading';
		this.renderBranchControl();
		if (!this.worktreeCapabilityResolved) {
			return;
		}
		const cts = new CancellationTokenSource();
		this.branchRequest.value = cts;
		try {
			const targetOptions = this.getBranchResolutionOptions(folder);
			let providerResult: IFolderBranchInfo | undefined;
			if (this.sessionsManagementService.resolveFolderBranches) {
				try {
					providerResult = await this.sessionsManagementService.resolveFolderBranches(folder, targetOptions, cts.token);
				} catch (error) {
					if (requestId !== this.branchRequestId || cts.token.isCancellationRequested || isCancellationError(error)) {
						return;
					}
					this.pickerLogService.error('[AutomationDialog] Failed to load Git branches from sessions provider.', error);
					this.branchLoadState = 'error';
					this.renderBranchControl();
					return;
				}
				if (requestId !== this.branchRequestId || cts.token.isCancellationRequested) {
					return;
				}
			}
			if (!providerResult || !providerResult.isRepository) {
				this.setNoRepository();
				return;
			}
			this.applyHead(providerResult.headBranch, providerResult.detachedCommit);
			this.branches = normalizeAutomationBranchNames(providerResult.branches);
			this.branchLoadState = this.branches.length > 0 ? 'ready' : 'empty';
			this.renderBranchControl();
		} finally {
			if (this.branchRequest.value === cts) {
				this.branchRequest.clear();
			}
		}
	}
}

/** Renders a dialog-owned picker into the target toolbar without taking ownership of it. */
class AutomationPickerActionViewItem extends BaseActionViewItem {
	private readonly visibilityWatch = this._register(new MutableDisposable<IDisposable>());

	constructor(
		action: IAction,
		private readonly renderPicker: (container: HTMLElement) => void,
		private readonly visible: IObservable<boolean> | undefined,
		options?: IBaseActionViewItemOptions,
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		DOM.clearNode(container);
		this.renderPicker(container);
		const visible = this.visible;
		this.visibilityWatch.value = visible ? autorun(reader => {
			setAutomationControlVisible(container, visible.read(reader));
		}) : undefined;
	}
}

registerAction2(class OpenAutomationsHarnessChipAction extends Action2 {
	constructor() {
		super({
			id: AUTOMATIONS_HARNESS_CHIP_ACTION_ID,
			title: localize2('automation.form.harnessChip.action', "Automations Harness Chip"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: AgentsWindowMenus.AutomationsDialogTargetToolbar,
				group: 'navigation',
				order: -1,
				when: ChatContextKeys.inAutomationsDialog,
			}],
		});
	}

	override async run(): Promise<void> { /* handled by action view item */ }
});

registerAction2(class OpenAutomationsWorkspacePickerAction extends Action2 {
	constructor() {
		super({
			id: AUTOMATIONS_WORKSPACE_PICKER_ACTION_ID,
			title: localize2('automation.form.workspacePicker.action', "Automations Workspace Picker"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: AgentsWindowMenus.AutomationsDialogTargetToolbar,
				group: 'navigation',
				order: -2,
				when: ChatContextKeys.inAutomationsDialog,
			}],
		});
	}

	override async run(): Promise<void> { /* handled by action view item */ }
});

registerAction2(class OpenAutomationsIsolationGroupAction extends Action2 {
	constructor() {
		super({
			id: AUTOMATIONS_ISOLATION_GROUP_ACTION_ID,
			title: localize2('automation.form.isolationGroup.action', "Automations Isolation Group"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: AgentsWindowMenus.AutomationsDialogTargetToolbar,
				group: 'navigation',
				order: 2,
				when: ChatContextKeys.inAutomationsDialog,
			}],
		});
	}

	override async run(): Promise<void> { /* handled by action view item */ }
});

export function renderForm(
	form: HTMLElement,
	state: IFormState,
	disposables: DisposableStore,
	validation: IValidationState,
	revalidate: () => void,
	instantiationService: IInstantiationService,
	contextKeyService: IContextKeyService,
	contextViewService: IContextViewService,
	configurationService: IConfigurationService,
	layoutService: IWorkbenchLayoutService,
	logService: ILogService,
	sessionsManagementService: ISessionsManagementService,
	workspaceTrustRequestService: IWorkspaceTrustRequestService,
	initialPrompt: string,
	initialTarget: AutomationTarget | undefined,
	initialSessionConfiguration: IAutomationSessionConfiguration | undefined,
	allowedProviders: IObservable<readonly string[]>,
	getProviderConfiguration: (providerId: string | undefined) => IAutomationProviderConfiguration | undefined = () => undefined,
	isEdit = false,
	customizations?: { readonly service: IAutomationService; readonly hoverService: IHoverService; readonly existingId?: string },
	notifyError: (error: Error) => void = onUnexpectedError,
	quickInputService?: IQuickInputService,
	setRepositoryWarningVisible: (visible: boolean) => void = () => { },
	setDialogMessage: (source: AutomationDialogMessageSource, message: IAutomationDialogMessage | undefined) => void = () => { },
	focusDialogMessage: () => void = () => { },
	inputEditorOptions?: IChatInputPartOptions['inputEditorOptions'],
	presentation: IAutomationFormPresentation = {},
): IRenderFormHandle {
	let reloadCustomizations: () => void = () => { };
	const validateForm = revalidate;
	revalidate = () => {
		reloadCustomizations();
		validateForm();
	};
	const formContent = DOM.append(form, $('.automation-form-content'));
	const nameRow = DOM.append(formContent, $('.automation-form-row'));
	DOM.append(nameRow, $('span.automation-form-label', undefined, localize('automation.form.name', "Name")));
	const nameInputContainer = DOM.append(nameRow, $('.automation-form-input-host'));
	const nameInput = disposables.add(new InputBox(nameInputContainer, contextViewService, {
		inputBoxStyles: automationNameInputBoxStyles,
		placeholder: localize('automation.form.namePlaceholder', "e.g. Morning standup notes"),
		ariaLabel: localize('automation.form.name', "Name"),
	}));
	nameInput.value = state.name;
	disposables.add(nameInput.onDidChange(value => {
		state.name = value;
		revalidate();
	}));

	// The dialog cancels key-up events, which suppresses a native button's Space activation.
	const activateOnSpace = (toggle: Switch) => disposables.add(DOM.addDisposableListener(toggle.domNode, DOM.EventType.KEY_DOWN, e => {
		if (new StandardKeyboardEvent(e).equals(KeyCode.Space)) {
			DOM.EventHelper.stop(e, true);
			toggle.domNode.click();
		}
	}));
	const runOptionsRow = DOM.append(formContent, $('.automation-run-options-row'));
	const cloudRow = DOM.append(runOptionsRow, $('.automation-cloud-row'));
	DOM.append(cloudRow, renderIcon(Codicon.cloud)).setAttribute('aria-hidden', 'true');
	const cloudLabel = DOM.append(cloudRow, $('span.automation-cloud-label', { id: 'automation-cloud-label' }, localize('automation.form.runInCloud', "Run in the Cloud")));
	const cloudSwitch = disposables.add(new Switch({ ariaLabel: cloudLabel.textContent! }));
	cloudSwitch.domNode.setAttribute('aria-labelledby', 'automation-cloud-label');
	activateOnSpace(cloudSwitch);
	DOM.append(cloudRow, cloudSwitch.domNode);
	if (!isEdit) {
		DOM.append(cloudRow, $('span.automation-cloud-preview', { id: 'automation-cloud-preview' }, localize('automation.form.cloudPreview', "Preview")));
		cloudSwitch.domNode.setAttribute('aria-describedby', 'automation-cloud-preview');
	}
	const loadingHoverLifecycleOptions = { groupId: generateUuid() };
	const cloudLoading = DOM.append(cloudRow, $('.automation-loading-spinner', {
		role: 'status',
		'aria-live': 'polite',
		'aria-atomic': 'true',
	}));
	const cloudLoadingIcon = DOM.append(cloudLoading, renderIcon(Codicon.loading));
	cloudLoadingIcon.classList.add('codicon-modifier-spin');
	DOM.hide(cloudLoading);
	let cloudLoadingMessage = '';
	if (customizations?.hoverService) {
		disposables.add(customizations.hoverService.setupDelayedHover(cloudLoading, () => ({
			content: cloudLoadingMessage,
			style: HoverStyle.Pointer,
		}), loadingHoverLifecycleOptions));
	}

	const continueSessionRow = DOM.append(runOptionsRow, $('.automation-continue-session-row'));
	DOM.append(continueSessionRow, renderIcon(Codicon.history)).setAttribute('aria-hidden', 'true');
	const continueSessionLabel = DOM.append(continueSessionRow, $('span.automation-cloud-label', { id: 'automation-continue-session-label' }, localize('automation.form.continueSession', "Same Chat")));
	const continueSessionDescription = localize('automation.form.continueSessionDescription', "Each run continues the previous run's chat instead of starting a new one.");
	const continueSessionSwitch = disposables.add(new Switch({ ariaLabel: continueSessionLabel.textContent!, title: continueSessionDescription }));
	continueSessionSwitch.domNode.setAttribute('aria-labelledby', 'automation-continue-session-label');
	activateOnSpace(continueSessionSwitch);
	disposables.add(continueSessionSwitch.onChange(checked => state.continueSession = checked));
	DOM.append(continueSessionRow, continueSessionSwitch.domNode);
	DOM.append(continueSessionRow, $('span.automation-visually-hidden', { id: 'automation-continue-session-description' }, continueSessionDescription));
	const continueSessionReason = DOM.append(continueSessionRow, $('span.automation-continue-session-reason', { id: 'automation-continue-session-reason' }, localize('automation.form.continueSessionCloud', "Not available in the cloud")));

	const sessionSection = DOM.append(formContent, $('.automation-session-section'));
	const scheduleRow = DOM.append(formContent, $('.automation-form-row.automation-form-schedule-row'));
	const scheduleSelectOptions: ISelectBoxOptions = {
		useCustomDrawn: !hasNativeContextMenu(configurationService),
		anchorPosition: AnchorPosition.ABOVE,
		maxVisibleOptions: 6,
	};
	const scheduleSelect = (options: ISelectOptionItem[], selected: number, ariaLabel: string) => disposables.add(presentation.createScheduleSelect?.(options, selected, ariaLabel)
		?? new SelectBox(options, selected, contextViewService, defaultSelectBoxStyles, { ...scheduleSelectOptions, ariaLabel }));

	const intervalGroup = DOM.append(scheduleRow, $('.automation-form-schedule-group'));
	DOM.append(intervalGroup, $('span.automation-form-label', undefined, localize('automation.form.trigger', "Trigger")));
	let intervals: { readonly value: AutomationInterval | AutomationTriggerFamily; readonly label: string }[] = INTERVALS;
	const intervalOptions: ISelectOptionItem[] = intervals.map(item => ({ text: item.label }));
	const intervalIndex = Math.max(0, INTERVALS.findIndex(item => item.value === state.interval));
	const intervalSelect = scheduleSelect(intervalOptions, intervalIndex, localize('automation.form.trigger', "Trigger"));
	const intervalSelectContainer = DOM.append(intervalGroup, $('.automation-form-schedule-select-container'));
	intervalSelect.render(intervalSelectContainer);

	const timeGroup = DOM.append(scheduleRow, $('.automation-form-schedule-group.automation-form-time-group'));
	const timeLabel = DOM.append(timeGroup, $('span.automation-form-label', undefined, localize('automation.form.time', "Time")));
	const timeOptions = buildTimeOptions(state.hour, state.minute);
	const initialTimeIndex = timeOptions.findIndex(option => option.hour === state.hour && option.minute === state.minute);
	const timeSelect = scheduleSelect(timeOptions.map(opt => ({ text: opt.label })), initialTimeIndex, localize('automation.form.time', "Time"));
	const timeSelectContainer = DOM.append(timeGroup, $('.automation-form-schedule-select-container.automation-form-time-select-container'));
	timeSelect.render(timeSelectContainer);
	disposables.add(timeSelect.onDidSelect(e => {
		const opt = timeOptions[e.index];
		state.hour = opt.hour;
		state.minute = opt.minute;
		revalidate();
	}));

	const dayGroup = DOM.append(scheduleRow, $('.automation-form-schedule-group.automation-form-day-group'));
	DOM.append(dayGroup, $('span.automation-form-label', undefined, localize('automation.form.day', "Day of week")));
	const dayOptions: ISelectOptionItem[] = DAYS_OF_WEEK.map(d => ({ text: d }));
	const daySelect = scheduleSelect(dayOptions, Math.min(Math.max(state.day, 0), DAYS_OF_WEEK.length - 1), localize('automation.form.day', "Day of week"));
	const daySelectContainer = DOM.append(dayGroup, $('.automation-form-schedule-select-container'));
	daySelect.render(daySelectContainer);
	disposables.add(daySelect.onDidSelect(e => {
		state.day = e.index;
		revalidate();
	}));
	const triggerContainer = DOM.append(formContent, $('.automation-trigger-editor'));
	const requiredTriggerFields = DOM.append(formContent, $('.automation-trigger-required-fields'));
	const eventGroup = DOM.append(scheduleRow, $('.automation-form-schedule-group.automation-form-event-group'));
	const triggerFields = $('.automation-trigger-fields');
	const scheduleError = DOM.append(formContent, $('span.automation-target-error.automation-visually-hidden'));
	scheduleError.id = 'automation-schedule-error';
	DOM.hide(scheduleError);
	const durationContent = $('.automation-duration-settings');
	const customizationSelection = disposables.add(new AutomationCustomizationSelection(
		formContent, customizations?.service, customizations?.hoverService, logService, customizations?.existingId, triggerFields, durationContent,
		setDialogMessage, () => configurationService.getValue<boolean>(AUTOMATIONS_MODAL_SETTING) === true,
	));

	const cronGroup = DOM.append(scheduleRow, $('.automation-form-schedule-group.automation-form-cron-group'));
	const cronTimeZone = state.cronTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
	const cronInput = disposables.add(instantiationService.createInstance(AutomationCronInput, cronGroup, state.cronExpression ?? '', cronTimeZone));
	const cronDescription = $('.automation-form-schedule-description', { role: 'status', 'aria-atomic': 'true' });
	scheduleRow.after(cronDescription);
	const updateCronDescription = () => {
		const expression = state.cronExpression ?? '';
		const description = state.interval === 'cron' && expression.trim() && !getAutomationCronValidationError(expression, cronTimeZone)
			? describeAutomationCron(expression)
			: '';
		cronDescription.textContent = description;
		DOM.setVisibility(!!description, cronDescription);
	};
	disposables.add(cronInput.onDidChange(value => {
		state.cronExpression = value;
		updateCronDescription();
		revalidate();
	}));
	const applyIntervalVisibility = () => {
		const showTime = state.interval === 'daily' || state.interval === 'weekdays' || state.interval === 'weekly';
		const showDay = state.interval === 'weekly';
		timeGroup.style.display = showTime ? '' : 'none';
		dayGroup.style.display = showDay ? '' : 'none';
		cronGroup.style.display = state.interval === 'cron' ? '' : 'none';
		scheduleRow.classList.toggle('has-cron', state.interval === 'cron');
		updateCronDescription();
	};
	const updateIntervalOptions = (cloud: boolean) => {
		intervals = INTERVALS.filter(item => !cloud || (item.value !== 'weekdays' && item.value !== 'cron'));
		if (cloud) {
			intervals = ['weekly', 'daily', 'hourly'].flatMap(value => INTERVALS.filter(item => item.value === value));
			const families = triggerEditor.families;
			intervals.push(
				...(families.includes('issue') ? [{ value: 'issue' as const, label: localize('automation.trigger.issue', "Issue") }] : []),
				...(families.includes('pullRequest') ? [{ value: 'pullRequest' as const, label: localize('automation.trigger.pr', "Pull Request") }] : []),
				...INTERVALS.filter(item => item.value === 'manual'),
			);
		}
		const selected = cloud && state.cloudTrigger ? automationTriggerFamily(state.cloudTrigger.triggers) ?? state.interval : state.interval;
		const unsupportedInterval = !intervals.some(item => item.value === selected);
		if (unsupportedInterval) {
			intervals = [{ value: selected, label: localize('automation.trigger.choose', "Choose a trigger") }, ...intervals];
		}
		intervalSelect.setOptions(intervals.map(item => ({
			text: item.label,
			isDisabled: unsupportedInterval && item.value === selected,
		})), Math.max(0, intervals.findIndex(item => item.value === selected)));
		applyIntervalVisibility();
	};
	applyIntervalVisibility();
	revalidate();
	disposables.add(intervalSelect.onDidSelect(e => {
		const value = intervals[e.index].value;
		if (value === 'issue' || value === 'pullRequest') {
			triggerEditor.selectFamily(value);
		} else {
			state.interval = value;
			triggerEditor.selectFamily(undefined);
		}
		updateIntervalOptions(getProviderConfiguration(state.providerId) !== undefined);
		revalidate();
	}));

	// The execution mode constrains the harness before workspace selection.
	const initialProviderConfiguration = getProviderConfiguration(state.providerId);
	const runInCloud = observableValue(form, initialProviderConfiguration !== undefined);
	// New automations keep an enabled cloud provider reachable before its catalogue is ready, so the switch can
	// offer to connect; saving stays gated on allowedProviders.
	const findCloudProvider = (reader: IReader | undefined) => allowedProviders.read(reader).find(id => getProviderConfiguration(id) !== undefined)
		?? (isEdit ? undefined : sessionsManagementService.getAllProviderSessionTypes()
			.find(type => getProviderConfiguration(type.providerId)?.sessionTypes.includes(type.sessionType.id))?.providerId);
	// Cloud stays selected if it becomes unavailable while the dialog is open; it never falls back to a local provider.
	const openCloudProvider = isEdit ? (initialProviderConfiguration ? state.providerId : undefined) : findCloudProvider(undefined);
	const cloudProvider = derived(reader => findCloudProvider(reader) ?? (runInCloud.read(reader) ? openCloudProvider : undefined));
	const cloudCreatable = () => allowedProviders.get().some(id => getProviderConfiguration(id) !== undefined);
	const cloudUnavailableMessage = () => isEdit
		? localize('automation.form.cloudUnavailableEdit', "Cloud automations are unavailable. Try again in a few moments.")
		: configurationService.getValue<boolean>(CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING) !== true
			? localize('automation.form.cloudDisabled', "Cloud automations are disabled. To create this automation, enable the {0} setting or turn off Run in the cloud.", CHAT_CLOUD_AUTOMATIONS_ENABLED_SETTING)
			: localize('automation.form.cloudUnavailableRetry', "Cloud automations are unavailable. Try again in a few moments, or turn off Run in the cloud.");
	// Provider configurations are not observable; the allowed providers change whenever the cloud gate does.
	const availableCloudConfiguration = derived(reader => {
		allowedProviders.read(reader);
		return getProviderConfiguration(cloudProvider.read(reader));
	});
	const cloudConfiguration = derived(reader => runInCloud.read(reader) ? availableCloudConfiguration.read(reader) : undefined);
	let eventModeActive = runInCloud.get() && !!state.cloudTrigger;
	const triggerEditor = disposables.add(instantiationService.createInstance(AutomationTriggerEditor,
		triggerContainer, eventGroup, requiredTriggerFields, triggerFields, state, isEdit ? state.cloudTrigger : undefined, state.triggerExternalResource, scheduleSelectOptions, () => {
			const eventMode = runInCloud.get() && !!state.cloudTrigger;
			const leftEventMode = eventModeActive && !eventMode;
			eventModeActive = eventMode;
			if (eventMode) {
				state.interval = 'custom';
			} else if (leftEventMode && state.interval === 'custom' && !state.triggerReadOnly) {
				state.interval = 'daily';
			}
			scheduleRow.style.display = eventMode && state.triggerReadOnly ? 'none' : '';
			customizationSelection.setAdditionalContentVisible(eventMode && !state.triggerReadOnly);
			updateIntervalOptions(runInCloud.get());
			revalidate();
		}, () => cloudConfiguration.get()?.loadTriggers?.()));
	// Shown whenever cloud automations are enabled, decided once so the switch never appears or disappears
	// while the dialog is open. Turning it on connects to the provider when it cannot create yet.
	const showCloudSwitch = isEdit ? initialProviderConfiguration !== undefined : cloudProvider.get() !== undefined;
	setAutomationControlVisible(cloudRow, showCloudSwitch);
	cloudSwitch.disabled = isEdit;
	disposables.add(autorun(reader => {
		cloudSwitch.checked = runInCloud.read(reader);
	}));
	const sessionConfigurationErrorMessage = observableValue<string | undefined>(form, undefined);
	let switchingTarget = false;
	let connectingCloud = false;
	// A cloud draft (for example a duplicated cloud automation) has no local target to restore.
	let localTarget = initialProviderConfiguration ? { ...state, folderUri: undefined, providerId: undefined, sessionTypeId: undefined } : { ...state };
	const isolationModel = new AutomationIsolationModel(state);
	disposables.add(autorun(reader => {
		const configuration = cloudConfiguration.read(reader);
		const catalog = configuration?.triggers?.read(reader);
		const target = configuration?.getWorkspaceTarget(isolationModel.folderUriObs.read(reader)).read(reader);
		if (catalog?.kind === 'loading') {
			configuration?.loadTriggers?.();
		}
		triggerEditor.update(catalog, configuration !== undefined && configuration.triggers !== undefined, target?.allowReadAccessTriggers);
	}));
	const workspaceControlsVisible = derived(reader => !runInCloud.read(reader) && !isolationModel.isQuickChatObs.read(reader) && isolationModel.folderUriObs.read(reader)?.scheme !== GITHUB_REMOTE_FILE_SCHEME && isolationModel.folderUriObs.read(reader) !== undefined);
	const sessionTypesChanged = observableSignalFromEvent(form, sessionsManagementService.onDidChangeSessionTypes);
	const sessionTypes = derived(reader => {
		sessionTypesChanged.read(reader);
		if (runInCloud.read(reader)) {
			return sessionsManagementService.getAllProviderSessionTypes().filter(type => type.providerId === cloudProvider.read(reader));
		}
		const folder = isolationModel.folderUriObs.read(reader);
		const quickChat = isolationModel.isQuickChatObs.read(reader);
		return quickChat ? sessionsManagementService.getQuickChatSessionTypes() : folder ? sessionsManagementService.getSessionTypesForFolder(folder) : [];
	});
	const pickerProviders = derived(reader => {
		const allowed = allowedProviders.read(reader);
		const cloud = cloudProvider.read(reader);
		return [...allowed, ...(cloud && !allowed.includes(cloud) ? [cloud] : [])]
			.filter(id => runInCloud.read(reader)
				? id === cloud
				: !getProviderConfiguration(id));
	});
	const sessionTypePicker = disposables.add(instantiationService.createInstance(MobileSessionTypePicker, constObservable<ISession | undefined>(undefined), {
		persistSelection: false,
		preserveUnavailableSelection: true,
		telemetrySource: 'AutomationSessionTypePicker',
		allowedProviders: pickerProviders,
		providerId: derived(reader => runInCloud.read(reader) ? cloudProvider.read(reader) : undefined),
		prepareSessionTypeSelection: () => workspacePicker.onWillSelectWorkspace(),
	}));
	sessionTypePicker.setQuickChatSource(isolationModel.isQuickChatObs);
	sessionTypePicker.setFolderSource(isolationModel.folderUriObs, {
		initialPick: state.sessionTypeId
			? { providerId: state.providerId, sessionTypeId: state.sessionTypeId }
			: undefined,
		preserveUnavailableInitialPick: true,
	});
	// The dialog has no session, so the input part reads the active session type from the picker via this delegate.
	const onDidChangeSessionType = disposables.add(new Emitter<AgentSessionTarget>());
	const onDidChangeSessionTarget = disposables.add(new Emitter<void>());
	const sessionTypeDelegate: ISessionTypePickerDelegate = {
		getActiveSessionProvider: () => sessionTypePicker.modelTargetChatSessionType.get(),
		onDidChangeActiveSessionProvider: onDidChangeSessionType.event,
	};
	const syncStateFromPicker = () => {
		if (switchingTarget) {
			return;
		}
		const pick = sessionTypePicker.selectedPick;
		state.providerId = pick?.providerId;
		state.sessionTypeId = pick?.sessionTypeId;
		const configuration = cloudConfiguration.get();
		const target = configuration?.getWorkspaceTarget(state.folderUri).get();
		const preservesExistingPublicTarget = isEdit && initialTarget?.kind === 'workspace'
			&& isEqual(state.folderUri, initialTarget.folderUri) && target?.isPrivateRepository === false;
		state.resolvedFolderUri = preservesExistingPublicTarget ? initialTarget.folderUri : target?.workspace;
		state.targetPending = target?.pending ? { message: target.disabledReason ?? localize('automation.form.checkingTarget', "Checking target availability...") } : undefined;
		state.targetDisabledReason = target?.pending || preservesExistingPublicTarget ? undefined : target?.disabledReason;
		state.timeZone = configuration?.timeZone;
		if (runInCloud.get()) {
			state.isolationMode = undefined;
			state.branch = undefined;
			if (configuration && isEdit && initialTarget?.kind === 'workspace' && target?.workspace && !isEqual(initialTarget.folderUri, target.workspace)) {
				state.targetDisabledReason = configuration.targetChangeDisabledReason;
			}
			if (!cloudCreatable()) {
				state.targetPending = undefined;
				state.targetDisabledReason = cloudUnavailableMessage();
			}
		}
		if (connectingCloud) {
			state.targetDisabledReason = undefined;
			state.targetPending = { message: localize('automation.form.connectingCloud', "Connecting to cloud automations...") };
		}
		onDidChangeSessionTarget.fire();
	};
	disposables.add(autorun(reader => {
		const modelTarget = sessionTypePicker.modelTargetChatSessionType.read(reader);
		if (modelTarget) {
			onDidChangeSessionType.fire(modelTarget);
		}
	}));
	// Seed state from the picker's initial default (edit: saved type; create: folder default).
	syncStateFromPicker();
	// Covers both explicit user picks and recomputes (e.g. an agent host
	// advertising its session types after the dialog opened), so the saved
	// automation always matches the chip the picker displays.

	const workspacePicker = disposables.add(instantiationService.createInstance(MobileAutomationsWorkspacePicker, {
		restoreFromSessions: false,
		canRestoreWorkspace: () => false,
		canSelectWorkspace: (folderUri, preferredProviderId) => folderUri.scheme === GITHUB_REMOTE_FILE_SCHEME
			? Promise.resolve(availableCloudConfiguration.get()?.getWorkspaceTarget(folderUri).get().workspace !== undefined)
			: canSelectAutomationWorkspace(folderUri, preferredProviderId, sessionsManagementService, workspaceTrustRequestService),
	}));
	workspacePicker.setTargetModel(isolationModel);
	workspacePicker.setLayoutService(layoutService);
	workspacePicker.setCloudConfiguration(availableCloudConfiguration);
	workspacePicker.setCloudMode(runInCloud);
	if (isEdit && initialProviderConfiguration) {
		workspacePicker.setDisabledReason(initialProviderConfiguration.targetChangeDisabledReason);
	}
	workspacePicker.onSelectionError = error => {
		logService.error('[AutomationDialog] Workspace selection failed.', error);
		notifyError(error);
	};

	const automationSessionDraftSynchronizer = disposables.add(new AutomationSessionDraftSynchronizer(
		sessionsManagementService,
		(folderUri, preferredProviderId) => canSelectAutomationWorkspace(folderUri, preferredProviderId, sessionsManagementService, workspaceTrustRequestService),
		error => logService.error('[AutomationDialog] Failed to synchronize the automation session draft.', error),
	));
	let resolvedInitialProviderId = initialTarget?.providerId;
	let resolvedInitialSessionTypeId = initialTarget?.sessionTypeId;
	const getInitialSessionConfiguration = (folderUri: URI | undefined, providerId: string | undefined, sessionTypeId: string, isQuickChat: boolean) => {
		if (!initialTarget || !initialSessionConfiguration || initialTarget.kind !== (isQuickChat ? 'quickChat' : 'workspace')) {
			return undefined;
		}
		if (initialTarget.kind === 'workspace' && (!folderUri || !isEqual(initialTarget.folderUri, folderUri))) {
			return undefined;
		}
		resolvedInitialProviderId ??= providerId;
		resolvedInitialSessionTypeId ??= sessionTypeId;
		if (resolvedInitialProviderId !== providerId || resolvedInitialSessionTypeId !== sessionTypeId) {
			return undefined;
		}
		return initialSessionConfiguration;
	};
	let lastDraftTargetDiagnostic: string | undefined;
	const updateAutomationSessionTarget = () => {
		// While connecting, the local draft must survive until the switch captures its configuration.
		if (switchingTarget || connectingCloud) {
			return;
		}
		const folderUri = runInCloud.get() ? state.resolvedFolderUri : isolationModel.folderUriObs.get();
		const pick = sessionTypePicker.selectedPick;
		const isQuickChat = isolationModel.isQuickChatObs.get();
		const diagnostic = JSON.stringify({
			providerId: pick?.providerId,
			sessionType: pick?.sessionTypeId,
			cloud: runInCloud.get(),
			quickChat: isQuickChat,
			hasWorkspace: !!folderUri,
			targetDisabled: !!state.targetDisabledReason,
			targetPending: !!state.targetPending,
			providerAllowed: pick?.providerId !== undefined && allowedProviders.get().includes(pick.providerId),
		});
		if (diagnostic !== lastDraftTargetDiagnostic) {
			lastDraftTargetDiagnostic = diagnostic;
			logService.trace('[AutomationDialog] Session draft target', diagnostic);
		}
		if (!pick || state.targetDisabledReason || state.targetPending || pick.providerId === undefined || !allowedProviders.get().includes(pick.providerId) || (!isQuickChat && !folderUri)) {
			automationSessionDraftSynchronizer.update(undefined);
			return;
		}
		if (isQuickChat) {
			const providerId = pick.providerId;
			if (providerId) {
				automationSessionDraftSynchronizer.update({
					kind: 'quickChat',
					providerId,
					sessionTypeId: pick.sessionTypeId,
					sessionConfiguration: getInitialSessionConfiguration(undefined, providerId, pick.sessionTypeId, true),
				});
			}
		} else if (folderUri) {
			automationSessionDraftSynchronizer.update({
				kind: 'workspace',
				folderUri,
				providerId: pick.providerId,
				sessionTypeId: pick.sessionTypeId,
				sessionConfiguration: getInitialSessionConfiguration(folderUri, pick.providerId, pick.sessionTypeId, false),
			});
		}
	};
	disposables.add(sessionTypePicker.onDidChangeSelectedPick(() => {
		syncStateFromPicker();
		updateAutomationSessionTarget();
		revalidate();
	}));
	disposables.add(sessionsManagementService.onDidChangeSessionTypes(() => {
		updateAutomationSessionTarget();
		revalidate();
	}));
	disposables.add(autorun(reader => {
		allowedProviders.read(reader);
		pickerProviders.read(reader);
		sessionTypes.read(reader);
		cloudConfiguration.read(reader)?.getWorkspaceTarget(isolationModel.folderUriObs.read(reader)).read(reader);
		syncStateFromPicker();
		updateAutomationSessionTarget();
		revalidate();
	}));

	if (state.folderUri) {
		workspacePicker.setSelectedWorkspace(state.folderUri, { fireEvent: false, persist: false });
	}

	const targetSwitchCancellation = cancelOnDispose(disposables);
	workspacePicker.onWillSelectWorkspace = async () => {
		if (switchingTarget) {
			return false;
		}
		sessionConfigurationErrorMessage.set(undefined, undefined);
		setDialogMessage('operationError', undefined);
		if (!runInCloud.get()) {
			localTarget = { ...state, branch: isolationModel.persistedBranch };
		}
		switchingTarget = true;
		// Making the form inert drops focus from whichever control started the capture.
		const focused = DOM.getActiveElement();
		formContent.toggleAttribute('inert', true);
		formContent.setAttribute('aria-busy', 'true');
		state.targetDisabledReason = undefined;
		state.targetPending = { message: localize('automation.form.switchingTarget', "Saving the current session configuration...") };
		revalidate();
		try {
			const capture = await automationSessionDraftSynchronizer.getSessionConfiguration(targetSwitchCancellation);
			if (capture.kind === 'failed') {
				throw capture.error;
			}
			return !disposables.isDisposed;
		} catch (error) {
			if (!isCancellationError(error) && !disposables.isDisposed) {
				logService.error('[AutomationDialog] Failed to capture the outgoing session configuration.', error);
				sessionConfigurationErrorMessage.set(getErrorMessage(error), undefined);
			}
			return false;
		} finally {
			switchingTarget = false;
			if (!disposables.isDisposed) {
				formContent.toggleAttribute('inert', false);
				formContent.setAttribute('aria-busy', 'false');
				if (DOM.isHTMLElement(focused) && formContent.contains(focused) && !DOM.isActiveElement(focused)) {
					focused.focus();
				}
				syncStateFromPicker();
				updateAutomationSessionTarget();
				revalidate();
			}
		}
	};
	const applyWorkspaceTarget = (uri: URI | undefined, restoreLocalTarget = false) => {
		if (switchingTarget) {
			return;
		}
		switchingTarget = true;
		transaction(() => {
			const currentPick = sessionTypePicker.selectedPick;
			isolationModel.setQuickChat(!uri && !runInCloud.get(), uri);
			const types = sessionTypes.get().filter(type => pickerProviders.get().includes(type.providerId));
			const preferred = workspacePicker.isSelectingRepository
				? types.find(type => getProviderConfiguration(type.providerId)?.sessionTypes.includes(type.sessionType.id))
				: types.find(type => type.providerId === currentPick?.providerId && type.sessionType.id === currentPick.sessionTypeId)
				?? types.find(type => type.providerId === localTarget.providerId && type.sessionType.id === localTarget.sessionTypeId);
			const first = preferred
				?? (restoreLocalTarget ? types.find(type => type.sessionType.id === SessionType.CopilotCLI) : undefined)
				?? types[0];
			const pick = first ? { providerId: first.providerId, sessionTypeId: first.sessionType.id } : undefined;
			sessionTypePicker.setFolderSource(isolationModel.folderUriObs, { initialPick: pick });
			state.providerId = pick?.providerId;
			state.sessionTypeId = pick?.sessionTypeId;
			if (restoreLocalTarget && isEqual(uri, localTarget.folderUri)) {
				state.isolationMode = localTarget.isolationMode;
				if (localTarget.branch) {
					isolationModel.selectBranch(localTarget.branch);
				}
			}
		});
		switchingTarget = false;
		syncStateFromPicker();
		updateAutomationSessionTarget();
		revalidate();
	};
	disposables.add(workspacePicker.onDidSelectWorkspace(uri => applyWorkspaceTarget(uri)));
	// As in the workspace picker, a checkout that no provider can run Cloud from is selected through its repository.
	const cloudFolderFor = (folder: URI, repository: URI | undefined) => repository && folder.scheme !== GITHUB_REMOTE_FILE_SCHEME
		&& !sessionsManagementService.getSessionTypesForFolder(folder).some(type => availableCloudConfiguration.get()?.sessionTypes.includes(type.sessionType.id))
		? repository
		: folder;
	const setRunInCloud = (checked: boolean) => {
		// A folder whose repository access is still being checked stays selected; validation blocks Create until it resolves.
		const current = checked ? state.folderUri : undefined;
		const target = current ? availableCloudConfiguration.get()?.getWorkspaceTarget(current).get() : undefined;
		const folder = checked
			? current && (target?.workspace || target?.pending) ? cloudFolderFor(current, target?.workspace) : undefined
			: localTarget.folderUri;
		switchingTarget = true;
		if (checked && state.interval === 'weekdays') {
			state.interval = 'manual';
		}
		runInCloud.set(checked, undefined);
		if (folder) {
			workspacePicker.setSelectedWorkspace(folder, { fireEvent: false, persist: false });
		} else {
			workspacePicker.clearSelection({ persist: false });
		}
		switchingTarget = false;
		applyWorkspaceTarget(folder, !checked);
	};
	// Repository access that resolves after switching replaces such a checkout too. Editing never changes the saved target.
	disposables.add(autorun(reader => {
		const folder = isolationModel.folderUriObs.read(reader);
		const target = !isEdit && folder ? cloudConfiguration.read(reader)?.getWorkspaceTarget(folder).read(reader) : undefined;
		if (!folder || !target || target.pending || switchingTarget) {
			return;
		}
		const cloudFolder = cloudFolderFor(folder, target.workspace);
		if (!isEqual(cloudFolder, folder)) {
			workspacePicker.setSelectedWorkspace(cloudFolder, { fireEvent: false, persist: false });
			applyWorkspaceTarget(cloudFolder);
		}
	}));
	const connectCloud = async (): Promise<boolean> => {
		if (cloudCreatable()) {
			return true;
		}
		// Disabling the switch while connecting drops its focus, so return focus once it is usable again.
		const hadFocus = DOM.isActiveElement(cloudSwitch.domNode);
		cloudLoadingMessage = localize('automation.form.connectingCloud', "Connecting to cloud automations...");
		cloudLoading.setAttribute('aria-label', cloudLoadingMessage);
		DOM.show(cloudLoading);
		cloudSwitch.disabled = true;
		cloudRow.setAttribute('aria-busy', 'true');
		connectingCloud = true;
		syncStateFromPicker();
		revalidate();
		try {
			const refresh = customizations?.service.refresh?.() ?? Promise.resolve();
			await raceTimeout(refresh.catch(error => logService.warn('[AutomationDialog] Cloud automations could not connect', error)), CLOUD_CONNECT_TIMEOUT_MS);
		} finally {
			connectingCloud = false;
			if (!disposables.isDisposed) {
				DOM.hide(cloudLoading);
				cloudLoading.removeAttribute('aria-label');
				cloudSwitch.disabled = isEdit;
				cloudRow.removeAttribute('aria-busy');
				if (hadFocus) {
					cloudSwitch.domNode.focus();
				}
				syncStateFromPicker();
				updateAutomationSessionTarget();
				revalidate();
			}
		}
		return !disposables.isDisposed && cloudCreatable();
	};
	const showConnectFailure = () => {
		const message = localize('automation.form.runInCloudUnavailable', "Unable to load cloud automations. Please try again in a few moments.");
		setDialogMessage('operationError', { severity: 'error', text: message });
	};
	const switchCloud = async (checked: boolean) => {
		setDialogMessage('operationError', undefined);
		if (checked && !await connectCloud()) {
			if (!disposables.isDisposed) {
				cloudSwitch.checked = runInCloud.get();
				showConnectFailure();
			}
			return;
		}
		if (!await workspacePicker.onWillSelectWorkspace() || (checked && !availableCloudConfiguration.get())) {
			cloudSwitch.checked = runInCloud.get();
			return;
		}
		setRunInCloud(checked);
	};
	disposables.add(cloudSwitch.onChange(checked => switchCloud(checked)));
	// A new automation starts in the cloud when no other provider can run it.
	if (!isEdit && showCloudSwitch && !runInCloud.get() && allowedProviders.get().every(id => getProviderConfiguration(id) !== undefined)) {
		cloudSwitch.checked = true;
		void switchCloud(true);
	}
	disposables.add(autorun(reader => {
		if (isolationModel.isQuickChatObs.read(reader)) {
			applyWorkspaceTarget(undefined);
		}
	}));

	const targetRow = DOM.append(sessionSection, $('.automation-form-row.automation-target-row'));
	const targetContainer = DOM.append(targetRow, $('.automation-target-toolbar', {
		role: 'group',
		'aria-label': localize('automation.form.target', "Target"),
	}));
	disposables.add(autorun(reader => {
		targetContainer.classList.toggle('cloud-target', runInCloud.read(reader));
	}));
	const targetError = DOM.append(targetRow, $('span.automation-target-error.automation-visually-hidden', {
		id: 'automation-target-error',
	}));
	DOM.hide(targetError);
	const targetProgress = DOM.append(targetRow, $('span.automation-target-progress.automation-visually-hidden', {
		id: 'automation-target-progress',
		role: 'status',
		'aria-live': 'polite',
		'aria-atomic': 'true',
	}));
	DOM.hide(targetProgress);
	if (isEdit && initialProviderConfiguration) {
		setDialogMessage('immutableSettings', { severity: 'info', text: initialProviderConfiguration.targetChangeDisabledReason });
	}
	const promptSection = DOM.append(sessionSection, $('.automation-prompt-section'));
	const promptRow = DOM.append(promptSection, $('.automation-form-row'));
	if (presentation.showPromptLabel) {
		DOM.append(promptRow, $('span.automation-form-label', undefined, localize('automation.form.prompt', "Prompt")));
	}
	const promptHost = DOM.append(promptRow, $('.automation-form-prompt-host.interactive-session'));
	const editorOverflowWidgetsDomNode = layoutService.getContainer(DOM.getWindow(promptHost)).appendChild($('.chat-editor-overflow.automation-dialog-editor-overflow.monaco-editor'));
	disposables.add(toDisposable(() => editorOverflowWidgetsDomNode.remove()));
	// The dialog's draft: the provider's session, which the dialog observes but does not own.
	const activeAutomationSession = sessionsManagementService.automationSession;
	const activeAutomationChat = derived(reader => activeAutomationSession.read(reader)?.mainChat.read(reader));
	const scopedContextKeyService = disposables.add(contextKeyService.createScoped(sessionSection));
	ChatContextKeys.location.bindTo(scopedContextKeyService).set(ChatAgentLocation.Chat);
	ChatContextKeys.inChatSession.bindTo(scopedContextKeyService).set(true);
	ChatContextKeys.inAutomationsDialog.bindTo(scopedContextKeyService).set(true);
	const newChatModelPickerService = new NewChatModelPickerService();
	const sessionModelSelection = disposables.add(instantiationService.createInstance(SessionModelSelection, { session: activeAutomationSession, chat: activeAutomationChat }, { modelConfiguration: true }));
	// The dialog drafts in the host of the window it shows in: the window of its form.
	const automationHost = instantiationService.invokeFunction(accessor => {
		const sessionHostService = accessor.get(ISessionHostService);
		const parent = sessionHostService.getHostOfWindow(DOM.getWindow(form).vscodeWindowId) ?? getMainWindowHost(sessionHostService);
		return new SessionHost({ kind: SessionHostKind.AutomationDialog, parent, session: activeAutomationSession, chat: activeAutomationChat, contextKeyService: scopedContextKeyService });
	});
	disposables.add(instantiationService.invokeFunction(accessor => accessor.get(ISessionHostService).registerHost(automationHost)));
	const services = createSessionHostServices(scopedContextKeyService, automationHost);
	services.set(INewChatModelPickerService, newChatModelPickerService);
	services.set(ISessionModelSelection, sessionModelSelection);
	const scopedInstantiationService = disposables.add(instantiationService.createChild(services));
	const usesCombinedConfigPicker = SessionUsesCombinedConfigPickerContext.bindTo(scopedContextKeyService);
	disposables.add(autorun(reader => {
		sessionTypesChanged.read(reader);
		const session = activeAutomationSession.read(reader);
		// A dialog's draft shows in no pane: it is not pinned and shows no tab strip.
		setHostSessionContextKeys(session, activeAutomationChat.read(reader), undefined, scopedContextKeyService, reader);
		usesCombinedConfigPicker.set(!!session && sessionsManagementService.usesCombinedNewSessionConfigPicker(session));
	}));

	const pickerHoverDelegate = disposables.add(createInstantHoverDelegate());
	const targetToolbar = disposables.add(scopedInstantiationService.createInstance(MenuWorkbenchToolBar, targetContainer, AgentsWindowMenus.AutomationsDialogTargetToolbar, {
		hoverDelegate: pickerHoverDelegate,
		ariaLabel: localize('automation.form.targetOptions', "Automation target options"),
		telemetrySource: 'automations.dialog',
		hiddenItemStrategy: HiddenItemStrategy.NoHide,
		responsiveBehavior: {
			enabled: true,
			kind: 'all',
			actionMinWidth: 22,
			allowOverflow: false,
		},
		actionViewItemProvider: (action, itemOptions) => {
			if (action.id === AUTOMATIONS_HARNESS_CHIP_ACTION_ID) {
				return new AutomationPickerActionViewItem(action, container => {
					container.classList.add('automation-harness-picker');
					sessionTypePicker.render(container, { hoverDelegate: itemOptions.hoverDelegate });
				}, undefined, itemOptions);

			}
			if (action.id === AUTOMATIONS_WORKSPACE_PICKER_ACTION_ID) {
				return new AutomationPickerActionViewItem(action, container => workspacePicker.render(container, itemOptions.hoverDelegate), undefined, itemOptions);
			}
			if (action.id === AUTOMATIONS_ISOLATION_GROUP_ACTION_ID) {
				return instantiationService.createInstance(
					AutomationIsolationGroupActionViewItem,
					action,
					state,
					isolationModel,
					isolationModel.folderUriObs,
					onDidChangeSessionTarget.event,
					revalidate,
					itemOptions,
					workspaceControlsVisible,
				);
			}
			return undefined;
		},
	}));
	const targetLayout = disposables.add(new ChatInputPickerResponsiveLayout('AutomationDialog.target', targetContainer, {
		getItems: () => getAutomationToolbarResponsiveItems(targetToolbar, { canShrink: false }),
		hasOverflow: () => targetToolbar.hasOverflow(),
		relayout: () => targetToolbar.relayout(),
	}));
	targetLayout.layout();
	const targetLoading = DOM.append(targetContainer, $('.automation-loading-spinner', {
		role: 'img',
	}));
	const targetLoadingIcon = DOM.append(targetLoading, renderIcon(Codicon.loading));
	targetLoadingIcon.classList.add('codicon-modifier-spin');
	DOM.hide(targetLoading);
	let targetLoadingMessage = '';
	if (customizations?.hoverService) {
		disposables.add(customizations.hoverService.setupDelayedHover(targetLoading, () => ({
			content: targetLoadingMessage,
			style: HoverStyle.Pointer,
		}), loadingHoverLifecycleOptions));
	}

	const chatInputStyles: IChatInputStyles = {
		overlayBackground: 'var(--vscode-input-background)',
		listForeground: 'var(--vscode-foreground)',
		listBackground: 'var(--vscode-input-background)',
	};
	const chatInputOptions: IChatInputPartOptions = {
		renderFollowups: false,
		renderInputToolbarBelowInput: false,
		renderWorkingSet: false,
		enableImplicitContext: false,
		supportsChangingModes: false,
		suppressModePreferredModel: true,
		suppressModelPersistence: true,
		menus: {
			executeToolbar: MenuId.AutomationsDialogInput,
			inputToolbar: Menus.AutomationsDialogInputToolbar,
			telemetrySource: 'automations.dialog',
		},
		widgetViewKindTag: 'automations-dialog',
		// A scheduling form, not a chat about to be sent: keep promos out.
		isTransientChat: true,
		inputEditorMinLines: 3,
		inputEditorOptions,
		inputEditorQuickSuggestions: EditorOptions.quickSuggestions.defaultValue,
		// The dialog renders the composer flush with its form column (the
		// `.interactive-input-part` margin is zeroed in CSS), so there is no
		// outer horizontal gutter. Without this, ChatInputPart would still
		// reserve the default 24px margin and lay the editor out too narrow,
		// leaving its scrollbar floating ~24px in from the right wall.
		inputPartHorizontalPadding: 0,
		editorOverflowWidgetsDomNode,
		sessionTypePickerDelegate: sessionTypeDelegate,
	};

	// Minimal subset of IChatWidget needed by ChatInputPart in dialog context
	type IMinimalChatWidget = Pick<IChatWidget, 'onDidChangeViewModel' | 'viewModel' | 'contribs' | 'location' | 'viewContext' | 'lockToCodingAgent' | 'unlockFromCodingAgent'>;

	const stubWidget: IMinimalChatWidget = {
		onDidChangeViewModel: Event.None,
		viewModel: undefined,
		contribs: [],
		location: ChatAgentLocation.Chat,
		viewContext: {},
		lockToCodingAgent: () => { },
		unlockFromCodingAgent: () => { },
	};

	const chatInput = disposables.add(
		scopedInstantiationService.createInstance(ChatInputPart, ChatAgentLocation.Chat, chatInputOptions, chatInputStyles, false),
	);
	chatInput.render(promptHost, initialPrompt, stubWidget as IChatWidget);
	chatInput.inputEditor.updateOptions({ placeholder: localize('automation.form.prompt.placeholder', "Describe what you want to automate") });
	disposables.add(scopedInstantiationService.createInstance(AutomationInputCompletions, chatInput.inputEditor));
	const sessionConfigContainer = chatInput.inputToolbarElement;
	sessionConfigContainer.classList.add('automation-session-config', 'sessions-chat-config-toolbar');
	chatInput.setInputToolbarAriaLabel(localize('automation.form.sessionConfigurationOptions', "Session configuration options"));
	const sessionConfiguration = DOM.append(promptSection, $('.automation-session-configuration'));
	const sessionControlsContainer = DOM.append(sessionConfiguration, $('.automation-session-controls'));
	const sessionControlsToolbar = disposables.add(createNewSessionControlToolbar(
		sessionControlsContainer,
		scopedInstantiationService,
		localize('automation.form.sessionControls', "Session controls"),
		pickerHoverDelegate,
	));
	const sessionControlsLayout = disposables.add(new ChatInputPickerResponsiveLayout('AutomationDialog.sessionControls', sessionControlsContainer, {
		getItems: () => getAutomationToolbarResponsiveItems(sessionControlsToolbar),
		hasOverflow: () => sessionControlsToolbar.hasOverflow(),
		relayout: () => sessionControlsToolbar.relayout(),
	}));
	sessionControlsLayout.layout();
	const sessionConfigurationUnavailable = DOM.append(sessionConfiguration, $('span.automation-session-configuration-unavailable', {
		role: 'status',
		'aria-atomic': 'true',
	}));
	disposables.add(autorun(reader => {
		const hasTarget = isolationModel.isQuickChatObs.read(reader) || isolationModel.folderUriObs.read(reader) !== undefined;
		const cloud = runInCloud.read(reader);
		setAutomationControlVisible(sessionConfigContainer, hasTarget);
		setAutomationControlVisible(sessionControlsContainer, hasTarget && !cloud);
		const availability = automationSessionDraftSynchronizer.availability.read(reader);
		const pending = availability === 'pending';
		const controlsUnavailable = availability !== 'available';
		setAutomationControlVisible(sessionConfiguration, hasTarget && (!cloud || controlsUnavailable));
		for (const container of [sessionConfigContainer, sessionControlsContainer]) {
			container.classList.toggle('controls-unavailable', controlsUnavailable);
			container.toggleAttribute('inert', controlsUnavailable);
			container.setAttribute('aria-hidden', String(!hasTarget || controlsUnavailable || cloud && container === sessionControlsContainer));
			container.setAttribute('aria-busy', String(pending));
		}
		sessionConfigurationUnavailable.textContent = pending
			? localize('automation.form.sessionConfigurationLoading', "Loading session configuration…")
			: hasTarget && controlsUnavailable
				? localize('automation.form.sessionConfigurationUnavailable', "Session configuration unavailable")
				: '';
	}));

	disposables.add(chatInput.inputEditor.onDidChangeModelContent(() => {
		revalidate();
	}));

	const layoutChatInput = () => {
		const width = promptHost.getBoundingClientRect().width;
		if (width > 0) {
			chatInput.layout(width);
		}
	};
	layoutChatInput();
	queueMicrotask(() => {
		if (!disposables.isDisposed) {
			layoutChatInput();
		}
	});

	const resizeObserver = disposables.add(new DOM.DisposableResizeObserver('automationDialog.promptHost', entries => {
		for (const entry of entries) {
			const width = entry.contentRect.width;
			if (width > 0) {
				chatInput.layout(width);
			}
		}
	}, DOM.getWindow(promptHost)));
	disposables.add(resizeObserver.observe(promptHost));

	const durationRow = DOM.append(durationContent, $('.automation-form-row.automation-form-duration-row'));
	const endDateError = DOM.append(formContent, $('span.automation-form-error', {
		id: 'automation-end-date-error', role: 'status', 'aria-live': 'polite',
	}));
	DOM.append(durationRow, $('span.automation-form-label', { id: 'automation-end-date-label' }, localize('automation.form.disableAfter', "Disable after")));
	const endDateButton = disposables.add(new Button(durationRow, { ...defaultButtonStyles, secondary: true }));
	endDateButton.element.id = 'automation-end-date';
	endDateButton.element.setAttribute('aria-haspopup', 'dialog');
	endDateButton.element.setAttribute('aria-expanded', 'false');
	endDateButton.element.setAttribute('aria-describedby', endDateError.id);
	const clearEndDateButton = disposables.add(new Button(durationRow, { ...defaultButtonStyles, secondary: true }));
	clearEndDateButton.label = localize('automation.form.clearEndDate', "Clear");
	clearEndDateButton.element.setAttribute('aria-label', localize('automation.form.clearEndDateAria', "Clear End Date"));
	const pickerCancellation = cancelOnDispose(disposables);
	disposables.add(endDateButton.onDidClick(async () => {
		endDateButton.element.setAttribute('aria-expanded', 'true');
		try {
			const options = {
				title: localize('automation.form.pickEndDate', "End Date"),
				confirmLabel: localize('automation.form.selectEndDate', "Select"),
				hint: localize('automation.form.endDateHint', "Pick a day and time. Times use this device's time zone."),
				summary: (date: Date) => localize('automation.form.endDateSummary', "Ends {0}", date.toLocaleString(undefined, { timeZoneName: 'short' })),
				initialValue: state.endDate && isAutomationAfterDate(state.endDate) ? new Date(state.endDate) : undefined,
			};
			// A phone shows its pickers as sheets at the bottom of the screen, which Quick Input does there.
			const date = quickInputService && isPhoneLayout(layoutService)
				? await pickDateTime(quickInputService, options, pickerCancellation)
				: await pickDateTimeAtAnchor(contextViewService, endDateButton.element, options, pickerCancellation);
			if (date && !disposables.isDisposed) {
				state.endDate = date.toISOString();
				revalidate();
			}
		} catch (error) {
			notifyError(error);
		} finally {
			if (!disposables.isDisposed) {
				endDateButton.element.setAttribute('aria-expanded', 'false');
				const activeElement = DOM.getActiveElement();
				if (!activeElement || activeElement === DOM.getWindow(endDateButton.element).document.body) {
					endDateButton.focus();
				}
			}
		}
	}));
	disposables.add(clearEndDateButton.onDidClick(() => {
		state.endDate = undefined;
		revalidate();
		endDateButton.focus();
	}));

	const conditionsWarning = DOM.append(formContent, $('span.automation-form-hint', {
		id: 'automation-conditions-warning', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true',
	}));
	const initialEndDate = isEdit ? state.endDate : undefined;
	const refreshDisableConditionsWarning = () => {
		const supportsEndDate = !runInCloud.get();
		customizationSelection.setEndDateContentVisible(supportsEndDate);
		endDateButton.label = state.endDate === undefined
			? localize('automation.form.chooseEndDate', "Select End Date")
			: isAutomationAfterDate(state.endDate)
				? new Date(state.endDate).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
				: localize('automation.form.changeInvalidEndDate', "Change End Date...");
		endDateButton.element.setAttribute('aria-label', localize('automation.form.disableAfterAria', "Disable after: {0}", endDateButton.label));
		DOM.setVisibility(state.endDate !== undefined, clearEndDateButton.element);
		validation.endDateError = supportsEndDate
			? getAutomationEndDateError(state.endDate, initialEndDate)
			: state.endDate !== undefined
				? localize('automation.form.cloudEndDate', "Cloud automations do not support end dates. Clear End date before switching to the cloud.")
				: undefined;
		endDateButton.element.setAttribute('aria-invalid', String(!!validation.endDateError));
		DOM.setVisibility(!!validation.endDateError, endDateError);
		const errorMessage = validation.endDateError ?? '';
		if (endDateError.textContent !== errorMessage) {
			endDateError.textContent = errorMessage;
		}
		const expired = state.enabled && isAutomationAfterDateExpired(buildAutomationDisableConditions(state.endDate));
		DOM.setVisibility(expired, conditionsWarning);
		const message = expired
			? localize('automation.form.expiredDuration', "The end date has passed. Scheduling will stop immediately. Change or clear End date before re-enabling scheduling.")
			: '';
		if (conditionsWarning.textContent !== message) {
			conditionsWarning.textContent = message;
		}
	};
	refreshDisableConditionsWarning();
	const providerOptions = DOM.append(promptSection, $('.automation-provider-options'));
	const providerDetails = DOM.append(providerOptions, $('.automation-provider-details.automation-form-row', { role: 'group', 'aria-labelledby': 'automation-tools-label' }));
	DOM.append(providerDetails, $('span.automation-form-label', { id: 'automation-tools-label' }, localize('automation.tools', "Tools")));
	const toolsContainer = DOM.append(providerDetails, $('.automation-provider-tools'));
	const toolsButton = disposables.add(new Button(toolsContainer, { ...defaultButtonStyles, secondary: true, buttonSecondaryBorder: asCssVariable(selectBorder) }));
	toolsButton.label = localize('automation.configureAllowedTools', "Configure allowed tools");
	toolsButton.element.setAttribute('aria-haspopup', 'dialog');
	const toolsNotReported = DOM.append(toolsContainer, $('p', undefined, localize('automation.toolsNotReported', "GitHub did not report the saved tool selection. Unchanged permissions will be preserved. Select tools to replace it explicitly.")));
	const toolsStatus = DOM.append(providerDetails, $('.automation-provider-tools-status', { role: 'status', 'aria-live': 'polite' }));
	const toolsStatusText = DOM.append(toolsStatus, $('span'));
	const toolsPicker = disposables.add(new MutableDisposable<DisposableStore>());
	let selectedTools: string[] | undefined;
	let toolsInitialized = false;
	let toolCatalog: AutomationToolCatalog = { kind: 'loading' };
	const catalogToolIds = (catalog: AutomationToolCatalog) => catalog.kind === 'ready'
		? [...new Set(catalog.groups.flatMap(group => group.tools.map(tool => tool.id)))]
		: [];
	const updateToolsControls = () => {
		const ready = toolCatalog.kind === 'ready';
		toolsButton.enabled = ready && !!quickInputService;
		const ids = new Set([...catalogToolIds(toolCatalog), ...selectedTools ?? []]);
		if (ready && selectedTools) {
			toolsButton.label = selectedTools.length > 0 && ids.size === new Set(selectedTools).size
				? localize('automation.allToolsAllowed', "All tools allowed")
				: selectedTools.length === 1
					? localize('automation.oneToolAllowed', "1 tool allowed")
					: localize('automation.toolsAllowedCount', "{0} tools allowed", selectedTools.length);
			toolsButton.element.setAttribute('aria-description', localize('automation.toolsSelectedCount', "{0} of {1} tools selected", selectedTools.length, ids.size));
		} else {
			toolsButton.label = localize('automation.configureAllowedTools', "Configure allowed tools");
			toolsButton.element.removeAttribute('aria-description');
		}
		setAutomationControlVisible(toolsNotReported, selectedTools === undefined);
		toolsStatusText.textContent = toolCatalog.kind === 'loading' ? localize('automation.toolsLoading', "Loading available tools...") : '';
		setAutomationControlVisible(toolsStatus, toolCatalog.kind === 'loading');
		setDialogMessage('toolCatalogError', toolCatalog.kind === 'error' ? {
			severity: 'error',
			text: toolCatalog.message,
			action: {
				label: localize('automation.retryTools', "Retry"),
				run: () => cloudConfiguration.get()?.loadTools(),
			},
		} : undefined);
	};
	disposables.add(toolsButton.onDidClick(() => {
		if (!quickInputService || toolCatalog.kind !== 'ready') {
			return;
		}
		const store = new DisposableStore();
		let disposing = false;
		store.add(toDisposable(() => disposing = true));
		toolsPicker.value = store;
		const shown = new Set<string>();
		const toItem = (tool: IAutomationTool): IQuickTreeItem => {
			shown.add(tool.id);
			return { id: tool.id, label: tool.label, description: tool.description, checked: selectedTools?.includes(tool.id) === true };
		};
		const items: IQuickTreeItem[] = [];
		for (const group of toolCatalog.groups) {
			const children = group.tools.filter(tool => !shown.has(tool.id)).map(toItem);
			if (children.length) {
				items.push({ label: group.label, children, collapsed: true });
			}
		}
		const unknown = (selectedTools ?? []).filter(id => !shown.has(id));
		if (unknown.length) {
			items.push({
				label: localize('automation.savedToolsNotInCatalog', "Other Saved Tools"),
				children: unknown.map(id => toItem({ id, label: id })),
				collapsed: true,
			});
		}
		const picker = store.add(quickInputService.createQuickTree<IQuickTreeItem>());
		picker.title = localize('automation.allowedToolsTitle', "Allowed Tools");
		picker.placeholder = localize('automation.searchTools', "Search tools");
		picker.matchOnDescription = true;
		picker.sortByLabel = false;
		picker.setItemTree(items);
		store.add(picker.onDidChangeCheckedLeafItems(items => {
			selectedTools = items.flatMap(item => item.id ? [item.id] : []);
			updateToolsControls();
		}));
		store.add(picker.onDidAccept(() => picker.hide()));
		store.add(picker.onDidHide(() => {
			if (disposing) {
				return;
			}
			toolsPicker.clear();
			toolsButton.focus();
		}));
		picker.show();
	}));
	const ownerRow = DOM.append(providerOptions, $('.automation-provider-details.automation-form-row.automation-owner', { role: 'group', 'aria-labelledby': 'automation-owner-label' }));
	const ownerLabel = DOM.append(ownerRow, $('.automation-owner-label'));
	DOM.append(ownerLabel, $('span.automation-form-label', { id: 'automation-owner-label' }, localize('automation.owner', "Owner")));
	const ownerInfo = DOM.append(ownerLabel, renderIcon(Codicon.info));
	ownerInfo.classList.add('automation-owner-info');
	ownerInfo.setAttribute('aria-hidden', 'true');
	const ownerLabels = [localize('automation.owner.user', "Only me"), localize('automation.owner.repository', "Repository")];
	const ownerDescriptions = [
		localize('automation.owner.userDescription', "Only you can see and edit it. Runs act as you."),
		localize('automation.owner.repositoryDescription', "Anyone who can read the repository can see it, and anyone with write access can edit it. Runs act as Copilot."),
	];
	const ownerActionDescriptions = [
		localize('automation.owner.userActionDescription', "This automation will act as you."),
		localize('automation.owner.repositoryActionDescription', "This automation will act as Copilot."),
	];
	const ownerIndex = state.ownership === 'repository' ? 1 : 0;
	const ownerHoverLifecycleOptions = { groupId: generateUuid() };
	const ownerInfoHover = disposables.add(new MutableDisposable<IDisposable>());
	const updateOwnerInfo = (index: number) => {
		const description = ownerActionDescriptions[index];
		ownerRow.setAttribute('aria-description', description);
		ownerInfoHover.clear();
		ownerInfoHover.value = customizations?.hoverService.setupDelayedHover(ownerInfo, { content: description, style: HoverStyle.Pointer }, ownerHoverLifecycleOptions);
	};
	updateOwnerInfo(ownerIndex);
	const ownerControl = DOM.append(ownerRow, $('.automation-owner-control'));
	const ownerRadio = disposables.add(new Radio({
		ariaLabel: localize('automation.owner', "Owner"),
		className: 'segmented',
		items: ownerLabels.map((text, index) => ({ text, isActive: index === ownerIndex, disabled: isEdit })),
	}));
	DOM.append(ownerControl, ownerRadio.domNode);
	const setOwnership = (ownership: IFormState['ownership']) => {
		const index = ownership === 'repository' ? 1 : 0;
		state.ownership = ownership;
		ownerRadio.setActiveItem(index);
		updateOwnerInfo(index);
		setRepositoryWarningVisible(index === 1);
		revalidate();
	};
	for (const [index, element] of ownerRadio.optionElements.entries()) {
		const description = isEdit
			? localize('automation.owner.immutableDescription', "{0} Ownership can't be changed after creation.", ownerDescriptions[index])
			: ownerDescriptions[index];
		element.setAttribute('aria-description', description);
		if (customizations) {
			disposables.add(customizations.hoverService.setupDelayedHover(element, { content: description, style: HoverStyle.Pointer }, ownerHoverLifecycleOptions));
		}
	}
	setRepositoryWarningVisible(ownerIndex === 1);
	if (!isEdit) {
		disposables.add(ownerRadio.onDidActivate(index => setOwnership(index === 1 ? 'repository' : 'user')));
		// The modal captures arrow keys before the Radio receives them.
		disposables.add(DOM.addDisposableListener(DOM.getWindow(form), DOM.EventType.KEY_DOWN, (event: KeyboardEvent) => {
			const elements = ownerRadio.optionElements;
			const index = elements.findIndex(element => element === event.target);
			const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
				: event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
			if (index < 0 || delta === 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || formContent.hasAttribute('inert')) {
				return;
			}
			const next = elements[(index + delta + elements.length) % elements.length];
			next.click();
			next.focus();
			event.preventDefault();
			event.stopImmediatePropagation();
		}, true));
	}
	disposables.add(autorun(reader => {
		const configuration = cloudConfiguration.read(reader);
		toolsPicker.clear();
		updateIntervalOptions(configuration !== undefined);
		setAutomationControlVisible(providerOptions, configuration !== undefined);
		setRepositoryWarningVisible(configuration !== undefined && state.ownership === 'repository');
		timeLabel.textContent = configuration?.timeZone === 'UTC' ? localize('automation.form.timeLocal', "Time (Local)") : localize('automation.form.time', "Time");
		timeSelect.setAriaLabel(timeLabel.textContent);
		if (!configuration) {
			return;
		}
		if (!toolsInitialized) {
			const stored = initialProviderConfiguration ? initialSessionConfiguration?.sessionTemplate?.config?.tools : undefined;
			selectedTools = isStringArray(stored) ? [...stored] : isEdit && initialProviderConfiguration ? undefined : [];
			toolsInitialized = true;
		}
	}));
	disposables.add(autorun(reader => {
		const configuration = cloudConfiguration.read(reader);
		toolCatalog = configuration?.tools.read(reader) ?? { kind: 'loading' };
		if (toolCatalog.kind === 'loading') {
			configuration?.loadTools();
		}
		updateToolsControls();
	}));
	reloadCustomizations = () => {
		customizationSelection?.updateTarget(
			state.providerId && state.sessionTypeId && allowedProviders.get().includes(state.providerId)
				? createAutomationTarget(state, isolationModel.persistedBranch)
				: undefined,
		);
		// Cloud runs cannot continue a session, so while Run in the Cloud is on the option stays visible for the local target, disabled with its reason.
		const cloud = runInCloud.get();
		const localProviderId = cloud ? localTarget.providerId : state.providerId;
		setAutomationControlVisible(continueSessionRow, !!localProviderId && customizations?.service.supportsContinueSession?.(localProviderId) === true);
		setAutomationControlVisible(continueSessionReason, cloud);
		continueSessionSwitch.disabled = cloud;
		continueSessionSwitch.checked = !cloud && state.continueSession === true;
		continueSessionSwitch.domNode.setAttribute('aria-describedby', cloud ? continueSessionReason.id : 'automation-continue-session-description');
	};
	disposables.add(onDidChangeSessionTarget.event(reloadCustomizations));
	disposables.add(autorun(reader => {
		isolationModel.isQuickChatObs.read(reader);
		isolationModel.folderUriObs.read(reader);
		allowedProviders.read(reader);
		reloadCustomizations();
	}));

	disposables.add(autorun(reader => {
		const message = sessionConfigurationErrorMessage.read(reader);
		setDialogMessage('saveError', message ? { severity: 'error', text: message } : undefined);
	}));

	return {
		getPrompt: () => chatInput.inputEditor.getValue(),
		getSessionConfiguration: async token => {
			const captured = await automationSessionDraftSynchronizer.getSessionConfiguration(token);
			const configuration = cloudConfiguration.get();
			if (captured.kind === 'failed' || !configuration) {
				return captured;
			}
			const tools = selectedTools;
			if (tools === undefined) {
				return captured;
			}
			return {
				kind: 'captured',
				configuration: {
					...captured.configuration,
					sessionTemplate: {
						...captured.configuration?.sessionTemplate,
						config: { ...captured.configuration?.sessionTemplate?.config, tools },
					},
				},
			};
		},
		getBranch: () => isolationModel.persistedBranch,
		setOwnership,
		showScheduleValidationError: message => {
			scheduleError.textContent = message ?? '';
			setAutomationControlVisible(scheduleError, message !== undefined);
			setDialogMessage('scheduleValidation', message ? { severity: 'error', text: message } : undefined);
		},
		getCustomizationIds: () => customizationSelection?.getSelectedIds(),
		waitForCustomizationChoices: async token => customizationSelection?.waitForChoices(token),
		showTargetValidationError: message => {
			if (!isEdit && runInCloud.get() && !state.folderUri && message !== cloudUnavailableMessage()) {
				message = undefined;
			}
			const text = message ?? '';
			const pending = connectingCloud
				? undefined
				: state.targetPending;
			targetLoadingMessage = pending?.message ?? '';
			targetLoading.setAttribute('aria-label', targetLoadingMessage);
			setAutomationControlVisible(targetLoading, !!pending && message === undefined);
			setAutomationControlVisible(targetProgress, !!pending && message === undefined);
			const progressText = pending?.message ?? '';
			if (targetProgress.textContent !== progressText) {
				targetProgress.textContent = progressText;
			}
			targetContainer.setAttribute('aria-busy', String(!!pending));
			if (message !== undefined) {
				DOM.show(targetError);
				targetContainer.setAttribute('aria-describedby', targetError.id);
				targetContainer.setAttribute('aria-invalid', 'true');
			} else {
				DOM.hide(targetError);
				if (pending) {
					targetContainer.setAttribute('aria-describedby', targetProgress.id);
				} else {
					targetContainer.removeAttribute('aria-describedby');
				}
				targetContainer.removeAttribute('aria-invalid');
			}
			if (targetError.textContent !== text) {
				targetError.textContent = text;
			}
			setDialogMessage('targetValidation', message ? { severity: 'error', text: message } : undefined);
		},
		getSaveBlockedReason: (targetMessage, scheduleMessage) => validation.endDateError
			? { message: validation.endDateError, elementId: endDateError.id }
			: scheduleMessage
				? { message: scheduleMessage, elementId: scheduleError.id }
				: !isEdit && targetMessage === cloudUnavailableMessage()
					? { message: targetMessage, elementId: targetError.id }
					: undefined,
		waitForAutomationSessionSync: token => {
			updateAutomationSessionTarget();
			return automationSessionDraftSynchronizer.waitForSync(token);
		},
		setSaving: saving => {
			ownerRadio.setEnabled(!saving && !isEdit);
			formContent.toggleAttribute('inert', saving);
			formContent.setAttribute('aria-busy', String(saving));
			form.classList.toggle('saving', saving);
		},
		showSaveError: message => {
			sessionConfigurationErrorMessage.set(message, undefined);
		},
		focusSaveError: focusDialogMessage,
		refreshDisableConditionsWarning,
		getFocusableElements: () => {
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- the dialog owns this form subtree and supplies its dynamic focus order.
			return Array.from(form.querySelectorAll<HTMLElement>('input, select, textarea, button, a[href], [tabindex]'));
		},
		acceptPromptSuggestion: () => {
			const suggestController = SuggestController.get(chatInput.inputEditor);
			if (!suggestController || suggestController.model.state === SuggestState.Idle || !suggestController.widget.value.getFocusedItem()) {
				return false;
			}
			suggestController.acceptSelectedSuggestion(true, false);
			return true;
		},
		cancelInputPopup: () => {
			if (cronInput.dismissHover()) {
				return true;
			}
			const suggestController = SuggestController.get(chatInput.inputEditor);
			if (!chatInput.inputEditor.hasTextFocus() || !suggestController || suggestController.model.state === SuggestState.Idle) {
				return false;
			}
			suggestController.cancelSuggestWidget();
			return true;
		},
	};
}

export class AutomationCustomizationSelection extends Disposable {
	private readonly section: HTMLElement;
	private readonly disclosure: Button;
	private readonly chevron: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly content: HTMLElement;
	private readonly body: HTMLElement;
	private additionalContentVisible = false;
	private endDateContentVisible = false;
	private customizationsVisible = false;
	private readonly rows = this._register(new DisposableStore());
	private readonly request = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly toggles = new Map<string, boolean>();
	private choices: readonly IAutomationCustomizationChoice[] | undefined;
	private loading: Promise<void> = Promise.resolve();
	private target: AutomationTarget | undefined;
	private targetKey: string | undefined;
	/** The first target an edited automation showed, compared instead of its saved definition when that isn't listed. */
	private savedTarget: AutomationTarget | undefined;
	private expanded = false;

	constructor(
		container: HTMLElement,
		private readonly service: IAutomationService | undefined,
		private readonly hoverService: IHoverService | undefined,
		private readonly logService: ILogService,
		private readonly existingId?: string,
		private readonly additionalContent?: HTMLElement,
		private readonly endDateContent?: HTMLElement,
		private readonly setDialogMessage: (source: AutomationDialogMessageSource, message: IAutomationDialogMessage | undefined) => void = () => { },
		/** Whether a failed load says so and offers Retry, as it does with chat.automations.modal on, instead of hiding the section. */
		private readonly reportsLoadErrors: () => boolean = () => true,
	) {
		super();
		this._register(toDisposable(() => this.request.value?.cancel()));
		this.section = DOM.append(container, $('.automation-advanced'));
		this.disclosure = this._register(new Button(this.section, { ...unthemedButtonStyles, secondary: true }));
		this.disclosure.element.classList.add('automation-advanced-disclosure', 'automation-form-label');
		this.chevron = DOM.append(this.disclosure.element, $('span.automation-advanced-chevron', { 'aria-hidden': 'true' }));
		DOM.append(this.chevron, renderIcon(Codicon.chevronRight));
		DOM.append(this.disclosure.element, $('span', undefined, localize('automation.advanced', "Advanced Settings")));
		this.summary = DOM.append(this.disclosure.element, $('span.automation-advanced-summary'));
		this.body = DOM.append(this.section, $('.automation-advanced-content', { id: 'automation-advanced-content' }));
		if (additionalContent) {
			DOM.append(this.body, additionalContent);
		}
		if (endDateContent) {
			DOM.append(this.body, endDateContent);
		}
		this.content = DOM.append(this.body, $('.automation-customizations', { id: 'automation-customizations' }));
		this.disclosure.element.setAttribute('aria-controls', this.body.id);
		this.disclosure.element.setAttribute('aria-expanded', 'false');
		DOM.hide(this.section, this.body);
		this._register(this.disclosure.onDidClick(() => {
			this.expanded = !this.expanded;
			this.disclosure.element.setAttribute('aria-expanded', String(this.expanded));
			DOM.reset(this.chevron, renderIcon(this.expanded ? Codicon.chevronDown : Codicon.chevronRight));
			this.updateVisibility();
		}));
	}

	setAdditionalContentVisible(visible: boolean): void {
		this.additionalContentVisible = visible;
		if (this.additionalContent) {
			setAutomationControlVisible(this.additionalContent, visible);
		}
		this.updateVisibility();
	}

	setEndDateContentVisible(visible: boolean): void {
		this.endDateContentVisible = visible;
		if (visible) {
			this.disclosure.element.setAttribute('aria-describedby', 'automation-end-date-error automation-conditions-warning');
		} else {
			this.disclosure.element.removeAttribute('aria-describedby');
		}
		if (this.endDateContent) {
			setAutomationControlVisible(this.endDateContent, visible);
		}
		this.updateVisibility();
	}

	private updateVisibility(): void {
		setAutomationControlVisible(this.section, this.additionalContentVisible || this.customizationsVisible || this.endDateContentVisible);
		setAutomationControlVisible(this.body, this.expanded);
		setAutomationControlVisible(this.content, this.customizationsVisible);
		this.summary.hidden = this.expanded || !this.customizationsVisible || this.additionalContentVisible;
	}

	getSelectedIds(): readonly string[] | undefined {
		return this.choices?.filter(choice => choice.required || (this.toggles.get(choice.id) ?? choice.selected)).map(choice => choice.id);
	}

	/** Waits for the choices of the current target to load, so a save never omits the selection. */
	async waitForChoices(token: CancellationToken): Promise<void> {
		await raceCancellationError(this.loading, token);
	}

	updateTarget(target: AutomationTarget | undefined): void {
		const key = target ? JSON.stringify({
			kind: target.kind,
			providerId: target.providerId,
			sessionTypeId: target.sessionTypeId,
			folder: target.kind === 'workspace' ? getComparisonKey(target.folderUri) : undefined,
			// Isolation changes count as a new target for the saved selection, as in the provider.
			isolation: target.kind === 'workspace' ? target.isolation : undefined,
		}) : undefined;
		if (key === this.targetKey) {
			return;
		}
		if (this.existingId !== undefined && this.savedTarget === undefined) {
			this.savedTarget = target;
		}
		this.targetKey = key;
		this.target = target;
		this.request.value?.cancel();
		this.request.clear();
		this.choices = undefined;
		this.rows.clear();
		DOM.clearNode(this.content);
		if (this.reportsLoadErrors()) {
			this.setDialogMessage('customizationsError', undefined);
		}
		this.customizationsVisible = false;
		if (!target || !target.providerId || !target.sessionTypeId || !this.service?.getCustomizationChoices) {
			this.updateVisibility();
			return;
		}
		this.customizationsVisible = true;
		this.updateVisibility();
		this.summary.textContent = localize('automation.customizations.loadingSummary', "Loading…");
		const loading = DOM.append(this.content, $('.automation-customizations-message', { role: 'status' }));
		const icon = DOM.append(loading, renderIcon(Codicon.loading));
		icon.classList.add('codicon-modifier-spin');
		icon.setAttribute('aria-hidden', 'true');
		DOM.append(loading, $('span', undefined, localize('automation.customizations.loading', "Loading customizations…")));
		const request = new CancellationTokenSource();
		this.request.value = request;
		this.loading = this.load(target, request);
	}

	private async load(target: AutomationTarget, request: CancellationTokenSource): Promise<void> {
		try {
			const choices = await this.service?.getCustomizationChoices?.(target, this.existingId, request.token);
			if (request.token.isCancellationRequested || this._store.isDisposed) {
				return;
			}
			this.choices = choices;
			if (choices === undefined) {
				this.customizationsVisible = false;
				this.updateVisibility();
				return;
			}
			this.renderChoices(choices);
		} catch (error) {
			if (!request.token.isCancellationRequested && !this._store.isDisposed) {
				this.logService.error('[AutomationDialog] Failed to load customization choices.', error);
				if (this.reportsLoadErrors()) {
					this.renderLoadError();
				} else {
					this.customizationsVisible = false;
					this.updateVisibility();
				}
			}
		}
	}

	/**
	 * A failure is not an empty list: the section says the choices aren't loaded, the dialog's notification
	 * explains what saving does without them, and Retry loads them again. Saving without them sends no
	 * selection, so the provider keeps a saved one unless the target changed by its rules, which ignore
	 * isolation and branch even though they reload the choices.
	 */
	private renderLoadError(): void {
		DOM.clearNode(this.content);
		const heading = DOM.append(this.content, $('.automation-customizations-message'));
		DOM.append(heading, $('span.automation-form-label', undefined, localize('automation.customizations.heading', "Customizations")));
		const notLoaded = localize('automation.customizations.notLoaded', "Not loaded");
		DOM.append(heading, $('span', undefined, notLoaded));
		this.summary.textContent = notLoaded;
		const saved = this.existingId !== undefined ? this.service?.getAutomation?.(this.existingId)?.target ?? this.savedTarget : undefined;
		const keepsSaved = !!this.target && !!saved && keepsSavedCustomizations(this.target, saved);
		this.setDialogMessage('customizationsError', {
			severity: 'error',
			text: keepsSaved
				? localize('automation.customizations.errorKeepsSaved', "Customizations couldn't be loaded. Saving keeps the customizations this automation already uses.")
				: localize('automation.customizations.errorUsesAll', "Customizations couldn't be loaded. Saving includes every enabled customization."),
			action: { label: localize('automation.customizations.retry', "Retry"), run: () => this.retry() },
		});
	}

	private retry(): void {
		const target = this.target;
		this.targetKey = undefined;
		this.updateTarget(target);
	}

	private updateSummary(): void {
		const outdated = this.choices?.filter(choice => choice.outdated).length ?? 0;
		this.summary.textContent = outdated
			? localize('automation.customizations.summaryOutdated', "{0} of {1} customizations · {2} outdated", this.getSelectedIds()?.length ?? 0, this.choices?.length ?? 0, outdated)
			: localize('automation.customizations.summary', "{0} of {1} customizations", this.getSelectedIds()?.length ?? 0, this.choices?.length ?? 0);
	}

	private renderChoices(choices: readonly IAutomationCustomizationChoice[]): void {
		DOM.clearNode(this.content);
		DOM.append(this.content, $('span.automation-form-label', undefined, localize('automation.customizations.heading', "Customizations")));
		DOM.append(this.content, $('p.automation-customizations-description', undefined, localize('automation.customizations.description', "Choose which plugins and customizations runs of this automation can use.")));
		if (!choices.length) {
			DOM.append(this.content, $('p.automation-customizations-description', undefined, localize('automation.customizations.empty', "No customizations are available for this target.")));
		}
		for (const [index, choice] of choices.entries()) {
			const isChecked = choice.required || (this.toggles.get(choice.id) ?? choice.selected);
			const row = DOM.append(this.content, $('.automation-customization-row'));
			if (choice.required) {
				row.classList.add('disabled');
			}
			const checkbox = this.rows.add(new Checkbox(choice.label, isChecked, defaultCheckboxStyles));
			if (choice.required) {
				checkbox.domNode.setAttribute('aria-readonly', 'true');
				this.rows.add(DOM.addDisposableListener(checkbox.domNode, DOM.EventType.CLICK, e => {
					e.preventDefault();
					checkbox.checked = true;
				}));
				this.rows.add(DOM.addDisposableListener(checkbox.domNode, DOM.EventType.KEYDOWN, e => {
					if (e.key === ' ' || e.key === 'Enter') {
						e.preventDefault();
						checkbox.checked = true;
					}
				}));
				this.rows.add(DOM.addDisposableListener(checkbox.domNode, DOM.EventType.KEYUP, e => {
					if (e.key === ' ' || e.key === 'Enter') {
						e.preventDefault();
						checkbox.checked = true;
					}
				}));
			}
			row.appendChild(checkbox.domNode);
			const text = DOM.append(row, $('.automation-customization-text'));
			const label = DOM.append(text, $('span.automation-customization-label', { id: `automation-customization-${index}` }, choice.label));
			checkbox.domNode.setAttribute('aria-labelledby', label.id);
			if (this.hoverService) {
				this.rows.add(this.hoverService.setupDelayedHoverAtMouse(label, { content: choice.label }));
			}
			const descriptions: string[] = [];
			if (choice.description) {
				const description = DOM.append(text, $('span.automation-customization-description', { id: `automation-customization-description-${index}` }, choice.description));
				descriptions.push(description.id);
				if (this.hoverService) {
					this.rows.add(this.hoverService.setupDelayedHoverAtMouse(description, { content: choice.description }));
				}
			}
			if (choice.required) {
				const required = DOM.append(text, $('span.automation-customization-description.automation-customization-required', { id: `automation-customization-required-${index}` }, localize('automation.customizations.required', "Required by your organization")));
				descriptions.push(required.id);
				if (this.hoverService) {
					this.rows.add(this.hoverService.setupDelayedHoverAtMouse(required, { content: localize('automation.customizations.required', "Required by your organization") }));
				}
			}
			if (choice.outdated) {
				const outdated = DOM.append(row, $('span.automation-customization-outdated', { id: `automation-customization-outdated-${index}` }, localize('automation.customizations.outdated', "Outdated")));
				descriptions.push(outdated.id);
			}
			if (descriptions.length > 0) {
				checkbox.domNode.setAttribute('aria-describedby', descriptions.join(' '));
			}
			if (!choice.required) {
				this.rows.add(checkbox.onChange(() => {
					this.toggles.set(choice.id, checkbox.checked);
					this.updateSummary();
				}));
				this.rows.add(DOM.addDisposableListener(text, DOM.EventType.CLICK, () => {
					checkbox.checked = !checkbox.checked;
					this.toggles.set(choice.id, checkbox.checked);
					this.updateSummary();
					checkbox.focus();
				}));
			}
		}
		if (choices.some(choice => choice.outdated)) {
			const hint = DOM.append(this.content, $('.automation-customizations-message'));
			DOM.append(hint, renderIcon(Codicon.info)).setAttribute('aria-hidden', 'true');
			DOM.append(hint, $('span', undefined, localize('automation.customizations.outdatedHint', "Outdated customizations will be updated when the automation is saved.")));
		}
		this.updateSummary();
	}
}

/**
 * Whether a save that sends no customization selection keeps the one saved with `saved`, the saved definition's
 * target. The provider captures customizations again only when the agent host, harness, or folder changes, not the
 * isolation or branch. Its session-provider check falls back to the model only without a harness, which a target
 * that loads customizations always has.
 */
function keepsSavedCustomizations(target: AutomationTarget, saved: AutomationTarget): boolean {
	return target.kind === saved.kind
		&& target.providerId === saved.providerId
		&& target.sessionTypeId === saved.sessionTypeId
		&& (target.kind !== 'workspace' || saved.kind !== 'workspace' || isEqual(target.folderUri, saved.folderUri));
}

export function createAutomationTarget(state: IFormState, branch: string | undefined): AutomationTarget | undefined {
	if (state.isQuickChat) {
		return state.providerId && state.sessionTypeId
			? { kind: 'quickChat', providerId: state.providerId, sessionTypeId: state.sessionTypeId }
			: undefined;
	}
	if (!state.folderUri) {
		return undefined;
	}
	const isolation = state.isolationMode === 'worktree'
		? (branch ? { kind: 'worktree' as const, branch } : undefined)
		: state.isolationMode === 'workspace'
			? { kind: 'folder' as const }
			: { kind: 'default' as const };
	return isolation
		? { kind: 'workspace', folderUri: state.resolvedFolderUri ?? state.folderUri, providerId: state.providerId, sessionTypeId: state.sessionTypeId, isolation }
		: undefined;
}

interface ITimeOption {
	readonly hour: number;
	readonly minute: number;
	readonly label: string;
}

function buildTimeOptions(initialHour: number, initialMinute: number): readonly ITimeOption[] {
	const options: ITimeOption[] = [];
	for (let hour = 0; hour < 24; hour++) {
		for (let minute = 0; minute < 60; minute++) {
			if (minute % 15 !== 0 && (hour !== initialHour || minute !== initialMinute)) {
				continue;
			}
			const period = hour < 12 ? 'AM' : 'PM';
			const hour12 = hour === 0 ? 12 : (hour > 12 ? hour - 12 : hour);
			const minuteText = minute.toString().padStart(2, '0');
			options.push({
				hour,
				minute,
				label: `${hour12}:${minuteText} ${period}`,
			});
		}
	}
	return options;
}

export function updateSaveButtonState(
	saveButton: IButton | undefined,
	state: IFormState,
	validation: IValidationState,
	form: HTMLElement,
	getPrompt: () => string,
	getBranch: () => string | undefined,
	sessionsManagementService: ISessionsManagementService,
	providerAvailable = true,
	originalProviderId?: string,
	requireName = true,
): void {
	validation.nameError = requireName && state.name.trim() === ''
		? localize('automation.form.nameRequired', "Name is required.")
		: undefined;
	validation.promptError = getPrompt().trim() === ''
		? localize('automation.form.promptRequired', "Prompt is required.")
		: undefined;
	validation.folderError = !state.folderUri
		&& !state.isQuickChat
		? localize('automation.form.folderRequired', "Workspace folder is required.")
		: undefined;
	if (originalProviderId !== undefined && state.providerId !== originalProviderId) {
		validation.sessionTypeError = localize('automation.form.hostChanged', "To use another Agent Host, duplicate this automation. The original keeps its schedule until you disable it.");
	} else if (state.targetPending) {
		validation.sessionTypeError = undefined;
	} else if (state.targetDisabledReason !== undefined) {
		validation.sessionTypeError = state.targetDisabledReason;
	} else if (!providerAvailable) {
		validation.sessionTypeError = localize('automation.form.hostUnavailable', "Choose an available Agent Host that supports automations.");
	} else if (!state.sessionTypeId || !state.providerId) {
		validation.sessionTypeError = localize('automation.form.sessionTypeRequired', "Session type is required.");
	} else {
		const target = { providerId: state.providerId, sessionTypeId: state.sessionTypeId };
		if (state.isQuickChat && !sessionsManagementService.isQuickChatTargetAvailable(target)) {
			validation.sessionTypeError = localize('automation.form.quickChatUnavailable', "The selected Agent Host and session type cannot run without a workspace. Choose a workspace or another session type.");
		} else if (!state.isQuickChat && state.folderUri !== undefined && !sessionsManagementService.isNewSessionTargetAvailable(state.resolvedFolderUri ?? state.folderUri, target)) {
			validation.sessionTypeError = localize('automation.form.workspaceTargetUnavailable', "The selected Agent Host and session type cannot use this workspace. Choose another workspace or session type.");
		} else {
			validation.sessionTypeError = undefined;
		}
	}
	validation.branchError = !state.isQuickChat && state.isolationMode === 'worktree' && !getBranch()
		? localize('automation.form.branchRequired', "A branch is required for Worktree isolation.")
		: undefined;

	const utcSchedule = state.timeZone === 'UTC' ? automationScheduleToUTC({
		interval: state.interval, scheduleHour: state.hour, scheduleMinute: state.minute, scheduleDay: state.day,
	}, state.timezoneOffset) : undefined;
	validation.scheduleError = state.timeZone === 'UTC' && state.cloudTrigger
		? state.triggerError
		: !INTERVALS.some(item => item.value === state.interval)
			? localize('automation.form.scheduleRequired', "Choose a supported schedule.")
			: utcSchedule && state.interval === 'weekdays'
				? localize('automation.form.cloudWeekdays', "Weekdays is only available for local automations. Choose a supported schedule for Cloud.")
				: utcSchedule && state.interval === 'cron'
					? localize('automation.form.cloudCron', "Cron is only available for local automations. Choose a supported schedule for Cloud.")
					: utcSchedule && (state.interval === 'daily' || state.interval === 'weekly') && utcSchedule.scheduleMinute % 15 !== 0
						? localize('automation.form.cloudScheduleMinute', "Choose a time that corresponds to minute 00, 15, 30, or 45 in UTC.")
						: undefined;
	validation.cronError = state.interval === 'cron'
		? getAutomationCronValidationError(state.cronExpression ?? '', state.cronTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
		: undefined;
	const cronComplete = state.interval !== 'cron' || !!state.cronExpression?.trim();
	const valid = cronComplete && !validation.cronError && !validation.nameError && !validation.promptError && !validation.folderError && !validation.sessionTypeError && !validation.branchError && !validation.scheduleError && !validation.endDateError;
	if (saveButton) {
		saveButton.enabled = valid && !state.targetPending;
	}
	form.classList.toggle('automation-form-invalid', !valid);
}

export class AutomationsWorkspacePicker extends WorkspacePicker {
	private readonly targetModelWatch = this._register(new MutableDisposable<IDisposable>());
	private readonly eligibilityWatch = this._register(new MutableDisposable<IDisposable>());
	private cloudConfiguration: IObservable<IAutomationProviderConfiguration | undefined> = constObservable(undefined);
	protected cloudMode: IObservable<boolean> | undefined;
	private persistSelection = true;
	private targetModel: AutomationIsolationModel | undefined;
	private readonly repositorySelection = this._register(new MutableDisposable<DisposableStore>());
	private readonly cloudModeWatch = this._register(new MutableDisposable<IDisposable>());
	private selectionGeneration = 0;
	private selectingRepository = false;
	protected disabledReason: string | undefined;
	get isSelectingRepository(): boolean { return this.selectingRepository; }
	onSelectionError: (error: Error) => void = onUnexpectedError;
	onWillSelectWorkspace: () => Promise<boolean> = async () => true;

	setCloudMode(mode: IObservable<boolean>): void {
		this.cloudMode = mode;
		// A repository selection still pending from the previous execution mode must not apply after a switch.
		let previous = mode.get();
		this.cloudModeWatch.value = autorun(reader => {
			const current = mode.read(reader);
			if (current !== previous) {
				previous = current;
				this.selectionGeneration++;
				this.repositorySelection.clear();
			}
		});
		this.setCloudConfiguration(this.cloudConfiguration);
	}

	/** Dialog-only transitions pass `persist: false` so clearing the selection keeps the shared workspace preference. */
	override clearSelection(options?: { readonly persist?: boolean }): void {
		this.persistSelection = options?.persist ?? true;
		try {
			super.clearSelection();
		} finally {
			this.persistSelection = true;
		}
	}

	protected override _shouldPersistSelection(): boolean {
		return this.persistSelection && super._shouldPersistSelection();
	}

	setDisabledReason(reason: string | undefined): void {
		this.disabledReason = reason;
		if (reason !== undefined) {
			this.selectionGeneration++;
			this.repositorySelection.clear();
		}
		this._updateTriggerLabel();
	}

	setCloudConfiguration(configuration: IObservable<IAutomationProviderConfiguration | undefined>): void {
		this.cloudConfiguration = configuration;
		this.eligibilityWatch.value = autorun(reader => {
			const value = configuration.read(reader);
			const cloud = this.cloudMode?.read(reader);
			// Watch every recent folder, not just current candidates, so a repository appears once Git detection finishes.
			for (const { workspace } of cloud ? super._getRecentWorkspaces() : []) {
				const folder = workspace.folders[0]?.root ?? workspace.uri;
				value?.getWorkspaceTarget(folder).read(reader);
				this.isGitWorkspace(folder, reader);
			}
			if (this.actionWidgetService.isVisible && this._triggerElement?.getAttribute('aria-expanded') === 'true') {
				this.actionWidgetService.updateItems(this._buildItems(), undefined, { preserveHover: true, preserveScrollPosition: true });
			}
		});
	}

	override showPicker(force = false, anchor?: HTMLElement): void {
		if (this.disabledReason !== undefined) {
			return;
		}
		this.setCloudConfiguration(this.cloudConfiguration);
		super.showPicker(force, anchor);
	}

	protected async waitForWorkspaceTargets(token: CancellationToken): Promise<boolean> {
		const configuration = this.cloudConfiguration.get();
		if (!configuration || !this.cloudMode?.get()) {
			return true;
		}
		await Promise.all(super._buildItems().flatMap(item => item.item?.folderUri && this.isGitWorkspace(item.item.folderUri)
			? [waitForState(configuration.getWorkspaceTarget(item.item.folderUri), target => !target.pending, undefined, token)]
			: []));
		return !token.isCancellationRequested && configuration === this.cloudConfiguration.get();
	}

	setTargetModel(model: AutomationIsolationModel): void {
		this.targetModel = model;
		this.targetModelWatch.value = autorun(reader => {
			model.isQuickChatObs.read(reader);
			this._updateTriggerLabel();
		});
	}

	protected override _buildListOptions(items: readonly IActionListItem<IWorkspacePickerItem>[], pickerWidth: number | undefined): IActionListOptions {
		const options = super._buildListOptions(items, pickerWidth);
		return this.cloudMode?.get() ? {
			...options,
			widgetClassName: 'automation-cloud-repository-picker',
			headerText: localize('automation.form.privateRepositoriesOnly', "Cloud automations are only supported for private repositories."),
			headerIcon: Codicon.info,
		} : options;
	}

	private isGitWorkspace(folder: URI, reader?: IReader): boolean {
		if (folder.scheme === GITHUB_REMOTE_FILE_SCHEME) {
			return true;
		}
		return this.sessionsProvidersService.getProviders().some(provider =>
			provider.resolveWorkspace(folder)?.folders.some(folder => {
				const repository = folder.gitRepository;
				repository?.resolveRepository?.();
				return repository !== undefined && repository.isRepository?.read(reader) === true;
			}) === true);
	}

	/** Cloud mode lists Git-backed workspaces and any workspace whose cloud target is already known. */
	private isCloudCandidate(folder: URI): boolean {
		const target = this.cloudConfiguration.get()?.getWorkspaceTarget(folder).get();
		return this.isGitWorkspace(folder) || !!target?.workspace || !!target?.isRepository;
	}

	/** In cloud mode the base picker's recent-workspace limit applies to repository candidates only. */
	protected override _getRecentWorkspaces(): IResolvedFolderWorkspace[] {
		const recents = super._getRecentWorkspaces(this.cloudMode?.get() || this._workspaceFilter.length > 0);
		if (!this.cloudMode?.get()) {
			return recents;
		}
		const candidates = recents.flatMap(recent => {
			const folder = recent.workspace.folders[0]?.root ?? recent.workspace.uri;
			if (!this.isCloudCandidate(folder)) {
				return [];
			}
			const target = this.cloudConfiguration.get()?.getWorkspaceTarget(folder).get();
			if (target?.isPrivateRepository === false) {
				return [];
			}
			const repository = target?.workspace;
			return [{ recent, key: repository ? extUriIgnorePathCase.getComparisonKey(repository) : getComparisonKey(folder) }];
		});
		const localRepositoryKeys = new Set(candidates
			.filter(({ recent }) => recent.workspace.group === SESSION_WORKSPACE_GROUP_LOCAL)
			.map(({ key }) => key));
		const seen = new Set<string>();
		return candidates.flatMap(({ recent, key }) => {
			if (recent.workspace.group !== SESSION_WORKSPACE_GROUP_LOCAL && localRepositoryKeys.has(key)) {
				return [];
			}
			if (seen.has(key)) {
				return [];
			}
			seen.add(key);
			return [recent];
		});
	}

	protected override _buildItems(): IActionListItem<IWorkspacePickerItem>[] {
		const configuration = this.cloudConfiguration.get();
		if (this.cloudMode?.get()) {
			const repositories = super._buildItems().flatMap(item => {
				const folder = item.item?.folderUri;
				const target = folder && configuration?.getWorkspaceTarget(folder).get();
				if (!folder || !this.isCloudCandidate(folder)) {
					return [];
				}
				if (target?.isPrivateRepository === false) {
					return [];
				}
				const reason = target?.pending
					? localize('automation.form.checkingRepository', "Checking repository access...")
					: target?.disabledReason
					?? (!target?.workspace ? localize('automation.form.githubRepositoryRequired', "Cloud automations require a supported repository on GitHub.com.") : undefined)
					?? (item.disabled ? localize('automation.form.workspaceUnavailable', "The workspace provider is unavailable.") : undefined);
				const repositoryLabel = target?.repositoryLabel;
				const availabilityDescription = repositoryLabel && reason
					? localize('automation.form.repositoryAvailabilityDescription', "{0}. {1}", repositoryLabel, reason)
					: repositoryLabel ?? reason;
				const location = typeof item.description === 'string' && item.description ? item.description : undefined;
				// The location is not shown inline, but it distinguishes repositories with the same name.
				const name = location ? localize('automation.form.repositoryAriaLabel', "{0}, {1}", item.label ?? '', location) : item.label ?? '';
				const ariaLabel = reason
					? localize('automation.form.disabledRepositoryAriaLabel', "{0}, unavailable. {1}", name, reason)
					: location ? name : item.item?.ariaLabel;
				return [{
					...item,
					item: { ...item.item, ariaLabel },
					submenuActions: undefined,
					onRemove: undefined,
					toolbarActions: undefined,
					iconClasses: undefined,
					disabled: reason !== undefined,
					description: undefined,
					filterText: repositoryLabel ?? location,
					ariaDescription: availabilityDescription,
					tooltip: availabilityDescription,
					hover: availabilityDescription ? { content: availabilityDescription, panelClassName: 'automation-cloud-repository-hover' } : undefined,
					className: 'automation-cloud-repository',
					group: { title: '', icon: Codicon.repo },
				}];
			});
			const items: IActionListItem<IWorkspacePickerItem>[] = repositories.length ? repositories : [{
				kind: ActionListItemKind.Action,
				label: localize('automation.form.noGitRepositories', "No known Git repositories"),
				disabled: true,
				item: { id: 'automation.noGitRepositories' },
			}];
			items.push({ kind: ActionListItemKind.Separator, label: '' }, {
				kind: ActionListItemKind.Action,
				label: localize('automation.form.addRepository', "Add repository"),
				group: { title: '', icon: Codicon.github },
				item: { id: 'automation.addRepository' },
			});
			return items;
		}
		// An automation runs in a folder, not in a workspace file
		const items = super._buildItems().filter(item => item.item?.folderUri?.scheme !== GITHUB_REMOTE_FILE_SCHEME && !item.item?.opensWorkspaceFile && !item.item?.createsWorkspace);
		const noWorkspace: IActionListItem<IWorkspacePickerItem> = {
			kind: ActionListItemKind.Action,
			label: this._getNoWorkspaceLabel(),
			description: localize('automation.form.noWorkspace.description', "Run without a backing workspace"),
			group: { title: '', icon: Codicon.commentDiscussion },
			item: {
				checked: this.targetModel?.isQuickChat || undefined,
				run: () => this.targetModel?.setQuickChat(true),
			},
		};
		return items.length > 0
			? [noWorkspace, { kind: ActionListItemKind.Separator, label: '' }, ...items]
			: [noWorkspace];
	}

	protected override async _dispatchPickerItem(item: IWorkspacePickerItem): Promise<boolean> {
		if (this.disabledReason !== undefined) {
			return false;
		}
		const generation = ++this.selectionGeneration;
		this.repositorySelection.clear();
		const resources = new DisposableStore();
		this.repositorySelection.value = resources;
		const token = cancelOnDispose(resources);
		try {
			const configuration = this.cloudConfiguration.get();
			if (this.cloudMode?.get() && item.folderUri) {
				const target = configuration?.getWorkspaceTarget(item.folderUri).get();
				if (!target?.workspace || target.pending || target.disabledReason) {
					throw new Error(target?.disabledReason ?? localize('automation.form.repositoryRequired', "Cloud automations cannot be managed for this repository."));
				}
				// A checkout that no provider can run Cloud from is selected through its repository instead.
				if (item.folderUri.scheme !== GITHUB_REMOTE_FILE_SCHEME && !this.offersCloud(item.folderUri, configuration)) {
					item = { folderUri: target.workspace };
				}
			}
			if (item.id === 'automation.addRepository') {
				if (!configuration) {
					throw new Error(localize('automation.form.cloudUnavailable', "Cloud automations are unavailable."));
				}
				const folderUri = await configuration.pickWorkspace(token);
				if (!folderUri || token.isCancellationRequested || generation !== this.selectionGeneration) {
					return false;
				}
				item = { folderUri };
			}
			if (item.folderUri?.scheme === GITHUB_REMOTE_FILE_SCHEME) {
				if (!configuration) {
					throw new Error(localize('automation.form.cloudUnavailable', "Cloud automations are unavailable."));
				}
				const target = await waitForState(configuration.getWorkspaceTarget(item.folderUri), target => !target.pending, undefined, token);
				if (!target.workspace || target.disabledReason) {
					throw new Error(target.disabledReason ?? localize('automation.form.repositoryUnsupported', "Cloud automations cannot be managed for this repository."));
				}
				if (configuration !== this.cloudConfiguration.get()) {
					return false;
				}
			}
			if (!await this.onWillSelectWorkspace() || token.isCancellationRequested || generation !== this.selectionGeneration) {
				return false;
			}
			this.selectingRepository = item.folderUri?.scheme === GITHUB_REMOTE_FILE_SCHEME;
			if (this.selectingRepository && item.folderUri) {
				const repositoryUri = item.folderUri;
				const workspace = this.sessionsProvidersService.getProviders()
					.map(provider => provider.resolveWorkspace(repositoryUri))
					.find(workspace => workspace !== undefined);
				const related = workspace && this._findRelatedLocalWorkspace(workspace);
				if (related && this.offersCloud(related.workspace.folders[0].root, configuration)) {
					item = { folderUri: related.workspace.folders[0].root, providerId: related.providerId };
				}
			}
			const applied = await super._dispatchPickerItem(item);
			const selectedFolder = this.selectedFolderUri;
			if (applied && selectedFolder && (item.folderUri || item.browseActionIndex !== undefined)) {
				this.targetModel?.setQuickChat(false, selectedFolder);
			}
			return applied;
		} catch (error) {
			if (!isCancellationError(error) && !token.isCancellationRequested) {
				this.onSelectionError(error instanceof Error ? error : new Error(getErrorMessage(error)));
			}
			return false;
		} finally {
			if (this.repositorySelection.value === resources) {
				this.selectingRepository = false;
				this.repositorySelection.clear();
			}
		}
	}

	protected override _isSelectedFolder(folderUri: URI | undefined): boolean {
		return !this.targetModel?.isQuickChat && super._isSelectedFolder(folderUri);
	}

	/**
	 * The mobile sheet shows descriptions as text and has no hover, so repository rows carry their identity and reason
	 * instead of the info icon. Add repository comes first because the sheet focuses its first row, which may be disabled.
	 */
	protected _buildMobileItems(): IActionListItem<IWorkspacePickerItem>[] {
		const items = this._buildItems().map(item => item.className === 'automation-cloud-repository' && item.ariaDescription
			? { ...item, description: item.ariaDescription }
			: item);
		const addRepository = items.findIndex(item => item.item?.id === 'automation.addRepository');
		return addRepository < 0 ? items : [items[addRepository], ...items.filter((item, index) => index !== addRepository && item.kind !== ActionListItemKind.Separator)];
	}

	/** A matching checkout is only usable when a provider can still run the cloud session type from it. */
	private offersCloud(folderUri: URI, configuration: IAutomationProviderConfiguration | undefined): boolean {
		return !!configuration && this.sessionsProvidersService.getProviders().some(provider => provider.resolveWorkspace(folderUri)
			&& provider.getSessionTypes(folderUri).some(type => configuration.sessionTypes.includes(type.id)));
	}

	protected override _renderTriggerLabel(trigger: HTMLElement): void {
		DOM.clearNode(trigger);
		const workspace = this.selectedResolved?.workspace;
		const noWorkspace = this.targetModel?.isQuickChat === true;
		const label = noWorkspace
			? this._getNoWorkspaceLabel()
			: workspace?.label ?? (this.cloudMode?.get()
				? localize('automation.form.selectRepository', "Select a repository")
				: localize('automation.form.selectWorkspace', "Select workspace"));
		const icon = noWorkspace ? Codicon.commentDiscussion : workspace?.icon ?? DEFAULT_SESSION_WORKSPACE_ICON;

		trigger.setAttribute('aria-label', workspace || noWorkspace
			? localize('automation.form.workspacePicker.selectedAriaLabel', "Automation target, {0}", label)
			: this.cloudMode?.get()
				? localize('automation.form.workspacePicker.pickRepositoryAriaLabel', "Pick a repository for this automation")
				: localize('automation.form.workspacePicker.pickAriaLabel', "Pick a workspace for this automation"));
		const disabled = this.disabledReason !== undefined;
		trigger.setAttribute('aria-disabled', String(disabled));
		trigger.tabIndex = disabled ? -1 : 0;
		trigger.parentElement?.classList.toggle('disabled', disabled);
		if (disabled) {
			trigger.removeAttribute('aria-haspopup');
			trigger.setAttribute('aria-expanded', 'false');
			trigger.setAttribute('aria-label', localize('automation.form.workspacePicker.disabledAriaLabel', "Automation target, {0}. {1}", label, this.disabledReason));
		} else {
			trigger.setAttribute('aria-haspopup', 'listbox');
		}

		const renderedIcon = DOM.append(trigger, renderIcon(icon));
		renderedIcon.setAttribute('aria-hidden', 'true');
		DOM.append(trigger, $('span.sessions-chat-dropdown-label', undefined, label));
		if (!disabled) {
			const chevron = DOM.append(trigger, renderIcon(Codicon.chevronDownCompact));
			chevron.classList.add('sessions-chat-dropdown-chevron');
			chevron.setAttribute('aria-hidden', 'true');
		}
	}

	protected override _getAllBrowseActions(): ISessionWorkspaceBrowseAction[] {
		return super._getAllBrowseActions().filter(a => a.group === SESSION_WORKSPACE_GROUP_LOCAL);
	}
}

export class MobileAutomationsWorkspacePicker extends AutomationsWorkspacePicker {
	private layoutService: IWorkbenchLayoutService | undefined;
	private readonly pendingPicker = this._register(new MutableDisposable<DisposableStore>());

	setLayoutService(layoutService: IWorkbenchLayoutService): void {
		this.layoutService = layoutService;
	}

	override showPicker(force = false, anchor?: HTMLElement): void {
		if (this.disabledReason !== undefined) {
			return;
		}
		const triggerElement = anchor ?? this._triggerElement;
		if (!triggerElement || !this.layoutService || !shouldUseMobileWorkspacePickerSheet(this.layoutService)) {
			super.showPicker(force, anchor);
			return;
		}
		this.pendingPicker.clear();
		const pending = new DisposableStore();
		this.pendingPicker.value = pending;
		const cancellation = cancelOnDispose(pending);
		pending.add(toDisposable(() => {
			triggerElement.removeAttribute('aria-busy');
		}));
		triggerElement.setAttribute('aria-busy', 'true');
		void this.showReadyMobilePicker(triggerElement, this.layoutService, cancellation).catch(error => {
			if (!isCancellationError(error)) {
				this.onSelectionError(error instanceof Error ? error : new Error(getErrorMessage(error)));
			}
		}).finally(() => {
			if (this.pendingPicker.value === pending) {
				this.pendingPicker.clear();
			}
		});
	}

	private async showReadyMobilePicker(trigger: HTMLElement, layoutService: IWorkbenchLayoutService, token: CancellationToken): Promise<void> {
		if (!await this.waitForWorkspaceTargets(token) || !trigger.isConnected || this.disabledReason !== undefined) {
			return;
		}
		trigger.removeAttribute('aria-busy');
		await showMobileWorkspacePickerSheet(
			layoutService, trigger, this._buildMobileItems(),
			item => { void this._dispatchPickerItem(item); }, this._getAllBrowseActions(),
			false, token, this.cloudMode?.get()
			? localize('automation.form.privateRepositoriesOnly', "Cloud automations are only supported for private repositories.")
			: undefined,
		);
	}
}

// Make Enter insert a newline in the dialog's editor (overrides ChatSubmitAction).
KeybindingsRegistry.registerCommandAndKeybindingRule({
	id: 'workbench.action.chat.automationsDialog.insertNewline',
	weight: KeybindingWeight.EditorContrib + 100,
	when: ContextKeyExpr.and(
		EditorContextKeys.textInputFocus,
		ChatContextKeys.inAutomationsDialog,
		SuggestContext.Visible.toNegated(),
	),
	primary: KeyCode.Enter,
	handler: (accessor) => {
		const editor = accessor.get(ICodeEditorService).getFocusedCodeEditor();
		editor?.trigger('keyboard', 'type', { text: '\n' });
	},
});
