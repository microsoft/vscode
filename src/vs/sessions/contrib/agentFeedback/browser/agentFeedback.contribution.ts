/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AGENTS_WINDOW_PR_COMMENTS_SETTING } from './agentFeedbackEditorUtils.js';
import { AgentFeedbackEditorInputContribution } from './agentFeedbackEditorInputContribution.js';
import { AgentFeedbackEditorCommentButtonContribution } from './agentFeedbackEditorCommentButton.js';
import { AgentFeedbackEditorWidgetContribution } from './agentFeedbackEditorWidgetContribution.js';
import './agentFeedbackOverviewRulerContribution.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { EditorContributionInstantiation, registerEditorContribution } from '../../../../editor/browser/editorExtensions.js';
import { localize } from '../../../../nls.js';
import { MenuId, MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService, ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { AgentFeedbackService } from './agentFeedbackService.js';
import { IAgentFeedbackService } from '../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { AgentFeedbackState } from '../../../../workbench/contrib/sessions/browser/agentFeedbackModel.js';
import { AgentFeedbackAttachmentContribution } from './agentFeedbackAttachment.js';
import { AgentEditorCommentsProviderContribution } from './agentEditorCommentsProvider.js';
import { AgentFeedbackPRThreadResolverContribution } from './agentFeedbackPRThreadResolver.js';
import { AgentFeedbackPRReviewSeederContribution } from './agentFeedbackPRReviewSeeder.js';
import { AgentFeedbackAttachmentWidget } from './agentFeedbackAttachmentWidget.js';
import { AgentFeedbackEditorOverlay } from './agentFeedbackEditorOverlay.js';
import { hasActiveSessionAgentFeedback, registerAgentFeedbackEditorActions, submitActiveSessionFeedbackActionId } from './agentFeedbackEditorActions.js';
import { registerAgentFeedbackReviewCommands } from './agentFeedbackReviewCommands.js';
import { IChatAttachmentWidgetRegistry } from '../../../../workbench/contrib/chat/browser/attachments/chatAttachmentWidgetRegistry.js';
import { IAgentFeedbackVariableEntry } from '../../../../workbench/contrib/chat/common/attachments/chatVariableEntries.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AgentFeedbackWorkbenchCommentsContribution, registerAgentFeedbackWorkbenchCommentActions } from './agentFeedbackWorkbenchComments.js';
import { AGENTS_WINDOW_EDITOR_COMMENTS_SETTING } from '../../../../workbench/contrib/comments/common/commentsConfiguration.js';
/**
 * Sets the `hasActiveSessionAgentFeedback` context key to true when the
 * currently active session has pending agent feedback items.
 */
class ActiveSessionFeedbackContextContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.activeSessionFeedbackContext';

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IAgentFeedbackService agentFeedbackService: IAgentFeedbackService,
		@ISessionsService sessionsService: ISessionsService,
	) {
		super();

		const contextKey = hasActiveSessionAgentFeedback.bindTo(contextKeyService);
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
			const count = feedback.filter(item => item.state === AgentFeedbackState.Accepted).length;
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

registerEditorContribution(AgentFeedbackEditorWidgetContribution.ID, AgentFeedbackEditorWidgetContribution, EditorContributionInstantiation.Eventually);
// Registered here rather than next to the class, so that a test can load the class without adding it to every editor.
registerEditorContribution(AgentFeedbackEditorInputContribution.ID, AgentFeedbackEditorInputContribution, EditorContributionInstantiation.Eventually);
registerEditorContribution(AgentFeedbackEditorCommentButtonContribution.ID, AgentFeedbackEditorCommentButtonContribution, EditorContributionInstantiation.Eventually);

registerWorkbenchContribution2(ActiveSessionFeedbackContextContribution.ID, ActiveSessionFeedbackContextContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackEditorOverlay.ID, AgentFeedbackEditorOverlay, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackAttachmentContribution.ID, AgentFeedbackAttachmentContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackPRThreadResolverContribution.ID, AgentFeedbackPRThreadResolverContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackPRReviewSeederContribution.ID, AgentFeedbackPRReviewSeederContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentEditorCommentsProviderContribution.ID, AgentEditorCommentsProviderContribution, WorkbenchPhase.BlockRestore);
registerWorkbenchContribution2(AgentFeedbackWorkbenchCommentsContribution.ID, AgentFeedbackWorkbenchCommentsContribution, WorkbenchPhase.BlockRestore);

registerAgentFeedbackEditorActions();

registerAgentFeedbackWorkbenchCommentActions();

registerAgentFeedbackReviewCommands();

registerSingleton(IAgentFeedbackService, AgentFeedbackService, InstantiationType.Delayed);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[AGENTS_WINDOW_PR_COMMENTS_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('chat.experimental.agentsWindowPRComments', "Enables the PR Comment option when adding feedback in the Agents Window."),
		},
		[AGENTS_WINDOW_EDITOR_COMMENTS_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			experiment: { mode: 'auto' },
			description: localize('chat.experimental.agentsWindowEditorComments', "Controls whether agent feedback in the Agents Window is shown with the same comment widget as the editor."),
		},
	},
});

// Register the custom attachment widget for agentFeedback attachments
class AgentFeedbackAttachmentWidgetContribution {
	static readonly ID = 'workbench.contrib.agentFeedbackAttachmentWidgetFactory';
	constructor(
		@IChatAttachmentWidgetRegistry registry: IChatAttachmentWidgetRegistry,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		registry.registerFactory('agentFeedback', (attachment, options, container) => {
			return instantiationService.createInstance(AgentFeedbackAttachmentWidget, attachment as IAgentFeedbackVariableEntry, options, container);
		});
	}
}
registerWorkbenchContribution2(AgentFeedbackAttachmentWidgetContribution.ID, AgentFeedbackAttachmentWidgetContribution, WorkbenchPhase.AfterRestored);
