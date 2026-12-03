/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/automationDialog.css';
import * as DOM from '../../../../base/browser/dom.js';
import { Button, ButtonBar, IButton } from '../../../../base/browser/ui/button/button.js';
import { Dialog, IDialogOptions } from '../../../../base/browser/ui/dialog/dialog.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../base/common/platform.js';
import { equals } from '../../../../base/common/objects.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IWorkspaceTrustRequestService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { getAutomationAfterDate } from '../../../../platform/agentHost/common/automationDisableConditions.js';
import { AutomationDisableConditionKind } from '../../../../platform/agentHost/common/state/protocol/channels-automation/state.js';
import { defaultButtonStyles, defaultDialogStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IAutomationSchedule } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { automationScheduleToLocal, automationScheduleToUTC } from '../../../../workbench/contrib/chat/common/automations/schedule.js';
import { IAutomationDialogResult, IAutomationDialogService, IShowAutomationDialogOptions } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { AutomationRepositoryOwnershipUnavailableError, IAutomationService, ICreateAutomationOptions, IUpdateAutomationOptions } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatViewFactory } from '../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { IAutomationSessionConfiguration } from '../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { AutomationDialogMessageSource, AutomationSessionConfigurationCapture, buildAutomationDisableConditions, createAutomationTarget, getAutomationDialogProviders, IAutomationDialogMessage, IFormState, IValidationState, isAutomationDialogPopupTarget, registerAutomationDialogKeyboardNavigation, renderForm, shouldPassThroughAutomationDialogCommand, updateSaveButtonState } from './automationDialog.js';
import { AutomationDialogTelemetry } from './automationTelemetry.js';

const $ = DOM.$;

const automationDialogAllowableCommands = new Set([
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
	/** Cancelled when the surface navigates away, which closes the form without saving. */
	readonly token: CancellationToken;
	/** Called once when the form closes. */
	done(saved: boolean): void;
}

/** A surface, such as the Automations modal, that shows the form while it is open. */
export interface IAutomationDialogInlineHost {
	/** Returns where to show the form, or `undefined` to show a dialog. */
	acquire(title: string): IAutomationDialogInlineSlot | undefined;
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

/**
 * Owns the Automations create/edit dialog in the sessions layer, where the
 * session-type provider it needs already lives. The workbench list widget
 * depends only on {@link IAutomationDialogService}.
 */
export class AutomationDialogService implements IAutomationDialogService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@ILogService private readonly logService: ILogService,
		@IHostService private readonly hostService: IHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IWorkspaceTrustRequestService private readonly workspaceTrustRequestService: IWorkspaceTrustRequestService,
		@IAutomationService private readonly automationService: IAutomationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IHoverService private readonly hoverService: IHoverService,
		@IQuickInputService private readonly quickInputService: IQuickInputService,
		@IChatViewFactory private readonly chatViewFactory: IChatViewFactory,
	) { }

	async showAutomationDialog(options: IShowAutomationDialogOptions): Promise<IAutomationDialogResult | undefined> {
		const disposables = new DisposableStore();
		const initialDefinition = options.existing ?? options.initialValues;
		if (initialDefinition?.schedule.interval === 'once') {
			const dialog = disposables.add(new Dialog(
				this.layoutService.activeContainer,
				initialDefinition.name,
				[localize('automation.dialog.close', "Close")],
				createWorkbenchDialogOptions({
					type: 'info',
					detail: [
						localize('automation.dialog.oneTimeReadOnly', "This one-time automation preserves a captured request and cannot be edited or duplicated in this dialog. Use the available run or removal actions in Automations. Disabling a scheduled chat cancels it permanently."),
						localize('automation.dialog.oneTimeSchedule', "Scheduled for: {0}", initialDefinition.schedule.runAt ?? ''),
						initialDefinition.prompt,
						...(options.existing?.request?.attachments?.map(attachment => attachment.label) ?? []),
					].join('\n\n'),
				}, this.keybindingService, this.layoutService, this.hostService),
			));
			try {
				await dialog.show();
			} finally {
				disposables.dispose();
			}
			return undefined;
		}
		const existing = options.existing;
		const allowedProviders = getAutomationDialogProviders(this.automationService, existing);
		const initial = existing ?? options.initialValues;
		const timezoneOffset = new Date().getTimezoneOffset();
		const initialSchedule = initial && automationScheduleToLocal(initial.schedule, timezoneOffset);
		const isEdit = !!existing;
		const dialogTelemetry = new AutomationDialogTelemetry(this.telemetryService, isEdit ? 'update' : 'create');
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
		let dialogElement: HTMLElement | undefined;
		let closeToolbar: HTMLElement | undefined;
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
		const inline = inlineHost?.acquire(title);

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
			dialog.dispose();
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
						commitInProgress = true;
						setSaving(true, true);
						if (cancelButton) {
							cancelButton.enabled = false;
						}
						dialogElement?.classList.add('committing');
						closeToolbar?.setAttribute('inert', '');
						dialogElement?.focus();
						await options.commit(result);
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
					showSaveError(message);
					shouldFocusError = true;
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
					dialogElement?.classList.remove('committing');
					closeToolbar?.removeAttribute('inert');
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
		const dialogOptions: IDialogOptions = createWorkbenchDialogOptions({
			type: 'none',
			extraClasses: ['automation-dialog'],
			disableDefaultAction: true,
			isExternalFocusAllowed: isAutomationDialogPopupTarget,
			// textLinkForeground stamps inline styles onto chat input picker chips.
			dialogStyles: { ...defaultDialogStyles, textLinkForeground: undefined },
			renderFooter: container => {
				container.classList.add('dialog-buttons', 'automation-dialog-footer-actions');
				container.parentElement?.classList.add('dialog-buttons-row', 'automation-dialog-footer-row');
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
				const buttonBar = disposables.add(new ButtonBar(container));
				const createSaveButton = () => {
					saveButton = buttonBar.addButton(defaultButtonStyles);
					saveButton.label = saveButtonLabel;
					disposables.add(saveButton.onDidClick(() => void save()));
				};
				const createCancelButton = () => {
					cancelButton = buttonBar.addButton({ ...defaultButtonStyles, secondary: true });
					cancelButton.label = cancelButtonLabel;
					disposables.add(cancelButton.onDidClick(() => closeDialog(undefined)));
				};
				if (isWindows) {
					createSaveButton();
					createCancelButton();
				} else {
					createCancelButton();
					createSaveButton();
				}
			},
			renderBody: container => {
				container.classList.add('automation-dialog-body');
				dialogElement = container.closest<HTMLElement>('.monaco-dialog-box, .automation-dialog-inline') ?? undefined;
				const progressHost = DOM.append(container, $('.automation-dialog-progress'));
				progressBar = disposables.add(new ProgressBar(progressHost, defaultProgressBarStyles));
				progressBar.hide();

				const titlebar = DOM.append(container, $('.automation-titlebar'));
				titlebar.setAttribute('aria-hidden', 'true');
				titlebar.textContent = title;

				const scrollable = DOM.append(container, $('.automation-dialog-scrollable'));
				const formPane = DOM.append(scrollable, $('.automation-form-pane'));
				const form = DOM.append(formPane, $('.automation-form'));
				const handle = renderForm(form, state, disposables, validation, () => revalidate(), this.instantiationService, inline?.contextKeyService ?? this.contextKeyService, this.contextViewService, this.configurationService, this.layoutService, this.logService, this.sessionsManagementService, this.workspaceTrustRequestService, initial?.prompt ?? '', initialTarget, initialSessionConfiguration, allowedProviders, providerId => this.automationService.getProviderConfiguration?.(providerId), isEdit, { service: this.automationService, hoverService: this.hoverService, existingId: existing?.id }, error => setDialogMessage('operationError', { severity: 'error', text: getErrorMessage(error) }), this.quickInputService, setRepositoryWarningVisible, setDialogMessage, () => notificationCenter?.focus(), this.chatViewFactory.inputEditorOptions);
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
					() => [
						...getFocusableElements(),
						...(notificationAction ? [notificationAction.element] : []),
						...(saveButton ? [saveButton.element] : []),
						...(cancelButton ? [cancelButton.element] : []),
					],
					isAutomationDialogPopupTarget,
					() => !saveInProgress && handle.acceptPromptSuggestion(),
					() => !saveInProgress && handle.cancelInputPopup(),
					// Inline, the rest of the surface stays usable, so only keys from inside the form are handled.
					inline ? target => !!dialogElement?.contains(target) : undefined,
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
				disposables.add(DOM.addDisposableListener(activeContainer, DOM.EventType.CLICK, (event: MouseEvent) => {
					if (commitInProgress && DOM.isHTMLElement(event.target) && closeToolbar?.contains(event.target)) {
						DOM.EventHelper.stop(event, true);
						event.stopImmediatePropagation();
					}
				}, true));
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
		}, this.keybindingService, this.layoutService, this.hostService, automationDialogAllowableCommands,
			(commandId, event) => shouldPassThroughAutomationDialogCommand(commandId, event.target));
		const dialog = disposables.add(inline
			? new InlineAutomationDialog(inline.container, title, dialogOptions)
			: new Dialog(activeContainer, title, [], dialogOptions));

		if (inline) {
			disposables.add(inline.token.onCancellationRequested(() => closeDialog(undefined)));
			// The surface is already modal; lift only the prompt editor's popups (suggest, hovers) above it.
			activeContainer.classList.add('automation-dialog-inline-open');
			disposables.add(toDisposable(() => activeContainer.classList.remove('automation-dialog-inline-open')));
		} else {
			activeContainer.classList.add('automation-dialog-open');
			disposables.add(toDisposable(() => activeContainer.classList.remove('automation-dialog-open')));
		}

		try {
			if (dialog instanceof Dialog) {
				void dialog.show().then(() => closeDialog(undefined));
			}
			// eslint-disable-next-line eslint-js/no-restricted-syntax -- Dialog owns its close toolbar and exposes no enablement API.
			closeToolbar = dialogElement?.querySelector<HTMLElement>('.dialog-toolbar') ?? undefined;
			focusFirst();
			return await completion.p;
		} finally {
			disposables.dispose();
		}
	}
}

/**
 * The dialog's body and footer shown in a surface that is already modal, keeping the
 * dialog's call order (footer, then body). The surface owns Escape through a keybinding,
 * so suggest widgets and pickers inside the form still close first.
 */
class InlineAutomationDialog extends Disposable {

	constructor(host: HTMLElement, title: string, options: IDialogOptions) {
		super();
		const element = DOM.append(host, $('.automation-dialog.automation-dialog-inline', { role: 'region', 'aria-label': title }));
		this._register(toDisposable(() => element.remove()));
		const body = DOM.append(element, $('.automation-dialog-inline-body'));
		const footer = DOM.append(DOM.append(element, $('.automation-dialog-inline-footer')), $('div'));
		options.renderFooter?.(footer);
		options.renderBody?.(body);
	}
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
