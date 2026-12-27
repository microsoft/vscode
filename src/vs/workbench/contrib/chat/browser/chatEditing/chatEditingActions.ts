/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { equals } from '../../../../../base/common/arrays.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { alert } from '../../../../../base/browser/ui/aria/aria.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { isCodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { ServicesAccessor } from '../../../../../editor/browser/editorExtensions.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { isLocation, Location } from '../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, IAction2Options, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { InputFocusedContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { EditorActivation } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IChatRequestVariableEntry, isImplicitVariableEntry, isPromptFileVariableEntry, isPromptTextVariableEntry, isStringVariableEntry, isWorkspaceVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { isChatViewTitleActionContext } from '../../common/actions/chatActions.js';
import { ChatContextKeyExprs, ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { applyingChatEditsFailedContextKey, CHAT_EDITING_MULTI_DIFF_SOURCE_RESOLVER_SCHEME, chatEditingResourceContextKey, chatEditingWidgetFileStateContextKey, decidedChatEditingResourceContextKey, hasAppliedChatEditsContextKey, hasUndecidedChatEditingResourceContextKey, IChatEditingService, IChatEditingSession, ModifiedFileEntryState } from '../../common/editing/chatEditingService.js';
import { IChatService } from '../../common/chatService/chatService.js';
import { isAgentHostSessionResource } from '../../common/chatSessionsService.js';
import { IChatRequestModel } from '../../common/model/chatModel.js';
import { isChatTreeItem, isRequestVM, isResponseVM } from '../../common/model/chatViewModel.js';
import { ChatAgentLocation, ChatConfiguration, ChatModeKind } from '../../common/constants.js';
import { CHAT_CATEGORY } from '../actions/chatActions.js';
import { ChatTreeItem, IChatWidget, IChatWidgetService } from '../chat.js';
import { ChatSessionWorkingSet } from '../widget/input/chatSessionWorkingSet.js';
import { confirmUndoAllEdits } from './chatEditing.js';

export abstract class EditingSessionAction extends Action2 {

	constructor(opts: Readonly<IAction2Options>) {
		super({
			category: CHAT_CATEGORY,
			...opts
		});
	}

	run(accessor: ServicesAccessor, ...args: unknown[]) {
		const context = getEditingSessionContext(accessor, args);
		if (!context || !context.editingSession) {
			return;
		}

		return this.runEditingSessionAction(accessor, context.editingSession, context.chatWidget, ...args);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	abstract runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]): any;
}

export type EditingSessionActionContext = { editingSession?: IChatEditingSession; chatWidget: IChatWidget };

/**
 * Resolve view title toolbar context. If none, return context from the lastFocusedWidget.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getEditingSessionContext(accessor: ServicesAccessor, args: any[]): EditingSessionActionContext | undefined {
	const arg0 = args.at(0);
	const context = isChatViewTitleActionContext(arg0) ? arg0 : undefined;

	const chatWidgetService = accessor.get(IChatWidgetService);
	const chatEditingService = accessor.get(IChatEditingService);
	let chatWidget = context ? chatWidgetService.getWidgetBySessionResource(context.sessionResource) : undefined;
	if (!chatWidget) {
		chatWidget = chatWidgetService.lastFocusedWidget ?? chatWidgetService.getWidgetsByLocations(ChatAgentLocation.Chat).find(w => w.supportsChangingModes);
	}

	if (!chatWidget?.viewModel) {
		return;
	}

	const editingSession = chatEditingService.getEditingSession(chatWidget.viewModel.model.sessionResource);
	return { editingSession, chatWidget };
}


abstract class WorkingSetAction extends EditingSessionAction {

	override run(accessor: ServicesAccessor, ...args: unknown[]) {
		// A chat that shows a session working set in place of its editing session's runs the command on the working set's files.
		// A file's row passes its working set, since clicking its actions doesn't focus the chat, and never runs it elsewhere.
		const rowWorkingSet = args[1] instanceof ChatSessionWorkingSet ? args[1] : undefined;
		const sessionWorkingSet = rowWorkingSet ?? getEditingSessionContext(accessor, args)?.chatWidget.input.sessionWorkingSet;
		if (sessionWorkingSet) {
			const uris = URI.isUri(args[0]) ? [args[0]] : sessionWorkingSet.selectedResources;
			if (rowWorkingSet || uris.some(uri => sessionWorkingSet.includes(uri))) {
				return this.runSessionWorkingSetAction(accessor, sessionWorkingSet, uris);
			}
		}
		return super.run(accessor, ...args);
	}

	runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]) {

		const uris: URI[] = [];
		if (URI.isUri(args[0])) {
			uris.push(args[0]);
		} else if (chatWidget) {
			uris.push(...chatWidget.input.selectedElements);
		}
		if (!uris.length) {
			return;
		}

		return this.runWorkingSetAction(accessor, editingSession, chatWidget, ...uris);
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	abstract runWorkingSetAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget | undefined, ...uris: URI[]): any;

	abstract runSessionWorkingSetAction(accessor: ServicesAccessor, sessionWorkingSet: ChatSessionWorkingSet, uris: readonly URI[]): Promise<void> | void;
}

registerAction2(class OpenFileInDiffAction extends WorkingSetAction {
	constructor() {
		super({
			id: 'chatEditing.openFileInDiff',
			title: localize2('open.fileInDiff', 'Open Changes in Diff Editor'),
			icon: Codicon.diffSingle,
			menu: [{
				id: MenuId.ChatEditingWidgetModifiedFilesToolbar,
				when: ContextKeyExpr.equals(chatEditingWidgetFileStateContextKey.key, ModifiedFileEntryState.Modified),
				order: 2,
				group: 'navigation'
			}],
		});
	}

	async runWorkingSetAction(accessor: ServicesAccessor, currentEditingSession: IChatEditingSession, _chatWidget: IChatWidget, ...uris: URI[]): Promise<void> {
		const editorService = accessor.get(IEditorService);


		for (const uri of uris) {

			// Always open the editor for the target URI. Using the currently active
			// editor pane is not safe because it may be unrelated to `uri` (e.g. a
			// webview), in which case `getEditorIntegration` would have no effect.
			const pane = await editorService.openEditor({ resource: uri });

			if (!pane) {
				return;
			}

			const editedFile = currentEditingSession.getEntry(uri);
			editedFile?.getEditorIntegration(pane).toggleDiff(undefined, true);
		}
	}

	runSessionWorkingSetAction(_accessor: ServicesAccessor, sessionWorkingSet: ChatSessionWorkingSet, uris: readonly URI[]): void {
		sessionWorkingSet.openFileChanges(uris);
	}
});

registerAction2(class AcceptAction extends WorkingSetAction {
	constructor() {
		super({
			id: 'chatEditing.acceptFile',
			title: localize2('accept.file', 'Keep'),
			icon: Codicon.check,
			precondition: ContextKeyExpr.or(ChatContextKeys.inChatSessionWorkingSet.negate(), ChatContextKeys.sessionWorkingSetKeepEnabled),
			menu: [{
				when: ContextKeyExpr.and(ContextKeyExpr.equals('resourceScheme', CHAT_EDITING_MULTI_DIFF_SOURCE_RESOLVER_SCHEME), ContextKeyExpr.notIn(chatEditingResourceContextKey.key, decidedChatEditingResourceContextKey.key)),
				id: MenuId.MultiDiffEditorFileToolbar,
				order: 0,
				group: 'navigation',
			}, {
				id: MenuId.ChatEditingWidgetModifiedFilesToolbar,
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals(chatEditingWidgetFileStateContextKey.key, ModifiedFileEntryState.Modified),
					ContextKeyExpr.or(ChatContextKeys.inChatSessionWorkingSet.negate(), ChatContextKeys.sessionWorkingSetReviewEnabled),
				),
				order: 0,
				group: 'navigation'
			}],
		});
	}

	async runWorkingSetAction(accessor: ServicesAccessor, currentEditingSession: IChatEditingSession, chatWidget: IChatWidget, ...uris: URI[]): Promise<void> {
		await currentEditingSession.accept(...uris);
	}

	async runSessionWorkingSetAction(_accessor: ServicesAccessor, sessionWorkingSet: ChatSessionWorkingSet, uris: readonly URI[]): Promise<void> {
		await sessionWorkingSet.keepFiles(uris);
	}
});

registerAction2(class DiscardAction extends WorkingSetAction {
	constructor() {
		super({
			id: 'chatEditing.discardFile',
			title: localize2('discard.file', 'Undo'),
			icon: Codicon.discard,
			precondition: ContextKeyExpr.or(ChatContextKeys.inChatSessionWorkingSet.negate(), ChatContextKeys.sessionWorkingSetUndoEnabled),
			menu: [{
				when: ContextKeyExpr.and(ContextKeyExpr.equals('resourceScheme', CHAT_EDITING_MULTI_DIFF_SOURCE_RESOLVER_SCHEME), ContextKeyExpr.notIn(chatEditingResourceContextKey.key, decidedChatEditingResourceContextKey.key)),
				id: MenuId.MultiDiffEditorFileToolbar,
				order: 2,
				group: 'navigation',
			}, {
				id: MenuId.ChatEditingWidgetModifiedFilesToolbar,
				// A session working set offers Undo only while its session supports undoing changes to single files.
				when: ContextKeyExpr.and(
					ContextKeyExpr.equals(chatEditingWidgetFileStateContextKey.key, ModifiedFileEntryState.Modified),
					ContextKeyExpr.or(ChatContextKeys.inChatSessionWorkingSet.negate(), ChatContextKeys.sessionWorkingSetHasUndo),
					ContextKeyExpr.or(ChatContextKeys.inChatSessionWorkingSet.negate(), ChatContextKeys.sessionWorkingSetReviewEnabled),
				),
				order: 1,
				group: 'navigation'
			}],
		});
	}

	async runWorkingSetAction(accessor: ServicesAccessor, currentEditingSession: IChatEditingSession, chatWidget: IChatWidget, ...uris: URI[]): Promise<void> {
		await currentEditingSession.reject(...uris);
	}

	async runSessionWorkingSetAction(_accessor: ServicesAccessor, sessionWorkingSet: ChatSessionWorkingSet, uris: readonly URI[]): Promise<void> {
		await sessionWorkingSet.undoFiles(uris);
	}
});

export class ChatEditingAcceptAllAction extends EditingSessionAction {

	constructor() {
		super({
			id: 'chatEditing.acceptAllFiles',
			title: localize('accept', 'Keep'),
			icon: Codicon.check,
			tooltip: localize('acceptAllEdits', 'Keep All Edits'),
			precondition: hasUndecidedChatEditingResourceContextKey,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.Enter,
				when: ContextKeyExpr.and(hasUndecidedChatEditingResourceContextKey, ChatContextKeys.inChatInput),
				weight: KeybindingWeight.WorkbenchContrib,
			},
			menu: [

				{
					id: MenuId.ChatEditingWidgetToolbar,
					group: 'navigation',
					order: 0,
					when: ContextKeyExpr.and(applyingChatEditsFailedContextKey.negate(), ContextKeyExpr.and(hasUndecidedChatEditingResourceContextKey))
				}
			]
		});
	}

	override async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]) {
		await editingSession.accept();
	}
}
registerAction2(ChatEditingAcceptAllAction);

export class ChatEditingDiscardAllAction extends EditingSessionAction {

	constructor() {
		super({
			id: 'chatEditing.discardAllFiles',
			title: localize('discard', 'Undo'),
			icon: Codicon.discard,
			tooltip: localize('discardAllEdits', 'Undo All Edits'),
			precondition: hasUndecidedChatEditingResourceContextKey,
			menu: [
				{
					id: MenuId.ChatEditingWidgetToolbar,
					group: 'navigation',
					order: 1,
					when: ContextKeyExpr.and(applyingChatEditsFailedContextKey.negate(), hasUndecidedChatEditingResourceContextKey)
				}
			],
			keybinding: {
				when: ContextKeyExpr.and(hasUndecidedChatEditingResourceContextKey, ChatContextKeys.inChatInput, ChatContextKeys.inputHasText.negate()),
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyCode.Backspace,
			},
		});
	}

	override async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]) {
		await discardAllEditsWithConfirmation(accessor, editingSession);
	}
}
registerAction2(ChatEditingDiscardAllAction);

export class ToggleExplanationWidgetAction extends EditingSessionAction {

	static readonly ID = 'chatEditing.toggleExplanationWidget';

	constructor() {
		super({
			id: ToggleExplanationWidgetAction.ID,
			title: localize('explainButton', 'Explain'),
			tooltip: localize('toggleExplanationTooltip', 'Toggle Change Explanations'),
			precondition: hasUndecidedChatEditingResourceContextKey,
			menu: [
				{
					id: MenuId.ChatEditingWidgetToolbar,
					group: 'navigation',
					order: 2,
					when: ContextKeyExpr.and(hasUndecidedChatEditingResourceContextKey, ContextKeyExpr.has(`config.${ChatConfiguration.ExplainChangesEnabled}`))
				}
			],
		});
	}

	override async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]) {
		if (editingSession.hasExplanations()) {
			editingSession.clearExplanations();
		} else {
			await editingSession.triggerExplanationGeneration();
		}
	}
}
registerAction2(ToggleExplanationWidgetAction);

export async function discardAllEditsWithConfirmation(accessor: ServicesAccessor, currentEditingSession: IChatEditingSession): Promise<boolean> {

	const dialogService = accessor.get(IDialogService);

	// Ask for confirmation if there are any edits
	const entries = currentEditingSession.entries.get().filter(e => e.state.get() === ModifiedFileEntryState.Modified);
	if (entries.length > 0 && !await confirmUndoAllEdits(dialogService, entries.map(e => e.modifiedURI))) {
		return false;
	}

	await currentEditingSession.reject();
	return true;
}

export class ChatEditingShowChangesAction extends EditingSessionAction {
	static readonly ID = 'chatEditing.viewChanges';
	static readonly LABEL = localize('chatEditing.viewChanges', 'View All Edits');

	constructor() {
		super({
			id: ChatEditingShowChangesAction.ID,
			title: { value: ChatEditingShowChangesAction.LABEL, original: ChatEditingShowChangesAction.LABEL },
			tooltip: ChatEditingShowChangesAction.LABEL,
			f1: true,
			icon: Codicon.diffMultiple,
			precondition: hasUndecidedChatEditingResourceContextKey,
			menu: [
				{
					id: MenuId.ChatEditingWidgetToolbar,
					group: 'navigation',
					order: 4,
					when: ContextKeyExpr.and(applyingChatEditsFailedContextKey.negate(), ContextKeyExpr.and(hasAppliedChatEditsContextKey, hasUndecidedChatEditingResourceContextKey))
				}
			],
		});
	}

	override async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]): Promise<void> {
		await editingSession.show();
	}
}
registerAction2(ChatEditingShowChangesAction);

function filterToUserAttachedContext(attachedContext: readonly IChatRequestVariableEntry[] | undefined): IChatRequestVariableEntry[] {
	if (!attachedContext?.length) {
		return [];
	}
	return attachedContext.filter(a =>
		!isImplicitVariableEntry(a) &&
		!isWorkspaceVariableEntry(a) &&
		!isStringVariableEntry(a) &&
		!(isPromptFileVariableEntry(a) && a.automaticallyAdded) &&
		!(isPromptTextVariableEntry(a) && a.automaticallyAdded)
	);
}

async function restoreRequestToMainInputIfEmpty(widget: IChatWidget | undefined, item: ChatTreeItem): Promise<void> {
	if (!isRequestVM(item)) {
		return;
	}

	await restoreMessageToMainInput(widget, item.messageText, item.attachedContext);
}

interface IRestoredMessage {
	readonly text: string;
	readonly attachedContext: readonly IChatRequestVariableEntry[] | undefined;
}

/**
 * Restores a request message and its user attachments to the main chat input when the input is
 * empty, or when it still holds exactly `replaceable` (a message restored earlier, with its user
 * attachments unchanged). Otherwise leaves the user's draft untouched.
 */
async function restoreMessageToMainInput(widget: IChatWidget | undefined, messageText: string, attachedContext: readonly IChatRequestVariableEntry[] | undefined, replaceable?: IRestoredMessage): Promise<void> {
	if (!widget) {
		return;
	}

	const input = widget.inputPart;
	const value = input.inputEditor.getValue();
	const inputAttachmentIds = filterToUserAttachedContext(input.attachmentModel.attachments).map(attachment => attachment.id);
	const isEmpty = !value && !inputAttachmentIds.length;
	const isUnchangedRestore = !!replaceable && value === replaceable.text && equals(inputAttachmentIds, filterToUserAttachedContext(replaceable.attachedContext).map(attachment => attachment.id));
	if (!isEmpty && !isUnchangedRestore) {
		return;
	}

	input.focus();
	input.setValue(messageText, false);
	const userAttachments = filterToUserAttachedContext(attachedContext);
	// Replacing an earlier restore must also clear the attachments that restore added.
	if (userAttachments.length || isUnchangedRestore) {
		await input.restoreAttachments(userAttachments);
	}
}

/**
 * Context of a checkpoint action whose transcript control already asked the user in place to
 * confirm discarding edits.
 */
export interface IDiscardEditsConfirmedContext {
	readonly item: unknown;
	readonly discardEditsConfirmed: true;
}

function isDiscardEditsConfirmedContext(context: unknown): context is IDiscardEditsConfirmedContext {
	return !!context && typeof context === 'object' && (context as Partial<IDiscardEditsConfirmedContext>).discardEditsConfirmed === true;
}

interface IRestoreConfirmationOptions {
	/** Whether the user already confirmed in the transcript that edits get discarded. */
	readonly discardEditsConfirmed?: boolean;
}

/**
 * Rolls the chat back to before the given request, asking for confirmation first unless the user
 * opted out. Does not change the checkpoint; callers own it, including when this returns `false`.
 */
async function restoreSnapshotWithConfirmationByRequestId(accessor: ServicesAccessor, sessionResource: URI, requestId: string, options?: IRestoreConfirmationOptions): Promise<boolean> {
	const configurationService = accessor.get(IConfigurationService);
	const dialogService = accessor.get(IDialogService);
	const chatService = accessor.get(IChatService);
	const chatModel = chatService.getSession(sessionResource);
	if (!chatModel) {
		return false;
	}

	const session = chatModel.editingSession;
	if (!session) {
		return false;
	}

	const chatRequests = chatModel.getRequests();
	const itemIndex = chatRequests.findIndex(request => request.id === requestId);
	if (itemIndex === -1) {
		return false;
	}

	const editsToUndo = chatRequests.length - itemIndex;

	const requestsToRemove = chatRequests.slice(itemIndex);
	const requestIdsToRemove = new Set(requestsToRemove.map(request => request.id));
	const entriesModifiedInRequestsToRemove = session.entries.get().filter((entry) => requestIdsToRemove.has(entry.lastModifyingRequestId)) ?? [];
	// Requests that an earlier restore already rolled back are no longer in the transcript and their edits are already undone.
	const visibleRequestsToRemove = requestsToRemove.filter(request => !isRequestRolledBack(request));
	// Requests can have edits outside the working set, e.g. in agent host sessions.
	const hasEditsOutsideWorkingSet = entriesModifiedInRequestsToRemove.length === 0 && hasEditsToDiscard(session, requestsToRemove);
	const hasNoEdits = entriesModifiedInRequestsToRemove.length === 0 && !hasEditsOutsideWorkingSet;
	// Agent host sessions confirm discarding edits outside the working set in the transcript; do not ask a second time.
	const shouldPrompt = !(hasEditsOutsideWorkingSet && options?.discardEditsConfirmed) && configurationService.getValue('chat.editing.confirmEditRequestRemoval') === true;

	let title = editsToUndo === 1
		? localize('chat.removeLast.confirmation.title', "Do you want to undo your last edit?")
		: localize('chat.remove.confirmation.title', "Do you want to undo {0} edits?", editsToUndo);
	let message: string;
	if (hasNoEdits || hasEditsOutsideWorkingSet) {
		if (visibleRequestsToRemove.length <= 1) {
			title = localize('chat.removeLastRequest.confirmation.title', "Do you want to remove your last request?");
			message = hasNoEdits
				? localize('chat.removeLast.confirmation.conversationOnly.message', "This will remove your last request and its response from the conversation. Do you want to proceed?")
				: localize('chat.removeLast.confirmation.fileEdits.message', "This will remove your last request and undo its file edits. Do you want to proceed?");
		} else {
			title = localize('chat.removeRequests.confirmation.title', "Do you want to remove this and all subsequent requests?");
			message = hasNoEdits
				? localize('chat.remove.confirmation.conversationOnly.message', "This will remove this request, all subsequent requests, and their responses from the conversation. Do you want to proceed?")
				: localize('chat.remove.confirmation.fileEdits.message', "This will remove this request and all subsequent requests, and undo their file edits. Do you want to proceed?");
		}
	} else if (editsToUndo === 1) {
		if (entriesModifiedInRequestsToRemove.length === 1) {
			message = localize('chat.removeLast.confirmation.message2', "This will remove your last request and undo the edits made to {0}. Do you want to proceed?", basename(entriesModifiedInRequestsToRemove[0].modifiedURI));
		} else {
			message = localize('chat.removeLast.confirmation.multipleEdits.message', "This will remove your last request and undo edits made to {0} files in your working set. Do you want to proceed?", entriesModifiedInRequestsToRemove.length);
		}
	} else {
		if (entriesModifiedInRequestsToRemove.length === 1) {
			message = localize('chat.remove.confirmation.message2', "This will remove all subsequent requests and undo edits made to {0}. Do you want to proceed?", basename(entriesModifiedInRequestsToRemove[0].modifiedURI));
		} else {
			message = localize('chat.remove.confirmation.multipleEdits.message', "This will remove all subsequent requests and undo edits made to {0} files in your working set. Do you want to proceed?", entriesModifiedInRequestsToRemove.length);
		}
	}

	const confirmation = shouldPrompt
		? await dialogService.confirm({
			title,
			message: message,
			primaryButton: localize('chat.remove.confirmation.primaryButton', "Yes"),
			checkbox: { label: localize('chat.remove.confirmation.checkbox', "Don't ask again"), checked: false },
			type: 'info'
		})
		: { confirmed: true };

	if (!confirmation.confirmed) {
		return false;
	}

	if (confirmation.checkboxChecked) {
		await configurationService.updateValue('chat.editing.confirmEditRequestRemoval', false);
	}

	await chatService.cancelCurrentRequestForSession(sessionResource, 'restoreCheckpoint');

	// Restore the snapshot to what it was before the request(s) that we deleted
	const snapshotRequestId = chatRequests[itemIndex].id;
	await session.restoreSnapshot(snapshotRequestId, undefined);
	return true;
}

async function restoreSnapshotWithConfirmation(accessor: ServicesAccessor, item: ChatTreeItem, options?: IRestoreConfirmationOptions): Promise<boolean> {
	const requestId = isRequestVM(item) ? item.id :
		isResponseVM(item) ? item.requestId : undefined;

	if (!requestId) {
		return false;
	}

	return restoreSnapshotWithConfirmationByRequestId(accessor, item.sessionResource, requestId, options);
}

/**
 * Selects the item as the checkpoint and restores to it. When the user cancels the confirmation,
 * the checkpoint that was active before is selected again.
 */
async function restoreCheckpointWithConfirmation(accessor: ServicesAccessor, widget: IChatWidget | undefined, item: ChatTreeItem, options?: IRestoreConfirmationOptions): Promise<boolean> {
	const model = widget?.viewModel?.model;
	const previousCheckpoint = model?.checkpoint;
	model?.setCheckpoint(item.id);
	const confirmed = await restoreSnapshotWithConfirmation(accessor, item, options);
	if (!confirmed) {
		model?.setCheckpoint(previousCheckpoint?.id);
	}
	return confirmed;
}

registerAction2(class RemoveAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.undoEdits',
			title: localize2('chat.undoEdits.label', "Undo Requests"),
			f1: false,
			category: CHAT_CATEGORY,
			icon: Codicon.discard,
			keybinding: {
				primary: KeyCode.Delete,
				mac: {
					primary: KeyMod.CtrlCmd | KeyCode.Backspace,
				},
				when: ContextKeyExpr.and(ChatContextKeys.inChatSession, EditorContextKeys.textInputFocus.negate(), InputFocusedContext.toNegated(), ChatContextKeys.inChatQuestionCarousel.negate(), ChatContextKeys.readOnly.negate()),
				weight: KeybindingWeight.WorkbenchContrib,
			},
			menu: [
				{
					id: MenuId.ChatMessageTitle,
					group: 'navigation',
					order: 2,
					when: ContextKeyExpr.and(ContextKeyExpr.equals(`config.${ChatConfiguration.EditRequests}`, 'input').negate(), ContextKeyExpr.equals(`config.${ChatConfiguration.CheckpointsEnabled}`, false), ContextKeyExpr.or(ChatContextKeys.lockedToCodingAgent.negate(), ChatContextKeyExprs.isAgentHostSession), ChatContextKeys.readOnly.negate()),
				}
			]
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		let item = args[0] as ChatTreeItem | undefined;
		const chatWidgetService = accessor.get(IChatWidgetService);
		const configurationService = accessor.get(IConfigurationService);
		const widget = (isChatTreeItem(item) && chatWidgetService.getWidgetBySessionResource(item.sessionResource)) || chatWidgetService.lastFocusedWidget;
		if (!isResponseVM(item) && !isRequestVM(item)) {
			item = widget?.getFocus();
		}

		if (!item) {
			return;
		}

		const confirmed = await restoreSnapshotWithConfirmation(accessor, item);

		if (confirmed && isRequestVM(item) && configurationService.getValue('chat.undoRequests.restoreInput')) {
			widget?.focusInput();
			widget?.input.setValue(item.messageText, false);
			const userAttachments = filterToUserAttachedContext(item.attachedContext);
			if (userAttachments.length) {
				await widget?.input.restoreAttachments(userAttachments);
			}
		}
	}
});

export const RestoreCheckpointActionId = 'workbench.action.chat.restoreCheckpoint';

registerAction2(class RestoreCheckpointAction extends Action2 {
	constructor() {
		super({
			id: RestoreCheckpointActionId,
			title: localize2('chat.restoreCheckpoint.label', "Restore Checkpoint"),
			tooltip: localize2('chat.restoreCheckpoint.tooltip', "Restores workspace and chat to this point"),
			f1: false,
			category: CHAT_CATEGORY,
			keybinding: {
				primary: KeyCode.Delete,
				mac: {
					primary: KeyMod.CtrlCmd | KeyCode.Backspace,
				},
				when: ContextKeyExpr.and(ChatContextKeys.inChatSession, EditorContextKeys.textInputFocus.negate(), InputFocusedContext.toNegated(), ChatContextKeys.inChatQuestionCarousel.negate(), ChatContextKeys.readOnly.negate()),
				weight: KeybindingWeight.WorkbenchContrib,
			},
			menu: [
				{
					id: MenuId.ChatMessageCheckpoint,
					group: 'navigation',
					order: 2,
					when: ContextKeyExpr.and(ChatContextKeys.isRequest, ContextKeyExpr.or(ChatContextKeys.lockedToCodingAgent.negate(), ChatContextKeyExprs.isAgentHostSession), ChatContextKeys.isFirstRequest.negate(), ChatContextKeys.readOnly.negate())
				}
			]
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		const context = args[0];
		const discardEditsConfirmed = isDiscardEditsConfirmedContext(context);
		let item = (discardEditsConfirmed ? context.item : context) as ChatTreeItem | undefined;
		const chatWidgetService = accessor.get(IChatWidgetService);
		const widget = (isChatTreeItem(item) && chatWidgetService.getWidgetBySessionResource(item.sessionResource)) || chatWidgetService.lastFocusedWidget;
		if (!isResponseVM(item) && !isRequestVM(item)) {
			item = widget?.getFocus();
		}

		if (!item) {
			return;
		}

		const confirmed = await restoreCheckpointWithConfirmation(accessor, widget, item, { discardEditsConfirmed });
		if (!confirmed) {
			return;
		}

		await restoreRequestToMainInputIfEmpty(widget, item);
	}
});

export const StartOverActionId = 'workbench.action.chat.startOver';

registerAction2(class StartOverAction extends Action2 {
	constructor() {
		super({
			id: StartOverActionId,
			title: localize2('chat.startOver.label', "Start Over"),
			tooltip: localize2('chat.startOver.tooltip', "Clears the chat and undoes all changes"),
			f1: false,
			category: CHAT_CATEGORY,
			menu: [
				{
					id: MenuId.ChatMessageCheckpoint,
					group: 'navigation',
					order: 2,
					when: ContextKeyExpr.and(ChatContextKeys.isRequest, ContextKeyExpr.or(ChatContextKeys.lockedToCodingAgent.negate(), ChatContextKeyExprs.isAgentHostSession), ChatContextKeys.isFirstRequest, ChatContextKeys.readOnly.negate())
				}
			]
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		const context = args[0];
		const discardEditsConfirmed = isDiscardEditsConfirmedContext(context);
		let item = (discardEditsConfirmed ? context.item : context) as ChatTreeItem | undefined;
		const chatWidgetService = accessor.get(IChatWidgetService);
		const widget = (isChatTreeItem(item) && chatWidgetService.getWidgetBySessionResource(item.sessionResource)) || chatWidgetService.lastFocusedWidget;
		if (!isResponseVM(item) && !isRequestVM(item)) {
			item = widget?.getFocus();
		}

		if (!item) {
			return;
		}

		const confirmed = await restoreCheckpointWithConfirmation(accessor, widget, item, { discardEditsConfirmed });
		if (!confirmed) {
			return;
		}

		await restoreRequestToMainInputIfEmpty(widget, item);
	}
});

registerAction2(class RestoreLastCheckpoint extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.restoreLastCheckpoint',
			title: localize2('chat.restoreLastCheckpoint.label', "Restore to Last Checkpoint"),
			f1: true,
			category: CHAT_CATEGORY,
			icon: Codicon.discard,
			// Omit `inChat` because the Command Palette evaluates preconditions in the active editor's
			// context rather than a focused Chat view. The read-only/locked guards below still apply in
			// chat editors, and `run` checks the target widget directly for sidebar chats.
			precondition: ContextKeyExpr.and(
				ChatContextKeys.enabled,
				ContextKeyExpr.equals(`config.${ChatConfiguration.CheckpointsEnabled}`, true),
				ContextKeyExpr.or(ChatContextKeys.lockedToCodingAgent.negate(), ChatContextKeyExprs.isAgentHostSession),
				ChatContextKeys.readOnly.negate()
			)
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		const item = args[0];
		const chatWidgetService = accessor.get(IChatWidgetService);
		const chatService = accessor.get(IChatService);
		const instantiationService = accessor.get(IInstantiationService);
		const widget = (isChatTreeItem(item) && chatWidgetService.getWidgetBySessionResource(item.sessionResource)) || chatWidgetService.lastFocusedWidget;
		const sessionResource = widget?.viewModel?.sessionResource;
		if (!widget || !sessionResource) {
			alert(localize('chat.restoreLastCheckpoint.noSession', 'There is no chat session to restore.'));
			return;
		}
		if (widget.isReadOnly || (widget.isLockedToCodingAgent && !isAgentHostSessionResource(sessionResource))) {
			alert(localize('chat.restoreLastCheckpoint.unavailable', 'Checkpoints cannot be restored in this chat session.'));
			return;
		}

		const chatModel = chatService.getSession(sessionResource);
		if (!chatModel?.editingSession) {
			alert(localize('chat.restoreCheckpoint.none', 'There is no checkpoint to restore.'));
			return;
		}

		// The command can run from the Command Palette while the target chat is hidden; never
		// roll back a session the user cannot see.
		if (!widget.visible && !await chatWidgetService.reveal(widget)) {
			alert(localize('chat.restoreLastCheckpoint.noSession', 'There is no chat session to restore.'));
			return;
		}
		if (widget.viewModel?.editing) {
			// Editing a request selects it as the checkpoint without restoring any files. Ending the edit
			// asks before discarding unsent changes, which canceling the restore could not bring back.
			await widget.cancelEditing();
			if (widget.viewModel?.editing || !widget.visible || !isEqual(widget.viewModel?.sessionResource, sessionResource)) {
				return;
			}
		}

		// Step back from the earliest request that is already rolled back. The checkpoint only lives in
		// memory, while the editing session's request disablement survives reloads and redos.
		const requests = chatModel.getRequests();
		const previousCheckpoint = chatModel.checkpoint;
		const firstRolledBackIndex = requests.findIndex(isRequestRolledBack);
		const boundaryIndex = Math.min(
			firstRolledBackIndex === -1 ? requests.length : firstRolledBackIndex,
			previousCheckpoint ? requests.indexOf(previousCheckpoint) : requests.length
		);
		if (boundaryIndex <= 0) {
			alert(localize('chat.restoreCheckpoint.none', 'There is no checkpoint to restore.'));
			return;
		}
		const checkpointRequest = requests[boundaryIndex - 1];
		// The request at the boundary is the one a previous restore put into the input, if any.
		const previouslyRestoredRequest = boundaryIndex < requests.length ? requests[boundaryIndex] : undefined;

		chatModel.setCheckpoint(checkpointRequest.id);
		const rollBackCheckpoint = () => {
			// Keep the new checkpoint if the files moved (e.g. a partially failed restore) or if another
			// action has changed the checkpoint since.
			if (chatModel.checkpoint === checkpointRequest && !isRequestRolledBack(checkpointRequest)) {
				chatModel.setCheckpoint(previousCheckpoint?.id);
			}
		};
		let confirmed: boolean;
		try {
			confirmed = await instantiationService.invokeFunction(accessor => restoreSnapshotWithConfirmationByRequestId(accessor, sessionResource, checkpointRequest.id));
		} catch (error) {
			rollBackCheckpoint();
			throw error;
		}
		if (!confirmed) {
			rollBackCheckpoint();
			return;
		}

		if (!isEqual(widget.viewModel?.sessionResource, sessionResource)) {
			return;
		}
		await restoreMessageToMainInput(widget, checkpointRequest.message.text, checkpointRequest.attachedContext, previouslyRestoredRequest && {
			text: previouslyRestoredRequest.message.text,
			attachedContext: previouslyRestoredRequest.attachedContext,
		});
	}
});

/**
 * Whether removing the requests discards file edits. The edits of requests that an earlier restore
 * already rolled back are already undone.
 */
export function hasEditsToDiscard(session: IChatEditingSession, requestsToRemove: readonly IChatRequestModel[]): boolean {
	return requestsToRemove.some(request => !isRequestRolledBack(request) && session.hasEditsInRequest(request.id));
}

/**
 * Whether the editing session has rolled back the request's edits, which hides it from the transcript.
 */
function isRequestRolledBack(request: IChatRequestModel): boolean {
	return !!request.shouldBeRemovedOnSend && !request.shouldBeRemovedOnSend.afterUndoStop;
}

registerAction2(class EditAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.editRequests',
			title: localize2('chat.editRequests.label', "Edit Request"),
			f1: false,
			category: CHAT_CATEGORY,
			icon: Codicon.edit,
			keybinding: {
				primary: KeyCode.Enter,
				when: ContextKeyExpr.and(ChatContextKeys.inChatSession, EditorContextKeys.textInputFocus.negate(), EditorContextKeys.hoverFocused.negate(), ChatContextKeys.readOnly.negate()),
				weight: KeybindingWeight.WorkbenchContrib,
			},
			menu: [
				{
					id: MenuId.ChatMessageTitle,
					group: 'navigation',
					order: 2,
					when: ContextKeyExpr.and(ContextKeyExpr.or(ContextKeyExpr.equals(`config.${ChatConfiguration.EditRequests}`, 'hover'), ContextKeyExpr.equals(`config.${ChatConfiguration.EditRequests}`, 'input')), ChatContextKeys.readOnly.negate())
				}
			]
		});
	}

	async run(accessor: ServicesAccessor, ...args: unknown[]) {
		let item = args[0] as ChatTreeItem | undefined;
		const chatWidgetService = accessor.get(IChatWidgetService);
		const widget = (isChatTreeItem(item) && chatWidgetService.getWidgetBySessionResource(item.sessionResource)) || chatWidgetService.lastFocusedWidget;
		if (!isResponseVM(item) && !isRequestVM(item)) {
			item = widget?.getFocus();
		}

		if (!item) {
			return;
		}

		if (isRequestVM(item)) {
			widget?.startEditing(item.id);
		}
	}
});

export interface ChatEditingActionContext {
	readonly sessionResource: URI;
	readonly requestId: string;
	readonly uri: URI;
	readonly stopId: string | undefined;
}

registerAction2(class OpenWorkingSetHistoryAction extends Action2 {

	static readonly id = 'chat.openFileUpdatedBySnapshot';
	constructor() {
		super({
			id: OpenWorkingSetHistoryAction.id,
			title: localize('chat.openFileUpdatedBySnapshot.label', "Open File"),
			menu: [{
				id: MenuId.ChatEditingCodeBlockContext,
				group: 'navigation',
				order: 0,
			},]
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const context = args[0] as ChatEditingActionContext | undefined;
		if (!context?.sessionResource) {
			return;
		}

		const editorService = accessor.get(IEditorService);
		await editorService.openEditor({ resource: context.uri });
	}
});

registerAction2(class OpenWorkingSetHistoryAction extends Action2 {

	static readonly id = 'chat.openFileSnapshot';
	constructor() {
		super({
			id: OpenWorkingSetHistoryAction.id,
			title: localize('chat.openSnapshot.label', "Open File Snapshot"),
			menu: [{
				id: MenuId.ChatEditingCodeBlockContext,
				group: 'navigation',
				order: 1,
			},]
		});
	}

	override async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const context = args[0] as ChatEditingActionContext | undefined;
		if (!context?.sessionResource) {
			return;
		}

		const chatService = accessor.get(IChatService);
		const chatEditingService = accessor.get(IChatEditingService);
		const editorService = accessor.get(IEditorService);

		const chatModel = chatService.getSession(context.sessionResource);
		if (!chatModel) {
			return;
		}

		const snapshot = chatEditingService.getEditingSession(chatModel.sessionResource)?.getSnapshotUri(context.requestId, context.uri, context.stopId);
		if (snapshot) {
			const editor = await editorService.openEditor({ resource: snapshot, label: localize('chatEditing.snapshot', '{0} (Snapshot)', basename(context.uri)), options: { activation: EditorActivation.ACTIVATE } });
			if (isCodeEditor(editor)) {
				editor.updateOptions({ readOnly: true });
			}
		}
	}
});

registerAction2(class ResolveSymbolsContextAction extends EditingSessionAction {
	constructor() {
		super({
			id: 'workbench.action.edits.addFilesFromReferences',
			title: localize2('addFilesFromReferences', "Add Files From References"),
			f1: false,
			category: CHAT_CATEGORY,
			menu: {
				id: MenuId.ChatInputSymbolAttachmentContext,
				group: 'navigation',
				order: 1,
				when: ContextKeyExpr.and(ChatContextKeys.chatModeKind.isEqualTo(ChatModeKind.Ask), EditorContextKeys.hasReferenceProvider)
			}
		});
	}

	override async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]): Promise<void> {
		if (args.length === 0 || !isLocation(args[0])) {
			return;
		}

		const textModelService = accessor.get(ITextModelService);
		const languageFeaturesService = accessor.get(ILanguageFeaturesService);
		const symbol = args[0] as Location;

		const modelReference = await textModelService.createModelReference(symbol.uri);
		try {
			const textModel = modelReference.object.textEditorModel;
			if (!textModel) {
				return;
			}

			const position = new Position(symbol.range.startLineNumber, symbol.range.startColumn);

			const [references, definitions, implementations] = await Promise.all([
				this.getReferences(position, textModel, languageFeaturesService),
				this.getDefinitions(position, textModel, languageFeaturesService),
				this.getImplementations(position, textModel, languageFeaturesService)
			]);

			// Sort the references, definitions and implementations by
			// how important it is that they make it into the working set as it has limited size
			const attachments = [];
			for (const reference of [...definitions, ...implementations, ...references]) {
				attachments.push(chatWidget.attachmentModel.asFileVariableEntry(reference.uri));
			}

			chatWidget.attachmentModel.addContext(...attachments);
		} finally {
			modelReference.dispose();
		}
	}

	private async getReferences(position: Position, textModel: ITextModel, languageFeaturesService: ILanguageFeaturesService): Promise<Location[]> {
		const referenceProviders = languageFeaturesService.referenceProvider.all(textModel);

		const references = await Promise.all(referenceProviders.map(async (referenceProvider) => {
			return await referenceProvider.provideReferences(textModel, position, { includeDeclaration: true }, CancellationToken.None) ?? [];
		}));

		return references.flat();
	}

	private async getDefinitions(position: Position, textModel: ITextModel, languageFeaturesService: ILanguageFeaturesService): Promise<Location[]> {
		const definitionProviders = languageFeaturesService.definitionProvider.all(textModel);

		const definitions = await Promise.all(definitionProviders.map(async (definitionProvider) => {
			return await definitionProvider.provideDefinition(textModel, position, CancellationToken.None) ?? [];
		}));

		return definitions.flat();
	}

	private async getImplementations(position: Position, textModel: ITextModel, languageFeaturesService: ILanguageFeaturesService): Promise<Location[]> {
		const implementationProviders = languageFeaturesService.implementationProvider.all(textModel);

		const implementations = await Promise.all(implementationProviders.map(async (implementationProvider) => {
			return await implementationProvider.provideImplementation(textModel, position, CancellationToken.None) ?? [];
		}));

		return implementations.flat();
	}
});

export class ViewPreviousEditsAction extends EditingSessionAction {
	static readonly Id = 'chatEditing.viewPreviousEdits';
	static readonly Label = localize('chatEditing.viewPreviousEdits', 'View Previous Edits');

	constructor() {
		super({
			id: ViewPreviousEditsAction.Id,
			title: { value: ViewPreviousEditsAction.Label, original: ViewPreviousEditsAction.Label },
			tooltip: ViewPreviousEditsAction.Label,
			f1: true,
			icon: Codicon.diffMultiple,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, hasUndecidedChatEditingResourceContextKey.negate()),
			menu: [
				{
					id: MenuId.ChatEditingWidgetToolbar,
					group: 'navigation',
					order: 4,
					when: ContextKeyExpr.and(applyingChatEditsFailedContextKey.negate(), ContextKeyExpr.and(hasAppliedChatEditsContextKey, hasUndecidedChatEditingResourceContextKey.negate()))
				}
			],
		});
	}

	override async runEditingSessionAction(accessor: ServicesAccessor, editingSession: IChatEditingSession, chatWidget: IChatWidget, ...args: unknown[]): Promise<void> {
		await editingSession.show(true);
	}
}
registerAction2(ViewPreviousEditsAction);

/**
 * Workbench command to explore accepting working set changes from an extension. Executing
 * the command will accept the changes for the provided resources across all edit sessions,
 * and keep them in the session working sets that chats show in place of their editing session's.
 */
CommandsRegistry.registerCommand('_chat.editSessions.accept', async (accessor: ServicesAccessor, resources: UriComponents[]) => {
	if (resources.length === 0) {
		return;
	}

	const uris = resources.map(resource => URI.revive(resource));
	const chatEditingService = accessor.get(IChatEditingService);
	const chatWidgetService = accessor.get(IChatWidgetService);
	for (const editingSession of chatEditingService.editingSessionsObs.get()) {
		await editingSession.accept(...uris);
	}

	// Several chats can show the same session.
	const sessions = new ResourceSet();
	const sessionWorkingSets = chatWidgetService.getAllWidgets().flatMap(widget => {
		const sessionResource = widget.viewModel?.sessionResource;
		const sessionWorkingSet = widget.input.sessionWorkingSet;
		if (!sessionResource || !sessionWorkingSet || sessions.has(sessionResource)) {
			return [];
		}
		sessions.add(sessionResource);
		return [sessionWorkingSet];
	});
	await Promise.all(sessionWorkingSets.map(sessionWorkingSet => sessionWorkingSet.keepAcceptedFiles(uris)));
});
