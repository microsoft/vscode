/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AGENTS_WINDOW_PR_COMMENTS_SETTING } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackEditorUtils.js';
import { AgentFeedbackEditorCommentButtonContribution } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackEditorCommentButton.js';
import { EditorContributionInstantiation, registerEditorContribution } from '../../../../editor/browser/editorExtensions.js';
import { localize } from '../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { AgentFeedbackService } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackService.js';
import { IAgentFeedbackService } from '../../../../workbench/contrib/sessions/browser/agentFeedback.js';
import { AgentFeedbackAttachmentContribution } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackAttachment.js';
import { AgentFeedbackPlanReviewSourceContribution } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackPlanReviewSource.js';
import { AgentFeedbackPRThreadResolverContribution } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackPRThreadResolver.js';
import { AgentFeedbackPRReviewSeederContribution } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackPRReviewSeeder.js';
import { AgentFeedbackAttachmentWidgetContribution } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackAttachmentWidget.js';
import { AgentFeedbackEditorOverlay } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackEditorOverlay.js';
import { ActiveSessionFeedbackContextContribution, registerAgentFeedbackEditorActions } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackEditorActions.js';
import { registerAgentFeedbackReviewCommands } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackReviewCommands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { AgentFeedbackWorkbenchCommentsContribution, registerAgentFeedbackWorkbenchCommentActions } from '../../../../workbench/contrib/sessions/browser/agentFeedback/agentFeedbackWorkbenchComments.js';

registerEditorContribution(AgentFeedbackEditorCommentButtonContribution.ID, AgentFeedbackEditorCommentButtonContribution, EditorContributionInstantiation.Eventually);

registerWorkbenchContribution2(ActiveSessionFeedbackContextContribution.ID, ActiveSessionFeedbackContextContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackEditorOverlay.ID, AgentFeedbackEditorOverlay, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackAttachmentContribution.ID, AgentFeedbackAttachmentContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackPRThreadResolverContribution.ID, AgentFeedbackPRThreadResolverContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackPRReviewSeederContribution.ID, AgentFeedbackPRReviewSeederContribution, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AgentFeedbackPlanReviewSourceContribution.ID, AgentFeedbackPlanReviewSourceContribution, WorkbenchPhase.BlockRestore);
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
	},
});

// Register the custom attachment widget for agentFeedback attachments
registerWorkbenchContribution2(AgentFeedbackAttachmentWidgetContribution.ID, AgentFeedbackAttachmentWidgetContribution, WorkbenchPhase.AfterRestored);
