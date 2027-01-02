/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Event } from '../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../../base/common/observable.js';
import { EditorContextKeys } from '../../../../../editor/common/editorContextKeys.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { GroupsOrder, IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { CHAT_CATEGORY } from '../../../chat/browser/actions/chatActions.js';
import { shouldIncludeRawPRReviewComments } from './agentFeedbackService.js';
import { IAgentFeedbackService } from '../agentFeedback.js';
import { AgentFeedbackState } from '../agentFeedbackModel.js';
import { getActiveResourceCandidates, getFeedbackSessionCandidates } from './agentFeedbackEditorUtils.js';
import { Menus } from '../menus.js';
import { ICodeReviewService } from '../codeReviewService.js';
import { getSessionEditorComments, ISessionEditorComment, SessionEditorCommentSource } from './sessionEditorComments.js';
import { IPlanReviewFeedbackService } from '../../../chat/browser/planReviewFeedback/planReviewFeedbackService.js';
export const submitFeedbackActionId = 'agentFeedbackEditor.action.submit';
export const navigatePreviousFeedbackActionId = 'agentFeedbackEditor.action.navigatePrevious';
export const navigateNextFeedbackActionId = 'agentFeedbackEditor.action.navigateNext';
export const clearAllFeedbackActionId = 'agentFeedbackEditor.action.clearAll';
export const navigationBearingFakeActionId = 'agentFeedbackEditor.navigation.bearings';
export const hasSessionEditorComments = new RawContextKey<boolean>('agentFeedbackEditor.hasSessionComments', false);
export const hasUnsubmittedAgentFeedback = new RawContextKey<boolean>('agentFeedbackEditor.hasUnsubmittedAgentFeedback', false);
export const hasActiveSessionAgentFeedback = new RawContextKey<boolean>('agentFeedbackEditor.hasActiveSessionAgentFeedback', false);
export const submitActiveSessionFeedbackActionId = 'agentFeedbackEditor.action.submitActiveSession';

abstract class AgentFeedbackEditorAction extends Action2 {

	constructor(desc: ConstructorParameters<typeof Action2>[0]) {
		super({
			category: CHAT_CATEGORY,
			...desc,
		});
	}

	override async run(accessor: ServicesAccessor): Promise<boolean | void> {
		const editorService = accessor.get(IEditorService);
		const agentFeedbackService = accessor.get(IAgentFeedbackService);
		const codeReviewService = accessor.get(ICodeReviewService);

		const editorGroupsService = accessor.get(IEditorGroupsService);

		const activePane = editorService.activeEditorPane
			?? editorGroupsService.getGroups(GroupsOrder.MOST_RECENTLY_ACTIVE).find(g => g.activeEditorPane)?.activeEditorPane
			?? editorService.visibleEditorPanes[0];
		const candidates = getActiveResourceCandidates(activePane?.input);
		const sessionCandidates = getFeedbackSessionCandidates(candidates, candidate =>
			agentFeedbackService.getFeedbackSessionResource(candidate)
			?? agentFeedbackService.getMostRecentSessionForResource(candidate));
		for (const { resource, sessionResource } of sessionCandidates) {
			const comments = getSessionEditorComments(
				sessionResource,
				agentFeedbackService.getFeedback(sessionResource),
				codeReviewService.getPRReviewState(sessionResource).get(),
				agentFeedbackService.getVisibleResolvedFeedbackIds(sessionResource),
				shouldIncludeRawPRReviewComments(agentFeedbackService, sessionResource),
			);
			if (comments.length > 0) {
				return this.runWithSession(accessor, sessionResource, resource, comments);
			}
		}
	}

	abstract runWithSession(accessor: ServicesAccessor, sessionResource: URI, resource: URI, comments: readonly ISessionEditorComment[]): Promise<boolean | void> | boolean | void;
}

class SubmitFeedbackAction extends AgentFeedbackEditorAction {

	constructor() {
		super({
			id: submitFeedbackActionId,
			title: localize2('agentFeedback.submit', 'Submit Feedback'),
			shortTitle: localize2('agentFeedback.submitShort', 'Submit'),
			icon: Codicon.send,
			precondition: ChatContextKeys.enabled,
			keybinding: {
				weight: KeybindingWeight.SessionsContrib,
				when: ContextKeyExpr.and(IsSessionsWindowContext, EditorContextKeys.editorTextFocus, hasUnsubmittedAgentFeedback),
				primary: KeyMod.CtrlCmd | KeyCode.Enter,
			},
			menu: {
				id: Menus.AgentFeedbackEditorContent,
				group: 'a_submit',
				order: 0,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, hasUnsubmittedAgentFeedback),
			},
		});
	}

	override async runWithSession(accessor: ServicesAccessor, sessionResource: URI, resource: URI): Promise<boolean> {
		const agentFeedbackService = accessor.get(IAgentFeedbackService);
		const planReviewFeedbackService = accessor.get(IPlanReviewFeedbackService);
		if (planReviewFeedbackService.isActivePlanReview(resource)) {
			return planReviewFeedbackService.submitAllFeedback(resource);
		}
		return agentFeedbackService.submitFeedback(sessionResource);
	}
}

class NavigateFeedbackAction extends AgentFeedbackEditorAction {

	constructor(private readonly _next: boolean) {
		super({
			id: _next ? navigateNextFeedbackActionId : navigatePreviousFeedbackActionId,
			title: _next
				? localize2('agentFeedback.next', 'Go to Next Feedback Comment')
				: localize2('agentFeedback.previous', 'Go to Previous Feedback Comment'),
			icon: _next ? Codicon.arrowDown : Codicon.arrowUp,
			f1: true,
			precondition: ChatContextKeys.enabled,
			menu: {
				id: Menus.AgentFeedbackEditorContent,
				group: 'navigate',
				order: _next ? 2 : 1,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, hasSessionEditorComments),
			},
		});
	}

	override async runWithSession(accessor: ServicesAccessor, sessionResource: URI): Promise<void> {
		const agentFeedbackService = accessor.get(IAgentFeedbackService);
		const codeReviewService = accessor.get(ICodeReviewService);
		const comments = getSessionEditorComments(
			sessionResource,
			agentFeedbackService.getFeedback(sessionResource),
			codeReviewService.getPRReviewState(sessionResource).get(),
			agentFeedbackService.getVisibleResolvedFeedbackIds(sessionResource),
			shouldIncludeRawPRReviewComments(agentFeedbackService, sessionResource),
		);

		const comment = agentFeedbackService.getNextNavigableItem(sessionResource, comments, this._next);
		if (!comment) {
			return;
		}

		await agentFeedbackService.revealSessionComment(sessionResource, comment.id, comment.resourceUri, comment.range, comment.codeSelection);
	}
}

class ClearAllFeedbackAction extends AgentFeedbackEditorAction {

	constructor() {
		const title = localize2('agentFeedback.clearAll', 'Clear All Feedback');
		super({
			id: clearAllFeedbackActionId,
			title,
			shortTitle: localize2('agentFeedback.clearAllShort', 'Clear All'),
			tooltip: title,
			icon: Codicon.clearAll,
			f1: true,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled),
			menu: {
				id: Menus.AgentFeedbackEditorContent,
				group: 'a_submit',
				order: 1,
				when: ContextKeyExpr.and(ChatContextKeys.enabled, hasUnsubmittedAgentFeedback),
			},
		});
	}

	override async runWithSession(accessor: ServicesAccessor, sessionResource: URI, _resource: URI, comments: readonly ISessionEditorComment[]): Promise<void> {
		const agentFeedbackService = accessor.get(IAgentFeedbackService);
		const dialogService = accessor.get(IDialogService);

		// Only feedback comments are cleared; pull request review comments stay.
		const count = comments.filter(comment => comment.source === SessionEditorCommentSource.AgentFeedback).length;
		if (count > 0) {
			const { confirmed } = await dialogService.confirm({
				type: 'warning',
				message: count === 1
					? localize('agentFeedback.clearAllConfirmSingle', "Clear 1 feedback comment?")
					: localize('agentFeedback.clearAllConfirm', "Clear all {0} feedback comments?", count),
				detail: localize('agentFeedback.clearAllConfirmDetail', "This removes the feedback comments from all files in this session. This action cannot be undone."),
				primaryButton: localize({ key: 'agentFeedback.clearAllConfirmButton', comment: ['&& denotes a mnemonic'] }, "&&Clear All"),
			});
			if (!confirmed) {
				return;
			}
		}

		agentFeedbackService.clearFeedback(sessionResource);
	}
}

class SubmitActiveSessionFeedbackAction extends Action2 {

	static readonly ID = submitActiveSessionFeedbackActionId;

	constructor() {
		super({
			id: SubmitActiveSessionFeedbackAction.ID,
			title: localize2('agentFeedback.submitFeedback', 'Submit Feedback'),
			icon: Codicon.comment,
			category: CHAT_CATEGORY,
			f1: true,
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, hasActiveSessionAgentFeedback),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const agentFeedbackService = accessor.get(IAgentFeedbackService);

		const sessionResource = agentFeedbackService.activeFeedbackSessionResource.get();
		const hasAcceptedFeedback = agentFeedbackService.getFeedback(sessionResource).some(item => item.state === AgentFeedbackState.Accepted);
		if (!hasAcceptedFeedback) {
			return;
		}

		await agentFeedbackService.submitFeedback(sessionResource);
	}
}

export function registerAgentFeedbackEditorActions(): IDisposable {
	const store = new DisposableStore();
	store.add(registerAction2(SubmitFeedbackAction));
	store.add(registerAction2(SubmitActiveSessionFeedbackAction));
	store.add(registerAction2(class extends NavigateFeedbackAction { constructor() { super(false); } }));
	store.add(registerAction2(class extends NavigateFeedbackAction { constructor() { super(true); } }));
	store.add(registerAction2(ClearAllFeedbackAction));

	store.add(MenuRegistry.appendMenuItem(Menus.AgentFeedbackEditorContent, {
		command: {
			id: navigationBearingFakeActionId,
			title: localize('label', 'Navigation Status'),
			precondition: ContextKeyExpr.false(),
		},
		group: 'navigate',
		order: -1,
		when: ContextKeyExpr.and(ChatContextKeys.enabled, hasSessionEditorComments),
	}));
	return store;
}

/**
 * Sets {@link hasActiveSessionAgentFeedback} while the active session has accepted feedback to submit, and offers Submit
 * Feedback for it in the Changes toolbar of the Agents window.
 */
export class ActiveSessionFeedbackContextContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.activeSessionFeedbackContext';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentFeedbackService agentFeedbackService: IAgentFeedbackService,
	) {
		super();

		const contextKey = hasActiveSessionAgentFeedback.bindTo(contextKeyService);
		this._register(toDisposable(() => contextKey.reset()));
		const menuRegistration = this._register(new MutableDisposable());

		const feedbackChanged = observableFromEvent(
			this,
			Event.any(agentFeedbackService.onDidChangeFeedback, agentFeedbackService.onDidChangeFeedbackScope),
			e => e,
		);

		this._register(autorun(reader => {
			feedbackChanged.read(reader);
			menuRegistration.clear();
			const sessionResource = agentFeedbackService.activeFeedbackSessionResource.read(reader);
			const feedback = agentFeedbackService.getFeedback(sessionResource);
			const changes = agentFeedbackService.getChatChanges(sessionResource, reader);
			const count = feedback.filter(item => item.state === AgentFeedbackState.Accepted && !agentFeedbackService.isFeedbackFileDeleted(item.resourceUri, changes, reader)).length;
			contextKey.set(count > 0);

			if (count > 0) {
				menuRegistration.value = MenuRegistry.appendMenuItem(MenuId.AgentsChangesPrimaryActionSubMenu, {
					command: {
						id: submitActiveSessionFeedbackActionId,
						icon: Codicon.comment,
						title: localize('agentFeedback.submitFeedbackCount', "Submit Feedback ({0})", count),
					},
					group: 'navigation',
					order: 3,
					when: ContextKeyExpr.and(IsSessionsWindowContext, hasActiveSessionAgentFeedback),
				});
			}
		}));
	}
}
