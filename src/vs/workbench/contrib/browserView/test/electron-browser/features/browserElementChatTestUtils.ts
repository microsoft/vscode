/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { createTextModel } from '../../../../../../editor/test/common/testTextModel.js';
import { BrowserElementSelectionMode, IBrowserElementCommentsUpdate, IBrowserElementSelectionOptions, IBrowserElementSelectionState, IElementData } from '../../../../../../platform/browserView/common/browserView.js';
import { IChatWidget } from '../../../../chat/browser/chat.js';
import { ChatDynamicVariableModel } from '../../../../chat/browser/attachments/chatDynamicVariables.js';
import { IChatRequestVariableEntry } from '../../../../chat/common/attachments/chatVariableEntries.js';
import { IDynamicVariable } from '../../../../chat/common/attachments/chatVariables.js';
import { IBrowserViewModel } from '../../../common/browserView.js';

/** A chat widget whose input text and attachments the tests can read. */
export interface IFakeChatWidget {
	readonly widget: IChatWidget;
	readonly sessionResource: URI;
	/** The text of the chat input. */
	getInputText(): string;
	/** Types text at the end of the chat input. */
	appendToInput(text: string): void;
	readonly attached: IChatRequestVariableEntry[];
	/** The ids of the attachments that were deleted. */
	readonly deleted: string[];
	/** The references to attachments in the chat input. */
	readonly references: IDynamicVariable[];
	readonly focusCount: () => number;
}

export function createFakeChatWidget(store: Pick<DisposableStore, 'add'>, sessionResource: URI): IFakeChatWidget {
	const inputModel = store.add(createTextModel(''));
	const attached: IChatRequestVariableEntry[] = [];
	const deleted: string[] = [];
	const references: IDynamicVariable[] = [];
	const onDidChangeReferences = store.add(new Emitter<void>());
	const onDidChangeAttachments = store.add(new Emitter<{ readonly deleted: readonly string[] }>());
	let focused = 0;
	const dynamicVariableModel = upcastPartial<ChatDynamicVariableModel>({
		get variables() { return [...references]; },
		addReference: reference => { references.push(reference); },
		onDidChangeReferences: onDidChangeReferences.event,
	});
	const widget = upcastPartial<IChatWidget>({
		viewModel: upcastPartial<NonNullable<IChatWidget['viewModel']>>({ sessionResource }),
		onDidChangeViewModel: Event.None,
		input: upcastPartial<IChatWidget['input']>({}),
		attachmentModel: upcastPartial<IChatWidget['attachmentModel']>({
			addContext: (...entries: IChatRequestVariableEntry[]) => { attached.push(...entries); },
			delete: (...ids: string[]) => {
				deleted.push(...ids);
				onDidChangeAttachments.fire({ deleted: ids });
			},
			onDidChange: onDidChangeAttachments.event as IChatWidget['attachmentModel']['onDidChange'],
		}),
		inputEditor: upcastPartial<IChatWidget['inputEditor']>({
			getModel: () => inputModel,
			getPosition: () => null,
			setPosition: () => { },
			executeEdits: (_source, edits) => {
				inputModel.applyEdits(edits.map(edit => ({ range: edit.range, text: edit.text })));
				return true;
			},
			onDidChangeModelContent: ((listener: Parameters<IChatWidget['inputEditor']['onDidChangeModelContent']>[0]) => inputModel.onDidChangeContent(listener)) as IChatWidget['inputEditor']['onDidChangeModelContent'],
		}),
		getContrib: <T>() => dynamicVariableModel as T,
		focusInput: () => { focused++; },
	});
	return {
		widget,
		sessionResource,
		getInputText: () => inputModel.getValue(),
		appendToInput: text => inputModel.applyEdits([{ range: inputModel.getFullModelRange().collapseToEnd(), text }]),
		attached,
		deleted,
		references,
		focusCount: () => focused,
	};
}

/** A page whose element selection the tests can drive. */
export interface IFakeElementPage {
	readonly model: IBrowserViewModel;
	/** The comments the page was told to pin, in the order they were set. */
	readonly commentUpdates: IBrowserElementCommentsUpdate[];
	/** The element selection requests the page received. */
	readonly selectionRequests: { readonly enabled: boolean; readonly options: IBrowserElementSelectionOptions | undefined }[];
	selectElement(data: IElementData): void;
	removeComment(elementId: string): void;
	navigate(): void;
	dispose(): void;
}

export function createFakeElementPage(store: Pick<DisposableStore, 'add'>, url = 'http://localhost:3000/'): IFakeElementPage {
	const onDidSelectElement = store.add(new Emitter<IElementData>());
	const onDidChangeElementSelectionState = store.add(new Emitter<IBrowserElementSelectionState>());
	const onDidRemoveElementComment = store.add(new Emitter<string>());
	const onDidNavigate = store.add(new Emitter<never>());
	const onWillDispose = store.add(new Emitter<void>());
	const commentUpdates: IBrowserElementCommentsUpdate[] = [];
	const selectionRequests: { enabled: boolean; options: IBrowserElementSelectionOptions | undefined }[] = [];
	let state: IBrowserElementSelectionState = { active: false, options: {} };
	const model = upcastPartial<IBrowserViewModel>({
		url,
		get elementSelectionState() { return state; },
		onDidSelectElement: onDidSelectElement.event,
		onDidChangeElementSelectionState: onDidChangeElementSelectionState.event,
		onDidRemoveElementComment: onDidRemoveElementComment.event,
		onDidNavigate: onDidNavigate.event as IBrowserViewModel['onDidNavigate'],
		onWillDispose: onWillDispose.event,
		setElementComments: async update => { commentUpdates.push(update); },
		toggleElementSelection: async (enabled, options) => {
			const active = enabled ?? !state.active;
			selectionRequests.push({ enabled: active, options });
			state = active ? { active: true, options: { mode: BrowserElementSelectionMode.Select, ...options } } : { active: false, options: {} };
			onDidChangeElementSelectionState.fire(state);
		},
	});
	return {
		model,
		commentUpdates,
		selectionRequests,
		selectElement: data => onDidSelectElement.fire(data),
		removeComment: elementId => onDidRemoveElementComment.fire(elementId),
		navigate: () => onDidNavigate.fire(undefined as never),
		dispose: () => onWillDispose.fire(),
	};
}

/** The data of a commented button, as the page reports it. */
export function createCommentedElementData(comment: string, elementId = 'e1'): IElementData {
	return {
		url: 'http://localhost:3000/',
		elementId,
		comment,
		outerHTML: '<button id="save" class="primary" data-element-id="save-button">Save</button>',
		computedStyle: 'color: red;',
		bounds: { x: 1, y: 2, width: 30, height: 10 },
		ancestors: [{ tagName: 'body' }, { tagName: 'button', id: 'save', classNames: ['primary'] }],
		attributes: { id: 'save', class: 'primary', 'data-element-id': 'save-button' },
		dimensions: { top: 2, left: 1, width: 30, height: 10 },
	};
}
