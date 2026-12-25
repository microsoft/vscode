/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ConfigurationScope, IConfigurationPropertySchema } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ConfigurationKeyValuePairs, ConfigurationMigration } from '../../../../common/configuration.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { AICustomizationManagementCommands } from '../../common/aiCustomizationWorkspaceService.js';
import { ChatAgentLocation, ChatConfiguration } from '../../common/constants.js';
import { ChatCustomizationsInChatInputContext } from '../../common/customizationsLocation.js';
import { ChatViewId } from '../chat.js';
import { ChatCustomizationsTelemetry } from './chatCustomizationsTelemetry.js';

export const chatCustomizationsConfigurationProperties: Record<string, IConfigurationPropertySchema> = {
	'chat.customizations.location': {
		type: 'string',
		enum: ['auto', 'sidebar', 'sessionsHeader', 'chatToolbar', 'chatInput'],
		enumDescriptions: [
			localize('chat.customizations.location.auto', "Use the default location for the window and sidebar layout."),
			localize('chat.customizations.location.sidebar', "Below the Sessions view in the Agents window. Uses the Chat toolbar in editor windows."),
			localize('chat.customizations.location.sessionsHeader', "At the top left of the Sessions view in the Agents window. Uses the Chat toolbar in editor windows."),
			localize('chat.customizations.location.chatToolbar', "In the Chat toolbar."),
			localize('chat.customizations.location.chatInput', "Inside the chat input, after the model pickers and before the voice controls."),
		],
		description: localize('chat.customizations.location', "Controls where the Customizations button appears. Explicit choices override the default location."),
		deprecationMessage: localize('chat.customizations.location.deprecated', "Use `chat.customizations.showInChatInput` instead."),
		default: 'auto',
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental'],
	},
	[ChatConfiguration.ChatCustomizationsShowInChatInput]: {
		type: 'boolean',
		description: localize('chat.customizations.showInChatInput', "Controls whether the Customizations button is shown in the chat input. When disabled, editor windows show it in the Chat toolbar instead. The Agents window always provides a separate Customizations entry in the Sessions view."),
		default: true,
		scope: ConfigurationScope.APPLICATION,
		tags: ['experimental'],
		experiment: { mode: 'startup' },
	},
};

export const chatCustomizationsConfigurationMigrations: ConfigurationMigration[] = [{
	key: 'chat.customizations.location',
	includeApplication: true,
	migrateFn: (value, accessor) => {
		const result: ConfigurationKeyValuePairs = [['chat.customizations.location', { value: undefined }]];
		if (accessor(ChatConfiguration.ChatCustomizationsShowInChatInput, ConfigurationTarget.APPLICATION) === undefined) {
			if (value === 'chatInput') {
				result.push([ChatConfiguration.ChatCustomizationsShowInChatInput, { value: true }]);
			} else if (value === 'sidebar' || value === 'sessionsHeader' || value === 'chatToolbar') {
				result.push([ChatConfiguration.ChatCustomizationsShowInChatInput, { value: false }]);
			}
		}
		return result;
	}
}];

const command = {
	id: AICustomizationManagementCommands.OpenEditor,
	title: localize('openChatCustomizations', "Open Customizations"),
	icon: Codicon.extensions,
};

MenuRegistry.appendMenuItem(MenuId.ViewTitle, {
	command,
	group: 'navigation',
	order: 6,
	when: ContextKeyExpr.and(
		ChatContextKeys.enabled,
		ContextKeyExpr.equals('view', ChatViewId),
		IsSessionsWindowContext.negate(),
		ChatCustomizationsInChatInputContext.negate(),
	),
});

MenuRegistry.appendMenuItem(MenuId.ChatExecute, {
	command,
	group: 'navigation',
	order: -12,
	when: ContextKeyExpr.and(
		ChatContextKeys.enabled,
		IsSessionsWindowContext.negate(),
		ChatContextKeys.location.isEqualTo(ChatAgentLocation.Chat),
		ChatContextKeys.inQuickChat.negate(),
		ChatContextKeys.currentlyEditing.negate(),
		ChatCustomizationsInChatInputContext,
	),
});

class ChatCustomizationsEntryPointContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.chatCustomizationsEntryPoint';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(instantiationService.createInstance(ChatCustomizationsTelemetry).observeInputVisibilityChanges());
	}
}

registerWorkbenchContribution2(ChatCustomizationsEntryPointContribution.ID, ChatCustomizationsEntryPointContribution, WorkbenchPhase.AfterRestored);
