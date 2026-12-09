/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../../base/common/observable.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorContributionInstantiation, registerEditorContribution } from '../../../../../editor/browser/editorExtensions.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { EditorWindowAgentFeedbackShownChat } from './editorWindowAgentFeedbackShownChat.js';
import { AgentFeedbackAttachmentContribution } from './agentFeedbackAttachment.js';
import { AgentFeedbackAttachmentWidgetContribution } from './agentFeedbackAttachmentWidget.js';
import { ActiveSessionFeedbackContextContribution, registerAgentFeedbackEditorActions } from './agentFeedbackEditorActions.js';
import { AgentFeedbackEditorCommentButtonContribution } from './agentFeedbackEditorCommentButton.js';
import { AgentFeedbackEditorInputContribution } from './agentFeedbackEditorInputContribution.js';
import { AgentFeedbackEditorOverlay } from './agentFeedbackEditorOverlay.js';
import { EDITOR_WINDOW_AGENT_FEEDBACK_SETTING } from './agentFeedbackEditorUtils.js';
import { AgentFeedbackEditorWidgetContribution } from './agentFeedbackEditorWidgetContribution.js';
import { AgentFeedbackOverviewRulerContribution } from './agentFeedbackOverviewRulerContribution.js';
import { registerAgentFeedbackReviewCommands } from './agentFeedbackReviewCommands.js';
import { AgentFeedbackWorkbenchCommentsContribution, registerAgentFeedbackWorkbenchCommentActions } from './agentFeedbackWorkbenchComments.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[EDITOR_WINDOW_AGENT_FEEDBACK_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental'],
			description: localize('chat.experimental.agentFeedback.enabled', "Controls whether you can add feedback for the agent to the files that the chat shown in an editor window changed, as you can in the Agents window."),
		},
	},
});

/** The editor contributions of agent feedback, which editor windows create only while it is on. */
const editorContributionIds = [AgentFeedbackEditorWidgetContribution.ID, AgentFeedbackEditorInputContribution.ID, AgentFeedbackEditorCommentButtonContribution.ID, AgentFeedbackOverviewRulerContribution.ID];

/**
 * Offers agent feedback in an editor window while {@link EDITOR_WINDOW_AGENT_FEEDBACK_SETTING} is on and AI features are
 * enabled: the feedback widgets of the code editors, the toolbar of editors with feedback, the feedback attachment of chat
 * inputs, the comment widgets of the feedback, and its commands. Code editors get the editor contributions of agent
 * feedback once it is on, and keep them, without feedback, after it turns off. Chat inputs keep their feedback attachments
 * in sync with the feedback once it is on, so that turning it off removes them. Pull request reviews, which only the Agents
 * window loads, are not offered.
 */
export class EditorWindowAgentFeedbackContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.editorWindowAgentFeedback';

	/** Kept once created, also while feedback is off. */
	private _attachments: AgentFeedbackAttachmentContribution | undefined;

	constructor(
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ICodeEditorService codeEditorService: ICodeEditorService,
	) {
		super();

		// Not in remote windows, which show no sessions
		if (environmentService.remoteAuthority) {
			return;
		}

		const enabled = observableConfigValue(EDITOR_WINDOW_AGENT_FEEDBACK_SETTING, false, configurationService);
		const chatEnabledKeys = new Set(ChatContextKeys.enabled.keys());
		const chatEnabled = observableFromEvent(this, Event.filter(contextKeyService.onDidChangeContext, e => e.affectsSome(chatEnabledKeys)), () => contextKeyService.contextMatchesRules(ChatContextKeys.enabled));
		const createEditorContributions = (editor: ICodeEditor) => {
			for (const id of editorContributionIds) {
				editor.getContribution(id);
			}
		};
		this._register(autorun(reader => {
			if (!enabled.read(reader) || !chatEnabled.read(reader)) {
				return;
			}
			reader.store.add(registerAgentFeedbackEditorActions());
			reader.store.add(registerAgentFeedbackWorkbenchCommentActions());
			reader.store.add(registerAgentFeedbackReviewCommands());
			reader.store.add(instantiationService.createInstance(EditorWindowAgentFeedbackShownChat));
			reader.store.add(instantiationService.createInstance(ActiveSessionFeedbackContextContribution));
			reader.store.add(instantiationService.createInstance(AgentFeedbackEditorOverlay));
			// Not torn down with the rest: the service can drop the feedback after this tears down as feedback turns off, and
			// the attachments only remove the feedback they copied into chat inputs as they hear of that
			this._attachments ??= this._register(instantiationService.createInstance(AgentFeedbackAttachmentContribution));
			reader.store.add(instantiationService.createInstance(AgentFeedbackAttachmentWidgetContribution));
			reader.store.add(instantiationService.createInstance(AgentFeedbackWorkbenchCommentsContribution));
			codeEditorService.listCodeEditors().forEach(createEditorContributions);
			reader.store.add(codeEditorService.onCodeEditorAdd(createEditorContributions));
		}));
	}
}

// Created only on request: every code editor of every editor window would otherwise create them, while the setting is off by default
registerEditorContribution(AgentFeedbackEditorWidgetContribution.ID, AgentFeedbackEditorWidgetContribution, EditorContributionInstantiation.Lazy);
registerEditorContribution(AgentFeedbackEditorInputContribution.ID, AgentFeedbackEditorInputContribution, EditorContributionInstantiation.Lazy);
registerEditorContribution(AgentFeedbackEditorCommentButtonContribution.ID, AgentFeedbackEditorCommentButtonContribution, EditorContributionInstantiation.Lazy);
registerEditorContribution(AgentFeedbackOverviewRulerContribution.ID, AgentFeedbackOverviewRulerContribution, EditorContributionInstantiation.Lazy);
registerWorkbenchContribution2(EditorWindowAgentFeedbackContribution.ID, EditorWindowAgentFeedbackContribution, WorkbenchPhase.AfterRestored);
