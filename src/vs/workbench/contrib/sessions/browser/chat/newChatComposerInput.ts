/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { IHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { IObservable } from '../../../../../base/common/observable.js';
import { IChatViewOptions } from '../parts/chatView.js';
import * as dom from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { IChatInputPickerResponsiveLayoutItem } from '../../../chat/browser/widget/input/chatInputPickerResponsiveLayout.js';
import { IModelPickerComparison } from '../../../chat/browser/widget/input/modelPicker/modelPickerComparison.js';
import { getGitHubIssueOrPullRequestAttachments } from '../../../chat/browser/widget/input/editor/chatPasteProviders.js';
import { IChatRequestVariableEntry, isExplicitFileOrImageVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { IChatDraft } from '../../../chat/common/attachments/chatDraft.js';
import { IWorkspaceSelectionSnapshot } from '../../../../services/sessions/common/workspaceSelection.js';
import { IComposerInputSnapshot } from '../../common/newChatDraftState.js';
import { isInputGitHubContext, toInputGitHubContextMetadata } from '../../common/newChatContextIds.js';
import type { IChat, ISession } from '../../../../services/sessions/common/session.js';
import { NewSessionWorkspacePreselectionSource } from '../newSessionComposerService.js';
import type { NewChatUserInteraction } from './newChatUserInteraction.js';
import type { ISessionTypePickerOptions } from './sessionTypePicker.js';
import type { IChatPetPlatformOccupation } from '../../../chat/browser/widget/chatPetWidget.js';

/**
 * The attachments with the input's GitHub issue and pull request links kept as
 * pills: links typed into the input are added, and pills for links no longer
 * in it are removed. Returns `undefined` when nothing changes.
 */
export function syncInputGitHubContextAttachments(input: string, attachments: readonly IChatRequestVariableEntry[]): IChatRequestVariableEntry[] | undefined {
	const inputAttachments = getGitHubIssueOrPullRequestAttachments(input, toInputGitHubContextMetadata());
	const inputAttachmentIds = new Set(inputAttachments.map(attachment => attachment.id));
	const synced = attachments.filter(attachment => !isInputGitHubContext(attachment) || inputAttachmentIds.has(attachment.id));
	const syncedIds = new Set(synced.map(attachment => attachment.id));
	for (const attachment of inputAttachments) {
		if (!syncedIds.has(attachment.id)) {
			synced.push(attachment);
			syncedIds.add(attachment.id);
		}
	}
	const changed = synced.length !== attachments.length || synced.some((attachment, index) => attachment !== attachments[index]);
	return changed ? synced : undefined;
}

/** Whether the composer has something to send: text, an explicit file or image, or host-provided content. */
export function hasSendableNewChatContent(query: string, attachments: readonly IChatRequestVariableEntry[], hasAdditionalSendContent = false): boolean {
	return !!query.trim() || attachments.some(isExplicitFileOrImageVariableEntry) || hasAdditionalSendContent;
}

/** The new-session composer's prompt placeholder. */
export const NEW_SESSION_PROMPT_PLACEHOLDER = localize('sessionsChatInput.placeholder.pitchYourIdea', "Pitch your idea");

/** Mounts the composer in reading order before any focusable widgets are rendered. */
export function createNewChatComposerLayout(parent: HTMLElement, controlsAboveInput: boolean, notices?: HTMLElement) {
	const input = dom.$('.new-chat-input-container.sessions-shared-chat-input');
	const controls = dom.$('.new-chat-bottom-container.sessions-shared-chat-input-controls');
	const surfaces = notices ? [notices] : [];
	if (controlsAboveInput) {
		parent.append(...surfaces, controls, input);
	} else {
		parent.append(input, controls, ...surfaces);
	}
	return { input, controls };
}

/**
 * The labeled pickers in `container`, for responsive layouts that compact them
 * when the row runs out of room.
 */
export function getLabeledPickerResponsiveItems(container: HTMLElement): IChatInputPickerResponsiveLayoutItem[] {
	const elements = new Map<HTMLElement, HTMLElement | undefined>();
	const actionItemLabelCounts = new Map<HTMLElement, number>();
	const visit = (element: HTMLElement, pickerSlot: HTMLElement | undefined, actionItem: HTMLElement | undefined): void => {
		const currentPickerSlot = element.classList.contains('sessions-chat-picker-slot') ? element : pickerSlot;
		const currentActionItem = element.classList.contains('action-item') ? element : actionItem;
		if (element.classList.contains('sessions-chat-dropdown-label')) {
			const pickerElement = currentPickerSlot ?? currentActionItem;
			if (pickerElement) {
				elements.set(pickerElement, currentActionItem);
				if (currentActionItem) {
					actionItemLabelCounts.set(currentActionItem, (actionItemLabelCounts.get(currentActionItem) ?? 0) + 1);
				}
			}
		}
		for (const child of element.children) {
			if (dom.isHTMLElement(child)) {
				visit(child, currentPickerSlot, currentActionItem);
			}
		}
	};
	visit(container, undefined, undefined);

	return Array.from(elements, ([element, actionItem]) => ({
		element,
		isCompact: () => element.classList.contains('compact-picker'),
		setCompact: compact => {
			element.classList.toggle('compact-picker', compact);
			if (actionItem && actionItem !== element && actionItemLabelCounts.get(actionItem) === 1) {
				actionItem.classList.toggle('compact-picker', compact);
			}
		},
	}));
}

/**
 * Options passed to a composer's `sendRequest` callback when the user submits
 * the input.
 */
export interface INewChatInputSendRequest {
	readonly query: string;
	readonly attachments?: IChatRequestVariableEntry[];
	readonly background?: boolean;
	readonly userInteraction?: NewChatUserInteraction;
	/** The send's attempt in the composer's {@link INewChatComposerInputOptions.inputSnapshot}, when it has one. */
	readonly attemptId?: string;
}

/** Repository controls a host renders in place of the session provider's. */
export interface IComposerRepositoryControls extends IDisposable {
	/** Whether any control is shown, so an otherwise empty controls row can hide. */
	readonly visible: IObservable<boolean>;
}

/** Options a new-session or new-chat host supplies to its composer input. */
export interface INewChatComposerInputOptions {
	readonly separateSessionControls?: boolean;
	readonly selectEnvironment?: (providerId: string) => Promise<void>;
	readonly inputEditorOptions?: IChatViewOptions['inputEditorOptions'];
	/** A host-owned composition can save instead of sending; undefined keeps the normal send path. */
	readonly submitOverride?: (anchor?: HTMLElement) => Promise<boolean | undefined>;
	readonly shouldPersistInput?: () => boolean;
	readonly session: IObservable<ISession | undefined>;
	/**
	 * The chat the input binds to. Defaults to the session's active chat, such as a new session's
	 * draft chat. A host that shows one of several chats passes its own, so the input never binds
	 * to another chat that is active elsewhere.
	 */
	readonly chat?: IObservable<IChat | undefined>;
	readonly getWorkspacePreselectionSource?: () => NewSessionWorkspacePreselectionSource;
	readonly getWorkspaceSelection?: () => IWorkspaceSelectionSnapshot;
	readonly onDidChangeWorkspaceSelection?: Event<void>;
	readonly canApplyWorkspaceDefault?: () => boolean;
	/**
	 * Sends the request and resolves whether it went out. A host that does not report a failure of the send itself, such
	 * as once the composer is gone, rejects with it: the composer reports it as it gives the input back.
	 */
	readonly sendRequest: (request: INewChatInputSendRequest) => Promise<boolean>;
	/**
	 * Keeps the composer's input for a host outside the main window, instead of the main composer's saved draft: the
	 * composer restores from it, writes every change to it and brackets each send with an attempt.
	 */
	readonly inputSnapshot?: IComposerInputSnapshot;
	/**
	 * Gives back the input of a send that did not go out once the composer is gone, such as when the session of its draft
	 * was removed because its request did not start it: `restored` when the composer that shows took it, `busy` when that
	 * composer has input of its own or sends, and `gone` when none shows. While none shows, the composer saves it as the
	 * draft that the next composer restores, unless that has input; otherwise a notification offers to restore or copy
	 * it. A host with an {@link inputSnapshot} gets the input back from its snapshot instead.
	 */
	readonly restoreUnsentInput?: (input: IChatDraft) => 'restored' | 'busy' | 'gone';
	readonly getSavedDraftId?: () => string | undefined;
	readonly onDidChangeDraft?: (draft: IChatDraft) => void;
	readonly onWillSendDraft?: (draft: IChatDraft) => void;
	readonly onDidSendDraft?: (accepted: boolean) => void;
	readonly canSchedule?: IObservable<boolean>;
	readonly scheduleRequest?: (anchor: HTMLElement | undefined) => Promise<(() => void) | undefined>;
	/** Keep an in-place composer's read-only editor focusable while confirming and sending. */
	readonly preserveInputFocusOnSend?: boolean;
	/**
	 * Asks the host about a request before it is sent. Answering is not part of the request's latency,
	 * so it runs before the request is measured. Resolves `false` to cancel the send.
	 */
	readonly confirmSend?: (query: string) => Promise<boolean>;
	readonly inputVisible?: IObservable<boolean>;
	readonly hostVisible?: IObservable<boolean>;
	/** Shows the chat widget only while {@link inputVisible} and {@link hostVisible} are both `true`. */
	readonly hideChatWidgetWhileHidden?: boolean;
	readonly canSendRequest: IObservable<boolean>;
	readonly canSubmitWithoutSession?: IObservable<boolean>;
	readonly hasAdditionalSendContent?: IObservable<boolean>;
	readonly loading: IObservable<boolean>;
	readonly placeholder?: string;
	/** Marks the input box as this onboarding spotlight target. */
	readonly onboardingTargetId?: string;
	/**
	 * The repository controls (such as isolation and branch). By default the session provider
	 * contributes them; `false` renders none, and a function renders the host's own controls in
	 * their place, so they are positioned like the provider's.
	 */
	readonly renderRepositoryControls?: boolean | ((container: HTMLElement, hoverDelegate: IHoverDelegate) => IComposerRepositoryControls);
	readonly sessionTypePickerOptions?: ISessionTypePickerOptions;
	readonly supportsBackground?: boolean;
	readonly sendButtonLabel?: IObservable<string | undefined>;
	readonly sendButtonLabelOnly?: IObservable<boolean>;
	readonly modelPickerComparison?: IModelPickerComparison;
	readonly deferredNotificationsEnabled?: IObservable<boolean>;
	readonly petHostPreferred?: IObservable<boolean>;
	readonly renderChatPet?: boolean;
	readonly getChatPetPlatformElements?: () => readonly HTMLElement[];
	readonly getChatPetBasePlatformElement?: () => HTMLElement | undefined;
	readonly getChatPetJumpGameElement?: () => HTMLElement | undefined;
	readonly onDidChangeChatPetPlatform?: Event<void>;
	readonly setChatPetPlatformOccupation?: (occupation: IChatPetPlatformOccupation | undefined) => void;
	/**
	 * Keep this composer a valid voice target even while a created session
	 * is active. Used by the in-session "new chat" composer so dictation
	 * creates a parallel chat instead of routing to the parent session's
	 * chat widget. The welcome composer leaves this unset.
	 */
	readonly voiceRoutesWhileSessionActive?: boolean;
	/**
	 * Whether it can be the target of Voice Mode, which addresses one composer of the whole workbench: the composer it last
	 * mounted or focused. Unset, it can; a composer of a host of its own, such as a chat window's, cannot, so that it never
	 * takes Voice Mode from the main window's composer.
	 */
	readonly voiceTarget?: boolean;
}
