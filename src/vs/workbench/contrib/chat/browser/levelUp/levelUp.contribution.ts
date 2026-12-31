/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import product from '../../../../../platform/product/common/product.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { ActiveEditorContext, EditorAreaFocusContext } from '../../../../common/contextkeys.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { LEVEL_UP_ENABLED_SETTING_ID, LEVEL_UP_GROUPING_SETTING_ID, OPEN_LEVEL_UP_COMMAND_ID } from '../../common/levelUp/levelUpEntryPoints.js';
import { LevelUpGrouping } from '../../common/levelUp/levelUpGroupings.js';
import { CHAT_CATEGORY } from '../actions/chatActions.js';
import { LevelUpEditor } from './levelUpEditor.js';
import { LevelUpEditorInput } from './levelUpEditorInput.js';
import { getLevelUpOpenSource, logLevelUpOpened } from './levelUpTelemetry.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chatSidebar',
	properties: {
		[LEVEL_UP_ENABLED_SETTING_ID]: {
			type: 'boolean',
			default: product.quality !== 'stable',
			scope: ConfigurationScope.APPLICATION,
			description: localize('chat.levelUp.enabled', "Controls whether Level Up with Copilot, a guide to techniques for working with agents, replaces the Copilot walkthrough on the Welcome page and shows in the Copilot status dashboard."),
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
		},
		[LEVEL_UP_GROUPING_SETTING_ID]: {
			type: 'string',
			enum: [LevelUpGrouping.Level, LevelUpGrouping.Goal, LevelUpGrouping.Stage],
			enumDescriptions: [
				localize('chat.levelUp.grouping.level', "Groups the topics by level: Beginner, Intermediate, and Advanced."),
				localize('chat.levelUp.grouping.goal', "Groups the topics by what they help you do: Stay in Control, Customize Your Agent, Work in Parallel, and Automate Your Work."),
				localize('chat.levelUp.grouping.stage', "Groups the topics into stages: Quick Wins, Make It Yours, and Scale Up."),
			],
			default: LevelUpGrouping.Level,
			scope: ConfigurationScope.APPLICATION,
			description: localize('chat.levelUp.grouping', "Controls how Level Up with Copilot groups its topics, in its editor and on its card on the Welcome page."),
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
		},
	},
});

const levelUpEnabled = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has(`config.${LEVEL_UP_ENABLED_SETTING_ID}`));

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(LevelUpEditor, LevelUpEditor.ID, localize('levelUpEditor', "Level Up with Copilot")),
	[new SyncDescriptor(LevelUpEditorInput)]
);

class LevelUpEditorInputSerializer implements IEditorSerializer {
	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof LevelUpEditorInput;
	}

	serialize(): string {
		return '';
	}

	deserialize(): LevelUpEditorInput {
		return LevelUpEditorInput.getOrCreate();
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(LevelUpEditorInput.ID, LevelUpEditorInputSerializer);

registerAction2(class OpenLevelUpAction extends Action2 {
	constructor() {
		super({
			id: OPEN_LEVEL_UP_COMMAND_ID,
			title: localize2('levelUp.open', "Level Up with Copilot"),
			category: CHAT_CATEGORY,
			// While an experiment decides whether Level Up is enabled, the Command Palette and Help menu stay the same in
			// every arm, since nothing logs the experiment trigger when they show. Chat: Open Walkthrough, which the Copilot
			// extension contributes in every arm, opens Level Up when it is enabled.
			f1: false,
			precondition: levelUpEnabled,
			metadata: {
				description: localize2('levelUp.open.description', "Opens a guide to techniques for working with agents."),
			},
		});
	}

	/** @param options The `ILevelUpOpenOptions` of the caller. */
	async run(accessor: ServicesAccessor, options?: unknown): Promise<void> {
		logLevelUpOpened(accessor.get(ITelemetryService), getLevelUpOpenSource(options));
		await accessor.get(IEditorService).openEditor(LevelUpEditorInput.getOrCreate(), { pinned: true });
	}
});

AccessibleViewRegistry.register({
	name: 'chatLevelUp',
	type: AccessibleViewType.Help,
	priority: 100,
	// The active editor stays Level Up while a view outside the editor area has focus, and that view's help applies there
	when: ContextKeyExpr.and(EditorAreaFocusContext, ActiveEditorContext.isEqualTo(LevelUpEditor.ID)),
	getProvider: () => {
		const previouslyFocused = getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.ChatLevelUp,
			{ type: AccessibleViewType.Help },
			() => [
				localize('levelUp.help.overview', "You are in Level Up with Copilot, which teaches techniques for working with agents."),
				localize('levelUp.help.topics', "The topics are listed in groups, such as by level. Use Tab to reach them, the Arrow keys to move between them, and Enter or Space to open one. When the editor is narrow, only one group shows its topics: select a group to show its topics instead."),
				localize('levelUp.help.topic', "A topic explains a technique, and some offer buttons to try it. Its animation is described for screen readers. Use the Previous and Next buttons at the end of a topic to go through the topics in order."),
			].join('\n'),
			() => {
				if (isHTMLElement(previouslyFocused)) {
					previouslyFocused.focus();
				}
			},
			AccessibilityVerbositySettingId.ChatLevelUp,
		);
	},
});
