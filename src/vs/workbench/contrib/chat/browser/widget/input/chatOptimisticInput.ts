/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { structuralEquals } from '../../../../../../base/common/equals.js';
import { IDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IChatService } from '../../../common/chatService/chatService.js';
import { ChatDynamicVariableModel } from '../../attachments/chatDynamicVariables.js';
import { getDynamicVariablesForWidget } from '../../attachments/chatVariables.js';
import { IChatWidget } from '../../chat.js';

/**
 * Owns a chat's draft from its submission until the submitted operation's
 * outcome is known, so the composer can be cleared at once and given the
 * draft back if the operation fails. See `IChatSlashCommandOptimisticInput`.
 *
 * Disposing settles the operation as not completed: it releases the chat, and
 * gives an {@link acknowledge acknowledged} draft back to an empty composer,
 * unless a later submission from the same chat was acknowledged since.
 */
export interface IChatOptimisticInput extends IDisposable {
	/** The chat the draft was submitted in. */
	readonly sessionResource: URI;
	/** Shown in the composer, and announced, while the operation runs. */
	readonly progressLabel: string;
	/** Clears the draft before the outcome is known, if it is unchanged since submission. */
	readonly acknowledge: () => void;
	/**
	 * Settles the operation as completed: clears a draft that was not acknowledged if it is unchanged
	 * since submission, then releases the chat. A completed operation's draft is never given back.
	 */
	readonly complete: () => void;
}

/** The most recently acknowledged optimistic input of each chat input model, the only one that may give its draft back. */
const latestAcknowledgedInputs = new WeakMap<object, object>();

/**
 * Captures the draft that a widget is submitting for an operation that settles
 * later, or returns `undefined` when the widget shows no chat.
 *
 * The operation may show another chat before it settles, such as a fork, which
 * releases this one. Releasing a chat persists its draft, so the chat is kept
 * alive until the operation settles and its draft is cleared or given back.
 */
export function captureOptimisticInput(widget: IChatWidget, chatService: IChatService, progressLabel: string): IChatOptimisticInput | undefined {
	const sessionResource = widget.viewModel?.sessionResource;
	if (!sessionResource) {
		return undefined;
	}
	const ownedInput = widget.getInput();
	const inputModel = widget.viewModel?.model.inputModel;
	const input = widget.input;
	const ownedAttachments = [...input.attachmentModel.attachments];
	let modelRef = chatService.acquireExistingSession(sessionResource, 'ChatOptimisticInput#capture');
	const release = () => {
		modelRef?.dispose();
		modelRef = undefined;
	};
	// Only the main composer holds the input model's draft: an inline request edit has its own.
	const fromComposer = input === widget.inputPart;
	// The editor's references, such as a `#file` just completed, can be newer than the input model's.
	const ownedReferences = fromComposer ? getDynamicVariablesForWidget(widget) : [];
	// The composer of a closed widget, or one now showing another chat, no longer holds the draft.
	const showsChat = () => fromComposer && !!inputModel && widget.input === input && widget.viewModel?.model.inputModel === inputModel;
	/** The draft as the input model holds it, then as the editor shows it, which runs ahead while the widget shows the chat. */
	const readDrafts = () => {
		const state = inputModel?.state.get();
		const drafts: { readonly text: string; readonly attachments: readonly unknown[] }[] = [{ text: state?.inputText ?? '', attachments: state?.attachments ?? [] }];
		if (showsChat()) {
			drafts.push({ text: widget.getInput(), attachments: input.attachmentModel.attachments });
		}
		return drafts;
	};
	const isOwned = (draft: { readonly text: string; readonly attachments: readonly unknown[] }) => draft.text === ownedInput && structuralEquals(draft.attachments, ownedAttachments);
	const acknowledgment = {};
	let acknowledged = false;
	let completed = false;
	return {
		sessionResource,
		progressLabel,
		acknowledge: () => {
			// Right after submission, the most current view decides.
			if (acknowledged || !fromComposer || !inputModel || !isOwned(readDrafts().at(-1)!)) {
				return;
			}
			acknowledged = true;
			latestAcknowledgedInputs.set(inputModel, acknowledgment);
			inputModel.setState({ inputText: '', attachments: [], contrib: { [ChatDynamicVariableModel.ID]: [] } });
			// The input model can already be empty while the editor still shows the draft.
			if (showsChat()) {
				if (widget.getInput()) {
					widget.setInput('');
				}
				if (input.attachmentModel.attachments.length) {
					input.attachmentModel.clear();
				}
			}
		},
		complete: () => {
			completed = true;
			try {
				// An acknowledged draft is already gone: what the composer holds now is newer, even when it reads the same.
				// Otherwise the draft changes only where every view of it agrees.
				if (!acknowledged && readDrafts().every(isOwned)) {
					inputModel?.setState({ inputText: '', attachments: [] });
				}
			} finally {
				release();
			}
		},
		dispose: () => {
			try {
				// Only into an empty composer, so a draft typed after the acknowledgment is kept.
				if (acknowledged && !completed && inputModel && latestAcknowledgedInputs.get(inputModel) === acknowledgment
					&& readDrafts().every(draft => !draft.text && !draft.attachments.length)) {
					inputModel.setState({ inputText: ownedInput, attachments: ownedAttachments, contrib: { [ChatDynamicVariableModel.ID]: ownedReferences } });
				}
			} finally {
				release();
			}
		},
	};
}
