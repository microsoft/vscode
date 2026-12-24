/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/automationDialog.css';
import * as DOM from '../../../../base/browser/dom.js';
import { Button, IButton } from '../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { DomScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { CodeWindow } from '../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { ScrollbarVisibility } from '../../../../base/common/scrollable.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { getAutomationAfterDate } from '../../../../platform/agentHost/common/automationDisableConditions.js';
import { AutomationDisableConditionKind } from '../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { defaultButtonStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IAutomationDescriptor, IAutomationSchedule } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { automationScheduleToLocal, automationScheduleToUTC } from '../../../../workbench/contrib/chat/common/automations/schedule.js';
import { IAutomationDialogResult, IAutomationDialogService, IShowAutomationDialogOptions } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { AutomationRepositoryOwnershipUnavailableError, IAutomationService, ICreateAutomationOptions, IUpdateAutomationOptions } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatViewFactory } from '../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { IAutomationSessionConfiguration } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { AutomationDialogMessageSource, AutomationSessionConfigurationCapture, buildAutomationDisableConditions, createAutomationTarget, getAutomationDialogProviders, IAutomationDialogMessage, IAutomationFormPresentation, IFormState, IValidationState, isAutomationDialogPopupTarget, registerAutomationDialogKeyboardNavigation, renderForm, updateSaveButtonState } from './automationDialog.js';
import { AutomationDialogTelemetry } from './automationTelemetry.js';

const $ = DOM.$;

/** Commands that keep working while the form is open; every other keybinding is blocked. */
export const automationDialogAllowableCommands = new Set([
	'workbench.action.quit',
	'workbench.action.reloadWindow',
	'copy',
	'cut',
	'paste',
	'editor.action.selectAll',
	'editor.action.clipboardCopyAction',
	'editor.action.clipboardCutAction',
	'editor.action.clipboardPasteAction',
	'hideCodeActionWidget',
	'clearFilterCodeActionWidget',
	'selectPrevCodeAction',
	'selectNextCodeAction',
	'acceptSelectedCodeAction',
	'previewSelectedCodeAction',
	'toggleSectionCodeAction',
	'collapseSectionCodeAction',
	'expandSectionCodeAction',
	'quickInput.next',
	'quickInput.previous',
	'quickInput.accept',
	'quickInput.hide',
	'workbench.action.closeQuickOpen',
]);

/** Where a surface that is already modal shows the form, instead of a second dialog on top of it. */
export interface IAutomationDialogInlineSlot {
	readonly container: HTMLElement;
	/** The surface's context, so its keybindings (for example Escape to close the form) apply inside the form. */
	readonly contextKeyService: IContextKeyService;
	/** Cancelled when the surface goes away, which closes the form without saving once a committing save finishes. */
	readonly token: CancellationToken;
	/** Called once when the form closes. */
	done(saved: boolean): void;
}

/** The form shown in an inline slot, which its surface asks before navigating away from, dismissing or replacing it. */
export interface IAutomationDialogInlineForm {
	/** Closes the form without saving unless a save is committing, and returns whether it closed. */
	tryClose(): boolean;
	/** The automation a create added, once its save has committed. */
	readonly created: IAutomationDescriptor | undefined;
}

/** A surface, such as the Automations modal, that shows the form while it is open. */
export interface IAutomationDialogInlineHost {
	/**
	 * Returns where to show `form`, `undefined` to show a dialog, or `'busy'` when the form the surface shows can't
	 * close, in which case no form opens.
	 */
	acquire(title: string, form: IAutomationDialogInlineForm): IAutomationDialogInlineSlot | 'busy' | undefined;
}

let inlineHost: IAutomationDialogInlineHost | undefined;

/** Shows the create and edit forms in `host` while it is registered. */
export function setAutomationDialogInlineHost(host: IAutomationDialogInlineHost): IDisposable {
	inlineHost = host;
	return toDisposable(() => {
		if (inlineHost === host) {
			inlineHost = undefined;
		}
	});
}

/** Labels and commands that a dialog presentation binds to its Save and Cancel buttons. */
export interface IAutomationDialogControls {
	readonly title: string;
	readonly saveLabel: string;
	readonly cancelLabel: string;
	save(): void;
	cancel(): void;
}

/** The Save and Cancel buttons that a dialog presentation rendered. */
export interface IAutomationDialogButtons {
	readonly save: IButton;
	readonly cancel: IButton;
}

/** Elements that a dialog presentation orders for Tab navigation. */
export interface IAutomationDialogFocusElements {
	readonly fields: readonly HTMLElement[];
	readonly notificationAction: HTMLElement | undefined;
	readonly save: HTMLElement | undefined;
	readonly cancel: HTMLElement | undefined;
}

/** What the shared form asks a presentation's surface to render. */
export interface IAutomationDialogSurfaceOptions {
	/** The workbench container that hosts the surface. */
	readonly container: HTMLElement;
	readonly title: string;
	/** Renders the notification center and any actions beside it. Must be called before {@link renderBody}. */
	renderFooter(container: HTMLElement): void;
	/** Renders the area above the form and the form itself. */
	renderBody(container: HTMLElement): void;
	/** Whether a save is being committed, during which the surface ignores dismissal. */
	isCommitting(): boolean;
	/** Called when the user dismisses the surface through its own controls, such as Escape or a close button. */
	onDidDismiss(): void;
}

/** The visible surface that hosts the form, created by a presentation. */
export interface IAutomationDialogSurface extends IDisposable {
	/** The element that holds focus while a save is committing. */
	readonly element: HTMLElement;
	/** Shows that a save is committing and disables the surface's own dismissal controls. */
	setCommitting(committing: boolean): void;
}

/** The open dialog, as seen by its presentation once it is visible. */
export interface IAutomationDialogShownContext {
	/** The workbench container that hosts the dialog. */
	readonly container: HTMLElement;
	readonly dialogElement: HTMLElement;
	/** Disposed when the dialog closes. */
	readonly store: DisposableStore;
	/** Whether a save is being committed, during which the dialog ignores dismissal. */
	isCommitting(): boolean;
	focusFirst(): void;
	/** Dismisses the dialog without saving. */
	close(): void;
}

/**
 * Owns the Automations create/edit dialog in the sessions layer, where the
 * session-type provider it needs already lives. The workbench list widget
 * depends only on {@link IAutomationDialogService}.
 *
 * Each workbench entry registers its own subclass, which decides what
 * surface hosts the form, where Save and Cancel appear, how focus moves,
 * and how form fields are presented.
 */
export abstract class AutomationDialogService implements IAutomationDialogService {

	declare readonly _serviceBrand: undefined;

	protected abstract readonly formPresentation: IAutomationFormPresentation;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService protected readonly keybindingService: IKeybindingService,
		@IWorkbenchLayoutService protected readonly layoutService: IWorkbenchLayoutService,
		@ILogService private readonly logService: ILogService,
		@IHostService protected readonly hostService: IHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IAutomationService private readonly automationService: IAutomationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IHoverService private readonly hoverService: IHoverService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IChatViewFactory private readonly chatViewFactory: IChatViewFactory,
		@INotificationService private readonly notificationService: INotificationService,
	) { }

	/** Creates and shows the surface that hosts the form. */
	protected abstract createSurface(options: IAutomationDialogSurfaceOptions): IAutomationDialogSurface;

	/** Shows the read-only summary of a one-time automation, which the form cannot edit, until the user closes it. */
	protected abstract showOneTimeAutomation(title: string, details: readonly string[]): Promise<void>;

	/** Renders actions beside the notification center. Returns Save and Cancel if this presentation puts them there. */
	protected abstract renderFooterActions(container: HTMLElement, controls: IAutomationDialogControls, store: DisposableStore): IAutomationDialogButtons | undefined;

	/** Renders the area above the form. Returns Save and Cancel if this presentation puts them there. */
	protected abstract renderHeader(container: HTMLElement, controls: IAutomationDialogControls, store: DisposableStore): IAutomationDialogButtons | undefined;

	/** Orders the elements that Tab and Shift+Tab cycle through. */
	protected abstract getFocusOrder(elements: IAutomationDialogFocusElements): HTMLElement[];

	/** Called once the dialog is visible, to move focus and connect dismissal. */
	protected abstract didShowDialog(context: IAutomationDialogShownContext): void;

	async showAutomationDialog(options: IShowAutomationDialogOptions): Promise<IAutomationDialogResult | undefined> {
		const initialDefinition = options.existing ?? options.initialValues;
		if (initialDefinition?.schedule.interval === 'once') {
			await this.showOneTimeAutomation(initialDefinition.name, [
				localize('automation.dialog.oneTimeReadOnly', "This one-time automation preserves a captured request and cannot be edited or duplicated in this dialog. Use the available run or removal actions in Automations. Disabling a scheduled chat cancels it permanently."),
				localize('automation.dialog.oneTimeSchedule', "Scheduled for: {0}", initialDefinition.schedule.runAt ?? ''),
				initialDefinition.prompt,
				...(options.existing?.request?.attachments?.map(attachment => attachment.label) ?? []),
			]);
			return undefined;
		}
		const disposables = new DisposableStore();
		const existing = options.existing;
		const allowedProviders = getAutomationDialogProviders(this.automationService, existing);
		const initial = existing ?? options.initialValues;
		const timezoneOffset = new Date().getTimezoneOffset();
		const initialSchedule = initial && automationScheduleToLocal(initial.schedule, timezoneOffset);
		const isEdit = !!existing;
		const initialTarget = initial?.target;
		const initialWorkspaceTarget = initialTarget?.kind === 'workspace' ? initialTarget : undefined;
		const initialSessionConfiguration: IAutomationSessionConfiguration | undefined = initial ? {
			sessionTemplate: initial.sessionTemplate,
			modelId: initial.modelId,
			mode: initial.mode,
			permissionLevel: initial.permissionLevel,
		} : undefined;

		const state: IFormState = {
			name: initial?.name ?? '',
			ownership: initial?.ownership ?? 'user',
			interval: initialSchedule?.interval ?? 'daily',
			cronExpression: initialSchedule?.cronExpression ?? '',
			cronTimeZone: initialSchedule?.cronTimeZone,
			hour: initialSchedule?.scheduleHour ?? 9,
			minute: initialSchedule?.scheduleMinute ?? 0,
			day: initialSchedule?.scheduleDay ?? 1,
			isQuickChat: initialTarget === undefined || initialTarget.kind === 'quickChat',
			folderUri: initialWorkspaceTarget?.folderUri,
			providerId: initialTarget?.providerId,
			sessionTypeId: initialTarget?.sessionTypeId,
			isolationMode: initialWorkspaceTarget?.isolation.kind === 'default'
				? undefined
				: initialWorkspaceTarget?.isolation.kind === 'worktree' ? 'worktree' : 'workspace',
			branch: initialWorkspaceTarget?.isolation.kind === 'worktree' ? initialWorkspaceTarget.isolation.branch : undefined,
			enabled: initial?.enabled ?? true,
			endDate: getAutomationAfterDate(initial?.disableConditions),
			continueSession: initial?.continueSession === true,
			timeZone: initial?.schedule.timeZone,
			timezoneOffset,
			cloudTrigger: existing?.schedule.interval === 'custom' ? existing.cloudTrigger : undefined,
			initialActorWritePermission: existing?.cloudTrigger?.requireActorWritePermission,
			triggerExternalResource: existing?.externalResource,
		};

		const validation: IValidationState = { nameError: undefined, promptError: undefined, folderError: undefined, sessionTypeError: undefined, branchError: undefined };

		let saveButton: IButton | undefined;
		let cancelButton: IButton | undefined;
		let revalidate: () => void = () => { };
		let getPrompt: () => string = () => initial?.prompt ?? '';
		let getSessionConfiguration: (token: CancellationToken) => Promise<AutomationSessionConfigurationCapture> = async () => ({ kind: 'preserved', configuration: initialSessionConfiguration });
		let getBranch: () => string | undefined = () => initialWorkspaceTarget?.isolation.kind === 'worktree' ? initialWorkspaceTarget.isolation.branch : undefined;
		let waitForAutomationSessionSync: (token: CancellationToken) => Promise<void> = async () => { };
		let setSaving: (saving: boolean, committing?: boolean) => void = () => { };
		let setOwnership: (ownership: IFormState['ownership']) => void = () => { };
		let getCustomizationIds: () => readonly string[] | undefined = () => undefined;
		let waitForCustomizationChoices: (token: CancellationToken) => Promise<void> = async () => { };
		let progressBar: ProgressBar | undefined;
		let commitInProgress = false;
		let showSaveError: (message: string | undefined) => void = () => { };
		let focusSaveError: () => void = () => { };
		let getFocusableElements: () => readonly HTMLElement[] = () => [];
		let focusFirst: () => void = () => { };
		let setRepositoryWarningVisible: (visible: boolean) => void = () => { };
		const dialogMessages = new Map<AutomationDialogMessageSource, IAutomationDialogMessage>();
		let notificationCenter: HTMLElement | undefined;
		let notificationIcon: HTMLElement | undefined;
		let notificationText: HTMLElement | undefined;
		let notificationAction: Button | undefined;
		let activeNotificationAction: IAutomationDialogMessage['action'];
		let renderedNotification: { readonly source: AutomationDialogMessageSource; readonly severity: IAutomationDialogMessage['severity']; readonly text: string; readonly actionLabel: string | undefined } | undefined;
		const messagePriority: readonly AutomationDialogMessageSource[] = ['operationError', 'saveError', 'targetValidation', 'scheduleValidation', 'toolCatalogError', 'customizationsError', 'immutableSettings', 'repositoryWarning'];
		const updateNotificationCenter = () => {
			const candidate = messagePriority
				.map(source => ({ source, message: dialogMessages.get(source) }))
				.find(candidate => candidate.message !== undefined);
			const message = candidate?.message;
			if (!notificationCenter || !notificationIcon || !notificationText) {
				return;
			}
			activeNotificationAction = message?.action;
			const next = candidate && message ? { source: candidate.source, severity: message.severity, text: message.text, actionLabel: message.action?.label } : undefined;
			if (renderedNotification?.source === next?.source
				&& renderedNotification?.severity === next?.severity
				&& renderedNotification?.text === next?.text
				&& renderedNotification?.actionLabel === next?.actionLabel) {
				return;
			}
			renderedNotification = next;
			if (message) {
				DOM.show(notificationCenter);
				notificationCenter.setAttribute('aria-hidden', 'false');
			} else {
				DOM.hide(notificationCenter);
				notificationCenter.setAttribute('aria-hidden', 'true');
			}
			notificationCenter.classList.toggle('error', message?.severity === 'error');
			notificationCenter.classList.toggle('warning', message?.severity === 'warning');
			notificationCenter.classList.toggle('info', message?.severity === 'info');
			if (notificationAction) {
				notificationAction.label = message?.action?.label ?? '';
				DOM.setVisibility(!!message?.action, notificationAction.element);
			}
			if (!message) {
				return;
			}
			notificationCenter.setAttribute('role', message.severity === 'error' ? 'alert' : 'status');
			DOM.clearNode(notificationIcon);
			DOM.append(notificationIcon, renderIcon(message.severity === 'error' ? Codicon.error : message.severity === 'warning' ? Codicon.warning : Codicon.info)).setAttribute('aria-hidden', 'true');
			notificationText.textContent = message.text;
		};
		const setDialogMessage = (source: AutomationDialogMessageSource, message: IAutomationDialogMessage | undefined) => {
			if (message) {
				dialogMessages.set(source, message);
			} else {
				dialogMessages.delete(source);
			}
			updateNotificationCenter();
		};
		let saveInProgress = false;
		const saveCancellation = disposables.add(new MutableDisposable<CancellationTokenSource>());
		const completion = new DeferredPromise<IAutomationDialogResult | undefined>();

		const title = isEdit
			? localize('automation.dialog.editTitle', "Edit automation")
			: localize('automation.dialog.createTitle', "New automation");
		let created: IAutomationDescriptor | undefined;
		const inline = inlineHost?.acquire(title, {
			tryClose: () => {
				closeDialog(undefined);
				return completion.isSettled;
			},
			get created() { return created; },
		});
		if (inline === 'busy') {
			disposables.dispose();
			return undefined;
		}
		const dialogTelemetry = new AutomationDialogTelemetry(this.telemetryService, isEdit ? 'update' : 'create');

		const saveButtonLabel = isEdit ? localize('automation.dialog.save', "Save") : localize('automation.dialog.create', "Create");
		const cancelButtonLabel = localize('automation.dialog.cancel', "Cancel");
		const savingButtonLabel = localize('automation.dialog.saving', "Saving…");
		const captureErrorMessage = localize('automation.dialog.captureError', "The automation wasn't saved because its session configuration couldn't be captured. Check the provider connection and try again.");
		const buildResult = (sessionConfigurationCapture: Exclude<AutomationSessionConfigurationCapture, { readonly kind: 'failed' }>): IAutomationDialogResult | undefined => {
			const localSchedule: IAutomationSchedule = {
				interval: state.interval,
				scheduleHour: state.hour,
				scheduleMinute: state.minute,
				scheduleDay: state.day,
				...(state.interval === 'cron' ? { cronExpression: state.cronExpression, cronTimeZone: state.cronTimeZone } : {}),
			};
			const schedule = state.timeZone === 'UTC' ? automationScheduleToUTC(localSchedule, timezoneOffset) : localSchedule;
			const prompt = getPrompt();
			const sessionConfiguration = sessionConfigurationCapture.configuration;
			const sessionTemplate = sessionConfiguration?.sessionTemplate;
			const target = createAutomationTarget(state, getBranch());
			const customizationIds = getCustomizationIds();
			if (!target) {
				return undefined;
			}
			const disableConditions = buildAutomationDisableConditions(state.endDate);
			const continueSession = target.providerId && this.automationService.supportsContinueSession?.(target.providerId) ? { continueSession: state.continueSession === true } : {};
			if (existing) {
				const patch: IUpdateAutomationOptions = {
					name: state.name,
					prompt,
					...(!state.cloudTrigger && (existing.schedule.timeZone !== 'UTC' || state.interval !== initialSchedule?.interval || state.hour !== initialSchedule?.scheduleHour
						|| state.minute !== initialSchedule?.scheduleMinute || state.day !== initialSchedule?.scheduleDay) ? { schedule } : {}),
					...(state.cloudTrigger && !state.triggerReadOnly && !equals(state.cloudTrigger, existing.cloudTrigger) ? { cloudTrigger: state.cloudTrigger } : {}),
					target,
					...(sessionConfigurationCapture.kind === 'captured' ? {
						sessionTemplate: sessionTemplate ?? null,
					} : {}),
					...(state.endDate !== getAutomationAfterDate(existing.disableConditions) ? { disableConditions } : {}),
					...continueSession,
					...(customizationIds !== undefined ? { customizationIds } : {}),
				};
				return { kind: 'update', id: existing.id, value: patch };
			}
			const createDisableConditions = [
				...initial?.disableConditions?.filter(condition => condition.kind !== AutomationDisableConditionKind.AfterDate) ?? [],
				...disableConditions,
			];
			const create: ICreateAutomationOptions = {
				...(this.automationService.getProviderConfiguration?.(state.providerId) && state.ownership === 'repository' ? { ownership: state.ownership } : {}),
				name: state.name.trim() ? state.name : deriveAutomationName(prompt),
				prompt,
				schedule,
				...(state.timeZone === 'UTC' && state.cloudTrigger ? { cloudTrigger: state.cloudTrigger } : {}),
				target,
				...(sessionTemplate
					? { sessionTemplate }
					: sessionConfiguration ? {
						...(sessionConfiguration.modelId !== undefined ? { modelId: sessionConfiguration.modelId } : {}),
						...(sessionConfiguration.mode !== undefined ? { mode: sessionConfiguration.mode } : {}),
						...(sessionConfiguration.permissionLevel !== undefined ? { permissionLevel: sessionConfiguration.permissionLevel } : {}),
					} : {}),
				enabled: state.enabled,
				...(createDisableConditions.length > 0 ? { disableConditions: createDisableConditions } : {}),
				...continueSession,
				...(customizationIds !== undefined ? { customizationIds } : {}),
			};
			return { kind: 'create', value: create };
		};

		const closeDialog = (result: IAutomationDialogResult | undefined) => {
			if (completion.isSettled || (commitInProgress && result === undefined)) {
				return;
			}
			dialogTelemetry.complete(result !== undefined);
			saveCancellation.value?.cancel();
			void completion.complete(result);
			surface.dispose();
			inline?.done(result !== undefined);
		};

		const save = async () => {
			if (saveInProgress) {
				return;
			}
			revalidate();
			if (state.targetPending) {
				return;
			}
			if (validation.nameError || validation.promptError || validation.folderError || validation.sessionTypeError || validation.branchError || validation.scheduleError || validation.cronError || validation.endDateError
				|| (state.interval === 'cron' && !state.cronExpression?.trim())) {
				dialogTelemetry.validationFailed();
				return;
			}
			if ((!state.isQuickChat && !state.folderUri) || !state.sessionTypeId || (state.isQuickChat && !state.providerId)) {
				dialogTelemetry.validationFailed();
				return;
			}

			saveInProgress = true;
			setDialogMessage('operationError', undefined);
			showSaveError(undefined);
			setSaving(true);
			progressBar?.infinite().show();
			if (saveButton) {
				saveButton.enabled = false;
				saveButton.label = savingButtonLabel;
			}
			cancelButton?.focus();
			const cancellation = new CancellationTokenSource();
			saveCancellation.value = cancellation;
			let shouldClose = false;
			let shouldFocusError = false;
			try {
				await waitForAutomationSessionSync(cancellation.token);
				await waitForCustomizationChoices(cancellation.token);
				const sessionConfigurationCapture = await getSessionConfiguration(cancellation.token);
				if (sessionConfigurationCapture.kind === 'failed') {
					dialogTelemetry.captureFailed();
					showSaveError(captureErrorMessage);
					shouldFocusError = true;
					return;
				}
				revalidate();
				if (state.targetPending || validation.sessionTypeError || validation.scheduleError || validation.endDateError) {
					return;
				}
				const result = buildResult(sessionConfigurationCapture);
				if (result) {
					if (options.commit) {
						// An inline form that closed while the save prepared, such as when its surface took a close, must not commit.
						if (inline && cancellation.token.isCancellationRequested) {
							return;
						}
						commitInProgress = true;
						setSaving(true, true);
						if (cancelButton) {
							cancelButton.enabled = false;
						}
						surface.setCommitting(true);
						surface.element.focus();
						const committed = await options.commit(result);
						if (result.kind === 'create' && committed) {
							created = committed;
						}
						commitInProgress = false;
					}
					shouldClose = true;
					closeDialog(result);
				}
			} catch (error) {
				if (commitInProgress || (!isCancellationError(error) && !cancellation.token.isCancellationRequested)) {
					this.logService.error('[AutomationDialog] Failed to save automation.', error);
					if (!commitInProgress) {
						dialogTelemetry.captureFailed();
					}
					const message = commitInProgress ? getErrorMessage(error) : captureErrorMessage;
					if (!isEdit && state.ownership === 'repository' && error instanceof AutomationRepositoryOwnershipUnavailableError) {
						setOwnership('user');
					}
					if (commitInProgress && inline?.token.isCancellationRequested) {
						// The surface closed while the save committed, so the form can't show the error.
						this.notificationService.error(localize('automation.dialog.saveFailedAfterClose', "Automation '{0}' wasn't saved. {1}", state.name.trim(), message));
					} else {
						showSaveError(message);
						shouldFocusError = true;
					}
				}
			} finally {
				if (saveCancellation.value === cancellation) {
					saveCancellation.clear();
				}
				saveInProgress = false;
				commitInProgress = false;
				if (inline?.token.isCancellationRequested) {
					closeDialog(undefined);
				}
				if (!shouldClose && !completion.isSettled) {
					surface.setCommitting(false);
					if (cancelButton) {
						cancelButton.enabled = true;
					}
					progressBar?.stop().hide();
					setSaving(false);
					if (saveButton) {
						saveButton.label = saveButtonLabel;
					}
					revalidate();
					if (shouldFocusError) {
						focusSaveError();
					}
				}
			}
		};

		const activeContainer = this.layoutService.activeContainer;
		const controls: IAutomationDialogControls = {
			title,
			saveLabel: saveButtonLabel,
			cancelLabel: cancelButtonLabel,
			save: () => void save(),
			cancel: () => closeDialog(undefined),
		};
		const adoptButtons = (buttons: IAutomationDialogButtons | undefined) => {
			if (buttons) {
				saveButton = buttons.save;
				cancelButton = buttons.cancel;
			}
		};
		// Inline, the surface is already modal, so only the prompt editor's popups (suggest, hovers) are lifted above it.
		disposables.add(addOpenClass(activeContainer, inline ? 'automation-dialog-inline-open' : 'automation-dialog-open'));
		const surfaceOptions: IAutomationDialogSurfaceOptions = {
			container: activeContainer,
			title,
			isCommitting: () => commitInProgress,
			onDidDismiss: () => closeDialog(undefined),
			renderFooter: container => {
				notificationCenter = DOM.append(container, $('.automation-dialog-notification-center', {
					id: 'automation-dialog-notification-center',
					'aria-live': 'polite',
					'aria-atomic': 'true',
					tabindex: '-1',
				}));
				notificationIcon = DOM.append(notificationCenter, $('span.automation-dialog-notification-icon'));
				notificationText = DOM.append(notificationCenter, $('span.automation-dialog-notification-text'));
				notificationAction = disposables.add(new Button(notificationCenter, { ...defaultButtonStyles, secondary: true }));
				disposables.add(notificationAction.onDidClick(() => activeNotificationAction?.run()));
				disposables.add(DOM.addDisposableListener(notificationCenter, DOM.EventType.MOUSE_DOWN, event => {
					if (!notificationAction?.element.contains(event.target as Node)) {
						event.preventDefault();
					}
				}));
				DOM.hide(notificationAction.element);
				DOM.hide(notificationCenter);
				if (!isEdit || state.ownership === 'repository') {
					const repositoryWarning = isEdit
						? localize('automation.owner.repositoryEditWarning', "This automation is visible to everyone with repository access, and can be edited by anyone with write access.")
						: localize('automation.owner.repositoryCreateWarning', "This automation will be visible to everyone with repository access, and can be edited by anyone with write access.");
					setRepositoryWarningVisible = visible => {
						setDialogMessage('repositoryWarning', visible ? { severity: 'warning', text: repositoryWarning } : undefined);
					};
					setRepositoryWarningVisible(state.ownership === 'repository');
				}
				adoptButtons(this.renderFooterActions(container, controls, disposables));
			},
			renderBody: container => {
				const progressHost = DOM.append(container, $('.automation-dialog-progress'));
				progressBar = disposables.add(new ProgressBar(progressHost, defaultProgressBarStyles));
				progressBar.hide();

				adoptButtons(this.renderHeader(container, controls, disposables));

				const scrollable = $('.automation-dialog-scrollable');
				const formPane = DOM.append(scrollable, $('.automation-form-pane'));
				DOM.append(container, this.formPresentation.nativeScrollbar ? scrollable : createFormScrollbar(scrollable, formPane, DOM.getWindow(container), disposables));
				const form = DOM.append(formPane, $('.automation-form'));
				const handle = renderForm(form, state, disposables, validation, () => revalidate(), this.instantiationService, inline?.contextKeyService ?? this.contextKeyService, this.contextViewService, this.configurationService, this.layoutService, this.logService, this.sessionsManagementService, this.workspaceTrustRequestService, initial?.prompt ?? '', initialTarget, initialSessionConfiguration, allowedProviders, providerId => this.automationService.getProviderConfiguration?.(providerId), isEdit, { service: this.automationService, hoverService: this.hoverService, existingId: existing?.id }, error => setDialogMessage('operationError', { severity: 'error', text: getErrorMessage(error) }), this.quickInputService, setRepositoryWarningVisible, setDialogMessage, () => notificationCenter?.focus(), this.chatViewFactory.inputEditorOptions, this.formPresentation);
				getPrompt = handle.getPrompt;
				getSessionConfiguration = handle.getSessionConfiguration;
				getBranch = handle.getBranch;
				waitForAutomationSessionSync = handle.waitForAutomationSessionSync;
				setSaving = handle.setSaving;
				setOwnership = handle.setOwnership;
				getCustomizationIds = handle.getCustomizationIds;
				waitForCustomizationChoices = handle.waitForCustomizationChoices;
				showSaveError = handle.showSaveError;
				focusSaveError = handle.focusSaveError;
				getFocusableElements = handle.getFocusableElements;
				const keyboardNavigation = disposables.add(registerAutomationDialogKeyboardNavigation(
					DOM.getWindow(container),
					() => this.getFocusOrder({
						fields: getFocusableElements(),
						notificationAction: notificationAction?.element,
						save: saveButton?.element,
						cancel: cancelButton?.element,
					}),
					isAutomationDialogPopupTarget,
					() => !saveInProgress && handle.acceptPromptSuggestion(),
					() => !saveInProgress && handle.cancelInputPopup(),
					// Inline, the rest of the surface stays usable: only keys from inside the form are handled, and Tab past
					// the form's first or last control continues in the surface's order.
					inline ? target => surface.element.contains(target) : undefined,
				));
				focusFirst = keyboardNavigation.focusFirst;
				for (const type of [DOM.EventType.KEY_DOWN, DOM.EventType.KEY_UP]) {
					disposables.add(DOM.addDisposableListener(DOM.getWindow(container), type, (event: KeyboardEvent) => {
						if (commitInProgress && event.key === 'Escape') {
							DOM.EventHelper.stop(event, true);
							event.stopImmediatePropagation();
						}
					}, true));
				}
				const saveBlockedHover = disposables.add(new MutableDisposable());
				let saveBlockedMessage: string | undefined;
				revalidate = () => {
					handle.refreshDisableConditionsWarning();
					const providerAvailable = state.providerId !== undefined && allowedProviders.get().includes(state.providerId);
					updateSaveButtonState(saveButton, state, validation, form, getPrompt, getBranch, this.sessionsManagementService, providerAvailable, existing?.target.providerId, isEdit);
					handle.showTargetValidationError(validation.sessionTypeError);
					handle.showScheduleValidationError(validation.scheduleError);
					const blocked = handle.getSaveBlockedReason(validation.sessionTypeError, validation.scheduleError);
					if (saveButton && blocked?.message !== saveBlockedMessage) {
						saveBlockedMessage = blocked?.message;
						saveBlockedHover.value = blocked ? this.hoverService.setupDelayedHover(saveButton.element, { content: blocked.message, appearance: { showPointer: true } }) : undefined;
						if (blocked) {
							saveButton.element.setAttribute('aria-describedby', blocked.elementId);
						} else {
							saveButton.element.removeAttribute('aria-describedby');
						}
					}
					if (saveInProgress && saveButton) {
						saveButton.enabled = false;
					}
				};
				revalidate();
			},
		};
		const surface = disposables.add(inline ? createInlineAutomationDialogSurface(inline.container, surfaceOptions) : this.createSurface(surfaceOptions));
		if (inline) {
			disposables.add(inline.token.onCancellationRequested(() => closeDialog(undefined)));
		}

		try {
			this.didShowDialog({
				container: activeContainer,
				dialogElement: surface.element,
				store: disposables,
				isCommitting: () => commitInProgress,
				focusFirst: () => focusFirst(),
				close: () => closeDialog(undefined),
			});
			return await completion.p;
		} finally {
			disposables.dispose();
		}
	}
}

/**
 * Shows the VS Code scrollbar for `scrollable`, which holds `content`, and returns the element that takes its place.
 * The form still scrolls natively, by touch, by the paging keys and to reveal the focus; the stylesheet hides its
 * native scrollbar.
 */
function createFormScrollbar(scrollable: HTMLElement, content: HTMLElement, targetWindow: CodeWindow, store: DisposableStore): HTMLElement {
	const scrollbar = store.add(new DomScrollableElement(scrollable, {
		className: 'automation-dialog-scrollbar',
		horizontal: ScrollbarVisibility.Hidden,
		vertical: ScrollbarVisibility.Auto,
	}));
	scrollable.style.overflowY = 'auto';
	store.add(DOM.addDisposableListener(scrollable, DOM.EventType.SCROLL, () => scrollbar.setScrollPosition({ scrollTop: scrollable.scrollTop })));
	// The form changes height, such as when Advanced Settings expands, and the surface resizes with the window.
	// The scrollbar keeps the position the browser scrolled to, which a shorter form may have reduced.
	const resizeObserver = store.add(new DOM.DisposableResizeObserver('AutomationDialogScrollable', () => {
		const scrollTop = scrollable.scrollTop;
		scrollbar.scanDomNode();
		scrollbar.setScrollPosition({ scrollTop });
	}, targetWindow));
	store.add(resizeObserver.observe(scrollable));
	store.add(resizeObserver.observe(content));
	return scrollbar.getDomNode();
}

/**
 * The form's body and footer shown in a surface that is already modal, keeping the dialog's
 * call order (footer, then body). The surface owns Escape through a keybinding, so suggest
 * widgets and pickers inside the form still close first.
 */
function createInlineAutomationDialogSurface(host: HTMLElement, options: IAutomationDialogSurfaceOptions): IAutomationDialogSurface {
	const element = DOM.append(host, $('.automation-dialog.automation-dialog-inline', { role: 'region', 'aria-label': options.title, tabindex: '-1' }));
	const body = DOM.append(element, $('.automation-dialog-body.automation-dialog-inline-body'));
	const footerRow = DOM.append(element, $('.automation-dialog-inline-footer.dialog-buttons-row.automation-dialog-footer-row'));
	options.renderFooter(DOM.append(footerRow, $('.dialog-buttons.automation-dialog-footer-actions')));
	options.renderBody(body);
	return {
		element,
		setCommitting: committing => element.classList.toggle('committing', committing),
		dispose: () => element.remove(),
	};
}

const openClassCounts = new WeakMap<HTMLElement, Map<string, number>>();

/** Marks `container` with `className` until every open form that marked it closes, such as a form another replaced. */
function addOpenClass(container: HTMLElement, className: string): IDisposable {
	let counts = openClassCounts.get(container);
	if (!counts) {
		counts = new Map();
		openClassCounts.set(container, counts);
	}
	const classCounts = counts;
	classCounts.set(className, (classCounts.get(className) ?? 0) + 1);
	container.classList.add(className);
	return toDisposable(() => {
		const remaining = (classCounts.get(className) ?? 1) - 1;
		if (remaining > 0) {
			classCounts.set(className, remaining);
		} else {
			classCounts.delete(className);
			container.classList.remove(className);
		}
	});
}

function deriveAutomationName(prompt: string): string {
	const text = prompt.trim().replace(/\s+/g, ' ');
	const maxLength = 50;
	const characters = Array.from(text);
	if (characters.length <= maxLength) {
		return text;
	}
	const prefix = characters.slice(0, maxLength).join('');
	const wordBoundary = text.lastIndexOf(' ', prefix.length);
	return wordBoundary > 0 ? text.slice(0, wordBoundary) : prefix;
}
