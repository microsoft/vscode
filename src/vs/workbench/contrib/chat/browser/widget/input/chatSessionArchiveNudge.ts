/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { triggerConfettiAnimation } from '../../../../../../base/browser/ui/animations/animations.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { renderIcon } from '../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Action } from '../../../../../../base/common/actions.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { KeyCode } from '../../../../../../base/common/keyCodes.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../nls.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { AccessibilitySignal, IAccessibilitySignalService } from '../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { WorkbenchToolBar } from '../../../../../../platform/actions/browser/toolbar.js';
import { ChatSessionArchiveActionWording, ChatSessionArchiveActionWordingSettingId, getChatSessionArchiveActionPresentation, getChatSessionArchiveActionWording, getChatSessionArchivedSectionLabel, SESSIONS_MARK_AS_DONE_CONFETTI_SETTING } from '../../../../../../platform/chat/common/sessionArchiveActions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { getIconRegistry } from '../../../../../../platform/theme/common/iconRegistry.js';
import { logExperimentTrigger, logSettingExperimentTrigger } from '../../../../../../platform/telemetry/common/experimentTrigger.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { IWorkbenchAssignmentService } from '../../../../../services/assignment/common/assignmentService.js';
import './media/chatSessionArchiveNudge.css';

export const CHAT_SESSION_ARCHIVE_NUDGE_TITLE_TREATMENT = 'chatSessionArchiveNudgeTitle';
export const CHAT_SESSION_ARCHIVE_NUDGE_ICON_TREATMENT = 'chatSessionArchiveNudgeIcon';

export interface IChatSessionArchiveNudgeOptions {
	readonly hasWorktree: boolean;
	readonly pullRequestCount: number;
	/** Whether the suggestion archives only the chat showing it rather than the whole session. */
	readonly archivesChat?: boolean;
	readonly compact?: boolean;
	readonly onArchive: () => Promise<void>;
	readonly onDismiss: () => void;
	/** Omitted where settings cannot be opened, which hides the configure button. */
	readonly onOpenCleanupSettings?: () => Promise<unknown>;
}

/** A session-scoped suggestion whose owner decides when archiving is appropriate. */
export class ChatSessionArchiveNudge extends Disposable {
	readonly domNode: HTMLElement;

	private readonly contentElement: HTMLElement;
	private readonly bodyElement: HTMLElement;
	private readonly footerElement: HTMLElement;
	private readonly iconElement: HTMLElement;
	private readonly titleElement: HTMLElement;
	private readonly descriptionElement: HTMLElement;
	private readonly detailsLabelElement: HTMLElement;
	private readonly recoveryElement: HTMLElement;
	private readonly worktreeElement: HTMLElement;
	private readonly archiveButton: Button;
	private readonly cleanupSettingsButton: Button;
	private readonly dismissAction: Action;
	private archiving = false;
	private titleTreatment: string | undefined;
	private treatmentRequest = 0;

	constructor(
		private options: IChatSessionArchiveNudgeOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkbenchAssignmentService private readonly assignmentService: IWorkbenchAssignmentService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IAccessibilitySignalService private readonly accessibilitySignalService: IAccessibilitySignalService,
		@IHoverService hoverService: IHoverService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();

		// Every arm of the copy experiments renders the suggestion; they only change its title and icon.
		this.reportTitleExperimentTrigger(options);
		logExperimentTrigger(this.telemetryService, CHAT_SESSION_ARCHIVE_NUDGE_ICON_TREATMENT);

		const id = generateUuid();
		this.domNode = dom.$('.chat-session-archive-nudge', { role: 'group', 'aria-labelledby': `${id}-title` });
		this._register(toDisposable(() => this.domNode.remove()));

		const header = dom.append(this.domNode, dom.$('.chat-session-archive-nudge-header'));
		this.contentElement = dom.append(header, dom.$('.chat-session-archive-nudge-content'));
		const heading = dom.append(this.contentElement, dom.$('.chat-session-archive-nudge-heading'));
		this.iconElement = dom.append(heading, renderIcon(Codicon.gitMerge));
		this.iconElement.classList.add('chat-session-archive-nudge-icon');
		this.iconElement.setAttribute('aria-hidden', 'true');
		this.titleElement = dom.append(heading, dom.$('h3.chat-session-archive-nudge-title', { id: `${id}-title` }));
		this._register(hoverService.setupDelayedHover(this.titleElement, () => ({ content: this.titleElement.textContent ?? '' })));
		const actions = dom.append(header, dom.$('.chat-session-archive-nudge-actions'));
		this.dismissAction = this._register(new Action(
			'chat.sessionArchiveNudge.dismiss',
			localize('chat.sessionArchiveNudge.dismiss', "Dismiss Archive Suggestion"),
			ThemeIcon.asClassName(Codicon.close),
			true,
			() => this.dismiss(),
		));
		const toolbar = this._register(instantiationService.createInstance(WorkbenchToolBar, actions, {
			ariaLabel: localize('chat.sessionArchiveNudge.sessionActions', "Session suggestion actions"),
		}));
		toolbar.setActions([this.dismissAction]);

		const body = this.bodyElement = dom.append(this.domNode, dom.$('.chat-session-archive-nudge-body'));
		this.descriptionElement = dom.append(body, dom.$('p.chat-session-archive-nudge-description', { id: `${id}-description` }));
		const details = dom.append(body, dom.$('details.chat-session-archive-nudge-details'));
		const summary = dom.append(details, dom.$('summary.chat-session-archive-nudge-summary'));
		this.detailsLabelElement = dom.append(summary, dom.$('span'));
		const chevron = dom.append(summary, renderIcon(Codicon.chevronRightCompact));
		chevron.classList.add('chat-session-archive-nudge-chevron');
		chevron.setAttribute('aria-hidden', 'true');
		this.recoveryElement = dom.append(details, dom.$('p'));
		this.worktreeElement = dom.append(details, dom.$('p.chat-session-archive-nudge-worktree'));

		const footer = this.footerElement = dom.append(this.domNode, dom.$('.chat-session-archive-nudge-footer'));
		this.archiveButton = this._register(new Button(footer, defaultButtonStyles));
		this.archiveButton.element.setAttribute('aria-describedby', this.descriptionElement.id);
		this._register(this.archiveButton.onDidClick(() => this.archive()));
		this.cleanupSettingsButton = this._register(new Button(footer, { ...defaultButtonStyles, secondary: true }));
		this._register(this.cleanupSettingsButton.onDidClick(() => void this.openCleanupSettings()));
		this._register(dom.addDisposableListener(this.domNode, dom.EventType.KEY_DOWN, event => {
			const keyboardEvent = new StandardKeyboardEvent(event);
			if (keyboardEvent.equals(KeyCode.Escape)) {
				keyboardEvent.preventDefault();
				keyboardEvent.stopPropagation();
				this.dismiss();
			}
		}, true));

		this.setOptions(options);
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(ChatSessionArchiveActionWordingSettingId)) {
				this.updateContent();
			}
		}));
		this._register(this.assignmentService.onDidRefetchAssignments(() => void this.updateTreatments()));
		void this.updateTreatments();
	}

	setOptions(options: IChatSessionArchiveNudgeOptions): void {
		this.options = options;
		this.reportTitleExperimentTrigger(options);
		this.updateContent();
		this.worktreeElement.hidden = !options.hasWorktree;
		const compact = !!options.compact;
		this.domNode.classList.toggle('compact', compact);
		this.bodyElement.hidden = compact;
		this.cleanupSettingsButton.label = compact
			? localize('chat.sessionArchiveNudge.configure', "Configure")
			: localize('chat.sessionArchiveNudge.configureAutomaticCleanup', "Configure Automatic Cleanup");
		dom.setVisibility(!!options.onOpenCleanupSettings, this.cleanupSettingsButton.element);
		const parent = compact ? this.contentElement : this.domNode;
		if (this.footerElement.parentElement !== parent) {
			const focusedElement = dom.getActiveElement();
			const restoreFocus = dom.isHTMLElement(focusedElement) && this.footerElement.contains(focusedElement);
			parent.appendChild(this.footerElement);
			if (restoreFocus) {
				focusedElement.focus();
			}
		}
	}

	/** The title experiment's copy describes the session, so a suggestion that archives only its chat never shows it. */
	private reportTitleExperimentTrigger(options: IChatSessionArchiveNudgeOptions): void {
		if (!options.archivesChat) {
			logExperimentTrigger(this.telemetryService, CHAT_SESSION_ARCHIVE_NUDGE_TITLE_TREATMENT);
		}
	}

	private updateTitle(): void {
		const multiple = this.options.pullRequestCount > 1;
		const title = (this.options.archivesChat ? undefined : this.titleTreatment) ?? (this.options.archivesChat
			? this.markAsDone
				? multiple
					? localize('chat.sessionArchiveNudge.chatDoneQuestionAll', "All PRs merged. Mark this chat as done?")
					: localize('chat.sessionArchiveNudge.chatDoneQuestion', "PR merged. Mark this chat as done?")
				: multiple
					? localize('chat.sessionArchiveNudge.chatArchiveQuestionAll', "All PRs merged. Archive this chat?")
					: localize('chat.sessionArchiveNudge.chatArchiveQuestion', "PR merged. Archive this chat?")
			: this.markAsDone
				? multiple
					? localize('chat.sessionArchiveNudge.doneQuestionAll', "All PRs merged. Mark this session as done?")
					: localize('chat.sessionArchiveNudge.doneQuestion', "PR merged. Mark this session as done?")
				: multiple
					? localize('chat.sessionArchiveNudge.archiveQuestionAll', "All PRs merged. Archive this session?")
					: localize('chat.sessionArchiveNudge.archiveQuestion', "PR merged. Archive this session?"));
		if (this.titleElement.textContent !== title) {
			this.titleElement.textContent = title;
		}
	}

	private get markAsDone(): boolean {
		return getChatSessionArchiveActionWording(this.configurationService) === ChatSessionArchiveActionWording.MarkAsDone;
	}

	private updateContent(): void {
		const wording = getChatSessionArchiveActionWording(this.configurationService);
		const actionLabel = getChatSessionArchiveActionPresentation(wording).archive.title.value;
		const sectionLabel = getChatSessionArchivedSectionLabel(wording);
		this.updateTitle();
		if (this.options.archivesChat) {
			this.descriptionElement.textContent = this.markAsDone
				? localize('chat.sessionArchiveNudge.chatDoneOverview', "Mark this chat as done to set it aside and focus on the rest of this session.")
				: localize('chat.sessionArchiveNudge.chatOverview', "Archive this chat to set it aside and focus on the rest of this session.");
			this.recoveryElement.textContent = this.markAsDone
				? localize('chat.sessionArchiveNudge.chatDoneRecovery', "Other chats in this session are not affected. This chat is not deleted. Look in the \"{0}\" section of the sessions list. You can restore it anytime.", sectionLabel)
				: localize('chat.sessionArchiveNudge.chatRecovery', "Other chats in this session are not affected. This chat is not deleted. Look in the \"{0}\" section of the sessions list. You can unarchive it anytime.", sectionLabel);
		} else {
			this.descriptionElement.textContent = this.markAsDone
				? localize('chat.sessionArchiveNudge.doneOverview', "Mark this session as done to set it aside and focus on your remaining tasks.")
				: localize('chat.sessionArchiveNudge.overview', "Archive this session to set it aside and focus on your remaining tasks.");
			this.recoveryElement.textContent = this.markAsDone
				? localize('chat.sessionArchiveNudge.doneRecovery', "The session is not deleted. Ask your agent to find it, or look in the \"{0}\" section of the sessions list. You can restore it anytime.", sectionLabel)
				: localize('chat.sessionArchiveNudge.recovery', "The session is not deleted. Ask your agent to find it, or look in the \"{0}\" section of the sessions list. You can unarchive it anytime.", sectionLabel);
		}
		this.detailsLabelElement.textContent = localize('chat.sessionArchiveNudge.actionDetails', "What Does \"{0}\" Do?", actionLabel);
		this.worktreeElement.textContent = this.markAsDone
			? localize('chat.sessionArchiveNudge.doneWorktree', "The worktree created for this session will be deleted. You can recreate it by restoring the session.")
			: localize('chat.sessionArchiveNudge.worktree', "The worktree created for this session will be deleted. You can recreate it by unarchiving the session.");
		this.dismissAction.label = this.markAsDone
			? localize('chat.sessionArchiveNudge.dismissDone', "Dismiss Mark as Done Suggestion")
			: localize('chat.sessionArchiveNudge.dismiss', "Dismiss Archive Suggestion");
		this.updateButtonLabel();
	}

	private updateButtonLabel(): void {
		this.archiveButton.label = this.archiving
			? this.markAsDone
				? localize('chat.sessionArchiveNudge.markingDone', "Marking as Done...")
				: localize('chat.sessionArchiveNudge.archiving', "Archiving...")
			: getChatSessionArchiveActionPresentation(getChatSessionArchiveActionWording(this.configurationService)).archive.title.value;
	}

	private async updateTreatments(): Promise<void> {
		const request = ++this.treatmentRequest;
		let title: string | undefined;
		let iconId: string | undefined;
		try {
			[title, iconId] = await Promise.all([
				this.assignmentService.getTreatment<string>(CHAT_SESSION_ARCHIVE_NUDGE_TITLE_TREATMENT),
				this.assignmentService.getTreatment<string>(CHAT_SESSION_ARCHIVE_NUDGE_ICON_TREATMENT),
			]);
		} catch (error) {
			this.logService.warn('[ChatSessionArchiveNudge] Failed to resolve title and icon treatments', error);
			return;
		}
		if (this._store.isDisposed || request !== this.treatmentRequest) {
			return;
		}

		this.titleTreatment = typeof title === 'string' && title.trim() ? title : undefined;
		if (title !== undefined && !this.titleTreatment) {
			this.logService.warn('[ChatSessionArchiveNudge] Ignoring invalid title treatment');
		}
		const icon = typeof iconId === 'string' && getIconRegistry().getIcon(iconId)?.id === iconId ? ThemeIcon.fromId(iconId) : undefined;
		if (iconId !== undefined && !icon) {
			this.logService.warn('[ChatSessionArchiveNudge] Ignoring invalid icon treatment');
		}
		this.iconElement.className = `chat-session-archive-nudge-icon ${ThemeIcon.asClassName(icon ?? Codicon.gitMerge)}`;
		this.updateTitle();
	}

	private dismiss(): void {
		if (!this.archiving && !this._store.isDisposed) {
			this.options.onDismiss();
		}
	}

	private async archive(): Promise<void> {
		if (this.archiving || this._store.isDisposed) {
			return;
		}

		if (!this.accessibilityService.isMotionReduced()) {
			logSettingExperimentTrigger(this.telemetryService, SESSIONS_MARK_AS_DONE_CONFETTI_SETTING);
			if (this.configurationService.getValue<boolean>(SESSIONS_MARK_AS_DONE_CONFETTI_SETTING)) {
				triggerConfettiAnimation(this.archiveButton.element);
				void this.accessibilitySignalService.playSignal(AccessibilitySignal.confetti);
			}
		}
		this.setArchiving(true);
		try {
			await this.options.onArchive();
		} catch (error) {
			this.notificationService.error(this.options.archivesChat
				? this.markAsDone
					? localize('chat.sessionArchiveNudge.chatDoneError', "Unable to mark the chat as done: {0}", toErrorMessage(error))
					: localize('chat.sessionArchiveNudge.chatArchiveError', "Unable to archive the chat: {0}", toErrorMessage(error))
				: this.markAsDone
					? localize('chat.sessionArchiveNudge.doneError', "Unable to mark the session as done: {0}", toErrorMessage(error))
					: localize('chat.sessionArchiveNudge.archiveError', "Unable to archive the session: {0}", toErrorMessage(error)));
		} finally {
			if (!this._store.isDisposed) {
				this.setArchiving(false);
			}
		}
	}

	private async openCleanupSettings(): Promise<void> {
		try {
			await this.options.onOpenCleanupSettings?.();
		} catch (error) {
			this.notificationService.error(localize('chat.sessionArchiveNudge.openCleanupSettingsError', "Unable to open automatic cleanup settings: {0}", toErrorMessage(error)));
		}
	}

	private setArchiving(archiving: boolean): void {
		this.archiving = archiving;
		this.domNode.setAttribute('aria-busy', String(archiving));
		this.archiveButton.enabled = !archiving;
		this.cleanupSettingsButton.enabled = !archiving;
		this.dismissAction.enabled = !archiving;
		this.updateButtonLabel();
	}
}
